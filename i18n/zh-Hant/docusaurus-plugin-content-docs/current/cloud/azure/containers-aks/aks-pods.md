---
sidebar_position: 1
description: 在 Azure Kubernetes Service 上運行 Pod 的生產環境筆記，涵蓋排程、Azure CNI Overlay 網絡、Microsoft Entra Workload ID、Pod 安全及可觀測性。
author: ShigureDD
tags:
  - Azure
  - Kubernetes
  - AKS
  - Pods
keywords:
  - Azure Kubernetes Service
  - AKS Pod
  - Azure CNI Overlay
  - Microsoft Entra Workload ID
  - 節點自動佈建（node auto-provisioning）
  - AKS Automatic
  - PodDisruptionBudget
  - Pod Security Admission
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# Azure Kubernetes Service 上的 Pod

這是我在 Azure Kubernetes Service（AKS）上運行應用程式 Pod 所用的設定：使用 Deployment，配以如實的資源
requests、probe 及優雅關閉（graceful shutdown），分佈於 user node pool 的多個可用區域，採用 Azure CNI Overlay
網絡，並以 Microsoft Entra Workload ID 取代 secret 來存取 Azure。本頁的 AWS 版本是
[Amazon EKS 上的 Pod](/docs/cloud/aws/containers-eks/eks-pods)，兩頁採用相同結構，方便你逐項對照。

:::note 已對照官方文件核對
已於 2026 年 12 月對照 Microsoft Learn、kubernetes.io 及 Terraform Registry 核對。AKS
變化很快：把任何內容複製到生產環境之前，請先確認版本、預設值及預覽狀態。本頁所有程式碼僅作示意，
並未在真實訂閱上執行過。
:::

## 是什麼及何時使用

Pod 是 Kubernetes 中最小的可部署單位：一個或多個共用網絡 namespace 及 volume 的容器，會一起被排程到同一個
節點上。在 AKS 上，Microsoft 負責運行控制平面，你負責運行節點（node pool 中的 VM Scale Sets），除非你選用
AKS Automatic，屆時節點管理亦會由平台代為處理。

在以下情況使用 AKS Pod：

- 你運行多個服務，並能受惠於共用平台：一個 ingress、一個政策引擎、一套可觀測性堆疊，以及基於 Helm 的
  release（見 [AKS 上的 Helm](/docs/cloud/azure/containers-aks/helm-on-aks)）。
- 你需要 Kubernetes 的可攜性、自訂 controller 或 operator，或對排程作精細控制。
- 你的團隊已準備好自行負責叢集升級（AKS 社群版本的支援期約為一年，見「限制」）。

如果單一網頁應用程式或 API 用更簡單的服務已足夠，就不要動用 AKS。相關內容請參閱
[Azure App Service](/docs/cloud/azure/app-service) 及
[選擇 Azure 運算服務](/docs/cloud/azure/choose-an-azure-compute-service)。AWS 方面的同一決策則見
[EKS 與 ECS 比較](/docs/cloud/aws/compute/eks-vs-ecs)。

## 架構

```mermaid
flowchart LR
    U(("使用者")) --> IN["Ingress 或 Gateway"]
    subgraph AKS["AKS 叢集（East Asia）"]
        IN --> SVC["Service"]
        subgraph SYS["System node pool"]
            DNS["CoreDNS"]
        end
        subgraph USR["User node pool（可用區域 1、2、3）"]
            SVC --> P1["Pod（可用區域 1）"]
            SVC --> P2["Pod（可用區域 2）"]
            SVC --> P3["Pod（可用區域 3）"]
        end
    end
    P1 -. "Workload ID token" .-> ENTRA["Microsoft Entra ID"]
    ENTRA -. "存取權杖" .-> KV[("Azure Key Vault")]
    ACR[("Azure Container Registry")] -. "拉取映像（kubelet identity）" .-> USR
```

有兩個身分很重要，而且兩者不同：kubelet identity 負責從 Azure Container Registry 拉取映像（見
[用 ACR 存放映像及 Helm chart](/docs/cloud/azure/containers-aks/acr-oci-registry)），
而你的應用程式碼則使用 Workload ID managed identity 呼叫 Azure 服務。

## 生產環境的 Pod 基礎

### 使用 Deployment，不要用裸 Pod

對於你在意的工作負載，切勿運行裸 `Pod` 物件。裸 Pod 在其節點被 drain、升級或驅逐時不會被重新建立。請使用
`Deployment`（無狀態）、`StatefulSet`（穩定身分及儲存）或 `Job`（執行至完成）。AKS 升級及節點映像更新會定期
drain 節點，因此任何不由 controller 擁有的東西都會直接消失。

### Requests、limits 及 QoS

排程器根據 **requests** 放置 Pod；kubelet 則強制執行 **limits**。兩者的組合決定 Pod 的服務品質（QoS）類別：

| QoS 類別 | 條件 | 節點記憶體壓力下的行為 |
| --- | --- | --- |
| Guaranteed | 每個容器都設定 CPU 及記憶體 requests，且等於 limits | 最後被驅逐 |
| Burstable | 至少設定了一個 request 或 limit，但不屬 Guaranteed | 在 BestEffort 之後被驅逐 |
| BestEffort | 完全沒有 requests 或 limits | 最先被驅逐 |

我實際的做法：一律根據觀察到的用量設定 CPU 及記憶體 requests；大部分服務把記憶體 limit 設成等於記憶體
request（記憶體不可壓縮，而 OOM kill 比一個吵鬧的節點更容易分析）；除非已知某工作負載會濫用資源，否則不設
CPU limits，因為即使節點閒置，CPU limits 亦會造成節流（throttling）。

### Probe

- **startupProbe**：保護啟動緩慢的應用程式；在它成功之前，liveness 及 readiness 都不會執行。
- **readinessProbe**：控制 Pod 是否從 Service 接收流量。在暖機期間，以及 Pod 賴以運作的依賴項停機時，
  讓它失敗。
- **livenessProbe**：重新啟動卡住的容器。保持它輕量且只檢查本地（不要在這裏檢查資料庫），否則一個緩慢的
  依賴項就會令你整批 Pod 重新啟動。

### 優雅關閉

當 Pod 被刪除時，Kubernetes 會把它從 Service endpoints 移除，並大約同時發送 SIGTERM。負載平衡器及 ingress
controller 在數秒內仍可能繼續發送請求。我使用的模式：

1. 一個 `preStop` hook，休眠 5 至 15 秒，讓 endpoint 移除先傳播出去。
2. 應用程式處理 SIGTERM：停止接受新連線，完成處理中的請求，然後退出。
3. `terminationGracePeriodSeconds` 要大於 preStop 休眠時間加上最長請求的時間（預設為 30 秒，而 preStop
   的時間亦計算在內）。

## 排程及放置

### System 及 user node pool

AKS 有兩種 node pool（節點池）模式。**System** node pool 承載 CoreDNS 及 metrics-server 等關鍵 Pod，
必須運行 Linux；**user** node pool 承載你的應用程式，可運行 Linux 或 Windows。只有單一 system pool 的生產
叢集至少需要兩個節點，而 Microsoft 建議至少三個。為 system pool 加上 taint
`CriticalAddonsOnly=true:NoSchedule`（在 Terraform 中為 `only_critical_addons_enabled = true`），讓應用程式
Pod 落在 user pool 上。System pool 每個節點必須支援至少 30 個 Pod。

### 節點自動佈建及 cluster autoscaler

自動增加節點有兩種方式：

| 選項 | 運作方式 | 我何時使用 |
| --- | --- | --- |
| Cluster autoscaler | 根據待排程的 Pod，在 `min_count` 與 `max_count` 之間擴展每個 node pool | 可預測的工作負載、少數幾種熟悉的 VM 大小、Windows pool |
| 節點自動佈建（NAP） | AKS 代你運行 Karpenter；它根據 `NodePool` 及 `AKSNodeClass` 資源挑選 VM 大小 | 混合工作負載、在 Linux 上做 bin packing 及成本優化 |

NAP 不支援 Windows node pool。不要讓 cluster autoscaler 與 NAP 管理同一批容量。

### AKS Automatic

AKS Automatic 是已正式推出（GA）的叢集模式，預先配置了生產環境預設值：NAP、受管理的 system node pool、由
Cilium 驅動的 Azure CNI Overlay、Workload ID 及 OIDC issuer、自動升級、部署防護措施（deployment safeguards），
以及透過 Azure Policy 強制執行的 baseline Pod Security Standards，另加 Managed Prometheus 及 Container
insights。Microsoft 為 Automatic 叢集提供 99.9% 的 Pod 就緒 SLA（Pod 於 5 分鐘內就緒）。如果你是從零開始，
又不需要特殊的節點配置，就從這裏開始；本頁大部分內容仍然適用，因為你的 Pod spec 必須通過強制執行的防護措施。
AKS Automatic 在 East Asia 及 Southeast Asia 的供應情況：未經核實，計劃採用前請先查看 AKS Automatic 文件中的
區域列表。

### 可用區域及拓撲分佈

East Asia（香港）及 Southeast Asia（新加坡）都有三個可用區域。建立跨可用區域 `1`、`2` 及 `3` 的 node pool，
然後以 `topologySpreadConstraints` 按 `topology.kubernetes.io/zone` 分佈副本（節點層級的分佈則按
`kubernetes.io/hostname`）。區域性磁碟（Azure Disk LRS）會把 Pod 固定在一個可用區域，因此使用 LRS 磁碟的
有狀態 Pod 無法故障轉移到另一個可用區域；請使用 ZRS 磁碟，或在應用程式層複製資料。

### Spot node pool

Spot node pool 是 Azure 可隨時驅逐的廉價容量。AKS 會加上標籤
`kubernetes.azure.com/scalesetpriority: spot` 及 taint
`kubernetes.azure.com/scalesetpriority=spot:NoSchedule`，因此只有具備相符 toleration（最好再加上 node
affinity）的 Pod 才會落在那裏。優先順序及驅逐政策只能在建立 pool 時設定。Spot pool 適合批次工作、CI runner
及開發環境，而面向使用者的服務至少要把最低數量的副本保留在一般節點上。Spot pool 不能作為 system pool。

### PodDisruptionBudget

PodDisruptionBudget（PDB）限制自願性中斷，例如 AKS 升級期間的節點 drain。設定 `maxUnavailable: 1`（或把
`minAvailable` 設為低於副本數目的數值）。允許零中斷的 PDB，例如 `minAvailable: 100%`，或在單一副本的
Deployment 上設 `minAvailable: 1`，會阻擋節點 drain，令叢集升級停滯。

## Pod 網絡

AKS 提供多種網絡模型。目前的比較如下：

| 模型 | Pod IP 來源 | 狀態 | 我的看法 |
| --- | --- | --- | --- |
| Azure CNI Overlay | 與 VNet 分開的私人 Pod CIDR；每個節點取得一個 /24 | 大部分情境的建議選項；az CLI 預設值 | 預設選擇：節省 VNet IP 空間 |
| Azure CNI Pod Subnet | 專供 Pod 使用的 VNet 子網（扁平、可路由） | 建議的扁平選項 | 當其他 VNet 資源必須直接存取 Pod IP，或用於舊版 virtual nodes |
| Azure CNI Node Subnet | 節點子網 | 舊版 | 新叢集避免使用 |
| kubenet | 以路由表實現的 overlay 式 Pod CIDR | 於 2028 年 3 月 31 日退役 | 把現有叢集遷移到 Overlay |

Overlay 的重要細節：

- 每個節點從 Pod CIDR 取用一個 /24，因此 /16 的 Pod CIDR 可支援 256 個節點。請按最大節點數目規劃 Pod CIDR，
  而不是按目前的數目。
- 每個節點的最大 Pod 數目：最多 250，最少 10，Windows 節點建議最多 110。各文件對預設值說法不一（Overlay
  頁面說 250，配額頁面及 az CLI 說明則說 Azure CNI 為 30），所以我一律明確設定 `max_pods`。
- Pod 的出站流量會 SNAT 到節點 IP。如果防火牆必須放行 Pod 流量，請放行節點子網，或採用 egress gateway 或
  NAT gateway 模式。
- Pod CIDR、service CIDR 及 VNet 範圍彼此之間，以及與對等互連（peered）網絡之間，都不能重疊。
- 由 kubenet 遷移到 Overlay 是單向的就地更新
  （`az aks update --network-plugin azure --network-plugin-mode overlay --pod-cidr ...`）。

:::warning Terraform 預設值
在 azurerm provider 中，如果省略 `network_profile` 區塊，AKS 會以 **kubenet** 建立。
請一律明確設定 `network_plugin = "azure"` 及 `network_plugin_mode = "overlay"`。
:::

## Pod 的 Azure 權限

請使用 **Microsoft Entra Workload ID**。舊的 pod-managed identity（AAD Pod Identity）已於 2022 年 10 月棄用，
其開源專案於 2023 年 9 月封存，而受管理附加元件的支援期亦已於 2025 年 9 月結束。不要在它之上建構任何新東西。

Workload ID 的運作方式：

```mermaid
sequenceDiagram
    participant P as Pod
    participant K as AKS OIDC issuer
    participant E as Microsoft Entra ID
    participant V as Azure Key Vault
    P->>P: 讀取投射的 service account token
    P->>E: 交換 token（federated credential）
    E->>K: 以 issuer 金鑰驗證 token
    E-->>P: managed identity 的 Entra 存取權杖
    P->>V: 以存取權杖呼叫 API
```

1. 在叢集上啟用 OIDC issuer 及 Workload ID。
2. 建立一個 user-assigned managed identity，並授予它 Azure RBAC 角色（例如在某一個 vault 上的 Key Vault
   Secrets User）。
3. 在該身分上建立 federated identity credential，使用叢集的 issuer URL、subject
   `system:serviceaccount:<namespace>:<service-account>` 及 audience
   `api://AzureADTokenExchange`。
4. 為 Kubernetes ServiceAccount 加上註解 `azure.workload.identity/client-id`，並為 Pod 範本加上標籤
   `azure.workload.identity/use: "true"`。這個標籤是必須的；沒有它，mutating webhook 不會注入 token。
5. 使用最新的 Azure Identity SDK（`DefaultAzureCredential` 或 `WorkloadIdentityCredential`）。從
   `AZURE_FEDERATED_TOKEN_FILE` 讀取 token 路徑；不要寫死在程式碼中。

容易出錯的地方：一個 user-assigned identity 最多只能持有 20 個 federated identity credential（每個叢集、
namespace 及 service account 組合一個），因此一個身分不能無限制地與任意數量的叢集建立聯合。Microsoft 有記載
供共用同一身分的大型叢集群使用的 identity bindings；我未核實其狀態，請查閱文件。新的 federated credential
需要數秒至數分鐘傳播（期間會出現 `AADSTS70021`）。Pod 只有在重新啟動後才會套用 ServiceAccount 註解的變更。
East Asia 及 Southeast Asia 支援在 user-assigned identity 上使用 federated credential（核對時，相關考量頁面只
列出 Malaysia South 為不支援）。

## Virtual nodes

Virtual nodes 把 Pod 突發擴展到 Azure Container Instances，而無需管理 VM。舊版 virtual nodes 附加元件需要扁平的
Azure CNI 網絡（不是 Overlay），而且限制很多，例如這些 Pod 不支援 VNet 對等互連，亦不支援網絡政策。Microsoft
現在把新用戶指向 Virtual Nodes v2，它以叢集擴充功能的形式提供，核對時仍處於預覽階段。我把 virtual nodes 視為
處理尖峰批次工作的小眾工具，而不是服務的預設運行環境。

## Pod 安全

- **Pod Security Admission（PSA）** 在 AKS 上預設啟用。為 namespace 加上標籤
  `pod-security.kubernetes.io/enforce: restricted`（若工作負載確實需要更多權限，則用 `baseline`），推出時
  亦使用 `warn` 及 `audit` 標籤。
- **Azure Policy for AKS**（基於 Gatekeeper）是企業級選項：指派內建的
  "Kubernetes cluster pod security baseline standards for Linux-based workloads" initiative，先以 `audit`
  開始，再轉為 `deny`。
- 在每個 Pod spec 中：`runAsNonRoot: true`、`allowPrivilegeEscalation: false`、移除所有 capabilities、
  `readOnlyRootFilesystem: true` 並以 `emptyDir` 作暫存空間，以及 `seccompProfile: RuntimeDefault`。
- 對不呼叫 Kubernetes API 的 ServiceAccount 設定 `automountServiceAccountToken: false`。
  Workload ID 仍可運作，因為它使用自己的投射 token。

## 可觀測性

- **Container insights** 透過 Azure Monitor agent，把 stdout 及 stderr 日誌以及 Kubernetes 事件收集到 Log
  Analytics workspace。
- **Azure Monitor managed service for Prometheus** 抓取指標，保留最長 18 個月，並可接入 Azure Managed
  Grafana。
- 控制平面日誌（API server、audit）屬於資源日誌：以診斷設定把它們傳送到 Log Analytics。Audit 日誌可能很大，
  因此要審慎挑選類別。
- 日誌擷取通常是最大的監控成本；過濾吵鬧的 namespace，並在合適時使用較便宜的日誌層級。

## 範例 manifest {#sample-manifests}

以下是 `orders-api` 服務的示意 manifest。該 namespace 強制執行 `restricted` Pod Security Standard。

```yaml
# 示意：帶有 Pod Security Admission 標籤的 namespace
apiVersion: v1
kind: Namespace
metadata:
  name: orders
  labels:
    pod-security.kubernetes.io/enforce: restricted
    pod-security.kubernetes.io/warn: restricted
---
# 透過 Workload ID 綁定到 user-assigned managed identity 的 ServiceAccount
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
# 示意：具備 probe、優雅關閉、跨可用區域分佈及 Workload ID 的 Deployment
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
# 示意：PodDisruptionBudget 及 HorizontalPodAutoscaler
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

需要在 spot 節點上運行的 Pod，要加上 toleration 及 node affinity：

```yaml
# 示意：用於 spot node pool 的 Pod 範本片段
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

## 以 Terraform 逐步設定

以下是使用 hashicorp/azurerm `~> 5.16` 的示意 Terraform（核對時最新版本為 5.16.0）。它會在 East Asia 建立一個
Overlay 叢集，包括一個加了 taint 的 system pool、一個跨可用區域的 user pool、一個 spot pool，以及供
`orders-api` 使用的 Workload ID 身分。

```hcl
# 示意：採用 Azure CNI Overlay 及 Workload ID 的 AKS 叢集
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

# Workload ID：每個工作負載一個 user-assigned identity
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

對應的 CLI 做法，同樣僅作示意（bash）：

```bash
# 1. 建立採用 Overlay、OIDC issuer 及 Workload ID 的叢集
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

# 2. 身分及 federated credential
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

# 3. 部署 manifest
az aks get-credentials --resource-group rg-contoso-aks-prod --name aks-contoso-prod
kubectl apply -f namespace-and-sa.yaml -f deployment.yaml -f pdb-hpa.yaml
kubectl -n orders rollout status deployment/orders-api
```

## 限制

已於 2026 年 12 月對照 AKS 配額、網絡及 Workload ID 文件核實。部分限制可透過 Azure 入口網站的「配額」頁面
提高。

| 項目 | 限制 |
| --- | --- |
| 每個叢集的節點數目（VM Scale Sets、Standard Load Balancer） | 所有 node pool 合共 5,000 |
| 每個 node pool 的節點數目 | 1,000 |
| 每個叢集的 node pool 數目 | 100 |
| 每個節點的最大 Pod 數目（Azure CNI，包括 Overlay） | 250（Windows：建議 110） |
| 每個節點的最少 Pod 數目（Overlay） | 10；system pool 必須支援至少 30 |
| 每個節點的 Pod CIDR 切片（Overlay） | /24 |
| 每個叢集的負載平衡 Service 數目（Standard Load Balancer） | 300 |
| 每個 managed identity 的 federated identity credential 數目 | 20 |
| Free 層級叢集規模 | 最多 1,000 個節點，建議 10 個或以下 |
| 社群 Kubernetes 版本支援 | 每個 minor 版本約 12 個月；LTS 額外增加第二年（Premium 層級） |

## 費用注意事項

- AKS 控制平面在 Free 層級免費；Standard 層級（有財務保障的 API server SLA）及 Premium 層級（增加長期支援）
  按每叢集小時收費。見
  [AKS 定價](https://azure.microsoft.com/en-us/pricing/details/kubernetes-service/)。
- 節點按一般 VM 加受管理磁碟計費。合適大小的 requests 比任何其他因素都重要，因為 requests 決定你需要多少個
  節點。
- Spot node pool 可以便宜很多，但會被驅逐；NAP 有助 bin packing。
- 跨可用區域流量，以及 NAT gateway 或負載平衡器的資料處理費用都會出現在帳單上；留意分佈於多個可用區域、
  通訊頻繁的服務。
- Container insights 的 Log Analytics 擷取費用經常是令人意外的帳單項目。

## 安全最佳實踐

- 以 Workload ID 存取 Azure；切勿把 client secret 或儲存體金鑰放在 Pod 環境變數中。
- 每個工作負載一個 managed identity，並在最窄的範圍授予最窄的角色。
- 按 namespace 強制執行 PSA `restricted`，待 audit 結果乾淨後，再加上 `deny` 模式的 Azure Policy。
- 停用本地帳戶，人員存取改用 Microsoft Entra ID 配合 Kubernetes RBAC。
- 保持網絡政策引擎開啟（Cilium，配合由 Cilium 驅動的 Azure CNI 資料平面），並由每個 namespace 預設拒絕開始。
- 只從你自己的 ACR 拉取映像，並以 tag 固定，最好以 digest 固定。
- 以 `NodeImage` 或 `SecurityPatch` 節點 OS 升級通道保持節點映像已修補，並使用計劃維護時段。

## 疑難排解 {#troubleshooting}

| 症狀 | 可能原因 | 檢查項目 |
| --- | --- | --- |
| `ImagePullBackOff` / `ErrImagePull` | Kubelet identity 缺少 AcrPull（在 ABAC registry 上則為 Container Registry Repository Reader）、tag 錯誤、私人端點 DNS | `kubectl describe pod`、`az aks check-acr --acr contoso.azurecr.io`、ACR 中的映像 tag |
| Registry 回傳 401 或 403 | 缺少角色指派、registry 防火牆，或停用了公開存取卻沒有私人端點 | Registry 上的角色指派、網絡規則、`privatelink.azurecr.io` 的 DNS |
| `CrashLoopBackOff` | 應用程式啟動時退出、缺少設定、liveness probe 過於激進、唯讀檔案系統 | `kubectl logs --previous`、probe 時間設定、可寫入的 `emptyDir` 掛載 |
| `OOMKilled` | 記憶體 limit 低於實際用量 | Container insights 的記憶體 working set，同時提高 request 及 limit |
| Pod `Pending`、`Insufficient cpu` | Requests 過大，或 autoscaler 已達 `max_count` | `kubectl describe pod` 事件、node pool 上限、NAP NodePool 限制 |
| Pod `Pending`、`untolerated taint` | Pod 被排程到 system 或 spot pool | Tolerations、node affinity、`CriticalAddonsOnly` taint |
| Pod `Pending`、volume node affinity 衝突 | 區域性磁碟所在的可用區域沒有容量 | 磁碟所在可用區域，改用 ZRS 或可感知可用區域的 node pool |
| Pod 卡在 `ContainerCreating` 並出現 IP 錯誤 | Pod Subnet 耗盡（扁平 CNI）或已達最大 Pod 數目 | 子網可用 IP、`max_pods`、遷移到 Overlay |
| `AADSTS70021: No matching federated identity record` | Subject 或 issuer 不相符，或傳播延遲 | Subject 中的 namespace 及 ServiceAccount 名稱，稍候再試 |
| Workload ID token 檔案不存在 | 缺少 Pod 標籤 `azure.workload.identity/use`，或更改 SA 後未重新啟動 Pod | Pod 標籤、`AZURE_FEDERATED_TOKEN_FILE` 環境變數 |
| 升級期間節點 drain 卡住 | PDB 允許零中斷 | `kubectl get pdb -A`，修正 `maxUnavailable` |
| `UPGRADE FAILED: another operation is in progress` | 某個 Helm release 卡在 pending 狀態 | 見 [AKS 上的 Helm 疑難排解](/docs/cloud/azure/containers-aks/helm-on-aks#troubleshooting) |

## 常見陷阱

| 陷阱 | 為何有害 | 修正 |
| --- | --- | --- |
| 在 Terraform 中省略 `network_profile` | 叢集以 kubenet 建立，而 kubenet 將於 2028 年 3 月退役 | 明確設定 Azure CNI Overlay |
| Pod CIDR 只按目前規模設定 | 每個節點需要一個 /24；叢集會停止擴展 | 按最大節點數目設定 Pod CIDR 大小 |
| 應用程式放在 system pool | 吵鬧的應用程式令 CoreDNS 資源不足 | 為 system pool 加上 `CriticalAddonsOnly` taint |
| 沒有資源 requests | Bin packing 及自動擴展的決策出錯 | 每個容器都設定 requests |
| 到處設定 CPU limits | 節流及延遲飆升 | 要設記憶體 limits，CPU limits 只在需要時設定 |
| 裸 Pod 或單一副本服務 | 每次節點升級都會消失或停機 | 使用至少 2 至 3 個副本的 Deployment，並配以 PDB |
| 仍在使用 AAD Pod Identity | 已棄用且不再支援 | 遷移到 Workload ID |
| 寫死 token 路徑 | Webhook 更改掛載位置時會失效 | 讀取 `AZURE_FEDERATED_TOKEN_FILE` |
| 假設預設最大 Pod 數目 | 預設值因工具及文件而異 | 明確設定 `max_pods` |
| 忽略版本支援日期 | 支援結束後由平台發起升級 | 追蹤 AKS release 日曆，每隔數個月升級一次 |

## 生產環境檢查清單

- [ ] Kubernetes 版本仍在社群支援期內（核對時為 1.35 至 1.37），並有升級計劃。
- [ ] 生產叢集使用 Standard 或 Premium 層級。
- [ ] 明確設定 Azure CNI Overlay；Pod CIDR 按最大節點數目設定大小；已設定 `max_pods`。
- [ ] 加了 taint 的 system pool 至少有三個跨可用區域的節點；user pool 跨可用區域 `1`、`2`、`3`。
- [ ] 每個工作負載都是 Deployment 或 StatefulSet，並具備 requests、probe、preStop 及 PDB。
- [ ] 跨可用區域及節點的拓撲分佈。
- [ ] Workload ID，每個工作負載一個身分；環境變數中沒有 secret。
- [ ] 應用程式 namespace 套用 PSA `restricted`；已指派 Azure Policy baseline initiative。
- [ ] 網絡政策預設拒絕。
- [ ] 已開啟 Container insights 及 Managed Prometheus，並設有警示及日誌費用預算。
- [ ] 自動修補升級及節點映像升級，並配以維護時段。

## 參考資料

- [AKS 支援的 Kubernetes 版本](https://learn.microsoft.com/en-us/azure/aks/supported-kubernetes-versions)
- [在 AKS 中管理 system node pool](https://learn.microsoft.com/en-us/azure/aks/use-system-pools)
- [AKS 中的節點自動佈建](https://learn.microsoft.com/en-us/azure/aks/node-auto-provisioning)
- [什麼是 AKS Automatic？](https://learn.microsoft.com/en-us/azure/aks/intro-aks-automatic)
- [為 AKS 叢集新增 Azure Spot node pool](https://learn.microsoft.com/en-us/azure/aks/spot-node-pool)
- [AKS 的 Azure CNI 網絡概覽](https://learn.microsoft.com/en-us/azure/aks/concepts-network-cni-overview)
- [AKS 中的 Azure CNI Overlay 網絡](https://learn.microsoft.com/en-us/azure/aks/concepts-network-azure-cni-overlay)
- [在 AKS 中使用 kubenet 網絡（退役通知）](https://learn.microsoft.com/en-us/azure/aks/configure-kubenet)
- [在 AKS 中使用 Microsoft Entra Workload ID](https://learn.microsoft.com/en-us/azure/aks/workload-identity-overview)
- [在 AKS 叢集上部署及設定 Workload ID](https://learn.microsoft.com/en-us/azure/aks/workload-identity-deploy-cluster)
- [Workload identity federation 注意事項](https://learn.microsoft.com/en-us/entra/workload-id/workload-identity-federation-considerations)
- [在 AKS 中使用 Pod Security Admission](https://learn.microsoft.com/en-us/azure/aks/use-psa)
- [以 Azure Policy 保護 AKS 叢集](https://learn.microsoft.com/en-us/azure/aks/use-azure-policy)
- [Azure Monitor 中的 Kubernetes 監控](https://learn.microsoft.com/en-us/azure/azure-monitor/containers/kubernetes-monitoring-overview)
- [Azure Monitor managed service for Prometheus](https://learn.microsoft.com/en-us/azure/azure-monitor/metrics/prometheus-metrics-overview)
- [AKS 配額、VM 大小及區域](https://learn.microsoft.com/en-us/azure/aks/quotas-skus-regions)
- [Azure 區域列表（可用區域）](https://learn.microsoft.com/en-us/azure/reliability/regions-list)
- [Kubernetes：Pod 服務品質類別](https://kubernetes.io/docs/concepts/workloads/pods/pod-qos/)
- [Kubernetes：容器生命週期 hook](https://kubernetes.io/docs/concepts/containers/container-lifecycle-hooks/)
- [Kubernetes：Pod 拓撲分佈約束](https://kubernetes.io/docs/concepts/scheduling-eviction/topology-spread-constraints/)
- [Kubernetes：中斷及 PodDisruptionBudget](https://kubernetes.io/docs/concepts/workloads/pods/disruptions/)
- [Kubernetes：Pod Security Standards](https://kubernetes.io/docs/concepts/security/pod-security-standards/)
- [Terraform：azurerm_kubernetes_cluster](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/kubernetes_cluster)
- [Terraform：azurerm_federated_identity_credential](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/federated_identity_credential)
- [AKS 定價](https://azure.microsoft.com/en-us/pricing/details/kubernetes-service/)
