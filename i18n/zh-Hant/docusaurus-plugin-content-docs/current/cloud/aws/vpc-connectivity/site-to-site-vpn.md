---
sidebar_position: 2
description: 如何設計、部署、監控及排解 AWS Site-to-Site VPN 連線，把內部部署網絡連接到 AWS，並附 Terraform 範例。
author: ShigureDD
tags:
  - AWS
  - Networking
  - VPN
  - Hybrid Connectivity
keywords:
  - AWS Site-to-Site VPN
  - IPsec
  - IKEv2
  - customer gateway
  - virtual private gateway
  - transit gateway
  - BGP
  - ECMP
  - accelerated VPN
  - Terraform
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# AWS Site-to-Site VPN

AWS Site-to-Site VPN 在你的內部部署網絡（或另一個雲端）與 AWS 之間建立加密的 IPsec 通道。這是把私有、可路由的連線接入 VPC 最快的方法：幾分鐘內就可以運作，使用你現有的互聯網連線，亦可以作為 AWS Direct Connect 的後備路徑。

本頁涵蓋組件、路由選擇、通道選項、高吞吐量設計、Terraform 設定、監控，以及你最可能遇到的問題。VPC 基礎請參閱 [Amazon VPC](/docs/cloud/aws/vpc-connectivity/vpc)，而大部分 VPN 連線應該接入的中樞請參閱 [AWS Transit Gateway](/docs/cloud/aws/vpc-connectivity/transit-gateway)。

已於 2026 年 12 月對照官方文件核實。

## 適用情況

- 你需要從資料中心、辦公室或另一個雲端，以加密連線接入一個或多個 VPC，而且可以經互聯網連到 AWS。
- 你需要 Direct Connect 的後備路徑，或在 Direct Connect 線路開通期間作臨時方案。
- 你需要在 Direct Connect 之上再加密（Private IP VPN，見下文）。
- 你的吞吐量需求可以由少量通道滿足：每條標準通道最高 1.25 Gbps，每條大頻寬通道最高 5 Gbps，在 transit gateway 上配合 ECMP 可以更高。

## 不適用情況

- 你需要穩定的延遲及可預測的吞吐量，以承載大量而持續的流量。請使用 Direct Connect，並可選擇以 VPN 作後備。
- 你需要為個別使用者及手提電腦提供遠端存取。請改用 AWS Client VPN。
- 你只需要在 AWS 內把 VPC 互相連接。請使用 VPC peering、Transit Gateway 或 AWS PrivateLink，而不是在 VPC 之間建立 VPN 通道。
- 你的內部部署裝置只支援 policy-based VPN，而且你需要多組 traffic selector。AWS Site-to-Site VPN 是 route-based；policy-based 裝置可以連接，但每條通道只支援一組 security association（SA），所以必須使用單一 0.0.0.0/0（或匯總）traffic selector。

## 組件

| 組件 | 說明 |
| --- | --- |
| Customer gateway 裝置 | 你這一端終結 IPsec 的實體或軟件路由器或防火牆。 |
| Customer gateway | 描述你的裝置的 AWS 資源：其公用 IP 位址（Private IP VPN 則為私有 IP）、BGP ASN，以及可選的憑證。 |
| Virtual private gateway（VGW） | AWS 一端的 VPN 集線器，只附加到一個 VPC。預設 Amazon 端 ASN 為 64512，建立後不能更改。 |
| Transit gateway | 區域性中樞，可以終結 VPN 連線並路由到多個 VPC。ECMP、accelerated VPN 及大頻寬通道都需要它。 |
| VPN 連線 | Customer gateway 與 VGW 或 transit gateway 之間的連結。每條連線都有兩條通道。 |
| VPN 通道 | 一條擁有獨立 AWS 公用 IP 位址的 IPsec 通道。兩條通道終結於不同的可用區域。 |

你可以更改現有 VPN 連線的目標閘道，例如由 virtual private gateway 改為 transit gateway，而毋須重新建立 customer gateway。

### 每條連線兩條通道

每條 VPN 連線提供兩條通道，讓 AWS 可以在維護其中一個通道端點時，由另一條繼續承載流量。請在你的裝置上設定兩條通道。流量由 AWS 流向你的網絡時，AWS 會偏好其中一條通道；使用 BGP 時可以透過 AS path prepending 或 MED 影響選擇，而在 transit gateway 上使用 ECMP 則可以同時使用兩條通道。

## 架構

具韌性的設計使用兩部 customer gateway 裝置，每部各有一條 VPN 連線（合共四條通道），終結於 transit gateway，再路由到各工作負載 VPC。

```mermaid
flowchart LR
  subgraph OnPrem["On-premises 10.100.0.0/16"]
    CGW1["Customer gateway device 1<br/>203.0.113.10"]
    CGW2["Customer gateway device 2<br/>203.0.113.20"]
  end
  subgraph AWS["AWS ap-east-1"]
    VPN1["VPN connection 1<br/>tunnels in AZ a and AZ b"]
    VPN2["VPN connection 2<br/>tunnels in AZ a and AZ b"]
    TGW["Transit gateway<br/>ECMP enabled"]
    VPCA["Prod VPC 10.10.0.0/16"]
    VPCB["Shared services VPC 10.20.0.0/16"]
  end
  CGW1 -- "2 IPsec tunnels, BGP" --> VPN1
  CGW2 -- "2 IPsec tunnels, BGP" --> VPN2
  VPN1 --> TGW
  VPN2 --> TGW
  TGW --> VPCA
  TGW --> VPCB
```

## 路由：靜態或 BGP

| | 靜態路由 | 動態路由（BGP） |
| --- | --- | --- |
| 路由如何取得 | 你在 VPN 連線及裝置上加入路由。 | 透過每條通道內的 BGP 工作階段交換路由。 |
| 容錯移轉 | 依賴 dead peer detection 及裝置。 | 通道中斷時 BGP 會撤回路由。 |
| Transit gateway 上的 ECMP | 不支援。 | 支援。 |
| 適用於 | 裝置不支援 BGP。 | 幾乎所有情況；只要裝置支援，AWS 建議使用 BGP。 |

需要注意：

- 如果連線選用 BGP，就不能為該連線加入靜態路由。
- 在 virtual private gateway 上，對於相同的前綴，靜態路由優先於 BGP 學到的路由。
- 不支援 BGP multipath 的 AS path relax，因此由不同 ASN 宣告的 VPN 連線之間不能使用 ECMP。
- 使用 VGW 時，請在 VPC 路由表啟用路由傳播，讓學到的路由自動出現。使用 transit gateway 時，請把 VPN 附件傳播到需要內部部署路由的 transit gateway 路由表。

## 通道選項

你可以在建立連線時按通道設定選項，或之後修改（修改通道可能令該通道的連線中斷最多數分鐘，因此請一次只改一條通道）。預設值較寬鬆，讓大部分裝置都可以連線；請按你的保安標準收緊。

| 選項 | 預設值 | 備註 |
| --- | --- | --- |
| IKE versions | ikev1, ikev2 | 建議只用 IKEv2。AWS 強烈建議使用 IKEv2。 |
| Phase 1 DH groups | 2, 14 to 24 | 限制為較強的群組，例如 14、19、20。 |
| Phase 2 DH groups | 2, 5, 14 to 24 | 建議與 phase 1 相同。 |
| Encryption algorithms | AES128, AES256, AES128-GCM-16, AES256-GCM-16 | 選擇 AES256 或 AES256-GCM-16。 |
| Integrity algorithms | SHA1, SHA2-256, SHA2-384, SHA2-512 | 移除 SHA1。 |
| Phase 1 lifetime | 28,800 秒 | 範圍 900 至 28,800。 |
| Phase 2 lifetime | 3,600 秒 | 範圍 900 至 3,600。 |
| DPD timeout | 40 秒 | 最少 30。 |
| DPD timeout action | Clear | Clear、None 或 Restart。 |
| Startup action | Add | Add 會等待你的裝置發起。Start 由 AWS 發起，需要 customer gateway 有 IP 位址。 |
| Inside tunnel CIDR | 從 169.254.0.0/16 分配 | 每條通道一個 /30。部分範圍（例如 169.254.169.252/30）已保留。 |
| Pre-shared key | 自動產生 | 8 至 64 個字元，不能以 0 開頭。可以儲存在 AWS Secrets Manager。 |
| Tunnel logging | 關閉 | 把 IKE、IPsec、DPD 及 BGP 日誌以 JSON 或文字格式傳送到 CloudWatch Logs。 |
| Tunnel endpoint lifecycle control | 關閉 | 讓你選擇 AWS 在維護期間何時替換通道端點。 |

身份驗證使用 pre-shared key，或來自 AWS Private Certificate Authority 的私有憑證。AWS 亦有文件說明 IKEv2 的後量子混合金鑰交換（RFC 9370 配合 ML-KEM）；啟用前請確認你的裝置支援。

## Accelerated VPN

Accelerated VPN 連線會經 AWS Global Accelerator 把流量由你的裝置送到最近的 AWS 邊緣位置，再經 AWS 全球網絡傳送。當你的站點距離 AWS 區域很遠，或互聯網路徑不穩定時會有幫助。

- 只支援 transit gateway 附件，不支援 virtual private gateway。
- AWS 為連線建立及管理兩個 accelerator；你看不到亦毋須管理它們。
- 不能為現有連線開啟或關閉加速。請改為建立新連線。
- 必須使用 NAT traversal，而且必須由你的裝置發起 IKE。
- 不支援經 Direct Connect public virtual interface 使用。
- 不能與大頻寬通道同時使用。

## 大頻寬通道

大頻寬通道（Large bandwidth tunnels）每條通道最高支援 5 Gbps，標準通道則最高 1.25 Gbps。

- 只適用於 transit gateway 或 AWS Cloud WAN 上的 VPN 連線，不適用於 virtual private gateway。
- 連線的兩條通道使用相同的頻寬設定。
- 不能與 accelerated VPN 同時使用。
- Customer gateway 必須有固定 IP 位址。
- 可以修改現有連線的頻寬。
- 每小時價格比標準連線高。
- 在 ap-east-1 及 ap-southeast-1 可用（撰寫本文時，文件只列出 ap-southeast-4、ca-west-1、eu-central-2、il-central-1 及 me-central-1 不支援）。

## 在 Transit Gateway 上以 ECMP 實現 active/active

如要超越單一通道，請在 transit gateway 上啟用 `vpn_ecmp_support`，並在每條連線使用 BGP。Transit gateway 會把流量分散到所有以相同屬性宣告同一前綴的通道。例如，兩條連線各有兩條大頻寬通道，合共最高可提供 20 Gbps 頻寬。每個個別流量仍然只走一條通道，因此單一流量受限於一條通道的容量。

要求：每條連線都使用動態路由、你的裝置宣告相同的 ASN，而如果你亦希望由內部部署到 AWS 的流量平均分配，就要在裝置上啟用 ECMP。

## 經 Direct Connect 的 Private IP VPN

Private IP VPN 在 Direct Connect transit virtual interface 上運行 IPsec，通道外部位址使用私有 IP 位址（RFC 1918 或 RFC 6598），而不是公用位址。你同時得到 Direct Connect 的私有路徑及 IPsec 加密。

- 需要與 transit gateway 關聯的 Direct Connect gateway，以及 transit virtual interface。
- VPN 連線的外部 IP 位址類型為 `PrivateIpv4`；不支援 IPv6 外部位址。
- 路由上限比單純 Direct Connect 高：由 transit gateway 到你的裝置 5,000 條，由你的裝置到 AWS 1,000 條，而 transit virtual interface 則為 200 條及 100 條。
- 在所有提供 Site-to-Site VPN 的區域都支援。

## 與 Direct Connect 及 Client VPN 比較

| | Site-to-Site VPN | AWS Direct Connect | AWS Client VPN |
| --- | --- | --- | --- |
| 用途 | 網絡對網絡 | 經專用私有連線的網絡對網絡 | 個別使用者連到 AWS |
| 傳輸 | 經互聯網或 Direct Connect 的 IPsec | 經 Direct Connect 位置的專用或託管連線 | 由 OpenVPN-based 用戶端建立 TLS |
| 加密 | 一律加密（IPsec） | 本身不加密；專用連線可用 MACsec，或在其上使用 Private IP VPN | 一律加密（TLS） |
| 吞吐量 | 每條標準通道 1.25 Gbps，每條大頻寬通道 5 Gbps，配合 ECMP 更高 | 視乎連接埠速度 | 按連線計，適合使用者流量 |
| 部署時間 | 數分鐘 | 數日至數星期（實體開通） | 數分鐘至數小時 |
| 典型角色 | 小型站點的主要連線，Direct Connect 的後備 | 大量或對延遲敏感流量的主要連線 | 遠端員工存取 |

Site-to-Site VPN 在 Azure 的對應服務是 VPN gateway 連線；概念（兩條通道或 active/active 執行個體、BGP、IPsec 原則）大致相同。

## 區域可用性

| 區域 | Site-to-Site VPN | Accelerated VPN | 大頻寬通道 |
| --- | --- | --- | --- |
| ap-east-1（香港） | 可用 | 列於 VPN FAQ | 可用 |
| ap-southeast-1（新加坡） | 可用 | 列於 VPN FAQ | 可用 |

根據 VPN FAQ，Site-to-Site VPN 及 Private IP VPN 在標準 AWS 分區的所有商業區域都可用。中國區域（北京及寧夏）屬於獨立營運的 aws-cn 分區；當地的可用性請查閱 Amazon Web Services China 文件。本頁中有區域限制的功能是大頻寬通道：撰寫本文時，ap-southeast-4、ca-west-1、eu-central-2、il-central-1 及 me-central-1 不提供。ap-east-1 是需要選擇加入（opt-in）的區域：在那裏建立資源前，請先為帳戶啟用該區域。本頁未核實其他區域；依賴某項功能前，請查閱官方區域列表。

## 使用 Terraform 逐步設定

以下範例僅供說明。請把佔位 ID、位址及 ASN 換成你自己的值，執行 `terraform plan`，並在套用任何變更前檢查計劃。

### 1. 先決條件

- 已選擇加入的區域（本文範例使用 ap-east-1）。
- 已建立路由表的 transit gateway（見 [AWS Transit Gateway](/docs/cloud/aws/vpc-connectivity/transit-gateway)），或用於 VGW 方案的 VPC。
- 每部 customer gateway 裝置的公用 IP 位址（固定），以及你這一端的 ASN。請使用私有 ASN，例如 65010。
- 與 VPC CIDR 不重疊的內部部署 CIDR。

### 2. Provider 及變數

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

variable "transit_gateway_id" {
  type        = string
  description = "Existing transit gateway, for example tgw-0123456789abcdef0"
}

variable "onprem_route_table_id" {
  type        = string
  description = "Transit gateway route table that the VPN attachment is associated with"
}

variable "prod_route_table_id" {
  type        = string
  description = "Transit gateway route table that should learn the on-premises routes"
}
```

### 3. Customer gateway、日誌群組及 transit gateway 上的 VPN 連線

```hcl
resource "aws_customer_gateway" "dc1" {
  bgp_asn     = 65010
  ip_address  = "203.0.113.10"
  type        = "ipsec.1"
  device_name = "dc1-fw-01"

  tags = {
    Name = "dc1-fw-01"
  }
}

# Prefix with /aws/vendedlogs/ to avoid the log group resource policy size limit
resource "aws_cloudwatch_log_group" "vpn" {
  name              = "/aws/vendedlogs/vpn/dc1"
  retention_in_days = 30
}

resource "aws_vpn_connection" "dc1" {
  customer_gateway_id   = aws_customer_gateway.dc1.id
  transit_gateway_id    = var.transit_gateway_id
  type                  = "ipsec.1"
  static_routes_only    = false        # BGP
  tunnel_bandwidth      = "standard"   # "large" for up to 5 Gbps per tunnel
  preshared_key_storage = "SecretsManager"

  tunnel1_ike_versions                 = ["ikev2"]
  tunnel1_phase1_encryption_algorithms = ["AES256"]
  tunnel1_phase1_integrity_algorithms  = ["SHA2-256"]
  tunnel1_phase1_dh_group_numbers      = [14, 19, 20]
  tunnel1_phase2_encryption_algorithms = ["AES256"]
  tunnel1_phase2_integrity_algorithms  = ["SHA2-256"]
  tunnel1_phase2_dh_group_numbers      = [14, 19, 20]
  tunnel1_dpd_timeout_action           = "restart"
  tunnel1_startup_action               = "start"

  tunnel1_log_options {
    cloudwatch_log_options {
      log_enabled       = true
      log_group_arn     = aws_cloudwatch_log_group.vpn.arn
      log_output_format = "json"
    }
  }

  tunnel2_ike_versions                 = ["ikev2"]
  tunnel2_phase1_encryption_algorithms = ["AES256"]
  tunnel2_phase1_integrity_algorithms  = ["SHA2-256"]
  tunnel2_phase1_dh_group_numbers      = [14, 19, 20]
  tunnel2_phase2_encryption_algorithms = ["AES256"]
  tunnel2_phase2_integrity_algorithms  = ["SHA2-256"]
  tunnel2_phase2_dh_group_numbers      = [14, 19, 20]
  tunnel2_dpd_timeout_action           = "restart"
  tunnel2_startup_action               = "start"

  tunnel2_log_options {
    cloudwatch_log_options {
      log_enabled       = true
      log_group_arn     = aws_cloudwatch_log_group.vpn.arn
      log_output_format = "json"
    }
  }

  tags = {
    Name = "vpn-dc1"
  }
}
```

#### 主控台步驟 {#console-create-vpn-tgw}

1. 開啟 Amazon VPC 主控台 https://console.aws.amazon.com/vpc/ ，並在區域選擇器中選擇 Asia Pacific (Hong Kong) ap-east-1。
2. 選擇 **Customer gateways**，然後選擇 **Create customer gateway**（建立 customer gateway）。在 **Name tag** 輸入 `dc1-fw-01`。在 **BGP ASN** 輸入 `65010`。在 **IP address type** 選擇 IPv4，並在 **IP address** 輸入 `203.0.113.10`。在 **Device** 輸入 `dc1-fw-01`。選擇 **Create customer gateway**。
3. 在 ap-east-1 開啟 CloudWatch 主控台 https://console.aws.amazon.com/cloudwatch/ 。選擇 **Log Management**，然後選擇 **Actions**、**Create log group**。輸入 `/aws/vendedlogs/vpn/dc1`，並選擇 **Create log group**。在新日誌群組的 **Retention** 欄中選擇目前的設定，例如 **Never expire**。在 **Retention setting** 的 **Expire events after** 選擇 30 天，然後選擇 **Save**。
4. 返回 VPC 主控台，選擇 **Site-to-Site VPN connections**，然後選擇 **Create VPN connection**（建立 VPN 連線）。
5. 在 **Name tag** 輸入 `vpn-dc1`。在 **Target gateway type** 選擇 **Transit gateway**，並選擇你的 transit gateway。
6. 在 **Customer gateway** 選擇 **Existing**，然後在 **Customer gateway ID** 選擇 `dc1-fw-01`。
7. 在 **Routing options** 選擇 **Dynamic (requires BGP)**。
8. 在 pre-shared key 儲存類型選擇 **Secrets Manager**。
9. 在 **Tunnel inside IP version** 選擇 **IPv4**。**Outside IP address type** 保留 **PublicIpv4**。
10. 在 **Tunnel options** 下，為每條通道選擇 **Edit tunnel options**。把 IKE 版本限制為 IKEv2，phase 1 及 phase 2 加密限制為 AES256，完整性演算法限制為 SHA2-256，DH group 限制為 14、19 及 20。把 DPD 逾時動作設為 restart，啟動動作設為 start。官方主控台程序沒有列出此面板的欄位名稱（未按現行主控台核實）。
11. 在同一組通道選項中，使用 **VPN logging** 選項，把兩條通道的通道活動日誌以 **json** 格式傳送到 `/aws/vendedlogs/vpn/dc1`。
12. 保留標準通道頻寬。本文不涵蓋大頻寬通道的主控台欄位（未按現行主控台核實）。
13. 選擇 **Create VPN connection**。建立過程可能需時數分鐘。Transit gateway 上的 VPN 附件會隨連線一併建立。

如日後要更改通道選項或日誌設定，請選取該連線，選擇 **Actions**、**Modify VPN tunnel options**，並在 **VPN tunnel outside IP address** 下選擇一條通道。每次只更改一條通道，因為更改會令該通道中斷數分鐘。如連線由 Terraform 管理，請改在程式碼中作出這些更改，否則下一次 `terraform apply` 會把它們還原。

### 4. 把 VPN 附件接入 transit gateway 路由表

當 transit gateway 停用了預設關聯及傳播（建議做法），請明確地關聯及傳播 VPN 附件。

```hcl
resource "aws_ec2_transit_gateway_route_table_association" "dc1" {
  transit_gateway_attachment_id  = aws_vpn_connection.dc1.transit_gateway_attachment_id
  transit_gateway_route_table_id = var.onprem_route_table_id
}

# Prod VPCs learn the on-premises prefixes that dc1 advertises over BGP
resource "aws_ec2_transit_gateway_route_table_propagation" "dc1_to_prod" {
  transit_gateway_attachment_id  = aws_vpn_connection.dc1.transit_gateway_attachment_id
  transit_gateway_route_table_id = var.prod_route_table_id
}
```

然後確保 VPC 子網路由表把內部部署 CIDR（例如 10.100.0.0/16）送往 transit gateway。

#### 主控台步驟 {#console-tgw-vpn-association}

1. 在 ap-east-1 的 Amazon VPC 主控台中，選擇 **Transit Gateway Attachments**，找出資源為 `vpn-dc1` 的附件。
2. 選擇 **Transit Gateway Route Tables**，並選取內部部署路由表。在 **Associations** 分頁選擇 **Create association**，選擇該 VPN 附件，然後選擇 **Create association**。
3. 選取 prod 路由表，選擇 **Actions**、**Create propagation**。選擇該 VPN 附件，然後選擇 **Create propagation**。
4. 選擇 **Route tables**，並選取一個 VPC 子網路由表。在 **Routes** 分頁選擇 **Edit routes**，然後選擇 **Add route**。在 **Destination** 輸入 `10.100.0.0/16`。在 **Target** 選擇你的 transit gateway。選擇 **Save changes**。
5. BGP 建立後，選取 prod transit gateway 路由表，確認內部部署前綴以傳播路由的形式出現。

### 5. 替代方案：單一 VPC 使用 virtual private gateway 及靜態路由

只在單一 VPC，或裝置不能執行 BGP 時使用。

```hcl
variable "vpc_id" {
  type = string
}

variable "private_route_table_id" {
  type = string
}

resource "aws_vpn_gateway" "this" {
  vpc_id          = var.vpc_id
  amazon_side_asn = 64512

  tags = {
    Name = "vgw-prod"
  }
}

resource "aws_vpn_connection" "static" {
  vpn_gateway_id      = aws_vpn_gateway.this.id
  customer_gateway_id = aws_customer_gateway.dc1.id
  type                = "ipsec.1"
  static_routes_only  = true
}

resource "aws_vpn_connection_route" "onprem" {
  vpn_connection_id      = aws_vpn_connection.static.id
  destination_cidr_block = "10.100.0.0/16"
}

resource "aws_vpn_gateway_route_propagation" "private" {
  vpn_gateway_id = aws_vpn_gateway.this.id
  route_table_id = var.private_route_table_id
}
```

#### 主控台步驟 {#console-vgw-static}

1. 在 ap-east-1 的 Amazon VPC 主控台中，選擇 **Virtual private gateways**，然後選擇 **Create virtual private gateway**（建立 virtual private gateway）。
2. 在 **Name tag** 輸入 `vgw-prod`。在 **Autonomous System Number (ASN)** 選擇 **Custom ASN**，並輸入 `64512`。選擇 **Create virtual private gateway**。
3. 選取 `vgw-prod`，選擇 **Actions**、**Attach to VPC**。在 **Available VPCs** 選擇你的 VPC，然後選擇 **Attach to VPC**。
4. 選擇 **Site-to-Site VPN connections**，然後選擇 **Create VPN connection**。在 **Target gateway type** 選擇 **Virtual private gateway**，並選擇 `vgw-prod`。在 **Customer gateway** 選擇 **Existing**，並選擇 `dc1-fw-01`。
5. 在 **Routing options** 選擇 **Static**。在 **Static IP Prefixes** 輸入 `10.100.0.0/16`。選擇 **Create VPN connection**。
6. 選擇 **Route tables**，並選取私有路由表。在 **Route propagation** 分頁選擇 **Edit route propagation**。為 `vgw-prod` 選取 **Propagate**，然後選擇 **Save**。
7. 通道建立後，確認私有路由表顯示 10.100.0.0/16，目標為 `vgw-prod`。

### 6. 設定內部部署裝置

AWS 為多個廠商提供範例設定。可以從主控台下載（VPN connection，Download configuration），或使用 CLI：

```bash
# List supported device types and note the VpnConnectionDeviceTypeId
aws ec2 get-vpn-connection-device-types --region ap-east-1

# Download the sample configuration for your connection
aws ec2 get-vpn-connection-device-sample-configuration \
  --vpn-connection-id vpn-0123456789abcdef0 \
  --vpn-connection-device-type-id 1a2b3c4d \
  --internet-key-exchange-version ikev2 \
  --region ap-east-1 \
  --query VpnConnectionDeviceSampleConfiguration \
  --output text > dc1-vpn-config.txt
```

範例包含通道外部 IP、內部 /30 位址及 BGP 鄰居。如果你設定了自訂通道選項，請修改範例，令提案完全相符。

#### 主控台步驟 {#console-download-config}

1. 在 ap-east-1 的 Amazon VPC 主控台中，選擇 **Site-to-Site VPN connections**，並選取 `vpn-dc1`。
2. 選擇 **Download configuration**（下載設定）。
3. 選擇裝置的 **Vendor**、**Platform**、**Software** 及 **IKE version**。如裝置不在清單內，請選擇 **Generic**。
4. 選擇 **Download**。
5. 編輯檔案，令其提案與你的通道選項相符。在大部分區域，範例指定 AES128、SHA1 及 DH group 2。檔案亦包含 pre-shared key，因此請把它當作機密存放。

### 7. 驗證

```bash
aws ec2 describe-vpn-connections \
  --vpn-connection-ids vpn-0123456789abcdef0 \
  --query "VpnConnections[0].VgwTelemetry[].{ip:OutsideIpAddress,status:Status,routes:AcceptedRouteCount,msg:StatusMessage}" \
  --region ap-east-1
```

兩條通道都應顯示 `UP`，而 BGP 連線的已接受路由數目應大於零。然後由內部部署主機到 VPC 內的執行個體進行端對端測試，並確保 security group 及 network ACL 允許 ICMP。

#### 主控台步驟 {#console-verify-vpn}

1. 在 ap-east-1 的 Amazon VPC 主控台中，選擇 **Site-to-Site VPN connections**，並選取 `vpn-dc1`。在通道詳細資料中確認兩條通道的狀態均為 `Up`（未按現行主控台核實）。
2. 在 ap-east-1 開啟 CloudWatch 主控台。選擇 **Metrics**、**All metrics**，然後選擇 **VPN** 命名空間及 **VPN Tunnel Metrics**。確認兩個通道 IP 位址的 `TunnelState` 均為 1。
3. 如在 transit gateway 上使用 BGP，請選取接收傳播的 transit gateway 路由表，確認內部部署前綴存在。

## 配額及限制

每個帳戶每個區域的數值，按 2026 年 12 月的文件。

| 項目 | 數值 | 可調整 |
| --- | --- | --- |
| Customer gateways | 50 | 是 |
| Virtual private gateways | 5 | 是 |
| Site-to-Site VPN 連線 | 50 | 是 |
| 每個 virtual private gateway 的 VPN 連線 | 10 | 是 |
| Accelerated VPN 連線 | 10 | 是 |
| 大頻寬通道連線 | 50 | 是 |
| 由 customer gateway 宣告到 VGW 的動態路由 | 100 | 否 |
| 由 VGW 宣告到 customer gateway 的路由 | 1,000 | 否 |
| 由 customer gateway 宣告到 transit gateway 的動態路由 | 1,000 | 否 |
| 由 transit gateway 宣告到 customer gateway 的路由 | 5,000 | 否 |
| VGW 上 VPN 連線的靜態路由 | 100 | 否 |
| 每條標準通道頻寬 | 最高 1.25 Gbps，每秒 140,000 個封包 | 否 |
| 每條大頻寬通道頻寬 | 最高 5 Gbps，每秒 400,000 個封包 | 否 |
| 最大 MTU / MSS | 1,446 位元組 / 1,406 位元組 | 否 |

其他限制：不支援 jumbo frames 及 path MTU discovery；virtual private gateway 上的連線不支援 IPv6；而單一連線只能承載 IPv4 或 IPv6 內部流量，不能兩者兼備。

## 成本備註

Site-to-Site VPN 按每條 VPN 連線每小時計費（不足一小時亦按一小時計），另加由 AWS 傳出的標準數據傳輸費用。可能另有以下費用：

- 大頻寬通道連線的每小時收費較高。
- Accelerated VPN 另加兩個受管 accelerator 的每小時費用，以及 Global Accelerator 數據傳輸附加費。
- 通道外部 IP 會產生公用 IPv4 位址費用。
- 在 transit gateway 上，除 VPN 費用外，VPN 附件亦按每附件每小時及每 GB 處理量計費。
- 通道日誌的 CloudWatch Logs 擷取及儲存費用。

請參閱 AWS VPN 定價頁面，了解 ap-east-1 及 ap-southeast-1 的最新價格。即使兩條通道都中斷，忘記刪除的連線仍會繼續計費。

## 保安最佳實踐

- 把通道選項限制為 IKEv2、AES256 或 AES256-GCM-16、SHA2，以及 DH group 14 或以上。移除較弱的預設值。
- 把 pre-shared key 儲存在 AWS Secrets Manager，或使用 AWS Private Certificate Authority 的憑證驗證。
- 切勿把 pre-shared key 以純文字提交到 Terraform 程式碼或狀態檔；如果必須設定，請標記為 sensitive，並保護狀態檔後端。
- 過濾 transit gateway 或 VGW 學到的路由：只把內部部署路由傳播到需要它們的路由表。
- 在工作負載子網套用 security group 及 network ACL；VPN 本身不會過濾流量。
- 限制 `ec2:ModifyVpnTunnelOptions`、`ec2:DeleteVpnConnection` 及 `ec2:GetVpnConnectionDeviceSampleConfiguration`（範例包含金鑰）等 IAM 權限。
- 開啟通道日誌，並把日誌集中存放在中央帳戶。

## 監控

CloudWatch 在 `AWS/VPN` 命名空間發佈 Site-to-Site VPN 指標，保留 15 個月。

| 指標 | 意思 |
| --- | --- |
| `TunnelState` | 通道運作中（靜態）或 BGP 已建立（動態）時為 1，否則為 0。使用 `VpnId` 維度時，介乎 0 與 1 之間的數值表示至少有一條通道未運作。 |
| `TunnelDataIn` | 經通道從你那一端接收的位元組。 |
| `TunnelDataOut` | 經通道傳送到你那一端的位元組。 |

維度為 `VpnId` 及 `TunnelIpAddress`。一個實用的警報是當連線的 `TunnelState` 最小值低於 1 時觸發，因為這代表即使流量仍然暢通，你已失去備援。

```hcl
resource "aws_cloudwatch_metric_alarm" "dc1_tunnel_down" {
  alarm_name          = "vpn-dc1-tunnel-down"
  namespace           = "AWS/VPN"
  metric_name         = "TunnelState"
  dimensions          = { VpnId = aws_vpn_connection.dc1.id }
  statistic           = "Minimum"
  period              = 300
  evaluation_periods  = 2
  comparison_operator = "LessThanThreshold"
  threshold           = 1
  treat_missing_data  = "breaching"
  alarm_description   = "At least one tunnel of vpn-dc1 is down"
}
```

CloudWatch Logs 中的通道日誌會顯示 IKE 協商、IPsec SA、DPD 及 BGP 事件。日誌功能不另收 Site-to-Site VPN 費用，但會產生 CloudWatch Logs 費用。另外請開啟 AWS Health 的通道端點維護通知。

### 主控台步驟 {#console-tunnel-alarm}

1. 在 ap-east-1 開啟 CloudWatch 主控台 https://console.aws.amazon.com/cloudwatch/ 。
2. 在導覽窗格中展開 **Alarms**，並選擇 **All alarms**。選擇 **Create alarm**（建立警報），然後選擇 **Select metric**。
3. 選擇 **VPN**，然後選擇 **VPN Connection Metrics**。選取 `vpn-dc1` 及 **TunnelState** 指標，然後選擇 **Select metric**。
4. 在 **Statistic** 選擇 **Minimum**。在 **Period** 選擇 5 分鐘。
5. 在 **Whenever** 選擇 **Lower/Equal**，並輸入 `0.5`。此指標在連線層面的值為 0、0.5 或 1，因此這與 Terraform 中小於 1 的閾值效果相同。
6. 在 **Additional configuration** 下，把 **Datapoints to alarm** 設為 2 out of 2。把缺失數據視為違規（未按現行主控台核實）。
7. 選擇 **Next**。在 **Select an SNS topic** 下，選擇現有清單或 **New list**，然後選擇 **Next**。
8. 在警報名稱輸入 `vpn-dc1-tunnel-down`，在描述輸入 `At least one tunnel of vpn-dc1 is down`。選擇 **Next**。
9. 檢查設定，然後選擇 **Create alarm**。

## 容錯移轉測試

在正式流量依賴連線之前測試容錯移轉，並在裝置變更後重複測試。

1. 確認兩條通道都已運作，而且兩條都學到 BGP 路由。
2. 由內部部署到 VPC 內的執行個體開始持續測試（例如 ping 或長時間的 TCP 傳輸）。
3. 在你的裝置上關閉通道 1（關閉通道介面，或清除其 IKE 及 IPsec security association）。
4. 觀察連線的 `TunnelState` 跌至 0.5，並確認流量在只有短暫遺失後於通道 2 繼續。
5. 恢復通道 1，然後對通道 2 及第二部 customer gateway 裝置重複測試。

AWS 會在受管維護中定期替換通道端點，所以必須設定兩條通道。開啟 tunnel endpoint lifecycle control 後，你可以在自己選擇的時間接受待處理的替換，例如使用 `aws ec2 replace-vpn-tunnel --apply-pending-maintenance`，這亦是一個貼近實況的容錯移轉測試。

## 疑難排解

| 症狀 | 可能原因 | 檢查項目 |
| --- | --- | --- |
| Phase 1（IKE）無法建立 | IKE 版本、加密、完整性或 DH group 不符；pre-shared key 錯誤；對端 IP 錯誤 | 通道日誌中被拒絕的提案；裝置提案與通道選項是否一致；內部部署防火牆是否允許 UDP 500 及 4500 |
| Phase 1 已建立，phase 2（IPsec）失敗 | Phase 2 提案或 PFS group 不符；policy-based 裝置協商多於一組 SA | 按範例每條通道只用一組 traffic selector（0.0.0.0/0 或匯總範圍）；令 phase 2 DH group 相符 |
| 通道每隔數分鐘斷線 | DPD timeout 過於進取、互聯網不穩定，或 NAT 改變來源連接埠 | 兩端的 DPD 設定；裝置日誌；考慮 accelerated VPN |
| 通道已建立但 BGP 中斷 | 內部 /30 位址錯誤、ASN 不符、防火牆在通道內封鎖 TCP 179 | 範例中的 BGP 鄰居設定；內部 CIDR |
| BGP 已建立但沒有流量 | 缺少 VPC 路由或 transit gateway 路由、路由未傳播、security group 或 network ACL 封鎖 | 子網路由表；transit gateway 路由表的關聯及傳播；security group |
| 部分子網無法連線 | 內部部署與 VPC 的 CIDR 重疊 | 重新編址或使用 NAT；前綴重疊時以最精確的路由為準，結果通常不是你想要的 |
| 單向流量或隨機遺失 | 非對稱路由：流量由一條通道離開，經狀態防火牆由另一條通道返回 | 使用 AS path prepending 或 MED 偏好其中一條通道，或在防火牆啟用非對稱路由支援 |
| 小封包正常，大型傳輸停頓 | MTU 或 MSS 問題；超過 1,446 位元組並設有 DF 的封包被丟棄 | 在裝置上限制 TCP MSS（1,406 位元組或按演算法更低）；加密前先分段 |
| 吞吐量停留在約 1.25 Gbps | 單一標準通道上限，或單一流量 | 大頻寬通道；跨通道 ECMP；更多並行流量 |

## 常見陷阱

| 陷阱 | 影響 | 解決方法 |
| --- | --- | --- |
| 只設定一條通道 | AWS 維護會令你唯一的通道中斷 | 設定並監控兩條通道 |
| 只有一部 customer gateway 裝置 | 裝置故障即全面中斷 | 使用兩部裝置及兩條連線 |
| 在 transit gateway 上使用靜態路由 | 沒有 ECMP，容錯移轉較慢 | 使用 BGP |
| 保留預設通道選項 | SHA1 及 DH group 2 等弱演算法仍被允許 | 明確限制選項 |
| 期望標準通道超過 1.25 Gbps | 吞吐量達到上限 | 使用大頻寬通道或 ECMP |
| CIDR 重疊 | 路由衝突，流量消失 | 預先規劃 IP 位址 |
| 忘記 MSS clamping | 大封包被無聲丟棄 | 在裝置上限制 MSS |
| 為多個 VPC 選用 VGW | 一個 VGW 只服務一個 VPC | 使用 transit gateway |

## 正式環境檢查清單

- [ ] 兩部 customer gateway 裝置，各有一條 VPN 連線，四條通道全部運作。
- [ ] 每條連線使用 BGP；如需 active/active，在 transit gateway 啟用 ECMP。
- [ ] 通道選項限制為 IKEv2、AES256、SHA2、DH group 14 或以上。
- [ ] Pre-shared key 存放在 Secrets Manager，或使用憑證驗證。
- [ ] 已記錄內部部署及每個 VPC 不重疊的 CIDR。
- [ ] 已檢查 transit gateway 路由表的關聯及傳播。
- [ ] 已在裝置上設定 TCP MSS clamping。
- [ ] 已開啟通道日誌，並設定 `TunnelState` 的 CloudWatch 警報。
- [ ] AWS Health 通知已轉送到網絡團隊。
- [ ] 已為每條通道及每部裝置測試容錯移轉。
- [ ] 已按計劃的連線及路由數量檢查配額。
- [ ] 已對照 VPN 及 Transit Gateway 定價頁面檢視成本。

## 參考資料

- [What is AWS Site-to-Site VPN?](https://docs.aws.amazon.com/vpn/latest/s2svpn/VPC_VPN.html)
- [How AWS Site-to-Site VPN works](https://docs.aws.amazon.com/vpn/latest/s2svpn/how_it_works.html)
- [Tunnel options for your Site-to-Site VPN connection](https://docs.aws.amazon.com/vpn/latest/s2svpn/VPNTunnels.html)
- [Site-to-Site VPN routing options](https://docs.aws.amazon.com/vpn/latest/s2svpn/VPNRoutingTypes.html)
- [Static and dynamic routing](https://docs.aws.amazon.com/vpn/latest/s2svpn/vpn-static-dynamic.html)
- [Accelerated Site-to-Site VPN connections](https://docs.aws.amazon.com/vpn/latest/s2svpn/accelerated-vpn.html)
- [Private IP Site-to-Site VPN with Direct Connect](https://docs.aws.amazon.com/vpn/latest/s2svpn/private-ip-dx.html)
- [Site-to-Site VPN quotas](https://docs.aws.amazon.com/vpn/latest/s2svpn/vpn-limits.html)
- [Monitoring with Amazon CloudWatch](https://docs.aws.amazon.com/vpn/latest/s2svpn/monitoring-cloudwatch-vpn.html)
- [Site-to-Site VPN logs](https://docs.aws.amazon.com/vpn/latest/s2svpn/monitoring-logs.html)
- [Redundant Site-to-Site VPN connections](https://docs.aws.amazon.com/vpn/latest/s2svpn/vpn-redundant-connection.html)
- [Best practices for a customer gateway device](https://docs.aws.amazon.com/vpn/latest/s2svpn/cgw-best-practice.html)
- [Tunnel endpoint lifecycle control](https://docs.aws.amazon.com/vpn/latest/s2svpn/tunnel-endpoint-lifecycle.html)
- [Troubleshooting your customer gateway device](https://docs.aws.amazon.com/vpn/latest/s2svpn/Troubleshooting.html)
- [AWS VPN pricing](https://aws.amazon.com/vpn/pricing/)
- [AWS VPN FAQs](https://aws.amazon.com/vpn/faqs/)
- [What is AWS Direct Connect?](https://docs.aws.amazon.com/directconnect/latest/UserGuide/Welcome.html)
- [What is AWS Client VPN?](https://docs.aws.amazon.com/vpn/latest/clientvpn-admin/what-is.html)
- [Enable or disable AWS Regions in your account](https://docs.aws.amazon.com/accounts/latest/reference/manage-acct-regions.html)
- [get-vpn-connection-device-sample-configuration (AWS CLI)](https://docs.aws.amazon.com/cli/latest/reference/ec2/get-vpn-connection-device-sample-configuration.html)
- [Get started with AWS Site-to-Site VPN](https://docs.aws.amazon.com/vpn/latest/s2svpn/SetUpVPNConnections.html)
- [Modify AWS Site-to-Site VPN tunnel options](https://docs.aws.amazon.com/vpn/latest/s2svpn/modify-vpn-tunnel-options.html)
- [Enable AWS Site-to-Site VPN logs](https://docs.aws.amazon.com/vpn/latest/s2svpn/enable-logs.html)
- [Create Amazon CloudWatch alarms to monitor AWS Site-to-Site VPN tunnels](https://docs.aws.amazon.com/vpn/latest/s2svpn/creating-alarms-vpn.html)
- [View Amazon CloudWatch Logs metrics for AWS Site-to-Site VPN](https://docs.aws.amazon.com/vpn/latest/s2svpn/viewing-metrics.html)
- [Working with log groups and log streams](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/Working-with-log-groups-and-streams.html)
- [AWS Site-to-Site VPN attachments in AWS Transit Gateway](https://docs.aws.amazon.com/vpc/latest/tgw/tgw-vpn-attachments.html)
- [Associate a transit gateway route table in AWS Transit Gateway](https://docs.aws.amazon.com/vpc/latest/tgw/associate-tgw-route-table.html)
- [Enable route propagation to a transit gateway route table in AWS Transit Gateway](https://docs.aws.amazon.com/vpc/latest/tgw/enable-tgw-route-propagation.html)
- [Manage subnet route tables](https://docs.aws.amazon.com/vpc/latest/userguide/WorkWithRouteTables.html)
- [Terraform aws_vpn_connection resource](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/vpn_connection)
