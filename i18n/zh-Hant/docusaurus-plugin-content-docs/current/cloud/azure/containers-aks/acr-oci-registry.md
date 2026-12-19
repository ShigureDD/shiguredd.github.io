---
sidebar_position: 3
description: 我如何以 Azure Container Registry 作為 Azure Kubernetes Service 所用容器映像及 Helm chart 的單一 OCI registry，涵蓋身份驗證、tag 鎖定、清理（purge）、掃描、artifact cache、geo-replication、簽署及私人端點。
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
  - ACR 私人端點
  - ACR artifact cache
  - Notation 簽署
  - acr purge
  - Terraform azurerm_container_registry
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# 以 Azure Container Registry 存放映像及 Helm chart

本頁記錄我如何把 Azure Container Registry（ACR）用作 Azure Kubernetes Service（AKS）唯一的存放地點，
同時存放容器映像及 Helm chart。所有內容都以 OCI artifact 形式儲存，
AKS 以其 kubelet managed identity 拉取，CI 以 Microsoft Entra ID 登入推送，而在
生產環境中，registry 位於私人端點之後。AWS 版本是
[以 Amazon ECR 存放映像及 Helm chart](/docs/cloud/aws/containers-eks/ecr-oci-registry)，兩頁
採用相同結構。

:::note 已對照官方文件核對
已於 2026 年 12 月對照 Microsoft Learn、helm.sh、Terraform Registry 及 Notation 項目文件核對。
本頁提及的數項 ACR 功能（retention policy、`acr purge`、部分 artifact cache
來源）仍處於預覽階段，依賴前請先確認其狀態。本頁所有程式碼
僅作示意，並未在真實訂閱上執行。
:::

## 是什麼及何時使用

ACR 是一個託管的私人 OCI distribution registry。它把容器映像、Helm chart、
簽署、SBOM 及任何其他 OCI artifact 存放在同一個 registry（例如
`contoso.azurecr.io`）下的 repository 中。它接入 Microsoft Entra ID 作身份驗證，並以 Azure RBAC 作
授權，AKS 無需任何 image pull secret 即可從中拉取。

在以下情況使用 ACR：

- 你的工作負載運行於 AKS、Azure Container Apps 或 App Service，並希望拉取流量留在
  Azure 骨幹網絡上，並以 managed identity 驗證。
- 你希望映像及 Helm chart 在同一個 registry 中並列管理版本，令 chart
  `contoso.azurecr.io/helm/web:1.4.2` 與映像 `contoso.azurecr.io/web:1.4.2` 遵循相同的
  存取規則、網絡規則及保留設定。
- 你需要私人網絡、跨區域 geo-replication，或為供應鏈控制而簽署 artifact。

刻意選擇 SKU。**Basic** 適合學習。**Standard** 涵蓋大部分單一區域
團隊。**Premium** 是我在生產環境使用的，因為私人端點、geo-replication、
retention policy、customer managed key 及更高吞吐量都只限 Premium。關於 AKS 如何拉取
及運行這些映像，請參閱 [AKS Pods](/docs/cloud/azure/containers-aks/aks-pods)；關於 chart
如何發佈，請參閱 [Helm on AKS](/docs/cloud/azure/containers-aks/helm-on-aks)。

## 架構

```mermaid
flowchart LR
  dev["開發人員或 CI runner"] -->|"az acr login / OIDC"| entra["Microsoft Entra ID"]
  dev -->|"docker push / helm push"| acr["ACR Premium (East Asia)"]
  acr -->|"geo-replication"| replica["ACR 副本 (Southeast Asia)"]
  upstream["Docker Hub, MCR, GHCR"] -->|"artifact cache 規則"| acr
  subgraph vnet["虛擬網絡 10.0.0.0/16"]
    pe["私人端點 (privatelink.azurecr.io)"]
    aks["AKS node pools"]
  end
  aks -->|"以 kubelet identity 拉取 (AcrPull)"| pe
  pe --> acr
  defender["Microsoft Defender for Containers"] -->|"掃描映像"| acr
```

我追求的流程：

1. CI 以 OpenID Connect 登入（不儲存任何 secret），建置映像、打包 chart，並
   把兩者推送到主區域的 registry。
2. ACR 把內容複製到第二個區域。各區域的 AKS 叢集透過相同的 login server 名稱，
   從最近的副本拉取。
3. AKS 節點透過私人端點連接 registry；公用網絡存取已停用。
4. Defender 掃描 registry 中的映像；Notation 簽署以 OCI
   referrer 形式存放在映像旁邊，並於 admission 時檢查。

## OCI artifact

ACR 是 OCI distribution registry，因此 Helm chart 只是 repository 中的另一種 artifact 類型。
實際上有幾點值得注意：

- 由 Helm 3.8.0 起，Helm OCI 支援預設啟用。較早版本將其視為實驗性功能。
  Helm 4 原生支援 OCI registry。
- 舊有的 `az acr helm` 指令群組（Helm 2 風格的 chart repository）已於 **2025 年
  9 月 15 日退役**。任何針對 ACR、以 `index.yaml` 為基礎的工作流程都必須轉用 OCI。
- OCI registry 無法以 `helm search repo` 搜尋。你可以用
  `az acr repository list` 及 `az acr repository show-tags`，或 `helm show chart` 瀏覽 chart。
- Chart 名稱對應到 repository。`helm push web-1.4.2.tgz oci://contoso.azurecr.io/helm`
  會建立 repository `helm/web`，tag 為 `1.4.2`（即 chart 版本）。
- 把映像及 chart 放在不同的命名空間，例如映像用 `web`，chart 用 `helm/web`。
  這樣保留設定、token scope 及 ABAC 條件便可分別處理它們。

| Artifact | 參照範例 | 常見產生者 |
| --- | --- | --- |
| 容器映像 | `contoso.azurecr.io/web:1.4.2` | `docker build` / `az acr build` |
| Helm chart | `oci://contoso.azurecr.io/helm/web` 版本 `1.4.2` | `helm package` + `helm push` |
| 簽署 | 映像 digest 的 referrer | `notation sign` |
| SBOM 或掃描結果 | 映像 digest 的 referrer | `oras attach` 或 CI 工具 |
| 快取的上游映像 | `contoso.azurecr.io/nginx:1.29` | artifact cache 規則 |

## 身份驗證

ACR 支援多種登入方式。我按呼叫者是誰來選擇：

| 呼叫者 | 我使用的方法 | 備註 |
| --- | --- | --- |
| 使用手提電腦的工程師 | 以 Entra ID 執行 `az acr login` | Token 有效 3 小時 |
| GitHub Actions 或 Azure Pipelines | OIDC federated credential + `az acr login` | 沒有長期有效的 secret |
| AKS kubelet | 具 AcrPull 的 kubelet managed identity | 由 `--attach-acr` 或角色指派設定 |
| 與 registry API 溝通的 Pod | Microsoft Entra Workload ID | 適用於推送或檢查 artifact 的工具 |
| 無法使用 Entra ID 的外部系統 | Repository scoped token | 除非設定到期日，否則密碼不會過期 |
| 其他任何情況 | Admin user | 關閉。單一共用帳戶，不建議使用 |

有兩種角色模型，按 registry 選擇：

- **RBAC registry 權限**（預設）：內置角色 `AcrPull`、`AcrPush` 及 `AcrDelete`
  套用於整個 registry。
- **RBAC registry + ABAC repository 權限**：以
  `az acr update --name contoso --role-assignment-mode rbac-abac` 啟用。之後角色指派可以附帶
  條件，把範圍限制在特定 repository 前綴。在此模式下 `AcrPull` 及 `AcrPush` 不會
  生效；你要改用 `Container Registry Repository Reader`、
  `Container Registry Repository Writer`、`Container Registry Repository Contributor` 及
  `Container Registry Repository Catalog Lister` 等角色。

:::warning ABAC 與 attach-acr
`az aks update --attach-acr` 指派的是 `AcrPull`，而 ABAC 模式的 registry 會忽略它。對於這類
registry，請跳過 `--attach-acr`，自行把 `Container Registry Repository Reader` 指派給 kubelet
identity。
:::

以 Entra ID token 為 Helm 登入。使用公開的 access token 時，用戶名按設計是全零的 GUID：

```bash
# 示意：把 Entra ID 工作階段換成 ACR token，並讓 Helm 登入
ACR_NAME=contoso
TOKEN=$(az acr login --name "$ACR_NAME" --expose-token --output tsv --query accessToken)
echo "$TOKEN" | helm registry login "$ACR_NAME.azurecr.io" \
  --username 00000000-0000-0000-0000-000000000000 \
  --password-stdin
```

在 Helm 4 中，`helm registry login` 只接受 registry 主機名稱（`contoso.azurecr.io`），不接受
`oci://` 或 repository 路徑。

對於只能使用 basic auth 的系統，應建立 repository scoped token，而不是啟用
admin user：

```bash
# 示意：為單一 chart repository 建立唯讀 token，密碼會到期
az acr token create --name chart-reader --registry contoso \
  --repository helm/web content/read metadata/read \
  --output json
az acr token credential generate --name chart-reader --registry contoso \
  --password1 --expiration-in-days 90
```

## 推送及安裝 chart

一個 chart 由打包到安裝的完整流程：

```bash
# 示意：打包、推送、檢查及安裝存放於 ACR 的 chart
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

為我省卻麻煩的習慣：

- 一定要傳入 `--version`。沒有它，Helm 會解析為最高的語意化版本 tag，而那
  未必是你測試過的版本。
- 需要位元組層級的確定性時，以 digest 固定。Helm 4 可以直接安裝
  `oci://contoso.azurecr.io/helm/web@sha256:...`。
- 先推送映像，再推送參照它的 chart，這樣 chart 永遠不會指向一個
  尚未存在的映像。
- 把 chart 版本視為不可變。每次改動都提升 chart 版本，然後鎖定 tag
  （參閱 [Tag 鎖定](#tag-locking)）。
- 把公開 chart 匯入你的 registry，而不是直接從互聯網安裝：
  從上游 repository `helm pull`，然後 `helm push` 到 `oci://contoso.azurecr.io/helm`。
  對於以 OCI 託管的上游 chart，`az acr import` 也可以。

## Tag 鎖定 {#tag-locking}

ACR 沒有適用於整個 registry 的「immutable tags」開關。你要改為以屬性鎖定個別 tag 或整個
repository：

```bash
# 示意：令已發佈的 chart 及映像不可更改及不可刪除
az acr repository update --name contoso --image helm/web:1.4.2 \
  --write-enabled false --delete-enabled false
az acr repository update --name contoso --image web:1.4.2 \
  --write-enabled false --delete-enabled false

# 鎖定整個 repository（所有現有 tag），例如一條基礎映像線
az acr repository update --name contoso --repository base/ubuntu \
  --write-enabled false

# 檢查屬性
az acr repository show --name contoso --image helm/web:1.4.2 \
  --query changeableAttributes
```

- `--write-enabled false` 阻止覆寫 tag；`--delete-enabled false` 阻止刪除。
- 已鎖定的 artifact 會被 retention policy 及 `acr purge` 略過（除非你在 purge 時傳入
  `--include-locked`）。
- 我把鎖定作為發佈 pipeline 的最後一步，在掃描及簽署成功之後才執行。

## 保留及清理

如果讓 CI 每次 commit 都推送，registry 會無限增長。ACR 提供兩種工具，但只有其中一種
對 Helm chart 有幫助。

| 功能 | 狀態 | SKU | 移除甚麼 | 是否涵蓋 Helm chart 及 OCI manifest |
| --- | --- | --- | --- | --- |
| Retention policy | 預覽 | Premium | 0 至 365 日後（預設 7 日）未加 tag 的 manifest | 否 |
| `acr purge`（以 ACR task 執行） | 預覽 | 全部 | 比指定時長更舊且符合篩選條件的 tag，以及未加 tag 的 manifest | 是 |

Retention policy 不支援 OCI manifest，即是它不會清理 Helm chart
或以 OCI media type 推送的映像。它亦只適用於啟用之後才變成未加 tag 的 manifest。
真正的清理請使用 `acr purge`：

```bash
# 示意：先 dry run，然後排程每日的 purge task
PURGE_CMD="acr purge --filter 'web:.*' --filter 'helm/web:.*' \
  --ago 30d --keep 20 --untagged"

az acr run --registry contoso \
  --cmd "$PURGE_CMD --dry-run" /dev/null

az acr task create --name purge-web --registry contoso \
  --cmd "$PURGE_CMD" \
  --schedule "0 1 * * *" \
  --context /dev/null
```

- `--ago` 是最後更新的時間；`--keep` 無論多舊都保留最新的 N 個符合條件的 tag；
  `--untagged` 亦會刪除沒有 tag 的 manifest。
- Purge 預設會略過已鎖定的 tag，這正是已發佈版本要鎖定的原因。
- Task 執行預設在 600 秒後逾時，可提高至最多 3,600 秒
  （`--timeout`）。在大型 registry 上，把篩選條件拆分到多個 task。

在 Premium 上，為 Docker v2 映像啟用 retention policy 仍然值得：

```bash
# 示意：未加 tag 的 Docker v2 manifest 保留 7 日（預覽）
az acr config retention update --registry contoso \
  --status enabled --days 7 --type UntaggedManifests
```

## 掃描

ACR 本身沒有內置掃描器；掃描由 **Microsoft Defender for Cloud** 提供：

- 啟用 **Defender for Containers**（或附有 registry access
  extension 的 Defender CSPM 方案）。漏洞評估是無代理程式（agentless）的，由 Microsoft Defender
  Vulnerability Management 提供。
- 新映像會在推送後數小時內掃描。過去 30 日內推送或拉取過的映像，
  或在受監控叢集中運行的映像，每日重新掃描。
- 它涵蓋 Linux 及 Windows 映像的作業系統套件，以及 Linux 映像的語言套件。
  Helm chart 本身不會被掃描；請掃描它們參照的映像。
- 如果公用網絡存取已停用，Defender 會以受信任服務身份連接 registry。保持
  「Allow trusted Microsoft services」開啟（`network_rule_bypass_option = "AzureServices"`）。

在 CI 中，我仍會在推送前執行掃描器（例如 Trivy），令嚴重漏洞能及早令
建置失敗，並以 Defender 的結果處理在 registry 中存放較久的映像。

## Artifact cache

Artifact cache 規則透過 ACR 拉取上游映像，令叢集永遠不會直接呼叫 Docker Hub 或其他
公開 registry。這樣可避開匿名拉取的速率限制，並令所有拉取都留在私人
網絡上。

- Artifact cache 文件列出 Basic、Standard 及 Premium。ACR SKU 比較頁面則列出
  只限 Standard 及 Premium。請查看最新文件確認你的 SKU。
- 每個 registry 最多 1,000 條 cache 規則，而且規則不可重疊。
- 內容在首次拉取時快取；新的上游 tag 不會自動拉取。
- Docker Hub 需要 **credential set**（只允許已驗證的拉取）。憑證以
  secret 形式存放在 Azure Key Vault，credential set 的 managed identity 需要讀取權限。
- 支援的上游包括 Docker Hub、Microsoft Artifact Registry、GitHub Container Registry、
  Quay、registry.k8s.io、ECR Public、Google Artifact Registry 等；請查看文件中的表格，
  了解哪些允許匿名拉取。

```bash
# 示意：以 Key Vault secret 透過 ACR 快取 Docker Hub 的 nginx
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

# 之後 Pod 使用 contoso.azurecr.io/nginx:1.29，而不是 docker.io/library/nginx:1.29
```

## Geo-replication

Geo-replication（Premium）保留單一 registry 名稱，並把內容複製到其他區域。

- 客戶端繼續使用 `contoso.azurecr.io`。全域端點會把每次拉取導向最近的
  健康副本，如果某個副本不健康，DNS 會在數分鐘內完成容錯移轉。429（節流）
  不會觸發容錯移轉。
- 複製是最終一致的。第二個區域的叢集在推送後短時間內可能看到「manifest unknown」。
  Webhook 會在每個副本完成複製時觸發，因此請由副本 webhook 觸發
  部署，或重試。
- 吞吐量限制按每個副本計算，這亦能把拉取負載分散到各區域。
- 儲存按每個副本收費，區域之間的複製流量按數據
  傳輸收費。
- 可選的區域端點（例如 `contoso.eastasia.geo.azurecr.io`）讓客戶端固定使用
  特定副本。以 `az acr update --regional-endpoints enabled` 啟用（Azure CLI 2.86.0
  或以上）。

```bash
# 示意：為 East Asia 的 registry 加入 Southeast Asia 副本
az acr replication create --registry contoso --location southeastasia
az acr replication list --registry contoso --output table
```

區域備註：ACR 在 East Asia 及 Southeast Asia 都有提供，兩個區域都有
可用區域。Microsoft 表示在支援的區域中，所有 SKU 預設啟用區域冗餘（zone redundancy）；
各區域 artifact cache 上游及 Artifact Signing 的可用性在此未有核實。

## 簽署

Microsoft 目前的建議是 **Notation**（CNCF Notary Project 的工具），並把金鑰及
憑證存放在 Azure Key Vault：

- 安裝 Notation 及 `notation-azure-kv` 外掛程式（撰寫時為 v1.2.1）。
- 簽署者需要 `Key Vault Certificates Officer`（管理憑證）、
  `Key Vault Crypto User`（簽署）及 registry 的推送權限：`AcrPush` 及 `AcrPull`，或在 ABAC
  registry 上使用 `Container Registry Repository Reader` 及 `Container Registry Repository Writer`。
- 簽署以映像 digest 的 OCI referrer 形式存放。自外掛程式 v1.2.0 起，referrers
  tag schema 為預設，並支援 RFC 3161 時間戳記。
- 以 customer managed key 加密的 registry 不支援 Referrers API；把 CMK 與簽署
  結合前請先確認這一點。
- 如需由 Microsoft 管理、來自公開 CA 的憑證，請參閱 **Artifact Signing**（前稱
  Trusted Signing）。
- AKS 上的驗證在 admission 時以 Ratify 及 Azure Policy 進行。

```bash
# 示意：以 Key Vault 憑證按 digest 簽署映像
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

ACR 中的 Docker Content Trust 已被棄用，並將於 2028 年 3 月 31 日移除。不要在其上開展
新工作。

## 私人端點

在生產環境中，我會停用公用存取，並在 AKS 虛擬網絡中為 registry 建立私人端點
（只限 Premium）。

- 私人 DNS 區域必須是 `privatelink.azurecr.io`，並連結到每個需要拉取的虛擬網絡。
- 私人端點會自動啟用 **dedicated data endpoints**（專用數據端點），例如
  `contoso.eastasia.data.azurecr.io`。防火牆及 DNS 除了 login server 之外，亦需要處理這些端點。
- 每個私人端點為 registry 使用一個 IP，另外每個副本區域的數據端點各使用一個
  （如啟用區域端點，每個區域再多一個）。兩個區域（主區域
  加一個副本）即是 3 個 IP，啟用區域端點則為 5 個。
- 如果任何私人端點子網沒有空閒 IP，加入副本會失敗並回滾。規劃
  子網大小時要預留增長空間。
- 停用公用存取後，ACR Tasks（包括 purge 及 `az acr build`）及 Defender 需要
  受信任服務存取（Terraform 中 tasks 用 `network_rule_bypass_for_tasks_enabled`），或在虛擬網絡中使用
  專用 agent pool。關閉公用存取前請先測試這些功能。

```bash
# 示意：確認在叢集網絡內 registry 解析為私人 IP
kubectl run dns-test --rm -it --restart=Never --image=contoso.azurecr.io/tools/netshoot:1.0 -- \
  sh -c "nslookup contoso.azurecr.io && nslookup contoso.eastasia.data.azurecr.io"
```

## 以 Terraform 逐步設定

以下 Terraform 會在 East Asia 建立一個 Premium registry，連同一個 Southeast Asia 副本、
停用公用存取、一個私人端點、為現有 AKS
叢集設定的 AcrPull 角色指派，以及一條 cache 規則。內容僅作示意；請按需要調整名稱及網絡 ID。

```hcl
# 僅作示意，並未在真實訂閱上套用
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
  # 讓 purge task 等 ACR Tasks 可連接受網絡限制的 registry
  network_rule_bypass_for_tasks_enabled = true
  zone_redundancy_enabled       = true # ForceNew：首次 apply 前決定
  data_endpoint_enabled         = true

  georeplications {
    location                = "southeastasia"
    zone_redundancy_enabled = true
  }

  tags = {
    environment = "prod"
  }
}

# Kubelet identity 拉取映像及 chart。
# 在 ABAC 模式的 registry 上，改用 "Container Registry Repository Reader"。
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

# 適用於允許匿名拉取之上游的 cache 規則（無需 credential set）
resource "azurerm_container_registry_cache_rule" "mcr_dotnet" {
  name                  = "dotnet-aspnet"
  container_registry_id = azurerm_container_registry.main.id
  source_repo           = "mcr.microsoft.com/dotnet/aspnet"
  target_repo           = "dotnet/aspnet"
}
```

然後是日常的 CLI 流程：

```bash
# 示意：針對上面建立的 registry 的 CLI 流程
# 1. 登入（工程師，或 CI 完成 OIDC 登入後）
az acr login --name contoso

# 2. 建置並推送映像（或使用 docker build + docker push）
az acr build --registry contoso --image web:1.4.2 ./src/web

# 3. 打包並推送 chart
helm package ./charts/web --version 1.4.2 --app-version 1.4.2
TOKEN=$(az acr login --name contoso --expose-token --output tsv --query accessToken)
echo "$TOKEN" | helm registry login contoso.azurecr.io \
  --username 00000000-0000-0000-0000-000000000000 --password-stdin
helm push web-1.4.2.tgz oci://contoso.azurecr.io/helm

# 4. 鎖定發佈版本
az acr repository update --name contoso --image web:1.4.2 --write-enabled false --delete-enabled false
az acr repository update --name contoso --image helm/web:1.4.2 --write-enabled false --delete-enabled false

# 5. 如果角色指派沒有使用 Terraform，把 registry 連接到 AKS
az aks update --resource-group rg-aks --name aks-contoso-prod --attach-acr contoso

# 6. 驗證叢集可以從 registry 拉取
az aks check-acr --resource-group rg-aks --name aks-contoso-prod --acr contoso.azurecr.io

# 7. 部署
helm upgrade --install web oci://contoso.azurecr.io/helm/web --version 1.4.2 \
  --namespace web --create-namespace --values values/prod.yaml
```

## 限制

以下數值取自 2026 年 12 月的 ACR service tiers 頁面。規劃前請先查看該頁面。

| 項目 | Basic | Standard | Premium |
| --- | --- | --- | --- |
| 包含的儲存空間 | 10 GiB | 100 GiB | 500 GiB |
| 最大儲存空間 | 40 TiB | 40 TiB | 100 TiB |
| 最大 layer 大小 | 195 GiB | 195 GiB | 195 GiB |
| 最大 manifest 大小 | 4 MiB | 4 MiB | 4 MiB |
| Webhook | 2 | 10 | 500 |
| 私人端點 | 不支援 | 不支援 | 200 |
| 公用 IP 網絡規則 | 不支援 | 不支援 | 200 |
| Token 及 scope map | 100 | 500 | 50,000 |
| Geo-replication、retention policy、CMK、connected registry | 否 | 否 | 是 |
| 匿名拉取 | 否 | 是 | 是 |

請求速率限制（每分鐘請求數）由 Basic 及 Standard 共用，Premium 則加倍：

| 操作 | Basic 及 Standard，每個 registry | Premium，每個 registry | 每個身份（Basic 及 Standard / Premium） |
| --- | --- | --- | --- |
| 數據平面讀取（拉取） | 10,000 | 20,000 | 5,000 / 10,000 |
| Metadata 讀取 | 4,000 | 8,000 | 2,000 / 4,000 |
| 列出 referrer | 500 | 2,000 | 250 / 1,000 |
| 數據平面寫入（推送） | 2,000 | 4,000 | 未列出 |

超出限制時，ACR 會回傳 HTTP 429 並附帶 `Retry-After` header。Premium 的限制按每個
副本計算。其他限制：1,000 條 artifact cache 規則；`acr purge` task 逾時預設 600 秒，
最多 3,600 秒。

## 費用注意事項

我不會在此列出價格；請使用
[Azure Container Registry 價格頁面](https://azure.microsoft.com/en-us/pricing/details/container-registry/)
及你所在區域的價格計算機。帳單的構成方式：

- **每個 registry 每日的 SKU 費用。** Basic、Standard 及 Premium 各有一個每日費率，當中包含
  一定的儲存額度。
- **超出包含額度的儲存空間**，按每 GiB 每月收費。儲存按每個
  geo-replica 收費：1 GiB 複製到 5 個副本，按 5 GiB 收費。每個副本區域亦有
  其各自的 registry 費用；請參閱價格頁面。
- **數據傳輸。** 區域之間的複製及流出到互聯網均會收費。同一區域的 AKS
  透過私人端點拉取可避免互聯網流出費用，但私人端點
  本身有按小時及按 GB 計算的費用。
- **ACR Tasks**（建置及排程 purge）按運算秒數收費。
- **Defender for Containers** 按其自身方案收費，不屬於 ACR 費用。

真正推高我帳單的項目：未清理的 CI 映像（以 `acr purge` 解決）、已不再
運行叢集的區域中的副本，以及本可用 Standard 的開發 registry 卻用了 Premium。

## 安全最佳實踐

- 停用 admin user（`admin_enabled = false`），不要在 pipeline 中使用它。
- 全面使用 Entra ID：AKS 及 Azure 服務使用 managed identity，CI 使用 OIDC federated
  credential，Pod 使用 Workload ID。Token 只用於無法使用 Entra ID 的系統，並且
  設定密碼到期日。
- 最小權限：叢集用 `AcrPull`，只有發佈 pipeline 用 `AcrPush`，清理自動化用
  `AcrDelete`。在共用 registry 上轉用 ABAC 模式，令各團隊只限於其自己的
  repository 前綴。
- 在生產環境停用公用網絡存取並使用私人端點。只在需要 Defender 或 ACR Tasks 時
  才保留受信任服務 bypass。
- 鎖定已發佈的 tag，並以版本或 digest 固定部署。
- 在 CI 中於推送前掃描，並以 Defender for Containers 持續掃描。
- 以 Notation 簽署，並在 admission 時以 Ratify 及 Azure Policy 強制驗證。
- 透過 artifact cache 取得公開映像，並以 AKS 的 Azure Policy 阻止直接從公開 registry
  拉取。
- 把 registry 資源日誌（登入及 repository 事件）傳送到 Log Analytics workspace，並在
  出現意外刪除時發出警報。
- 只在合規要求時才考慮 customer managed key；留意簽署方面的 Referrers API 限制。

## 疑難排解 {#troubleshooting}

| 症狀 | 可能原因 | 我會檢查甚麼 |
| --- | --- | --- |
| Pod 出現 `ErrImagePull` 或 `ImagePullBackOff`，並帶有 `401 Unauthorized` | Kubelet identity 沒有拉取角色，或 ABAC registry 使用了 `AcrPull` | `az aks check-acr`；在 ABAC registry 上指派 `Container Registry Repository Reader` |
| 客戶端收到 `403 Forbidden` | 公用存取已停用或 IP 未獲允許 | 客戶端是否位於已連結的虛擬網絡；`az acr show --query publicNetworkAccess` |
| `helm push` 失敗並顯示 `unauthorized` | Helm 工作階段已過期（3 小時 token）或登入時使用了 `oci://` 前綴 | 以新 token 重新執行 `helm registry login contoso.azurecr.io` |
| 在第二個區域推送後立即出現 `manifest unknown` | Geo-replication 仍在進行 | 重試，或由副本 webhook 觸發部署 |
| HTTP 429 `TOO MANY REQUESTS` | 每個 registry、副本或身份的速率限制 | 遵守 `Retry-After`；分散拉取；Premium；在節點上預先拉取 |
| 名稱在虛擬網絡內解析為公用 IP | 私人 DNS 區域缺失或未連結 | 區域 `privatelink.azurecr.io` 已連結到虛擬網絡；檢查數據端點記錄 |
| 啟用私人端點後拉取停滯 | 防火牆允許 login server 但不允許數據端點 | 允許 `contoso.eastasia.data.azurecr.io` 及副本的數據端點 |
| 加入副本失敗並消失 | 私人端點子網 IP 用盡 | 釋放 IP，或把私人端點移到較大的子網 |
| 舊 chart 永遠不會被刪除 | Retention policy 不涵蓋 OCI manifest | 使用排程的 `acr purge` task |
| Purge task 略過某些 tag | Tag 已鎖定 | 屬預期行為；只在確實需要時才使用 `--include-locked` |
| 找不到 `az acr helm` 指令 | 指令群組已於 2025 年 9 月 15 日退役 | 使用帶 `oci://` 的 `helm push` 及 `helm install` |
| 快取映像從不更新 | Artifact cache 只在拉取時擷取 | 透過 ACR 明確拉取新 tag |

Pod 端的拉取錯誤另請參閱 [AKS Pods 疑難排解](/docs/cloud/azure/containers-aks/aks-pods#troubleshooting)，
Helm release 錯誤請參閱 [Helm on AKS 疑難排解](/docs/cloud/azure/containers-aks/helm-on-aks#troubleshooting)。

## 常見陷阱

| 陷阱 | 為何有害 | 解決方法 |
| --- | --- | --- |
| 依賴 retention policy 清理 Helm chart | 它不支援 OCI manifest，所以 chart 會不斷累積 | 排程的 `acr purge` task |
| 在 ABAC 模式的 registry 上執行 `az aks update --attach-acr` | 它建立的 `AcrPull` 指派會被忽略；拉取以 401 失敗 | 把 `Container Registry Repository Reader` 指派給 kubelet identity |
| 在 Helm 4 中執行 `helm registry login oci://contoso.azurecr.io/helm` | 只接受主機名稱 | `helm registry login contoso.azurecr.io` |
| 安裝 chart 時不加 `--version` | 生產環境會取用版本最高的任何 chart | 一定要傳入 `--version` 或 digest |
| 防火牆只允許 login server | 拉取在專用數據端點上停滯 | 允許 `contoso.eastasia.data.azurecr.io` 及每個副本的數據端點 |
| 私人端點子網只按目前需要規劃大小 | 加入副本會失敗並回滾 | 為每個將來的副本預留空閒 IP |
| 未測試 tasks 及 Defender 便停用公用存取 | Purge task 及掃描會靜默停止 | 先設定受信任服務 bypass 或虛擬網絡 agent pool |
| 之後才在 Terraform 中更改 `zone_redundancy_enabled` | 該參數會強制建立新的 registry | 第一天便決定並明確設定 |
| 生產環境 manifest 直接從 Docker Hub 拉取 | 匿名速率限制導致 `ImagePullBackOff` | 使用帶 credential set 的 artifact cache 規則 |
| Customer managed key 加上 Notation 簽署 | CMK registry 不支援 Referrers API | 結合前先確認支援情況 |

## 生產環境檢查清單

- [ ] 主區域使用 Premium SKU，如第二個區域有叢集運行則在該區域設副本。
- [ ] 已停用 admin user；pipeline 中沒有 registry 密碼。
- [ ] AKS kubelet identity 具有 `AcrPull`（ABAC 上則為 `Container Registry Repository Reader`）。
- [ ] CI 以 OIDC federated credential 推送，且只具 `AcrPush`。
- [ ] 已停用公用網絡存取；私人端點及 `privatelink.azurecr.io` 區域已連結到
      每個需要拉取的虛擬網絡；子網大小已考慮副本。
- [ ] Chart 放在 `helm/*`，映像放在各自的 repository；每個發佈 tag 均已鎖定。
- [ ] 已排程帶 `--keep` 的 `acr purge` task，並已測試 dry run。
- [ ] 已啟用 Defender for Containers；如公用存取已停用，受信任服務 bypass 已開啟。
- [ ] 映像已以 Notation 簽署；Ratify 及 Azure Policy 在 AKS 上強制驗證。
- [ ] 每個公開基礎映像都有 artifact cache 規則；credential set 存放於 Key Vault。
- [ ] 資源日誌已傳送到 Log Analytics，並就刪除及 429 激增設定警報。
- [ ] 部署以 `--version`（或 digest）參照 chart，並以 tag 加 digest 參照映像。

## 參考資料

- [Azure Container Registry service tiers](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-skus)
- [在 Azure Container Registry 存放 Helm chart](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-helm-repos)
- [向 Azure container registry 進行身份驗證](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-authentication)
- [用於 repository 權限的 Azure 屬性型存取控制（ABAC）](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-rbac-abac-repository-permissions)
- [建立具 repository 範圍權限的 token](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-token-based-repository-permissions)
- [由 AKS 向 ACR 進行身份驗證](https://learn.microsoft.com/en-us/azure/aks/cluster-container-registry-integration)
- [鎖定 Azure container registry 中的容器映像](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-image-lock)
- [自動清理 Azure container registry 中的映像](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-auto-purge)
- [為未加 tag 的 manifest 設定 retention policy](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-retention-policy)
- [以 Microsoft Defender Vulnerability Management 進行 Azure 漏洞評估](https://learn.microsoft.com/en-us/azure/defender-for-cloud/agentless-vulnerability-assessment-azure)
- [Azure Container Registry 中的 artifact cache](https://learn.microsoft.com/en-us/azure/container-registry/artifact-cache-overview)
- [Azure Container Registry 中的 geo-replication](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-geo-replication)
- [以 Notation 及 Azure Key Vault 簽署容器映像](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-tutorial-sign-build-push)
- [以 Notation 及 CA 簽發的憑證簽署容器映像](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-tutorial-sign-trusted-ca)
- [Artifact Signing 概覽](https://learn.microsoft.com/en-us/azure/artifact-signing/overview)
- [Azure Container Registry 中的 content trust](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-content-trust)
- [使用 Private Link 私人連接 Azure container registry](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-private-link)
- [Azure Container Registry 價格](https://azure.microsoft.com/en-us/pricing/details/container-registry/)
- [Helm：使用以 OCI 為基礎的 registry](https://helm.sh/docs/topics/registries/)
- [Notary Project 文件](https://notaryproject.dev/docs/)
- [Terraform azurerm_container_registry](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/container_registry)
- [Terraform azurerm_container_registry_cache_rule](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/container_registry_cache_rule)
