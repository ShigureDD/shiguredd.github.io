---
sidebar_position: 3
description: How I run Azure Container Registry as the single OCI registry for container images and Helm charts used by Azure Kubernetes Service, covering authentication, tag locking, purge, scanning, artifact cache, geo-replication, signing and private endpoints.
author: ShigureDD
tags:
  - Azure
  - Kubernetes
  - AKS
  - Helm
  - Container Registry
keywords:
  - Azure Container Registry
  - ACR Helm chart
  - OCI artifacts
  - helm push oci
  - ACR geo-replication
  - ACR private endpoint
  - ACR artifact cache
  - Notation signing
  - acr purge
  - Terraform azurerm_container_registry
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# Azure Container Registry for images and Helm charts

This page is how I use Azure Container Registry (ACR) as the one place where both container images
and Helm charts live for Azure Kubernetes Service (AKS). Everything is stored as an OCI artifact,
AKS pulls with its kubelet managed identity, CI pushes with Microsoft Entra ID sign-in, and in
production the registry sits behind a private endpoint. The AWS version is
[Amazon ECR for images and Helm charts](/docs/cloud/aws/containers-eks/ecr-oci-registry), and both
pages share the same structure.

:::note Checked against the official docs
Checked against Microsoft Learn, helm.sh, the Terraform Registry and the Notation project in
December 2026. Several ACR features on this page (retention policy, `acr purge`, some artifact cache
sources) are still in preview, so confirm their status before you depend on them. All code on this
page is illustrative and was not run against a real subscription.
:::

## What it is and when to use it

ACR is a managed, private OCI distribution registry. It stores container images, Helm charts,
signatures, SBOMs and any other OCI artifact under repositories in one registry such as
`contoso.azurecr.io`. It plugs into Microsoft Entra ID for authentication and Azure RBAC for
authorization, and AKS can pull from it without any image pull secret.

Use ACR when:

- Your workloads run on AKS, Azure Container Apps or App Service and you want pulls to stay on the
  Azure backbone, authenticated with managed identities.
- You want images and Helm charts versioned side by side in the same registry, so the chart
  `contoso.azurecr.io/helm/web:1.4.2` and the image `contoso.azurecr.io/web:1.4.2` follow the same
  access rules, network rules and retention.
- You need private networking, geo-replication across regions or signed artifacts for supply chain
  controls.

Pick the SKU deliberately. **Basic** is fine for learning. **Standard** covers most single region
teams. **Premium** is what I use in production because private endpoints, geo-replication,
retention policy, customer managed keys and higher throughput are Premium only. For how AKS pulls
and runs these images, see [AKS Pods](/docs/cloud/azure/containers-aks/aks-pods); for how the charts
are released, see [Helm on AKS](/docs/cloud/azure/containers-aks/helm-on-aks).

## Architecture

```mermaid
flowchart LR
  dev["Developer or CI runner"] -->|"az acr login / OIDC"| entra["Microsoft Entra ID"]
  dev -->|"docker push / helm push"| acr["ACR Premium (East Asia)"]
  acr -->|"geo-replication"| replica["ACR replica (Southeast Asia)"]
  upstream["Docker Hub, MCR, GHCR"] -->|"artifact cache rules"| acr
  subgraph vnet["Virtual network 10.0.0.0/16"]
    pe["Private endpoint (privatelink.azurecr.io)"]
    aks["AKS node pools"]
  end
  aks -->|"pull with kubelet identity (AcrPull)"| pe
  pe --> acr
  defender["Microsoft Defender for Containers"] -->|"scan images"| acr
```

The flow I aim for:

1. CI signs in with OpenID Connect (no stored secrets), builds the image, packages the chart and
   pushes both to the home region registry.
2. ACR replicates content to the second region. AKS clusters in each region pull from the nearest
   replica through the same login server name.
3. AKS nodes reach the registry through a private endpoint; public network access is disabled.
4. Defender scans images in the registry; Notation signatures sit next to the image as OCI
   referrers and are checked at admission time.

## OCI artifacts

ACR is an OCI distribution registry, so a Helm chart is just another artifact type in a
repository. A few points that matter in practice:

- Helm OCI support is on by default from Helm 3.8.0. Earlier versions treated it as experimental.
  Helm 4 supports OCI registries natively.
- The legacy `az acr helm` command group (the Helm 2 style chart repository) was **retired on
  15 September 2025**. Any `index.yaml` based workflow against ACR has to move to OCI.
- OCI registries are not searchable with `helm search repo`. You browse charts with
  `az acr repository list` and `az acr repository show-tags`, or `helm show chart`.
- Chart names map to repositories. `helm push web-1.4.2.tgz oci://contoso.azurecr.io/helm`
  creates the repository `helm/web` with tag `1.4.2` (the chart version).
- Keep images and charts in separate namespaces, for example `web` for the image and `helm/web`
  for the chart. Retention, token scopes and ABAC conditions can then treat them differently.

| Artifact | Example reference | Typical producer |
| --- | --- | --- |
| Container image | `contoso.azurecr.io/web:1.4.2` | `docker build` / `az acr build` |
| Helm chart | `oci://contoso.azurecr.io/helm/web` version `1.4.2` | `helm package` + `helm push` |
| Signature | referrer of the image digest | `notation sign` |
| SBOM or scan result | referrer of the image digest | `oras attach` or CI tooling |
| Cached upstream image | `contoso.azurecr.io/nginx:1.29` | artifact cache rule |

## Authentication

ACR supports several ways to sign in. I pick by who is calling:

| Caller | Method I use | Notes |
| --- | --- | --- |
| Engineer on a laptop | `az acr login` with Entra ID | Token valid for 3 hours |
| GitHub Actions or Azure Pipelines | OIDC federated credential + `az acr login` | No long lived secret |
| AKS kubelet | Kubelet managed identity with AcrPull | Set up by `--attach-acr` or a role assignment |
| Pod that talks to the registry API | Microsoft Entra Workload ID | For tools that push or inspect artifacts |
| External system that cannot use Entra ID | Repository scoped token | Passwords do not expire unless you set an expiry |
| Anything else | Admin user | Off. Single shared account, not recommended |

Two role models exist, chosen per registry:

- **RBAC registry permissions** (the default): built-in roles `AcrPull`, `AcrPush` and `AcrDelete`
  apply to the whole registry.
- **RBAC registry + ABAC repository permissions**: you enable it with
  `az acr update --name contoso --role-assignment-mode rbac-abac`. Role assignments can then carry
  conditions that limit them to repository prefixes. In this mode `AcrPull` and `AcrPush` are not
  honored; you use roles such as `Container Registry Repository Reader`,
  `Container Registry Repository Writer`, `Container Registry Repository Contributor` and
  `Container Registry Repository Catalog Lister` instead.

:::warning ABAC and attach-acr
`az aks update --attach-acr` assigns `AcrPull`, which an ABAC mode registry ignores. For those
registries skip `--attach-acr` and assign `Container Registry Repository Reader` to the kubelet
identity yourself.
:::

Sign in for Helm with an Entra ID token. The username is the all zero GUID by design when you use
an exposed access token:

```bash
# Illustrative: exchange the Entra ID session for an ACR token and log Helm in
ACR_NAME=contoso
TOKEN=$(az acr login --name "$ACR_NAME" --expose-token --output tsv --query accessToken)
echo "$TOKEN" | helm registry login "$ACR_NAME.azurecr.io" \
  --username 00000000-0000-0000-0000-000000000000 \
  --password-stdin
```

In Helm 4, `helm registry login` takes the registry host name only (`contoso.azurecr.io`), not
`oci://` or a repository path.

For a system that can only do basic auth, create a repository scoped token instead of enabling the
admin user:

```bash
# Illustrative: read only token for one chart repository, password expires
az acr token create --name chart-reader --registry contoso \
  --repository helm/web content/read metadata/read \
  --output json
az acr token credential generate --name chart-reader --registry contoso \
  --password1 --expiration-in-days 90
```

## Push and install charts

The full loop for a chart, from package to install:

```bash
# Illustrative: package, push, inspect and install a chart stored in ACR
helm package ./charts/web --version 1.4.2 --app-version 1.4.2
helm push web-1.4.2.tgz oci://contoso.azurecr.io/helm

az acr repository show-tags --name contoso --repository helm/web --output table
az acr manifest list-metadata --registry contoso --name helm/web --output table

helm show values oci://contoso.azurecr.io/helm/web --version 1.4.2
helm upgrade --install web oci://contoso.azurecr.io/helm/web \
  --version 1.4.2 \
  --namespace web --create-namespace \
  --values values/prod.yaml
```

Habits that save me trouble:

- Always pass `--version`. Without it Helm resolves the highest semantic version tag, which may
  not be the one you tested.
- Pin by digest when you need byte level certainty. Helm 4 can install
  `oci://contoso.azurecr.io/helm/web@sha256:...` directly.
- Push the image first, then the chart that references it, so a chart never points at an image
  that does not exist yet.
- Treat chart versions as immutable. Bump the chart version for every change, then lock the tag
  (see [Tag locking](#tag-locking)).
- Import public charts into your registry rather than installing straight from the internet:
  `helm pull` from the upstream repository, then `helm push` into `oci://contoso.azurecr.io/helm`.
  For OCI hosted upstream charts, `az acr import` also works.

## Tag locking

ACR has no registry wide "immutable tags" switch. Instead you lock individual tags or whole
repositories with attributes:

```bash
# Illustrative: make a released chart and image unchangeable and undeletable
az acr repository update --name contoso --image helm/web:1.4.2 \
  --write-enabled false --delete-enabled false
az acr repository update --name contoso --image web:1.4.2 \
  --write-enabled false --delete-enabled false

# Lock a whole repository (all current tags), for example a base image line
az acr repository update --name contoso --repository base/ubuntu \
  --write-enabled false

# Check attributes
az acr repository show --name contoso --image helm/web:1.4.2 \
  --query changeableAttributes
```

- `--write-enabled false` blocks overwriting the tag; `--delete-enabled false` blocks deletion.
- Locked artifacts are skipped by the retention policy and by `acr purge` (unless you pass
  `--include-locked` to purge).
- I lock as the last step of the release pipeline, after scanning and signing succeed.

## Retention and purge

Registries grow without bound if you let CI push every commit. ACR gives two tools, and only one of
them helps with Helm charts.

| Feature | Status | SKU | What it removes | Covers Helm charts and OCI manifests |
| --- | --- | --- | --- | --- |
| Retention policy | Preview | Premium | Untagged manifests after 0 to 365 days (default 7) | No |
| `acr purge` (run as an ACR task) | Preview | All | Tags older than a duration that match a filter, plus untagged manifests | Yes |

The retention policy does not support OCI manifests, which means it does not clean up Helm charts
or images pushed with OCI media types. It also only applies to manifests that become untagged after
you enable it. Use `acr purge` for real cleanup:

```bash
# Illustrative: dry run first, then schedule a daily purge task
PURGE_CMD="acr purge --filter 'web:.*' --filter 'helm/web:.*' \
  --ago 30d --keep 20 --untagged"

az acr run --registry contoso \
  --cmd "$PURGE_CMD --dry-run" /dev/null

az acr task create --name purge-web --registry contoso \
  --cmd "$PURGE_CMD" \
  --schedule "0 1 * * *" \
  --context /dev/null
```

- `--ago` is the age of the last update; `--keep` keeps the newest N matching tags no matter how
  old; `--untagged` also deletes manifests left without tags.
- Purge skips locked tags by default, which is exactly why released versions get locked.
- A task run times out after 600 seconds by default and can be raised up to 3,600 seconds
  (`--timeout`). Split filters into several tasks on large registries.

The retention policy is still worth enabling on Premium for Docker v2 images:

```bash
# Illustrative: keep untagged Docker v2 manifests for 7 days (preview)
az acr config retention update --registry contoso \
  --status enabled --days 7 --type UntaggedManifests
```

## Scanning

ACR has no built-in scanner of its own; scanning comes from **Microsoft Defender for Cloud**:

- Turn on **Defender for Containers** (or the Defender CSPM plan with the registry access
  extension). Vulnerability assessment is agentless and powered by Microsoft Defender
  Vulnerability Management.
- New images are scanned within a few hours of push. Images pushed or pulled in the last 30 days,
  or running in a monitored cluster, are rescanned daily.
- It covers operating system packages on Linux and Windows images and language packages on Linux
  images. Helm charts themselves are not scanned; scan the images they reference.
- If public network access is disabled, Defender reaches the registry as a trusted service. Keep
  "Allow trusted Microsoft services" on (`network_rule_bypass_option = "AzureServices"`).

In CI I still run a scanner before push (for example Trivy) so a critical vulnerability fails the
build early, and I use Defender findings for images that age in the registry.

## Artifact cache

Artifact cache rules pull upstream images through ACR so clusters never call Docker Hub or other
public registries directly. That avoids anonymous rate limits and keeps all pulls on private
networking.

- The artifact cache doc lists Basic, Standard and Premium. The ACR SKU comparison page lists it
  for Standard and Premium. Check the current docs for your SKU.
- Up to 1,000 cache rules per registry, and rules cannot overlap.
- Content is cached on first pull; new upstream tags are not pulled automatically.
- Docker Hub needs a **credential set** (authenticated pulls only). Credentials are stored as
  secrets in Azure Key Vault, and the credential set's managed identity needs read access to them.
- Supported upstreams include Docker Hub, Microsoft Artifact Registry, GitHub Container Registry,
  Quay, registry.k8s.io, ECR Public, Google Artifact Registry and others; check the table in the
  docs for which allow anonymous pulls.

```bash
# Illustrative: cache Docker Hub nginx through ACR using Key Vault secrets
az acr credential-set create --registry contoso --name dockerhub \
  --login-server docker.io \
  --username-id https://contoso-kv.vault.azure.net/secrets/dockerhub-user \
  --password-id https://contoso-kv.vault.azure.net/secrets/dockerhub-token

PRINCIPAL_ID=$(az acr credential-set show --registry contoso --name dockerhub \
  --query identity.principalId --output tsv)
az role assignment create --assignee-object-id "$PRINCIPAL_ID" \
  --assignee-principal-type ServicePrincipal \
  --role "Key Vault Secrets User" \
  --scope "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg-shared/providers/Microsoft.KeyVault/vaults/contoso-kv"

az acr cache create --registry contoso --name nginx \
  --source-repo docker.io/library/nginx \
  --target-repo nginx \
  --cred-set dockerhub

# Pods then use contoso.azurecr.io/nginx:1.29 instead of docker.io/library/nginx:1.29
```

## Geo-replication

Geo-replication (Premium) keeps one registry name and replicates content to other regions.

- Clients keep using `contoso.azurecr.io`. The global endpoint routes each pull to the closest
  healthy replica, and DNS fails over in minutes if a replica is unhealthy. A 429 (throttling)
  does not trigger failover.
- Replication is eventually consistent. A cluster in the second region can see "manifest unknown"
  for a few moments after a push. Webhooks fire per replica when replication completes, so trigger
  deployments from the replica webhook, or retry.
- Throughput limits apply per replica, which also spreads pull load across regions.
- Storage is billed per replica, and replication traffic between regions is charged as data
  transfer.
- Optional regional endpoints (for example `contoso.eastasia.geo.azurecr.io`) let a client pin to a
  specific replica. Enable them with `az acr update --regional-endpoints enabled` (Azure CLI 2.86.0
  or later).

```bash
# Illustrative: add a Southeast Asia replica to an East Asia registry
az acr replication create --registry contoso --location southeastasia
az acr replication list --registry contoso --output table
```

Region notes: ACR is offered in both East Asia and Southeast Asia, and both regions have
availability zones. Microsoft states zone redundancy is enabled by default in supported regions
for all SKUs; per region availability of artifact cache upstreams and Artifact Signing is not
verified here.

## Signing

The current Microsoft guidance is **Notation** (a CNCF Notary Project tool) with keys and
certificates in Azure Key Vault:

- Install Notation and the `notation-azure-kv` plugin (v1.2.1 at the time of writing).
- The signer needs `Key Vault Certificates Officer` (to manage the certificate),
  `Key Vault Crypto User` (to sign) and push access to the registry: `AcrPush` and `AcrPull`, or
  `Container Registry Repository Reader` and `Container Registry Repository Writer` on ABAC
  registries.
- Signatures are stored as OCI referrers of the image digest. Since plugin v1.2.0 the referrers
  tag schema is the default, and RFC 3161 timestamping is supported.
- Registries encrypted with customer managed keys do not support the Referrers API; check this
  before you combine CMK with signing.
- For a certificate from a public CA managed by Microsoft, see **Artifact Signing** (formerly
  Trusted Signing).
- Verification on AKS is done at admission with Ratify and Azure Policy.

```bash
# Illustrative: sign an image by digest with a Key Vault certificate
notation plugin install \
  --url https://github.com/Azure/notation-azure-kv/releases/download/v1.2.1/notation-azure-kv_1.2.1_linux_amd64.tar.gz \
  --sha256sum 67c5ccaaf28dd44d2b6572684d84e344a02c2258af1d65ead3910b3156d3eaf5

KEY_ID=https://contoso-kv.vault.azure.net/keys/signing-cert/00000000000000000000000000000000
DIGEST=$(az acr repository show --name contoso --image web:1.4.2 --query digest --output tsv)
IMAGE=contoso.azurecr.io/web@$DIGEST

notation sign --signature-format cose --id "$KEY_ID" --plugin azure-kv "$IMAGE"
notation ls "$IMAGE"
notation verify "$IMAGE"
```

Docker Content Trust in ACR is deprecated and will be removed on 31 March 2028. Do not start new
work on it.

## Private endpoints

For production I disable public access and give the registry a private endpoint in the AKS virtual
network (Premium only).

- The private DNS zone must be `privatelink.azurecr.io`, linked to every virtual network that pulls.
- Private endpoints automatically enable **dedicated data endpoints**, for example
  `contoso.eastasia.data.azurecr.io`. Firewalls and DNS need these as well as the login server.
- Each private endpoint uses one IP for the registry plus one per replica region for data
  endpoints (and one more per region if regional endpoints are enabled). With two regions (home
  plus one replica) that is 3 IPs, or 5 with regional endpoints.
- Adding a replica fails and rolls back if any private endpoint subnet has no free IP. Size the
  subnet with room to grow.
- With public access disabled, ACR Tasks (including purge and `az acr build`) and Defender need
  trusted service access (`network_rule_bypass_for_tasks_enabled` in Terraform for tasks) or a
  dedicated agent pool in the virtual network. Test those before switching public access off.

```bash
# Illustrative: confirm the registry resolves to private IPs from inside the cluster network
kubectl run dns-test --rm -it --restart=Never --image=contoso.azurecr.io/tools/netshoot:1.0 -- \
  sh -c "nslookup contoso.azurecr.io && nslookup contoso.eastasia.data.azurecr.io"
```

## Step by step setup (Terraform + CLI)

The Terraform below creates a Premium registry in East Asia with a Southeast Asia replica,
public access disabled, a private endpoint, an AcrPull role assignment for an existing AKS
cluster and a cache rule. It is illustrative; adapt names and network IDs.

```hcl
# Illustrative only, not applied against a real subscription
terraform {
  required_version = ">= 1.6"
  required_providers {
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "~> 5.16"
    }
  }
}

provider "azurerm" {
  features {}
  subscription_id = "00000000-0000-0000-0000-000000000000"
}

data "azurerm_resource_group" "shared" {
  name = "rg-shared"
}

data "azurerm_kubernetes_cluster" "main" {
  name                = "aks-contoso-prod"
  resource_group_name = "rg-aks"
}

data "azurerm_subnet" "private_endpoints" {
  name                 = "snet-private-endpoints"
  virtual_network_name = "vnet-contoso"
  resource_group_name  = "rg-network"
}

data "azurerm_virtual_network" "main" {
  name                = "vnet-contoso"
  resource_group_name = "rg-network"
}

resource "azurerm_container_registry" "main" {
  name                = "contoso"
  resource_group_name = data.azurerm_resource_group.shared.name
  location            = "eastasia"
  sku                 = "Premium"

  admin_enabled                 = false
  public_network_access_enabled = false
  network_rule_bypass_option    = "AzureServices"
  # Lets ACR Tasks such as the purge task reach a network restricted registry
  network_rule_bypass_for_tasks_enabled = true
  zone_redundancy_enabled       = true # ForceNew: decide before first apply
  data_endpoint_enabled         = true

  georeplications {
    location                = "southeastasia"
    zone_redundancy_enabled = true
  }

  tags = {
    environment = "prod"
  }
}

# Kubelet identity pulls images and charts.
# On an ABAC mode registry use "Container Registry Repository Reader" instead.
resource "azurerm_role_assignment" "aks_acr_pull" {
  scope                            = azurerm_container_registry.main.id
  role_definition_name             = "AcrPull"
  principal_id                     = data.azurerm_kubernetes_cluster.main.kubelet_identity[0].object_id
  skip_service_principal_aad_check = true
}

resource "azurerm_private_dns_zone" "acr" {
  name                = "privatelink.azurecr.io"
  resource_group_name = data.azurerm_resource_group.shared.name
}

resource "azurerm_private_dns_zone_virtual_network_link" "acr" {
  name                  = "acr-vnet-link"
  resource_group_name   = data.azurerm_resource_group.shared.name
  private_dns_zone_name = azurerm_private_dns_zone.acr.name
  virtual_network_id    = data.azurerm_virtual_network.main.id
}

resource "azurerm_private_endpoint" "acr" {
  name                = "pe-acr-contoso"
  location            = "eastasia"
  resource_group_name = data.azurerm_resource_group.shared.name
  subnet_id           = data.azurerm_subnet.private_endpoints.id

  private_service_connection {
    name                           = "acr-connection"
    private_connection_resource_id = azurerm_container_registry.main.id
    subresource_names              = ["registry"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "acr-dns"
    private_dns_zone_ids = [azurerm_private_dns_zone.acr.id]
  }
}

# Cache rule for an upstream that allows anonymous pulls (no credential set needed)
resource "azurerm_container_registry_cache_rule" "mcr_dotnet" {
  name                  = "dotnet-aspnet"
  container_registry_id = azurerm_container_registry.main.id
  source_repo           = "mcr.microsoft.com/dotnet/aspnet"
  target_repo           = "dotnet/aspnet"
}
```

Then the day to day CLI flow:

```bash
# Illustrative CLI flow against the registry created above
# 1. Sign in (engineer or CI after OIDC login)
az acr login --name contoso

# 2. Build and push the image (or use docker build + docker push)
az acr build --registry contoso --image web:1.4.2 ./src/web

# 3. Package and push the chart
helm package ./charts/web --version 1.4.2 --app-version 1.4.2
TOKEN=$(az acr login --name contoso --expose-token --output tsv --query accessToken)
echo "$TOKEN" | helm registry login contoso.azurecr.io \
  --username 00000000-0000-0000-0000-000000000000 --password-stdin
helm push web-1.4.2.tgz oci://contoso.azurecr.io/helm

# 4. Lock the release
az acr repository update --name contoso --image web:1.4.2 --write-enabled false --delete-enabled false
az acr repository update --name contoso --image helm/web:1.4.2 --write-enabled false --delete-enabled false

# 5. If you did not use Terraform for the role assignment, attach the registry to AKS
az aks update --resource-group rg-aks --name aks-contoso-prod --attach-acr contoso

# 6. Validate that the cluster can pull from the registry
az aks check-acr --resource-group rg-aks --name aks-contoso-prod --acr contoso.azurecr.io

# 7. Deploy
helm upgrade --install web oci://contoso.azurecr.io/helm/web --version 1.4.2 \
  --namespace web --create-namespace --values values/prod.yaml
```

## Limits

Values from the ACR service tiers page in December 2026. Check the page before planning around
them.

| Item | Basic | Standard | Premium |
| --- | --- | --- | --- |
| Included storage | 10 GiB | 100 GiB | 500 GiB |
| Maximum storage | 40 TiB | 40 TiB | 100 TiB |
| Maximum layer size | 195 GiB | 195 GiB | 195 GiB |
| Maximum manifest size | 4 MiB | 4 MiB | 4 MiB |
| Webhooks | 2 | 10 | 500 |
| Private endpoints | Not supported | Not supported | 200 |
| Public IP network rules | Not supported | Not supported | 200 |
| Tokens and scope maps | 100 | 500 | 50,000 |
| Geo-replication, retention policy, CMK, connected registries | No | No | Yes |
| Anonymous pull | No | Yes | Yes |

Request rate limits (requests per minute) are shared by Basic and Standard, and doubled on Premium:

| Operation | Basic and Standard, per registry | Premium, per registry | Per identity (Basic and Standard / Premium) |
| --- | --- | --- | --- |
| Data plane read (pull) | 10,000 | 20,000 | 5,000 / 10,000 |
| Metadata read | 4,000 | 8,000 | 2,000 / 4,000 |
| List referrers | 500 | 2,000 | 250 / 1,000 |
| Data plane write (push) | 2,000 | 4,000 | Not listed |

When you exceed them ACR returns HTTP 429 with a `Retry-After` header. Premium limits apply per
replica. Other limits: 1,000 artifact cache rules; `acr purge` task timeout 600 seconds by default,
up to 3,600 seconds.

## Cost notes

I do not quote prices here; use the
[Azure Container Registry pricing page](https://azure.microsoft.com/en-us/pricing/details/container-registry/)
and the pricing calculator for your region. How the bill is shaped:

- **SKU per registry per day.** Basic, Standard and Premium each have a daily rate that includes a
  storage allowance.
- **Storage above the included amount**, billed per GiB per month. Storage is billed per
  geo-replica: 1 GiB replicated to 5 replicas is charged as 5 GiB. Each replica region also has its
  own registry charge; see the pricing page.
- **Data transfer.** Replication between regions and egress to the internet are charged. Pulls
  from AKS in the same region over a private endpoint avoid internet egress but private endpoints
  have their own hourly and per GB charges.
- **ACR Tasks** (builds and scheduled purge) are billed per second of compute.
- **Defender for Containers** is billed by its own plan, not by ACR.

What actually moves my bill: unpurged CI images (fixed by `acr purge`), replicas in regions that no
longer run clusters, and Premium on dev registries that could be Standard.

## Security best practices

- Disable the admin user (`admin_enabled = false`) and do not use it in pipelines.
- Use Entra ID everywhere: managed identities for AKS and Azure services, OIDC federated
  credentials for CI, Workload ID for pods. Tokens only for systems that cannot use Entra ID, with
  password expiry set.
- Least privilege: `AcrPull` for clusters, `AcrPush` only for the release pipeline, `AcrDelete` for
  cleanup automation. On shared registries switch to ABAC mode so teams are limited to their own
  repository prefixes.
- Disable public network access and use private endpoints in production. Keep trusted services
  bypass only if you need Defender or ACR Tasks.
- Lock released tags and pin deployments by version or digest.
- Scan before push in CI and continuously with Defender for Containers.
- Sign with Notation and enforce verification at admission with Ratify and Azure Policy.
- Route public images through artifact cache, and block direct pulls from public registries with
  Azure Policy for AKS.
- Send registry resource logs (login and repository events) to a Log Analytics workspace and alert
  on unexpected deletes.
- Consider customer managed keys only if compliance demands it; note the Referrers API limitation
  for signing.

## Troubleshooting

| Symptom | Likely cause | What I check |
| --- | --- | --- |
| Pod `ErrImagePull` or `ImagePullBackOff` with `401 Unauthorized` | Kubelet identity has no pull role, or ABAC registry with `AcrPull` | `az aks check-acr`; on ABAC registries assign `Container Registry Repository Reader` |
| `403 Forbidden` from a client | Public access disabled or IP not allowed | Is the client in a linked virtual network; `az acr show --query publicNetworkAccess` |
| `helm push` fails with `unauthorized` | Helm session expired (3 hour token) or login used `oci://` prefix | Repeat `helm registry login contoso.azurecr.io` with a fresh token |
| `manifest unknown` right after push in a second region | Geo-replication still in progress | Retry, or deploy from the replica webhook |
| HTTP 429 `TOO MANY REQUESTS` | Rate limit per registry, replica or identity | Respect `Retry-After`; spread pulls; Premium; pre-pull on nodes |
| Name resolves to a public IP inside the virtual network | Private DNS zone missing or not linked | Zone `privatelink.azurecr.io` linked to the virtual network; check data endpoint records |
| Pulls hang after enabling private endpoint | Firewall allows login server but not the data endpoint | Allow `contoso.eastasia.data.azurecr.io` and replica data endpoints |
| Adding a replica fails and disappears | Private endpoint subnet out of IPs | Free IPs or move the private endpoint to a bigger subnet |
| Old charts never get deleted | Retention policy does not cover OCI manifests | Use a scheduled `acr purge` task |
| Purge task skips tags | Tags are locked | Expected; use `--include-locked` only if you really mean it |
| `az acr helm` command not found | Command group retired 15 September 2025 | Use `helm push` and `helm install` with `oci://` |
| Cached image never updates | Artifact cache only fetches on pull | Pull the new tag explicitly through ACR |

For pod side pull errors see also [AKS Pods troubleshooting](/docs/cloud/azure/containers-aks/aks-pods#troubleshooting),
and for Helm release errors see [Helm on AKS troubleshooting](/docs/cloud/azure/containers-aks/helm-on-aks#troubleshooting).

## Common pitfalls

| Pitfall | Why it hurts | Fix |
| --- | --- | --- |
| Relying on the retention policy to clean Helm charts | It does not support OCI manifests, so charts pile up | Scheduled `acr purge` task |
| `az aks update --attach-acr` on an ABAC mode registry | The `AcrPull` assignment it creates is ignored; pulls fail with 401 | Assign `Container Registry Repository Reader` to the kubelet identity |
| `helm registry login oci://contoso.azurecr.io/helm` in Helm 4 | Only the host name is accepted | `helm registry login contoso.azurecr.io` |
| Installing charts without `--version` | Production picks up whatever chart version is highest | Always pass `--version` or a digest |
| Firewall allows only the login server | Pulls hang on the dedicated data endpoint | Allow `contoso.eastasia.data.azurecr.io` and each replica data endpoint |
| Private endpoint subnet sized for today | Adding a replica fails and rolls back | Leave free IPs for every future replica |
| Public access disabled before testing tasks and Defender | Purge tasks and scanning stop silently | Trusted services bypass or a virtual network agent pool first |
| Changing `zone_redundancy_enabled` in Terraform later | The argument forces a new registry | Decide on day one and set it explicitly |
| Pulling straight from Docker Hub in production manifests | Anonymous rate limits cause `ImagePullBackOff` | Artifact cache rule with a credential set |
| Customer managed keys plus Notation signing | CMK registries do not support the Referrers API | Check support before combining them |

## Production checklist

- [ ] Premium SKU in the home region, replica in the second region if clusters run there.
- [ ] Admin user disabled; no registry passwords in pipelines.
- [ ] AKS kubelet identity has `AcrPull` (or `Container Registry Repository Reader` on ABAC).
- [ ] CI pushes with OIDC federated credentials and `AcrPush` only.
- [ ] Public network access disabled; private endpoint and `privatelink.azurecr.io` zone linked to
      every pulling virtual network; subnet sized for replicas.
- [ ] Charts in `helm/*`, images in their own repositories; every release tag locked.
- [ ] Scheduled `acr purge` task with `--keep` and a tested dry run.
- [ ] Defender for Containers enabled; trusted services bypass on if public access is disabled.
- [ ] Images signed with Notation; Ratify and Azure Policy enforce verification on AKS.
- [ ] Artifact cache rules for every public base image; credential sets stored in Key Vault.
- [ ] Resource logs sent to Log Analytics with alerts on deletes and 429 spikes.
- [ ] Deployments reference charts by `--version` (or digest) and images by tag plus digest.

## References

- [Azure Container Registry service tiers](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-skus)
- [Store Helm charts in Azure Container Registry](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-helm-repos)
- [Authenticate with an Azure container registry](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-authentication)
- [Azure attribute-based access control for repository permissions](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-rbac-abac-repository-permissions)
- [Create a token with repository-scoped permissions](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-token-based-repository-permissions)
- [Authenticate with ACR from AKS](https://learn.microsoft.com/en-us/azure/aks/cluster-container-registry-integration)
- [Lock a container image in an Azure container registry](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-image-lock)
- [Automatically purge images from an Azure container registry](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-auto-purge)
- [Set a retention policy for untagged manifests](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-retention-policy)
- [Vulnerability assessments for Azure with Microsoft Defender Vulnerability Management](https://learn.microsoft.com/en-us/azure/defender-for-cloud/agentless-vulnerability-assessment-azure)
- [Artifact cache in Azure Container Registry](https://learn.microsoft.com/en-us/azure/container-registry/artifact-cache-overview)
- [Geo-replication in Azure Container Registry](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-geo-replication)
- [Sign container images with Notation and Azure Key Vault](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-tutorial-sign-build-push)
- [Sign container images with Notation and a CA issued certificate](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-tutorial-sign-trusted-ca)
- [Artifact Signing overview](https://learn.microsoft.com/en-us/azure/artifact-signing/overview)
- [Content trust in Azure Container Registry](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-content-trust)
- [Connect privately to an Azure container registry using Private Link](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-private-link)
- [Azure Container Registry pricing](https://azure.microsoft.com/en-us/pricing/details/container-registry/)
- [Helm: Use OCI-based registries](https://helm.sh/docs/topics/registries/)
- [Notary Project documentation](https://notaryproject.dev/docs/)
- [Terraform azurerm_container_registry](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/container_registry)
- [Terraform azurerm_container_registry_cache_rule](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/container_registry_cache_rule)
