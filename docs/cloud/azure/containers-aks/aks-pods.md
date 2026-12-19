---
sidebar_position: 1
description: Production notes for running pods on Azure Kubernetes Service, covering scheduling, Azure CNI Overlay networking, Microsoft Entra Workload ID, pod security and observability.
author: ShigureDD
tags:
  - Azure
  - Kubernetes
  - AKS
  - Pods
keywords:
  - Azure Kubernetes Service
  - AKS pods
  - Azure CNI Overlay
  - Microsoft Entra Workload ID
  - node auto-provisioning
  - AKS Automatic
  - PodDisruptionBudget
  - Pod Security Admission
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# Pods on Azure Kubernetes Service

This is the setup I use for application pods on Azure Kubernetes Service (AKS): Deployments with
honest resource requests, probes and graceful shutdown, spread across availability zones on user node
pools, Azure CNI Overlay networking, and Microsoft Entra Workload ID instead of secrets for Azure
access. The AWS version of this page is [Pods on Amazon EKS](/docs/cloud/aws/containers-eks/eks-pods),
and the two follow the same structure so you can compare them side by side.

:::note Checked against the official docs
Checked against Microsoft Learn, kubernetes.io and the Terraform Registry in December 2026. AKS
moves quickly: confirm versions, defaults and preview status before you copy anything into
production. All code on this page is illustrative and was not run against a real subscription.
:::

## What it is and when to use it

A pod is the smallest deployable unit in Kubernetes: one or more containers that share a network
namespace and volumes, scheduled together onto one node. On AKS, Microsoft runs the control plane and
you run the nodes (VM Scale Sets in node pools), unless you choose AKS Automatic, where node
management is also handled for you.

Use AKS pods when:

- You run several services that benefit from a shared platform: one ingress, one policy engine, one
  observability stack, Helm based releases (see [Helm on AKS](/docs/cloud/azure/containers-aks/helm-on-aks)).
- You need Kubernetes portability, custom controllers or operators, or fine control over scheduling.
- Your team is ready to own cluster upgrades (AKS community versions are supported for about one
  year, see Limits).

Do not reach for AKS when a single web app or API would fit a simpler service. For that, see
[Azure App Service](/docs/cloud/azure/app-service) and
[Choose an Azure compute service](/docs/cloud/azure/choose-an-azure-compute-service). The AWS side of
the same decision is covered in [EKS vs ECS](/docs/cloud/aws/compute/eks-vs-ecs).

## Architecture

```mermaid
flowchart LR
    U((Users)) --> IN["Ingress or Gateway"]
    subgraph AKS["AKS cluster (East Asia)"]
        IN --> SVC[Service]
        subgraph SYS["System node pool"]
            DNS[CoreDNS]
        end
        subgraph USR["User node pool (zones 1, 2, 3)"]
            SVC --> P1["Pod (zone 1)"]
            SVC --> P2["Pod (zone 2)"]
            SVC --> P3["Pod (zone 3)"]
        end
    end
    P1 -. "Workload ID token" .-> ENTRA[Microsoft Entra ID]
    ENTRA -. "access token" .-> KV[(Azure Key Vault)]
    ACR[(Azure Container Registry)] -. "image pull (kubelet identity)" .-> USR
```

Two identities matter and they are different: the kubelet identity pulls images from Azure
Container Registry (see [ACR for images and Helm charts](/docs/cloud/azure/containers-aks/acr-oci-registry)),
while your application code uses a Workload ID managed identity to call Azure services.

## Pod basics for production

### Deployments, not bare pods

Never run a bare `Pod` object for a workload you care about. A bare pod is not recreated when its
node is drained, upgraded or evicted. Use a `Deployment` (stateless), `StatefulSet` (stable identity
and storage) or `Job` (run to completion). AKS upgrades and node image updates drain nodes
regularly, so anything not owned by a controller simply disappears.

### Requests, limits and QoS

The scheduler places pods using **requests**; the kubelet enforces **limits**. The combination
decides the pod's Quality of Service (QoS) class:

| QoS class | When | Behaviour under node memory pressure |
| --- | --- | --- |
| Guaranteed | Every container sets CPU and memory requests equal to limits | Evicted last |
| Burstable | At least one request or limit set, but not Guaranteed | Evicted after BestEffort |
| BestEffort | No requests or limits at all | Evicted first |

What I do in practice: always set CPU and memory requests from observed usage, set a memory limit
equal to the memory request for most services (memory is not compressible, and an OOM kill is easier
to reason about than a noisy node), and leave CPU limits off unless a workload is known to be
abusive, because CPU limits cause throttling even when the node is idle.

### Probes

- **startupProbe**: protects slow starting apps; liveness and readiness are not run until it
  succeeds.
- **readinessProbe**: controls whether the pod receives traffic from Services. Fail it during
  warm up and when a dependency the pod cannot work without is down.
- **livenessProbe**: restarts a stuck container. Keep it cheap and local (do not check the
  database here), or one slow dependency restarts your whole fleet.

### Graceful shutdown

When a pod is deleted, Kubernetes removes it from Service endpoints and sends SIGTERM at roughly the
same time. Load balancers and ingress controllers can still send requests for a few seconds. The
pattern I use:

1. A `preStop` hook that sleeps for 5 to 15 seconds so endpoint removal propagates first.
2. The app handles SIGTERM: stop accepting new connections, finish in flight requests, exit.
3. `terminationGracePeriodSeconds` larger than the preStop sleep plus the longest request (the
   default is 30 seconds, and the preStop time counts against it).

## Scheduling and placement

### System and user node pools

AKS has two node pool modes. **System** node pools host critical pods such as CoreDNS and
metrics-server and must run Linux; **user** node pools host your applications and can run Linux or
Windows. A production cluster with a single system pool needs at least two nodes, and Microsoft
recommends at least three. Taint the system pool with `CriticalAddonsOnly=true:NoSchedule` (in
Terraform, `only_critical_addons_enabled = true`) so application pods land on user pools. System
pools must support at least 30 pods per node.

### Node auto-provisioning and the cluster autoscaler

You have two ways to add nodes automatically:

| Option | How it works | When I use it |
| --- | --- | --- |
| Cluster autoscaler | Scales each node pool between `min_count` and `max_count` based on pending pods | Predictable workloads, a few well known VM sizes, Windows pools |
| Node auto-provisioning (NAP) | AKS runs Karpenter for you; it picks VM sizes from `NodePool` and `AKSNodeClass` resources | Mixed workloads, bin packing and cost optimisation on Linux |

NAP does not support Windows node pools. Do not let the cluster autoscaler and NAP manage the same
capacity.

### AKS Automatic

AKS Automatic is a generally available cluster mode with production defaults preconfigured: NAP,
managed system node pools, Azure CNI Overlay powered by Cilium, Workload ID and the OIDC issuer,
automatic upgrades, deployment safeguards and baseline Pod Security Standards enforced through
Azure Policy, plus Managed Prometheus and Container insights. Microsoft documents a pod readiness
SLA of 99.9% (pods ready within 5 minutes) for Automatic clusters. If you are starting fresh and do
not need unusual node configuration, start here; most of this page still applies because your pod
specs must pass the enforced safeguards. Availability of AKS Automatic in East Asia and Southeast
Asia: not verified, check the region list in the AKS Automatic docs before you plan on it.

### Availability zones and topology spread

East Asia (Hong Kong) and Southeast Asia (Singapore) both have three availability zones. Create node
pools across zones `1`, `2` and `3`, then spread replicas with `topologySpreadConstraints` on
`topology.kubernetes.io/zone` (and on `kubernetes.io/hostname` for node level spread). Zonal
disks (Azure Disk LRS) pin a pod to one zone, so stateful pods with LRS disks cannot fail over to
another zone; use ZRS disks or replicate at the application layer.

### Spot node pools

Spot node pools are cheap capacity that Azure can evict at any time. AKS adds the label
`kubernetes.azure.com/scalesetpriority: spot` and the taint
`kubernetes.azure.com/scalesetpriority=spot:NoSchedule`, so only pods with a matching toleration
(and ideally node affinity) land there. Priority and eviction policy can only be set when the pool is
created. Use spot pools for batch jobs, CI runners and dev environments, and keep at least the
minimum replicas of user facing services on regular nodes. Spot pools cannot be system pools.

### PodDisruptionBudgets

A PodDisruptionBudget (PDB) limits voluntary disruptions such as node drains during AKS upgrades.
Set `maxUnavailable: 1` (or `minAvailable` as a count lower than your replica count). A PDB that
allows zero disruptions, for example `minAvailable: 100%` or `minAvailable: 1` on a single replica
Deployment, blocks node drains and stalls cluster upgrades.

## Pod networking

AKS offers several network models. This is how they compare today:

| Model | Pod IPs come from | Status | My take |
| --- | --- | --- | --- |
| Azure CNI Overlay | A private pod CIDR separate from the VNet; each node gets a /24 | Recommended for most scenarios; the az CLI default | Default choice: saves VNet IP space |
| Azure CNI Pod Subnet | A dedicated VNet subnet for pods (flat, routable) | Recommended flat option | When other VNet resources must reach pod IPs directly, or for legacy virtual nodes |
| Azure CNI Node Subnet | The node subnet | Legacy | Avoid for new clusters |
| kubenet | Overlay style pod CIDR with route tables | Retires on 31 March 2028 | Migrate existing clusters to Overlay |

Important details for Overlay:

- Each node takes a /24 from the pod CIDR, so a /16 pod CIDR supports 256 nodes. Plan the pod CIDR
  for your maximum node count, not today's.
- Max pods per node: up to 250, minimum 10, with 110 the recommended maximum for Windows nodes.
  The docs disagree on the default (the Overlay page says 250, the quotas page and az CLI help say 30
  for Azure CNI), so I always set `max_pods` explicitly.
- Pod egress traffic is SNATed to the node IP. If a firewall must allow pod traffic, allow the node
  subnet, or use the egress gateway or NAT gateway pattern.
- The pod CIDR, service CIDR and VNet ranges must not overlap with each other or with peered
  networks.
- Migration from kubenet to Overlay is a one way, in place update
  (`az aks update --network-plugin azure --network-plugin-mode overlay --pod-cidr ...`).

:::warning Terraform default
In the azurerm provider, if you omit the `network_profile` block, AKS is created with **kubenet**.
Always set `network_plugin = "azure"` and `network_plugin_mode = "overlay"` explicitly.
:::

## Azure permissions for pods

Use **Microsoft Entra Workload ID**. The old pod-managed identity (AAD Pod Identity) was deprecated in
October 2022, the open source project was archived in September 2023, and the managed add-on
support window ended in September 2025. Do not build anything new on it.

How Workload ID works:

```mermaid
sequenceDiagram
    participant P as Pod
    participant K as AKS OIDC issuer
    participant E as Microsoft Entra ID
    participant V as Azure Key Vault
    P->>P: Read projected service account token
    P->>E: Exchange token (federated credential)
    E->>K: Validate token against issuer keys
    E-->>P: Entra access token for the managed identity
    P->>V: Call API with access token
```

1. Enable the OIDC issuer and Workload ID on the cluster.
2. Create a user-assigned managed identity and grant it Azure RBAC roles (for example Key Vault
   Secrets User on one vault).
3. Create a federated identity credential on that identity with the cluster's issuer URL, the
   subject `system:serviceaccount:<namespace>:<service-account>` and the audience
   `api://AzureADTokenExchange`.
4. Annotate the Kubernetes ServiceAccount with `azure.workload.identity/client-id` and label the pod
   template with `azure.workload.identity/use: "true"`. The label is required; without it the
   mutating webhook does not inject the token.
5. Use a current Azure Identity SDK (`DefaultAzureCredential` or `WorkloadIdentityCredential`). Read
   the token path from `AZURE_FEDERATED_TOKEN_FILE`; do not hard-code it.

Things that bite: a user-assigned identity can hold at most 20 federated identity credentials (one
per cluster, namespace and service account combination), so one identity cannot be federated to an
unlimited number of clusters. Microsoft documents identity bindings for large fleets that share an
identity; I have not verified their status, so check the docs. New federated credentials take a few
seconds to minutes to propagate (`AADSTS70021` in the meantime). Pods pick up ServiceAccount
annotation changes only after a restart. Federated credentials on user-assigned identities are
supported in East Asia and Southeast Asia (the considerations page lists only Malaysia South as
unsupported at the time of checking).

## Virtual nodes

Virtual nodes burst pods into Azure Container Instances without managing VMs. The legacy virtual
nodes add-on requires flat Azure CNI networking (not Overlay) and has a long list of limitations, for
example no VNet peering and no network policies for those pods. Microsoft now points new users to
Virtual Nodes v2, delivered as a cluster extension and in preview at the time of checking. I treat
virtual nodes as a niche tool for spiky batch work, not as a default runtime for services.

## Pod security

- **Pod Security Admission (PSA)** is enabled by default on AKS. Label namespaces with
  `pod-security.kubernetes.io/enforce: restricted` (or `baseline` where a workload genuinely needs
  more), and use `warn` and `audit` labels when you roll it out.
- **Azure Policy for AKS** (Gatekeeper based) is the enterprise option: assign the built-in
  "Kubernetes cluster pod security baseline standards for Linux-based workloads" initiative, start in
  `audit`, then move to `deny`.
- In every pod spec: `runAsNonRoot: true`, `allowPrivilegeEscalation: false`, drop all
  capabilities, `readOnlyRootFilesystem: true` with an `emptyDir` for scratch space, and
  `seccompProfile: RuntimeDefault`.
- Set `automountServiceAccountToken: false` on ServiceAccounts that do not call the Kubernetes API.
  Workload ID still works because it uses its own projected token.

## Observability

- **Container insights** collects stdout and stderr logs and Kubernetes events into a Log Analytics
  workspace through the Azure Monitor agent.
- **Azure Monitor managed service for Prometheus** scrapes metrics, keeps them for up to 18 months
  and plugs into Azure Managed Grafana.
- Control plane logs (API server, audit) are resource logs: send them to Log Analytics with a
  diagnostic setting. Audit logs can be large, so pick categories deliberately.
- Log ingestion is usually the biggest monitoring cost; filter noisy namespaces and use the cheaper
  log tiers where they fit.

## Sample manifests

Illustrative manifests for an `orders-api` service. The namespace enforces the `restricted` Pod
Security Standard.

```yaml
# Illustrative: namespace with Pod Security Admission labels
apiVersion: v1
kind: Namespace
metadata:
  name: orders
  labels:
    pod-security.kubernetes.io/enforce: restricted
    pod-security.kubernetes.io/warn: restricted
---
# ServiceAccount bound to a user-assigned managed identity via Workload ID
apiVersion: v1
kind: ServiceAccount
metadata:
  name: orders-api
  namespace: orders
  annotations:
    azure.workload.identity/client-id: "00000000-0000-0000-0000-000000000000"
automountServiceAccountToken: false
```

```yaml
# Illustrative: Deployment with probes, graceful shutdown, zone spread and Workload ID
apiVersion: apps/v1
kind: Deployment
metadata:
  name: orders-api
  namespace: orders
spec:
  replicas: 3
  revisionHistoryLimit: 5
  selector:
    matchLabels:
      app: orders-api
  template:
    metadata:
      labels:
        app: orders-api
        azure.workload.identity/use: "true"
    spec:
      serviceAccountName: orders-api
      terminationGracePeriodSeconds: 45
      securityContext:
        runAsNonRoot: true
        seccompProfile:
          type: RuntimeDefault
      topologySpreadConstraints:
        - maxSkew: 1
          topologyKey: topology.kubernetes.io/zone
          whenUnsatisfiable: DoNotSchedule
          labelSelector:
            matchLabels:
              app: orders-api
        - maxSkew: 1
          topologyKey: kubernetes.io/hostname
          whenUnsatisfiable: ScheduleAnyway
          labelSelector:
            matchLabels:
              app: orders-api
      containers:
        - name: api
          image: contoso.azurecr.io/orders-api:1.4.2
          ports:
            - containerPort: 8080
          env:
            - name: KEY_VAULT_URL
              value: https://kv-contoso-prod.vault.azure.net/
          resources:
            requests:
              cpu: 250m
              memory: 512Mi
            limits:
              memory: 512Mi
          startupProbe:
            httpGet:
              path: /healthz
              port: 8080
            periodSeconds: 5
            failureThreshold: 30
          readinessProbe:
            httpGet:
              path: /ready
              port: 8080
            periodSeconds: 5
          livenessProbe:
            httpGet:
              path: /healthz
              port: 8080
            periodSeconds: 10
            failureThreshold: 3
          lifecycle:
            preStop:
              sleep:
                seconds: 10
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities:
              drop: ["ALL"]
          volumeMounts:
            - name: tmp
              mountPath: /tmp
      volumes:
        - name: tmp
          emptyDir: {}
```

```yaml
# Illustrative: PodDisruptionBudget and HorizontalPodAutoscaler
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: orders-api
  namespace: orders
spec:
  maxUnavailable: 1
  selector:
    matchLabels:
      app: orders-api
---
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: orders-api
  namespace: orders
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: orders-api
  minReplicas: 3
  maxReplicas: 12
  metrics:
    - type: Resource
      resource:
        name: cpu
        target:
          type: Utilization
          averageUtilization: 70
```

A pod that should run on spot nodes adds a toleration and a node affinity:

```yaml
# Illustrative: fragment of a pod template for a spot node pool
tolerations:
  - key: kubernetes.azure.com/scalesetpriority
    operator: Equal
    value: spot
    effect: NoSchedule
affinity:
  nodeAffinity:
    requiredDuringSchedulingIgnoredDuringExecution:
      nodeSelectorTerms:
        - matchExpressions:
            - key: kubernetes.azure.com/scalesetpriority
              operator: In
              values: ["spot"]
```

## Step by step setup (Terraform + CLI)

Illustrative Terraform with hashicorp/azurerm `~> 5.16` (5.16.0 was the latest release when
checked). It creates an Overlay cluster in East Asia with a tainted system pool, a zonal user pool,
a spot pool, and a Workload ID identity for `orders-api`.

```hcl
# Illustrative: AKS cluster with Azure CNI Overlay and Workload ID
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

variable "key_vault_id" {
  type        = string
  description = "Resource ID of the Key Vault the workload reads secrets from"
}

resource "azurerm_resource_group" "main" {
  name     = "rg-contoso-aks-prod"
  location = "eastasia"
}

resource "azurerm_virtual_network" "main" {
  name                = "vnet-contoso-prod"
  location            = azurerm_resource_group.main.location
  resource_group_name = azurerm_resource_group.main.name
  address_space       = ["10.0.0.0/16"]
}

resource "azurerm_subnet" "nodes" {
  name                 = "snet-aks-nodes"
  resource_group_name  = azurerm_resource_group.main.name
  virtual_network_name = azurerm_virtual_network.main.name
  address_prefixes     = ["10.0.0.0/22"]
}

resource "azurerm_kubernetes_cluster" "main" {
  name                = "aks-contoso-prod"
  location            = azurerm_resource_group.main.location
  resource_group_name = azurerm_resource_group.main.name
  dns_prefix          = "contoso-prod"
  kubernetes_version  = "1.36"
  sku_tier            = "Standard"

  oidc_issuer_enabled       = true
  workload_identity_enabled = true
  azure_policy_enabled      = true
  automatic_upgrade_channel = "patch"
  node_os_upgrade_channel   = "NodeImage"

  default_node_pool {
    name                         = "system"
    vm_size                      = "Standard_D4ds_v5"
    vnet_subnet_id               = azurerm_subnet.nodes.id
    zones                        = ["1", "2", "3"]
    auto_scaling_enabled         = true
    min_count                    = 3
    max_count                    = 5
    max_pods                     = 110
    only_critical_addons_enabled = true
    temporary_name_for_rotation  = "systemtmp"

    upgrade_settings {
      max_surge = "33%"
    }
  }

  identity {
    type = "SystemAssigned"
  }

  network_profile {
    network_plugin      = "azure"
    network_plugin_mode = "overlay"
    network_data_plane  = "cilium"
    network_policy      = "cilium"
    pod_cidr            = "10.244.0.0/16"
    service_cidr        = "10.245.0.0/16"
    dns_service_ip      = "10.245.0.10"
  }
}

resource "azurerm_kubernetes_cluster_node_pool" "apps" {
  name                  = "apps"
  kubernetes_cluster_id = azurerm_kubernetes_cluster.main.id
  mode                  = "User"
  vm_size               = "Standard_D4ds_v5"
  vnet_subnet_id        = azurerm_subnet.nodes.id
  zones                 = ["1", "2", "3"]
  auto_scaling_enabled  = true
  min_count             = 3
  max_count             = 12
  max_pods              = 110

  upgrade_settings {
    max_surge = "33%"
  }
}

resource "azurerm_kubernetes_cluster_node_pool" "spot" {
  name                  = "spot"
  kubernetes_cluster_id = azurerm_kubernetes_cluster.main.id
  mode                  = "User"
  vm_size               = "Standard_D4ds_v5"
  vnet_subnet_id        = azurerm_subnet.nodes.id
  zones                 = ["1", "2", "3"]
  priority              = "Spot"
  eviction_policy       = "Delete"
  spot_max_price        = -1
  auto_scaling_enabled  = true
  min_count             = 0
  max_count             = 10
  max_pods              = 110

  node_labels = {
    "kubernetes.azure.com/scalesetpriority" = "spot"
  }
  node_taints = ["kubernetes.azure.com/scalesetpriority=spot:NoSchedule"]
}

# Workload ID: one user-assigned identity per workload
resource "azurerm_user_assigned_identity" "orders_api" {
  name                = "id-orders-api-prod"
  location            = azurerm_resource_group.main.location
  resource_group_name = azurerm_resource_group.main.name
}

resource "azurerm_federated_identity_credential" "orders_api" {
  name                      = "aks-contoso-prod-orders-api"
  user_assigned_identity_id = azurerm_user_assigned_identity.orders_api.id
  issuer                    = azurerm_kubernetes_cluster.main.oidc_issuer_url
  subject                   = "system:serviceaccount:orders:orders-api"
  audience                  = ["api://AzureADTokenExchange"]
}

resource "azurerm_role_assignment" "orders_api_kv" {
  scope                = var.key_vault_id
  role_definition_name = "Key Vault Secrets User"
  principal_id         = azurerm_user_assigned_identity.orders_api.principal_id
}

output "orders_api_client_id" {
  value = azurerm_user_assigned_identity.orders_api.client_id
}
```

The CLI equivalent, also illustrative (bash):

```bash
# 1. Cluster with Overlay, OIDC issuer and Workload ID
az aks create \
  --resource-group rg-contoso-aks-prod \
  --name aks-contoso-prod \
  --location eastasia \
  --tier standard \
  --kubernetes-version 1.36 \
  --network-plugin azure \
  --network-plugin-mode overlay \
  --pod-cidr 10.244.0.0/16 \
  --zones 1 2 3 \
  --max-pods 110 \
  --enable-oidc-issuer \
  --enable-workload-identity \
  --generate-ssh-keys

# 2. Identity and federated credential
az identity create --resource-group rg-contoso-aks-prod --name id-orders-api-prod
AKS_OIDC_ISSUER=$(az aks show --resource-group rg-contoso-aks-prod --name aks-contoso-prod \
  --query "oidcIssuerProfile.issuerUrl" --output tsv)
az identity federated-credential create \
  --name aks-contoso-prod-orders-api \
  --identity-name id-orders-api-prod \
  --resource-group rg-contoso-aks-prod \
  --issuer "$AKS_OIDC_ISSUER" \
  --subject system:serviceaccount:orders:orders-api \
  --audience api://AzureADTokenExchange

# 3. Deploy the manifests
az aks get-credentials --resource-group rg-contoso-aks-prod --name aks-contoso-prod
kubectl apply -f namespace-and-sa.yaml -f deployment.yaml -f pdb-hpa.yaml
kubectl -n orders rollout status deployment/orders-api
```

## Limits

Verified against the AKS quotas, networking and Workload ID docs in December 2026. Some limits can
be raised through the Azure portal Quotas page.

| Item | Limit |
| --- | --- |
| Nodes per cluster (VM Scale Sets, Standard Load Balancer) | 5,000 across all node pools |
| Nodes per node pool | 1,000 |
| Node pools per cluster | 100 |
| Max pods per node (Azure CNI, including Overlay) | 250 (Windows: 110 recommended) |
| Min pods per node (Overlay) | 10; system pools must support at least 30 |
| Pod CIDR slice per node (Overlay) | /24 |
| Load balanced Services per cluster (Standard Load Balancer) | 300 |
| Federated identity credentials per managed identity | 20 |
| Free tier cluster size | Up to 1,000 nodes, 10 or fewer recommended |
| Community Kubernetes version support | About 12 months per minor; LTS adds a second year (Premium tier) |

## Cost notes

- The AKS control plane is free on the Free tier; the Standard tier (financially backed API server
  SLA) and Premium tier (adds Long Term Support) are charged per cluster hour. See
  [AKS pricing](https://azure.microsoft.com/en-us/pricing/details/kubernetes-service/).
- Nodes are billed as normal VMs plus managed disks. Right-sized requests matter more than anything
  else, because requests decide how many nodes you need.
- Spot node pools can be much cheaper but are evictable; NAP helps with bin packing.
- Cross-zone traffic and NAT gateway or load balancer data processing appear on the bill; watch
  chatty services spread across zones.
- Log Analytics ingestion from Container insights is often the surprise line item.

## Security best practices

- Use Workload ID for Azure access; never put client secrets or storage keys in pod env vars.
- One managed identity per workload, with the narrowest role at the narrowest scope.
- Enforce PSA `restricted` per namespace, and add Azure Policy in `deny` mode once audit results are
  clean.
- Disable local accounts and use Microsoft Entra ID with Kubernetes RBAC for human access.
- Keep a network policy engine on (Cilium with the Azure CNI powered by Cilium data plane) and start
  with default deny per namespace.
- Pull images only from your own ACR, pinned by tag and preferably by digest.
- Keep node images patched with the `NodeImage` or `SecurityPatch` node OS upgrade channel and use
  planned maintenance windows.

## Troubleshooting

| Symptom | Likely cause | What to check |
| --- | --- | --- |
| `ImagePullBackOff` / `ErrImagePull` | Kubelet identity lacks AcrPull (or Container Registry Repository Reader on ABAC registries), wrong tag, private endpoint DNS | `kubectl describe pod`, `az aks check-acr --acr contoso.azurecr.io`, the image tag in ACR |
| Registry returns 401 or 403 | Missing role assignment, registry firewall or disabled public access without a private endpoint | Role assignments on the registry, network rules, DNS for `privatelink.azurecr.io` |
| `CrashLoopBackOff` | App exits on start, missing config, liveness probe too aggressive, read-only filesystem | `kubectl logs --previous`, probe timings, writable `emptyDir` mounts |
| `OOMKilled` | Memory limit below real usage | Container insights memory working set, raise request and limit together |
| Pod `Pending`, `Insufficient cpu` | Requests too large or autoscaler at `max_count` | `kubectl describe pod` events, node pool max, NAP NodePool limits |
| Pod `Pending`, `untolerated taint` | Pod scheduled toward the system or spot pool | Tolerations, node affinity, `CriticalAddonsOnly` taint |
| Pod `Pending`, volume node affinity conflict | Zonal disk in a zone with no capacity | Disk zone, use ZRS or zone aware node pools |
| Pods stuck `ContainerCreating` with IP errors | Pod Subnet exhausted (flat CNI) or max pods reached | Subnet free IPs, `max_pods`, move to Overlay |
| `AADSTS70021: No matching federated identity record` | Subject or issuer mismatch, or propagation delay | Namespace and ServiceAccount names in the subject, wait and retry |
| Workload ID token file missing | Pod label `azure.workload.identity/use` missing, or pod not restarted after SA change | Pod labels, `AZURE_FEDERATED_TOKEN_FILE` env var |
| Node drain hangs during upgrade | PDB allows zero disruptions | `kubectl get pdb -A`, fix `maxUnavailable` |
| `UPGRADE FAILED: another operation is in progress` | A Helm release is stuck in a pending state | See [Helm on AKS troubleshooting](/docs/cloud/azure/containers-aks/helm-on-aks#troubleshooting) |

## Common pitfalls

| Pitfall | Why it hurts | Fix |
| --- | --- | --- |
| Omitting `network_profile` in Terraform | Cluster is created with kubenet, which retires in March 2028 | Set Azure CNI Overlay explicitly |
| Pod CIDR sized for today | Each node needs a /24; the cluster stops scaling | Size the pod CIDR for the maximum node count |
| Apps on the system pool | Noisy apps starve CoreDNS | Taint system pool with `CriticalAddonsOnly` |
| No resource requests | Bin packing and autoscaling decisions are wrong | Requests on every container |
| CPU limits everywhere | Throttling and latency spikes | Memory limits yes, CPU limits only when needed |
| Bare pods or single replica services | Disappear or go down on every node upgrade | Deployments with at least 2 to 3 replicas and a PDB |
| Still using AAD Pod Identity | Deprecated and out of support | Migrate to Workload ID |
| Hard-coded token path | Breaks when the webhook changes the mount | Read `AZURE_FEDERATED_TOKEN_FILE` |
| Assuming the default max pods | Defaults differ by tool and docs | Set `max_pods` explicitly |
| Ignoring version support dates | Platform-initiated upgrades after end of support | Track the AKS release calendar and upgrade every few months |

## Production checklist

- [ ] Kubernetes version in community support (1.35 to 1.37 when checked), with an upgrade plan.
- [ ] Standard or Premium tier for production clusters.
- [ ] Azure CNI Overlay set explicitly; pod CIDR sized for maximum nodes; `max_pods` set.
- [ ] Tainted system pool of at least three nodes across zones; user pools across zones `1`, `2`, `3`.
- [ ] Every workload is a Deployment or StatefulSet with requests, probes, preStop and a PDB.
- [ ] Topology spread across zones and nodes.
- [ ] Workload ID with one identity per workload; no secrets in env vars.
- [ ] PSA `restricted` on application namespaces; Azure Policy baseline initiative assigned.
- [ ] Network policies with default deny.
- [ ] Container insights and Managed Prometheus on, with alerts and a log cost budget.
- [ ] Automatic patch upgrades and node image upgrades with maintenance windows.

## References

- [Supported Kubernetes versions in AKS](https://learn.microsoft.com/en-us/azure/aks/supported-kubernetes-versions)
- [Manage system node pools in AKS](https://learn.microsoft.com/en-us/azure/aks/use-system-pools)
- [Node auto-provisioning in AKS](https://learn.microsoft.com/en-us/azure/aks/node-auto-provisioning)
- [What is AKS Automatic?](https://learn.microsoft.com/en-us/azure/aks/intro-aks-automatic)
- [Add an Azure Spot node pool to an AKS cluster](https://learn.microsoft.com/en-us/azure/aks/spot-node-pool)
- [Azure CNI networking overview for AKS](https://learn.microsoft.com/en-us/azure/aks/concepts-network-cni-overview)
- [Azure CNI Overlay networking in AKS](https://learn.microsoft.com/en-us/azure/aks/concepts-network-azure-cni-overlay)
- [Use kubenet networking in AKS (retirement notice)](https://learn.microsoft.com/en-us/azure/aks/configure-kubenet)
- [Microsoft Entra Workload ID with AKS](https://learn.microsoft.com/en-us/azure/aks/workload-identity-overview)
- [Deploy and configure Workload ID on an AKS cluster](https://learn.microsoft.com/en-us/azure/aks/workload-identity-deploy-cluster)
- [Workload identity federation considerations](https://learn.microsoft.com/en-us/entra/workload-id/workload-identity-federation-considerations)
- [Use Pod Security Admission in AKS](https://learn.microsoft.com/en-us/azure/aks/use-psa)
- [Secure AKS clusters with Azure Policy](https://learn.microsoft.com/en-us/azure/aks/use-azure-policy)
- [Kubernetes monitoring in Azure Monitor](https://learn.microsoft.com/en-us/azure/azure-monitor/containers/kubernetes-monitoring-overview)
- [Azure Monitor managed service for Prometheus](https://learn.microsoft.com/en-us/azure/azure-monitor/metrics/prometheus-metrics-overview)
- [AKS quotas, VM sizes and regions](https://learn.microsoft.com/en-us/azure/aks/quotas-skus-regions)
- [Azure regions list (availability zones)](https://learn.microsoft.com/en-us/azure/reliability/regions-list)
- [Kubernetes: Pod Quality of Service classes](https://kubernetes.io/docs/concepts/workloads/pods/pod-qos/)
- [Kubernetes: Container lifecycle hooks](https://kubernetes.io/docs/concepts/containers/container-lifecycle-hooks/)
- [Kubernetes: Pod topology spread constraints](https://kubernetes.io/docs/concepts/scheduling-eviction/topology-spread-constraints/)
- [Kubernetes: Disruptions and PodDisruptionBudgets](https://kubernetes.io/docs/concepts/workloads/pods/disruptions/)
- [Kubernetes: Pod Security Standards](https://kubernetes.io/docs/concepts/security/pod-security-standards/)
- [Terraform: azurerm_kubernetes_cluster](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/kubernetes_cluster)
- [Terraform: azurerm_federated_identity_credential](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/federated_identity_credential)
- [AKS pricing](https://azure.microsoft.com/en-us/pricing/details/kubernetes-service/)
