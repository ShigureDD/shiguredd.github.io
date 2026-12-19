---
sidebar_position: 2
description: 我如何在 Azure Kubernetes Service 上以 Helm 打包及發佈應用程式，涵蓋 Helm 4、儲存於 Azure Container Registry 的 chart、ingress 選擇、add-on 與 chart 的取捨、Terraform、CI/CD 及 secret 管理。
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

# 在 Azure Kubernetes Service 上使用 Helm

本頁記錄我如何以 Helm 將應用程式交付到 Azure Kubernetes Service (AKS)：每個服務一個 chart，
chart 以 OCI artifact 形式儲存在 Azure Container Registry (ACR)，每個環境各有一份 values 檔案，
release 由 CI 以 Microsoft Entra ID 登入後驅動，並清楚劃分 AKS 管理的部分（add-on 及 extension）
與我自己管理的部分（Helm chart）。AWS 版本請參閱
[在 Amazon EKS 上使用 Helm](/docs/cloud/aws/containers-eks/helm-on-eks)，兩頁採用相同的
結構。

:::note 已對照官方文件核對
已於 2026 年 12 月對照 helm.sh、Microsoft Learn、Terraform Registry 及相關 GitHub repository
核對。Helm 4 仍然很新，而 AKS 的 ingress 選項在 2026 年變動很大，因此複製任何內容前請先確認
版本及支援日期。本頁所有程式碼均為示意，並未在真實訂閱上執行過。
:::

## 是什麼及何時使用

Helm 是 Kubernetes 的套件管理工具。**chart** 是一個有版本的範本化 manifest 套件；**release**
是以一組特定的 **values** 將 chart 安裝到叢集中的一次安裝。Helm 會在叢集中記錄每個 release
revision，因此你可以查看歷史並回滾。

以下情況適合在 AKS 上使用 Helm：

- 你將同一個服務部署到多個環境或叢集，並希望用同一套範本配搭
  不同的 values。
- 你安裝只以 Helm chart 形式發佈的第三方軟件（controller、operator、可觀測性 agent）。
- 你希望部署 artifact 有版本且不可變，並與容器映像一同存放在 ACR
  （參閱 [ACR 存放映像及 Helm chart](/docs/cloud/azure/containers-aks/acr-oci-registry)）。

如果你只有少量靜態 manifest，就不必用 Helm；直接 `kubectl apply` 或 Kustomize 更
簡單。若同一元件有 AKS add-on 或 cluster extension 可用，應優先使用它而不是自行安裝 chart，
因為這樣會由 Microsoft 負責修補及支援（參閱
[AKS add-on 及 extension 與 Helm chart 比較](#aks-add-ons-and-extensions-vs-helm-charts)）。Pod 層面的
設計（requests、probe、Workload ID）在
[AKS 上的 Pod](/docs/cloud/azure/containers-aks/aks-pods) 中講解。

## 架構

```mermaid
flowchart LR
    DEV["開發人員 push"] --> GH["GitHub Actions"]
    GH -- "OIDC federated 登入" --> ENTRA[Microsoft Entra ID]
    GH -- "helm push (chart)" --> ACR[("Azure Container Registry")]
    GH -- "docker push (映像)" --> ACR
    GH -- "helm upgrade --install" --> API["AKS API server"]
    subgraph AKS["AKS 叢集 (East Asia)"]
        API --> REL["Release secret (revision N)"]
        API --> DEP["Deployment、Service、Gateway route"]
    end
    ACR -. "拉取映像 (kubelet identity)" .-> DEP
```

Helm client 在本機渲染範本，並與 Kubernetes API server 溝通。叢集內沒有任何
Helm 元件（Tiller 已隨 Helm 3 移除）。Release 狀態以 Kubernetes
Secret 的形式儲存在 release 所在的 Namespace。

## Helm 概念

| 概念 | 意思 | 存放位置 |
| --- | --- | --- |
| Chart | 範本、預設 `values.yaml`、`Chart.yaml` metadata | 一個目錄、一個 `.tgz`，或 ACR 中的 OCI artifact |
| Chart version | chart 套件的 SemVer（`Chart.yaml` 中的 `version`） | 用作 OCI tag |
| App version | 內含軟件的版本（`appVersion`） | 僅供參考；通常是映像 tag |
| Values | 合併到範本中的設定 | `values.yaml`、`-f` 檔案、`--set` |
| Release | chart 的一個已安裝實例 | 名為 `sh.helm.release.v1.NAME.vREVISION` 的 Secret |
| Revision | 每次 install、upgrade 或 rollback 都會新增一個 | 由 `helm history` 顯示 |
| Hooks | 在生命週期特定時點執行的 Job（例如 `pre-upgrade`） | chart 中加上 annotation 的 manifest |

Values 的優先次序，由低至高：chart 的 `values.yaml`、parent chart 的 values、按次序的每個 `-f` 檔案，
最後是 `--set` 參數。我只用 `--set` 設定映像 tag，其他一切都放在存於
Git 的檔案中。

## Helm 3 與 Helm 4 比較

Helm 4.0.0 於 2025 年 11 月發佈，我核對時最新的是 4.3 系列。Helm 3 只會獲得
安全修補至 2027 年 2 月 10 日，之後完全不再有任何更新。

| 範疇 | Helm 3 | Helm 4 |
| --- | --- | --- |
| 支援 | 只有安全修補，至 2027 年 2 月 10 日結束 | 現行主要版本 |
| 套用方式 | Client-side three way merge | 新 release 預設使用 server-side apply；現有 release 保持原有方式，除非你傳入 `--server-side` |
| 失敗時回滾 | `--atomic` | `--rollback-on-failure`（`--atomic` 仍可用，但會顯示棄用警告） |
| 強制取代 | `--force` | `--force-replace`（`--force` 已棄用） |
| Post-renderer | 任何可執行檔 | 必須是 plugin |
| Plugin | 可執行檔 plugin | 可選的 WebAssembly runtime；CLI、getter 及 post-renderer 三種 plugin 類型 |
| OCI | 以 tag 安裝 | 以 tag 或 digest 安裝（`chart@sha256:...`） |
| `helm registry login` | 接受 URL | 只接受網域名稱 |
| Readiness | 基本等待 | 以 kstatus 為基礎的等待，狀態更詳細 |
| Chart | `apiVersion: v2` | `v2` 不變；Charts v3 為實驗功能，需設定 `HELM_EXPERIMENTAL_CHART_V3` |

版本差異（version skew）很重要：每個 Helm minor release 都針對一個 Kubernetes client 版本建置，
並支援一個範圍內的叢集版本。4.3 系列列明支援 Kubernetes 1.34 至 1.37，與我核對時
仍在支援期內的 AKS 版本相符。請在 CI 中固定 Helm 版本，並在升級 AKS 時一併提升。

我自己遷移時的筆記：在 pipeline 中搜尋 `--atomic`、`--force` 及
`--post-renderer`；只用 `contoso.azurecr.io` 重新執行 `helm registry login`；並測試升級
由 Helm 3 建立的 release（它們會保持 client-side apply，這正是你初期想要的）。

## 最精簡的 chart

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
# 示意：Chart.yaml
apiVersion: v2
name: orders-api
description: Orders API service
type: application
version: 1.4.2
appVersion: "1.4.2"
```

```yaml
# 示意：values.yaml（安全的預設值）
replicaCount: 2

image:
  repository: contoso.azurecr.io/orders-api
  tag: ""          # 由 CI 設定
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
# 示意：templates/deployment.yaml（節錄）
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
# 示意：templates/serviceaccount.yaml
apiVersion: v1
kind: ServiceAccount
metadata:
  name: {{ include "orders-api.fullname" . }}
  annotations:
    azure.workload.identity/client-id: {{ .Values.workloadIdentity.clientId | quote }}
automountServiceAccountToken: false
```

當 CI 忘記傳入映像 tag 時，`required` 函數會令 release 立即失敗，而不是
渲染出空白而無效的映像參照（例如 `contoso.azurecr.io/orders-api:`）。Pod spec 的其餘部分（probe、security context、topology spread）請按
[AKS 上的 Pod](/docs/cloud/azure/containers-aks/aks-pods#sample-manifests) 所示原樣放入範本。

打包前先驗證：`helm lint`、將 `helm template` 的輸出 pipe 到 schema validator，並在 chart 中加入
`values.schema.json`，令錯誤的 values 在安裝時就失敗。

## 每個環境的 values

```yaml
# 示意：values-dev.yaml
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
# 示意：values-prod.yaml
replicaCount: 3
workloadIdentity:
  clientId: "00000000-0000-0000-0000-000000000000"
pdb:
  maxUnavailable: 1
```

我遵守的規則：

- 一個 chart，多個 values 檔案。永遠不要為每個環境 fork 一個 chart。
- values 檔案中不放 secret。Values 會以純 base64 存進 release Secret，也會存進 Git。請使用
  Key Vault（參閱 [Secrets](#secrets)）。
- 環境之間的差異應該細小而平淡：replica 數量、規格大小、主機名稱、identity client
  ID。如果 prod 需要不同的範本，就在 values 中加一個 feature flag，而不是新增一個 chart。
- Helm 4 接受多文件（multi-document）values 檔案，但我仍然偏好分開的檔案，因為 pull request 中的
  diff 會較易閱讀。

## 升級、回滾及歷史

```bash
# 示意：從 ACR 安裝或升級，等待就緒，失敗時回滾（Helm 4 參數）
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

- `--rollback-on-failure` 會等待資源，並在升級失敗時回滾。若是首次
  安裝，則會改為解除安裝失敗的 release。
- `--history-max` 控制 release Secret 的數量（CLI 預設為 10）。
- 用社群的 [helm-diff](https://github.com/databus23/helm-diff) plugin 預覽變更：
  `helm diff upgrade orders-api oci://contoso.azurecr.io/helm/orders-api --version 1.4.2 -n orders -f values-prod.yaml`。
  請用你的 Helm 4 版本測試它，因為 plugin 在 Helm 4 中有所改變。
- 回滾會建立一個新的 revision，不會刪除歷史。回滾 chart 並不會回滾
  資料庫 migration，因此 migration 要保持向後相容。
- 首次安裝後，Helm 不會升級 chart 中 `crds/` 目錄內的 CRD。CRD 升級要
  分開管理（例如使用專用的 chart 或 `kubectl apply --server-side`）。

## Ingress 選項

AKS 上的 ingress 格局在 2026 年起了變化。上游 ingress-nginx 項目於 2026 年 3 月停止維護，
而 Microsoft 為 application routing add-on NGINX ingress 提供的重大安全修補
則維持至 2026 年 11 月。新項目我會從以 Gateway API 為基礎的選項中挑選：

| 選項 | 安裝方式 | API | 我何時使用 |
| --- | --- | --- | --- |
| Application routing add-on，Gateway API 實作 | AKS add-on | Gateway API | 受管理的叢集內 ingress；Microsoft 為 app routing NGINX 用戶提供的遷移路徑 |
| Application Gateway for Containers (AGC) | 透過 Helm chart 安裝 ALB Controller，或使用 AKS add-on（核對時為 preview） | Ingress API 及 Gateway API | 由 Azure 託管的 L7 load balancer，支援流量分流及 WAF；East Asia 及 Southeast Asia 均有提供 |
| Istio service mesh add-on ingress gateway | AKS add-on | Istio API（核對時 Istio ingress 尚未支援 Gateway API） | 當你已在使用 Istio add-on |
| 使用 NGINX 的 Application routing add-on | AKS add-on | Ingress API | 只限現有叢集；請規劃遷移 |
| 自行安裝的 ingress-nginx chart | Helm | Ingress API | 不要使用：上游已停止維護 |

```mermaid
flowchart TD
    Q1{"已在使用 Istio add-on？"} -- 是 --> ISTIO["Istio ingress gateway"]
    Q1 -- 否 --> Q2{"需要由 Azure 託管、具備 WAF 或流量分流的 L7？"}
    Q2 -- 是 --> AGC["Application Gateway for Containers"]
    Q2 -- 否 --> APPR["App routing Gateway API 實作"]
```

AGC 是唯一一個我仍要自行安裝 Helm chart（ALB Controller）的 ingress 選項，除非
該 add-on 進入正式發佈（general availability）。Controller 使用 Workload ID 管理 AGC
資源，因此它跟其他 workload 一樣，需要自己的 managed identity 及 federated credential。

## AKS add-on 及 extension 與 Helm chart 比較 {#aks-add-ons-and-extensions-vs-helm-charts}

AKS 提供三種方式將平台元件放進叢集：

| | AKS add-on | Cluster extension | 自行安裝的 Helm chart |
| --- | --- | --- | --- |
| 管理者 | AKS resource provider | Azure Resource Manager（底層其實是 Helm chart） | 你自己 |
| 啟用方式 | `az aks enable-addons` 或叢集資源 | `az k8s-extension create` 或 `azurerm_kubernetes_cluster_extension` | `helm install` 或 `helm_release` |
| 升級 | 跟隨 AKS 版本 | 可選擇自動升級 minor 版本 | 由你追蹤 release |
| Microsoft 支援 | 有 | Microsoft 的 extension 有 | 不在 AKS 支援範圍內 |
| 例子 | Key Vault Secrets Store CSI driver、application routing、Istio、Azure Policy、監控 | Flux (GitOps)、Dapr、Azure Machine Learning、Azure Backup | Cert-manager、External DNS、ALB Controller、你自己的應用程式 |

我的規則：如果該元件有 add-on 或 extension，就用它；這樣由 Microsoft 負責它與 AKS 升級之間的
版本相容性。我把 Helm 用於自己的應用程式，以及沒有受管理替代品的元件。不要為一個同時
已作為 add-on 啟用的東西（例如 Secrets Store CSI driver）再安裝開源 chart：否則你會得到兩份副本爭奪
同一組 CRD。

## CI/CD

### 使用 OpenID Connect 的 GitHub Actions

不用 client secret：workflow 以 federated credential 登入 Microsoft Entra ID。授予
CI identity 叢集上的 **Azure Kubernetes Service Cluster User Role**（用於取得 kubeconfig）、
一個只限目標 Namespace 的 Kubernetes role，以及 registry 上的 **AcrPush**（或 ABAC repository role）。

```yaml
# 示意：.github/workflows/deploy.yml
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

注意：`az acr login --expose-token` 取得的 ACR token 有效期約三小時，對單一 job 來說
已足夠。生產環境請使用設有 required reviewers 的 GitHub environment。固定 action
版本（這裏為了易讀我固定到 major 版本；固定到 commit SHA 會更嚴格）。

### 使用 Flux 的 GitOps

叢集數量多時，我偏好以 `microsoft.flux` cluster extension 實行 pull-based GitOps。它
會將 Flux 的 source、kustomize、helm 及 notification controller 安裝到 `flux-system`
Namespace（只限 cluster scope），而 extension 本身在 AKS 上是免費的。之後 Flux `HelmRelease`
物件會從 ACR reconcile chart，CI 不需要持有叢集憑證。

```bash
# 示意：安裝 Flux extension 並指向一個 Git repository
az k8s-extension create --resource-group rg-contoso-aks-prod --cluster-name aks-contoso-prod \
  --cluster-type managedClusters --name flux --extension-type microsoft.flux

az k8s-configuration flux create --resource-group rg-contoso-aks-prod \
  --cluster-name aks-contoso-prod --cluster-type managedClusters \
  --name platform --namespace flux-system --scope cluster \
  --url https://github.com/contoso/platform-config --branch main \
  --kustomization name=apps path=./clusters/prod prune=true
```

每個 release 只選一個擁有者：如果 Flux 管理 `orders-api`，就不要再從 CI 對它執行 `helm upgrade`，
否則兩者會互相抵銷對方的變更。

## Secrets {#secrets}

將 secret 存放在 Azure Key Vault，並以 **Azure Key Vault provider for Secrets Store
CSI Driver** add-on（`azure-keyvault-secrets-provider`）掛載，以 Workload ID 驗證。該
identity 需要 **Key Vault Secrets User**（用於 secret），以及 **Key Vault Certificate User**（用於 key
及憑證）。

```yaml
# 示意：使用 Workload ID 的 SecretProviderClass（隨 chart 一同發佈）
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

在 Pod 中以 `csi` volume 掛載它（driver `secrets-store.csi.k8s.io`、`readOnly: true`、
`volumeAttributes.secretProviderClass: orders-api-kv`）。須知事項：

- 輪換（rotation）預設為關閉。啟用後，預設輪詢間隔為 2 分鐘。以 `subPath` 掛載的檔案
  永遠不會更新，而應用程式必須重新讀取檔案才會看到新值。
- 同步到 Kubernetes Secret（`secretObjects`）是可選的；用作環境變數很方便，但會將
  值放回 etcd。我只在應用程式無法讀取檔案時才使用。
- 永遠不要將 secret 放在 `values.yaml` 或 `--set`：它們會儲存在 release Secret 及你的
  shell 歷史中。

## 以 Terraform 逐步設定

示意 Terraform，使用 hashicorp/helm `~> 3.3`（核對時最新為 3.3.0）及
hashicorp/azurerm `~> 5.16`。假設叢集是 [AKS 上的 Pod](/docs/cloud/azure/containers-aks/aks-pods) 中那個，
已整合 Microsoft Entra ID 並停用本機帳戶，因此 provider 以
kubelogin 驗證，而不是用 client certificate。

```hcl
# 示意：針對啟用 Entra ID 的 AKS 叢集設定 Helm provider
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
      # 6dae42f8-... 是眾所周知的 AKS Microsoft Entra server application ID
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

Provider 從 Helm registry 設定檔（即 `helm registry login` 寫入的同一個檔案）讀取 OCI 憑證，
或從 provider block 中的 `registries` 清單讀取。我會在 pipeline 中先執行
`helm registry login` 再執行 `terraform apply`，而不是將 registry
密碼儲存在 state 中。

我的分工：Terraform 負責叢集、identity，以及甚少變動的平台 chart（例如
ALB Controller）；應用程式 chart 則由 CI 或 Flux 發佈。否則 Terraform state 會
保存每個應用程式的每次 values 變更，而一次失敗的應用程式部署也會阻擋基礎設施變更。

完整的 CLI 流程，同樣是示意 (bash)：

```bash
# 1. 打包 chart 並 push 到 ACR（Helm 4：registry login 只接受網域）
az acr login --name contoso --expose-token --output tsv --query accessToken \
  | helm registry login contoso.azurecr.io \
      --username 00000000-0000-0000-0000-000000000000 --password-stdin
helm lint ./orders-api
helm package ./orders-api            # 產生 orders-api-1.4.2.tgz
helm push orders-api-1.4.2.tgz oci://contoso.azurecr.io/helm

# 2. 以 Entra ID 連接叢集
az aks get-credentials --resource-group rg-contoso-aks-prod --name aks-contoso-prod
kubelogin convert-kubeconfig -l azurecli

# 3. 預覽，然後安裝或升級
helm template orders-api oci://contoso.azurecr.io/helm/orders-api --version 1.4.2 \
  -f values-prod.yaml --set image.tag=1.4.2 > rendered.yaml
helm upgrade --install orders-api oci://contoso.azurecr.io/helm/orders-api \
  --version 1.4.2 --namespace orders --create-namespace \
  -f values-prod.yaml --set image.tag=1.4.2 \
  --rollback-on-failure --wait --timeout 10m

# 4. 驗證
helm status orders-api -n orders
kubectl -n orders rollout status deployment/orders-api
```

## 限制

| 項目 | 限制或行為 |
| --- | --- |
| Release 名稱長度 | 53 個字元 |
| Release Secret 大小 | 約 1 MiB（Kubernetes Secret 上限）；非常大的 chart 可能會觸及 |
| Release 歷史 | `--history-max` CLI 預設為 10；Terraform `max_history` 預設為 0（無上限） |
| Helm 4.3 支援的 Kubernetes | 1.34 至 1.37 |
| Helm 3 支援 | 安全修補至 2027 年 2 月 10 日 |
| `crds/` 中的 CRD | 只安裝一次，Helm 永不升級或刪除 |
| Terraform `helm_release` timeout | 預設 300 秒 |
| Flux extension | 只限 cluster scope，安裝在 `flux-system` |
| App routing add-on | 每個 add-on 最多 5 個 Azure DNS zone |

## 費用注意事項

- Helm 本身免費。費用來自 chart 存放的地方及它們建立的資源。
- ACR 中的 chart 與映像一樣計入 registry 儲存量；它們很小，但舊版本會累積起來。
  請使用保留及清除功能（參閱 [ACR 存放映像及 Helm chart](/docs/cloud/azure/containers-aks/acr-oci-registry)）。
- Ingress 的選擇會改變帳單：AGC 是另行計費的 Azure 資源，而 application
  routing add-on 在你的節點內運行，並使用 Azure Load Balancer。
- Flux extension 在 AKS 上免費；你需要為其 controller 使用的節點容量付費。
- 每個建立 `LoadBalancer` Service 的 chart 都會建立 Azure load balancer 規則及公用 IP。
  安裝第三方 chart 前，請在 `helm template` 輸出中檢查這些資源。

## 安全最佳實踐

- 將 chart 存放在你自己的 ACR，並以版本安裝，或在 Helm 4 中以 digest 安裝；生產環境中不要
  直接從公開 chart repository 安裝。
- 為 chart 及映像簽署，並在叢集中驗證簽章（參閱
  [ACR 存放映像及 Helm chart](/docs/cloud/azure/containers-aks/acr-oci-registry) 的簽署章節）。
- CI 以 OpenID Connect 登入；不用 client secret、ACR 不啟用 admin user、不用 cluster admin
  kubeconfig。
- 給部署 identity 一個限於 Namespace 範圍的 Kubernetes role，而不是 cluster admin。
- 不要將 secret 放在 values 中；使用 Key Vault 配搭 CSI driver 及 Workload ID。
- 安裝前審查第三方 chart：執行 `helm template`，留意叢集範圍的 RBAC、
  privileged Pod 及 host mount。
- 限制誰可以讀取 release Namespace 中的 Secret，因為 release Secret 包含完整的
  已渲染 manifest 及 values。

## 疑難排解 {#troubleshooting}

| 症狀 | 可能原因 | 檢查項目 |
| --- | --- | --- |
| `UPGRADE FAILED: another operation (install/upgrade/rollback) is in progress` | 先前的 release 被中斷，卡在 `pending-upgrade` 或 `pending-install` | `helm history`；`helm rollback` 到最後一個 `deployed` revision；最後手段是刪除處於 pending 狀態的最新 `sh.helm.release.v1` Secret |
| `helm pull` 或 `helm push` 時出現 `401 Unauthorized` 或 `403` | ACR token 過期、缺少 AcrPull/AcrPush（或 ABAC repository role）、registry 防火牆 | 重新執行 `helm registry login`；角色指派；網絡規則及私人端點 DNS |
| 轉用 Helm 4 後 `helm registry login` 失敗 | 傳入了完整 URL | 只傳入 `contoso.azurecr.io` |
| 使用 `--wait` 時 release 逾時 | Pod 一直未能 Ready（拉取映像、probe、Pending Pod） | `kubectl describe pod`、事件，參閱 [AKS 上的 Pod 疑難排解](/docs/cloud/azure/containers-aks/aks-pods#troubleshooting) |
| `rendered manifests contain a resource that already exists` | 資源在 Helm 以外建立，或由另一個 release 建立 | 以正確的 label 及 annotation 接管，或在 Terraform 中使用 `take_ownership`，或刪除它 |
| 轉用 Helm 4 後出現欄位衝突 | Server-side apply 與另一個 field manager 衝突 | 檢查 `managedFields`；在解決前讓 release 保持 client-side apply |
| CRD 變更未套用 | Helm 永不升級 `crds/` 中的 CRD | 分開套用 CRD |
| `exec: executable kubelogin not found` | runner 或 Terraform 主機上沒有 kubelogin | 安裝 kubelogin（`azure/use-kubelogin` 或 `az aks install-cli`） |
| Flux `HelmRelease` 沒有 reconcile | Source 未就緒、chart 版本錯誤、ACR 驗證問題 | `kubectl -n flux-system get helmreleases,ocirepositories`、Flux controller 日誌 |

## 常見陷阱

| 陷阱 | 為何有害 | 修正方法 |
| --- | --- | --- |
| CI 仍在使用 Helm 3 | 2027 年 2 月後不再有更新 | 轉用 Helm 4 並改名已棄用的參數 |
| values 檔案中放 secret | 會儲存在 Git 及 release Secret 中 | Key Vault 配搭 CSI driver |
| 從社群 chart 安裝 ingress-nginx | 上游已於 2026 年 3 月停止維護 | App routing Gateway API 或 AGC |
| 同一元件同時用 chart 及 add-on | Controller 重複及 CRD 衝突 | 使用 add-on 或 extension |
| values 中使用 `latest` 映像 tag | Release 無法重現，回滾毫無作用 | 以 `required` 強制映像 tag，由 CI 設定 |
| Terraform 中 release 歷史無上限 | Secret 在 Namespace 中不斷累積 | 設定 `max_history` |
| 由 Terraform 管理應用程式 release | Plan 緩慢，應用程式失敗會阻擋基礎設施 | 應用程式交由 CI 或 Flux |
| Flux 及 CI 同時升級同一個 release | 無休止的 drift 及意料之外的回滾 | 每個 release 只有一個擁有者 |
| 以為 CRD 會升級 | 舊的 CRD schema 默默保留 | 獨立的 CRD 生命週期 |

## 生產環境檢查清單

- [ ] CI 中固定 Helm 4 版本，且在該 AKS 版本支援的 Kubernetes 範圍內。
- [ ] Chart 及映像存放在你自己的 ACR；安裝時固定版本或 digest。
- [ ] 每個服務一個 chart，每個環境的 values 存於 Git，並備有 `values.schema.json`。
- [ ] 每次升級都使用 `--rollback-on-failure --wait --timeout` 及 `--history-max`。
- [ ] CI 以 OpenID Connect 登入；部署 role 限於 Namespace 範圍；不用 admin kubeconfig。
- [ ] Secret 透過 CSI driver add-on 配搭 Workload ID 從 Key Vault 取得。
- [ ] Ingress 使用 app routing Gateway API 實作、AGC 或 Istio；不使用 ingress-nginx chart。
- [ ] 有 add-on 或 extension 的地方就使用它們；自行管理的 chart 列出擁有者。
- [ ] CRD 升級流程已記錄在文件中。
- [ ] 每個 release 只有一個 release 擁有者（CI、Flux 或 Terraform）。

## 參考資料

- [Helm 4 概覽](https://helm.sh/docs/overview/)
- [Helm 4 發佈](https://helm.sh/blog/helm-4-released/)
- [Helm 3 終止支援](https://helm.sh/blog/helm-v3-end-of-life/)
- [Helm 版本支援政策](https://helm.sh/docs/topics/version_skew/)
- [在 AKS 中以 Helm 安裝現有應用程式](https://learn.microsoft.com/en-us/azure/aks/kubernetes-helm)
- [將 Helm chart push 到及 pull 自 Azure Container Registry](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-helm-repos)
- [AKS 中的 Ingress](https://learn.microsoft.com/en-us/azure/aks/concepts-network-ingress)
- [以 application routing add-on 提供受管理的 NGINX ingress](https://learn.microsoft.com/en-us/azure/aks/app-routing)
- [什麼是 Application Gateway for Containers？](https://learn.microsoft.com/en-us/azure/application-gateway/for-containers/overview)
- [以 AKS add-on 部署 ALB Controller](https://learn.microsoft.com/en-us/azure/application-gateway/for-containers/quickstart-deploy-application-gateway-for-containers-alb-controller-addon)
- [Ingress NGINX 退役（Kubernetes blog）](https://kubernetes.io/blog/2025/11/11/ingress-nginx-retirement/)
- [AKS 的 add-on、extension 及其他整合](https://learn.microsoft.com/en-us/azure/aks/integrations)
- [AKS 的 cluster extension](https://learn.microsoft.com/en-us/azure/aks/cluster-extensions)
- [AKS 及 Azure Arc 上以 Flux v2 實行 GitOps](https://learn.microsoft.com/en-us/azure/azure-arc/kubernetes/conceptual-gitops-flux2)
- [在 AKS 中使用 Azure Key Vault provider for Secrets Store CSI Driver](https://learn.microsoft.com/en-us/azure/aks/csi-secrets-store-driver)
- [使用 GitHub Actions 以 OpenID Connect 連接 Azure](https://learn.microsoft.com/en-us/azure/developer/github/connect-from-azure-openid-connect)
- [Azure/login action](https://github.com/Azure/login)
- [Azure/setup-helm action](https://github.com/Azure/setup-helm)
- [Azure/use-kubelogin action](https://github.com/Azure/use-kubelogin)
- [kubelogin](https://github.com/Azure/kubelogin)
- [Terraform：helm provider](https://registry.terraform.io/providers/hashicorp/helm/latest/docs)
- [Terraform：helm_release](https://registry.terraform.io/providers/hashicorp/helm/latest/docs/resources/release)
- [helm-diff plugin](https://github.com/databus23/helm-diff)
