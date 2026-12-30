---
sidebar_position: 1.5
description: Azure 網絡安全性群組 (NSG) 與應用程式安全性群組 (ASG) 如何過濾 VNet 流量，附 Azure 入口網站步驟、Terraform、Azure CLI、驗證工具、限制及常見陷阱。
author: ShigureDD
tags:
  - Azure
  - Networking
  - NSG
  - Terraform
keywords:
  - Azure network security group
  - NSG
  - application security group
  - ASG
  - service tag
  - effective security rules
  - IP flow verify
  - Azure 入口網站
last_update:
  date: 2026/12/30 GMT+8
  author: ShigureDD
---

# Azure 網絡安全性群組

網絡安全性群組 (NSG) 是一份有狀態的允許及拒絕規則清單，用於控制 Azure Virtual Network 內資源的進出流量。NSG 可以附加到子網絡、網絡介面 (NIC) 或兩者。應用程式安全性群組 (ASG) 是一組具名的 NIC，NSG 規則可以用 ASG 作為對象，而不用寫 IP 位址。

本頁比 [Azure Virtual Network](/docs/cloud/azure/networking/virtual-network) 的 NSG 一節更深入，涵蓋規則的評估方式、預設規則、service tag、ASG、Azure 入口網站逐步設定、Terraform、Azure CLI，以及如何證明某個封包是被哪條規則允許或拒絕。

## 何時使用

以下情況應使用 NSG：

- 需要在 VNet 內的子網絡、分層或 VM 之間允許或拒絕流量。
- 希望子網絡的入站流量只限來自負載平衡器、Bastion 或某個已知範圍。
- 希望用 service tag 把出站流量限制到特定 Azure 服務。

以下情況應考慮其他方案：

- 需要 FQDN 過濾、TLS 檢查或集中記錄所有出站流量。請使用 Azure Firewall 或網絡虛擬設備，NSG 只負責粗粒度分段。
- 需要在第 7 層保護 Web 應用程式。請使用 Application Gateway WAF 或 Front Door WAF。
- 需要應用程式團隊無法覆寫的防護規則。請使用 Azure Virtual Network Manager 的 security admin rule。

## 重點資料

| 項目 | 值 |
| --- | --- |
| 狀態 | 有狀態。已允許流量的回程流量不需要額外規則。 |
| 附加對象 | 子網絡、NIC 或兩者。 |
| 自訂規則優先順序 | 100 至 4096。數字越小越優先。第一條符合的規則即停止處理。 |
| 預設規則優先順序 | 65000、65001、65500。不能刪除，只能覆寫。 |
| 協定 | TCP、UDP、ICMP、ESP、AH 或 Any。入口網站不提供 ESP 和 AH，需使用 ARM 範本。 |
| 規則變更 | 只影響新連線。既有連線不會中斷。 |
| 費用 | NSG 和 ASG 免費。Flow logs 需要收費。 |
| NSG flow logs | 2027 年 9 月 30 日退役。請改用 VNet flow logs。 |

已於 2026 年 12 月對照官方文件核實。

## 評估方式

入站流量先由子網絡 NSG 檢查，再由 NIC NSG 檢查。出站流量先由 NIC NSG 檢查，再由子網絡 NSG 檢查。兩個 NSG 都存在時，兩者都必須允許該流量。同一子網絡內 VM 之間的流量也按相同次序處理。

如果你使用 Azure Virtual Network Manager，它的 security admin rule 會在任何 NSG 之前執行。「Allow」admin rule 會把流量交由 NSG 繼續處理。「Always allow」和「Deny」admin rule 會結束評估。

```mermaid
flowchart LR
    Src(("Source"))
    AVNM["AVNM security admin rules"]
    SubIn["Subnet NSG"]
    NicIn["NIC NSG"]
    VM["VM"]
    Src -->|"inbound"| AVNM --> SubIn --> NicIn --> VM
    VM -->|"outbound"| NicOut["NIC NSG"] --> SubOut["Subnet NSG"] --> AVNM2["AVNM security admin rules"] --> Dst(("Destination"))
```

其他評估要點：

- 入站規則看到的是私有 IP。Azure 會先把公用 IP 轉換為私有 IP，然後才執行 NSG。出站規則則在私有 IP 轉換為公用 IP 之前執行。規則應以私有 IP 撰寫。
- 子網絡和 NIC 都沒有 NSG 時，VM 的出站流量不受限制。來自互聯網、指向 Standard 公用 IP 的入站流量仍然會被封鎖，因為 Standard 公用 IP 預設是安全的。
- 指向 Azure 平台位址 `168.63.129.16` 和 `169.254.169.254` (DHCP、DNS、IMDS 及健康監控) 的流量預設不受 NSG 規則影響。如需刻意封鎖，請使用 `AzurePlatformDNS`、`AzurePlatformIMDS` 和 `AzurePlatformLKM` service tag。來自 `168.63.129.16` 的 Load Balancer 健康探測則不同。NSG 規則會評估這些探測，因此需要在任何寬鬆的拒絕規則之上允許 `AzureLoadBalancer`。
- 在隨用隨付、MSDN、免費試用及 CSP 訂用帳戶上，出站 TCP 埠 25 由平台封鎖，與 NSG 設定無關。Enterprise Dev/Test 訂用帳戶亦預設封鎖，但可申請解除。

## 預設規則

每個 NSG 一開始都有以下規則。

| 方向 | 名稱 | 優先順序 | 來源 | 目的地 | 存取 |
| --- | --- | --- | --- | --- | --- |
| 入站 | AllowVNetInBound | 65000 | VirtualNetwork | VirtualNetwork | 允許 |
| 入站 | AllowAzureLoadBalancerInBound | 65001 | AzureLoadBalancer | Any | 允許 |
| 入站 | DenyAllInbound | 65500 | Any | Any | 拒絕 |
| 出站 | AllowVnetOutBound | 65000 | VirtualNetwork | VirtualNetwork | 允許 |
| 出站 | AllowInternetOutBound | 65001 | Any | Internet | 允許 |
| 出站 | DenyAllOutBound | 65500 | Any | Any | 拒絕 |

這些規則中的協定 `Any` 指 TCP、UDP 和 ICMP。有兩點容易出錯：

- `AllowVNetInBound` 容許 VNet 內每部 VM、每個已 peering 的 VNet 以及每個已連接的內部部署範圍，存取其他每部 VM。要分隔各層，需要在 65000 之前加上自己的拒絕規則。
- `AllowInternetOutBound` 容許所有前往互聯網的出站流量。出站是否真的可行，還取決於 default outbound access、NAT Gateway 及路由。

## 規則屬性

| 屬性 | 說明 |
| --- | --- |
| 名稱 | 在 NSG 內唯一，最多 80 個字元。 |
| 優先順序 | 100 至 4096。同一方向的兩條規則不能使用相同優先順序。 |
| 來源及目的地 | Any、IP 位址、CIDR 區塊、service tag 或 ASG。 |
| 協定 | TCP、UDP、ICMP、ESP、AH 或 Any。 |
| 埠範圍 | 單一埠 (`443`)、範圍 (`10000-10005`) 或以逗號分隔的組合。 |
| 方向 | 入站或出站。 |
| 動作 | 允許或拒絕。 |

擴增規則 (augmented rule) 讓一條規則包含多個 IP 位址、範圍和埠。NSG 概覽文件指一條規則不能包含多個 service tag 或 ASG，但限制頁面列出每條規則的來源或目的地最多可有 10 個 ASG。兩份文件說法不一致，如要設計一條規則包含多個 ASG，請先測試。

優先順序之間請預留空位 (100、110、120)，日後插入規則時便不用重新編號。

## Service tag

Service tag 是由 Microsoft 管理的一組 IP 前綴。請用它取代寫死的 IP 清單。

| Tag | 意思 |
| --- | --- |
| `VirtualNetwork` | VNet 位址空間、已連接的內部部署範圍、已 peering 的 VNet、透過閘道連接的 VNet、主機虛擬 IP，以及使用者定義路由中的前綴。它可能包含預設路由，所以比看上去寬鬆。 |
| `AzureLoadBalancer` | Azure 基礎架構負載平衡器 `168.63.129.16`，用於健康探測。它不是你的負載平衡器所轉發的流量。 |
| `Internet` | VNet 以外、可在公共互聯網存取的位址，包括 Azure 擁有的公用 IP。 |
| `AzureCloud` | 所有 Azure 資料中心公用 IP。不包括 IPv6。 |
| `Storage`、`Sql` 等 | 個別服務的前綴。`Sql` 只限出站。 |
| `GatewayManager` | Azure VPN Gateway 和 Application Gateway 部署的管理流量。只限入站。 |

很多 tag 有區域版本，例如 `Storage.EastAsia` 或 `Storage.SoutheastAsia`。區域 tag 只容許該區域的該服務，比全域 tag 更嚴格。

## 應用程式安全性群組

ASG 讓你寫出「Web 伺服器可以經 1433 存取資料庫伺服器」這類規則，而不用維護 IP 清單。你把 NIC 加入 ASG，以該 ASG 為對象的規則便會套用到這些 NIC。

官方文件列出的限制：

- ASG 內所有 NIC 必須與第一個加入的 NIC 位於同一個 VNet。
- 規則同時以 ASG 作為來源及目的地時，兩個 ASG 的 NIC 必須位於同一個 VNet。
- 以 ASG 為對象的規則只套用到成員 NIC。每個 IP 設定最多可加入 20 個 ASG。
- 由於 `AllowVNetInBound` 容許 VNet 內所有流量，你需要為要保護的分層加上明確的拒絕規則，就像 Microsoft 範例中在優先順序 110 的允許規則之下，於 120 加上 `Deny-Database-All`。

## 子網絡還是 NIC

| 附加到 | 適用情況 | 注意 |
| --- | --- | --- |
| 子網絡 | 子網絡內所有資源共用一套政策。最容易審核。 | 規則套用到子網絡內所有 VM，包括新建的 VM。 |
| NIC | 某部 VM 需要不同規則。 | 容易被遺忘，較難看清全貌。 |
| 兩者 | 甚少需要。 | 兩者都必須允許。Microsoft 建議只選一個層級，因為規則可能互相衝突。 |

我的預設做法是每個子網絡一個 NSG，子網絡內的角色用 ASG 區分，不使用 NIC 層級的 NSG。

## Azure 入口網站逐步設定

以下步驟在東亞 (香港) 建立與下文 Terraform 相同的設計。東南亞 (新加坡) 做法相同。介面標籤取自參考資料中的 Microsoft Learn 教學。我沒有為本頁逐一點擊每個畫面，而且入口網站經常更新，實際畫面可能略有不同。

### 1. 建立 VNet 及子網絡

1. 在入口網站搜尋框輸入 **Virtual network**，然後選擇 **Virtual networks**。
2. 選擇 **+ Create**。
3. 在 **Basics** 分頁設定 **Subscription**、**Resource group** (`rg-network-eas`)、**Name** (`vnet-app-eas`) 及 **Region** (East Asia)。
4. 選擇 **Next** 前往 **Security** 分頁，再選擇 **Next** 前往 **IP Addresses** 分頁。
5. 把位址空間設為 `10.10.0.0/16`。選擇預設子網絡，在 **Edit subnet** 中把 **Name** 設為 `snet-app`、**Starting address** 設為 `10.10.1.0`、**Subnet size** 設為 `/24`。如入口網站顯示 **Private subnet**，請啟用它，然後選擇 **Save**。
6. 選擇 **Review + create**，然後選擇 **Create**。

### 2. 建立應用程式安全性群組

1. 搜尋 **Application security group**，然後選擇 **Application security groups**。
2. 選擇 **+ Create**。
3. 在 **Basics** 設定 **Resource group** (`rg-network-eas`)、**Name** (`asg-web`) 及 **Region** (East Asia)。
4. 選擇 **Review + create**，然後選擇 **Create**。
5. 以相同步驟建立 `asg-db`。

### 3. 建立 NSG

1. 搜尋 **Network security group**，然後選擇 **Network security groups**。不要選擇「(classic)」項目。
2. 選擇 **+ Create**。
3. 在 **Basics** 設定 **Resource group** (`rg-network-eas`)、**Name** (`nsg-snet-app`) 及 **Region** (East Asia)。
4. 選擇 **Review + create**。看到 **Validation passed** 後，選擇 **Create**。

### 4. 新增規則

1. 開啟 `nsg-snet-app`。在 **Settings** 下選擇 **Inbound security rules**，然後選擇 **+ Add**。
2. 填寫第一條規則，然後選擇 **Add**。

   | 欄位 | 值 |
   | --- | --- |
   | **Source** | **IP Addresses** |
   | **Source IP addresses/CIDR ranges** | `10.10.0.0/24` |
   | **Source port ranges** | `*` |
   | **Destination** | **Application security group** |
   | **Destination application security groups** | `asg-web` |
   | **Service** | Custom |
   | **Destination port ranges** | `443` |
   | **Protocol** | TCP |
   | **Action** | Allow |
   | **Priority** | `100` |
   | **Name** | `Allow-Https-From-Lb-To-Web` |

3. 以相同方式新增其餘入站規則。

   | 優先順序 | 名稱 | 來源 | 目的地 | 埠 | 動作 |
   | --- | --- | --- | --- | --- | --- |
   | 110 | Allow-Sql-From-Web-To-Db | ASG `asg-web` | ASG `asg-db` | 1433 | 允許 |
   | 120 | Allow-Admin-From-Bastion | `10.10.255.0/26` | `10.10.1.0/24` | 22, 3389 | 允許 |
   | 3900 | Allow-AzureLoadBalancer-Inbound | Service tag `AzureLoadBalancer` | Any | `*` | 允許 |
   | 4000 | Deny-VNet-Inbound | Service tag `VirtualNetwork` | Any | `*` | 拒絕 |

4. 在 **Settings** 下選擇 **Outbound security rules**，然後選擇 **+ Add**。把 **Source** 設為 **Service Tag** 並選 `VirtualNetwork`，**Destination** 設為 **Service Tag** 並選 `Storage.EastAsia`，埠 `443`，協定 TCP，優先順序 `100`，名稱 `Allow-Storage-EastAsia-Outbound`，然後選擇 **Add**。這條允許規則本身不會限制任何流量，因為預設的 `AllowInternetOutBound` 規則 (65001) 仍然容許所有出站流量。如要收緊出站流量，請另外以較低優先順序 (例如 `4000`) 新增一條拒絕 `Internet` service tag 的出站規則。

### 5. 把 NSG 關聯到子網絡

1. 在 `nsg-snet-app` 的 **Settings** 下選擇 **Subnets**，然後選擇 **+ Associate**。
2. 選擇 **Virtual network** `vnet-app-eas` 及 **Subnet** `snet-app`，然後選擇 **OK**。

日後如要移除，在該子網絡列開啟「...」選單，選擇 **Dissociate**，然後選擇 **Yes**。

如要把 NSG 附加到單一 NIC，請開啟該 NIC，選擇 **Network security group**，揀選 NSG (或選 **None** 移除)，然後選擇 **Save**。

### 6. 把 VM 加入 ASG

1. 開啟 VM。在 **Networking** 部分選擇 **Application security groups**。
2. 選擇 **Add application security groups**，揀選 `asg-web` (資料庫 VM 則選 `asg-db`)，然後選擇 **Add**。

在已有 NSG 的子網絡中建立 VM 時，請在 **Networking** 分頁把 **NIC network security group** 設為 **None**。選擇 **Basic** 或 **Advanced** 會在 NIC 上多加一個 NSG。

### 7. 驗證

- **Effective security rules。** 開啟 VM，前往 **Networking**，選擇網絡介面，然後在 **Help** 下選擇 **Effective security rules**。這裏顯示子網絡 NSG、NIC NSG、預設規則及 AVNM admin rule 的合併結果。VM 必須處於執行中狀態。結果可下載為 CSV。
- **IP flow verify。** 開啟 **Network Watcher**，選擇 **Network diagnostic tools**，然後選擇 **IP flow verify**。在 **Target resource** 揀選 VM 及 NIC，填寫 **Packet details** (協定、方向、本機埠、遠端 IP 位址及遠端埠)，然後選擇 **Verify IP flow**。結果會顯示 **Access allowed** 或 **Access denied** 以及規則名稱。

IP flow verify 需要 VM 所在區域有 Network Watcher，並且只測試 TCP 和 UDP。ICMP 或擴展集請使用 NSG diagnostics。

## Terraform

以下設定建基於 [Azure Virtual Network](/docs/cloud/azure/networking/virtual-network) 的 `providers.tf` 和 `network.tf`。下方的 `nsg.tf` 會取代該頁的 `nsg.tf`。兩者使用相同的資源位址，同時保留兩個檔案會產生重複資源。我已在 Terraform 1.16 及 azurerm 5.16.0 上以 `terraform validate` 檢查，但沒有 apply。任何 apply 之前，請先執行 `terraform plan` 並審閱結果。

不要把 `azurerm_network_security_group` 的內嵌 `security_rule` 區塊與獨立的 `azurerm_network_security_rule` 資源混合使用。Provider 文件警告兩者會互相衝突並覆寫對方。本頁使用獨立的規則資源。

```hcl title="nsg.tf (illustrative)"
resource "azurerm_application_security_group" "web" {
  name                = "asg-web"
  location            = azurerm_resource_group.net.location
  resource_group_name = azurerm_resource_group.net.name
}

resource "azurerm_application_security_group" "db" {
  name                = "asg-db"
  location            = azurerm_resource_group.net.location
  resource_group_name = azurerm_resource_group.net.name
}

resource "azurerm_network_security_group" "app" {
  name                = "nsg-snet-app"
  location            = azurerm_resource_group.net.location
  resource_group_name = azurerm_resource_group.net.name
}

# HTTPS from the Application Gateway subnet to web servers only
resource "azurerm_network_security_rule" "https_lb_to_web" {
  name                                       = "Allow-Https-From-Lb-To-Web"
  priority                                   = 100
  direction                                  = "Inbound"
  access                                     = "Allow"
  protocol                                   = "Tcp"
  source_port_range                          = "*"
  destination_port_range                     = "443"
  source_address_prefix                      = "10.10.0.0/24"
  destination_application_security_group_ids = [azurerm_application_security_group.web.id]
  resource_group_name                        = azurerm_resource_group.net.name
  network_security_group_name                = azurerm_network_security_group.app.name
}

# SQL from web servers to database servers only
resource "azurerm_network_security_rule" "sql_web_to_db" {
  name                                       = "Allow-Sql-From-Web-To-Db"
  priority                                   = 110
  direction                                  = "Inbound"
  access                                     = "Allow"
  protocol                                   = "Tcp"
  source_port_range                          = "*"
  destination_port_range                     = "1433"
  source_application_security_group_ids      = [azurerm_application_security_group.web.id]
  destination_application_security_group_ids = [azurerm_application_security_group.db.id]
  resource_group_name                        = azurerm_resource_group.net.name
  network_security_group_name                = azurerm_network_security_group.app.name
}

# SSH and RDP from the Bastion subnet (augmented rule with two ports)
resource "azurerm_network_security_rule" "admin_from_bastion" {
  name                        = "Allow-Admin-From-Bastion"
  priority                    = 120
  direction                   = "Inbound"
  access                      = "Allow"
  protocol                    = "Tcp"
  source_port_range           = "*"
  destination_port_ranges     = ["22", "3389"]
  source_address_prefix       = "10.10.255.0/26"
  destination_address_prefix  = "10.10.1.0/24"
  resource_group_name         = azurerm_resource_group.net.name
  network_security_group_name = azurerm_network_security_group.app.name
}

# Keep load balancer health probes working above the broad deny below
resource "azurerm_network_security_rule" "allow_lb_probe" {
  name                        = "Allow-AzureLoadBalancer-Inbound"
  priority                    = 3900
  direction                   = "Inbound"
  access                      = "Allow"
  protocol                    = "*"
  source_port_range           = "*"
  destination_port_range      = "*"
  source_address_prefix       = "AzureLoadBalancer"
  destination_address_prefix  = "*"
  resource_group_name         = azurerm_resource_group.net.name
  network_security_group_name = azurerm_network_security_group.app.name
}

# Override AllowVNetInBound (65000) so only the rules above let VNet traffic in
resource "azurerm_network_security_rule" "deny_vnet_inbound" {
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

# Regional service tag: Azure Storage in East Asia only
resource "azurerm_network_security_rule" "storage_out" {
  name                        = "Allow-Storage-EastAsia-Outbound"
  priority                    = 100
  direction                   = "Outbound"
  access                      = "Allow"
  protocol                    = "Tcp"
  source_port_range           = "*"
  destination_port_range      = "443"
  source_address_prefix       = "VirtualNetwork"
  destination_address_prefix  = "Storage.EastAsia"
  resource_group_name         = azurerm_resource_group.net.name
  network_security_group_name = azurerm_network_security_group.app.name
}

resource "azurerm_subnet_network_security_group_association" "app" {
  subnet_id                 = azurerm_subnet.app.id
  network_security_group_id = azurerm_network_security_group.app.id
}
```

每條規則需要恰好一種來源寫法 (`source_address_prefix`、`source_address_prefixes` 或 `source_application_security_group_ids`) 以及一種目的地寫法。ASG 成員資格在 NIC 上設定：

```hcl title="nic.tf (illustrative)"
resource "azurerm_network_interface" "web01" {
  name                = "nic-vm-web-01"
  location            = azurerm_resource_group.net.location
  resource_group_name = azurerm_resource_group.net.name

  ip_configuration {
    name                          = "ipconfig1"
    subnet_id                     = azurerm_subnet.app.id
    private_ip_address_allocation = "Dynamic"
  }
}

# Put the NIC in asg-web so rules that target asg-web apply to it
resource "azurerm_network_interface_application_security_group_association" "web01" {
  network_interface_id          = azurerm_network_interface.web01.id
  application_security_group_id = azurerm_application_security_group.web.id
}
```

## Azure CLI

以下指令依照 Microsoft Learn 範例撰寫。我沒有為本頁執行這些指令。

```bash
# Create the NSG and an ASG
az network nsg create \
  --resource-group rg-network-eas \
  --name nsg-snet-app

az network asg create \
  --resource-group rg-network-eas \
  --name asg-web \
  --location eastasia

# Allow HTTPS from the Application Gateway subnet to the asg-web group
az network nsg rule create \
  --resource-group rg-network-eas \
  --nsg-name nsg-snet-app \
  --name Allow-Https-From-Lb-To-Web \
  --access Allow \
  --protocol Tcp \
  --direction Inbound \
  --priority 100 \
  --source-address-prefix 10.10.0.0/24 \
  --source-port-range "*" \
  --destination-asgs "asg-web" \
  --destination-port-range 443

# Associate the NSG with the subnet
az network vnet subnet update \
  --resource-group rg-network-eas \
  --vnet-name vnet-app-eas \
  --name snet-app \
  --network-security-group nsg-snet-app

# Put a NIC in the ASG
az network nic ip-config update \
  --resource-group rg-network-eas \
  --nic-name nic-vm-web-01 \
  --name ipconfig1 \
  --application-security-groups asg-web

# Show the combined rules that apply to a NIC
az network nic list-effective-nsg \
  --resource-group rg-network-eas \
  --name nic-vm-web-01

# Test one flow: is HTTPS from the LB subnet allowed to the VM?
az network watcher test-ip-flow \
  --direction 'inbound' \
  --protocol 'TCP' \
  --local '10.10.1.4:443' \
  --remote '10.10.0.10:60000' \
  --vm 'vm-web-01' \
  --nic 'nic-vm-web-01' \
  --resource-group 'rg-network-eas' \
  --out 'table'
```

## Flow logs

- **NSG flow logs 將於 2027 年 9 月 30 日退役。** 現時已不能建立新的 NSG flow logs。退役後，NSG flow log 資源及其 traffic analytics 會被刪除，但已寫入儲存體的記錄會保留。
- 請改用 **VNet flow logs**。它記錄整個 VNet 的允許及拒絕流量，並可輸入 Traffic Analytics。設定方法見 [Azure Virtual Network](/docs/cloud/azure/networking/virtual-network)。

## 限制

每個訂用帳戶每個區域。

| 資源 | 限制 |
| --- | --- |
| 網絡安全性群組 | 5,000 |
| 每個 NSG 的規則 | 2,000 |
| NSG 來源或目的地的 IP 位址及範圍 | 各 6,000 |
| 應用程式安全性群組 | 3,000 |
| 每個 NIC 每個 IP 設定的 ASG | 20 |
| 單一規則作為來源或目的地的 ASG | 10 |
| 每個 ASG 的 IP 設定 | 4,000 |
| 單一 NSG 所有規則中的 ASG | 100 |

## 費用

NSG、ASG、規則及 service tag 均免費。VNet flow logs 按收集的 GB 收費，另加儲存體及選用的 Traffic Analytics 費用。

## 常見陷阱

| 陷阱 | 後果 | 解決方法 |
| --- | --- | --- |
| 以為 `AllowVNetInBound` 只限「這個 VNet」 | 已 peering 的 VNet 及內部部署可以存取每部 VM | 在你的允許規則之下加上針對 `VirtualNetwork` 的拒絕規則 |
| 寬鬆的拒絕規則但沒有允許探測 | 負載平衡器健康探測失敗，後端變為不健康 | 在拒絕規則之上允許 `AzureLoadBalancer` |
| 子網絡和 NIC 都有 NSG | 流量需要兩邊都允許，漏了一條規則便會被封鎖 | 使用子網絡 NSG 加 ASG，不使用 NIC NSG |
| 建立 VM 時選了 **Basic** NIC NSG | NIC 上多了一個 NSG | 子網絡已有 NSG 時選 **None** |
| 規則以公用 IP 撰寫 | 入站規則永遠不會符合 | NSG 看到的是私有 IP；請用私有 IP 或 service tag |
| Terraform 同時使用內嵌 `security_rule` 和規則資源 | 規則互相覆寫 | 只用一種寫法 |
| 移除規則以切斷工作階段 | 既有連線繼續運作，只有新連線被封鎖 | 同時在 VM 上結束已開啟的工作階段 |
| 以為 NSG 會封鎖 DNS 或 IMDS | `168.63.129.16` 和 `169.254.169.254` 預設繞過 NSG | 使用 `AzurePlatform*` service tag |
| ASG 包含來自兩個 VNet 的 NIC | Azure 不容許 | 每個 VNet 使用各自的 ASG |

## 生產環境檢查清單

- [ ] 每個支援 NSG 的子網絡都有一個 NSG，並以 Terraform 管理。
- [ ] 以 ASG 區分角色 (web、app、db)，不用 IP 清單。
- [ ] 在允許規則之下設有針對 `VirtualNetwork` 入站的明確拒絕規則，並在其上允許 `AzureLoadBalancer`。
- [ ] 不容許來自 `Internet` 的入站 SSH 或 RDP。管理存取經 [Azure Bastion](/docs/cloud/azure/networking/azure-bastion)。
- [ ] 在重要位置以區域 service tag 限制出站流量。
- [ ] 已啟用 VNet flow logs，並在 2027 年 9 月 30 日前完成 NSG flow logs 遷移。
- [ ] Azure Policy 拒絕沒有 NSG 的子網絡。
- [ ] 結束工單前，以 effective security rules 及 IP flow verify 檢查變更。

## 從 AWS 過來

| AWS | Azure | 值得留意的差異 |
| --- | --- | --- |
| Security group | NIC 上的 NSG，或 NSG 加 ASG | NSG 有優先順序及明確的拒絕規則。AWS security group 只有允許規則。 |
| 引用另一個 security group 的 security group | 以 ASG 作為來源或目的地 | ASG 只限一個 VNet。 |
| Network ACL | 子網絡上的 NSG | NACL 是無狀態的，需要回程規則。NSG 是有狀態的。 |
| Prefix list | Service tag | Service tag 由 Microsoft 管理，不能編輯。 |
| Reachability Analyzer | IP flow verify、effective security rules | IP flow verify 針對單一 NIC 以 NSG 規則檢查單一封包。 |
| VPC Flow Logs | VNet flow logs | 寫入儲存體帳戶；以 Traffic Analytics 查詢。 |

## 參考資料

- [Network security groups overview](https://learn.microsoft.com/en-us/azure/virtual-network/network-security-groups-overview)
- [How network security groups filter network traffic](https://learn.microsoft.com/en-us/azure/virtual-network/network-security-group-how-it-works)
- [Application security groups](https://learn.microsoft.com/en-us/azure/virtual-network/application-security-groups)
- [Virtual network service tags](https://learn.microsoft.com/en-us/azure/virtual-network/service-tags-overview)
- [Create, change, or delete a network security group](https://learn.microsoft.com/en-us/azure/virtual-network/manage-network-security-group)
- [Tutorial: Filter network traffic with a network security group](https://learn.microsoft.com/en-us/azure/virtual-network/tutorial-filter-network-traffic)
- [Create, change, or delete a network interface](https://learn.microsoft.com/en-us/azure/virtual-network/virtual-network-network-interface)
- [IP flow verify overview](https://learn.microsoft.com/en-us/azure/network-watcher/ip-flow-verify-overview)
- [Effective security rules overview](https://learn.microsoft.com/en-us/azure/network-watcher/effective-security-rules-overview)
- [NSG flow logs overview and retirement](https://learn.microsoft.com/en-us/azure/network-watcher/nsg-flow-logs-overview)
- [Virtual network flow logs](https://learn.microsoft.com/en-us/azure/network-watcher/vnet-flow-logs-overview)
- [Azure Load Balancer health probes](https://learn.microsoft.com/en-us/azure/load-balancer/load-balancer-custom-probe-overview)
- [Azure subscription and service limits: networking](https://learn.microsoft.com/en-us/azure/azure-resource-manager/management/azure-subscription-service-limits)
- [Terraform azurerm_network_security_group](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/network_security_group)
- [Terraform azurerm_network_security_rule](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/network_security_rule)
