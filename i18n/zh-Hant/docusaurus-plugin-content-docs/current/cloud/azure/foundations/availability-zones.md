---
sidebar_position: 2
description: Azure 地理區、區域、區域配對與可用性區域如何運作，如何用 Terraform、Bicep 和 Azure CLI 建立區域性及區域備援部署，以及我如何在香港做 HA、在新加坡做 DR。
author: ShigureDD
tags:
  - Azure
  - Availability Zones
  - Reliability
  - High Availability
  - Disaster Recovery
  - Terraform
keywords:
  - Azure 可用性區域
  - Azure availability zones
  - 區域備援
  - zone-redundant
  - 區域性部署
  - Azure 區域配對
  - 邏輯區域對應
  - availabilityZoneMappings
  - ZRS
  - GZRS
  - 可用性設定組
  - 鄰近放置群組
  - 複合 SLA
  - East Asia
  - Southeast Asia
last_update:
  date: 2026/12/20 GMT+8
  author: ShigureDD
---

# 區域、可用性區域與區域備援

每個 Azure 資源都住在一個區域（region）內，而在大部分區域裏，你還要決定它如何使用可用性區域（availability zone）。這個決定第一天很容易跳過，之後要改卻很貴：好幾種服務只容許在建立時選擇區域，而一個區域性（zonal）磁碟或區域性 NAT 閘道，可以悄悄把一個「高可用」設計變成只要一個資料中心出事就倒下的設計。

本頁整理我如何看待地理區（geography）、區域、區域配對（region pair）與可用性區域，哪些服務需要你自行開啟區域備援（zone redundancy），如何在 Terraform、Bicep 和 Azure CLI 中設定，以及我如何把香港（`eastasia`）內的高可用性（high availability，HA）與新加坡（`southeastasia`）的災難復原（disaster recovery，DR）分開處理。資源的組織方式見 [資源群組](/docs/cloud/azure/foundations/resource-groups)，網絡部分見 [Azure Virtual Network](/docs/cloud/azure/networking/virtual-network)。

## 何時使用

以下情況應使用可用性區域：

- 工作負載屬於生產環境，必須在失去一個資料中心（電力、冷卻或網絡故障）時仍能運作，而不需要跨區域容錯移轉。
- 你在有可用性區域的區域內執行 VM、VM 擴展集、AKS、App Service、SQL Database 或 Storage（`eastasia` 和 `southeastasia` 都有）。
- 你需要比可用性設定組（availability set）更高的 VM SLA（兩部或以上 VM 分佈於兩個或以上可用性區域為 99.99%，可用性設定組為 99.95%）。
- 你希望 Microsoft 逐個可用性區域推出更新的做法對你有利。

如果必須撐過整個區域停擺、區域性控制平面問題，或一次波及所有可用性區域的人為錯誤，就要再加第二個區域。可用性區域無法保護你免受這些情況影響。

## 重點資料

| 項目 | 數值 |
| --- | --- |
| 可用性區域 | 由一個或多個實體上分開的資料中心組成的邏輯群組，各自擁有獨立電力、冷卻和網絡 |
| 每個 AZ 區域的可用性區域數目 | 至少三個。East Asia 和 Southeast Asia 各有三個。 |
| 可用性區域之間的距離 | 通常相距數公里，一般在 100 公里以內 |
| 可用性區域之間的延遲目標 | 網絡鏈路來回約 2 毫秒以內 |
| 可用性區域之間的資料傳輸 | 同一區域內不收費，私人或公用 IP 皆是 |
| 區域編號 | 邏輯編號（1、2、3），於建立訂閱時按訂閱對應到實體可用性區域 |
| 部署類型 | 區域備援（zone-redundant）、區域性（zonal）、非區域性（nonzonal，即 regional） |
| VM SLA | 2 部或以上 VM 分佈於 2 個或以上可用性區域為 99.99%；可用性設定組為 99.95%；單一 VM 所有磁碟都用 Premium SSD 或 Ultra Disk 時為 99.9% |
| 香港的區域配對 | East Asia（`eastasia`）與 Southeast Asia（`southeastasia`）配對 |
| 區域配對 | 由 Microsoft 固定，不能自選。很多較新的區域沒有配對。 |

已於 2026 年 12 月對照官方文件核實。

## 架構

香港的區域備援 Web 層大致如下。每個可用性區域內的方框是一個 VM 擴展集執行個體；公用 IP、負載平衡器、SQL 資料庫和儲存體帳戶都是區域備援的平台資源。

```mermaid
flowchart TB
    Users((Users))
    PIP["Public IP (zone-redundant)"]
    LB["Standard Load Balancer or App Gateway v2"]
    subgraph Region["East Asia (eastasia)"]
        subgraph Z1["Zone 1"]
            VM1["VMSS instance"]
        end
        subgraph Z2["Zone 2"]
            VM2["VMSS instance"]
        end
        subgraph Z3["Zone 3"]
            VM3["VMSS instance"]
        end
    end
    SQL[("SQL Database (zone-redundant)")]
    ST[("Storage account (ZRS)")]
    Users --> PIP --> LB
    LB --> VM1
    LB --> VM2
    LB --> VM3
    VM1 --> SQL
    VM2 --> SQL
    VM3 --> SQL
    VM1 --> ST
```

做 DR 時，我會在 Southeast Asia 加一套縮小版的相同架構，詳見 [香港做 HA、新加坡做 DR](#ha-hong-kong-dr-singapore)。

## 核心組件

### 地理區、區域與資料駐留

- **地理區**（geography）是一個市場（例如 Asia Pacific，同時包含 East Asia 和 Southeast Asia），內含一個或多個區域。它是 Microsoft 作出資料駐留（data residency）承諾時所用的邊界。
- **區域**（region）是位於同一都會區的一組資料中心。Azure 有超過 70 個區域。每個地理區至少有一個具備可用性區域的區域。
- 資料駐留主要取決於你部署到哪些區域，以及開啟了哪種複寫。異地備援選項（GRS、GZRS、SQL 異地複寫、備份跨區域還原）會把資料複製到配對區域或你選擇的次要區域。對香港工作負載來說，這代表資料會到新加坡，所以開啟前要先對照你的資料駐留要求。

### 區域配對與無配對區域

East Asia 和 Southeast Asia 是一組區域配對。配對帶來：

- 大範圍停擺時的復原次序（每組配對中會優先復原其中一個區域）。
- 依次進行的平台更新，配對中的兩個區域不會同時更新。
- 資料駐留：幾乎所有區域都與其配對位於同一地理區；例外情況列於區域清單文件。

配對**不會**自動提供 HA 或 DR，你仍要自行建立並測試容錯移轉。Microsoft 建議不要把 Microsoft 管理的配對間容錯移轉當作主要 DR 方案；例如 GRS 儲存體的 Microsoft 管理容錯移轉只會在災難性情況下發生。請規劃自己的容錯移轉，例如由客戶管理的儲存體帳戶容錯移轉。很多較新的區域（例如 Malaysia West、Indonesia Central 和 New Zealand North）沒有配對。這些區域要自行選擇次要區域，並用物件複寫、SQL 容錯移轉群組或自建管線等服務功能複寫資料。

### 邏輯與實體可用性區域

區域編號是按訂閱而定的。訂閱 A 的邏輯可用性區域 1，可能是訂閱 B 的實體可用性區域 2。對應關係在建立訂閱時指派，即使 Microsoft 之後在該區域加入新的可用性區域也不會改變。

當兩個訂閱必須對齊同一可用性區域時，這點就很重要，例如一個訂閱內的中樞防火牆與另一個訂閱內的應用程式，或你希望與 VM 放在「同一可用性區域」的供應商設備。請檢查對應關係，而不是只比對編號：

```bash
az account list-locations \
  --query "[?availabilityZoneMappings].{availabilityZoneMappings: availabilityZoneMappings, displayName: displayName, name: name}"
```

每個項目會列出 `logicalZone` 和 `physicalZone`（實體可用性區域的名稱類似 `eastasia-az1`）。如要一次比對多個訂閱，可使用 Check Zone Peers API，但需要先在訂閱上註冊 `Microsoft.Resources/AvailabilityZonePeering` 功能。

### 部署類型

| 類型 | 意思 | 能否撐過可用性區域停擺？ |
| --- | --- | --- |
| 區域備援（zone-redundant） | Azure 把資源或其複本分佈到多個可用性區域 | 可以，設計上如此 |
| 區域性（zonal） | 你把資源固定在自己選定的一個可用性區域 | 不能。你需要在其他可用性區域放複本並自行容錯移轉。 |
| 非區域性（nonzonal，regional） | Azure 把資源放在任何一個可用性區域，沒有保證 | 不能。任何一個可用性區域停擺都可能令它倒下。 |

有些服務在 AZ 區域內會自動區域備援，有些需要設定，有些只提供區域性資源（單一 VM 或受控磁碟）。我會盡量全部用區域備援，只有在延遲或服務限制逼使下才用區域性部署，並且每個可用性區域放一份複本。

### 服務支援與開啟方法

| 服務 | 可用性區域支援 | 開啟方法 | 備註 |
| --- | --- | --- | --- |
| Virtual Machines | 區域性 | 每部 VM 選一個可用性區域 | 把 2 部或以上 VM 分佈到不同可用性區域。區域性 VM 不能改為非區域性；非區域性 VM 可以移到某個可用性區域（必須先停止）。VM 的區域彈性（zone resilience）仍屬預覽。 |
| VM Scale Sets（Flexible） | 跨可用性區域或區域性 | 建立時設定 `zones = ["1","2","3"]` | 預設為盡力平衡，可選擇嚴格平衡。每個執行個體及其磁碟仍只在一個可用性區域。 |
| 受控磁碟 | 區域性（LRS）或區域備援（ZRS） | `Premium_ZRS` 或 `StandardSSD_ZRS` | ZRS 只適用於 Premium SSD 和 Standard SSD，不適用於 Premium SSD v2 或 Ultra Disk |
| 公用 IP（Standard） | 區域性或區域備援 | `zones = ["1","2","3"]` 或不設定 | 以往非區域性的 Standard IP 在 AZ 區域內現已是區域備援。StandardV2 一律區域備援。建立後不能更改可用性區域設定。 |
| Standard Load Balancer | 按前端設定 | 公用前端沿用公用 IP 的可用性區域，內部前端按前端設定 | 即使後端只在單一可用性區域，Microsoft 仍建議使用區域備援前端 |
| Application Gateway v2 | 區域備援或區域性 | 不設定 `zones`（使用所有可用性區域）或列出 2 個或以上 | 只限 v2 SKU。最少 2 個執行個體。由區域備援改為區域性必須建立新閘道。 |
| NAT Gateway | StandardV2 為區域備援；Standard 為區域性或非區域性 | 使用 StandardV2 | 區域性的 Standard NAT 閘道所在可用性區域故障時，整個子網的對外連線都會中斷 |
| 儲存體帳戶 | ZRS、GZRS、RA-GZRS | `account_replication_type = "ZRS"` | ZRS 和 GZRS 不支援封存層。GZRS 需要有配對的 AZ 區域。 |
| SQL Database | 區域備援 | `zone_redundant = true` | vCore General Purpose（standard-series Gen5）、Business Critical、Hyperscale 及 DTU Premium。不支援 Basic 或 Standard。Hyperscale 只能在建立時設定。 |
| App Service | 區域備援方案 | `zone_balancing_enabled = true` | Premium v2、v3 和 v4（v4 要按區域確認）。最少 2 個執行個體。 |
| AKS | 控制平面自動；節點集區為區域性或跨可用性區域 | 建立每個節點集區時設定 `zones` | 節點集區建立後不能更改可用性區域數目；要新增集區再遷移 |
| Container Registry | 自動區域備援 | 不需設定 | AZ 區域內所有層級。`zoneRedundancy` 屬性是舊欄位，可能顯示 Disabled。 |
| Key Vault | 自動區域備援 | 不需設定 | AZ 區域內的 Standard 和 Premium |

### SLA 與複合 SLA 推算

SLA 是按服務計算的。你的工作負載可用性大致等於請求路徑上所有元件 SLA 的乘積，因為任何一個出事都會令請求失敗。

例如請求路徑是負載平衡器、跨可用性區域的 VM 擴展集和資料庫，而每個元件的 SLA 都是 99.99%：

```text
0.9999 x 0.9999 x 0.9999 = 0.9997  (about 99.97%)
```

99.97% 代表一個 730 小時的月份內約有 13 分鐘停機時間，而 99.99% 約為 4.4 分鐘。我從中得到兩個教訓：

- 每多一個串聯依賴，總數就會下降。中間一個非區域性元件就會限制整條鏈的上限。
- 冗餘的並行路徑會提升總數。兩個獨立區域放在全域入口之後，只有兩者同時失效才會出事。

以上數字只作說明。每個服務及層級的實際數值請參閱 [Microsoft SLA 文件](https://www.microsoft.com/licensing/docs/view/Service-Level-Agreements-SLA-for-Online-Services)，因為很多 SLA 取決於 SKU 以及是否開啟區域備援。

### 可用性設定組、可用性區域與鄰近放置群組

- **可用性設定組**（availability set）把 VM 分佈在同一資料中心內的容錯網域（fault domain，最多 3 個）和更新網域（update domain，最多 20 個）。數目在建立時設定，之後不能更改。它提供 99.95% SLA，延遲比可用性區域低，但不能防範資料中心故障。我只會在沒有可用性區域的區域或舊有工作負載上使用；Microsoft 建議改用 Flexible 協調模式的 VM Scale Sets。
- **可用性區域**能防範資料中心故障，代價是可用性區域之間最多約 2 毫秒延遲。
- **鄰近放置群組**（proximity placement group，PPG）讓 VM 在實體上靠近，以取得最低延遲。PPG 只能在建立時連同意圖（intent，即你打算使用的 VM 大小）指定可用性區域，而且只能指定一個。PPG 不保證容量，限制太緊時配置可能以 `OverconstrainedAllocationRequest` 失敗。PPG 屬於單一可用性區域，所以做 HA 時每個可用性區域都需要一個 PPG，而應用程式要能承受失去其中一個。

### AKS 與區域性磁碟

AKS 控制平面預設具備區域彈性，節點集區則不是：你要在建立每個集區時設定 `zones`。

- **跨可用性區域**集區：一個集區配合 `--zones 1 2 3`。簡單，也是預設選擇。
- **按可用性區域對齊**的集區：每個可用性區域一個集區。需要按可用性區域擴展時使用，並在叢集自動調整程式上開啟 `--balance-similar-node-groups`。
- 以 `topology.kubernetes.io/zone` 的拓撲分佈限制（topology spread constraint）分散複本：

```yaml title="deployment-spread.yaml (illustrative)"
spec:
  replicas: 3
  template:
    spec:
      topologySpreadConstraints:
        - maxSkew: 1
          topologyKey: topology.kubernetes.io/zone
          whenUnsatisfiable: DoNotSchedule
          labelSelector:
            matchLabels:
              app: contoso-web
```

經典陷阱在儲存。LRS 受控磁碟只存在於一個可用性區域，不能掛載到另一個可用性區域的節點，所以使用 LRS 持久性磁碟區的 pod 會被固定在該可用性區域，該區停擺時就會一直處於 Pending。在 Kubernetes 1.29 及之後，AKS 預設的儲存類別會為 PVC 使用 ZRS 受控磁碟，避免了這個問題。如果你自訂儲存類別，除非刻意要按可用性區域對齊的儲存，否則請使用 ZRS SKU：

```yaml title="storageclass-zrs.yaml (illustrative)"
apiVersion: storage.k8s.io/v1
kind: StorageClass
metadata:
  name: managed-csi-premium-zrs
provisioner: disk.csi.azure.com
parameters:
  skuName: Premium_ZRS
reclaimPolicy: Delete
volumeBindingMode: WaitForFirstConsumer
allowVolumeExpansion: true
```

更多關於 pod 與排程的內容見 [AKS pods](/docs/cloud/azure/containers-aks/aks-pods)。

### 香港做 HA、新加坡做 DR {#ha-hong-kong-dr-singapore}

我把這兩件事當作兩個獨立問題：

| 考慮點 | HA（`eastasia` 內） | DR（到 `southeastasia`） |
| --- | --- | --- |
| 涵蓋的故障 | 一個可用性區域或資料中心 | 整個區域，或區域性服務問題 |
| 機制 | 區域備援服務與跨可用性區域運算 | 第二套部署與資料複寫 |
| 資料 | 同步（ZRS、區域備援 SQL） | 非同步（GZRS、SQL 異地複寫或容錯移轉群組、備份） |
| 容錯移轉 | 自動，在服務內完成 | 通常需要人為決定，加上操作手冊或自動化 |
| 一般成本 | 較小（額外執行個體、ZRS 溢價） | 較大（第二個區域、閒置或暖備容量） |

我常用的設計：

- **香港（主要）**：區域備援公用 IP、Application Gateway v2 或 Front Door、分佈於可用性區域 1、2、3 的 VMSS Flexible 或 AKS、區域備援 SQL Database、ZRS 儲存體、區域備援的 Key Vault 和 Container Registry（自動）。
- **新加坡（次要）**：以同一套 Terraform 改用不同 `location` 部署相同基礎設施並縮小規模，配合 SQL 異地複寫或容錯移轉群組，以及 blob 的 GZRS 或物件複寫。
- **全域入口**：用 Azure Front Door 或 Traffic Manager 在區域之間切換流量。
- **資料駐留檢查**：新加坡不在香港境內，請確認你持有的資料容許複寫到那裏。

### 測試可用性區域故障

可用性區域停擺時 Microsoft 不會通知你，所以你需要自己的訊號和自己的測試：

- **Azure Chaos Studio** 有「Availability Zone Down」實驗範本（Experiments classic），會停用自動調整，並以「VMSS Shutdown (version 2.0)」故障關閉你所選可用性區域內的 VM 擴展集執行個體。Experiments classic 正由 Chaos Studio Workspaces 取代，後者提供運算可用性區域停擺情境（compute zone down scenarios）；新測試請使用 Workspaces。
- **Resource Health** 顯示個別資源的健康狀況，**Service Health** 則顯示你的訂閱與區域的平台事故及計劃維護。兩者都要設定警示。

## 以 Terraform 逐步設定

這個例子在 East Asia 建立 Web 層的區域備援部分：公用 IP、Standard Load Balancer、跨可用性區域的 VM 擴展集、區域備援 App Service 方案、區域備援 SQL 資料庫、ZRS 儲存體，以及跨可用性區域的 AKS 節點集區。這只是示範：它假設 VNet、SQL 邏輯伺服器和 AKS 叢集已經存在，所以請檢查名稱和大小，並在任何 apply 之前先執行 `terraform plan`。

### 1. Provider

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
  subscription_id = var.subscription_id

  resource_providers_to_register = [
    "Microsoft.Compute",
    "Microsoft.ContainerService",
    "Microsoft.Network",
    "Microsoft.Sql",
    "Microsoft.Storage",
    "Microsoft.Web",
  ]

  features {}
}

variable "subscription_id" {
  type = string # for example "00000000-0000-0000-0000-000000000000"
}

variable "location" {
  type    = string
  default = "eastasia" # East Asia (Hong Kong); "southeastasia" for the Singapore DR copy
}

variable "zones" {
  type    = list(string)
  default = ["1", "2", "3"]
}

resource "azurerm_resource_group" "web" {
  name     = "rg-contoso-web-eas"
  location = var.location
}
```

### 2. 區域備援公用 IP 與負載平衡器

負載平衡器前端沿用公用 IP 的可用性區域設定，所以可用性區域要設在公用 IP 上。

```hcl title="lb.tf (illustrative)"
resource "azurerm_public_ip" "web" {
  name                = "pip-contoso-web-eas"
  location            = azurerm_resource_group.web.location
  resource_group_name = azurerm_resource_group.web.name
  allocation_method   = "Static"
  sku                 = "Standard"
  zones               = var.zones # zone-redundant; changing this recreates the IP
}

resource "azurerm_lb" "web" {
  name                = "lbe-contoso-web-eas"
  location            = azurerm_resource_group.web.location
  resource_group_name = azurerm_resource_group.web.name
  sku                 = "Standard"

  frontend_ip_configuration {
    name                 = "fe-public"
    public_ip_address_id = azurerm_public_ip.web.id
  }
}

resource "azurerm_lb_backend_address_pool" "web" {
  name            = "be-web"
  loadbalancer_id = azurerm_lb.web.id
}

# Add azurerm_lb_probe and azurerm_lb_rule for your ports.
```

Application Gateway v2 方面，不設定 `zones` 就會使用區域內所有可用性區域，或者列出兩個或以上。只列一個會把閘道固定在該可用性區域。

### 3. 跨可用性區域的 VM 擴展集（Flexible）

`platform_fault_domain_count = 1` 代表最大分散（max spreading），Microsoft 建議大部分跨可用性區域的擴展集採用。`zone_balance` 是嚴格平衡，只能在建立時設定。

```hcl title="vmss.tf (illustrative)"
variable "app_subnet_id" {
  type = string # from the VNet module
}

variable "admin_ssh_public_key" {
  type = string
}

resource "azurerm_orchestrated_virtual_machine_scale_set" "web" {
  name                        = "vmss-contoso-web-eas"
  location                    = azurerm_resource_group.web.location
  resource_group_name         = azurerm_resource_group.web.name
  sku_name                    = "Standard_D2s_v5"
  instances                   = 3
  platform_fault_domain_count = 1
  zones                       = var.zones
  zone_balance                = false # true = strict balancing, set at creation only

  os_profile {
    linux_configuration {
      admin_username                  = "azureuser"
      disable_password_authentication = true

      admin_ssh_key {
        username   = "azureuser"
        public_key = var.admin_ssh_public_key
      }
    }
  }

  source_image_reference {
    publisher = "Canonical"
    offer     = "ubuntu-24_04-lts"
    sku       = "server"
    version   = "latest"
  }

  os_disk {
    caching              = "ReadWrite"
    storage_account_type = "Premium_LRS" # each instance's disk stays in its own zone
  }

  network_interface {
    name    = "nic-web"
    primary = true

    ip_configuration {
      name                                   = "ipconfig1"
      primary                                = true
      subnet_id                              = var.app_subnet_id
      load_balancer_backend_address_pool_ids = [azurerm_lb_backend_address_pool.web.id]
    }
  }
}
```

### 4. 區域備援 App Service 方案

```hcl title="appservice.tf (illustrative)"
resource "azurerm_service_plan" "web" {
  name                   = "asp-contoso-web-eas"
  location               = azurerm_resource_group.web.location
  resource_group_name    = azurerm_resource_group.web.name
  os_type                = "Linux"
  sku_name               = "P1v3"
  worker_count           = 3 # at least 2; a multiple of the zone count keeps it even
  zone_balancing_enabled = true
}
```

### 5. 區域備援 SQL 資料庫與 ZRS 儲存體

azurerm 文件描述 `zone_redundant` 適用於 Premium 和 Business Critical；Microsoft 亦支援 General Purpose（standard-series Gen5），所以如要用 General Purpose，請確認你所用的 provider 版本。

```hcl title="data.tf (illustrative)"
variable "sql_server_id" {
  type = string # existing azurerm_mssql_server in eastasia
}

resource "azurerm_mssql_database" "orders" {
  name                 = "sqldb-orders"
  server_id            = var.sql_server_id
  sku_name             = "BC_Gen5_2"
  zone_redundant       = true
  storage_account_type = "GeoZone" # backups; use "Zone" to keep backup copies in eastasia only
}

resource "azurerm_storage_account" "data" {
  name                     = "stcontosodataeas01"
  location                 = azurerm_resource_group.web.location
  resource_group_name      = azurerm_resource_group.web.name
  account_tier             = "Standard"
  account_replication_type = "ZRS" # "GZRS" adds an async copy in southeastasia
}
```

### 6. 跨可用性區域的 AKS 節點集區

之後更改 `zones` 會令 provider 透過 `temporary_name_for_rotation` 輪替集區，節點會重建，所以第一次就要設定正確。

```hcl title="aks-nodepool.tf (illustrative)"
variable "aks_cluster_id" {
  type = string
}

resource "azurerm_kubernetes_cluster_node_pool" "user" {
  name                        = "user1"
  kubernetes_cluster_id       = var.aks_cluster_id
  vm_size                     = "Standard_D4s_v5"
  zones                       = var.zones
  auto_scaling_enabled        = true
  min_count                   = 3
  max_count                   = 9
  temporary_name_for_rotation = "user1tmp"
}
```

### Bicep 對應寫法

Bicep 在區域性資源上使用 `zones` 陣列，在 App Service 方案上使用 `zoneRedundant`。

```bicep title="zone-redundant.bicep (illustrative)"
param location string = 'eastasia'

resource pip 'Microsoft.Network/publicIPAddresses@2026-05-01' = {
  name: 'pip-contoso-web-eas'
  location: location
  sku: {
    name: 'Standard'
    tier: 'Regional'
  }
  zones: [
    '1'
    '2'
    '3'
  ]
  properties: {
    publicIPAllocationMethod: 'Static'
  }
}

resource plan 'Microsoft.Web/serverfarms@2025-03-01' = {
  name: 'asp-contoso-web-eas'
  location: location
  kind: 'linux'
  sku: {
    name: 'P1v3'
    capacity: 3
  }
  properties: {
    reserved: true
    zoneRedundant: true
  }
}
```

### Azure CLI 對應指令

```bash
# Logical to physical zone mapping for this subscription
az account list-locations \
  --query "[?name=='eastasia'].availabilityZoneMappings" \
  --output json

# Which zones a VM size is offered in (restrictions are per subscription)
az vm list-skus --location eastasia --size Standard_D4s_v5 --zone --output table

# Which VM sizes AKS accepts in a region
az aks list-vm-skus --location eastasia --size Standard_D4s_v5 --all --output table

# Zone-redundant Standard public IP
az network public-ip create \
  --resource-group rg-contoso-web-eas \
  --name pip-contoso-web-eas \
  --sku Standard \
  --zone 1 2 3

# Zone-redundant App Service plan
az appservice plan create \
  --resource-group rg-contoso-web-eas \
  --name asp-contoso-web-eas \
  --sku P1v3 \
  --is-linux \
  --number-of-workers 3 \
  --zone-redundant

# Turn on zone redundancy for an existing SQL database (General Purpose, Premium or Business Critical)
az sql db update \
  --resource-group rg-contoso-data-eas \
  --server sql-contoso-eas \
  --name sqldb-orders \
  --zone-redundant true

# Zone-spanning AKS node pool
az aks nodepool add \
  --resource-group rg-contoso-aks-eas \
  --cluster-name aks-contoso-eas \
  --name user1 \
  --node-count 3 \
  --zones 1 2 3

# ZRS storage account
az storage account create \
  --resource-group rg-contoso-data-eas \
  --name stcontosodataeas01 \
  --location eastasia \
  --sku Standard_ZRS \
  --kind StorageV2
```

## 配額與限制

| 項目 | 限制或規則 |
| --- | --- |
| AZ 區域內的可用性區域數目 | 至少三個 |
| VM 大小供應情況 | 有些大小只在部分可用性區域提供，而且限制可能因訂閱而異。用 `az vm list-skus --zone` 檢查。 |
| 運算配額 | vCPU 配額按區域及 VM 系列計算，不是按可用性區域 |
| 可用性設定組 | 最多 3 個容錯網域和 20 個更新網域，建立時固定 |
| 鄰近放置群組的可用性區域 | 只能一個，只能在建立時連同意圖設定 |
| App Service 區域備援方案 | 最少 2 個執行個體（如你要求少於 2 個，平台會強制為 2 個） |
| Application Gateway v2 區域備援 | 最少 2 個執行個體 |
| AKS 節點集區的可用性區域 | 建立時固定；要更改就建立新集區 |
| SQL Database Hyperscale | 只能在建立時設定區域備援 |
| 公用 IP 的可用性區域設定 | 建立後不能更改；區域備援 IP 需要有三個可用性區域的區域 |
| ZRS 受控磁碟 | 只限 Premium SSD 和 Standard SSD |

## 費用注意事項

- **可用性區域之間的流量免費。** Azure 不會就同一區域內可用性區域之間的資料傳輸收費，私人或公用 IP 皆是。跨區域流量（例如複寫到新加坡）則要收費。
- **執行個體數目才是真正的成本。** 區域備援通常需要最少兩至三個執行個體；如要在三個可用性區域失去一個之後仍保持全部容量，大約需要 50% 餘量（例如 4 個執行個體已足以承載負載時要用 6 個）。即使你只要求 1 個，App Service 仍會按最少 2 個執行個體收費。
- **區域備援本身不額外收費**的有：App Service Premium v2 至 v4、Application Gateway v2、AKS 節點放置、Key Vault、Container Registry 和 NAT Gateway。區域性與非區域性 VM 價錢相同。
- **SQL Database**：General Purpose 的區域備援要額外收費；Premium 和 Business Critical 已包含；Hyperscale 在有足夠複本時已包含，並需要區域備援或異地區域備援的備份儲存體。
- **ZRS 比 LRS 貴**，儲存體帳戶和受控磁碟皆然；GZRS 更貴。ZRS 磁碟的寫入延遲亦比 LRS 稍高。
- 你所在區域的最新價格見 [Azure Storage 價格](https://azure.microsoft.com/en-us/pricing/details/storage/blobs/) 和 [頻寬價格](https://azure.microsoft.com/en-us/pricing/details/bandwidth/)。

## 安全與治理最佳實踐

- 把可用性區域列為審查項目：每個新資源要麼有可用性區域設定，要麼有書面理由說明為何沒有。
- 在你的標準要求下，用 Azure Policy 稽核或拒絕沒有可用性區域設定的資源（例如公用 IP、App Service 方案和 SQL 資料庫）。
- 把可用性區域放在 Terraform 變數中，不要在每個資源上寫死，並記住不同訂閱的邏輯編號並不相同。
- 把 DR 區域的決定（以及複寫到新加坡的資料駐留簽核）放在登陸區域（landing zone）設計中，而不是交給個別項目決定。
- 在兩個區域都使用受控識別和私人端點，讓 DR 複本擁有相同的安全態勢；見 [Azure 上的零信任](/docs/cloud/azure/identity-security/zero-trust) 和 [Microsoft Entra ID](/docs/cloud/azure/microsoft-entra-id)。
- 只授予 Chaos Studio 實驗身分所需的角色，並先在非生產訂閱中執行實驗。

## 監控與疑難排解

- 為你的訂閱和區域（East Asia 和 Southeast Asia）設定 **Service Health 警示**，涵蓋事故、計劃維護和健康建議。
- 為關鍵資源設定 **Resource Health 警示**，即使沒有公佈事故，也能知道 VM、閘道或資料庫是否降級。
- **按可用性區域的儀表板**：在服務提供的地方按可用性區域拆分指標（VMSS 執行個體、按 `topology.kubernetes.io/zone` 劃分的 AKS 節點），以便看到某一個可用性區域開始出問題。
- `kubectl get nodes -L topology.kubernetes.io/zone` 顯示每個 AKS 節點所在的可用性區域；pod 處於 Pending 並出現磁碟區節點親和性（volume node affinity）錯誤，通常代表 LRS 磁碟被固定在另一個可用性區域。
- 如果部署在某個可用性區域因配置錯誤而失敗，用 `az vm list-skus --zone` 檢查限制，並考慮改用其他大小或可用性區域。
- 上線前及重大變更後，至少執行一次可用性區域停擺實驗。

## 常見陷阱

| 陷阱 | 後果 | 解決方法 |
| --- | --- | --- |
| 以為不同訂閱的區域編號相同 | 兩個訂閱的「Zone 1」位於不同資料中心，跨訂閱的可用性區域對齊因此出錯 | 檢查 `availabilityZoneMappings` 或使用 Check Zone Peers API |
| AKS 或 VM 使用 LRS 磁碟 | pod 或 VM 無法移到另一個可用性區域，停擺期間一直 Pending 或停機 | 使用 ZRS 磁碟，或在應用程式層複寫資料 |
| 非區域性或區域性的 Standard NAT 閘道 | 一個可用性區域故障就令整個子網失去對外互聯網連線 | 使用 NAT Gateway StandardV2，或每個可用性區域一個子網加一個 NAT 閘道 |
| 跨可用性區域的後端前面放區域性公用 IP | 前端成為單點故障 | 使用區域備援公用 IP 和前端 |
| 建立後才設定可用性區域 | AKS 節點集區、Hyperscale 資料庫和公用 IP 都不能就地更改 | 建立時就決定可用性區域；設錯就重建並遷移 |
| 高峰負載時每個可用性區域只有一個執行個體 | 失去一個可用性區域會令其餘執行個體過載 | 預留過量容量，或以帶餘量的自動調整處理 |
| App Service 方案位於不支援可用性區域的縮放單位 | 方案無法開啟區域備援 | 在支援可用性區域的區域中，以新的資源群組建立方案並重新部署 |
| 依賴區域配對做 DR | 沒有任何東西會自動容錯移轉 | 建立並測試你自己的 DR 計劃 |
| 未經審查便開啟 GZRS 或 SQL 異地複寫 | 資料被複製到另一個區域 | 先確認資料駐留規則 |
| 在 ZRS 帳戶上使用封存層 | 不支援 | 封存資料改用 LRS 或 GRS 帳戶 |

## 生產環境檢查清單

- [ ] 主要區域具備可用性區域（East Asia：有），並已議定 DR 區域（Southeast Asia）。
- [ ] 每個生產資源都是區域備援，或是區域性並在其他可用性區域有複本及有文件記錄的容錯移轉。
- [ ] 公用 IP、負載平衡器前端和 App Gateway v2 都是區域備援。
- [ ] NAT Gateway 為 StandardV2，或每個可用性區域一個。
- [ ] 運算分佈於可用性區域 1、2、3，並有足夠餘量承受失去一個可用性區域。
- [ ] AKS 節點集區建立時已設定可用性區域，已設定拓撲分佈限制，持久性磁碟區使用 ZRS。
- [ ] SQL Database 和儲存體帳戶使用區域備援選項（按議定採用 ZRS 或 GZRS）。
- [ ] 任何跨訂閱的可用性區域對齊都已檢查邏輯區域對應。
- [ ] 已為請求路徑計算複合 SLA，並獲業務方接受。
- [ ] 已設定 Service Health 和 Resource Health 警示。
- [ ] 已執行可用性區域停擺實驗並測試 DR 容錯移轉，結果已記錄。

## 從 AWS 過來

AWS 方面的內容見 [AWS 上的高可用性](/docs/cloud/aws/resilience/high-availability)。

| AWS 概念 | Azure 對應 | 值得留意的差異 |
| --- | --- | --- |
| AZ 名稱（`ap-east-1a`） | 邏輯區域編號（1、2、3） | 兩者都按帳戶或訂閱而定，可以指向不同的實體位置 |
| AZ ID（`ape1-az1`） | `availabilityZoneMappings` 中的實體可用性區域（例如 `eastasia-az1`） | AWS 到處都顯示 AZ ID；Azure 則要用 CLI 或 Check Zone Peers API 查詢 |
| 每個 AZ 一個子網 | 子網橫跨所有可用性區域 | 你在資源上選擇可用性區域，而不是在子網上 |
| 透過選擇子網實現 Multi-AZ（ALB、ASG） | 資源上的 `zones`，或自動區域備援 | 好幾種 Azure 服務在 AZ 區域內會自動區域備援 |
| 跨 AZ 資料傳輸收費 | 可用性區域之間的資料傳輸不收費 | 在 Azure 上跨可用性區域的設計不會增加流量成本 |
| EBS 磁碟區（限於單一 AZ） | 受控磁碟 LRS（區域性）或 ZRS | Azure 可用 ZRS 把磁碟複寫到多個可用性區域 |
| S3（預設 Multi-AZ） | 使用 ZRS 的儲存體帳戶 | Azure 預設多為 LRS，所以要明確選擇 ZRS |
| RDS Multi-AZ | SQL Database 區域備援 | Premium 和 Business Critical 免費，General Purpose 要收費 |
| 跨 AZ 的 Auto Scaling 群組 | 設定可用性區域的 VM Scale Set（Flexible） | 嚴格的可用性區域平衡是建立時設定的選項 |
| 沒有區域配對 | 區域配對（East Asia 與 Southeast Asia） | 配對影響更新次序、復原優先次序和 GRS 目標，而不是自動容錯移轉 |

## 參考資料

- [What are availability zones?](https://learn.microsoft.com/en-us/azure/reliability/availability-zones-overview)
- [Azure services with availability zone support](https://learn.microsoft.com/en-us/azure/reliability/availability-zones-service-support)
- [What are Azure regions?](https://learn.microsoft.com/en-us/azure/reliability/regions-overview)
- [List of Azure regions](https://learn.microsoft.com/en-us/azure/reliability/regions-list)
- [Azure region pairs and nonpaired regions](https://learn.microsoft.com/en-us/azure/reliability/regions-paired)
- [Zonal resources and zone resiliency](https://learn.microsoft.com/en-us/azure/reliability/availability-zones-zonal-resource-resiliency)
- [Subscriptions - List Locations (REST API)](https://learn.microsoft.com/en-us/rest/api/resources/subscriptions/list-locations?view=rest-resources-2022-12-01)
- [Reliability in Azure Virtual Machines](https://learn.microsoft.com/en-us/azure/reliability/reliability-virtual-machines)
- [Reliability in Azure Virtual Machine Scale Sets](https://learn.microsoft.com/en-us/azure/reliability/reliability-virtual-machine-scale-sets)
- [Redundancy options for managed disks](https://learn.microsoft.com/en-us/azure/virtual-machines/disks-redundancy)
- [Availability sets overview](https://learn.microsoft.com/en-us/azure/virtual-machines/availability-set-overview)
- [Proximity placement groups](https://learn.microsoft.com/en-us/azure/virtual-machines/co-location)
- [Public IP addresses in Azure](https://learn.microsoft.com/en-us/azure/virtual-network/ip-services/public-ip-addresses)
- [Reliability in Azure Load Balancer](https://learn.microsoft.com/en-us/azure/reliability/reliability-load-balancer)
- [Reliability in Azure Application Gateway v2](https://learn.microsoft.com/en-us/azure/reliability/reliability-application-gateway-v2)
- [Reliability in Azure NAT Gateway](https://learn.microsoft.com/en-us/azure/reliability/reliability-nat-gateway)
- [Azure Storage redundancy](https://learn.microsoft.com/en-us/azure/storage/common/storage-redundancy)
- [Reliability in Azure SQL Database](https://learn.microsoft.com/en-us/azure/reliability/reliability-sql-database)
- [Reliability in Azure App Service](https://learn.microsoft.com/en-us/azure/reliability/reliability-app-service)
- [Reliability in Azure Kubernetes Service](https://learn.microsoft.com/en-us/azure/reliability/reliability-aks)
- [Configure availability zones in AKS](https://learn.microsoft.com/en-us/azure/aks/reliability-availability-zones-configure)
- [Zone redundancy in Azure Container Registry](https://learn.microsoft.com/en-us/azure/container-registry/zone-redundancy)
- [Reliability in Azure Key Vault](https://learn.microsoft.com/en-us/azure/reliability/reliability-key-vault)
- [Simulate zone down on VM scale sets with Chaos Studio](https://learn.microsoft.com/en-us/azure/chaos-studio/chaos-studio-tutorial-availability-zone-down-portal)
- [Chaos Studio fault and action library](https://learn.microsoft.com/en-us/azure/chaos-studio/chaos-studio-fault-library)
- [Service Level Agreements for Online Services](https://www.microsoft.com/licensing/docs/view/Service-Level-Agreements-SLA-for-Online-Services)
- [Recommendations for defining reliability targets](https://learn.microsoft.com/en-us/azure/well-architected/reliability/metrics)
- [Bandwidth pricing](https://azure.microsoft.com/en-us/pricing/details/bandwidth/)
- [Azure Blob Storage pricing](https://azure.microsoft.com/en-us/pricing/details/storage/blobs/)
- [Terraform azurerm_orchestrated_virtual_machine_scale_set](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/orchestrated_virtual_machine_scale_set)
- [Terraform azurerm_service_plan](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/service_plan)
- [Terraform azurerm_kubernetes_cluster_node_pool](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/kubernetes_cluster_node_pool)
- [Bicep reference: Microsoft.Web/serverfarms](https://learn.microsoft.com/en-us/azure/templates/microsoft.web/serverfarms)
