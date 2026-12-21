---
sidebar_position: 1
description: Azure 資源層級 (租用戶、管理群組、訂閱、資源群組) 如何運作，以及如何劃分、命名、標記、鎖定、部署、搬移和刪除資源群組，附 Terraform、Bicep 及 Azure CLI 範例與已核實的限制。
author: ShigureDD
tags:
  - Azure
  - Resource Groups
  - Governance
  - Terraform
keywords:
  - Azure resource group
  - 資源群組
  - Azure resource hierarchy
  - management group
  - 管理群組
  - subscription
  - 訂閱
  - Azure Policy
  - resource lock
  - tag inheritance
  - deployment stacks
  - Bicep targetScope
  - move resources
  - delete resource group
  - node resource group
last_update:
  date: 2026/12/20 GMT+8
  author: ShigureDD
---

# 資源群組與 Azure 資源層級

每個 Azure 資源都只屬於一個 Resource Group (資源群組)，每個資源群組都只屬於一個 Subscription (訂閱)，而每個訂閱都掛在一棵 Management Group (管理群組) 樹之下，這棵樹屬於一個 Microsoft Entra ID 租用戶 (tenant)。這個層級決定了誰可以動甚麼、套用哪些原則、帳單記在哪裏，以及有人刪除一個容器時甚麼會一併消失。

這一頁涵蓋我在每個項目建立任何 VNet 或 VM 之前就會定下來的部分：資源層級、如何劃分資源群組、命名與標記、鎖定與預算、Terraform、Bicep 和 Azure CLI 的部署範圍，以及搬移和刪除資源群組時的陷阱。區域性 (zonal) 與區域備援 (zone-redundant) 部署請看 [Availability zones](/docs/cloud/azure/foundations/availability-zones)，通常放在共用資源群組中的網絡則請看 [Azure Virtual Network](/docs/cloud/azure/networking/virtual-network) 和 [Hub and spoke network](/docs/cloud/azure/networking/hub-spoke-network)。

## 何時使用

你一定會用到資源群組；Azure Resource Manager 不容許在沒有資源群組的情況下建立資源。真正需要決定的是：

- 需要多少個訂閱，以及它們在管理群組之下如何排列。
- 如何把一個工作負載拆分成多個資源群組 (按應用程式、按環境、按生命週期)。
- 在哪一層掛上哪些控制 (RBAC、Azure Policy、鎖定、預算)。
- 用 Terraform、Bicep 還是 deployment stacks 部署，以及在哪個範圍部署。

## 重點資料

| 項目 | 數值 |
| --- | --- |
| 管理範圍 | 管理群組、訂閱、資源群組、資源。較低層級會繼承較高層級的設定。 |
| 每個資源所屬的資源群組 | 剛好一個。資源群組不能巢狀。 |
| 資源群組位置 | 儲存資源群組的中繼資料 (metadata)。建立後不能更改。群組內的資源可以位於其他區域。 |
| 管理群組深度 | 根層級加最多六層 (不計訂閱層級)。每個租用戶 10,000 個管理群組。 |
| 每個訂閱的資源群組數量 | 980 |
| 每個資源群組的資源數量 | 每種資源類型 800 個 (部分類型豁免) |
| 部署歷史 | 每個資源群組 800 筆，接近上限時會自動刪除較舊的紀錄 |
| 標記 (tag) | 每個資源、資源群組或訂閱 50 個。資源不會從資源群組繼承標記。 |
| 鎖定 | `CanNotDelete` 或 `ReadOnly`，子範圍會繼承，每個唯一範圍 20 個 |
| 資源群組名稱 | 1 至 90 個字元：字母、數字、底線、連字號、句點和括號。不能以句點結尾。 |
| 費用 | 資源群組、訂閱和管理群組均免費 |

已於 2026 年 12 月對照官方文件核實。

## 架構

```mermaid
flowchart TD
  T["Microsoft Entra ID tenant"] --> R["Tenant root group"]
  R --> P["mg-platform"]
  R --> L["mg-landingzones"]
  P --> SC["sub-connectivity"]
  L --> SP["sub-contoso-prod"]
  L --> SN["sub-contoso-nonprod"]
  SC --> RGH["rg-hub-network-prod-eastasia-001"]
  SP --> RGW["rg-contoso-web-prod-eastasia-001"]
  SP --> RGD["rg-contoso-data-prod-eastasia-001"]
  RGW --> A1["App Service plan and web app"]
  RGD --> A2["Azure SQL and Key Vault"]
```

RBAC 角色指派、Azure Policy 指派和預算可以掛在管理群組以下的每一層。鎖定可以掛在訂閱、資源群組和資源層級，但不能掛在管理群組上。掛在較高層的設定會向下套用到其下所有訂閱、資源群組和資源。

## 核心組件

### 租用戶與管理群組

租用戶就是你的 Microsoft Entra ID 目錄 (見 [Microsoft Entra ID](/docs/cloud/azure/microsoft-entra-id))。同一棵管理群組樹中的所有訂閱都信任同一個租用戶。

每個租用戶都有一個根管理群組，顯示為 **Tenant root group**。它的 ID 就是租用戶 ID，不能被搬移或刪除，新訂閱預設會放在它之下。根層級之下最多可以建立六層管理群組；每個管理群組或訂閱只有一個上層。Cloud Adoption Framework (CAF) 建議把樹保持在三至四層，並為新訂閱設定預設管理群組，避免它們落在根層級。

Azure landing zone (ALZ) 的參考樹是這樣的：Tenant root group，一個中間根層 (例如 `mg-contoso`)，然後是 **Platform** (Security、Management、Connectivity、Identity)、**Landing zones** (Corp、Online)、**Sandboxes** 和 **Decommissioned**。我把它當作起點，再刪走小型機構用不着的部分。

### 訂閱

訂閱是帳單、配額和存取的邊界。它是：

- 預設拆分發票和費用報告的地方。
- 計算服務配額 (每個區域的 vCPU、公用 IP 等) 的地方。
- 註冊資源提供者 (resource provider) 的地方。
- 一個被入侵的 Owner 帳戶的影響範圍通常止步的地方。

我的規則：最少要把生產和非生產分開成不同訂閱，共用平台組件 (hub 網絡、防火牆、DNS) 另開一個訂閱。在訂閱之內，再用資源群組做更細的劃分。

### 資源群組

資源群組是一個生命週期與管理的容器：

- **每個資源只有一個歸屬。** 一個資源只屬於一個資源群組。不同資源群組中的資源仍然可以互相連接 (一個群組中的 web app 可以使用另一個群組中的資料庫)。
- **共用生命週期。** 刪除資源群組會刪除其中所有東西。會一起部署、更新和刪除的東西，就放在同一個群組。
- **位置代表中繼資料。** 資源群組的位置是 Azure 儲存其資源中繼資料的地方，這對合規很重要。資源可以位於與資源群組不同的區域，但 Microsoft 建議放在同一區域。
- **控制平面路由。** 這些資源的控制平面 (control plane) 操作會經由資源群組的位置路由。Resource Manager 會利用可用性區域和一個備援區域，透明地為自己的控制平面進行容錯移轉，但這只涵蓋管理操作。你正在運行的資源 (資料平面，data plane) 能否繼續運作，取決於它們自己的區域與可用性區域設計。
- **不能巢狀。** 資源群組裏面不能再有資源群組；改用命名、標記或更多訂閱。
- **位置不能更改。** 資源群組建立後不能更改位置。在 Terraform 中更改位置會強制建立新的資源群組，即是先銷毀。

### 治理掛在哪裏

| 控制 | 管理群組 | 訂閱 | 資源群組 | 資源 |
| --- | --- | --- | --- | --- |
| Azure RBAC 角色指派 | 可以 | 可以 | 可以 | 可以 |
| Azure Policy 指派 | 可以 | 可以 | 可以 | 可以 |
| 資源鎖定 | 不可以 | 可以 | 可以 | 可以 |
| 預算 (Cost Management) | 可以 | 可以 | 可以 | 不可以 (改為在預算中按資源或標記篩選) |
| 標記 | 不可以 | 可以 | 可以 | 可以 |

除了標記之外，以上全部都會向下繼承。管理群組完全不能加標記。

## 我如何劃分資源群組

### 按應用程式、環境和生命週期

我的預設做法是每個工作負載組件、每個環境、每個區域一個資源群組，例如：

- `rg-contoso-web-prod-eastasia-001` 放 App Service plan、web app 和它的 Application Insights。
- `rg-contoso-data-prod-eastasia-001` 放 Azure SQL 伺服器和資料庫，它們的壽命比任何一次 web app 部署都長。
- `rg-contoso-web-dev-eastasia-001` 放在非生產訂閱中。

判斷方法：如果你有可能只刪除其中一部分而保留另一部分，它們就應該放在不同的資源群組。資料庫和 Key Vault 通常比應用程式層活得長，所以各自有自己的群組。

### 共用資源群組

多個工作負載都依賴的共用組件放在自己的資源群組，通常位於平台訂閱：

- Hub VNet、Azure Firewall、VPN gateway、Bastion：`rg-hub-network-prod-eastasia-001`。
- Private DNS zone：`rg-dns-prod-eastasia-001`。
- Log Analytics workspace：`rg-monitoring-prod-eastasia-001`。

Spoke VNet 通常跟隨工作負載團隊放在他們自己的訂閱中。見 [Hub and spoke network](/docs/cloud/azure/networking/hub-spoke-network)。

### 用訂閱還是資源群組？

| 問題 | 用獨立訂閱 | 資源群組已足夠 |
| --- | --- | --- |
| 需要獨立發票或內部分攤 (chargeback)？ | 是，拆分最乾淨 | 標記加上按資源群組做費用分析也可行 |
| 工作負載會撞到區域配額嗎？ | 是，配額按訂閱計算 | 否 |
| 不同的安全負責人或合規制度？ | 是 | 否 |
| 是生產與非生產之分嗎？ | 是 | 否 |
| 同一團隊、同一環境、不同生命週期？ | 否 | 是 |

## 命名與標記

### 命名

我跟從 CAF 的模式：資源類型、工作負載、環境、區域和編號：

```text
rg-<workload>-<environment>-<region>-<instance>
rg-contoso-web-prod-eastasia-001
```

CAF 的縮寫是資源群組用 `rg`，管理群組用 `mg`。由於資源群組的位置不能更改，把區域放進名稱是安全的。

### 標記

資源**不會**從所屬的資源群組或訂閱繼承標記。標記名稱不分大小寫，標記值則區分大小寫，所以 `Environment=prod` 還是 `environment=Prod` 要一次過決定並強制執行。

我的最少標記組合：`Environment`、`Owner`、`CostCenter`、`Application`。我把它們放在資源群組上，再用內建 Azure Policy **Inherit a tag from the resource group if missing** 向下複製 (定義 ID `ea3f2387-9b95-492a-a190-fcdc54f7b070`，`modify` 效果，一個 `tagName` 參數，每個標記一個指派)。同系列的內建原則 **Inherit a tag from the resource group** 則會新增或取代值。現有資源用修復工作 (remediation task) 補回。其他有用的內建原則：**Require a tag on resource groups** 和 **Add a tag to resource groups**。

使用 `modify` 效果的原則，指派時需要受控識別 (managed identity) 和位置，而該識別需要擁有定義中列出的角色 (這一個是 Contributor)。

## 逐步設定

### Terraform

```hcl title="providers.tf (illustrative)"
terraform {
  required_providers {
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "~> 5.16"
    }
  }
}

provider "azurerm" {
  subscription_id = "00000000-0000-0000-0000-000000000000"

  features {
    resource_group {
      # Default is true: refuse to delete a resource group that still contains
      # resources Terraform does not manage.
      prevent_deletion_if_contains_resources = true
    }
  }
}
```

```hcl title="resource-group.tf (illustrative)"
locals {
  tags = {
    Environment = "prod"
    Owner       = "platform-team"
    CostCenter  = "cc-1234"
    Application = "contoso-web"
  }
}

resource "azurerm_resource_group" "web" {
  name     = "rg-contoso-web-prod-eastasia-001"
  location = "eastasia"
  tags     = local.tags
}

resource "azurerm_management_lock" "web" {
  name       = "lock-cannotdelete"
  scope      = azurerm_resource_group.web.id
  lock_level = "CanNotDelete"
  notes      = "Production web tier. Remove the lock through a change request."
}

data "azurerm_policy_definition" "inherit_tag" {
  # Inherit a tag from the resource group if missing
  name = "ea3f2387-9b95-492a-a190-fcdc54f7b070"
}

resource "azurerm_resource_group_policy_assignment" "inherit_tag" {
  for_each = toset(keys(local.tags))

  name                 = "inherit-tag-${lower(each.key)}"
  resource_group_id    = azurerm_resource_group.web.id
  policy_definition_id = data.azurerm_policy_definition.inherit_tag.id
  location             = azurerm_resource_group.web.location

  identity {
    type = "SystemAssigned"
  }

  parameters = jsonencode({
    tagName = { value = each.key }
  })
}

# The policy definition lists Contributor in roleDefinitionIds, so the
# assignment identity needs Contributor on the resource group to apply the
# modify effect and run remediation tasks.
resource "azurerm_role_assignment" "inherit_tag" {
  for_each = azurerm_resource_group_policy_assignment.inherit_tag

  scope                = azurerm_resource_group.web.id
  role_definition_name = "Contributor"
  principal_id         = each.value.identity[0].principal_id
}

resource "azurerm_consumption_budget_resource_group" "web" {
  name              = "budget-contoso-web-prod"
  resource_group_id = azurerm_resource_group.web.id
  amount            = 500
  time_grain        = "Monthly"

  time_period {
    start_date = "2027-01-01T00:00:00Z"
  }

  notification {
    enabled        = true
    operator       = "GreaterThan"
    threshold      = 80
    threshold_type = "Forecasted"
    contact_emails = ["platform-team@contoso.com"]
  }
}
```

注意：

- `prevent_deletion_if_contains_resources` 自 azurerm 3.0 起預設開啟。保持開啟；它可以防止 `terraform destroy` 把有人在入口網站 (portal) 手動建立的資源一併清走。
- 更改 `azurerm_resource_group` 的 `location` 會強制取代。看到這樣的 plan 輸出就要停下來。
- 鎖定同樣會阻止 Terraform 刪除群組內的東西，這正是目的。下架前請在另一個經審批的變更中先移除鎖定。

### Bicep

資源群組由訂閱範圍的部署建立，群組內的資源則透過範圍設為該群組的模組 (module) 部署。

```bicep title="main.bicep (illustrative)"
targetScope = 'subscription'

param location string = 'eastasia'
param tags object = {
  Environment: 'prod'
  Owner: 'platform-team'
  CostCenter: 'cc-1234'
  Application: 'contoso-web'
}

resource rg 'Microsoft.Resources/resourceGroups@2025-04-01' = {
  name: 'rg-contoso-web-prod-eastasia-001'
  location: location
  tags: tags
}

module web 'web.bicep' = {
  name: 'web'
  scope: rg
  params: {
    location: location
    tags: tags
  }
}
```

```bicep title="web.bicep (illustrative)"
targetScope = 'resourceGroup'

param location string
param tags object

resource lock 'Microsoft.Authorization/locks@2020-05-01' = {
  name: 'lock-cannotdelete'
  properties: {
    level: 'CanNotDelete'
    notes: 'Production web tier.'
  }
}

// App Service plan, web app and so on go here.
```

`targetScope` 接受四個值：`resourceGroup` (預設)、`subscription`、`managementGroup` 和 `tenant`。模組可以用 `scope: resourceGroup(otherSubscriptionId, otherResourceGroupName)` 指向另一個資源群組，甚至是另一個訂閱中的群組。

### 部署模式與 deployment stacks

資源群組部署預設以 **incremental** (累加) 模式執行：範本中的資源會被建立或更新，群組內其他東西則不受影響。但仍有兩件事常令人意外：

- 重新部署的資源會被整個定義取代。你沒有寫的屬性會被重設，範本中的標記會取代資源上原有的標記。
- **Complete** (完整) 模式會刪除群組內不在範本中的資源。Microsoft 已不再建議使用，並表示會逐步淘汰；它不支援訂閱範圍或入口網站，而群組上的鎖定會阻止它的刪除動作。

如果你想要「刪除範本中已不存在的東西」這種行為，請使用 **deployment stack** (`Microsoft.Resources/deploymentStacks`)。Stack 可以放在資源群組、訂閱或管理群組範圍，追蹤它管理的資源，決定被移除的資源如何處理 (`actionOnUnmanage`)，並可以加上拒絕指派 (deny assignment，`denyDelete` 或 `denyWriteAndDelete`)，令任何人都不能在 stack 以外更改受管理的資源。Microsoft 建議把 stack 放在訂閱範圍、部署到資源群組，這樣只對群組有權限的人就不能修改 stack 本身。

### Azure CLI

```bash title="resource-groups.sh (illustrative)"
# Create a resource group with tags
az group create \
  --name rg-contoso-web-prod-eastasia-001 \
  --location eastasia \
  --tags Environment=prod Owner=platform-team CostCenter=cc-1234 Application=contoso-web

# Add a delete lock
az lock create \
  --name lock-cannotdelete \
  --lock-type CanNotDelete \
  --resource-group rg-contoso-web-prod-eastasia-001

# Deploy a Bicep file as a deployment stack with a deny assignment
az stack group create \
  --name stack-contoso-web \
  --resource-group rg-contoso-web-prod-eastasia-001 \
  --template-file web.bicep \
  --action-on-unmanage detachAll \
  --deny-settings-mode denyDelete

# Validate a move before doing it
az resource invoke-action \
  --action validateMoveResources \
  --ids "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg-contoso-old" \
  --request-body "{\"resources\": [\"<resource-id>\"], \"targetResourceGroup\": \"/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg-contoso-web-prod-eastasia-001\"}"

# Move resources to another resource group
az resource move \
  --destination-group rg-contoso-web-prod-eastasia-001 \
  --ids "<resource-id-1>" "<resource-id-2>"

# Delete a resource group, force-deleting its VMs
az group delete \
  --name rg-contoso-sandbox-dev-eastasia-001 \
  --force-deletion-types Microsoft.Compute/virtualMachines \
  --yes
```

## 搬移資源

在資源群組或訂閱之間搬移資源是可行的，但並非沒有風險：

- **先驗證**，用 `validateMoveResources` (見上)。它會在鎖住任何東西之前找出相依性和支援問題。
- **搬移期間兩個群組都會被鎖住**，最長四小時。資源會繼續運行，但搬移完成前，你不能在來源或目標群組中建立、更新或刪除任何東西。
- **資源 ID 會改變。** 所有參照舊 ID 的東西 (腳本、Terraform state、警示、儀表板、資源上的 RBAC 指派) 都要更新。在 Terraform 中，搬移後要預備用 `terraform state rm` 和 `import`，或 `moved` 處理。
- **只限同一租用戶。** 目標訂閱必須信任同一個 Entra ID 租用戶，並已註冊相關資源提供者。
- **相依資源要一起搬。** 跨訂閱搬移時，相依資源必須在同一個資源群組並一起搬移；請求中只列出頂層資源。
- **部分類型不能搬移。** 例如 AKS 叢集 (`Microsoft.ContainerService/managedClusters`)、Databricks workspace、Application Gateway 和 Azure Firewall 都不能在資源群組或訂閱之間搬移。VM、受控磁碟、VNet、Key Vault、App Service 應用程式與方案、SQL 伺服器、儲存體帳戶和容器登錄 (container registry) 則可以，但各有類型專屬的條件。請一律查閱搬移支援表確認確實類型。

如果某類型不能搬移，解決方法就是重新部署再遷移，這也是一開始就要把資源群組邊界劃好的另一個理由。

## 刪除資源群組

刪除資源群組會刪除其中每一個資源，而且無法復原。刪除之前：

- **移除鎖定**，包括群組上和群組內任何資源上的鎖定。單一資源上的 `CanNotDelete` 鎖定會阻止整個群組被刪除；Azure 不會只刪除一部分。
- **移除備份資料。** 有受保護項目或備份資料的 Recovery Services vault 會阻止刪除。
- **了解刪除次序。** Azure 先刪除子資源，然後是管理其他資源的資源，最後是其餘資源。暫時性錯誤 (5xx、429、408) 會重試最多 15 分鐘。
- **強制刪除**可以加快 VM 和 VM scale set 的清理：`az group delete --force-deletion-types Microsoft.Compute/virtualMachines` (接受的類型為 `Microsoft.Compute/virtualMachines`、`Microsoft.Compute/virtualMachineScaleSets` 和 `Microsoft.Databricks/workspaces`)。如果你想重用 VM 的磁碟，就不要用。
- **Key Vault soft-delete。** Soft-delete 一律開啟且不能停用。被刪除的 vault 在保留期內 (7 至 90 日，預設 90 日，只能在建立時設定) 會保留其名稱，所以刪除群組後立即重建 `kv-contoso-prod` 會失敗，直至你清除 (purge) 它為止。啟用 purge protection 後，保留期結束前完全不能清除。測試環境請用不重複的名稱，生產環境則開啟 purge protection。

## 受控資源群組

有些服務會替你建立並擁有一個資源群組：

| 服務 | 受控資源群組 | 須知 |
| --- | --- | --- |
| AKS | 預設為 `MC_<resourceGroup>_<cluster>_<location>`，或用 `--node-resource-group` 自訂名稱 | 存放節點 VM scale set、負載平衡器和磁碟。隨叢集建立和刪除。自訂名稱必須是同一訂閱中的新群組，之後不能更改。直接修改其中的資源並不受支援。 |
| AKS node resource group lockdown | 同一群組 | 在 `az aks create` 或 `az aks update` 加上 `--nrg-lockdown-restriction-level ReadOnly` 會加入拒絕指派，令使用者不能更改它。AKS Automatic 已預先設定。 |
| Azure Databricks | Workspace 受控資源群組 | 由服務鎖定和擁有。要刪除的是 workspace，不是群組。 |
| Azure Managed Applications | 受控資源群組 | 已鎖定；由發佈者管理。改為刪除該 managed application。 |

套用標記和費用原則時要考慮這些群組；AKS 方面請看 [AKS pods](/docs/cloud/azure/containers-aks/aks-pods)。

## 配額與限制

| 限制 | 數值 |
| --- | --- |
| 每個 Entra ID 租用戶的管理群組數量 | 10,000 |
| 管理群組深度 | 根層級加 6 層 (不計訂閱) |
| 每個管理群組的訂閱數量 | 無上限 |
| 每個訂閱的資源群組數量 | 980 |
| 每個資源群組的資源數量 | 每種資源類型 800 個 (部分類型豁免) |
| 資源群組部署歷史 | 800 (超過 700 開始自動清理) |
| 訂閱或管理群組部署歷史 | 800 |
| 每次部署 / 每個範本的資源數量 | 800 |
| 範本大小 | 4 MB |
| 範本參數 | 256 |
| 每個唯一範圍的鎖定數量 | 20 |
| 每個資源、資源群組或訂閱的標記數量 | 50 |
| 標記名稱 / 值長度 | 512 / 256 個字元 (儲存體帳戶：名稱 128) |
| 每個訂閱的 Azure 角色指派數量 | 5,000 |
| 每個管理群組的 Azure 角色指派數量 | 500 |

部署歷史清理會在數量超過 700 時刪除舊紀錄，降至 600 時停止。它需要 `Microsoft.Resources/deployments/delete` 權限，並會被群組上的 `CanNotDelete` 鎖定阻止，這就引出下面的陷阱。

## 費用注意事項

- 管理群組、訂閱、資源群組、標記、鎖定和 Azure Policy (用於 Azure 資源時) 都是免費的。
- Cost Management 支援在資源群組範圍設定預算和做費用分析。每個工作負載每個環境一個資源群組，不用任何標記就有費用報告，這是我所知最便宜的內部分攤模式。
- 一旦費用跨越資源群組 (共用 hub 網絡、共用 Log Analytics)，就要靠標記，所以從第一日就要設定好。

## 安全與治理最佳實踐

- **在最窄而有用的範圍指派 RBAC。** 應用程式團隊在自己的資源群組上取得 Contributor，而不是在訂閱上。平台團隊在管理群組取得權限。優先使用 Entra ID 群組，而不是個別使用者。
- **用 Azure Policy 做護欄**：允許的位置 (例如 `eastasia` 和 `southeastasia`)、必需標記、禁用的 SKU。在管理群組層級指派，新訂閱就會繼承。
- **鎖住生產狀態，而不是所有東西。** 在存放資料庫、Key Vault 和 hub 網絡的資源群組加上 `CanNotDelete`。除非你讀過下面的陷阱，否則避免使用 `ReadOnly`。
- **鎖定凌駕 RBAC。** 即使是 Owner，也要先移除鎖定才能刪除被鎖定的資源。建立和刪除鎖定需要 `Microsoft.Authorization/locks/*` (Owner 或 User Access Administrator)。
- **鎖定只保護控制平面。** 儲存體帳戶或 SQL 伺服器上的 `CanNotDelete` 鎖定，並不能阻止有人透過資料平面刪除 blob 或資料表。
- **鎖定不會阻止取消訂閱。**

### 鎖定陷阱

| 鎖定 | 副作用 |
| --- | --- |
| 儲存體帳戶上的 `ReadOnly` | 阻止列出金鑰 (一個 POST 操作)，並阻止透過控制平面做 RBAC 指派和建立 blob 容器 |
| 有 App Service plan 的資源群組上的 `ReadOnly` | 阻止向上或向外擴展 |
| 有 VM 的資源群組上的 `ReadOnly` | 阻止啟動和重新啟動 |
| 資源群組上的 `ReadOnly` | 阻止把資源搬入或搬出 |
| 資源群組上的 `CanNotDelete` | 阻止自動清理部署歷史，歷史達到 800 筆後部署就會失敗 |
| Azure Backup 還原點資源群組上的 `CanNotDelete` | 令備份失效 |
| 任何位置的 `CanNotDelete` | 同時阻止刪除該範圍的 RBAC 角色指派 |

## 監控與疑難排解

- 訂閱或資源群組範圍的 **Activity log** 顯示誰建立、更改、刪除或搬移了甚麼。要保留超過 90 日就傳送到 Log Analytics。
- **部署歷史** (`az deployment group list --resource-group <name>`) 顯示每次部署的輸入、輸出和錯誤。
- **Azure Resource Graph** 可以跨訂閱回答「哪些資源沒有 `Owner` 標記」或「哪些資源群組是空的」。
- **原則合規性 (Policy compliance)** 按指派顯示不合規的資源；修復工作會為現有資源套用 `modify` 和 `deployIfNotExists` 原則。
- **刪除時出現 `ScopeLocked` 失敗**：用 `az lock list --resource-group <name>` 找出鎖定。
- **部署因 800 的配額失敗**：檢查有沒有 `CanNotDelete` 鎖定阻止了歷史清理，然後手動刪除舊部署。

## 常見陷阱

| 陷阱 | 會發生甚麼 | 解決方法 |
| --- | --- | --- |
| 資料庫與應用程式層放在同一個資源群組 | 清理舊應用程式時連資料庫也刪掉 | 按生命週期分開資源群組 |
| 依賴資源群組的標記做費用報告 | 資源沒有標記；按標記看費用是空的 | 指派「Inherit a tag from the resource group if missing」並執行修復 |
| 在繁忙的資源群組加上 `CanNotDelete` 鎖定 | 部署歷史達 800 筆後部署開始失敗 | 刪除舊部署，或改為鎖定個別資源 |
| 用 `ReadOnly` 鎖定「保護」生產環境 | VM 不能重新啟動、App Service 不能擴展、金鑰不能列出 | 改用 `CanNotDelete`，加上 RBAC 和 Policy |
| 資源群組位置選錯 | 不能更改；中繼資料存放在不符合合規要求的區域 | 預先決定位置；有需要時重建並搬移資源 |
| 未經驗證就搬移資源 | 群組被鎖住數小時，然後因不支援的類型而失敗 | 先執行 `validateMoveResources` 並查閱支援表 |
| 所有東西放在一個訂閱 | 生產與開發共用配額、發票和影響範圍 | 每個環境及平台各用獨立訂閱 |
| 修改 AKS 節點資源群組 | 更改會遺失或令叢集損壞 | 把 `MC_` 群組視為唯讀；啟用 node resource group lockdown |
| 用相同名稱重建已刪除的 Key Vault | 因名稱處於 soft-delete 狀態而失敗 | 清除 (如容許) 或使用新名稱 |
| 對共用群組做 complete 模式部署 | 不在範本中的資源被刪除 | 使用 incremental 模式或 deployment stack |

## 生產環境檢查清單

- [ ] 管理群組樹已建立，並為新訂閱設定預設管理群組 (不是根層級)。
- [ ] 生產、非生產和共用平台各用獨立訂閱。
- [ ] 資源群組按工作負載、環境、區域和生命週期劃分；資料儲存與應用程式層分開。
- [ ] 命名跟從 `rg-<workload>-<environment>-<region>-<instance>`。
- [ ] 每個資源群組都有必需標記，並由 Azure Policy 連同修復繼承到資源。
- [ ] 允許位置和必需標記原則已在管理群組層級指派。
- [ ] 應用程式團隊的 RBAC 以 Entra ID 群組在資源群組範圍指派。
- [ ] 生產資料、Key Vault 和網絡資源群組已加上 `CanNotDelete` 鎖定；沒有全面使用 `ReadOnly`。
- [ ] 每個生產資源群組或訂閱都設有附預測警示的預算。
- [ ] Terraform 的 `prevent_deletion_if_contains_resources` 保持 `true`；Bicep 使用 deployment stacks 或 incremental 模式。
- [ ] 生產環境的 Key Vault 已啟用 purge protection。
- [ ] Activity log 已匯出到 Log Analytics。

## 從 AWS 過來

| AWS 概念 | Azure 對應 | 值得留意的差異 |
| --- | --- | --- |
| AWS account | 訂閱 (較接近) 或資源群組 | 訂閱與 account 一樣是帳單、配額和隔離的邊界。資源群組是訂閱內較輕量的容器，在 AWS 中沒有對應的強制上層。 |
| AWS Resource Groups 和以標記為基礎的群組 | 資源群組加標記 | AWS Resource Groups 是可選的、以標記為條件的已儲存查詢。Azure 資源群組是強制的，每個資源只屬於一個，刪除群組就會刪除其中資源。 |
| CloudFormation stack | 資源群組部署或 deployment stack | Stack 追蹤自己的資源；刪除 stack 就會刪除它們。在 Azure 中，資源群組提供生命週期，deployment stacks 再加上追蹤和拒絕設定。 |
| AWS Organizations OU | 管理群組 | 兩者都是 account 或訂閱的層級容器。管理群組容許根層級加六層，除原則外還可以掛 RBAC 和預算。 |
| Service control policies (SCP) | Azure Policy (加上 RBAC 拒絕指派) | SCP 限制主體可以執行哪些 IAM 動作。Azure Policy 評估的是資源屬性 (deny、audit、modify)，而不是身份權限；誰可以操作是 RBAC 的工作。 |
| `DeletionPolicy` / termination protection | 資源鎖定、deployment stack 拒絕設定 | 鎖定對所有人生效，包括 Owner，並沿層級向下繼承。 |
| Tag policies | Azure Policy 標記定義 | Azure Policy 還可以用 `modify` 從資源群組複製標記。 |

AWS 一方的可用性設計請看 [High availability on AWS](/docs/cloud/aws/resilience/high-availability)。

## 參考資料

- [What is Azure Resource Manager?](https://learn.microsoft.com/en-us/azure/azure-resource-manager/management/overview)
- [Azure subscription and service limits, quotas, and constraints](https://learn.microsoft.com/en-us/azure/azure-resource-manager/management/azure-subscription-service-limits)
- [What are Azure management groups?](https://learn.microsoft.com/en-us/azure/governance/management-groups/overview)
- [Lock your resources to protect your infrastructure](https://learn.microsoft.com/en-us/azure/azure-resource-manager/management/lock-resources)
- [Use tags to organize your Azure resources](https://learn.microsoft.com/en-us/azure/azure-resource-manager/management/tag-resources)
- [Tutorial: Manage tag governance with Azure Policy](https://learn.microsoft.com/en-us/azure/governance/policy/tutorials/govern-tags)
- [Azure Resource Manager deployment modes](https://learn.microsoft.com/en-us/azure/azure-resource-manager/templates/deployment-modes)
- [Deployment stacks](https://learn.microsoft.com/en-us/azure/azure-resource-manager/bicep/deployment-stacks)
- [Move Azure resources to a new resource group or subscription](https://learn.microsoft.com/en-us/azure/azure-resource-manager/management/move-resource-group-and-subscription)
- [Azure resource types for move operations](https://learn.microsoft.com/en-us/azure/azure-resource-manager/management/move-support-resources)
- [Azure Resource Manager resource group and resource deletion](https://learn.microsoft.com/en-us/azure/azure-resource-manager/management/delete-resource-group)
- [Automatic deletions from deployment history](https://learn.microsoft.com/en-us/azure/azure-resource-manager/templates/deployment-history-deletions)
- [Resource management group design area (Azure landing zones)](https://learn.microsoft.com/en-us/azure/cloud-adoption-framework/ready/landing-zone/design-area/resource-org-management-groups)
- [Abbreviation recommendations for Azure resources](https://learn.microsoft.com/en-us/azure/cloud-adoption-framework/ready/azure-best-practices/resource-abbreviations)
- [Define your naming convention](https://learn.microsoft.com/en-us/azure/cloud-adoption-framework/ready/azure-best-practices/resource-naming)
- [Fully managed resource group (AKS node resource group lockdown)](https://learn.microsoft.com/en-us/azure/aks/node-resource-group-lockdown)
- [Azure Key Vault soft-delete overview](https://learn.microsoft.com/en-us/azure/key-vault/general/soft-delete-overview)
- [az group (Azure CLI reference)](https://learn.microsoft.com/en-us/cli/azure/group?view=azure-cli-latest)
- [azurerm_resource_group (Terraform Registry)](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/resource_group)
- [azurerm features block (Terraform Registry)](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/guides/features-block)
