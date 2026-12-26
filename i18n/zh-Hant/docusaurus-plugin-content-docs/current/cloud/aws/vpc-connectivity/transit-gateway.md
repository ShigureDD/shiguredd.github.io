---
sidebar_position: 3
description: 如何把 AWS Transit Gateway 設計及營運為區域網絡中樞，涵蓋分段、集中出口與檢查、跨區域對等互連、共用、監控，並附 Terraform 範例。
author: ShigureDD
tags:
  - AWS
  - Networking
  - Transit Gateway
  - Hybrid Connectivity
keywords:
  - AWS Transit Gateway
  - hub and spoke
  - transit gateway route table
  - appliance mode
  - centralized egress
  - AWS Network Firewall
  - inter-Region peering
  - AWS RAM
  - AWS Cloud WAN
  - Terraform
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# AWS Transit Gateway

AWS Transit Gateway 是一個區域性的虛擬路由器，透過單一中樞連接 VPC、VPN 連線、Direct Connect gateway、SD-WAN 設備及其他 transit gateway。你不再需要用大量 VPC 對等互連組成網狀結構，每個網絡只需連接 transit gateway 一次，再由 transit gateway 上的路由表決定誰可以與誰通訊。

本頁涵蓋組件、以路由表進行分段、集中出口與檢查、ap-east-1 與 ap-southeast-1 之間的跨區域對等互連、跨帳戶共用、監控、成本，以及 Terraform 設定。VPC 基礎請參閱 [Amazon VPC](/docs/cloud/aws/vpc-connectivity/vpc)，內部部署連線請參閱 [AWS Site-to-Site VPN](/docs/cloud/aws/vpc-connectivity/site-to-site-vpn)，管理存取模式請參閱 [Bastion hosts](/docs/cloud/aws/vpc-connectivity/bastion)。

已於 2026 年 12 月對照官方文件核實。

## 適用情況

- 你有不只幾個 VPC，或者 VPC 分佈在多個帳戶，而它們需要互相連通或連到共用服務。
- 你希望在一個地方接入內部部署連線（Site-to-Site VPN 或 Direct Connect），並由此連到每個 VPC。
- 你需要分段，例如 prod 與 non-prod 彼此隔離，但兩者都可以連到共用服務。
- 你希望集中互聯網出口或集中流量檢查。
- 你需要透過 ECMP 或大頻寬 VPN 通道提升 VPN 吞吐量。

## 不適用情況

- 你只有兩三個很少變動的 VPC。VPC 對等互連較簡單，而且沒有按 GB 計算的處理費。
- 你只需要把單一服務開放給其他 VPC。AWS PrivateLink 可以開放服務而無需路由整個網絡。
- 你營運橫跨多個區域的大型全球網絡，並希望在一個地方以政策管理分段。請評估 AWS Cloud WAN（見下文比較）。
- 你的 VPC CIDR 重疊而且無法重新編址。transit gateway 按目的地前綴路由；重疊的網絡需要 NAT 或 PrivateLink。

## 運作方式

### 連接（Attachments）

連接（attachment）把資源接到 transit gateway。每個連接既是流量來源，也是流量目的地。

| 連接類型 | 用途 |
| --- | --- |
| VPC | 透過每個可用區域一個子網絡連接 VPC。 |
| VPN | 終止於 transit gateway 的 Site-to-Site VPN 連線。 |
| Direct Connect gateway | 透過 transit virtual interface 連接 Direct Connect。 |
| Peering | 連接到另一個 transit gateway，可以在相同或不同的區域或帳戶。 |
| Connect | 以 GRE 通道加 BGP 連接 SD-WAN 或虛擬設備，運行於 VPC 或 Direct Connect 連接之上。 |
| Network function | 把 AWS Network Firewall 或 Gateway Load Balancer 直接連接到 transit gateway。 |

亦有其他連接類型，例如 VPN Concentrator 及 Client VPN endpoint 連接。一個 VPC 對同一個 transit gateway 只可以有一個連接。

### VPC 連接與可用區域

連接 VPC 時，你要在每個可用區域選擇一個子網絡。transit gateway 會在每個子網絡放置一個網絡介面，使用一個 IP 位址。只有當連接在同一個可用區域有子網絡時，該區域內的資源才可以連到 transit gateway，所以要涵蓋工作負載使用的每個區域。

AWS 建議每個可用區域為連接使用一個專用的小型子網絡（例如 /28），配合開放的網絡 ACL，並改為在工作負載子網絡上進行過濾。

### 路由表、關聯與傳播

- 每個連接只會與一個 transit gateway 路由表關聯。關聯的路由表決定從該連接進來的流量去向。
- 一個連接可以把其路由傳播到一個或多個路由表。傳播會加入 VPC CIDR，或來自 VPN、Direct Connect 及 Connect 連接的 BGP 路由。
- 你可以加入靜態路由，包括丟棄送往某個前綴流量的 blackhole 路由。
- 如果保留預設值，系統會建立預設路由表，每個連接都會與它關聯並傳播到它，形成扁平的任意對任意網絡。如需分段，請停用預設關聯及傳播，並明確管理路由表。
- 傳播的路由不可以過濾；請透過選擇連接傳播到哪些路由表來控制。

路由評估簡述：最具體的前綴優先。相同前綴時，靜態路由優先於傳播路由；在傳播路由之中，VPC 路由優先於 Direct Connect gateway 路由，其次是 Connect，然後是 VPN 路由。完整次序請參閱路由表文件。

VPC 路由表仍然需要指向 transit gateway 的路由；transit gateway 不會替你更改 VPC 路由。

### MTU 與 ECMP

- VPC、Direct Connect、Connect 及 peering 連接的最大 MTU 為 8,500 位元組，VPN 連接為 1,500 位元組。
- ECMP 適用於 VPN 連接（啟用 VPN ECMP 支援時）、Connect 連接及 Direct Connect gateway 連接。VPC 或 peering 連接不支援，不同連接類型之間亦不支援。

## 架構

以下設計在 ap-east-1 使用一個 transit gateway，為 prod、non-prod、共用服務，以及出口與檢查路徑分別設置路由表，另加一個連到 ap-southeast-1 transit gateway 的 peering 連接。

```mermaid
flowchart LR
  ONPREM["On-premises<br/>10.100.0.0/16"] -- "Site-to-Site VPN" --> TGW
  subgraph HK["ap-east-1"]
    TGW(("Transit gateway<br/>ASN 64600"))
    PROD["Prod VPC<br/>10.10.0.0/16"]
    NONPROD["Non-prod VPC<br/>10.30.0.0/16"]
    SHARED["Shared services VPC<br/>10.20.0.0/16"]
    INSPECT["Inspection<br/>AWS Network Firewall"]
    EGRESS["Egress VPC<br/>NAT gateways"]
  end
  subgraph SG["ap-southeast-1"]
    TGW2(("Transit gateway<br/>ASN 64601"))
    DR["DR VPC<br/>10.64.0.0/16"]
  end
  PROD --- TGW
  NONPROD --- TGW
  SHARED --- TGW
  TGW --> INSPECT --> EGRESS --> INTERNET["Internet"]
  TGW -- "Peering, static routes" --- TGW2
  TGW2 --- DR
```

## 分段設計

常見模式使用五個路由表：

| 路由表 | 關聯的連接 | 傳播及靜態路由 |
| --- | --- | --- |
| prod | Prod VPC | 共用服務、內部部署 VPN；0.0.0.0/0 指向檢查或出口；blackhole 10.30.0.0/16（non-prod） |
| non-prod | Non-prod VPC | 共用服務；0.0.0.0/0 指向檢查或出口；blackhole 10.10.0.0/16（prod） |
| shared | 共用服務 VPC | Prod、non-prod、內部部署 VPN |
| on-prem | VPN 及 Direct Connect gateway 連接 | Prod、共用服務 |
| egress-inspection | 檢查或出口 VPC 連接 | Prod、non-prod、共用服務（令流量可以返回每個 spoke） |

單靠不把 prod 與 non-prod 傳播到對方的路由表並不足夠。兩者都把 0.0.0.0/0 送到檢查或出口連接，而 egress-inspection 路由表知道每個 spoke CIDR，所以 prod 到 non-prod 的流量會經出口或檢查 VPC 繞回另一個 spoke。blackhole 路由才是主要的隔離控制：較具體的 blackhole 前綴優先於 0.0.0.0/0，transit gateway 會把流量丟棄。如果你改為檢查東西向流量，亦要在檢查 VPC 以防火牆規則執行隔離。

## 集中出口

不必在每個 VPC 放置 NAT gateway，而是由 spoke VPC 把 0.0.0.0/0 送到 transit gateway，再由 transit gateway 送到設有 NAT gateway 及 internet gateway 的出口 VPC。

- 在出口 VPC 中，transit gateway 連接子網絡把 0.0.0.0/0 路由到同一可用區域的 NAT gateway，而公有子網絡把 spoke CIDR 路由回 transit gateway。
- 在你使用的每個可用區域都保留 NAT gateway，以避免跨區域依賴。
- 集中出口可以減少 NAT gateway 數量，但每個位元組亦會產生 transit gateway 數據處理費。承諾採用前，請按你的流量比較兩者成本。
- 介面 VPC endpoint 亦可以用同樣方式集中在共用服務 VPC，並以 Route 53 私有託管區域處理 DNS。

## 以 appliance mode 及 AWS Network Firewall 進行集中檢查

如要檢查東西向（VPC 之間）或南北向（互聯網）流量，可把流量路由經過連接到 transit gateway 的防火牆。

- **Network Firewall network function 連接。** AWS Network Firewall 可以直接連接到 transit gateway。AWS 會在服務管理的 VPC 中佈建防火牆端點，並建立已啟用 appliance mode 的連接，因此你無需管理檢查 VPC。你以 transit gateway 靜態路由把流量送到它。
- **檢查 VPC。** 或者，在連接到 transit gateway 的自有檢查 VPC 中部署 Network Firewall 端點，或部署位於 Gateway Load Balancer 後的第三方設備。
- **Appliance mode。** 使用檢查 VPC 時，請在其 VPC 連接上啟用 appliance mode。如果不啟用，transit gateway 可能把同一流程的兩個方向送到不同可用區域的設備，而有狀態防火牆會丟棄回程流量。Appliance mode 會讓一個流程在整個生命週期內都留在同一個可用區域的連接上。

典型路由：spoke 路由表把 0.0.0.0/0（如需東西向檢查，亦包括其他 spoke CIDR）送到檢查連接；檢查連接的路由表傳播了 spoke 路由，令流量在檢查後返回正確的 VPC。

## 跨區域對等互連：ap-east-1 至 ap-southeast-1

Transit gateway 對等互連把兩個 transit gateway 連接起來，可以在相同或不同的區域及帳戶。

- Peering 連接只支援靜態路由。請在雙方的路由表中加入指向 peering 連接的靜態路由。
- 接受方必須接受 peering 連接。
- 每個 transit gateway 使用唯一的 ASN。
- 跨區域對等互連流量在區域之間傳輸時，會在虛擬網絡層以 AES-256 加密。
- 對等互連不支援透過另一區域的 Route 53 Resolver，跨對等互連把公有或私有 IPv4 DNS 主機名稱解析為私有 IPv4 位址；請另行規劃 DNS（例如 Route 53 Resolver endpoint 及轉發規則）。
- 當接受方帳戶已選擇加入 ap-east-1 等選擇加入區域時，才可以對等互連到該區域。

## 透過 AWS RAM 共用

在中央網絡帳戶建立 transit gateway，再透過 AWS Resource Access Manager 與其他帳戶或整個組織共用。spoke 帳戶之後會對共用的 transit gateway 建立 VPC 連接。

- 保持 `auto_accept_shared_attachments` 停用，讓網絡帳戶審批每個連接；或者如果由管線控制誰可以連接，可以刻意啟用。
- 路由表留在擁有者帳戶；獲共用 transit gateway 的帳戶不可以建立、修改或刪除其路由表。
- VPC 擁有者支付其 VPC 連接的每小時費用。

## AWS Cloud WAN 作為替代方案

AWS Cloud WAN 以中央網絡政策建立全球網絡：你定義分段及區域，Cloud WAN 會替你建立並連接 core network edge，區域之間的路由由政策驅動。

| 以下情況選擇 Transit Gateway | 以下情況選擇 Cloud WAN |
| --- | --- |
| 你在一個或少數區域營運 | 你在多個區域營運，並希望以一套政策管理所有區域 |
| 你希望精細控制每個路由表 | 你希望以宣告方式定義分段並集中管理 |
| 你需要 Cloud WAN 未提供的區域 | 你所有區域都獲 Cloud WAN 支援 |
| 可以接受靜態的跨區域路由 | 你希望由網絡政策處理跨區域路由，而非靜態路由 |

撰寫本文時，Cloud WAN 區域列表包括 ap-southeast-1，但沒有列出 ap-east-1（香港）。如工作負載位於香港，請先查看最新的 Cloud WAN 區域列表，再圍繞它規劃設計。Transit Gateway 在 Azure 的對應方案是 hub VNet 或 Azure Virtual WAN hub。

## 區域可用性

| 區域 | Transit Gateway | 跨區域對等互連 | Connect | AWS Cloud WAN |
| --- | --- | --- | --- | --- |
| ap-east-1（香港） | 可用 | 可用 | 可用 | 未列出 |
| ap-southeast-1（新加坡） | 可用 | 可用 | 可用 | 可用 |

ap-east-1 是選擇加入區域：在該區域建立資源前，請先為帳戶啟用它。本頁未核實其他區域的功能可用性。

## 使用 Terraform 逐步設定

以下範例僅作說明。請替換佔位 ID 及 CIDR，執行 `terraform plan`，並在套用任何變更前檢視計劃。

### 1. 先決條件

- 一個中央網絡帳戶，已啟用 ap-east-1（如需對等互連，亦要啟用 ap-southeast-1）。
- 互不重疊的 VPC CIDR。本範例中：prod 10.10.0.0/16、共用服務 10.20.0.0/16、non-prod 10.30.0.0/16、ap-southeast-1 10.64.0.0/16。
- 每個 VPC 的每個可用區域都有一個專用的 /28 連接子網絡。

### 2. Provider 及 transit gateway

停用預設路由表關聯及傳播，避免任何連接意外落入扁平的路由網域。

```hcl
terraform {
  required_version = ">= 1.5"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = ">= 6.24, < 7.0"
    }
  }
}

provider "aws" {
  region = "ap-east-1"
}

provider "aws" {
  alias  = "sg"
  region = "ap-southeast-1"
}

variable "prod_vpc_id" { type = string }
variable "prod_tgw_subnet_ids" { type = list(string) }     # one /28 per AZ
variable "shared_vpc_id" { type = string }
variable "shared_tgw_subnet_ids" { type = list(string) }   # one /28 per AZ
variable "organization_arn" {
  type    = string
  default = "arn:aws:organizations::111122223333:organization/o-exampleorgid"
}

resource "aws_ec2_transit_gateway" "hub" {
  description                     = "Hong Kong network hub"
  amazon_side_asn                 = 64600
  default_route_table_association = "disable"
  default_route_table_propagation = "disable"
  auto_accept_shared_attachments  = "disable"
  dns_support                     = "enable"
  vpn_ecmp_support                = "enable"

  tags = {
    Name = "tgw-hk-hub"
  }
}
```

#### 主控台步驟 {#console-create-tgw}

1. 開啟 Amazon VPC 主控台 https://console.aws.amazon.com/vpc/ ，並在區域選擇器中選擇 Asia Pacific (Hong Kong) ap-east-1。
2. 在導覽窗格中選擇 **Transit Gateways**，然後選擇 **Create transit gateway**（建立 transit gateway）。
3. 在 **Name tag** 輸入 `tgw-hk-hub`。在 **Description** 輸入 `Hong Kong network hub`。
4. 在 **Amazon side Autonomous System Number (ASN)** 輸入 `64600`。
5. 保留選取 **DNS support** 及 **VPN ECMP support**。
6. 清除 **Default route table association**（預設路由表關聯）及 **Default route table propagation**（預設路由表傳播）。主控台預設選取兩者，因此以預設值建立的 transit gateway 會形成上文所述的扁平互通網絡。
7. 在 **Configure cross-account sharing options** 下，保持 **Auto accept shared attachments**（自動接受共用連接）未選取。
8. 選擇 **Create transit gateway**。狀態最初為 `pending`，請等待它變為 `available`。

如 transit gateway 由 Terraform 管理，請只用主控台檢視它。在主控台更改的設定會在下一次 `terraform plan` 顯示為偏移，並在 apply 時被還原。

### 3. VPC 連接

```hcl
resource "aws_ec2_transit_gateway_vpc_attachment" "prod" {
  transit_gateway_id = aws_ec2_transit_gateway.hub.id
  vpc_id             = var.prod_vpc_id
  subnet_ids         = var.prod_tgw_subnet_ids

  transit_gateway_default_route_table_association = false
  transit_gateway_default_route_table_propagation = false

  tags = {
    Name = "tgw-attach-prod"
  }
}

resource "aws_ec2_transit_gateway_vpc_attachment" "shared" {
  transit_gateway_id = aws_ec2_transit_gateway.hub.id
  vpc_id             = var.shared_vpc_id
  subnet_ids         = var.shared_tgw_subnet_ids

  transit_gateway_default_route_table_association = false
  transit_gateway_default_route_table_propagation = false

  tags = {
    Name = "tgw-attach-shared"
  }
}
```

如是檢查或出口 VPC 連接，請加入 `appliance_mode_support = "enable"`。

#### 主控台步驟 {#console-create-tgw-vpc-attachment}

1. 在 ap-east-1 的 Amazon VPC 主控台，於導覽窗格選擇 **Transit Gateway Attachments**，然後選擇 **Create transit gateway attachment**（建立 transit gateway 連接）。
2. 在 **Name tag** 輸入 `tgw-attach-prod`。
3. 在 **Transit gateway ID** 選擇 `tgw-hk-hub` 的 ID。
4. 在 **Attachment type**（連接類型）選擇 **VPC**。
5. 保留選取 **DNS Support**。只有檢查或出口 VPC 連接才選取 **Appliance mode support**。
6. 在 **VPC ID** 選擇 prod VPC。在 **Subnet IDs** 選取每個可用區域中專用的 /28 連接子網絡。
7. 選擇 **Create transit gateway attachment**。
8. 以名稱 `tgw-attach-shared` 為共用服務 VPC 重複以上步驟。
9. 確認兩個連接均進入 `available` 狀態。由於 transit gateway 已關閉預設關聯及傳播，新連接暫時未與任何路由表關聯。

### 4. 路由表、關聯、傳播及 blackhole 路由

```hcl
resource "aws_ec2_transit_gateway_route_table" "prod" {
  transit_gateway_id = aws_ec2_transit_gateway.hub.id
  tags               = { Name = "tgw-rt-prod" }
}

resource "aws_ec2_transit_gateway_route_table" "shared" {
  transit_gateway_id = aws_ec2_transit_gateway.hub.id
  tags               = { Name = "tgw-rt-shared" }
}

# Each attachment is associated with exactly one route table
resource "aws_ec2_transit_gateway_route_table_association" "prod" {
  transit_gateway_attachment_id  = aws_ec2_transit_gateway_vpc_attachment.prod.id
  transit_gateway_route_table_id = aws_ec2_transit_gateway_route_table.prod.id
}

resource "aws_ec2_transit_gateway_route_table_association" "shared" {
  transit_gateway_attachment_id  = aws_ec2_transit_gateway_vpc_attachment.shared.id
  transit_gateway_route_table_id = aws_ec2_transit_gateway_route_table.shared.id
}

# Prod learns shared services, shared services learns prod
resource "aws_ec2_transit_gateway_route_table_propagation" "shared_to_prod" {
  transit_gateway_attachment_id  = aws_ec2_transit_gateway_vpc_attachment.shared.id
  transit_gateway_route_table_id = aws_ec2_transit_gateway_route_table.prod.id
}

resource "aws_ec2_transit_gateway_route_table_propagation" "prod_to_shared" {
  transit_gateway_attachment_id  = aws_ec2_transit_gateway_vpc_attachment.prod.id
  transit_gateway_route_table_id = aws_ec2_transit_gateway_route_table.shared.id
}

# Drop anything from prod towards the non-prod range
resource "aws_ec2_transit_gateway_route" "prod_block_nonprod" {
  destination_cidr_block         = "10.30.0.0/16"
  blackhole                      = true
  transit_gateway_route_table_id = aws_ec2_transit_gateway_route_table.prod.id
}
```

在每個 VPC 中，為其他網絡加入以 transit gateway 為目標的子網絡路由（例如在 prod 加入 10.20.0.0/16），可使用帶 `transit_gateway_id` 的 `aws_route`。

#### 主控台步驟 {#console-tgw-route-tables}

1. 在 ap-east-1 的 Amazon VPC 主控台，選擇 **Transit Gateway Route Tables**，然後選擇 **Create transit gateway route table**（建立 transit gateway 路由表）。
2. 在 **Name tag** 輸入 `tgw-rt-prod`。在 **Transit gateway ID** 選擇 `tgw-hk-hub`。選擇 **Create transit gateway route table**。再以名稱 `tgw-rt-shared` 重複一次。
3. 選取 `tgw-rt-prod`。在 **Associations**（關聯）分頁選擇 **Create association**，選擇 `tgw-attach-prod` 連接，再選擇 **Create association**。以相同方法把 `tgw-rt-shared` 與 `tgw-attach-shared` 關聯。
4. 選取 `tgw-rt-prod`，選擇 **Actions**、**Create propagation**（建立傳播）。在 **Create propagation** 頁面選擇 `tgw-attach-shared` 連接，再選擇 **Create propagation**。然後選取 `tgw-rt-shared`，為 `tgw-attach-prod` 建立傳播。
5. 選取 `tgw-rt-prod`，選擇 **Actions**、**Create static route**（建立靜態路由）。輸入 `10.30.0.0/16` 作為 CIDR，選擇 **Blackhole**，再選擇 **Create static route**。
6. 再次選取 `tgw-rt-prod`，檢視其關聯、傳播及路由。應見到 10.20.0.0/16 的傳播路由及 10.30.0.0/16 的 blackhole 路由。
7. 在 VPC 一方，於導覽窗格選擇 **Route tables**，選取 prod 工作負載子網絡的路由表。在 **Routes** 分頁選擇 **Edit routes**，再選擇 **Add route**。在 **Destination** 輸入 `10.20.0.0/16`。在 **Target** 選擇 transit gateway `tgw-hk-hub`。選擇 **Save changes**。以相同方法在共用服務 VPC 加入 10.10.0.0/16 的回程路由。

### 5. 與組織共用 transit gateway

```hcl
resource "aws_ram_resource_share" "tgw" {
  name                      = "tgw-hk-hub"
  allow_external_principals = false
}

resource "aws_ram_resource_association" "tgw" {
  resource_arn       = aws_ec2_transit_gateway.hub.arn
  resource_share_arn = aws_ram_resource_share.tgw.arn
}

resource "aws_ram_principal_association" "org" {
  principal          = var.organization_arn
  resource_share_arn = aws_ram_resource_share.tgw.arn
}
```

與組織共用需要在 AWS RAM 中啟用與 AWS Organizations 的資源共用。

#### 主控台步驟 {#console-share-tgw}

1. 在組織的管理帳戶開啟 AWS RAM 主控台 https://console.aws.amazon.com/ram/home 。在 **Settings** 頁面選取 **Enable sharing with AWS Organizations**，再選擇 **Save settings**。此步驟只需執行一次。
2. 在網絡帳戶開啟 AWS RAM 主控台，並在右上角的區域選擇器選擇 Asia Pacific (Hong Kong) ap-east-1。
3. 選擇 **Create resource share**（建立資源共用）。
4. 在 **Step 1: Specify resource share details** 的 **Name** 輸入 `tgw-hk-hub`。在 **Resources** 下以 **Select resource type** 選擇 transit gateway，然後選取 `tgw-hk-hub`。選擇 **Next**。
5. 在 **Step 2: Associate a managed permission with each resource type** 保留預設的受管權限，選擇 **Next**。
6. 在 **Step 3: Grant access to principals** 選擇 **Allow sharing only within your organization**（只允許在組織內共用），這與 `allow_external_principals = false` 一致。在 **Principals** 下選擇主體類型 **Organization**，輸入組織 ID `o-exampleorgid`，再選擇 **Add**。確認它出現在 **Selected principals** 下，然後選擇 **Next**。
7. 在 **Step 4: Review and create** 選擇 **Create resource share**。
8. 在已啟用共用的組織內，spoke 帳戶不會收到邀請。它們會在 ap-east-1 的 VPC 主控台看到 `tgw-hk-hub`，並可建立連到它的 VPC 連接。

### 6. 跨區域對等互連至 ap-southeast-1

```hcl
resource "aws_ec2_transit_gateway" "sg" {
  provider                        = aws.sg
  description                     = "Singapore network hub"
  amazon_side_asn                 = 64601
  default_route_table_association = "disable"
  default_route_table_propagation = "disable"

  tags = {
    Name = "tgw-sg-hub"
  }
}

resource "aws_ec2_transit_gateway_peering_attachment" "hk_sg" {
  transit_gateway_id      = aws_ec2_transit_gateway.hub.id
  peer_transit_gateway_id = aws_ec2_transit_gateway.sg.id
  peer_region             = "ap-southeast-1"

  tags = {
    Name = "tgw-peer-hk-sg"
  }
}

resource "aws_ec2_transit_gateway_peering_attachment_accepter" "sg" {
  provider                      = aws.sg
  transit_gateway_attachment_id = aws_ec2_transit_gateway_peering_attachment.hk_sg.id

  tags = {
    Name = "tgw-peer-hk-sg"
  }
}

# Peering supports static routes only
resource "aws_ec2_transit_gateway_route" "prod_to_sg" {
  destination_cidr_block         = "10.64.0.0/16"
  transit_gateway_attachment_id  = aws_ec2_transit_gateway_peering_attachment.hk_sg.id
  transit_gateway_route_table_id = aws_ec2_transit_gateway_route_table.prod.id

  depends_on = [aws_ec2_transit_gateway_peering_attachment_accepter.sg]
}
```

在 ap-southeast-1 一方，把 peering 連接與路由表關聯，並加入指向 peering 連接的回程靜態路由（10.10.0.0/16 及 10.20.0.0/16）。在 ap-east-1 一方，把 peering 連接與一個知道如何連到本地 VPC 的路由表關聯。

#### 主控台步驟 {#console-tgw-peering}

1. 在 Amazon VPC 主控台的區域選擇器選擇 Asia Pacific (Singapore) ap-southeast-1。按照[建立 transit gateway 的主控台步驟](#console-create-tgw)建立 `tgw-sg-hub`，描述為 `Singapore network hub`，ASN 為 `64601`。複製其 transit gateway ID。
2. 把區域選擇器切換回 ap-east-1。選擇 **Transit Gateway Attachments**，然後選擇 **Create transit gateway attachment**。
3. 在 **Name tag** 輸入 `tgw-peer-hk-sg`。在 **Transit gateway ID** 選擇 `tgw-hk-hub`。在 **Attachment type** 選擇 **Peering Connection**。
4. 在 **Account** 選擇 **My account**。在 **Region** 選擇 ap-southeast-1。在 **Transit gateway (accepter)** 輸入 `tgw-sg-hub` 的 ID。
5. 選擇 **Create transit gateway attachment**。連接會停留在 `pendingAcceptance` 狀態，直至接受方接受為止。
6. 切換到 ap-southeast-1。選擇 **Transit Gateway Attachments**，選取待處理的 peering 連接，再選擇 **Actions**、**Accept transit gateway attachment**（接受 transit gateway 連接）。
7. 回到 ap-east-1，把 peering 連接與一個可連到本地 VPC 的路由表關聯。然後選取 `tgw-rt-prod`，選擇 **Actions**、**Create static route**，輸入 `10.64.0.0/16` 作為 CIDR，選擇 **Active**，選擇 peering 連接，再選擇 **Create static route**。
8. 在 ap-southeast-1，把 peering 連接與路由表關聯，並加入指向 peering 連接的 10.10.0.0/16 及 10.20.0.0/16 靜態路由。
9. 確認 peering 連接在兩個區域均為 `available`，而且雙方都有各自的靜態路由。

### 7. Transit gateway 流量日誌

```hcl
variable "flow_log_bucket_arn" {
  type    = string
  default = "arn:aws:s3:::example-network-logs-111122223333"
}

resource "aws_flow_log" "tgw" {
  transit_gateway_id       = aws_ec2_transit_gateway.hub.id
  log_destination_type     = "s3"
  log_destination          = var.flow_log_bucket_arn
  max_aggregation_interval = 60   # must be 60 for transit gateway flow logs
}
```

#### 主控台步驟 {#console-tgw-flow-logs}

1. 在 ap-east-1 的 Amazon VPC 主控台，於導覽窗格選擇 **Transit gateways**，並選取 `tgw-hk-hub`。
2. 選擇 **Actions**、**Create flow log**（建立流量日誌）。
3. 在 **Destination** 選擇 **Send to an S3 bucket**。在 **S3 bucket ARN** 輸入 `arn:aws:s3:::example-network-logs-111122223333`。不要以 `AWSLogs` 作為子資料夾名稱，因為它是保留名稱。
4. 在 **Log record format** 選擇 **AWS default format**。在 **Log file format** 選擇 **Text** 或 **Parquet**。
5. 可選擇在 **Hive-compatible S3 prefix** 選取 **Enable**，並以 **Every 1 hour (60 mins)** 分割日誌。
6. 選擇 **Create flow log**。確認數分鐘後日誌物件出現在 bucket 中。

官方文件的主控台程序沒有 transit gateway 流量日誌的彙總間隔欄位。間隔為 60 秒，與 Terraform 範例相同。

### 8. 驗證

```bash
# Routes the prod route table would use for a destination
aws ec2 search-transit-gateway-routes \
  --transit-gateway-route-table-id tgw-rtb-0123456789abcdef0 \
  --filters "Name=type,Values=static,propagated" \
  --region ap-east-1

# Attachment state
aws ec2 describe-transit-gateway-attachments \
  --filters "Name=transit-gateway-id,Values=tgw-0123456789abcdef0" \
  --query "TransitGatewayAttachments[].{id:TransitGatewayAttachmentId,type:ResourceType,state:State}" \
  --region ap-east-1
```

然後進行端到端測試：由 prod 到共用服務（應該成功）、由 prod 到 non-prod（應該失敗），以及由 prod 到 ap-southeast-1。

#### 主控台步驟 {#console-verify-tgw}

1. 在 ap-east-1 的 Amazon VPC 主控台選擇 **Transit Gateway Attachments**。確認 `tgw-hk-hub` 的每個連接都處於 `available` 狀態。
2. 選擇 **Transit Gateway Route Tables** 並選取 `tgw-rt-prod`。檢視其關聯、傳播及路由，並確認 10.30.0.0/16 的 blackhole 路由。
3. 對 `tgw-rt-shared` 重複檢查，並在 ap-southeast-1 檢查與 peering 連接關聯的路由表。

## 配額與限制

以下為每個帳戶每個區域的數值，依據 2026 年 12 月的文件。

| 項目 | 數值 | 可調整 |
| --- | --- | --- |
| 每個帳戶的 transit gateway | 5 | 是 |
| 每個 transit gateway 的 CIDR 區塊 | 5 | 否 |
| 每個 transit gateway 的路由表 | 20 | 是 |
| 每個 transit gateway 的路由總數 | 10,000 | 聯絡你的客戶團隊 |
| 每個 transit gateway 的連接 | 5,000 | 是 |
| 每個 VPC 的 transit gateway | 5 | 否 |
| 每個 transit gateway 的 peering 連接 | 50 | 是 |
| 每個 transit gateway 的待處理 peering 連接 | 10 | 是 |
| 兩個 transit gateway 之間的 peering 連接 | 1 | 否 |
| 每個 Connect 連接的 Connect peer | 4（每個最高 5 Gbps） | 否 |
| 每個 transit gateway 的 Direct Connect gateway | 20 | 否 |
| 每個 Direct Connect gateway 的 transit gateway | 6 | 否 |
| 每個 VPC 連接每個可用區域的頻寬 | 每個方向最高 100 Gbps | 聯絡你的客戶團隊 |
| 每個 VPC 連接每個可用區域的每秒封包數 | 最高 7,500,000 | 聯絡你的客戶團隊 |
| 同一前綴指向單一連接的靜態路由 | 1 | 否 |

請查看配額頁面及 Service Quotas 主控台，了解最新數值及配額是否可以提高。

## 成本注意事項

Transit Gateway 按兩個維度收費，另加標準數據傳輸費：

- **按連接小時**，每個連接計算。VPC 擁有者支付 VPC 連接，transit gateway 擁有者支付 VPN 及 Connect 連接，Direct Connect gateway 擁有者支付 Direct Connect gateway 連接，而 peering 連接由雙方各自支付自己一方。
- **按處理數據 GB**，對從 VPC、Direct Connect、VPN 及 Network Firewall 連接送到 transit gateway 的數據收費。從 peering 連接送出的數據不收數據處理費，但會收取跨區域數據傳輸費。
- 1:1 NAT 等選用功能另有收費。

實用建議：

- 集中出口是以 transit gateway 處理費換取 NAT gateway 時數；請按你的流量為兩者建立模型。
- 兩個 VPC 之間大量而穩定的流量，經 VPC 對等互連可能更便宜，因為它沒有處理費。
- 刪除未使用的連接；即使沒有流量，它們每小時都會收費。
- 在連接上使用成本分配標籤，把流量費用分攤給各團隊。

請參閱 Transit Gateway 定價頁面，了解 ap-east-1 及 ap-southeast-1 的最新價格。

## 安全最佳實踐

- 停用預設路由表關聯及傳播，並明確建立分段。
- 為永遠不可互通的環境加入 blackhole 路由。
- 除非連接建立由管線控制，否則保持 `auto_accept_shared_attachments` 停用。
- 只在組織內共用 transit gateway（`allow_external_principals = false`）。
- 把 `ec2:CreateTransitGatewayRoute`、`ec2:ReplaceTransitGatewayRoute`、`ec2:EnableTransitGatewayRouteTablePropagation` 及 `ec2:AcceptTransitGatewayVpcAttachment` 等 IAM 動作限制給網絡團隊。
- 以 AWS Network Firewall 檢查南北向及敏感的東西向流量，並為檢查 VPC 啟用 appliance mode。
- 在工作負載子網絡保留安全群組及網絡 ACL；transit gateway 負責路由，不會按連接埠過濾。
- 啟用 transit gateway 流量日誌，並送到中央日誌封存帳戶。

## 監控與疑難排解

- **CloudWatch 指標**位於 `AWS/TransitGateway` 命名空間，包括 `BytesIn`、`BytesOut`、`PacketsIn`、`PacketsOut`、`PacketDropCountNoRoute` 及 `PacketDropCountBlackhole`。請為丟棄封包的異常增加設定警報。
- **Transit gateway 流量日誌**把經過 transit gateway 的流量記錄到 CloudWatch Logs、Amazon S3 或 Amazon Data Firehose。它們並非即時；記錄出現前會有延遲。
- **AWS Global Networks for Transit Gateways**（Network Manager 主控台）為已註冊的 transit gateway 提供跨區域的拓撲視圖、路由分析及事件。
- Network Manager 中的 **Route Analyzer** 會分析 transit gateway 路由表中來源與目的地之間的路由路徑，無需先傳送流量。它不適用於同區域對等互連。

| 症狀 | 可能原因 | 檢查項目 |
| --- | --- | --- |
| 已建立連接但沒有流量 | 沒有指向 transit gateway 的 VPC 子網絡路由 | 兩個 VPC 的 VPC 路由表 |
| 來自某個 VPC 的流量被丟棄 | 連接未與路由表關聯，或目的地未傳播 | 兩個連接的關聯及傳播 |
| 部分執行個體無法連到 | 連接在該可用區域沒有子網絡 | 連接子網絡涵蓋每個工作負載區域 |
| 經防火牆的回程流量被丟棄 | 未啟用 appliance mode，流程不對稱 | 在檢查 VPC 連接上啟用 appliance mode |
| Prod 可以連到 non-prod | 仍在使用預設路由表、缺少 blackhole 路由令流量經出口或檢查 VPC 繞回，或匯總路由太廣 | 已停用預設關聯及傳播；每個隔離路由表都有 blackhole 路由 |
| 跨區域流量失敗 | 一方缺少靜態路由、對等互連未接受、peering 連接未關聯 | 兩個 transit gateway 上的靜態路由；對等互連狀態 |
| 大封包被丟棄 | MTU 不匹配，例如 VPN 為 1,500 位元組或 peering 遷移 | MTU 設定及 MSS clamping |

## 常見陷阱

| 陷阱 | 為何有問題 | 解決方法 |
| --- | --- | --- |
| 保留預設關聯及傳播 | 每個新連接都可以連到所有其他連接 | 停用兩者並管理路由表 |
| 某個可用區域缺少連接子網絡 | 該區域的工作負載無法連到 transit gateway | 每個使用中的區域連接一個子網絡 |
| 把工作負載放在連接子網絡 | 為工作負載更改網絡 ACL 會破壞 transit 路由 | 使用專用的 /28 連接子網絡 |
| 有狀態檢查沒有啟用 appliance mode | 不對稱流程被丟棄 | 啟用 appliance mode |
| 期望對等互連使用動態路由 | 路由永遠不會出現 | 在雙方加入靜態路由 |
| 跨帳戶 CIDR 重疊 | 路由衝突 | 使用中央 IP 位址規劃，例如 Amazon VPC IPAM |
| 忽略數據處理成本 | 帳單隨流量增長 | 為按 GB 收費建立模型；大流量的 VPC 配對改用 VPC 對等互連 |
| 為高可用性建立額外的 transit gateway | 增加成本及複雜度 | 每個區域一個 transit gateway 本身已設計為高可用 |

## 生產環境檢查清單

- [ ] Transit gateway 位於中央網絡帳戶，並透過 AWS RAM 在組織內共用。
- [ ] 已停用預設路由表關聯及傳播。
- [ ] 已為每個分段定義路由表，並在隔離環境之間設置 blackhole 路由。
- [ ] 每個使用中的可用區域都有專用的 /28 連接子網絡。
- [ ] 已為檢查及出口 VPC 連接啟用 appliance mode。
- [ ] 每個 transit gateway 使用唯一 ASN；每個對等互連都已設定靜態路由。
- [ ] 已為每個可連到的網絡更新 VPC 路由表。
- [ ] 已啟用流量日誌及丟棄封包的 CloudWatch 警報。
- [ ] 已檢查連接、路由及路由表的配額。
- [ ] 已檢視連接及數據處理的成本模型。
- [ ] 已記錄允許及封鎖路徑的連線測試。

## 參考資料

- [What is AWS Transit Gateway?](https://docs.aws.amazon.com/vpc/latest/tgw/what-is-transit-gateway.html)
- [How transit gateways work](https://docs.aws.amazon.com/vpc/latest/tgw/how-transit-gateways-work.html)
- [Transit gateway route tables](https://docs.aws.amazon.com/vpc/latest/tgw/tgw-route-tables.html)
- [Transit gateway VPC attachments](https://docs.aws.amazon.com/vpc/latest/tgw/tgw-vpc-attachments.html)
- [Transit gateway peering attachments](https://docs.aws.amazon.com/vpc/latest/tgw/tgw-peering.html)
- [Example: appliance in a shared services VPC and appliance mode](https://docs.aws.amazon.com/vpc/latest/tgw/how-transit-gateways-work.html#transit-gateway-appliance-support)
- [Example: isolated VPCs with shared services](https://docs.aws.amazon.com/vpc/latest/tgw/how-transit-gateways-work.html#transit-gateway-isolated-shared-resources)
- [Transit gateway design best practices](https://docs.aws.amazon.com/vpc/latest/tgw/tgw-best-design-practices.html)
- [Work with transit gateways (including sharing)](https://docs.aws.amazon.com/vpc/latest/tgw/working-with-transit-gateways.html)
- [Transit Gateway Flow Logs](https://docs.aws.amazon.com/vpc/latest/tgw/tgw-flow-logs.html)
- [Transit gateway quotas](https://docs.aws.amazon.com/vpc/latest/tgw/transit-gateway-quotas.html)
- [AWS Transit Gateway pricing](https://aws.amazon.com/transit-gateway/pricing/)
- [AWS Transit Gateway FAQs](https://aws.amazon.com/transit-gateway/faqs/)
- [What is AWS Cloud WAN?](https://docs.aws.amazon.com/network-manager/latest/cloudwan/what-is-cloudwan.html)
- [What is AWS Global Networks for Transit Gateways?](https://docs.aws.amazon.com/network-manager/latest/tgwnm/what-are-global-networks.html)
- [What is AWS Network Firewall?](https://docs.aws.amazon.com/network-firewall/latest/developerguide/what-is-aws-network-firewall.html)
- [Centralized egress to internet (AWS whitepaper)](https://docs.aws.amazon.com/whitepapers/latest/building-scalable-secure-multi-vpc-network-infrastructure/centralized-egress-to-internet.html)
- [Shareable AWS resources (AWS RAM)](https://docs.aws.amazon.com/ram/latest/userguide/shareable.html)
- [Enable or disable AWS Regions in your account](https://docs.aws.amazon.com/accounts/latest/reference/manage-acct-regions.html)
- [Create a transit gateway in AWS Transit Gateway](https://docs.aws.amazon.com/vpc/latest/tgw/create-tgw.html)
- [Create a VPC attachment in AWS Transit Gateway](https://docs.aws.amazon.com/vpc/latest/tgw/create-vpc-attachment.html)
- [Create a transit gateway route table in AWS Transit Gateway](https://docs.aws.amazon.com/vpc/latest/tgw/create-tgw-route-table.html)
- [Associate a transit gateway route table in AWS Transit Gateway](https://docs.aws.amazon.com/vpc/latest/tgw/associate-tgw-route-table.html)
- [Enable route propagation to a transit gateway route table in AWS Transit Gateway](https://docs.aws.amazon.com/vpc/latest/tgw/enable-tgw-route-propagation.html)
- [Create a static route in AWS Transit Gateway](https://docs.aws.amazon.com/vpc/latest/tgw/tgw-create-static-route.html)
- [View transit gateway route tables using AWS Transit Gateway](https://docs.aws.amazon.com/vpc/latest/tgw/view-tgw-route-tables.html)
- [Create a peering attachment in AWS Transit Gateway](https://docs.aws.amazon.com/vpc/latest/tgw/tgw-peering-create.html)
- [Accept or reject a peering attachment request in AWS Transit Gateway](https://docs.aws.amazon.com/vpc/latest/tgw/tgw-peering-accept-reject.html)
- [Add a route to a transit gateway route table using AWS Transit Gateway](https://docs.aws.amazon.com/vpc/latest/tgw/tgw-peering-add-route.html)
- [Create an AWS Transit Gateway Flow Logs record that publishes to Amazon S3](https://docs.aws.amazon.com/vpc/latest/tgw/flowlog-s3-create.html)
- [Manage subnet route tables](https://docs.aws.amazon.com/vpc/latest/userguide/WorkWithRouteTables.html)
- [Sharing your AWS resources (AWS RAM)](https://docs.aws.amazon.com/ram/latest/userguide/getting-started-sharing.html)
- [Creating a resource share in AWS RAM](https://docs.aws.amazon.com/ram/latest/userguide/working-with-sharing-create.html)
- [Terraform aws_ec2_transit_gateway resource](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/ec2_transit_gateway)
