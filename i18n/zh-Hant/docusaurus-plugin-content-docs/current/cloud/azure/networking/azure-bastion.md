---
sidebar_position: 4
description: 如何透過 Azure Bastion 讓管理員以 SSH 和 RDP 存取沒有公用 IP 的 Azure VM，涵蓋 SKU、子網絡與 NSG 規則、native client、Terraform 及已核實的限制。
author: ShigureDD
tags:
  - Azure
  - Networking
  - Bastion
  - Security
  - Terraform
keywords:
  - Azure Bastion
  - AzureBastionSubnet
  - Bastion SKU
  - Bastion Developer
  - Bastion Premium
  - native client
  - az network bastion ssh
  - session recording
  - private-only Bastion
  - 跳板機
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# Azure Bastion

Azure Bastion 是一個託管的跳板主機 (jump host)。你把它部署到 VNet 中，管理員便可透過連接埠 443 上的 TLS，在 Azure portal 或用自己的 SSH 和 RDP 用戶端開啟到 VM 的 SSH 或 RDP 工作階段。VM 不需要公用 IP，你也永遠不用向互聯網開放連接埠 22 或 3389。

本頁涵蓋 SKU 選擇、`AzureBastionSubnet` 與 NSG 規則、連接已 peering 的 VNet 中的 VM、native client，以及 Terraform 設定。VNet 基礎見 [Azure Virtual Network](/docs/cloud/azure/networking/virtual-network)，Bastion 通常所在的 hub 見 [Hub and spoke 網絡](/docs/cloud/azure/networking/hub-spoke-network)。

## 何時使用

以下情況應使用 Azure Bastion：

- 管理員需要以互動方式 SSH 或 RDP 到沒有公用 IP 的 VM。
- 你想淘汰自行管理的跳板機 VM，以及隨之而來的修補、加固和公用 IP。
- 你需要審計記錄，知道誰連接過哪部 VM，並可選擇錄製工作階段 (Premium)。
- 管理員從互聯網工作，而你不想讓每個人都透過 VPN 存取整個網絡。

以下情況可考慮其他方案：

- 管理員已透過 [站對站 VPN](/docs/cloud/azure/networking/vpn-gateway-site-to-site) 或 ExpressRoute 連到 Azure，可以直接連接私有 IP。Bastion 仍可提供審計，但已不是唯一路徑。
- 你只是偶爾需要存取少數 VM。Defender for Cloud just-in-time (JIT) VM 存取會在限定時間內只對一個來源 IP 開放連接埠，無需 Bastion 主機 (需要 Defender for Servers Plan 2)。
- 你只需要執行指令，而不需要 shell。VM 上的 Run Command 或組態管理工具可能已經足夠。
- 該 VM 是開發或測試用機。免費的 Developer SKU 可能已經夠用。

## 重點資料

| 項目 | 數值 |
| --- | --- |
| SKU | Developer、Basic、Standard、Premium。只能升級，不能降級。 |
| 專用子網絡 | 名稱必須是 `AzureBastionSubnet`，`/26` 或更大，子網絡內不能有其他資源 |
| 公用 IP | Standard SKU，靜態配置 (Developer 和 private-only Premium 不需要) |
| 用戶端存取 | 以連接埠 443 上的 TLS 連到 Bastion 主機；Bastion 以 22 或 3389 連接 VM (Standard 或以上可用自訂連接埠) |
| 擴展 | Basic 固定 2 個執行個體；Standard 和 Premium 可由 2 個擴展至 50 個執行個體 |
| 已 peering 的 VNet | Basic、Standard 和 Premium 可連接已 peering VNet 中的 VM；Developer 不可以 |
| 部署時間 | 專用 SKU 約 10 分鐘；Developer 數秒內即可使用 |
| 可用區 | Basic、Standard 和 Premium 的可用區支援（zonal 或 zone-redundant）仍屬預覽；撰寫時支援區域清單包括 East Asia，但不包括 Southeast Asia，而且部署後不能更改可用區設定 |
| 計費 | 付費 SKU 由部署一刻起按小時計費，另加出站資料傳輸；Developer 免費 |

已於 2026 年 12 月對照官方文件核實。

## 架構

常見模式是在 hub VNet 部署一個 Bastion 主機，服務 hub 及每個已 peering spoke 中的 VM：

```mermaid
flowchart LR
    Admin(["Admin browser or native client"])
    PIP["Standard public IP"]
    subgraph Hub["vnet-hub-eas 10.0.0.0/16"]
        Bastion["Azure Bastion Standard<br/>AzureBastionSubnet 10.0.255.0/26"]
        HubVM["snet-mgmt VM 10.0.1.4"]
    end
    subgraph Spoke["vnet-app-eas 10.10.0.0/16 (peered)"]
        AppVM["snet-app VM 10.10.1.4"]
    end
    OnPrem(["On-premises admins"])
    Admin -->|"HTTPS 443"| PIP --> Bastion
    Bastion -->|"SSH 22 / RDP 3389"| HubVM
    Bastion -->|"SSH 22 / RDP 3389 over peering"| AppVM
    OnPrem -.->|"VPN or ExpressRoute, private-only Premium"| Bastion
```

虛線路徑是 Premium 的 private-only 選項：沒有公用 IP，管理員透過 [站對站 VPN](/docs/cloud/azure/networking/vpn-gateway-site-to-site) 或 ExpressRoute 連到 Bastion 主機的私有 IP。

## 選擇 SKU

| 功能 | Developer | Basic | Standard | Premium |
| --- | --- | --- | --- | --- |
| 價格 | 免費 | 按小時 | 按小時 | 按小時 |
| 專用主機、`AzureBastionSubnet` 和公用 IP | 否 (共用基礎設施) | 是 | 是 | 是 |
| 同時連線 | 一次一部 VM | 是 | 是 | 是 |
| 已 peering VNet 中的 VM | 否 | 是 | 是 | 是 |
| 主機擴展 | 否 | 固定 2 個執行個體 | 2 至 50 個執行個體 | 2 至 50 個執行個體 |
| Native client (你自己的 SSH 或 RDP 用戶端) | 否 | 否 | 是 | 是 |
| 以 IP 位址連接 (內部部署或非 Azure 目標) | 否 | 否 | 是 | 是 |
| VM 上的自訂入站連接埠 | 否 | 否 | 是 | 是 |
| Shareable link | 否 | 否 | 是 | 是 |
| 檔案上載及下載 (native client) | 否 | 否 | 是 | 是 |
| 停用複製和貼上 | 否 | 否 | 是 | 是 |
| Session recording | 否 | 否 | 否 | 是 |
| Private-only 部署 | 否 | 否 | 否 | 是 |

我的選擇方式：

- **Developer** 用於單一 VNet 內的個人開發和測試 VM。它不需要子網絡或公用 IP，並且在 East Asia 和 Southeast Asia 均有提供。
- **Standard** 作為共用環境的預設選擇。單是 native client 已經值得：管理員可沿用自己的終端機、透過 native client 傳輸檔案，以及使用 Entra ID 登入。
- **Premium** 用於必須錄製工作階段或不能暴露任何公用端點的情況。Microsoft 建議生產工作負載使用 Premium。
- **Basic** 只在成本比 native client 更重要時使用。之後由 Basic 升級到 Standard 可以原地進行。

Microsoft 列明 Kerberos 驗證和儲存在 Key Vault 的 SSH 金鑰適用於所有 SKU，但 Terraform provider 的文件註明 `kerberos_enabled` 只適用於 Standard 和 Premium。依賴此功能前，請先在你的 SKU 上測試。

## 子網絡與 NSG 要求

### AzureBastionSubnet

- 名稱必須剛好是 `AzureBastionSubnet`，前綴為 `/26` 或更大。2021 年 11 月 2 日之前部署在 `/27` 上的主機仍可繼續運作，但 Microsoft 建議把子網絡擴大到 `/26`，以免限制主機擴展。
- 子網絡內不要放置任何其他資源。
- Bastion 主機必須與存放該子網絡的 VNet 位於同一資源群組。
- `AzureBastionSubnet` **不支援 user-defined route**。指向防火牆或內部部署的強制通道 (forced tunneling) `0.0.0.0/0` 路由會令 Bastion 失效。
- 不要把名稱剛好是 `management.azure.com`、`blob.core.windows.net`、`core.windows.net`、`vaultcore.windows.net`、`vault.azure.net` 或 `azure.com` 的 private DNS zone 連結到 Bastion 所在的 VNet。`privatelink.blob.core.windows.net` 這類 zone 則沒有問題。
- 如果要把 VNet 移到另一個資源群組，必須先刪除 Bastion 主機。

### NSG 規則

`AzureBastionSubnet` 上的 NSG 是選用的，但如果加上，就必須包含以下所有規則，否則主機會停止運作或無法更新：

| Direction | Name | Source | Destination | Ports |
| --- | --- | --- | --- | --- |
| Inbound | AllowHttpsInbound | Internet (或你的管理員範圍) | Any | 443 |
| Inbound | AllowGatewayManagerInbound | GatewayManager | Any | 443 |
| Inbound | AllowAzureLoadBalancerInbound | AzureLoadBalancer | Any | 443 |
| Inbound | AllowBastionHostCommunication | VirtualNetwork | VirtualNetwork | 8080, 5701 |
| Outbound | AllowSshRdpOutbound | Any | VirtualNetwork | 22, 3389 |
| Outbound | AllowAzureCloudOutbound | Any | AzureCloud | 443 |
| Outbound | AllowBastionCommunication | VirtualNetwork | VirtualNetwork | 8080, 5701 |
| Outbound | AllowHttpOutbound | Any | Internet | 80 |

在目標 VM 子網絡上，只允許來自 `AzureBastionSubnet` 前綴的 22 和 3389 (或你的自訂連接埠) 入站。若是 private-only Premium 部署，請允許你的管理員來源範圍以 443 入站到 `AzureBastionSubnet`。

### 已 peering 的 VNet 與權限

- 一個 Bastion 主機可連接其所在 VNet 及直接 peering 的 VNet 中的 VM，無論同區域或跨區域，亦可跨同一 Entra 租用戶內的訂用帳戶。它不能跨租用戶運作。
- 使用者要連線，需要在 VM、VM 的 NIC (包括其私有 IP)、Bastion 主機，以及 (如 VM 位於已 peering 的 VNet) 目標 VNet 上擁有 **Reader** 角色。登入作業系統是另一項權限。
- Bastion 不支援部署在 Virtual WAN hub 內。請部署在 spoke VNet，並以 IP-based connection 連接其他 VNet。

## Native client 與 Entra ID 登入

使用 Standard 或 Premium 並啟用 **native client support** (Terraform 中的 `tunneling_enabled`) 後，管理員可在自己的電腦上以 Azure CLI 2.32 或以上版本及 `bastion` extension 連線。

```bash
az extension add --name bastion

# SSH to a Linux VM with an SSH key
az network bastion ssh \
  --name bas-hub-eas \
  --resource-group rg-hub-eas \
  --target-resource-id /subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg-app-eas/providers/Microsoft.Compute/virtualMachines/vm-app-01 \
  --auth-type ssh-key \
  --username azureuser \
  --ssh-key ~/.ssh/id_ed25519

# SSH with Microsoft Entra ID (VM needs the AADSSHLoginForLinux extension)
az network bastion ssh \
  --name bas-hub-eas \
  --resource-group rg-hub-eas \
  --target-resource-id /subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg-app-eas/providers/Microsoft.Compute/virtualMachines/vm-app-01 \
  --auth-type AAD

# RDP from a Windows client (opens mstsc)
az network bastion rdp \
  --name bas-hub-eas \
  --resource-group rg-hub-eas \
  --target-resource-id /subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg-app-eas/providers/Microsoft.Compute/virtualMachines/vm-win-01

# Open a local tunnel (for scp, VS Code Remote SSH or any TCP client)
az network bastion tunnel \
  --name bas-hub-eas \
  --resource-group rg-hub-eas \
  --target-resource-id /subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg-app-eas/providers/Microsoft.Compute/virtualMachines/vm-app-01 \
  --resource-port 22 \
  --port 2222
```

注意事項：

- 啟用 IP-based connection 後，可用 `--target-ip-address 10.10.1.4` 代替 `--target-resource-id`。IP-based connection 不支援 Entra ID 驗證和自訂連接埠。
- 從 Windows 用戶端以 `az network bastion ssh` 連到 Windows VM 並不支援；請改用 `tunnel` 配合你的 SSH 用戶端。
- Entra ID 登入在 native client 上支援 SSH 和 RDP，但在 portal 上只支援 SSH。Linux VM 需要 `AADSSHLoginForLinux` extension 及最少 1 GB 記憶體；使用者需要 **Virtual Machine Administrator Login** 或 **Virtual Machine User Login** 角色。
- 即使在已啟用 session recording 的 Premium 上，native client 工作階段亦不會被錄製。

## 以 Terraform 逐步設定

此範例在 East Asia 的既有 hub VNet 中加入一個 Standard Bastion 主機，包括所需的 NSG 並啟用 native client。內容僅作示範 (illustrative)：請檢查名稱和位址範圍，並在任何 apply 之前先執行 `terraform plan`。

### 1. Provider 與既有 hub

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
  ]

  features {}
}

variable "subscription_id" {
  type = string
}

data "azurerm_resource_group" "hub" {
  name = "rg-hub-eas"
}

data "azurerm_virtual_network" "hub" {
  name                = "vnet-hub-eas"
  resource_group_name = data.azurerm_resource_group.hub.name
}
```

### 2. 子網絡與公用 IP

```hcl title="bastion-network.tf (illustrative)"
resource "azurerm_subnet" "bastion" {
  name                 = "AzureBastionSubnet" # exact name required
  resource_group_name  = data.azurerm_resource_group.hub.name
  virtual_network_name = data.azurerm_virtual_network.hub.name
  address_prefixes     = ["10.0.255.0/26"] # /26 or larger
}

resource "azurerm_public_ip" "bastion" {
  name                = "pip-bas-hub-eas"
  location            = data.azurerm_resource_group.hub.location
  resource_group_name = data.azurerm_resource_group.hub.name
  allocation_method   = "Static"
  sku                 = "Standard"
}
```

### 3. 包含所需規則的 NSG

```hcl title="bastion-nsg.tf (illustrative)"
resource "azurerm_network_security_group" "bastion" {
  name                = "nsg-AzureBastionSubnet"
  location            = data.azurerm_resource_group.hub.location
  resource_group_name = data.azurerm_resource_group.hub.name

  # Inbound
  security_rule {
    name                       = "AllowHttpsInbound"
    priority                   = 120
    direction                  = "Inbound"
    access                     = "Allow"
    protocol                   = "Tcp"
    source_port_range          = "*"
    destination_port_range     = "443"
    source_address_prefix      = "Internet" # narrow to admin ranges if you can
    destination_address_prefix = "*"
  }

  security_rule {
    name                       = "AllowGatewayManagerInbound"
    priority                   = 130
    direction                  = "Inbound"
    access                     = "Allow"
    protocol                   = "Tcp"
    source_port_range          = "*"
    destination_port_range     = "443"
    source_address_prefix      = "GatewayManager"
    destination_address_prefix = "*"
  }

  security_rule {
    name                       = "AllowAzureLoadBalancerInbound"
    priority                   = 140
    direction                  = "Inbound"
    access                     = "Allow"
    protocol                   = "Tcp"
    source_port_range          = "*"
    destination_port_range     = "443"
    source_address_prefix      = "AzureLoadBalancer"
    destination_address_prefix = "*"
  }

  security_rule {
    name                       = "AllowBastionHostCommunication"
    priority                   = 150
    direction                  = "Inbound"
    access                     = "Allow"
    protocol                   = "*"
    source_port_range          = "*"
    destination_port_ranges    = ["8080", "5701"]
    source_address_prefix      = "VirtualNetwork"
    destination_address_prefix = "VirtualNetwork"
  }

  # Outbound
  security_rule {
    name                       = "AllowSshRdpOutbound"
    priority                   = 100
    direction                  = "Outbound"
    access                     = "Allow"
    protocol                   = "*"
    source_port_range          = "*"
    destination_port_ranges    = ["22", "3389"]
    source_address_prefix      = "*"
    destination_address_prefix = "VirtualNetwork"
  }

  security_rule {
    name                       = "AllowAzureCloudOutbound"
    priority                   = 110
    direction                  = "Outbound"
    access                     = "Allow"
    protocol                   = "Tcp"
    source_port_range          = "*"
    destination_port_range     = "443"
    source_address_prefix      = "*"
    destination_address_prefix = "AzureCloud"
  }

  security_rule {
    name                       = "AllowBastionCommunication"
    priority                   = 120
    direction                  = "Outbound"
    access                     = "Allow"
    protocol                   = "*"
    source_port_range          = "*"
    destination_port_ranges    = ["8080", "5701"]
    source_address_prefix      = "VirtualNetwork"
    destination_address_prefix = "VirtualNetwork"
  }

  security_rule {
    name                       = "AllowHttpOutbound"
    priority                   = 130
    direction                  = "Outbound"
    access                     = "Allow"
    protocol                   = "*"
    source_port_range          = "*"
    destination_port_range     = "80"
    source_address_prefix      = "*"
    destination_address_prefix = "Internet"
  }
}

resource "azurerm_subnet_network_security_group_association" "bastion" {
  subnet_id                 = azurerm_subnet.bastion.id
  network_security_group_id = azurerm_network_security_group.bastion.id
}
```

### 4. Bastion 主機

```hcl title="bastion.tf (illustrative)"
resource "azurerm_bastion_host" "hub" {
  name                = "bas-hub-eas"
  location            = data.azurerm_resource_group.hub.location
  resource_group_name = data.azurerm_resource_group.hub.name
  sku                 = "Standard"
  scale_units         = 2 # 2 to 50 on Standard and Premium

  tunneling_enabled  = true # native client support
  ip_connect_enabled = true # connect by private IP
  file_copy_enabled  = true # file upload and download through the native client
  copy_paste_enabled = true

  ip_configuration {
    name                 = "ipconfig"
    subnet_id            = azurerm_subnet.bastion.id
    public_ip_address_id = azurerm_public_ip.bastion.id
  }

  # For Premium: sku = "Premium" and session_recording_enabled = true.
  # Private-only deployment is chosen at creation time and cannot be added
  # to an existing host. The provider exports private_only_enabled so you
  # can check it after deployment.

  depends_on = [azurerm_subnet_network_security_group_association.bastion]
}
```

### Azure CLI 對應指令

以下是可安全地對既有部署執行的唯讀檢查：

```bash
# Show SKU, scale units and enabled features
az network bastion show \
  --name bas-hub-eas \
  --resource-group rg-hub-eas \
  --query "{sku:sku.name, scaleUnits:scaleUnits, tunneling:enableTunneling, ipConnect:enableIpConnect}"

# Confirm the subnet prefix and that no route table is attached
az network vnet subnet show \
  --resource-group rg-hub-eas \
  --vnet-name vnet-hub-eas \
  --name AzureBastionSubnet \
  --query "{prefix:addressPrefix, routeTable:routeTable.id, nsg:networkSecurityGroup.id}"
```

## 配額與限制

| 項目 | 數值 |
| --- | --- |
| `AzureBastionSubnet` 大小 | `/26` 或更大 |
| 每個主機的執行個體 | Basic：2 個 (固定)。Standard 和 Premium：2 至 50 個。 |
| 每個執行個體的同時工作階段 (Microsoft 測試工作負載) | 輕量：25，中等：20，重度：2 |
| Developer SKU | 一次只能連接一部 VM；只限同一 VNet |
| 最高螢幕解像度 (portal RDP) | 1920 x 1080 |

每個執行個體可承載的工作階段數目很視乎使用者的操作；重度工作階段 (例如經 RDP 播放影片) 所用的容量遠多於一個 SSH shell。請留意工作階段指標，在使用者觸及上限前擴展。

## 費用注意事項

- Developer 免費。
- Basic、Standard 和 Premium 按小時計費，費用取決於 SKU 和執行個體 (scale unit) 數目。由主機部署一刻起開始計費，無論有沒有人連線。
- 出站資料傳輸在每月首 5 GB 之後收費。
- 在 hub 共用一個 Bastion 主機通常比每個 spoke 各一個便宜。只有在需要嚴格隔離或跨租用戶時，才值得每個 VNet 各部署一個。
- 在非生產環境於工作時間以外刪除 Bastion 主機可以省錢，但重新部署約需 10 分鐘。
- 你所在區域的最新價格見 [Azure Bastion pricing](https://azure.microsoft.com/en-us/pricing/details/azure-bastion/)。

## 安全最佳實踐

- 移除 VM 上的公用 IP，並拒絕除 `AzureBastionSubnet` 以外所有來源的 22 和 3389 入站。
- 盡可能把 `AllowHttpsInbound` 的來源由 `Internet` 收窄到你的管理員出站範圍。
- 只向有需要的管理員群組授予 Bastion 和 VM 的 Reader 角色，並使用 Entra ID 登入配合 VM 登入角色，而不是共用本機帳戶。
- 對受規管系統的特權存取使用 Premium session recording，並把錄影儲存在啟用不可變性 (immutability) 及限制存取的儲存體帳戶。
- 除非有需要，否則關閉複製和貼上、檔案傳輸及 shareable link (Standard 或以上)。
- 如果 VM 還有其他存取路徑，可配合 Defender for Cloud JIT 使用。
- 當所有管理員都已透過 VPN 或 ExpressRoute 連到 Azure 時，可考慮 private-only Premium。

## 監控與疑難排解

- 把 `BastionAuditLogs` 診斷記錄類別傳送到 Log Analytics 工作區。記錄會寫入 `MicrosoftAzureBastionAuditLogs` 資料表，顯示誰從哪裏連接到哪個目標，以及連接了多久。
- 按主機追蹤 **Session Count** 指標，以規劃 scale unit。
- 如果網絡變更後連線失敗，先檢查 `AzureBastionSubnet` 是否附加了路由表、是否缺少上表中的 NSG 規則，以及是否新連結了名稱受限的 private DNS zone。
- 已 peering 的 VM 出現「Target not reachable」，通常是缺少 peering、使用者沒有已 peering VNet 的 Reader 角色，或 VM 子網絡的 NSG 封鎖了 Bastion 子網絡範圍。
- 遇到 native client 錯誤時，請更新 Azure CLI 和 `bastion` extension，並確認主機已啟用 native client support。

## 常見陷阱

| 陷阱 | 會發生甚麼 | 解決方法 |
| --- | --- | --- |
| 子網絡名稱不是 `AzureBastionSubnet` | 部署失敗 | 使用準確名稱 |
| 子網絡小於 `/26` | 部署失敗或擴展受阻 | 使用 `/26` 或更大 |
| `AzureBastionSubnet` 上有 `0.0.0.0/0` 路由表 | Bastion 停止運作 | 不要在 Bastion 子網絡附加 UDR |
| NSG 缺少 GatewayManager 或 AzureCloud 規則 | 主機無法被管理或更新 | 加入全部八條所需規則 |
| 在 hub 使用 Developer SKU | 無法連接已 peering 的 VNet | 使用 Basic 或以上 |
| Basic SKU 而管理員期望使用 `az network bastion ssh` | 沒有 native client | 升級到 Standard (原地升級) |
| 使用者只有 VM 的 Reader 角色 | 連線失敗 | 同時授予 NIC、Bastion 主機和已 peering VNet 的 Reader 角色 |
| 把 Bastion 放在 Virtual WAN hub | 不支援 | 部署在 spoke VNet 並使用 IP-based connection |
| 期望 native client 工作階段會被錄製 | 只有 portal 工作階段會被錄製 | 受錄製要求的系統強制使用 portal 存取 |

## 生產環境檢查清單

- [ ] 經過考慮後選擇 SKU (共用環境用 Standard 或 Premium)。
- [ ] `AzureBastionSubnet` 為 `/26` 或更大，且沒有路由表。
- [ ] Bastion 子網絡的 NSG 包含所有所需規則；VM 子網絡只允許來自 Bastion 子網絡的 22 和 3389。
- [ ] VM 上沒有公用 IP。
- [ ] 已向管理員群組授予 VM、NIC、Bastion 主機和已 peering VNet 的 Reader 角色。
- [ ] 在支援的 VM 上設定 Entra ID 登入。
- [ ] 複製和貼上、檔案傳輸及 shareable link 按政策設定。
- [ ] `BastionAuditLogs` 已傳送到 Log Analytics；如有需要，在 Premium 上啟用 session recording。
- [ ] 已設定 Session Count 警示並檢視 scale unit。
- [ ] Bastion 與 hub VNet 一同以 Terraform 管理。

## 從 AWS 過來

| AWS 概念 | Azure 對應 | 值得留意的差異 |
| --- | --- | --- |
| 公用子網絡中的 Bastion host EC2 執行個體 | Azure Bastion | 託管服務；沒有作業系統要修補，但需要自己的子網絡。 |
| Systems Manager Session Manager | Azure Bastion (及 Run Command) | Session Manager 需要 agent 但不需要入站路徑；Bastion 不需要 agent，但會連接 VM 上的 SSH 或 RDP。 |
| EC2 Instance Connect Endpoint | Azure Bastion native client (`az network bastion ssh` 和 `tunnel`) | 同樣是「只用私有 IP，經託管端點建立通道」的模式。 |
| Session Manager 工作階段記錄到 S3 | Bastion session recording 到 Blob storage | Bastion 錄製只限 Premium，且不涵蓋 native client 工作階段。 |
| IAM 權限 `ssm:StartSession` | VM、NIC、Bastion 主機和 VNet 的 Reader，加上 VM 登入角色 | Azure 把網絡可達性 (Reader) 與作業系統登入 (VM 登入角色) 分開。 |

## 參考資料

- [What is Azure Bastion?](https://learn.microsoft.com/en-us/azure/bastion/bastion-overview)
- [Azure Bastion SKU comparison](https://learn.microsoft.com/en-us/azure/bastion/bastion-sku-comparison)
- [About Azure Bastion configuration settings](https://learn.microsoft.com/en-us/azure/bastion/configuration-settings)
- [Working with NSG access and Azure Bastion](https://learn.microsoft.com/en-us/azure/bastion/bastion-nsg)
- [Azure Bastion FAQ](https://learn.microsoft.com/en-us/azure/bastion/bastion-faq)
- [VNet peering and Azure Bastion](https://learn.microsoft.com/en-us/azure/bastion/vnet-peering)
- [Configure Bastion for native client connections](https://learn.microsoft.com/en-us/azure/bastion/native-client)
- [Connect to a VM using Bastion and a Linux native client](https://learn.microsoft.com/en-us/azure/bastion/connect-vm-native-client-linux)
- [Connect to a VM using Bastion and the Windows native client](https://learn.microsoft.com/en-us/azure/bastion/connect-vm-native-client-windows)
- [Deploy Bastion as private-only](https://learn.microsoft.com/en-us/azure/bastion/private-only-deployment)
- [Configure Bastion session recording](https://learn.microsoft.com/en-us/azure/bastion/session-recording)
- [Monitoring data reference for Azure Bastion](https://learn.microsoft.com/en-us/azure/bastion/monitor-bastion-reference)
- [Reliability in Azure Bastion](https://learn.microsoft.com/en-us/azure/reliability/reliability-bastion)
- [Just-in-time machine access](https://learn.microsoft.com/en-us/azure/defender-for-cloud/just-in-time-access-overview)
- [Log in to a Linux VM in Azure by using Microsoft Entra ID and OpenSSH](https://learn.microsoft.com/en-us/entra/identity/devices/howto-vm-sign-in-azure-ad-linux)
- [Azure Bastion pricing](https://azure.microsoft.com/en-us/pricing/details/azure-bastion/)
- [Terraform azurerm_bastion_host](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/bastion_host)
