---
sidebar_position: 1
description: 如何設計 Azure Virtual Network，涵蓋子網絡、NSG、路由表、NAT Gateway、private endpoint 與 private DNS，並附 Terraform 範例及已核實的限制。
author: ShigureDD
tags:
  - Azure
  - Networking
  - Virtual Network
  - NSG
  - Terraform
keywords:
  - Azure Virtual Network
  - VNet
  - 子網絡
  - network security group
  - user-defined route
  - NAT Gateway
  - default outbound access
  - private endpoint
  - private DNS zone
  - DNS Private Resolver
  - VNet flow logs
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# Azure Virtual Network

Azure Virtual Network (VNet) 是你的 VM、AKS 節點、private endpoint 以及接入 VNet 的 PaaS 服務所在的私有網絡。它屬於區域級資源，橫跨該區域內所有可用區 (availability zone)，而且本身免費：你只需為放進去的資源和部分流量付費，VNet 本身不收費。

本頁涵蓋我在每個項目都會設定的部分：位址規劃、子網絡、網絡安全性群組 (NSG)、路由表、透過 NAT Gateway 的明確出站、配合 private DNS 的 private endpoint，以及 flow logs。VNet 之間的連接見 [Hub and spoke 網絡](/docs/cloud/azure/networking/hub-spoke-network)，與內部部署 (on-premises) 的連接見 [站對站 VPN](/docs/cloud/azure/networking/vpn-gateway-site-to-site)，VM 的管理存取見 [Azure Bastion](/docs/cloud/azure/networking/azure-bastion)。

## 何時使用

以下情況應使用 VNet：

- 你執行 VM、VM scale set、AKS，或任何需要私有 IP 的服務。
- 你希望 PaaS 服務 (Storage、SQL、Key Vault 等) 只能透過 private endpoint 以私有 IP 存取。
- 你需要透過 VPN 或 ExpressRoute 把 Azure 連接到內部部署環境。
- 你需要控制出站流量 (固定出站 IP、防火牆檢查) 或不同層之間的東西向流量。

以下情況可能不需要：

- 工作負載完全是 serverless 或使用公開端點的 PaaS，並以身份、服務本身的防火牆，以及 Front Door 或 App Gateway 保護。很多團隊都是在出現第一個私有依賴時才加入 VNet。
- 你只有一個 App Service 呼叫公開 API。VNet 整合會帶來你暫時未必需要的子網絡規劃和 DNS 工作。

## 重點資料

| 項目 | 數值 |
| --- | --- |
| 範圍 | 單一區域，橫跨該區域所有可用區。不能跨區域；請使用 peering。 |
| 建議位址空間 | RFC 1918 (`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`)；RFC 6598 `100.64.0.0/10` 亦視為私有 |
| 不能使用的範圍 | `224.0.0.0/4`、`255.255.255.255/32`、`127.0.0.0/8`、`169.254.0.0/16`、`168.63.129.16/32` |
| 每個子網絡保留的 IP | 5 個 (首四個及最後一個位址) |
| 子網絡大小 | IPv4 最小 `/29`、最大 `/2`；IPv6 子網絡必須剛好是 `/64` |
| 第 2 層 (Layer 2) | 不支援。沒有廣播、多播、GRE 或 IP-in-IP。 |
| 預設出站 | 以 2026 年 3 月 31 日之後發佈的 API 版本建立的 VNet，子網絡預設為私有 (沒有隱含的互聯網出站) |
| VNet 費用 | VNet 和子網絡不收費。Peering、NAT Gateway、private endpoint、公用 IP 和 flow logs 另行收費。 |

已於 2026 年 12 月對照官方文件核實。

## 架構

一個典型的單區域工作負載 VNet 如下：

```mermaid
flowchart LR
    Internet((Internet))
    subgraph VNet["vnet-app-eas 10.10.0.0/16"]
        App["snet-app 10.10.1.0/24<br/>NSG + NAT Gateway"]
        Data["snet-data 10.10.2.0/24<br/>NSG"]
        PE["snet-pe 10.10.3.0/24<br/>private endpoints"]
        Bas["AzureBastionSubnet 10.10.255.0/26"]
    end
    NAT["NAT Gateway<br/>static public IP"]
    DNS["Private DNS zone<br/>privatelink.blob.core.windows.net"]
    SA[("Storage account<br/>public access disabled")]
    App --> NAT --> Internet
    App --> Data
    App --> PE
    PE -.->|"private link"| SA
    DNS -.->|"VNet link"| VNet
    Bas -->|"SSH / RDP"| App
```

## 核心組件

### 位址空間與子網絡

- 在建立第一個 VNet 之前，先規劃整個環境的位址空間。已 peering 的 VNet 不能重疊，之後要改範圍就得改動每一條 peering 和內部部署路由。
- 每個環境和區域分配獨立而不重疊的區塊，例如生產環境 East Asia (Hong Kong) 用 `10.10.0.0/16`，生產環境 Southeast Asia (Singapore) 用 `10.20.0.0/16`。
- Azure 在每個子網絡保留 5 個 IP。以 `10.10.1.0/24` 為例，`10.10.1.0` 是網絡位址，`10.10.1.1` 是預設閘道，`10.10.1.2` 和 `10.10.1.3` 對應 Azure DNS，`10.10.1.255` 保留作廣播位址。
- 只有在子網絡內沒有部署任何資源時才能調整大小。請預先按增長需要 (AKS 節點和 pod、scale set、private endpoint) 決定子網絡大小。
- 部分服務需要固定的子網絡名稱或大小：`AzureBastionSubnet` (`/26` 或更大)、`GatewaySubnet`、`AzureFirewallSubnet`。

### 子網絡委派 (delegation)

委派讓 PaaS 服務把資源注入你擁有的子網絡 (例如 App Service VNet 整合或 DNS Private Resolver 端點)。已委派的子網絡：

- 只能由該服務使用。
- 不能放置 private endpoint。
- 必須先移除委派，才能刪除該子網絡或 VNet。

### 網絡安全性群組 (NSG)

NSG 是有狀態的允許/拒絕清單，按 5-tuple (來源、來源埠、目的地、目的地埠、協定) 評估。可以附加到子網絡、NIC 或兩者。

- 自訂規則優先順序為 100 至 4096。數字越小越優先，第一條符合的規則即停止處理。
- 入站流量先由子網絡 NSG 評估，再由 NIC NSG 評估；出站則相反。
- 移除規則不會中斷既有連線；只影響新連線。
- 使用 service tag (`VirtualNetwork`、`AzureLoadBalancer`、`Internet`、`Storage.EastAsia` 等) 和 application security group (ASG)，而不是寫死 IP 清單。

每個 NSG 都包含的預設規則：

| 方向 | 名稱 | 優先順序 | 來源 | 目的地 | 存取 |
| --- | --- | --- | --- | --- | --- |
| 入站 | AllowVNetInBound | 65000 | VirtualNetwork | VirtualNetwork | 允許 |
| 入站 | AllowAzureLoadBalancerInBound | 65001 | AzureLoadBalancer | Any | 允許 |
| 入站 | DenyAllInbound | 65500 | Any | Any | 拒絕 |
| 出站 | AllowVnetOutBound | 65000 | VirtualNetwork | VirtualNetwork | 允許 |
| 出站 | AllowInternetOutBound | 65001 | Any | Internet | 允許 |
| 出站 | DenyAllOutBound | 65500 | Any | Any | 拒絕 |

注意 `VirtualNetwork` 包括已 peering 的 VNet 以及透過閘道學到的內部部署範圍，所以 `AllowVNetInBound` 比看上去寬鬆。需要分段隔離時，請在各層之間加上明確的拒絕規則。

如果你使用 Azure Virtual Network Manager，它的 security admin rule 會在 NSG 規則之前評估。「Deny」和「Always allow」admin rule 會結束評估；「Allow」admin rule 則繼續交由 NSG 處理。

入口網站步驟、應用程式安全性群組、effective security rules 及 IP flow verify，見 [Azure 網絡安全性群組](./network-security-groups.md)。

### 路由與路由表

- 每個子網絡都有系統路由：VNet 位址空間、指向 Internet 的 `0.0.0.0/0`，以及部分私有範圍的 `None` (丟棄) 路由。Peering、閘道和 service endpoint 會再加入更多路由。
- Azure 以最長前綴匹配選擇路由。前綴相同時，user-defined route (UDR) 優先於 BGP 路由，BGP 路由優先於系統路由。
- Next hop 為 `VirtualAppliance` 的 UDR 會把流量送到防火牆或 NVA。NVA 應放在與被檢查工作負載不同的子網絡，並在其 NIC 啟用 IP forwarding。
- 路由表可以用 service tag 作為位址前綴 (每個路由表最多 25 條)。
- 指向 virtual appliance 或 VPN/ExpressRoute 閘道的 `0.0.0.0/0` UDR 會覆蓋 NAT Gateway 處理互聯網流量。

### 出站連線與 NAT Gateway

多年來，沒有公用 IP 的 VM 會透過 Microsoft 擁有的 IP 隱含地取得互聯網出站 (「default outbound access」)。這個做法正在結束：

- 以 2026 年 3 月 31 日之後發佈的 API 版本建立的 VNet，子網絡預設為私有 (`defaultOutboundAccess = false`)。既有 VNet 維持原有行為，仍呼叫舊 API 版本的工具亦保留舊預設值。
- 在私有子網絡中，VM 需要明確的方式連上互聯網：NAT Gateway (建議)、Standard Load Balancer 出站規則、NIC 上的 Standard 公用 IP，或透過 UDR 經防火牆/NVA。
- 把既有子網絡改為私有後，VM 要先停止並解除配置 (deallocate) 才會生效。
- Windows 啟用和 Windows Update 在私有子網絡中需要明確的出站路徑。

NAT Gateway 為子網絡提供一組固定的出站公用 IP，而且不會暴露任何入站：

| | Standard | StandardV2 |
| --- | --- | --- |
| 可用區 | Zonal 或「no zone」 | 區域內所有可用區的 zone-redundant |
| 公用 IP | 最多 16 個 IPv4 | 最多 16 個 IPv4 及 16 個 IPv6 |
| 吞吐量 | 每個閘道 50 Gbps | 每個閘道 100 Gbps，每條連線 1 Gbps |
| 公用 IP SKU | Standard | StandardV2 |
| Flow logs | 否 | 是 |
| 升級 | 不能原地升級；建立 StandardV2 閘道後替換 | 不適用 |

兩個 SKU 價格相同，最多可附加 800 個子網絡，而且不能跨 VNet。一個子網絡只能有一個 NAT gateway。TCP 閒置逾時預設 4 分鐘，可調高至 120 分鐘；UDP 固定為 4 分鐘。StandardV2 在少數區域未提供 (撰寫時為 Canada East、India South Central、Sweden South、West India)，East Asia 和 Southeast Asia 不在此列。

### Private endpoint、service endpoint 與 private DNS

| | Private endpoint (Private Link) | Service endpoint |
| --- | --- | --- |
| 運作方式 | 一張使用你子網絡私有 IP 的 NIC，對應單一資源 | 子網絡到該服務的流量走 Azure 骨幹網絡，並使用你的私有來源 IP |
| 目的地 IP | 你 VNet 內的私有 IP | 服務的公用 IP |
| 可從內部部署及已 peering 的 VNet 存取 | 是 | 否 |
| DNS 變更 | 需要，例如 `privatelink.blob.core.windows.net` 這類 private DNS zone | 不需要 |
| 資料外洩控制 | 限定於單一資源 | 限定於整個服務，除非另加 service endpoint policy |
| 費用 | 按小時加處理資料量收費 | 不另收費 |

Microsoft 建議使用 private endpoint。建立時：

1. 為該服務建立 private DNS zone (Blob storage 為 `privatelink.blob.core.windows.net`)。
2. 把 zone 連結到每個需要解析該名稱的 VNet (在 hub and spoke 中，通常是放置 DNS resolver 的 hub)。
3. 以 DNS zone group 把 zone 附加到 private endpoint，讓 A 記錄自動管理。
4. 在目標資源停用公用網絡存取。

內部部署與 Azure 之間的名稱解析，請使用 Azure DNS Private Resolver。它的入站和出站端點各需要一個委派給 `Microsoft.Network/dnsResolvers` 的專用子網絡，大小介乎 `/28` 至 `/24`。

### 一段話講 Peering

VNet peering 透過 Microsoft 骨幹網絡連接兩個 VNet，可以在同一區域或跨區域、跨訂用帳戶，甚至跨 Entra 租用戶。Peering 不具遞移性，位址空間不能重疊，而且兩邊都要各自建立連結。Peering 本身不收費；經過它的資料傳輸會收費。以 peering 為基礎的 hub and spoke 設計見 [Hub and spoke 網絡](/docs/cloud/azure/networking/hub-spoke-network)。

## 以 Terraform 逐步設定

此範例在 East Asia 建立一個 VNet，包含應用程式子網絡 (私有、NAT Gateway、NSG)、private endpoint 子網絡，以及一個 Blob storage private endpoint 和其 private DNS zone。內容僅作示範 (illustrative)：使用前請檢查名稱、大小和規則，並在任何 apply 之前先執行 `terraform plan`。

### 1. Provider

azurerm v5 預設不再自動註冊 resource provider，所以要列出你需要的項目。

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
    "Microsoft.Network",
    "Microsoft.Storage",
  ]

  features {}
}

variable "subscription_id" {
  type = string
}

variable "location" {
  type    = string
  default = "eastasia" # East Asia (Hong Kong); use "southeastasia" for Singapore
}
```

### 2. VNet 與子網絡

azurerm provider 中 `default_outbound_access_enabled` 預設為 `true`，所以要明確設為 `false` 才會得到私有子網絡。

```hcl title="network.tf (illustrative)"
resource "azurerm_resource_group" "net" {
  name     = "rg-network-eas"
  location = var.location
}

resource "azurerm_virtual_network" "app" {
  name                = "vnet-app-eas"
  location            = azurerm_resource_group.net.location
  resource_group_name = azurerm_resource_group.net.name
  address_space       = ["10.10.0.0/16"]
}

resource "azurerm_subnet" "app" {
  name                            = "snet-app"
  resource_group_name             = azurerm_resource_group.net.name
  virtual_network_name            = azurerm_virtual_network.app.name
  address_prefixes                = ["10.10.1.0/24"]
  default_outbound_access_enabled = false
}

resource "azurerm_subnet" "pe" {
  name                              = "snet-pe"
  resource_group_name               = azurerm_resource_group.net.name
  virtual_network_name              = azurerm_virtual_network.app.name
  address_prefixes                  = ["10.10.3.0/24"]
  default_outbound_access_enabled   = false
  private_endpoint_network_policies = "Enabled" # let NSGs and UDRs apply to private endpoints
}
```

### 3. NSG

```hcl title="nsg.tf (illustrative)"
resource "azurerm_network_security_group" "app" {
  name                = "nsg-snet-app"
  location            = azurerm_resource_group.net.location
  resource_group_name = azurerm_resource_group.net.name
}

# Allow HTTPS only from the load balancer subnet; everything else from the VNet is denied below
resource "azurerm_network_security_rule" "app_https_from_lb" {
  name                        = "Allow-Https-From-Lb"
  priority                    = 100
  direction                   = "Inbound"
  access                      = "Allow"
  protocol                    = "Tcp"
  source_port_range           = "*"
  destination_port_range      = "443"
  source_address_prefix       = "10.10.0.0/24"
  destination_address_prefix  = "10.10.1.0/24"
  resource_group_name         = azurerm_resource_group.net.name
  network_security_group_name = azurerm_network_security_group.app.name
}

resource "azurerm_network_security_rule" "app_ssh_from_bastion" {
  name                        = "Allow-Ssh-From-Bastion"
  priority                    = 110
  direction                   = "Inbound"
  access                      = "Allow"
  protocol                    = "Tcp"
  source_port_range           = "*"
  destination_port_range      = "22"
  source_address_prefix       = "10.10.255.0/26"
  destination_address_prefix  = "10.10.1.0/24"
  resource_group_name         = azurerm_resource_group.net.name
  network_security_group_name = azurerm_network_security_group.app.name
}

resource "azurerm_network_security_rule" "app_deny_vnet" {
  name                        = "Deny-VNet-Inbound"
  priority                    = 4000
  direction                   = "Inbound"
  access                      = "Deny"
  protocol                    = "*"
  source_port_range           = "*"
  destination_port_range      = "*"
  source_address_prefix       = "VirtualNetwork"
  destination_address_prefix  = "*"
  resource_group_name         = azurerm_resource_group.net.name
  network_security_group_name = azurerm_network_security_group.app.name
}

resource "azurerm_subnet_network_security_group_association" "app" {
  subnet_id                 = azurerm_subnet.app.id
  network_security_group_id = azurerm_network_security_group.app.id
}
```

### 4. NAT Gateway

StandardV2 屬 zone-redundant，所以必須省略 `zones`，並且需要 StandardV2 公用 IP。

```hcl title="nat.tf (illustrative)"
resource "azurerm_public_ip" "nat" {
  name                = "pip-nat-app-eas"
  location            = azurerm_resource_group.net.location
  resource_group_name = azurerm_resource_group.net.name
  allocation_method   = "Static"
  sku                 = "StandardV2"
}

resource "azurerm_nat_gateway" "app" {
  name                    = "ng-app-eas"
  location                = azurerm_resource_group.net.location
  resource_group_name     = azurerm_resource_group.net.name
  sku_name                = "StandardV2"
  idle_timeout_in_minutes = 4
}

resource "azurerm_nat_gateway_public_ip_association" "app" {
  nat_gateway_id       = azurerm_nat_gateway.app.id
  public_ip_address_id = azurerm_public_ip.nat.id
}

resource "azurerm_subnet_nat_gateway_association" "app" {
  subnet_id      = azurerm_subnet.app.id
  nat_gateway_id = azurerm_nat_gateway.app.id
}
```

### 5. Blob storage 的 private endpoint

```hcl title="private-endpoint.tf (illustrative)"
resource "azurerm_storage_account" "data" {
  name                          = "stappdataeas001" # must be globally unique
  resource_group_name           = azurerm_resource_group.net.name
  location                      = azurerm_resource_group.net.location
  account_tier                  = "Standard"
  account_replication_type      = "ZRS"
  public_network_access_enabled = false
}

resource "azurerm_private_dns_zone" "blob" {
  name                = "privatelink.blob.core.windows.net"
  resource_group_name = azurerm_resource_group.net.name
}

resource "azurerm_private_dns_zone_virtual_network_link" "blob_app" {
  name                = "link-vnet-app-eas"
  private_dns_zone_id = azurerm_private_dns_zone.blob.id
  virtual_network_id  = azurerm_virtual_network.app.id
}

resource "azurerm_private_endpoint" "blob" {
  name                = "pe-stappdataeas001-blob"
  location            = azurerm_resource_group.net.location
  resource_group_name = azurerm_resource_group.net.name
  subnet_id           = azurerm_subnet.pe.id

  private_service_connection {
    name                           = "psc-stappdataeas001-blob"
    private_connection_resource_id = azurerm_storage_account.data.id
    subresource_names              = ["blob"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "default"
    private_dns_zone_ids = [azurerm_private_dns_zone.blob.id]
  }
}
```

### 6. VNet flow logs (選用但建議)

Network Watcher 會按區域自動建立，預設名稱為 `NetworkWatcher_<region>`，位於 `NetworkWatcherRG`。Flow log 的儲存體帳戶必須與 VNet 位於同一區域。

```hcl title="flow-logs.tf (illustrative)"
data "azurerm_network_watcher" "eas" {
  name                = "NetworkWatcher_eastasia"
  resource_group_name = "NetworkWatcherRG"
}

resource "azurerm_storage_account" "flowlogs" {
  name                     = "stflowlogseas001"
  resource_group_name      = azurerm_resource_group.net.name
  location                 = azurerm_resource_group.net.location
  account_tier             = "Standard"
  account_replication_type = "LRS"
}

resource "azurerm_network_watcher_flow_log" "vnet_app" {
  name                 = "fl-vnet-app-eas"
  network_watcher_name = data.azurerm_network_watcher.eas.name
  resource_group_name  = data.azurerm_network_watcher.eas.resource_group_name
  target_resource_id   = azurerm_virtual_network.app.id
  storage_account_id   = azurerm_storage_account.flowlogs.id
  enabled              = true

  retention_policy {
    enabled = true
    days    = 30
  }
}
```

### Azure CLI 對應指令

適合快速檢查及修正既有子網絡：

```bash
# Make an existing subnet private (VMs must be deallocated for it to take effect)
az network vnet subnet update \
  --resource-group rg-network-eas \
  --vnet-name vnet-app-eas \
  --name snet-app \
  --default-outbound false

# Show the routes actually applied to a NIC
az network nic show-effective-route-table \
  --resource-group rg-app-eas \
  --name nic-vm-app-01 \
  --output table

# Show the NSG rules actually applied to a NIC (subnet + NIC NSGs combined)
az network nic list-effective-nsg \
  --resource-group rg-app-eas \
  --name nic-vm-app-01
```

## 配額與限制

以下為每個訂用帳戶每個區域的 Azure Resource Manager 網絡限制。Microsoft 已把大部分網絡預設值調到上限，所以除非另有註明，這些都是硬性限制。

| 資源 | 限制 |
| --- | --- |
| Virtual network | 1,000 |
| 每個 VNet 的子網絡 | 3,000 |
| 每個 VNet 的 peering | 650 |
| 每個 VNet 的私有 IP 位址 | 65,536 |
| 每個 VNet 的 DNS 伺服器 | 20 |
| NSG | 5,000 |
| 每個 NSG 的規則 | 2,000 |
| Application security group | 3,000 |
| 路由表 | 600 |
| 每個路由表的路由 | 1,000 |
| 每個路由表使用 service tag 的路由 | 25 |
| 每個 NAT gateway 的公用 IP | 16 個 IPv4 (StandardV2：另加 16 個 IPv6) |
| 每個 NAT gateway 的子網絡 | 800 |
| NAT gateway | pay-as-you-go 100 個，EA 及 CSP 1,000 個，免費試用 15 個 (Standard 與 StandardV2 共用配額) |
| 每個訂用帳戶的 private DNS zone | 1,000 |
| 每個 private DNS zone 的 VNet 連結 | 1,000 (啟用自動註冊時為 100) |
| 每個 VNet 的 DNS Private Resolver | 1 |
| Standard 公用 IPv4 位址 | 視乎方案 (例如 pay-as-you-go 20 個，EA 1,000 個)；可透過支援要求提高 |

## 費用注意事項

- VNet、子網絡、NSG、路由表和 ASG 均免費。
- Peering 按進出資料量 (每 GB) 收費；跨區域的 global peering 比同區域貴。
- NAT Gateway 按小時加每 GB 處理量收費，每個公用 IP 另行收費。
- Private endpoint 按小時加每 GB 處理量收費。每個資源的每個 sub-resource 一個端點，在大型環境中累積起來相當可觀。
- VNet flow logs 按收集的 GB 數收費 (每個訂用帳戶每月首 5 GB 免費)，另加儲存費用及選用的 traffic analytics。
- 你所在區域的最新價格見 [Virtual Network pricing](https://azure.microsoft.com/en-us/pricing/details/virtual-network/) 及 [NAT Gateway pricing](https://azure.microsoft.com/en-us/pricing/details/azure-nat-gateway/)。

## 安全最佳實踐

- 所有新子網絡都設為私有，再透過 NAT Gateway 或防火牆刻意加入出站路徑。
- 每個支援 NSG 的子網絡都附加 NSG，並把入站規則收窄 (來源子網絡或 ASG、單一埠)。
- 不要把 SSH 或 RDP 暴露到互聯網。使用 [Azure Bastion](/docs/cloud/azure/networking/azure-bastion) 或 Defender for Cloud just-in-time 存取。
- 優先使用 private endpoint 而非 service endpoint，並在目標資源停用公用網絡存取。
- 記住 NSG 中的 `VirtualNetwork` 包括已 peering 的 VNet 和內部部署範圍。
- 使用 Azure Policy 拒絕沒有 NSG 的子網絡，以及在不需要的地方為 NIC 加上公用 IP。
- 在生產 VNet 啟用 VNet flow logs。

## 監控與疑難排解

- **VNet flow logs** 以 1 分鐘間隔把允許和拒絕的流量記錄到儲存體帳戶，並可提供給 Log Analytics 中的 Traffic Analytics 使用。
- **NSG flow logs 將於 2027 年 9 月 30 日退役。** 自 2025 年中起已不能建立新的 NSG flow logs；請把既有的遷移到 VNet flow logs。退役後 NSG flow log 資源會被刪除，但已寫入儲存體的記錄會保留。
- **Network Watcher** 工具：IP flow verify (哪條 NSG 規則允許或拒絕某個封包)、next hop、有效路由和有效安全規則、connection troubleshoot 以及 packet capture。
- Azure 的預設閘道不回應 ping；請改為測試 VM 之間的連線。
- Service endpoint 只承載 TCP，所以 `ping` 和 `tracert` 不會顯示到服務的真實路徑。

## 常見陷阱

| 陷阱 | 會發生甚麼 | 解決方法 |
| --- | --- | --- |
| 位址空間重疊 | 之後無法建立 peering 或 VPN | 在建立第一個 VNet 前制定全域 IP 規劃 |
| 子網絡太小 | 部署了資源後無法調整大小 | 按增長預留；AKS 和 private endpoint 會用掉大量 IP |
| 依賴 default outbound access | 新 VNet 沒有互聯網出站；舊 VNet 在 Microsoft 退役此功能時會失去出站 | 明確加入 NAT Gateway 或防火牆路由 |
| Terraform 子網絡沿用預設值 | azurerm 設定 `default_outbound_access_enabled = true` | 設為 `false` |
| Private endpoint 沒有配置 DNS | 用戶端仍解析到公用 IP 並失敗 (公用存取已停用) | Private DNS zone、VNet 連結及 DNS zone group |
| Private DNS zone 只連結到一個 spoke | 其他 VNet 和內部部署無法解析 | 連結到 hub 並使用 DNS Private Resolver |
| `0.0.0.0/0` UDR 指向防火牆 | NAT Gateway 被繞過；防火牆必須負責 SNAT | 決定由哪個裝置負責出站 |
| 期望 peering 具遞移性 | Spoke 之間的流量失敗 | 經 hub 防火牆路由或使用 Virtual WAN |
| 經埠 25 的出站 SMTP | pay-as-you-go 及大部分非 EA 訂用帳戶會封鎖 | 使用 SMTP relay 服務 |

## 生產環境檢查清單

- [ ] 制定全域 IP 規劃，每個區域和環境的範圍不重疊。
- [ ] 子網絡按增長預留大小，包括特殊子網絡 (`AzureBastionSubnet`、`GatewaySubnet`、resolver 子網絡)。
- [ ] 所有子網絡為私有；透過 NAT Gateway 或防火牆提供明確出站。
- [ ] 每個子網絡都有 NSG；沒有來自互聯網的入站 SSH 或 RDP。
- [ ] 資料服務使用 private endpoint，停用公用存取，private DNS zone 集中連結。
- [ ] 使用 DNS Private Resolver 或同等方案處理混合名稱解析。
- [ ] 已啟用 VNet flow logs，並已遷移 NSG flow logs。
- [ ] 以 Azure Policy 為 NSG、公用 IP 和 private DNS 設定防護。
- [ ] 網絡資源以 Terraform 管理，並在 CI 中審閱 plan。

## 從 AWS 過來

| AWS 概念 | Azure 對應 | 值得留意的差異 |
| --- | --- | --- |
| VPC | Virtual Network | 兩者都是區域級。Azure 子網絡不綁定單一可用區，而是橫跨所有可用區。 |
| Subnet (每個 AZ) | Subnet (橫跨可用區) | 沒有公用/私有子網絡類型；「公用」取決於路由和 IP。 |
| Security group | NSG (加上 ASG) | NSG 有帶優先順序的允許和拒絕規則，並可附加到子網絡或 NIC。 |
| Network ACL | 子網絡上的 NSG | NSG 是有狀態的；沒有無狀態的對應物。 |
| Route table | Route table (UDR) | Azure 有隱含的系統路由；你加入 UDR 來覆蓋它們。 |
| Internet gateway | 指向 Internet 的系統路由加上公用 IP 或 NAT | 沒有需要附加的閘道資源。 |
| NAT gateway | NAT Gateway | Azure 的 NAT Gateway 附加到子網絡，而不是放在公用子網絡內。 |
| VPC endpoint (interface) | Private endpoint | Azure 需要你自行管理 private DNS zone。 |
| VPC endpoint (gateway) | Service endpoint | Service endpoint 支援很多服務，不只 Storage。 |
| Route 53 Resolver endpoints | DNS Private Resolver | 入站和出站端點需要已委派的子網絡。 |
| VPC Flow Logs | VNet flow logs | 寫入儲存體帳戶；以 Traffic Analytics 查詢。 |

## 參考資料

- [What is Azure Virtual Network?](https://learn.microsoft.com/en-us/azure/virtual-network/virtual-networks-overview)
- [Azure Virtual Network FAQ](https://learn.microsoft.com/en-us/azure/virtual-network/virtual-networks-faq)
- [Network security groups overview](https://learn.microsoft.com/en-us/azure/virtual-network/network-security-groups-overview)
- [Virtual network traffic routing](https://learn.microsoft.com/en-us/azure/virtual-network/virtual-networks-udr-overview)
- [Default outbound access in Azure](https://learn.microsoft.com/en-us/azure/virtual-network/ip-services/default-outbound-access)
- [What is Azure NAT Gateway?](https://learn.microsoft.com/en-us/azure/nat-gateway/nat-overview)
- [Virtual network service endpoints](https://learn.microsoft.com/en-us/azure/virtual-network/virtual-network-service-endpoints-overview)
- [Azure private endpoint DNS integration](https://learn.microsoft.com/en-us/azure/private-link/private-endpoint-dns)
- [What is Azure DNS Private Resolver?](https://learn.microsoft.com/en-us/azure/dns/dns-private-resolver-overview)
- [Subnet delegation overview](https://learn.microsoft.com/en-us/azure/virtual-network/subnet-delegation-overview)
- [Virtual network peering](https://learn.microsoft.com/en-us/azure/virtual-network/virtual-network-peering-overview)
- [Virtual network flow logs](https://learn.microsoft.com/en-us/azure/network-watcher/vnet-flow-logs-overview)
- [NSG flow logs overview and retirement](https://learn.microsoft.com/en-us/azure/network-watcher/nsg-flow-logs-overview)
- [Azure subscription and service limits: networking](https://learn.microsoft.com/en-us/azure/azure-resource-manager/management/azure-subscription-service-limits)
- [Virtual Network pricing](https://azure.microsoft.com/en-us/pricing/details/virtual-network/)
- [Azure NAT Gateway pricing](https://azure.microsoft.com/en-us/pricing/details/azure-nat-gateway/)
- [Terraform azurerm_subnet](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/subnet)
- [Terraform azurerm 5.0 upgrade guide](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/guides/5.0-upgrade-guide)
