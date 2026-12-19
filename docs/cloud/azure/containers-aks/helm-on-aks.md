---
sidebar_position: 2
description: How I package and release applications on Azure Kubernetes Service with Helm, covering Helm 4, charts stored in Azure Container Registry, ingress choices, add-ons versus charts, Terraform, CI/CD and secrets.
author: ShigureDD
tags:
  - Azure
  - Kubernetes
  - AKS
  - Helm
keywords:
  - Helm on AKS
  - Helm 4
  - Helm chart
  - Azure Container Registry OCI
  - Application Gateway for Containers
  - application routing add-on
  - AKS cluster extensions
  - Flux GitOps
  - Terraform helm_release
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# Helm on Azure Kubernetes Service

This page is how I ship applications to Azure Kubernetes Service (AKS) with Helm: one chart per
service, charts stored as OCI artifacts in Azure Container Registry (ACR), per-environment values
files, releases driven from CI with Microsoft Entra ID sign-in, and a clear line between what AKS
manages (add-ons and extensions) and what I manage myself (Helm charts). The AWS version is
[Helm on Amazon EKS](/docs/cloud/aws/containers-eks/helm-on-eks), and both pages share the same
structure.

:::note Checked against the official docs
Checked against helm.sh, Microsoft Learn, the Terraform Registry and the relevant GitHub repositories
in December 2026. Helm 4 is still young and AKS ingress options changed a lot in 2026, so confirm
versions and support dates before you copy anything. All code on this page is illustrative and was
not run against a real subscription.
:::

## What it is and when to use it

Helm is the package manager for Kubernetes. A **chart** is a versioned bundle of templated
manifests; a **release** is one installation of a chart into a cluster with a specific set of
**values**. Helm records every release revision in the cluster, so you can see history and roll
back.

Use Helm on AKS when:

- You deploy the same service to several environments or clusters and want one template with
  different values.
- You install third party software (controllers, operators, observability agents) that is only
  published as a Helm chart.
- You want versioned, immutable deployment artifacts that sit next to your container images in ACR
  (see [ACR for images and Helm charts](/docs/cloud/azure/containers-aks/acr-oci-registry)).

Skip Helm when a handful of static manifests is all you have; plain `kubectl apply` or Kustomize is
simpler. Prefer an AKS add-on or cluster extension over a self-installed chart when one exists for
the same component, because Microsoft then patches and supports it (see
[AKS add-ons and extensions vs Helm charts](#aks-add-ons-and-extensions-vs-helm-charts)). Pod level
design (requests, probes, Workload ID) is covered in
[Pods on AKS](/docs/cloud/azure/containers-aks/aks-pods).

## Architecture

```mermaid
flowchart LR
    DEV["Developer push"] --> GH["GitHub Actions"]
    GH -- "OIDC federated sign-in" --> ENTRA[Microsoft Entra ID]
    GH -- "helm push (chart)" --> ACR[("Azure Container Registry")]
    GH -- "docker push (image)" --> ACR
    GH -- "helm upgrade --install" --> API["AKS API server"]
    subgraph AKS["AKS cluster (East Asia)"]
        API --> REL["Release secret (revision N)"]
        API --> DEP["Deployment, Service, Gateway route"]
    end
    ACR -. "image pull (kubelet identity)" .-> DEP
```

The Helm client renders templates locally and talks to the Kubernetes API server. There is no
in-cluster Helm component (Tiller went away with Helm 3). Release state is stored as Kubernetes
Secrets in the release namespace.

## Helm concepts

| Concept | What it means | Where it lives |
| --- | --- | --- |
| Chart | Templates, default `values.yaml`, `Chart.yaml` metadata | A directory, a `.tgz`, or an OCI artifact in ACR |
| Chart version | SemVer of the chart package (`version` in `Chart.yaml`) | Used as the OCI tag |
| App version | Version of the software inside (`appVersion`) | Informational; often the image tag |
| Values | Configuration merged into templates | `values.yaml`, `-f` files, `--set` |
| Release | One installed instance of a chart | Secrets named `sh.helm.release.v1.NAME.vREVISION` |
| Revision | Each install, upgrade or rollback adds one | Shown by `helm history` |
| Hooks | Jobs run at points in the lifecycle (for example `pre-upgrade`) | Annotated manifests in the chart |

Values precedence, lowest to highest: chart `values.yaml`, parent chart values, each `-f` file in
order, then `--set` flags. I keep `--set` for the image tag only, and everything else in files that
live in Git.

## Helm 3 vs Helm 4

Helm 4.0.0 was released in November 2025, and the 4.3 line was current when I checked. Helm 3 gets
security fixes only until 10 February 2027, after which it receives no updates at all.

| Area | Helm 3 | Helm 4 |
| --- | --- | --- |
| Support | Security fixes only, ending 10 February 2027 | Current major version |
| Apply method | Client-side three way merge | Server-side apply by default for new releases; existing releases keep their previous method unless you pass `--server-side` |
| Roll back on failure | `--atomic` | `--rollback-on-failure` (`--atomic` still works with a deprecation warning) |
| Force replace | `--force` | `--force-replace` (`--force` deprecated) |
| Post-renderers | Any executable | Must be a plugin |
| Plugins | Executable plugins | Optional WebAssembly runtime; CLI, getter and post-renderer plugin types |
| OCI | Install by tag | Install by tag or by digest (`chart@sha256:...`) |
| `helm registry login` | Accepts a URL | Domain name only |
| Readiness | Basic waiting | kstatus based waiting with more detailed status |
| Charts | `apiVersion: v2` | `v2` unchanged; Charts v3 experimental behind `HELM_EXPERIMENTAL_CHART_V3` |

Version skew matters: each Helm minor release is built against one Kubernetes client version and
supports a window of cluster versions. The 4.3 line lists Kubernetes 1.34 to 1.37, which matches the
AKS versions in support when I checked. Pin the Helm version in CI and bump it when you upgrade AKS.

Migration notes from my own move: search pipelines for `--atomic`, `--force` and
`--post-renderer`; re-run `helm registry login` with just `contoso.azurecr.io`; and test upgrades of
releases created by Helm 3 (they stay on client-side apply, which is what you want at first).

## A minimal chart

```text
orders-api/
  Chart.yaml
  values.yaml
  values-dev.yaml
  values-prod.yaml
  templates/
    _helpers.tpl
    deployment.yaml
    service.yaml
    serviceaccount.yaml
    pdb.yaml
```

```yaml
# Illustrative: Chart.yaml
apiVersion: v2
name: orders-api
description: Orders API service
type: application
version: 1.4.2
appVersion: "1.4.2"
```

```yaml
# Illustrative: values.yaml (safe defaults)
replicaCount: 2

image:
  repository: contoso.azurecr.io/orders-api
  tag: ""          # set by CI
  pullPolicy: IfNotPresent

workloadIdentity:
  clientId: "00000000-0000-0000-0000-000000000000"

resources:
  requests:
    cpu: 250m
    memory: 512Mi
  limits:
    memory: 512Mi

pdb:
  maxUnavailable: 1
```

```yaml
# Illustrative: templates/deployment.yaml (abridged)
apiVersion: apps/v1
kind: Deployment
metadata:
  name: {{ include "orders-api.fullname" . }}
  labels:
    {{- include "orders-api.labels" . | nindent 4 }}
spec:
  replicas: {{ .Values.replicaCount }}
  selector:
    matchLabels:
      {{- include "orders-api.selectorLabels" . | nindent 6 }}
  template:
    metadata:
      labels:
        {{- include "orders-api.selectorLabels" . | nindent 8 }}
        azure.workload.identity/use: "true"
    spec:
      serviceAccountName: {{ include "orders-api.fullname" . }}
      containers:
        - name: api
          image: "{{ .Values.image.repository }}:{{ required "image.tag is required" .Values.image.tag }}"
          imagePullPolicy: {{ .Values.image.pullPolicy }}
          ports:
            - containerPort: 8080
          resources:
            {{- toYaml .Values.resources | nindent 12 }}
```

```yaml
# Illustrative: templates/serviceaccount.yaml
apiVersion: v1
kind: ServiceAccount
metadata:
  name: {{ include "orders-api.fullname" . }}
  annotations:
    azure.workload.identity/client-id: {{ .Values.workloadIdentity.clientId | quote }}
automountServiceAccountToken: false
```

The `required` function makes a release fail fast when CI forgets the image tag, instead of
rendering an empty, invalid image reference such as `contoso.azurecr.io/orders-api:`. Keep the rest of the pod spec (probes, security context, topology spread) in the
template exactly as shown on [Pods on AKS](/docs/cloud/azure/containers-aks/aks-pods#sample-manifests).

Validate before you package: `helm lint`, `helm template` piped into a schema validator, and a
`values.schema.json` in the chart so bad values fail at install time.

## Values per environment

```yaml
# Illustrative: values-dev.yaml
replicaCount: 1
workloadIdentity:
  clientId: "00000000-0000-0000-0000-000000000000"
resources:
  requests:
    cpu: 100m
    memory: 256Mi
  limits:
    memory: 256Mi
```

```yaml
# Illustrative: values-prod.yaml
replicaCount: 3
workloadIdentity:
  clientId: "00000000-0000-0000-0000-000000000000"
pdb:
  maxUnavailable: 1
```

Rules I follow:

- One chart, many values files. Never fork a chart per environment.
- No secrets in values files. Values end up in the release Secret in plain base64, and in Git. Use
  Key Vault (see [Secrets](#secrets)).
- Environment differences should be small and boring: replicas, sizes, hostnames, identity client
  IDs. If prod needs a different template, add a feature flag in values, not a new chart.
- Helm 4 accepts multi-document values files, but I still prefer separate files because diffs in
  pull requests stay readable.

## Upgrade, rollback and history

```bash
# Illustrative: install or upgrade from ACR, wait for readiness, roll back on failure (Helm 4 flags)
helm upgrade --install orders-api oci://contoso.azurecr.io/helm/orders-api \
  --version 1.4.2 \
  --namespace orders --create-namespace \
  -f values-prod.yaml \
  --set image.tag=1.4.2 \
  --rollback-on-failure --wait --timeout 10m \
  --history-max 10

helm history orders-api -n orders
helm rollback orders-api 7 -n orders --wait
helm get values orders-api -n orders --revision 7
```

- `--rollback-on-failure` waits for resources and rolls back if the upgrade fails. On a first
  install it uninstalls the failed release instead.
- `--history-max` keeps the number of release Secrets under control (the CLI default is 10).
- Preview changes with the community [helm-diff](https://github.com/databus23/helm-diff) plugin:
  `helm diff upgrade orders-api oci://contoso.azurecr.io/helm/orders-api --version 1.4.2 -n orders -f values-prod.yaml`.
  Test it with your Helm 4 version, since plugins changed in Helm 4.
- A rollback creates a new revision; it does not delete history. Rolling back the chart does not roll
  back database migrations, so keep migrations backward compatible.
- Helm does not upgrade CRDs in a chart's `crds/` directory after the first install. Manage CRD
  upgrades separately (for example a dedicated chart or `kubectl apply --server-side`).

## Ingress options

The ingress picture on AKS changed in 2026. The upstream ingress-nginx project ended maintenance in
March 2026, and Microsoft's critical security patches for the application routing add-on NGINX
ingress ran through November 2026. For new work I pick from the Gateway API based options:

| Option | How it is installed | APIs | When I use it |
| --- | --- | --- | --- |
| Application routing add-on, Gateway API implementation | AKS add-on | Gateway API | Managed in-cluster ingress; the migration path Microsoft gives app routing NGINX users |
| Application Gateway for Containers (AGC) | ALB Controller via Helm chart, or the AKS add-on (preview when checked) | Ingress API and Gateway API | Azure hosted L7 load balancer with traffic splitting and WAF; available in East Asia and Southeast Asia |
| Istio service mesh add-on ingress gateway | AKS add-on | Istio APIs (Gateway API support for Istio ingress not available when checked) | When you already run the Istio add-on |
| Application routing add-on with NGINX | AKS add-on | Ingress API | Existing clusters only; plan the migration |
| Self-installed ingress-nginx chart | Helm | Ingress API | Do not use: upstream maintenance has ended |

```mermaid
flowchart TD
    Q1{"Already running the Istio add-on?"} -- Yes --> ISTIO["Istio ingress gateway"]
    Q1 -- No --> Q2{"Need Azure hosted L7 with WAF or traffic splitting?"}
    Q2 -- Yes --> AGC["Application Gateway for Containers"]
    Q2 -- No --> APPR["App routing Gateway API implementation"]
```

AGC is the one ingress option where I still install a Helm chart myself (the ALB Controller), unless
the add-on reaches general availability. The controller uses Workload ID to manage the AGC
resource, so it needs its own managed identity and federated credential, like any other workload.

## AKS add-ons and extensions vs Helm charts

AKS gives you three ways to put platform components into a cluster:

| | AKS add-on | Cluster extension | Self-installed Helm chart |
| --- | --- | --- | --- |
| Managed by | AKS resource provider | Azure Resource Manager (it is a Helm chart under the hood) | You |
| Enable with | `az aks enable-addons` or the cluster resource | `az k8s-extension create` or `azurerm_kubernetes_cluster_extension` | `helm install` or `helm_release` |
| Upgrades | Follow AKS versions | Auto upgrade of minor versions optional | You track releases |
| Microsoft support | Yes | Yes for Microsoft extensions | Not covered by AKS support |
| Examples | Key Vault Secrets Store CSI driver, application routing, Istio, Azure Policy, monitoring | Flux (GitOps), Dapr, Azure Machine Learning, Azure Backup | Cert-manager, External DNS, ALB Controller, your own apps |

My rule: if an add-on or extension exists for the component, use it; Microsoft then owns version
compatibility with AKS upgrades. I use Helm for my applications and for components that have no
managed equivalent. Do not install an open source chart for something that is also enabled as an
add-on (for example the Secrets Store CSI driver): you end up with two copies fighting over the
same CRDs.

## CI/CD

### GitHub Actions with OpenID Connect

No client secrets: the workflow signs in to Microsoft Entra ID with a federated credential. Grant
the CI identity **Azure Kubernetes Service Cluster User Role** on the cluster (to fetch kubeconfig),
a Kubernetes role limited to the target namespace, and **AcrPush** (or the ABAC repository roles)
on the registry.

```yaml
# Illustrative: .github/workflows/deploy.yml
name: deploy-orders-api
on:
  push:
    branches: [main]

permissions:
  id-token: write
  contents: read

jobs:
  deploy:
    runs-on: ubuntu-latest
    environment: prod
    steps:
      - uses: actions/checkout@v7

      - uses: azure/login@v3
        with:
          client-id: ${{ vars.AZURE_CLIENT_ID }}
          tenant-id: ${{ vars.AZURE_TENANT_ID }}
          subscription-id: ${{ vars.AZURE_SUBSCRIPTION_ID }}

      - uses: azure/setup-helm@v5
        with:
          version: v4.3.3

      - uses: azure/use-kubelogin@v1
        with:
          kubelogin-version: v0.2.23

      - name: Get cluster credentials
        run: |
          az aks get-credentials --resource-group rg-contoso-aks-prod --name aks-contoso-prod
          kubelogin convert-kubeconfig -l azurecli

      - name: Log in to ACR for Helm
        run: |
          az acr login --name contoso --expose-token --output tsv --query accessToken \
            | helm registry login contoso.azurecr.io \
                --username 00000000-0000-0000-0000-000000000000 --password-stdin

      - name: Deploy
        run: |
          helm upgrade --install orders-api oci://contoso.azurecr.io/helm/orders-api \
            --version 1.4.2 --namespace orders \
            -f deploy/values-prod.yaml --set image.tag=${{ github.sha }} \
            --rollback-on-failure --wait --timeout 10m
```

Notes: the ACR token from `az acr login --expose-token` is valid for about three hours, which is
fine for one job. Use a GitHub environment with required reviewers for production. Pin action
versions (I pin to the major version here for readability; pinning to a commit SHA is stricter).

### GitOps with Flux

For many clusters I prefer pull-based GitOps with the `microsoft.flux` cluster extension. It
installs the Flux source, kustomize, helm and notification controllers into the `flux-system`
namespace (cluster scope only), and the extension itself is free on AKS. Flux `HelmRelease`
objects then reconcile charts from ACR without CI needing cluster credentials.

```bash
# Illustrative: install the Flux extension and point it at a Git repository
az k8s-extension create --resource-group rg-contoso-aks-prod --cluster-name aks-contoso-prod \
  --cluster-type managedClusters --name flux --extension-type microsoft.flux

az k8s-configuration flux create --resource-group rg-contoso-aks-prod \
  --cluster-name aks-contoso-prod --cluster-type managedClusters \
  --name platform --namespace flux-system --scope cluster \
  --url https://github.com/contoso/platform-config --branch main \
  --kustomization name=apps path=./clusters/prod prune=true
```

Pick one owner per release: if Flux manages `orders-api`, stop running `helm upgrade` for it from
CI, or the two will undo each other.

## Secrets

Keep secrets in Azure Key Vault and mount them with the **Azure Key Vault provider for Secrets Store
CSI Driver** add-on (`azure-keyvault-secrets-provider`), authenticated with Workload ID. The
identity needs **Key Vault Secrets User** for secrets (and **Key Vault Certificate User** for keys
and certificates).

```yaml
# Illustrative: SecretProviderClass using Workload ID (ship it in the chart)
apiVersion: secrets-store.csi.x-k8s.io/v1
kind: SecretProviderClass
metadata:
  name: orders-api-kv
  namespace: orders
spec:
  provider: azure
  parameters:
    usePodIdentity: "false"
    clientID: "00000000-0000-0000-0000-000000000000"
    keyvaultName: kv-contoso-prod
    tenantId: "00000000-0000-0000-0000-000000000000"
    objects: |
      array:
        - |
          objectName: orders-db-password
          objectType: secret
```

Mount it in the pod with a `csi` volume (driver `secrets-store.csi.k8s.io`, `readOnly: true`,
`volumeAttributes.secretProviderClass: orders-api-kv`). Things to know:

- Rotation is off by default. When enabled, the default poll interval is 2 minutes. Files mounted
  with `subPath` never update, and apps must re-read the file to see a new value.
- Syncing to a Kubernetes Secret (`secretObjects`) is optional; it is convenient for env vars but puts
  the value back into etcd. I only use it when an app cannot read files.
- Never put secrets in `values.yaml` or `--set`: they are stored in the release Secret and in your
  shell history.

## Step by step setup (Terraform + CLI)

Illustrative Terraform with hashicorp/helm `~> 3.3` (3.3.0 was the latest when checked) and
hashicorp/azurerm `~> 5.16`. It assumes the cluster from [Pods on AKS](/docs/cloud/azure/containers-aks/aks-pods)
with Microsoft Entra ID integration and local accounts disabled, so the provider authenticates with
kubelogin instead of a client certificate.

```hcl
# Illustrative: Helm provider against an Entra ID enabled AKS cluster
terraform {
  required_version = ">= 1.6"
  required_providers {
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "~> 5.16"
    }
    helm = {
      source  = "hashicorp/helm"
      version = "~> 3.3"
    }
  }
}

provider "azurerm" {
  features {}
  subscription_id = "00000000-0000-0000-0000-000000000000"
}

data "azurerm_kubernetes_cluster" "main" {
  name                = "aks-contoso-prod"
  resource_group_name = "rg-contoso-aks-prod"
}

provider "helm" {
  kubernetes = {
    host                   = data.azurerm_kubernetes_cluster.main.kube_config[0].host
    cluster_ca_certificate = base64decode(data.azurerm_kubernetes_cluster.main.kube_config[0].cluster_ca_certificate)
    exec = {
      api_version = "client.authentication.k8s.io/v1beta1"
      command     = "kubelogin"
      # 6dae42f8-... is the well known AKS Microsoft Entra server application ID
      args = ["get-token", "--login", "azurecli", "--server-id", "6dae42f8-4368-4678-94ff-3960e28e3630"]
    }
  }
}

resource "helm_release" "orders_api" {
  name             = "orders-api"
  namespace        = "orders"
  create_namespace = true
  repository       = "oci://contoso.azurecr.io/helm"
  chart            = "orders-api"
  version          = "1.4.2"

  values = [file("${path.module}/values-prod.yaml")]

  set = [
    {
      name  = "image.tag"
      value = "1.4.2"
    }
  ]

  atomic          = true
  cleanup_on_fail = true
  wait            = true
  timeout         = 600
  max_history     = 10
}
```

The provider reads OCI credentials from the Helm registry config file (the same one
`helm registry login` writes), or from a `registries` list in the provider block. I run
`helm registry login` in the pipeline before `terraform apply`, rather than storing a registry
password in state.

My split: Terraform owns the cluster, identities and platform charts that rarely change (for example
the ALB Controller); application charts are released by CI or Flux. Terraform state would otherwise
hold every values change of every app, and a failed app deploy would block infrastructure changes.

The CLI path end to end, also illustrative (bash):

```bash
# 1. Package and push the chart to ACR (Helm 4: registry login takes the domain only)
az acr login --name contoso --expose-token --output tsv --query accessToken \
  | helm registry login contoso.azurecr.io \
      --username 00000000-0000-0000-0000-000000000000 --password-stdin
helm lint ./orders-api
helm package ./orders-api            # creates orders-api-1.4.2.tgz
helm push orders-api-1.4.2.tgz oci://contoso.azurecr.io/helm

# 2. Connect to the cluster with Entra ID
az aks get-credentials --resource-group rg-contoso-aks-prod --name aks-contoso-prod
kubelogin convert-kubeconfig -l azurecli

# 3. Preview, then install or upgrade
helm template orders-api oci://contoso.azurecr.io/helm/orders-api --version 1.4.2 \
  -f values-prod.yaml --set image.tag=1.4.2 > rendered.yaml
helm upgrade --install orders-api oci://contoso.azurecr.io/helm/orders-api \
  --version 1.4.2 --namespace orders --create-namespace \
  -f values-prod.yaml --set image.tag=1.4.2 \
  --rollback-on-failure --wait --timeout 10m

# 4. Verify
helm status orders-api -n orders
kubectl -n orders rollout status deployment/orders-api
```

## Limits

| Item | Limit or behaviour |
| --- | --- |
| Release name length | 53 characters |
| Release Secret size | About 1 MiB (Kubernetes Secret limit); very large charts can hit it |
| Release history | `--history-max` CLI default 10; Terraform `max_history` default 0 (unlimited) |
| Helm 4.3 Kubernetes support | 1.34 to 1.37 |
| Helm 3 support | Security fixes until 10 February 2027 |
| CRDs in `crds/` | Installed once, never upgraded or deleted by Helm |
| Terraform `helm_release` timeout | 300 seconds by default |
| Flux extension | Cluster scope only, installed in `flux-system` |
| App routing add-on | Up to 5 Azure DNS zones per add-on |

## Cost notes

- Helm itself is free. The costs are where charts live and what they create.
- Charts in ACR count against registry storage like images; they are small, but old versions add up.
  Use retention and purge (see [ACR for images and Helm charts](/docs/cloud/azure/containers-aks/acr-oci-registry)).
- Ingress choice changes the bill: AGC is a separately billed Azure resource, while the application
  routing add-on runs inside your nodes and uses an Azure Load Balancer.
- The Flux extension is free on AKS; you pay for the node capacity its controllers use.
- Every chart that creates a `LoadBalancer` Service creates Azure load balancer rules and public IPs.
  Review `helm template` output for those before you install third party charts.

## Security best practices

- Store charts in your own ACR and install by version, or by digest with Helm 4; do not install
  directly from public chart repositories in production.
- Sign charts and images and verify signatures in the cluster (see the signing section of
  [ACR for images and Helm charts](/docs/cloud/azure/containers-aks/acr-oci-registry)).
- CI signs in with OpenID Connect; no client secrets, no admin user on ACR, no cluster admin
  kubeconfig.
- Give the deploy identity a namespace scoped Kubernetes role, not cluster admin.
- Keep secrets out of values; use Key Vault with the CSI driver and Workload ID.
- Review third party charts before installing: `helm template` and look for cluster wide RBAC,
  privileged pods and host mounts.
- Restrict who can read Secrets in release namespaces, since release Secrets contain the full
  rendered manifests and values.

## Troubleshooting

| Symptom | Likely cause | What to check |
| --- | --- | --- |
| `UPGRADE FAILED: another operation (install/upgrade/rollback) is in progress` | A previous release was interrupted and is stuck in `pending-upgrade` or `pending-install` | `helm history`; `helm rollback` to the last `deployed` revision; as a last resort delete the newest `sh.helm.release.v1` Secret that is in a pending state |
| `401 Unauthorized` or `403` on `helm pull` or `helm push` | Expired ACR token, missing AcrPull/AcrPush (or ABAC repository roles), registry firewall | Re-run `helm registry login`; role assignments; network rules and private endpoint DNS |
| `helm registry login` fails after moving to Helm 4 | A full URL was passed | Pass only `contoso.azurecr.io` |
| Release times out with `--wait` | Pods never become Ready (image pull, probes, Pending pods) | `kubectl describe pod`, events, see [Pods on AKS troubleshooting](/docs/cloud/azure/containers-aks/aks-pods#troubleshooting) |
| `rendered manifests contain a resource that already exists` | Resource created outside Helm or by another release | Adopt it with the right labels and annotations or `take_ownership` in Terraform, or delete it |
| Field conflicts after moving to Helm 4 | Server-side apply conflicts with another field manager | Check `managedFields`; keep the release on client-side apply until resolved |
| CRD changes not applied | Helm never upgrades CRDs in `crds/` | Apply CRDs separately |
| `exec: executable kubelogin not found` | kubelogin missing on the runner or Terraform host | Install kubelogin (`azure/use-kubelogin` or `az aks install-cli`) |
| Flux `HelmRelease` not reconciling | Source not ready, wrong chart version, auth to ACR | `kubectl -n flux-system get helmreleases,ocirepositories`, Flux controller logs |

## Common pitfalls

| Pitfall | Why it hurts | Fix |
| --- | --- | --- |
| Still running Helm 3 in CI | No updates after February 2027 | Move to Helm 4 and rename deprecated flags |
| Secrets in values files | Stored in Git and in release Secrets | Key Vault with the CSI driver |
| Installing ingress-nginx from the community chart | Upstream maintenance ended in March 2026 | App routing Gateway API or AGC |
| Chart plus add-on for the same component | Duplicate controllers and CRD conflicts | Use the add-on or extension |
| `latest` image tag in values | Releases are not reproducible and rollback does nothing | `required` image tag, set by CI |
| Unlimited release history in Terraform | Secrets pile up in the namespace | Set `max_history` |
| Terraform managing app releases | Slow plans, app failures block infra | CI or Flux for apps |
| Flux and CI both upgrading a release | Endless drift and surprise rollbacks | One owner per release |
| Expecting CRDs to upgrade | Old CRD schema silently stays | Separate CRD lifecycle |

## Production checklist

- [ ] Helm 4 pinned in CI, inside the supported Kubernetes window for the AKS version.
- [ ] Charts and images in your own ACR; installs pinned by version or digest.
- [ ] One chart per service, values per environment in Git, `values.schema.json` present.
- [ ] `--rollback-on-failure --wait --timeout` and `--history-max` on every upgrade.
- [ ] CI signs in with OpenID Connect; namespace scoped deploy role; no admin kubeconfig.
- [ ] Secrets from Key Vault through the CSI driver add-on with Workload ID.
- [ ] Ingress on the app routing Gateway API implementation, AGC or Istio; no ingress-nginx chart.
- [ ] Add-ons or extensions used where they exist; self-managed charts listed with an owner.
- [ ] CRD upgrade process documented.
- [ ] One release owner (CI, Flux or Terraform) per release.

## References

- [Helm 4 overview](https://helm.sh/docs/overview/)
- [Helm 4 released](https://helm.sh/blog/helm-4-released/)
- [Helm 3 end of life](https://helm.sh/blog/helm-v3-end-of-life/)
- [Helm version support policy](https://helm.sh/docs/topics/version_skew/)
- [Install existing applications with Helm in AKS](https://learn.microsoft.com/en-us/azure/aks/kubernetes-helm)
- [Push and pull Helm charts to Azure Container Registry](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-helm-repos)
- [Ingress in AKS](https://learn.microsoft.com/en-us/azure/aks/concepts-network-ingress)
- [Managed NGINX ingress with the application routing add-on](https://learn.microsoft.com/en-us/azure/aks/app-routing)
- [What is Application Gateway for Containers?](https://learn.microsoft.com/en-us/azure/application-gateway/for-containers/overview)
- [Deploy the ALB Controller as an AKS add-on](https://learn.microsoft.com/en-us/azure/application-gateway/for-containers/quickstart-deploy-application-gateway-for-containers-alb-controller-addon)
- [Ingress NGINX retirement (Kubernetes blog)](https://kubernetes.io/blog/2025/11/11/ingress-nginx-retirement/)
- [Add-ons, extensions and other integrations with AKS](https://learn.microsoft.com/en-us/azure/aks/integrations)
- [Cluster extensions for AKS](https://learn.microsoft.com/en-us/azure/aks/cluster-extensions)
- [GitOps with Flux v2 for AKS and Azure Arc](https://learn.microsoft.com/en-us/azure/azure-arc/kubernetes/conceptual-gitops-flux2)
- [Use the Azure Key Vault provider for Secrets Store CSI Driver in AKS](https://learn.microsoft.com/en-us/azure/aks/csi-secrets-store-driver)
- [Use GitHub Actions to connect to Azure with OpenID Connect](https://learn.microsoft.com/en-us/azure/developer/github/connect-from-azure-openid-connect)
- [Azure/login action](https://github.com/Azure/login)
- [Azure/setup-helm action](https://github.com/Azure/setup-helm)
- [Azure/use-kubelogin action](https://github.com/Azure/use-kubelogin)
- [kubelogin](https://github.com/Azure/kubelogin)
- [Terraform: helm provider](https://registry.terraform.io/providers/hashicorp/helm/latest/docs)
- [Terraform: helm_release](https://registry.terraform.io/providers/hashicorp/helm/latest/docs/resources/release)
- [helm-diff plugin](https://github.com/databus23/helm-diff)
