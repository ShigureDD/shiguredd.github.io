---
sidebar_position: 3
description: 用 VNet peering、gateway transit、Azure Firewall 及 UDR，或用 Virtual WAN 設計 Azure hub and spoke 網絡，並以 Azure Virtual Network Manager 大規模管理。附 Terraform、限制及成本。
author: ShigureDD
tags:
  - Azure
  - Networking
  - Hub and spoke
  - Virtual WAN
  - Azure Firewall
keywords:
  - Azure hub and spoke
  - VNet peering
  - global VNet peering
  - gateway transit
  - Azure Firewall
  - user-defined routes
  - Azure Virtual WAN
  - routing intent
  - secured virtual hub
  - Azure Virtual Network Manager
  - Terraform azurerm
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# Hub and spoke：peering、Virtual WAN 與 Network Manager

當你有超過兩三個 VNet，就需要規劃它們之間、與地端、以及與互聯網之間如何連接。在 Azure 上，這個規劃
幾乎一定是 **hub and spoke**：共用服務（gateway、firewall、DNS）放在 hub，workload 放在 spoke，spoke 之間
或往互聯網的流量都經過 hub，讓你可以在那裏檢查。

建立 hub 有兩種方式：

1. **自行管理的 hub**：一個普通 VNet，spoke 與它 peering，裏面有 VPN 或 ExpressRoute gateway、Azure
   Firewall（或 NVA），再用 user-defined routes（UDR）強制流量經過它。
2. **Azure Virtual WAN**：由 Microsoft 管理的 virtual hub，代你處理中轉路由，並用 routing intent 把流量
   送經 firewall。

**Azure Virtual Network Manager（AVNM）** 可以疊加在兩者之上，跨 subscription 代你建立 peering 及安全規則。
這是我用的設定：每個 region 一個自行管理的 hub 配 Azure Firewall，spoke 以 gateway transit 方式 peering，
當 spoke 數量多到我不想再人手維護時就加上 AVNM。範例以 **East Asia（香港）** 作 hub，**Southeast Asia
（新加坡）** 作第二個 region 的 spoke。

:::note[已對照官方文件核實]

本頁的限制、SKU 及功能狀態已於 2026/12/19 對照 Microsoft Learn 核實。有些功能（disable peering route
propagation、AVNM 中的 Virtual WAN hub）仍在預覽，而 Azure 網絡限制經常變動，在根據某個數字做設計之前，
請先查看連結頁面。

:::

## 何時使用（以及何時不用）

以下情況適合用 hub and spoke：

- 你有多個 workload 或環境需要**共用連接**（一個 VPN 或 ExpressRoute gateway、一個 firewall、一套 DNS），
  而不是每個 VNet 各自建立。
- 你需要**集中檢查及出站控制**：spoke 之間、spoke 到地端、spoke 到互聯網的流量都經過你擁有的 firewall。
- 不同團隊擁有不同 spoke，你想在平台與 workload 之間劃清界線。

以下情況應考慮其他方案：

- 你只有一兩個 VNet，而且沒有地端連接。單一 VNet 配好子網及 NSG（見
  [Virtual network](/docs/cloud/azure/networking/virtual-network)）更簡單、更便宜。
- 每個 VNet 都要互通而不需要檢查：AVNM **mesh**（connected group）不需要 hub 就做得到。
- 你只需要管理員存取 VM：在 hub（或每個 spoke）放 [Azure Bastion](/docs/cloud/azure/networking/azure-bastion)
  就夠，不需要任何路由工作。

## 架構

```mermaid
flowchart LR
    OP["On-premises 10.200.0.0/16"]
    subgraph Hub["Hub VNet 10.0.0.0/16 (East Asia)"]
        GW["VPN Gateway (GatewaySubnet)"]
        FW["Azure Firewall (AzureFirewallSubnet)"]
    end
    subgraph SA["Spoke A 10.1.0.0/16 (East Asia)"]
        A["Workload subnets"]
    end
    subgraph SB["Spoke B 10.2.0.0/16 (Southeast Asia)"]
        B["Workload subnets"]
    end
    NET["Internet"]
    OP ==>|"IPsec + BGP"| GW
    GW -->|"UDR on GatewaySubnet"| FW
    A -->|"Peering + UDR 0.0.0.0/0 and 10.0.0.0/8"| FW
    B -->|"Global peering + UDR"| FW
    FW --> NET
```

Spoke 之間沒有 peering。Spoke A 之所以能到達 spoke B，是因為它的 UDR 把 `10.0.0.0/8` 送到 firewall，而
firewall（位於與兩者都有 peering 的 hub）再轉發。Gateway 的設定見
[VPN Gateway：site-to-site](/docs/cloud/azure/networking/vpn-gateway-site-to-site)。

## 關鍵概念

### VNet peering 不具傳遞性

- **Local peering** 連接同一 region 的 VNet；**global peering** 連接不同 region 的 VNet。兩者都走
  Microsoft backbone 及使用 private IP。在 local peering 的 VNet 之間，VM 的延遲與在同一 VNet 內相同。
- Peering **不具傳遞性**。如果 spoke A 與 hub peering，hub 又與 spoke B peering，A 與 B 仍然不能互通。你要麼
  直接 peering 它們，要麼把它們放進同一個 AVNM connected group，要麼用 UDR 經 hub 內的 NVA 或 firewall 路由
  （service chaining）。
- 一個 peering 有兩半，每個 VNet 各建一半。兩半都存在而且狀態為 `Connected`，流量才會通。
- Peering 的 VNet 位址空間**不能重疊**。預先為整個環境規劃位址空間；之後要為 spoke 重新編址，就等於重建它。
- Global peering 有一些 local peering 沒有的限制，例如資源不能跨 global peering 存取 **Basic** internal
  load balancer 的 frontend IP。請用 Standard load balancer。

### Gateway transit

Gateway transit 讓 spoke 使用 hub 的 VPN 或 ExpressRoute gateway，而不必自己部署一個。

| 設定 | Hub 一側的 peering（hub 到 spoke） | Spoke 一側的 peering（spoke 到 hub） |
| --- | --- | --- |
| Terraform 參數 | `allow_gateway_transit = true` | `use_remote_gateways = true` |
| ARM 屬性 | `allowGatewayTransit` | `useRemoteGateways` |
| Forwarded traffic | `allow_forwarded_traffic = true` | `allow_forwarded_traffic = true` |

值得記住的規則：

- **Local 及 global** peering 都適用。
- 適用於除 **Basic** 以外所有 VPN Gateway SKU。
- 一個 VNet 只能用**一個** gateway：自己的或遠端的。設定了 `use_remote_gateways = true` 的 spoke 不能有自己
  的 gateway，而如果 hub 還沒有 gateway，這個設定會失敗。
- 地端透過 hub gateway 的 BGP 宣告學到 spoke 網段。在大型環境中，hub 上的 **advertised gateway prefixes**
  （`summarizedGatewayPrefixes`）可以把它們彙總，讓地端看到較少路由。

### 強制流量經過 hub firewall

單靠 peering，spoke 只有一條直達 hub 的路徑，別無其他。要檢查流量，就要加上 **UDR**（route table），
next hop 類型為 `VirtualAppliance`，指向 firewall 的 private IP：

| Route table 掛在 | 路由 | BGP route propagation |
| --- | --- | --- |
| 每個 spoke 的 workload 子網 | `0.0.0.0/0` 及 `10.0.0.0/8` 到 firewall | **停用**，以免 gateway 傳來的地端路由繞過 firewall |
| Hub 的 `GatewaySubnet` | 每個 spoke 網段到 firewall | **啟用**（GatewaySubnet 必須啟用） |
| `AzureFirewallSubnet` | 通常不用；只有在地端宣告 default route 時才加 `0.0.0.0/0` 到 `Internet` | 預設 |

Azure 用**最長前綴匹配**選擇路由，前綴長度相同時 UDR 優先於 BGP 路由，BGP 路由又優先於 system route。這在
兩個地方很重要：

- Peering 會為每個 peered VNet 的完整網段建立一條 system route。在 spoke 內，hub 的路由（`10.0.0.0/16`）比你
  的 `10.0.0.0/8` UDR 更具體，所以 **spoke 到 hub 的流量會直達**，不經 firewall。對共用服務來說通常沒問題；
  如果需要檢查，就加一條更具體的 UDR。
- 在 GatewaySubnet 上，`10.1.0.0/16` 的 UDR 與 peering 路由長度相同，所以 UDR 勝出，從地端回來的流量會經過
  firewall。這樣路徑就保持對稱。

Route table 上的 **disable peering route propagation** 設定（公開預覽）會抑制 peering 的 system route，讓一條
彙總 UDR 勝出。預覽期間 firewall 或 NVA 這個 next hop 必須與來源 NIC 在同一個 VNet，所以它暫時不能取代
spoke 內逐個網段的路由。把它當作值得留意的功能，而不是用來搭建的基礎。

如果你用 NVA 而不是 Azure Firewall，要在其 NIC 上啟用 **IP forwarding**，並把它放在自己的子網，而不是它所
檢查流量的子網。

### Hub firewall

- **Azure Firewall** 需要一個名稱正好是 **`AzureFirewallSubnet`** 的子網，最少 **/26**。它不支援 NSG。每個
  VNet 只能有一個 Azure Firewall。
- SKU：**Basic**（最高 250 Mbps，小型環境）、**Standard**（最高 30 Gbps，一般選擇）、**Premium**（最高
  100 Gbps，加入 TLS inspection、IDPS 及 URL filtering）。跨 zone 1、2、3 部署。
- 用 **Firewall Policy**（而不是 classic rules）管理規則。Network rules 用於 IP 及 port，application rules
  用於 FQDN，DNAT rules 用於入站。
- Azure Firewall 預設會把前往互聯網的流量直接送出互聯網。如果要改為先經地端邊界 firewall 或 NVA 處理
  （**forced tunnelling**），就要啟用 **Firewall Management NIC**：管理流量改用獨立的
  `AzureFirewallManagementSubnet`（最少 /26）及它自己的 public IP，然後在 `AzureFirewallSubnet` 加一條
  `0.0.0.0/0` route，next hop 指向 VPN gateway 或 NVA（或者啟用 gateway route propagation，經 BGP 學到）。
  在 Terraform 中這是 `azurerm_firewall` 的 `management_ip_configuration` block；之後才加會令 firewall
  要重新建立，所以第一天就要決定。啟用 forced tunnelling 後，DNAT（來自互聯網的入站）因為非對稱路由而
  不能使用，而前往互聯網的流量會被 SNAT 成 firewall 的 private IP，除非你修改 SNAT private IP ranges。
  Secured Virtual WAN hub 可以透過 routing intent 支援 forced tunnelling。
- Firewall public IP 的數量決定所有經它出站流量的 SNAT port 額度。如果 spoke 建立大量出站連線，就加 public IP
  （最多 250 個）或掛上 NAT gateway。

### Azure Virtual WAN

Virtual WAN 用一個由 Microsoft 運行的 **virtual hub** 取代自行管理的 hub VNet。你把 VNet、VPN site、
ExpressRoute circuit 及 P2S 用戶連到它，由它處理中轉。

| | Basic Virtual WAN | Standard Virtual WAN |
| --- | --- | --- |
| Hub 類型 | Basic hub | Standard hub |
| Site-to-site VPN | 是 | 是 |
| ExpressRoute、point-to-site | 否 | 是 |
| 經 hub 的 VNet-to-VNet 中轉 | 否 | 是 |
| Hub-to-hub（inter-hub）中轉 | 否 | 是，hub 之間以 full mesh 連接 |
| Hub 內的 Azure Firewall 或 NVA | 否 | 是 |
| Gateway scale units | 不能調整 | 可以調整 |
| 升級路徑 | 可升級到 Standard | 不能降級到 Basic |

會影響設計的要點：

- **Branch-to-branch** 流量（VPN site、ExpressRoute 及 P2S 用戶之間）預設作為 Virtual WAN 設定啟用，並經過
  hub。
- **Hub 位址空間**最少要 /24（Microsoft 建議 /23 或更大），而且**建立後不能更改**。Hub 內放 Azure Firewall
  需要 /22 或更大的 hub 位址空間。
- **Routing infrastructure units** 決定 hub router 的大小：預設 2 個 unit 提供 3 Gbps 及已連接 VNet 內共
  2,000 部 VM；每多一個 unit 增加 1 Gbps 及 1,000 部 VM。擴展可能需要長達 25 分鐘，所以要在遷移之前設定下限，
  而不是在遷移期間。
- **Routing intent** 是強制流量經過 hub 內安全方案的方法。一個 hub 最多有一個 **Internet** policy 及一個
  **Private** policy，各自只有一個 next hop（Azure Firewall、受支援的 NVA，或 SaaS 安全方案）。Internet
  policy 向 spoke 及分支宣告 `0.0.0.0/0`。Private policy 把 branch-to-branch、branch-to-VNet、VNet-to-branch
  及 inter-hub 流量送經 next hop；預設涵蓋 RFC 1918 supernet（`10.0.0.0/8`、`172.16.0.0/12`、
  `192.168.0.0/16`）。
- Routing intent 需要一個乾淨的 **defaultRouteTable**（沒有自訂 route table，沒有 next hop 為 VNet connection
  的靜態路由），而且**啟用時對 defaultRouteTable 的更改不能還原**。請先為 hub 路由設定做 snapshot。
- **Secured virtual hub** 是一個透過 Azure Firewall Manager 管理 Azure Firewall 的 hub。你不用寫 UDR，但要檢查
  inter-hub 及 branch-to-branch 流量，**必須設定 routing intent**，即使只有一個 hub 也一樣。

### Azure Virtual Network Manager

AVNM 跨 management group 及 subscription（它的 **scope**）管理 VNet 的連接及安全。組成部分：

- **Network groups**：VNet 的集合，可用靜態成員，或由 Azure Policy 驅動的動態成員（例如「所有標記了
  `env=prod` 的 VNet」）。跨 tenant 的 scope 只支援靜態成員。
- **Connectivity configurations**：
  - **Hub and spoke**：AVNM 在 hub VNet 與 network group 內每個 spoke 之間建立 peering，portal 預設啟用
    **Use hub as a gateway**（gateway transit）。可選的 **direct connectivity** 會把 spoke 放進一個 connected
    group，讓它們不經 hub 直接互通（同一 region 內，除非啟用 global mesh）。Hub 亦可以是 Virtual WAN hub
    （預覽）。
  - **Mesh**：group 內每個 VNet 都可以透過一個 **connected group** 到達其他 VNet。預設為區域性；啟用
    **global mesh** 才能跨 region。Mesh 允許位址空間重疊，但發往重疊範圍的流量會被丟棄。
  - Hub and spoke 與 mesh 設定可以共存。**Delete existing peerings** 選項會移除與設定不符的 peering，處理
    drift 很好用，但在第一天使用就很危險。
- **Security admin rules**：Allow、Always Allow 及 Deny 規則，在 **NSG 之前**評估。Always Allow 及 Deny 會
  結束評估，所以平台團隊可以（例如）在整個環境封鎖來自互聯網的入站 RDP，而 workload 團隊不能用 NSG 推翻。
  普通的 **Allow** 規則不會結束評估：之後仍會評估 NSG，NSG 仍然可以拒絕該流量。
- **Routing configurations** 及 **IPAM**（IP address pools），用於大規模管理 UDR 及規劃位址。

設定要在你把它們**部署**到目標 region 後才會生效。請把每次部署當作一次 production 路由變更。AVNM 亦不會
因為 hub 有 firewall 就自動把 spoke 流量送經 firewall：你仍然需要 UDR（或 AVNM routing configurations）。

### 跨 East Asia 與 Southeast Asia 的 global peering

East Asia 與 Southeast Asia 是一對 Azure region pair，兩者都有三個 availability zone。新加坡的 spoke 可以
透過 global peering 與香港的 hub peering，並仍然使用 hub gateway，就像下面的 Terraform 一樣。在真正的
multi-region 設計中，我會**每個 region 放一個 hub**，hub 之間 peering，spoke 只連本地 hub：跨 region 繞經
同一個 firewall 會增加延遲，亦會形成單一區域依賴。Virtual WAN 用每個 region 一個 hub 並以 full mesh 連接，
代你做到這一點。

## 自行管理的 hub 還是 Virtual WAN？

| 問題 | 自行管理的 hub VNet | Virtual WAN（Standard） |
| --- | --- | --- |
| 誰負責中轉路由 | 你（UDR、peering 設定） | Microsoft（hub router、routing intent） |
| Spoke-to-spoke | 用 UDR 經 firewall 或 NVA，或用 AVNM direct connectivity | 經 hub，可選用 routing intent 檢查 |
| 大量分支、branch-to-branch | 可以用 Route Server 及 NVA 做到，但問題由你處理 | 內置 |
| Multi-region | 每個 region 一個 hub，由你 peering hub 及管理路由 | Hub 之間自動 full mesh |
| 第三方 NVA 選擇 | 任何能在 VM 上運行的 | 只限 hub 內受支援的 NVA，或放在 spoke |
| Hub 內的自訂服務（DNS resolver、Bastion、domain controller） | 可以，它是普通 VNet | 不可以，要放在 shared services spoke |
| 之後更改 hub 位址空間 | 可以（按 VNet 規則） | 不可以 |
| 成本結構 | Gateway 及 firewall 小時費、peering 數據 | Hub 小時費、hub 數據處理、scale units，另加 firewall |
| 適合 | 少數 region、內部網絡能力強、需要完全控制 | 大量分支或 region、SD-WAN、想要託管中轉 |

我的預設：一兩個 region 加少量站點用**自行管理的 hub**，當分支、region 或 branch-to-branch 需求增長時改用
**Virtual WAN**。兩者都可以配合 AVNM 使用。

## 以 Terraform 逐步設定

以下代碼是**示意用途**：目前 `azurerm` v5 的語法（`~> 5.16`，已於 2026 年 12 月對照 provider 文件核實）。它
假設 [VPN Gateway：site-to-site](/docs/cloud/azure/networking/vpn-gateway-site-to-site) 中的 hub VNet、
`GatewaySubnet` 及 VPN Gateway 已經在同一份設定中存在（`azurerm_virtual_network.hub`、
`azurerm_virtual_network_gateway.hub`、`azurerm_subnet.gateway`）。請在你自己的 pipeline 中審視並執行 plan，
不要盲目 apply。

### 1. Provider 與 spoke

```hcl
terraform {
  required_version = ">= 1.9"
  required_providers {
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "~> 5.16"
    }
  }
}

provider "azurerm" {
  features {}
}

locals {
  spokes = {
    a = { location = "eastasia", address_space = "10.1.0.0/16", app_prefix = "10.1.1.0/24" }
    b = { location = "southeastasia", address_space = "10.2.0.0/16", app_prefix = "10.2.1.0/24" }
  }
}

resource "azurerm_resource_group" "spokes" {
  name     = "rg-net-spokes"
  location = "eastasia"
}

resource "azurerm_virtual_network" "spoke" {
  for_each            = local.spokes
  name                = "vnet-spoke-${each.key}-${each.value.location}"
  location            = each.value.location
  resource_group_name = azurerm_resource_group.spokes.name
  address_space       = [each.value.address_space]
}

resource "azurerm_subnet" "app" {
  for_each                        = local.spokes
  name                            = "snet-app"
  resource_group_name             = azurerm_resource_group.spokes.name
  virtual_network_name            = azurerm_virtual_network.spoke[each.key].name
  address_prefixes                = [each.value.app_prefix]
  default_outbound_access_enabled = false # egress goes through the hub firewall
}
```

### 2. Hub 內的 Azure Firewall

```hcl
resource "azurerm_subnet" "firewall" {
  name                 = "AzureFirewallSubnet" # exact name required
  resource_group_name  = azurerm_resource_group.net.name
  virtual_network_name = azurerm_virtual_network.hub.name
  address_prefixes     = ["10.0.0.0/26"] # /26 minimum
}

resource "azurerm_public_ip" "firewall" {
  name                = "pip-afw-hub-eastasia"
  location            = azurerm_resource_group.net.location
  resource_group_name = azurerm_resource_group.net.name
  sku                 = "Standard"
  allocation_method   = "Static"
  zones               = ["1", "2", "3"]
}

resource "azurerm_firewall_policy" "hub" {
  name                     = "afwp-hub-eastasia"
  location                 = azurerm_resource_group.net.location
  resource_group_name      = azurerm_resource_group.net.name
  sku                      = "Standard"
  threat_intelligence_mode = "Deny"
}

resource "azurerm_firewall" "hub" {
  name                = "afw-hub-eastasia"
  location            = azurerm_resource_group.net.location
  resource_group_name = azurerm_resource_group.net.name
  sku_name            = "AZFW_VNet"
  sku_tier            = "Standard"
  firewall_policy_id  = azurerm_firewall_policy.hub.id
  zones               = ["1", "2", "3"]

  ip_configuration {
    name                 = "ipconfig1"
    subnet_id            = azurerm_subnet.firewall.id
    public_ip_address_id = azurerm_public_ip.firewall.id
  }
}

locals {
  firewall_private_ip = azurerm_firewall.hub.ip_configuration[0].private_ip_address
}
```

### 3. Firewall 規則

Azure Firewall 會拒絕所有沒有規則允許的流量。由窄開始：

```hcl
resource "azurerm_firewall_policy_rule_collection_group" "core" {
  name               = "rcg-core"
  firewall_policy_id = azurerm_firewall_policy.hub.id
  priority           = 200

  network_rule_collection {
    name     = "allow-east-west"
    priority = 200
    action   = "Allow"

    rule {
      name                  = "spoke-a-to-spoke-b-https"
      protocols             = ["TCP"]
      source_addresses      = ["10.1.0.0/16"]
      destination_addresses = ["10.2.0.0/16"]
      destination_ports     = ["443"]
    }

    rule {
      name                  = "onprem-to-spokes-https"
      protocols             = ["TCP"]
      source_addresses      = ["10.200.0.0/16"]
      destination_addresses = ["10.1.0.0/16", "10.2.0.0/16"]
      destination_ports     = ["443"]
    }
  }

  application_rule_collection {
    name     = "allow-egress"
    priority = 300
    action   = "Allow"

    rule {
      name              = "os-updates"
      source_addresses  = ["10.1.0.0/16", "10.2.0.0/16"]
      destination_fqdns = ["*.ubuntu.com"]
      protocols {
        type = "Https"
        port = 443
      }
    }
  }
}
```

### 4. 帶 gateway transit 的 peering

每個 spoke 需要兩個 peering 資源：hub 到 spoke（允許 gateway transit）及 spoke 到 hub（使用遠端 gateway）。

```hcl
resource "azurerm_virtual_network_peering" "hub_to_spoke" {
  for_each                     = local.spokes
  name                         = "peer-hub-to-spoke-${each.key}"
  resource_group_name          = azurerm_resource_group.net.name
  virtual_network_name         = azurerm_virtual_network.hub.name
  remote_virtual_network_id    = azurerm_virtual_network.spoke[each.key].id
  allow_virtual_network_access = true
  allow_forwarded_traffic      = true
  allow_gateway_transit        = true
}

resource "azurerm_virtual_network_peering" "spoke_to_hub" {
  for_each                     = local.spokes
  name                         = "peer-spoke-${each.key}-to-hub"
  resource_group_name          = azurerm_resource_group.spokes.name
  virtual_network_name         = azurerm_virtual_network.spoke[each.key].name
  remote_virtual_network_id    = azurerm_virtual_network.hub.id
  allow_virtual_network_access = true
  allow_forwarded_traffic      = true # traffic forwarded by the firewall from other spokes
  use_remote_gateways          = true

  # use_remote_gateways fails if the hub gateway doesn't exist yet
  depends_on = [azurerm_virtual_network_gateway.hub, azurerm_virtual_network_peering.hub_to_spoke]
}
```

### 5. Route table

Route table 是區域性的，所以每個 spoke 在自己的 region 有自己的 route table。

```hcl
resource "azurerm_route_table" "spoke" {
  for_each                      = local.spokes
  name                          = "rt-spoke-${each.key}"
  location                      = each.value.location
  resource_group_name           = azurerm_resource_group.spokes.name
  bgp_route_propagation_enabled = false # don't let gateway routes bypass the firewall

  route {
    name                   = "default-to-firewall"
    address_prefix         = "0.0.0.0/0"
    next_hop_type          = "VirtualAppliance"
    next_hop_in_ip_address = local.firewall_private_ip
  }

  route {
    name                   = "private-to-firewall"
    address_prefix         = "10.0.0.0/8" # other spokes and on-premises
    next_hop_type          = "VirtualAppliance"
    next_hop_in_ip_address = local.firewall_private_ip
  }
}

resource "azurerm_subnet_route_table_association" "app" {
  for_each       = local.spokes
  subnet_id      = azurerm_subnet.app[each.key].id
  route_table_id = azurerm_route_table.spoke[each.key].id
}

resource "azurerm_route_table" "gateway" {
  name                          = "rt-gatewaysubnet"
  location                      = azurerm_resource_group.net.location
  resource_group_name           = azurerm_resource_group.net.name
  bgp_route_propagation_enabled = true # must stay enabled on GatewaySubnet

  dynamic "route" {
    for_each = local.spokes
    content {
      name                   = "spoke-${route.key}-to-firewall"
      address_prefix         = route.value.address_space
      next_hop_type          = "VirtualAppliance"
      next_hop_in_ip_address = local.firewall_private_ip
    }
  }
}

resource "azurerm_subnet_route_table_association" "gateway" {
  subnet_id      = azurerm_subnet.gateway.id
  route_table_id = azurerm_route_table.gateway.id
}
```

GatewaySubnet 上不要有 `0.0.0.0/0` 路由：那不受支援，會令 gateway 失效。

### 6. 驗證

```bash
# Read-only checks
az network vnet peering list -g rg-net-spokes --vnet-name vnet-spoke-a-eastasia \
  --query "[].{name:name, state:peeringState, sync:peeringSyncLevel, remoteGw:useRemoteGateways}" -o table
az network nic show-effective-route-table -g rg-net-spokes -n <vm-nic-name> -o table
az network watcher show-next-hop -g rg-net-spokes --vm <vm-name> \
  --source-ip 10.1.1.4 --dest-ip 10.2.1.4
```

Spoke VM 的 effective routes 應顯示 `0.0.0.0/0` 及 `10.0.0.0/8` 的 next hop 為 `VirtualAppliance`，hub 網段為
`VNetPeering`，而且沒有從 gateway 傳來的地端路由。

## 配額與限制

| 項目 | 數值 | 備註 |
| --- | --- | --- |
| 每個 VNet 的 peering | 650 | 同一個限制頁面列出 AVNM hub and spoke 設定中最多 1,000 個 VNet 與 hub peering；規劃接近任一數字前請兩者都查看 |
| 每個 VNet 的 VPN gateway | 1 | 使用 gateway transit 的 spoke 不能有自己的 gateway |
| 每個 route table 的 UDR | 1,000 | GatewaySubnet 上逐個 spoke 的路由會計入 |
| 每個 VNet 的 Azure Firewall | 1 | |
| `AzureFirewallSubnet` 最小值 | /26 | 不支援 NSG |
| Azure Firewall 吞吐量 | Basic 250 Mbps、Standard 30 Gbps、Premium 100 Gbps | |
| Azure Firewall public IP | 250 | DNAT 與 SNAT 共用 |
| Network rule 組合 | 20,000 個唯一的來源及目的地組合 | 用 IP Groups 及彙總網段 |
| Virtual WAN hub 位址空間 | 最少 /24，建議 /23，Azure Firewall 需 /22 | 建立後不能更改 |
| Virtual WAN hub router（預設） | 3 Gbps 及 2,000 部 VM（2 個 routing infrastructure units） | 每多一個 unit 加 1 Gbps 及 1,000 部 VM，hub router 最高 50 Gbps |
| 每個 hub 的 Virtual WAN S2S VPN | 1,000 個分支連線，總共 20 Gbps | 每條連線 2 Gbps，每條隧道 1 Gbps |
| 每個 hub 的 Virtual WAN VNet 連線 | 500 減去 hub 總數（沒有 routing intent 時） | |
| Virtual WAN hub 可接受的路由 | 10,000 | |
| AVNM connected group 大小 | 預設 250 個 VNet | 註冊 high-scale connected group 功能可達 3,000（只限支援的區域），申請可達 5,000 |
| 每個 VNet 的 AVNM connected group | 2 | 申請可達 1,000 |
| AVNM security admin rules | 每個 AVNM 執行個體 100 條 admin rule | 另每個執行個體合共 20,000 個 IP prefix |

## 費用注意事項

這裏不列價格，因為價格會變；請使用連結的價格頁面及 Azure pricing calculator。

- **VNet peering** 在**兩端**都對入站**及**出站數據收費，所以經 spoke 到 hub 再到 spoke 的流量，每一跳都要
  付費。Global peering 按 zone 定價（East Asia 與 Southeast Asia 都屬 Zone 2），比 local peering 貴。AVNM
  建立的 peering 收費方式相同。
- Spoke-to-spoke 流量經 firewall 路由，代表你要付**兩次 peering 數據費加 firewall 數據處理費**。這是檢查的
  代價；對於流量大而且互相信任的組合，AVNM direct connectivity 較便宜。
- **Azure Firewall** 按部署小時收固定費用（視乎 SKU），另按處理的 GB 收費。Basic 便宜很多，但上限是 250 Mbps。
- **Virtual WAN Standard** 按 hub 部署小時、hub 數據處理、gateway scale units（S2S 及 P2S 每個 scale unit
  500 Mbps，ExpressRoute 每個 scale unit 2 Gbps）、connection units 及額外的 routing infrastructure units
  收費。VPN 及 ExpressRoute 的數據傳輸另按一般費率收費。
- **AVNM** 按每個受管理 VNet 每小時收費（virtual network-based pricing）。較舊的執行個體在你切換之前可能仍使用
  subscription-based pricing。
- 多個 spoke 共用一個 hub gateway 及一個 hub firewall，是 hub and spoke 最主要的節省。每個 spoke 一個 firewall
  就失去意義。

## 安全最佳實踐

- 在 firewall 預設拒絕；明確允許 east-west 及出站流量。以 **Deny** 模式啟用 threat intelligence。
- 每個 spoke 子網仍然要有 NSG。Firewall 控制區域之間的流量；NSG 控制 spoke 內的流量，而且是路由出錯時的最後
  防線。
- 用 **AVNM security admin rules** 設定整個環境的護欄（例如拒絕來自互聯網的入站 RDP 及 SSH），workload 團隊
  不能推翻。
- 每個 spoke 有自己的 subscription，最少也要有自己的 resource group，並把 peering、route table 及 firewall
  policy 的寫入權限留給平台團隊。
- 在 spoke 子網停用 default outbound access，確保沒有東西能不經 firewall 連到互聯網。
- 如果需要 TLS inspection 或 IDPS，用 Azure Firewall Premium；Standard 兩者都不支援。

## 監控與疑難排解

### Firewall metrics 與日誌

| 訊號 | 告警條件 |
| --- | --- |
| `FirewallHealth` | 低於 100% |
| `SNATPortUtilization` | 持續偏高：加 public IP 或 NAT gateway |
| `Throughput`、`DataProcessed` | 接近 SKU 上限 |
| `FirewallLatencyPng` | 高峰時延遲上升（Microsoft 建議保持在 20 ms 以內） |
| `NetworkRuleHit`、`ApplicationRuleHit` | 變更後意外跌至零 |

把 firewall 診斷以 **resource-specific** 模式送到 Log Analytics，並查詢 `AZFWNetworkRule`、
`AZFWApplicationRule`、`AZFWNatRule` 及 `AZFWThreatIntel` 表：

```kusto
AZFWNetworkRule
| where Action == "Deny"
| summarize count() by SourceIp, DestinationIp, DestinationPort, bin(TimeGenerated, 15m)
| order by count_ desc
```

要看 spoke 內的流量，請用 **VNet flow logs**（想要儀表板就加 traffic analytics），而不是 NSG flow logs。

### 疑難排解表

| 症狀 | 可能原因 | 檢查甚麼 |
| --- | --- | --- |
| Peering 停在 `Initiated` | 只建立了一半 | 在另一個 VNet 建立 peering |
| `peeringSyncLevel` 不是 `FullyInSync` | 其中一邊更改了位址空間 | 更改後 sync peering |
| `use_remote_gateways` 失敗 | Hub 還沒有 gateway，或 spoke 有自己的 gateway | 先部署 hub gateway；移除 spoke gateway |
| Spoke A 到不了 spoke B | 沒有經 firewall 的路由，或沒有 firewall 規則 | NIC 的 effective routes、`AZFWNetworkRule` 的拒絕記錄 |
| Spoke 到地端的流量繞過 firewall | Spoke route table 仍啟用 BGP route propagation | 設定 `bgp_route_propagation_enabled = false` |
| 從地端回來的流量被丟棄 | 路徑非對稱：GatewaySubnet 沒有 UDR | 把 spoke 網段加到 GatewaySubnet 的 route table |
| Spoke 到 hub 的流量沒有被檢查 | Peering 路由比 UDR 更具體 | 為 hub 網段（或指定子網）加 UDR |
| Firewall 連不到互聯網 | 地端經 BGP 宣告 `0.0.0.0/0` | 在 `AzureFirewallSubnet` 加 `0.0.0.0/0` 到 `Internet` 的 UDR |
| 大規模時出站隨機失敗 | SNAT port 耗盡 | `SNATPortUtilization`、加 public IP 或 NAT gateway |
| Virtual WAN spoke 學不到路由 | 自訂 route table 與 routing intent 衝突 | Routing intent 對 defaultRouteTable 的前置要求 |

## 常見陷阱

| 陷阱 | 為何有問題 | 解決方法 |
| --- | --- | --- |
| 以為 peering 具傳遞性 | Spoke 之間或到地端都不通 | 地端用 gateway transit，spoke-to-spoke 用 firewall 加 UDR 或 AVNM |
| Spoke 位址空間重疊 | Peering 被拒，或 AVNM mesh 丟棄流量 | 中央位址規劃（AVNM IPAM 有幫助） |
| 忘記在 spoke 一側設定 `allow_forwarded_traffic` | Firewall 轉發的流量被丟棄 | 兩半都要啟用 |
| Spoke 有 UDR 但 GatewaySubnet 沒有 | 路由非對稱，firewall 丟棄回程流量 | 在 GatewaySubnet 把 spoke 網段路由到 firewall |
| GatewaySubnet 上有 `0.0.0.0/0` UDR | 不受支援，會令 gateway 失效 | 那裏只放 spoke 網段 |
| Virtual WAN hub 用 /24，之後才加 firewall | Hub 位址空間不能更改 | 一開始就用 /23 或更大，Azure Firewall 用 /22 |
| 啟用 routing intent 前沒有做 snapshot | defaultRouteTable 的更改不能還原 | 先匯出路由設定 |
| 第一次部署就用 AVNM「delete existing peerings」 | 移除了仍需要的 peering | 先不啟用部署，比較後再啟用 |
| 所有 region 共用一個 region 的 firewall | 延遲及區域性單點故障 | 每個 region 一個 hub |
| Spoke 子網仍有 default outbound access | Workload 繞過 firewall 直接上互聯網 | `default_outbound_access_enabled = false` 加 `0.0.0.0/0` UDR |

## 生產環境檢查清單

- [ ] 已記錄所有 region、spoke 及地端的位址規劃，沒有重疊
- [ ] 每個 region 一個 hub；hub 之間已 peering（或 Virtual WAN hub 在同一個 Standard Virtual WAN 內）
- [ ] 每個 spoke peering 都有 gateway transit；spoke 內沒有 gateway
- [ ] Azure Firewall（Standard 或 Premium）跨 zone 1、2、3 部署，由 Firewall Policy 管理
- [ ] Spoke route table 把 `0.0.0.0/0` 及私有範圍送到 firewall，停用 BGP propagation
- [ ] GatewaySubnet route table 把 spoke 網段送到 firewall，啟用 BGP propagation
- [ ] Spoke 子網已停用 default outbound access；每個 spoke 子網都有 NSG
- [ ] Firewall 診斷用 resource-specific 模式，並對健康、SNAT 及吞吐量設定告警
- [ ] Hub 及 spoke 已啟用 VNet flow logs
- [ ] AVNM network groups 及 security admin rules 提供整個環境的護欄（spoke 數量增長時）
- [ ] 只限 Virtual WAN：hub /23 或更大，已設定 routing intent，routing infrastructure units 大小合適
- [ ] Peering、route table 及 firewall policy 由 Terraform 管理，寫入權限只限平台團隊

## 從 AWS 過來

| AWS 概念 | Azure 對應 | 值得知道的差異 |
| --- | --- | --- |
| VPC peering | VNet peering | 同樣不具傳遞性；global peering 可跨 region 並支援 gateway transit |
| Transit Gateway | 自行管理的 hub VNet，或 Virtual WAN hub | Hub VNet 本身不做中轉；你要加 firewall 或 NVA 及 UDR |
| Transit Gateway route tables | UDR、Virtual WAN hub route tables、routing intent | UDR 掛在子網上，而不是 hub 上 |
| Cloud WAN | Virtual WAN 加 AVNM | Virtual WAN 把 hub 連成 mesh；AVNM 處理由 policy 驅動的成員 |
| 配 Network Firewall 的 inspection VPC | Hub 內的 Azure Firewall，或 secured virtual hub | Firewall 就在 hub 內，不需要另一個 inspection VNet |
| 用 RAM 共用 Transit Gateway | AVNM scope 涵蓋 management group 及 subscription | 跨 subscription 的 peering 需要兩個 VNet 的權限 |
| 經 Firewall Manager 大規模管理 security groups | AVNM security admin rules | 在 NSG 之前評估；Deny 及 Always Allow 規則 NSG 不能推翻，普通 Allow 規則仍可被 NSG 拒絕 |

## 參考資料

- [Virtual network peering](https://learn.microsoft.com/en-us/azure/virtual-network/virtual-network-peering-overview)
- [Configure VPN gateway transit for virtual network peering](https://learn.microsoft.com/en-us/azure/vpn-gateway/vpn-gateway-peering-gateway-transit)
- [Hub-spoke network topology in Azure](https://learn.microsoft.com/en-us/azure/architecture/networking/architecture/hub-spoke)
- [Virtual network traffic routing](https://learn.microsoft.com/en-us/azure/virtual-network/virtual-networks-udr-overview)
- [Choose the right Azure Firewall SKU](https://learn.microsoft.com/en-us/azure/firewall/choose-firewall-sku)
- [Azure Firewall forced tunneling](https://learn.microsoft.com/en-us/azure/firewall/forced-tunneling)
- [Azure Firewall Management NIC](https://learn.microsoft.com/en-us/azure/firewall/management-nic)
- [Azure Firewall monitoring data reference](https://learn.microsoft.com/en-us/azure/firewall/monitor-firewall-reference)
- [What is Azure Virtual WAN?](https://learn.microsoft.com/en-us/azure/virtual-wan/virtual-wan-about)
- [Virtual WAN FAQ](https://learn.microsoft.com/en-us/azure/virtual-wan/virtual-wan-faq)
- [Virtual hub settings](https://learn.microsoft.com/en-us/azure/virtual-wan/hub-settings)
- [Configure Virtual WAN hub routing intent and routing policies](https://learn.microsoft.com/en-us/azure/virtual-wan/how-to-routing-policies)
- [What is a secured virtual hub?](https://learn.microsoft.com/en-us/azure/firewall-manager/secured-virtual-hub)
- [What is Azure Virtual Network Manager?](https://learn.microsoft.com/en-us/azure/virtual-network-manager/overview)
- [AVNM connectivity configuration](https://learn.microsoft.com/en-us/azure/virtual-network-manager/concept-connectivity-configuration)
- [AVNM security admin rules](https://learn.microsoft.com/en-us/azure/virtual-network-manager/concept-security-admins)
- [Azure Virtual Network Manager FAQ](https://learn.microsoft.com/en-us/azure/virtual-network-manager/faq)
- [Virtual network flow logs](https://learn.microsoft.com/en-us/azure/network-watcher/vnet-flow-logs-overview)
- [Azure subscription and service limits](https://learn.microsoft.com/en-us/azure/azure-resource-manager/management/azure-subscription-service-limits)
- [Azure regions list](https://learn.microsoft.com/en-us/azure/reliability/regions-list)
- [Virtual Network pricing](https://azure.microsoft.com/en-us/pricing/details/virtual-network/)
- [Virtual WAN pricing](https://azure.microsoft.com/en-us/pricing/details/virtual-wan/)
- [Azure Virtual Network Manager pricing](https://azure.microsoft.com/en-us/pricing/details/virtual-network-manager/)
- [Azure Firewall pricing](https://azure.microsoft.com/en-us/pricing/details/azure-firewall/)
- [Terraform azurerm_virtual_network_peering](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/virtual_network_peering)
- [Terraform azurerm_firewall](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/firewall)
