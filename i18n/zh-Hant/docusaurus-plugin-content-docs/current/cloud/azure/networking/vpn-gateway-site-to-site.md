---
sidebar_position: 2
description: 用 Azure VPN Gateway 建立 production 級別的 site-to-site VPN：zone-redundant AZ SKU、active-active 隧道、BGP、自訂 IPsec policy、監控與 Terraform。
author: ShigureDD
tags:
  - Azure
  - Networking
  - VPN Gateway
  - Hybrid
keywords:
  - Azure VPN Gateway
  - site-to-site VPN
  - VpnGw2AZ
  - GatewaySubnet
  - local network gateway
  - active-active
  - BGP
  - APIPA
  - IPsec IKE policy
  - Terraform azurerm
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# VPN Gateway：site-to-site

這是我用來把辦公室或數據中心連接到 Azure hub VNet 的設定：一個 route-based、zone-redundant 的
**VPN Gateway**（`VpnGw2AZ` 或更大），以 active-active 模式運作，用 BGP 處理路由，配一個與地端設備完全
吻合的自訂 IPsec/IKE policy，並對隧道及 BGP 狀態設定告警。範例以 **East Asia（香港）** 作為 hub region。

:::note[已對照官方文件核實]

本頁的 SKU、限制、預設值及退役日期已於 2026/12/19 對照 Microsoft Learn 核實。VPN Gateway 在 2025 及
2026 年變動很大（AZ SKU 整合、Basic public IP 退役、Gen2 升級），在根據某個數字做設計之前，請先對照連結
頁面確認。

:::

## 何時使用（以及何時不用）

以下情況適合使用 VPN Gateway site-to-site（S2S）連線：

- 你需要從地端或其他雲端，**經互聯網**以加密方式連接 Azure，而且要快、要便宜。
- 你的總頻寬在 VPN SKU 範圍內（總吞吐量大約 650 Mbps 至 10 Gbps，見 SKU 表）。
- 你想為 ExpressRoute 準備一條**後備路徑**（兩種 gateway 可以在同一個 VNet 共存）。
- 你運行傳統自行管理的 hub and spoke 網絡，而 hub 需要連接地端。

以下情況應考慮其他方案：

- 你需要可預期的延遲、線路本身的 SLA，或超過約 10 Gbps：用 **ExpressRoute**（可再配 VPN 作後備）。
- 你有很多分支（超過 100 條 S2S 隧道），或想由平台代為管理 branch-to-branch 中轉：用
  **Azure Virtual WAN**（見 [Hub and spoke](/docs/cloud/azure/networking/hub-spoke-network)）。
- 個別用戶要從手提電腦連入：那是 **point-to-site（P2S）**，下文會簡單提及。
- 管理員只需要 RDP/SSH 到 VM：用 [Azure Bastion](/docs/cloud/azure/networking/azure-bastion)，
  不必為此建一條 VPN。

## 架構

```mermaid
flowchart LR
    subgraph OnPrem["On-premises (Hong Kong office)"]
        LAN["LAN 10.200.0.0/16"]
        DEV["VPN device 203.0.113.10 (ASN 65050)"]
    end
    subgraph Hub["Azure East Asia: hub VNet 10.0.0.0/16"]
        subgraph GWS["GatewaySubnet 10.0.1.0/26"]
            GW0["VPN Gateway instance 0"]
            GW1["VPN Gateway instance 1"]
        end
        APP["Workload subnets"]
    end
    LAN --- DEV
    DEV ==>|"IPsec tunnel 1 + BGP"| GW0
    DEV ==>|"IPsec tunnel 2 + BGP"| GW1
    GW0 --> APP
    GW1 --> APP
```

每個 gateway 執行個體都有自己的 public IP。地端設備對每個執行個體各建一條隧道，由 BGP 決定使用哪些路徑。
如果其中一個執行個體在修補或故障，流量會轉到另一個。

## 關鍵概念

### Route-based 與 policy-based

| | Route-based | Policy-based |
| --- | --- | --- |
| IKE 版本 | IKEv2（及 IKEv1） | 只有 IKEv1 |
| SKU | 大部分功能支援除 Basic 外所有 SKU | **只有 Basic** |
| BGP、active-active、P2S IKEv2/OpenVPN、ExpressRoute 共存 | 支援 | 不支援 |
| 建立方式 | Portal、CLI、PowerShell、IaC | 只可用 CLI 或 PowerShell（自 2023/10/01 起） |
| 轉換 | 不能由 policy-based 轉換；只能刪除再重建 | |

一律選擇 **route-based**。如果地端設備只支援 policy-based（traffic selector）VPN，gateway 仍然保持
route-based，然後在連線上啟用 **`PolicyBasedTrafficSelectors`**（Terraform 的
`use_policy_based_traffic_selectors`），而不是建立 policy-based gateway。

### 2026 年 12 月的 gateway SKU

新 gateway 使用 **AZ SKU**。自 2025/11/01 起已不能建立非 AZ 的 `VpnGw1` 至 `VpnGw5` SKU。現有的非 AZ
gateway 正在遷移（遷移期為 2025 年 9 月至 2026 年 9 月），舊 SKU 預計在 2026 年 9 月之後棄用；遷移推出到某個
gateway 後，該 gateway 在完成遷移前不能再修改設定。使用 Standard public IP 的同系列遷移不會停機，而
Microsoft 亦在這次變更中調低了 AZ SKU 的價格。**Basic** VPN SKU 不會退役，但它不適合 production。

| SKU | S2S 隧道（上限） | 總吞吐量基準 | P2S IKEv2/OpenVPN 連線 | BGP | Zone redundant |
| --- | --- | --- | --- | --- | --- |
| Basic | 10 | 100 Mbps | 不支援（只有 SSTP，128） | 否 | 否 |
| VpnGw1AZ | 30 | 650 Mbps | 250 | 是 | 是 |
| VpnGw2AZ | 30 | 1 Gbps（Gen1）、1.25 Gbps（Gen2） | 500 | 是 | 是 |
| VpnGw3AZ | 30 | 1.25 Gbps（Gen1）、2.5 Gbps（Gen2） | 1,000 | 是 | 是 |
| VpnGw4AZ | 100 | 5 Gbps | 5,000 | 是 | 是 |
| VpnGw5AZ | 100 | 10 Gbps | 10,000 | 是 | 是 |

SKU 頁面的備註：

- 吞吐量數字是總量基準，不是保證。單一隧道的上限遠低於總量（Microsoft 列出在最大的 SKU 上用
  `GCMAES256` 約 2.3 Gbps 一條隧道），需要更多頻寬就要把流量分散到多條隧道。
- 超過 100 條 S2S 隧道就該用 Virtual WAN，而不是更大的 VPN Gateway。
- 新 gateway 需要 **Standard SKU public IP**。Basic SKU public IP 已退役；仍在使用的 gateway 必須遷移。
- 使用 Standard public IP 的 Gen1 gateway 預計會自動升級到 Gen2（Microsoft 表示約在 2027 年 3 月底）。
  新 gateway 請選擇 `Generation2`。
- 舊有的 `Standard` 及 `HighPerformance` SKU 已於 2026/06/30 棄用。

### GatewaySubnet

- 子網名稱必須正好是 **`GatewaySubnet`**。
- 除 Basic（可用 /29）外，所有 SKU 都要 **/27 或更大**。我用 **/26**：可預留空間給 ExpressRoute 共存及將來
  的 gateway 功能，而且 gateway 部署後要調整大小會很麻煩。
- 不要在裏面部署任何其他東西。**GatewaySubnet 不支援 NSG，也不支援 0.0.0.0/0 的 UDR。**
- 任何掛在 GatewaySubnet 上的 route table 都要保持 **BGP route propagation 啟用**。

### Local network gateway 與連線

- **Local network gateway（LNG）** 代表地端：設備的 public IP（或 FQDN）、地端網段（靜態路由時使用），
  以及在用 BGP 時的設備 ASN 和 BGP peer IP。
- **連線（connection）** 用 shared key、IKE 版本（預設 IKEv2；建立後不能更改）及可選的**自訂 IPsec/IKE
  policy**，把 VPN Gateway 與 LNG 連起來。
- 不設定 policy 時的預設值：IKE Main Mode SA lifetime 固定為 28,800 秒，Quick Mode SA lifetime 預設為
  27,000 秒及 102,400,000 KB，DPD timeout 為 45 秒（可設定為 9 至 3,600 秒）。使用自訂 policy 時，
  **兩邊必須完全一致**；Azure 不會協商出一個「差不多」的方案。

### Active-active 與 zone redundancy

- Gateway **預設是 active-standby**。Active-active 模式下每個執行個體有自己的 public IP，每條連線有兩條
  隧道。地端設備必須接受並使用兩條隧道。
- Active-active 不會改變 gateway 價格（你要為額外的 Standard public IP 付費）。
- Active-active 加上 P2S 需要**第三個 public IP**。
- Azure 不保證兩條隧道之間路由對稱，所以地端的 stateful firewall 必須能處理非對稱流量，否則就要用 BGP
  屬性去引導。
- 在有 availability zone 的 region，只要使用 zone-redundant 的 Standard public IP
  （`zones = ["1", "2", "3"]`），所有 AZ SKU 都是 **zone redundant**。Azure regions 列表顯示 East Asia
  與 Southeast Asia 都有三個 availability zone。

### BGP 與 APIPA

- BGP 需要 route-based、非 Basic 的 gateway。Azure 預設 ASN 是 **65515**。地端 ASN 必須與之不同，而且
  以下 ASN 是保留的：public 8074、8075、12076；private 65515、65517、65518、65519、65520。支援 32-bit ASN。
- 地端 BGP peer IP 不能是設備的 public IP，也不能在 VNet 位址空間內。用 loopback 位址可以。不要把 peer
  /32 加入 LNG 位址空間：Azure 會自行經隧道加入一條 host route。
- 如果設備用 **APIPA** 位址（169.254.x.x，雲端 firewall 及部分設備常見）建立 BGP peer，就要在
  **169.254.21.0 至 169.254.22.255** 範圍內設定自訂 Azure APIPA BGP 位址，每個 gateway 執行個體各不相同。
  使用 APIPA 時，**Azure gateway 不會主動發起 BGP，必須由設備發起**。
- APIPA BGP 位址不支援 NAT rule。
- VPN Gateway 不會向 BGP peer 宣告 default route。如果需要 forced tunnelling，那是另一項設定。

### 與 ExpressRoute 共存

一個 VNet 可以有一個 VPN gateway 加一個 ExpressRoute gateway。共存需要 route-based、非 Basic 的 VPN
gateway，以及 /27 或更大的 GatewaySubnet。如果要在 ExpressRoute 與 VPN 路徑之間做 transit routing，VPN
gateway 要保持 ASN **65515**。常見做法是 ExpressRoute 作主線路，S2S VPN 作經互聯網的加密後備路徑。

### 一段話講完 point-to-site

P2S 在同一個 gateway 上運行（OpenVPN、IKEv2 或 SSTP；Microsoft Entra ID、證書或 RADIUS 驗證），連線
上限見 SKU 表。我會把用戶 VPN 放在獨立的位址池，並把它當作另一個設計決定；如果只是管理員存取 VM，
Azure Bastion 通常更簡單，也更容易審計。

## 用 Terraform 逐步建立

以下代碼是**示意用途**：它展示目前 `azurerm` v5 的語法（`~> 5.16`，已於 2026 年 12 月對照 provider
文件核實，`enable_bgp` 已改名為 `bgp_enabled`）。請在你自己的 pipeline 中審視並執行 plan，不要盲目 apply。

### 1. Provider 與輸入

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
  # subscription_id comes from ARM_SUBSCRIPTION_ID in CI
}

variable "vpn_shared_key" {
  type      = string
  sensitive = true
}

resource "azurerm_resource_group" "net" {
  name     = "rg-net-hub-eastasia"
  location = "eastasia"
}
```

### 2. Hub VNet 與 GatewaySubnet

```hcl
resource "azurerm_virtual_network" "hub" {
  name                = "vnet-hub-eastasia"
  location            = azurerm_resource_group.net.location
  resource_group_name = azurerm_resource_group.net.name
  address_space       = ["10.0.0.0/16"]
}

resource "azurerm_subnet" "gateway" {
  name                 = "GatewaySubnet" # exact name required
  resource_group_name  = azurerm_resource_group.net.name
  virtual_network_name = azurerm_virtual_network.hub.name
  address_prefixes     = ["10.0.1.0/26"] # /27 minimum, /26 leaves headroom
}
```

### 3. Zone-redundant public IP（每個執行個體一個）

```hcl
resource "azurerm_public_ip" "vpn" {
  for_each            = toset(["pip-vgw-hub-1", "pip-vgw-hub-2"])
  name                = each.key
  location            = azurerm_resource_group.net.location
  resource_group_name = azurerm_resource_group.net.name
  sku                 = "Standard"
  allocation_method   = "Static"
  zones               = ["1", "2", "3"]
}
```

### 4. VPN Gateway（route-based、AZ SKU、active-active、BGP）

```hcl
resource "azurerm_virtual_network_gateway" "hub" {
  name                = "vgw-hub-eastasia"
  location            = azurerm_resource_group.net.location
  resource_group_name = azurerm_resource_group.net.name

  type          = "Vpn"
  vpn_type      = "RouteBased"
  sku           = "VpnGw2AZ"
  generation    = "Generation2"
  active_active = true
  bgp_enabled   = true

  bgp_settings {
    asn = 65515 # Azure default; keep it if you plan ExpressRoute coexistence
  }

  ip_configuration {
    name                          = "ipconfig1"
    public_ip_address_id          = azurerm_public_ip.vpn["pip-vgw-hub-1"].id
    private_ip_address_allocation = "Dynamic"
    subnet_id                     = azurerm_subnet.gateway.id
  }

  ip_configuration {
    name                          = "ipconfig2"
    public_ip_address_id          = azurerm_public_ip.vpn["pip-vgw-hub-2"].id
    private_ip_address_allocation = "Dynamic"
    subnet_id                     = azurerm_subnet.gateway.id
  }
}
```

建立 gateway 預計需要 45 分鐘或更長。如果設備需要 APIPA BGP，就在 `bgp_settings` 內為每個執行個體加上
自訂位址：

```hcl
  bgp_settings {
    asn = 65515
    peering_addresses {
      ip_configuration_name = "ipconfig1"
      apipa_addresses       = ["169.254.21.1"]
    }
    peering_addresses {
      ip_configuration_name = "ipconfig2"
      apipa_addresses       = ["169.254.22.1"]
    }
  }
```

### 5. Local network gateway

```hcl
resource "azurerm_local_network_gateway" "hk_office" {
  name                = "lng-hk-office"
  location            = azurerm_resource_group.net.location
  resource_group_name = azurerm_resource_group.net.name
  gateway_address     = "203.0.113.10" # device public IP (documentation range)

  # With BGP the on-premises prefixes are learned dynamically.
  # For static routing, list them here instead, e.g. ["10.200.0.0/16"].

  bgp_settings {
    asn                 = 65050
    bgp_peering_address = "10.200.255.1" # loopback on the device, not its public IP
  }
}
```

### 6. 連線與自訂 IPsec/IKE policy

```hcl
resource "azurerm_virtual_network_gateway_connection" "hk_office" {
  name                = "cn-hk-office"
  location            = azurerm_resource_group.net.location
  resource_group_name = azurerm_resource_group.net.name

  type                       = "IPsec"
  virtual_network_gateway_id = azurerm_virtual_network_gateway.hub.id
  local_network_gateway_id   = azurerm_local_network_gateway.hk_office.id
  shared_key                 = var.vpn_shared_key
  connection_protocol        = "IKEv2"
  bgp_enabled                = true
  dpd_timeout_seconds        = 45

  ipsec_policy {
    dh_group         = "DHGroup14"
    ike_encryption   = "AES256"
    ike_integrity    = "SHA256"
    ipsec_encryption = "GCMAES256"
    ipsec_integrity  = "GCMAES256" # must match the GCMAES encryption choice
    pfs_group        = "PFS2048"
    sa_lifetime      = 27000
    sa_datasize      = 102400000
  }
}
```

然後從 portal 下載設備設定腳本（或根據
[已驗證設備列表](https://learn.microsoft.com/en-us/azure/vpn-gateway/vpn-gateway-about-vpn-devices)
自行編寫），設定**兩條隧道**（每個 gateway public IP 一條）及**兩個 BGP neighbour**（gateway 的 BGP peer
IP，可在 `bgp_settings` 輸出或 portal 找到），並在隧道介面上 clamp TCP MSS。

### 7. 驗證

```bash
# Read-only checks
az network vpn-connection show -g rg-net-hub-eastasia -n cn-hk-office --query connectionStatus
az network vnet-gateway list-bgp-peer-status -g rg-net-hub-eastasia -n vgw-hub-eastasia -o table
az network vnet-gateway list-learned-routes -g rg-net-hub-eastasia -n vgw-hub-eastasia -o table
az network vnet-gateway list-advertised-routes -g rg-net-hub-eastasia -n vgw-hub-eastasia \
  --peer 10.200.255.1 -o table
```

## 配額與限制

| 項目 | 數值 | 備註 |
| --- | --- | --- |
| 每個 VNet 的 VPN gateway | 1 | 另可加一個 ExpressRoute gateway 共存 |
| 每個 gateway 的 S2S 隧道 | 30（VpnGw1AZ 至 VpnGw3AZ）、100（VpnGw4AZ、VpnGw5AZ）、10（Basic） | 超過 100 用 Virtual WAN |
| 總吞吐量 | 視乎 SKU，650 Mbps 至 10 Gbps | 基準，不是保證 |
| 單一隧道吞吐量 | 約 2.3 Gbps（觀察值，GCMAES256，最大的 SKU） | 根據 Microsoft 的 SKU 頁面 |
| GatewaySubnet 大小 | /27 或更大（只有 Basic 可用 /29） | 名稱必須是 `GatewaySubnet` |
| 自訂 APIPA BGP 範圍 | 169.254.21.0 至 169.254.22.255 | 每個執行個體各不相同 |
| DPD timeout | 預設 45 秒，9 至 3,600 秒 | 按連線設定 |
| IKE Main Mode SA lifetime | 28,800 秒 | 固定 |
| IPsec Quick Mode SA lifetime | 預設 27,000 秒（最少 300 秒）、102,400,000 KB | 自訂 policy 可更改 |
| 建議 TCP MSS clamp | 1,360 bytes（IPv4）、1,340 bytes（IPv6） | 路徑同時經過 ExpressRoute gateway 時用 1,250 |

## 成本備註

- 只要 gateway 存在，不論有沒有流量，都要按 **gateway SKU 每小時收費**，另加**出站數據傳輸**費用。見
  [VPN Gateway 價格頁面](https://azure.microsoft.com/en-us/pricing/details/vpn-gateway/)。
- 價格頁面顯示 gateway 價格已包括首 10 條 S2S 隧道（及首 128 個 P2S 連線）；額外的隧道及連線按小時收費。
- Active-active 的 gateway 價格與 active-standby 相同；你要為第二個（P2S 時還有第三個）Standard public
  IP 付費。
- AZ SKU 在 SKU 整合時已減價，所以沒有甚麼理由留在非 AZ SKU。
- Gateway 不適合每次測試都開一個：建立要 45 分鐘或更長，而且按小時收費。應該用 gateway transit 讓多個 spoke
  共用一個 hub gateway，而不是每個 VNet 一個 gateway。

## 安全最佳實踐

- 使用 **IKEv2** 加自訂 policy：AES256 或 GCMAES256、SHA256 或更好、DH group 14 或以上、啟用 PFS。除非
  舊設備逼你，否則避免 DES、3DES、MD5、SHA1 及 DH group 1 和 2。
- 每條連線產生**長的隨機 shared key**，存放在 Key Vault 或 pipeline 的 secret store，並定期輪換（兩邊同時）。
- 限制地端可以存取的範圍：gateway 延伸的是路由，不是信任。在 workload 子網用 NSG 過濾，或讓流量經過 hub
  內的 Azure Firewall（在 GatewaySubnet 用 UDR 指向 firewall，因為 GatewaySubnet 不支援 NSG）。
- 只宣告你打算分享的網段，並在設備上設定 BGP filter，避免任何一邊出錯時造成路由黑洞或被劫持。
- 用 Azure RBAC 限制誰可以修改 gateway 及連線，並透過 Activity Log 對寫入操作設定告警。

## 監控與疑難排解

### Metrics 與告警

有用的 platform metrics（名稱與 VPN Gateway 監控參考一致）：

| Metric | 告警條件 |
| --- | --- |
| `TunnelAverageBandwidth`、`AverageBandwidth` | 持續接近 SKU 基準 |
| `TunnelEgressBytes`、`TunnelIngressBytes` | 辦公時間內跌至零 |
| `TunnelEgressPacketDropCount`、`TunnelIngressPacketDropCount` | 任何持續非零的數值 |
| `TunnelEgressPacketDropTSMismatch`、`TunnelIngressPacketDropTSMismatch` | 非零：traffic selector 不吻合 |
| `BgpPeerStatus` | 任何 peer 的值為 0（peer down） |
| `BgpRoutesAdvertised`、`BgpRoutesLearned` | 路由數量突然改變 |
| `MmsaCount`、`QmsaCount` | 意外為零：IKE 或 IPsec SA 未建立 |

### 診斷日誌

把 gateway 的 diagnostic settings 送到 Log Analytics workspace。類別：
`GatewayDiagnosticLog`、`TunnelDiagnosticLog`、`RouteDiagnosticLog`、`IKEDiagnosticLog` 及
`P2SDiagnosticLog`。隧道斷線會以 `TunnelConnected` 及 `TunnelDisconnected` 事件出現，並附上執行個體
（`GatewayTenantWorker_IN_0` 或 `_IN_1`）：

```kusto
AzureDiagnostics
| where Category == "TunnelDiagnosticLog"
| project TimeGenerated, OperationName, remoteIP_s, instance_s, Resource, ResourceGroup
| sort by TimeGenerated asc
```

### Packet capture

VPN Gateway 支援在 **gateway** 或 **連線** 層級做 packet capture，可用 5-tuple filter 及 TCP flags（每次一個
filter）。在重新連線前後至少運行 600 秒，然後用指向 storage container 的 SAS URL 停止，再用 Wireshark 開啟
檔案。

```bash
az network vpn-connection packet-capture start -g rg-net-hub-eastasia -n cn-hk-office
az network vpn-connection packet-capture stop -g rg-net-hub-eastasia -n cn-hk-office \
  --sas-url "https://<storage-account>.blob.core.windows.net/<container>?<sas-token>"
```

Gateway 亦會在 `https://<gateway-public-ip>:8081/healthprobe` 回應 health probe（第二個 active-active IP
用 port 8083）；Basic gateway 不會回應。Gateway 不會回應發往其本地位址的 ICMP，所以不要用 ping gateway
作為健康檢查。

### 疑難排解表

| 症狀 | 可能原因 | 檢查甚麼 |
| --- | --- | --- |
| 隧道一直起不來 | Shared key 或 peer IP 不吻合 | 兩邊的 key、LNG `gateway_address`、設備 peer 是否設為兩個 gateway IP |
| Phase 1 失敗 | IKE 版本或 proposal 不吻合 | 兩邊都用 IKEv2；DH group、加密及完整性設定完全一致；`IKEDiagnosticLog` |
| Phase 2 失敗或 rekey 時斷流 | PFS 或 traffic selector 不吻合 | PFS group 一致；policy-based 設備用 `PolicyBasedTrafficSelectors`；TS mismatch metrics |
| 隧道已建立但沒有流量 | 路由 | VM NIC 的 effective routes、BGP learned 及 advertised routes、地端回程路由 |
| 只有一條隧道有流量 | 設備忽略了第二個執行個體 | 設備上兩條隧道及兩個 BGP session 都要設定 |
| 使用 APIPA 時 BGP 一直建立不了 | 設備在等 Azure 發起 | 讓設備發起 BGP；位址在 169.254.21.0 至 169.254.22.255 範圍內 |
| 大檔案傳輸卡住，小的正常 | MTU/MSS | 在設備上把 TCP MSS clamp 至 1,360 bytes（IPv4） |
| 經過 firewall 時隨機斷線 | 兩條隧道之間路由非對稱 | Firewall state sync，或用 BGP AS path prepending 偏好其中一條路徑 |
| 舊 gateway 拒絕修改 | 遷移推出後仍是非 AZ SKU | 遷移到 AZ SKU |
| 一切看來正常但仍然卡住 | Gateway 狀態 | 最後手段：逐個執行個體 reset gateway；隧道會短暫中斷 |

## 常見陷阱

| 陷阱 | 為何有問題 | 解決方法 |
| --- | --- | --- |
| GatewaySubnet 設為 /28 或 /29 | 不能用非 Basic SKU 及共存 | 最少 /27，建議 /26 |
| GatewaySubnet 上有 NSG 或 0.0.0.0/0 UDR | 不受支援，會令 gateway 失效 | 在 workload 子網或 firewall 過濾 |
| 地端 public IP 包含在 LNG 網段內 | 隧道流量繞回隧道 | 設備 public IP 不要放進 `address_space` |
| 與地端位址空間重疊 | 路由衝突，流量進入黑洞 | 預先規劃不重疊的位址範圍；NAT rule 只作最後手段 |
| 兩邊用相同 ASN 或保留 ASN | BGP 永遠起不來 | 地端用獨特的 private ASN，避開保留列表 |
| 為舊設備建立 policy-based gateway | 沒有 BGP、沒有 active-active、不能轉換 | 用 route-based gateway 加 policy-based traffic selectors |
| 只在一邊設定自訂 IPsec policy | 協商失敗或意外退回其他設定 | Gateway 連線及設備用同一套 policy |
| 把吞吐量基準當成每條隧道的數字 | 單一流量撞到每隧道上限 | 分散流量、用更大 SKU，或用 ExpressRoute |
| 為每個測試環境建立 gateway | 按小時收費，部署要 45 分鐘以上 | 用 gateway transit 共用一個 hub gateway |

## Production 檢查清單

- [ ] AZ SKU（`VpnGw2AZ` 或更大）的 route-based gateway，`Generation2`
- [ ] Zone-redundant Standard public IP，已啟用 active-active
- [ ] `GatewaySubnet` 為 /26（最少 /27），裏面沒有其他資源，沒有 NSG，沒有 0.0.0.0/0 UDR
- [ ] 已記錄 Azure 與地端不重疊的位址規劃
- [ ] BGP 使用獨特 ASN；只在設備需要時用 APIPA，並由設備發起 BGP
- [ ] IKEv2 加自訂 IPsec/IKE policy，兩邊一致
- [ ] Shared key 存放於 secret store，並有輪換計劃
- [ ] 設備已設定 TCP MSS clamping
- [ ] 已在維護時段內故意斷開其中一條隧道（或 reset 一個執行個體）測試兩條隧道
- [ ] 診斷日誌送到 Log Analytics，並對 `BgpPeerStatus`、隧道頻寬及丟包設定告警
- [ ] 非 AZ 或使用 Basic IP 的 gateway 已遷移
- [ ] Gateway、LNG 及連線由 Terraform 管理，盡可能不讓 shared key 留在 state 內

## 從 AWS 過來

| AWS 概念 | Azure 對應 | 值得知道的差異 |
| --- | --- | --- |
| Virtual private gateway 或 Transit Gateway VPN attachment | `GatewaySubnet` 內的 VPN Gateway（virtual network gateway） | 你要選擇並支付一個 SKU，部署要 45 分鐘以上 |
| Customer gateway | Local network gateway | LNG 亦帶有靜態路由用的地端網段 |
| 有兩條隧道的 VPN connection | 連線；active-active 時有兩條隧道 | Active-standby 預設只有一條隧道 |
| Tunnel options（IKE、DH group、DPD） | 連線上的 IPsec/IKE policy 及 DPD | 自訂 policy 必須與設備完全一致 |
| Inside tunnel CIDR（169.254.x.x/30） | 自訂 APIPA BGP 位址 | Azure 範圍是 169.254.21.0 至 169.254.22.255 |
| Direct Connect | ExpressRoute | VPN 與 ExpressRoute gateway 可在同一個 VNet 共存 |
| Client VPN | 同一個 gateway 上的 point-to-site | 同一個 gateway，獨立的位址池 |

## 參考資料

- [What is Azure VPN Gateway?](https://learn.microsoft.com/en-us/azure/vpn-gateway/vpn-gateway-about-vpngateways)
- [About gateway SKUs](https://learn.microsoft.com/en-us/azure/vpn-gateway/about-gateway-skus)
- [VPN Gateway SKU consolidation and migration](https://learn.microsoft.com/en-us/azure/vpn-gateway/gateway-sku-consolidation)
- [VPN Gateway configuration settings](https://learn.microsoft.com/en-us/azure/vpn-gateway/vpn-gateway-about-vpn-gateway-settings)
- [About active-active VPN gateways](https://learn.microsoft.com/en-us/azure/vpn-gateway/about-active-active-gateways)
- [About zone-redundant virtual network gateways](https://learn.microsoft.com/en-us/azure/vpn-gateway/about-zone-redundant-vnet-gateways)
- [Configure BGP for VPN Gateway](https://learn.microsoft.com/en-us/azure/vpn-gateway/bgp-howto)
- [Configure custom IPsec/IKE connection policies](https://learn.microsoft.com/en-us/azure/vpn-gateway/ipsec-ike-policy-howto)
- [About VPN devices and IPsec/IKE parameters](https://learn.microsoft.com/en-us/azure/vpn-gateway/vpn-gateway-about-vpn-devices)
- [Configure ExpressRoute and S2S coexisting connections](https://learn.microsoft.com/en-us/azure/expressroute/how-to-configure-coexisting-gateway-portal)
- [VPN Gateway monitoring data reference](https://learn.microsoft.com/en-us/azure/vpn-gateway/monitor-vpn-gateway-reference)
- [Troubleshoot VPN Gateway using diagnostic logs](https://learn.microsoft.com/en-us/azure/vpn-gateway/troubleshoot-vpn-with-azure-diagnostics)
- [Configure packet capture for VPN gateways](https://learn.microsoft.com/en-us/azure/vpn-gateway/packet-capture)
- [Troubleshoot: an S2S VPN connection can't connect](https://learn.microsoft.com/en-us/azure/vpn-gateway/vpn-gateway-troubleshoot-site-to-site-cannot-connect)
- [VPN Gateway FAQ](https://learn.microsoft.com/en-us/azure/vpn-gateway/vpn-gateway-vpn-faq)
- [Azure subscription and service limits](https://learn.microsoft.com/en-us/azure/azure-resource-manager/management/azure-subscription-service-limits)
- [Azure regions list](https://learn.microsoft.com/en-us/azure/reliability/regions-list)
- [VPN Gateway pricing](https://azure.microsoft.com/en-us/pricing/details/vpn-gateway/)
- [Terraform azurerm_virtual_network_gateway](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/virtual_network_gateway)
- [Terraform azurerm_virtual_network_gateway_connection](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/virtual_network_gateway_connection)
