---
sidebar_position: 1
description: 為生產環境設計 Amazon VPC：不重疊的 CIDR、橫跨三個 AZ 的三層子網、NAT、VPC endpoints、Flow Logs 及 Block Public Access。
author: ShigureDD
tags:
  - AWS
  - Networking
  - VPC
  - Terraform
keywords:
  - Amazon VPC
  - CIDR planning
  - subnets
  - NAT gateway
  - Regional NAT gateway
  - VPC endpoints
  - security groups
  - network ACL
  - VPC Flow Logs
  - VPC Block Public Access
  - VPC peering
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# Amazon VPC

這是我在 AWS 上部署生產工作負載時用作起點的 VPC 佈局：每個環境一個 VPC、CIDR 不與任何其他網絡衝突、三層子網分佈於三個 Availability Zone、以 NAT 處理對外流量、以 VPC endpoints 讓 AWS API 流量保持私有，並且由第一天起啟用 Flow Logs。範例使用 **ap-east-1（香港）**；本頁所有內容同樣適用於 **ap-southeast-1（新加坡）**。

已於 2026 年 12 月對照官方文件核實。

## 何時使用，何時不用

適合使用這個設計的情況：

- 你執行 EC2、ECS、EKS、RDS、ElastiCache 或 Lambda-in-VPC 等需要私有網絡的工作負載。
- 你預計日後要把 VPC 連接到其他 VPC 或內部部署網絡。
- 你想要一個可重複的基線，讓 Terraform module 按環境逐一建立。

以下情況你大概不需要自訂 VPC：

- 工作負載完全 serverless，從不接觸私有資源（API Gateway、VPC 以外的 Lambda、DynamoDB、S3）。在這種情況加入 VPC 只會增加 NAT 和 endpoint 成本。
- 短期的沙盒環境。預設 VPC 用來做實驗沒有問題，但不要讓它變成生產環境。

## 心智模型

| 概念 | 是甚麼 | 備註 |
| --- | --- | --- |
| Region | 一個地理區域，例如 `ap-east-1` | 一個 VPC 只存在於一個 Region。ap-east-1 是 opt-in Region，必須先在帳戶上啟用。 |
| Availability Zone (AZ) | Region 內一個或多個互相隔離的數據中心 | ap-east-1 和 ap-southeast-1 各有 3 個 AZ。 |
| VPC | 你的私有網絡，包含一個或多個 CIDR 區塊 | 橫跨 Region 內所有 AZ。 |
| Subnet | VPC CIDR 中位於單一 AZ 的一部分 | 子網永遠不會橫跨 AZ。「公有」或「私有」只取決於它的 route table。 |
| Route table | 決定子網流量去向的規則 | 公有子網：`0.0.0.0/0` 指向 internet gateway。私有子網：`0.0.0.0/0` 指向 NAT gateway，或完全沒有預設路由。 |

## 架構

```mermaid
flowchart TB
    Internet((Internet)) --> IGW[Internet gateway]
    subgraph VPC["VPC 10.20.0.0/16 in ap-east-1"]
        subgraph Public["Public subnets, one per AZ"]
            ALB[Application Load Balancer]
            NAT["NAT gateway per AZ"]
        end
        subgraph App["Private app subnets, one per AZ"]
            APP["ECS / EKS / EC2"]
        end
        subgraph Data["Isolated data subnets, one per AZ"]
            DB[("RDS / ElastiCache")]
        end
        S3EP["S3 gateway endpoint"]
    end
    IGW --> ALB
    ALB --> APP
    APP --> DB
    APP -->|"0.0.0.0/0"| NAT
    NAT --> IGW
    APP --> S3EP
    S3EP --> S3[(Amazon S3)]
```

- **公有層**：只放必須從互聯網被存取、或必須直接連到互聯網的東西：load balancer 和 zonal NAT gateway。不放應用程式執行個體。
- **私有應用層**：應用程式運算資源。對外互聯網經 NAT；AWS API 在合適時經 VPC endpoints。
- **隔離數據層**：資料庫和快取。完全沒有通往互聯網的路由。

## CIDR 規劃

先把這部分做好。之後更改 VPC CIDR 很麻煩，而重疊的網段會令 peering、Transit Gateway 路由和 VPN 無法運作。

1. **使用 RFC 1918 位址空間**（`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`）。VPC 的 IPv4 區塊大小可以介乎 `/16` 至 `/28`。
2. **永不重疊**：不要與其他 VPC、其他帳戶或內部部署網絡重疊。保留一張簡單的分配表（或使用下文的 IPAM）。例如：`10.20.0.0/16` 為 prod、`10.21.0.0/16` 為 staging、`10.22.0.0/16` 為 dev，並把 `10.0.0.0/12` 留給辦公室網絡。
3. **按增長預留子網大小**。AWS 會在每個子網保留 5 個位址（頭四個和最後一個），所以一個 `/24` 有 251 個可用位址。使用 VPC CNI 的 EKS 和 Lambda-in-VPC 會很快耗用位址，所以應用層要用較大的子網（例如 `/20`）。
4. **Secondary CIDR**：位址不夠時可以為 VPC 加入更多 IPv4 區塊（預設 5 個，可調高至 50 個），但最好不需要用到。
5. **Amazon VPC IP Address Manager (IPAM)**：當你有多個帳戶時，IPAM 可以從 pool 分配不重疊的 CIDR，並在整個 AWS Organization 追蹤使用情況。IPAM 有適用於單一 Region 和帳戶的 Free Tier，以及適用於多個 Region 或帳戶和私有 IPv4 管理的收費 Advanced Tier；詳見 VPC 定價頁面。

一個放得進 `10.20.0.0/16` 的佈局：

| 層 | AZ a | AZ b | AZ c |
| --- | --- | --- | --- |
| 公有 | `10.20.0.0/24` | `10.20.1.0/24` | `10.20.2.0/24` |
| 私有應用 | `10.20.16.0/20` | `10.20.32.0/20` | `10.20.48.0/20` |
| 隔離數據 | `10.20.64.0/24` | `10.20.65.0/24` | `10.20.66.0/24` |

`/16` 之內仍有未使用的空間：兩個小空隙（公有層之後的 `10.20.3.0` 至 `10.20.15.255`，以及數據層之後的 `10.20.67.0` 至 `10.20.79.255`），以及一大段 `10.20.80.0` 至 `10.20.255.255`，留待日後新增的層使用。

## 互聯網存取：IGW、NAT gateway 及 egress-only IGW

- **Internet gateway (IGW)**：每個 VPC 一個。當子網的 route table 把 `0.0.0.0/0` 指向 IGW，該子網就是公有子網。
- **NAT gateway（zonal）**：位於一個 AZ 的一個公有子網內，讓私有子網建立對外的 IPv4 連線。為了韌性，請**每個 AZ 建立一個 NAT gateway**，並讓每個私有 route table 指向同一 AZ 的 NAT gateway。共用一個 NAT gateway 較便宜，但如果它所在的 AZ 故障，所有 AZ 都會失去對外存取，而且其他 AZ 的流量要付跨 AZ 數據傳輸費用。
- **Regional NAT gateway**：2025 年 11 月於所有商業 Region 推出（因此包括 ap-east-1 和 ap-southeast-1）。單一 NAT gateway 橫跨多個 AZ：不需要公有子網，會自動擴展到你有網絡介面的 AZ（擴展最多可能需要 60 分鐘，期間流量以跨 AZ 方式處理），而且每個 AZ 支援的 IP 位址比 zonal 的多。它只支援公有連線（沒有私有 NAT），也不適用於受限 AZ。它省去了「每個 AZ 一個」的管理工作；不過我在每個環境切換前仍會比較它與 zonal NAT 的成本和行為。
- **Egress-only internet gateway**：IPv6 版本的「只出不入」存取。IPv6 位址是全球唯一的，所以 egress-only IGW 不做位址轉換，而是允許連線向外建立，並阻擋由互聯網發起的連線。

值得知道的 NAT gateway（zonal）事實：

- 頻寬由 5 Gbps 起，可擴展至 100 Gbps；封包速率由每秒 100 萬個擴展至每秒 1,000 萬個。
- 每個 IP 位址對每個唯一目的地最多可同時有 55,000 個連線。如果遇到 port allocation 錯誤，可加入 secondary IPv4 位址（每個 NAT gateway 最多 8 個）。
- NAT gateway 不能附加 security group。請用執行個體上的 security group 和 NACL 控制流量（為回程流量允許 ephemeral port `1024-65535`）。
- 經 VPC peering 連線，或經以 virtual private gateway 連接的 VPN 或 Direct Connect 進來的流量，不能使用 NAT gateway。來自 Transit Gateway 的流量則可以。

## Security group 與 network ACL 比較

| | Security group | Network ACL |
| --- | --- | --- |
| 附加於 | 網絡介面（執行個體、ALB、endpoint、RDS） | 子網 |
| 狀態 | Stateful：回程流量自動允許 | Stateless：回程流量（ephemeral port）必須明確允許 |
| 規則類型 | 只有 allow | allow 和 deny |
| 評估方式 | 所有規則一併評估 | 按編號順序評估；第一條符合的規則生效 |
| 參照 | 可參照其他 security group | 只能用 CIDR 範圍 |
| 預設配額 | 每個 group 60 條 inbound 及 60 條 outbound 規則 | 每個 NACL 20 條規則（可調高至 40） |

我的經驗法則：幾乎所有事情都用互相參照的 security group 處理（ALB SG 到 app SG 到 DB SG）。除非需要明確的 deny，例如封鎖已知的惡意網段，或合規上要求子網層級過濾，否則 NACL 保持預設的「全部允許」。

## VPC endpoints

| 類型 | 服務 | 成本 | 運作方式 |
| --- | --- | --- | --- |
| Gateway endpoint | 只限 Amazon S3 和 DynamoDB | 不另收費 | 在 route table 中加入 prefix-list 路由 |
| Interface endpoint (AWS PrivateLink) | 大部分 AWS 服務（ECR、SSM、Secrets Manager、CloudWatch Logs、STS 等） | 按每個 AZ 每小時收費，另加每 GB 處理費 | 在你選擇的每個子網建立一個帶私有 IP 的 ENI |

成本角度：每一個經 NAT gateway 離開的 byte 都會被收取 NAT 數據處理費。如果私有工作負載大量拉取 container image 或讀寫 S3，S3 gateway endpoint 免費，通常能削減 NAT 帳單的一大部分。至於其他服務，只有當流量大到足以抵銷每個 AZ 的每小時費用時，interface endpoint 才划算；請用你自己的流量對照 PrivateLink 定價頁面。

使用 private DNS 的 interface endpoint 需要在 VPC 同時開啟 `enableDnsSupport` 和 `enableDnsHostnames`。

## DNS

- `enableDnsSupport`（預設開啟）讓執行個體使用位於 VPC 基址加二的 Amazon Route 53 Resolver。
- `enableDnsHostnames`（你自行建立的 VPC 預設關閉）為執行個體提供 DNS hostname，private hosted zone 和 interface endpoint private DNS 都需要它。兩者都要開啟。
- 混合 DNS 請使用 **Route 53 Resolver endpoints**：**inbound** endpoint 讓內部部署 DNS 伺服器解析 VPC 和 private hosted zone 的名稱，**outbound** endpoint 加上 forwarding rule 則讓 VPC 解析內部部署網域。Resolver endpoint 的每個 IP 位址（ENI）每秒最多處理約 10,000 個 UDP 查詢。如果目標名稱伺服器回應慢或回應內容大，實際數字會較低；啟用 connection tracking 時（security group 規則較嚴格，或前面放了 Network Load Balancer），更可能跌至約 1,500。請把 IP 位址放在至少兩個 AZ，留意每個 IP 的 CloudWatch 指標，任何一個 ENI 超過約 50% 容量時就加入更多 IP 位址。
- 另外，送往 link-local 服務（位於 VPC 基址加二的 VPC Resolver、Instance Metadata Service、Amazon Time Sync NTP 及 Windows 授權服務）的流量合計限制為每秒 1,024 個封包，而且這個配額不能提高。繁忙的主機應在本機快取 DNS 回應。

混合連線的網絡部分請參閱 [Site-to-Site VPN](/docs/cloud/aws/vpc-connectivity/site-to-site-vpn)。

## VPC Flow Logs

Flow Logs 擷取 VPC、子網或 ENI 上網絡介面的 IP 流量 metadata，並發佈到 CloudWatch Logs、S3 或 Amazon Data Firehose。它們在流量路徑以外收集，所以不會影響吞吐量或延遲。我在每個 VPC 都以 `traffic_type = "ALL"` 啟用：被拒絕的流量反映 security group 設定錯誤，而被接受的流量則是事故期間需要的資料。

成本方面，長期 flow logs 送到 S3，只把經常查詢的部分以短保留期放在 CloudWatch Logs。兩者都按 vended logs 收費；詳見 CloudWatch 定價頁面。

## VPC Block Public Access

VPC Block Public Access (BPA) 於 2024 年 11 月在所有提供 Amazon VPC 的 Region 推出，是帳戶層級及 Region 層級的開關，用來阻擋經 internet gateway 和 egress-only internet gateway 的互聯網流量：

- **Bidirectional**：雙向阻擋流量。
- **Ingress-only**：阻擋進入的互聯網流量，但仍允許經 NAT gateway 和 egress-only internet gateway 向外連線。

然後你可以為確實需要互聯網存取的特定 VPC 或子網加入**例外 (exclusions)**（每個帳戶每個 Region 最多 50 個），例如面向互聯網的 VPC 的公有子網。對於永遠不應面向互聯網的帳戶（例如數據帳戶），這是很好的防護欄。

## 連接 VPC：peering 與 Transit Gateway

**VPC peering** 以私有方式連接兩個 VPC，可以在相同或不同的 Region 和帳戶之間。它沒有每小時費用，但**不具傳遞性**：如果 A 與 B peering、B 與 C peering，A 不能經 B 連到 C，A 也不能使用 B 的 internet gateway、NAT gateway 或 VPN。CIDR 不能重疊。

兩三個 VPC 用 peering 沒有問題。以下情況請轉用 [Transit Gateway](/docs/cloud/aws/vpc-connectivity/transit-gateway)：

- VPC 多於少數幾個，全網狀的 peering 連線變得難以管理。
- 你需要可傳遞的路由，例如多個 VPC 共用一條 VPN 或一個檢查用 VPC。
- 你想要集中式對外流量，或在環境之間以 route table 分隔。

## 使用 Terraform 逐步設定

以下內容僅供說明。請先檢閱、調整名稱和 CIDR，並在你自己的帳戶執行 `terraform plan`；我沒有為本頁實際 apply 這段程式碼。

```hcl
terraform {
  required_version = ">= 1.5"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = ">= 6.24, < 7.0" # 6.24.0 added Regional NAT gateway support
    }
  }
}

provider "aws" {
  region = "ap-east-1" # opt-in Region: enable it on the account first
}

data "aws_availability_zones" "available" {
  state = "available"
}

locals {
  name = "prod"
  cidr = "10.20.0.0/16"
  azs  = slice(data.aws_availability_zones.available.names, 0, 3)
}

resource "aws_vpc" "main" {
  cidr_block           = local.cidr
  enable_dns_support   = true
  enable_dns_hostnames = true
  tags                 = { Name = "${local.name}-vpc" }
}

# Public tier: 10.20.0.0/24, 10.20.1.0/24, 10.20.2.0/24
resource "aws_subnet" "public" {
  count             = 3
  vpc_id            = aws_vpc.main.id
  availability_zone = local.azs[count.index]
  cidr_block        = cidrsubnet(local.cidr, 8, count.index)
  tags              = { Name = "${local.name}-public-${count.index}", Tier = "public" }
}

# Private app tier: 10.20.16.0/20, 10.20.32.0/20, 10.20.48.0/20
resource "aws_subnet" "app" {
  count             = 3
  vpc_id            = aws_vpc.main.id
  availability_zone = local.azs[count.index]
  cidr_block        = cidrsubnet(local.cidr, 4, count.index + 1)
  tags              = { Name = "${local.name}-app-${count.index}", Tier = "app" }
}

# Isolated data tier: 10.20.64.0/24, 10.20.65.0/24, 10.20.66.0/24
resource "aws_subnet" "data" {
  count             = 3
  vpc_id            = aws_vpc.main.id
  availability_zone = local.azs[count.index]
  cidr_block        = cidrsubnet(local.cidr, 8, count.index + 64)
  tags              = { Name = "${local.name}-data-${count.index}", Tier = "data" }
}

resource "aws_internet_gateway" "main" {
  vpc_id = aws_vpc.main.id
  tags   = { Name = "${local.name}-igw" }
}

# One zonal NAT gateway per AZ
resource "aws_eip" "nat" {
  count  = 3
  domain = "vpc"
  tags   = { Name = "${local.name}-nat-${count.index}" }
}

resource "aws_nat_gateway" "zonal" {
  count         = 3
  allocation_id = aws_eip.nat[count.index].id
  subnet_id     = aws_subnet.public[count.index].id
  tags          = { Name = "${local.name}-nat-${count.index}" }

  depends_on = [aws_internet_gateway.main]
}

# Route tables
resource "aws_route_table" "public" {
  vpc_id = aws_vpc.main.id
  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.main.id
  }
  tags = { Name = "${local.name}-public" }
}

resource "aws_route_table_association" "public" {
  count          = 3
  subnet_id      = aws_subnet.public[count.index].id
  route_table_id = aws_route_table.public.id
}

resource "aws_route_table" "app" {
  count  = 3
  vpc_id = aws_vpc.main.id
  route {
    cidr_block     = "0.0.0.0/0"
    nat_gateway_id = aws_nat_gateway.zonal[count.index].id # same-AZ NAT
  }
  tags = { Name = "${local.name}-app-${count.index}" }
}

resource "aws_route_table_association" "app" {
  count          = 3
  subnet_id      = aws_subnet.app[count.index].id
  route_table_id = aws_route_table.app[count.index].id
}

# Data tier: local routes only, no internet
resource "aws_route_table" "data" {
  vpc_id = aws_vpc.main.id
  tags   = { Name = "${local.name}-data" }
}

resource "aws_route_table_association" "data" {
  count          = 3
  subnet_id      = aws_subnet.data[count.index].id
  route_table_id = aws_route_table.data.id
}

# S3 gateway endpoint: no additional charge, keeps S3 traffic off the NAT gateway
resource "aws_vpc_endpoint" "s3" {
  vpc_id            = aws_vpc.main.id
  service_name      = "com.amazonaws.ap-east-1.s3"
  vpc_endpoint_type = "Gateway"
  route_table_ids   = concat(aws_route_table.app[*].id, [aws_route_table.data.id])
  tags              = { Name = "${local.name}-s3" }
}

# VPC Flow Logs to CloudWatch Logs
resource "aws_cloudwatch_log_group" "flow" {
  name              = "/vpc/${local.name}/flow-logs"
  retention_in_days = 30
}

data "aws_iam_policy_document" "flow_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["vpc-flow-logs.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "flow" {
  name               = "${local.name}-vpc-flow-logs"
  assume_role_policy = data.aws_iam_policy_document.flow_assume.json
}

data "aws_iam_policy_document" "flow_write" {
  statement {
    actions = [
      "logs:CreateLogStream",
      "logs:PutLogEvents",
      "logs:DescribeLogGroups",
      "logs:DescribeLogStreams",
    ]
    resources = ["${aws_cloudwatch_log_group.flow.arn}:*"]
  }
}

resource "aws_iam_role_policy" "flow" {
  name   = "write-flow-logs"
  role   = aws_iam_role.flow.id
  policy = data.aws_iam_policy_document.flow_write.json
}

resource "aws_flow_log" "vpc" {
  vpc_id                   = aws_vpc.main.id
  traffic_type             = "ALL"
  log_destination_type     = "cloud-watch-logs"
  log_destination          = aws_cloudwatch_log_group.flow.arn
  iam_role_arn             = aws_iam_role.flow.arn
  max_aggregation_interval = 60
}
```

如果要用 **Regional NAT gateway** 取代三個 zonal NAT gateway，把 `aws_eip.nat` 和 `aws_nat_gateway.zonal` 資源換成單一 gateway（auto mode），並讓三個 app route table 都指向它。`availability_mode` 參數需要 hashicorp/aws 6.24.0 或以上版本（上面的版本限制已經要求這一點），而 provider 亦會因此呼叫 `ec2:DescribeAvailabilityZones`，所以執行 Terraform 的角色需要這個權限。

```hcl
resource "aws_nat_gateway" "regional" {
  vpc_id            = aws_vpc.main.id
  availability_mode = "regional" # no subnet_id or allocation_id
  tags              = { Name = "${local.name}-nat-regional" }

  depends_on = [aws_internet_gateway.main]
}

# in aws_route_table.app:
#   nat_gateway_id = aws_nat_gateway.regional.id
```

`terraform apply` 之後可用的 CLI 檢查（僅供說明，ID 為佔位符）：

```bash
aws ec2 describe-subnets --region ap-east-1 \
  --filters Name=vpc-id,Values=vpc-0123456789abcdef0 \
  --query "Subnets[].{az:AvailabilityZone,cidr:CidrBlock,name:Tags[?Key=='Name']|[0].Value}" \
  --output table

aws ec2 describe-nat-gateways --region ap-east-1 \
  --filter Name=vpc-id,Values=vpc-0123456789abcdef0 \
  --query "NatGateways[].{id:NatGatewayId,state:State,mode:AvailabilityMode}"

# Turn on VPC Block Public Access (ingress-only) for an account that should not accept inbound internet traffic
aws ec2 modify-vpc-block-public-access-options --region ap-east-1 \
  --internet-gateway-block-mode block-ingress
```

### 主控台步驟 {#console-create-vpc}

**VPC and more** 精靈可以一次建立這個布局的大部分資源。精靈只分公有及私有子網，所以資料層要建立為第二組私有子網，之後再手動切斷它們通往 NAT gateway 的路由。

1. 開啟 Amazon VPC 主控台 https://console.aws.amazon.com/vpc/ ，在 Region 選擇器選擇 **Asia Pacific (Hong Kong) ap-east-1**。同樣步驟亦適用於 ap-southeast-1。
2. 在 VPC dashboard 選擇 **Create VPC**。**Resources to create** 選擇 **VPC and more**。
3. 保留 **Name tag auto-generation**（自動產生名稱標籤）的勾選，並輸入 `prod`。**IPv4 CIDR block** 輸入 `10.20.0.0/16`。**Tenancy** 保留為 **Default**。
4. **Number of Availability Zones (AZs)** 選擇 3。如需指定可用區，展開 **Customize AZs**。
5. **Number of public subnets** 選擇 3。**Number of private subnets** 選擇 6，即每個 AZ 兩個私有子網（未按現行主控台核實）。
6. 展開 **Customize subnets CIDR blocks**。公有子網輸入 `10.20.0.0/24`、`10.20.1.0/24` 及 `10.20.2.0/24`。私有子網方面，應用層輸入 `10.20.16.0/20`、`10.20.32.0/20` 及 `10.20.48.0/20`，資料層輸入 `10.20.64.0/24`、`10.20.65.0/24` 及 `10.20.66.0/24`，每個 AZ 各一個。
7. **NAT gateways** 選擇在全部 3 個 AZ 各建立一個 NAT gateway 的選項。**Egress only internet gateway** 保持不啟用，因為本頁只使用 IPv4。
8. **VPC endpoints** 選擇 **S3 Gateway**。兩個 **DNS options** 均保持啟用。這與 Terraform 中的 `enable_dns_support` 及 `enable_dns_hostnames` 一致。
9. 檢查 **Preview** 窗格，然後選擇 **Create VPC**。等待建立完成。
10. 在導覽窗格選擇 **Subnets**。逐一選取資料子網（`10.20.64.0/24`、`10.20.65.0/24` 及 `10.20.66.0/24`），開啟 **Route table** 分頁查看其 route table。
11. 在導覽窗格選擇 **Route tables**，選取該 route table 並開啟 **Subnet associations** 分頁。只有當 **Explicit subnet associations** 只列出資料子網時才繼續。如果有應用子網共用該表，先為資料子網另建一個 route table。然後在每個資料子網的 **Route table** 分頁選擇 **Edit route table association**，在 **Route table ID** 選取該表，再選擇 **Save**。
12. 對每個資料 route table 選擇 **Actions**、**Edit routes**。在指向 NAT gateway 的 `0.0.0.0/0` 路由旁選擇 **Remove**，然後選擇 **Save changes**。保留 `local` 路由及 S3 prefix list 路由。
13. 在導覽窗格選擇 **Endpoints**，選取 S3 gateway endpoint。選擇 **Actions**、**Manage route tables**。確認三個應用 route table 及資料 route table 都已選取，然後選擇 **Modify route tables**。
14. 在同一 Region 開啟 CloudWatch 主控台 https://console.aws.amazon.com/cloudwatch/ 。在導覽窗格選擇 **Log Management**，再選擇 **Actions**、**Create log group**。輸入 `/vpc/prod/flow-logs`，然後選擇 **Create log group**。
15. 在 log group 清單中找到 `/vpc/prod/flow-logs`。在 **Retention** 欄選擇目前的設定，例如 **Never Expire**。在 **Retention setting** 中，**Expire events after** 選擇 30 天，然後選擇 **Save**。
16. 回到 VPC 主控台，選擇 **Your VPCs**，勾選新建的 VPC。選擇 **Actions**、**Create flow log**。
17. **Filter** 選擇 **All**。**Maximum aggregation interval** 選擇 1 分鐘（未按現行主控台核實）。**Destination** 選擇 **Send to CloudWatch Logs**。**Destination log group** 選擇 `/vpc/prod/flow-logs`。
18. **Service access** 選擇一個可以發佈到 CloudWatch Logs 的現有 IAM service role，例如 `prod-vpc-flow-logs`，或選擇建立新的 service role。**Log record format** 保留 **AWS default format**。選擇 **Create flow log**。
19. 核對結果。在 **Your VPCs** 選取該 VPC，開啟 **Resource map** 分頁。公有子網應路由到 internet gateway，每個應用子網應路由到同一 AZ 的 NAT gateway，資料子網除 S3 endpoint 外不應有通往 VPC 以外的路由。在 **NAT gateways** 中，三個 gateway 都應處於可用狀態。

如改用 Regional NAT gateway，選擇 **NAT gateways**，再選擇 **Create NAT gateway**。**Availability mode** 選擇 **Regional**，此模式毋須指定子網。選擇 `prod` VPC，命名為 `prod-nat-regional`，完成其餘設定後選擇 **Create NAT gateway**。然後在每個應用 route table 使用 **Actions**、**Edit routes**，把 `0.0.0.0/0` 指向新的 gateway，之後才刪除 zonal NAT gateway。

精靈會套用自己的 Name 標籤，其 route table 布局亦可能與 Terraform 中單一的 `prod-data` 表不同。在主控台建立的 VPC 不在 Terraform state 之內。如果 VPC 由 Terraform 管理，應修改程式碼，因為主控台的變更會在下一次 `terraform plan` 顯示為 drift。

### 主控台步驟 {#console-block-public-access}

1. 在 ap-east-1 開啟 Amazon VPC 主控台 https://console.aws.amazon.com/vpc/ 。BPA 按 Region 設定，如有使用 ap-southeast-1，須在該 Region 重複以下步驟。
2. 在開啟 BPA 之前先建立 exclusion，讓獲豁免的 VPC 可以繼續運作。在導覽窗格選擇 **Settings**。在 **Block public access** 分頁的 **Exclusions** 下，選擇 **Create exclusions**。
3. 選擇封鎖方向。**Bidirectional** 容許獲豁免的 VPC 或子網收發所有互聯網流量。**Egress-only** 只容許對外流量，並在帳戶模式為 **Bidirectional** 時適用。選擇 VPC 或子網，然後選擇 **Create exclusions**。
4. 等待 **Exclusion status** 變為 **Active**。如有需要，重新整理表格。
5. 選擇 **Edit public access settings**。選擇 **Turn on block public access** 及 **Ingress-only**，然後選擇 **Save changes**。
6. 等待 **Status** 變為 **On**。這可能需要數分鐘。

如果設定頁面顯示 **Managed by Declarative Policy**，表示 AWS Organizations declarative policy 控制 BPA，無法在帳戶層面更改。

## 配額

除非另有註明，以下為每個帳戶每個 Region 的預設值。請在你自己帳戶的 Service Quotas 查看；部分可以調高。

| 資源 | 預設值 | 可調整 |
| --- | --- | --- |
| 每個 Region 的 VPC | 5 | 可以 |
| 每個 VPC 的子網 | 200 | 可以 |
| 每個 VPC 的 IPv4 CIDR 區塊 | 5 | 可以，最多 50 |
| 每個 Region 的 internet gateway | 5（每個 VPC 一個） | 可以 |
| 每個 AZ 的 NAT gateway | 5 | 可以 |
| 每個 VPC 的 Regional NAT gateway | 5 | 見配額頁面 |
| 每個 Region 的 Elastic IP 位址 | 5 | 可以 |
| 每個 security group 的 inbound 或 outbound 規則 | 各 60 | 可以 |
| 每個網絡介面的 security group | 5 | 可以，最多 16 |
| 每個 network ACL 的規則 | 20 | 可以，最多 40 |
| 每個 route table 的路由 | 500 | 可以，最多 1,000 |
| 每個 Region 的 gateway VPC endpoint | 20 | 可以（每個 VPC 最多 255） |
| 每個 VPC 的 interface VPC endpoint | 50 | 可以 |
| 每個 VPC 的有效 VPC peering 連線 | 50 | 可以，最多 125 |
| 每個帳戶每個 Region 的 VPC BPA 例外 | 50 | 見配額頁面 |
| 每個 Region 的 Route 53 Resolver endpoint | 4 | 可以 |
| 每個 Resolver endpoint 的 IP 位址（ENI） | 6 | 可以 |
| Resolver endpoint 每個 IP 位址每秒的 UDP 查詢 | 最多 10,000（視情況而定） | 加入 IP 位址以擴展 |
| 送往 link-local 服務（VPC Resolver、IMDS、NTP）的每秒封包數 | 1,024 | 不可以 |

留意 Elastic IP 配額：兩個環境、每個 VPC 三個 zonal NAT gateway，已經需要六個 EIP，超過預設的 5 個。

## 成本備註

這裏不列出確實價格；價格會變動，而且各 Region 不同。請查看 ap-east-1 和 ap-southeast-1 的定價頁面。

- **VPC 本身、子網、route table、security group 和 NACL** 不收費。
- **NAT gateway**：按每小時收費，另加每 GB 處理費。三個 zonal NAT gateway 令每小時費用變成三倍。Regional NAT gateway 按其啟用的每個 AZ 每小時收費，另加每 GB 處理費，所以並非必然較便宜。跨 AZ 到 NAT gateway 的流量亦要付數據傳輸費。
- **公有 IPv4 位址**（包括 NAT gateway 上的 EIP 和執行個體上的公有 IP）按小時收費；詳見 VPC 定價頁面。
- **Gateway endpoint**（S3、DynamoDB）：不另收費。通常是 VPC 內最便宜的成本優化。
- **Interface endpoint**：按每個 AZ 每小時收費，另加每 GB 處理費。
- **Flow Logs**：按目的地（CloudWatch Logs 或 S3）的 vended logs 收費。
- **VPC peering**：沒有每小時費用；跨 AZ 或跨 Region 的數據傳輸會收費。

## 安全最佳實踐

- 應用程式和數據資源放在私有子網；只有 load balancer 和 NAT 放在公有子網。
- 對永遠不應面向互聯網的帳戶開啟 VPC Block Public Access。
- 層與層之間用 security group 參照，而不是 CIDR 範圍。
- 不要向 `0.0.0.0/0` 開放 SSH 或 RDP。請使用 Session Manager 或 EC2 Instance Connect Endpoint；詳見 [Bastion 與安全管理存取](/docs/cloud/aws/vpc-connectivity/bastion)。
- 以 endpoint policy 限制 gateway 和 interface endpoint（例如只允許你自己的 S3 bucket）。
- 每個 VPC 都啟用 Flow Logs，並集中保存在 logging 帳戶。
- 不要把預設 VPC 用於生產環境；考慮刪除你不使用的 Region 中的預設 VPC。

## 監控與疑難排解

- **VPC Flow Logs**：找出 `REJECT` 記錄，以發現 security group 或 NACL 的設定錯誤。
- **Reachability Analyzer**：在不發送封包的情況下，檢查兩個資源之間是否存在路徑，並告訴你是哪個元件（route table、security group、NACL）阻擋了它。
- **NAT gateway CloudWatch 指標**：`ErrorPortAllocation`（port 耗盡，加入 IP 或分散目的地）、`PacketsDropCount`、`ActiveConnectionCount`、`BytesOutToDestination`。
- **DNS 問題**：確認 `enableDnsSupport` 和 `enableDnsHostnames`，並檢查自訂 DHCP option set 是否令執行個體指向一個無法解析 AWS 名稱的 DNS 伺服器。

## 常見陷阱

| 陷阱 | 症狀 | 解決方法 |
| --- | --- | --- |
| CIDR 與另一個 VPC 或內部部署網絡重疊 | Peering、TGW 或 VPN 路由無法加入，或流量走錯方向 | 建立 VPC 前集中規劃 CIDR（IPAM） |
| 應用子網太小 | EKS pod 或 Lambda 函數因 IP 耗盡而失敗 | 應用層使用 `/20` 或更大；有需要時加入 secondary CIDR |
| 所有 AZ 共用單一 NAT gateway | 一個 AZ 故障令所有地方失去對外存取；產生跨 AZ 數據費用 | 每個 AZ 一個 zonal NAT，或使用 Regional NAT gateway |
| 私有子網的 S3 流量經 NAT | NAT 數據處理費用高昂 | 把 S3 gateway endpoint 加到私有 route table |
| NACL 沒有 ephemeral port 規則 | 對外連線逾時 | 允許 `1024-65535` 的回程流量，或保持 NACL 預設值 |
| Interface endpoint private DNS 無法解析 | SDK 呼叫走公有 endpoint 或失敗 | 開啟 `enableDnsHostnames` 和 `enableDnsSupport` |
| 以為 peering 具傳遞性 | VPC A 無法經 B 連到 C | 加入直接 peering，或轉用 Transit Gateway |
| 預設 EIP 配額 | NAT gateway 建立失敗 | 推出前申請調高 Elastic IP 配額 |

## 生產環境檢查清單

- [ ] CIDR 從集中規劃中分配，不與任何 VPC 或內部部署網段重疊
- [ ] 帳戶已啟用 ap-east-1 opt-in（如使用香港）
- [ ] 三層子網橫跨三個 AZ；應用子網預留增長空間
- [ ] `enableDnsSupport` 和 `enableDnsHostnames` 已開啟
- [ ] 每個 AZ 一個 NAT 或使用 Regional NAT gateway；已檢查 EIP 配額
- [ ] S3（如有使用亦包括 DynamoDB）gateway endpoint 已加到私有 route table
- [ ] 只在流量或隔離需求合理時才建立 interface endpoint
- [ ] Flow Logs 已啟用並設定保留期
- [ ] 在合適的地方設定 VPC Block Public Access
- [ ] 沒有向互聯網開放 SSH 或 RDP
- [ ] 所有資源以 Terraform 定義，並經 `terraform plan` 檢閱

## 參考資料

- [What is Amazon VPC?](https://docs.aws.amazon.com/vpc/latest/userguide/what-is-amazon-vpc.html)
- [Amazon VPC quotas](https://docs.aws.amazon.com/vpc/latest/userguide/amazon-vpc-limits.html)
- [Subnet CIDR blocks](https://docs.aws.amazon.com/vpc/latest/userguide/subnet-sizing.html)
- [NAT gateway basics](https://docs.aws.amazon.com/vpc/latest/userguide/nat-gateway-basics.html)
- [Regional NAT gateways](https://docs.aws.amazon.com/vpc/latest/userguide/nat-gateways-regional.html)
- [Pricing for NAT gateways](https://docs.aws.amazon.com/vpc/latest/userguide/nat-gateway-pricing.html)
- [Egress-only internet gateways](https://docs.aws.amazon.com/vpc/latest/userguide/egress-only-internet-gateway.html)
- [Gateway endpoints](https://docs.aws.amazon.com/vpc/latest/privatelink/gateway-endpoints.html)
- [Logging IP traffic using VPC Flow Logs](https://docs.aws.amazon.com/vpc/latest/userguide/flow-logs.html)
- [Block public access to VPCs and subnets](https://docs.aws.amazon.com/vpc/latest/userguide/security-vpc-bpa.html)
- [DNS attributes for your VPC](https://docs.aws.amazon.com/vpc/latest/userguide/vpc-dns.html)
- [What is Route 53 Resolver?](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/resolver.html)
- [Route 53 quotas (Resolver endpoint quotas)](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/DNSLimitations.html)
- [Resolver endpoint scaling](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/best-practices-resolver-endpoint-scaling.html)
- [Amazon DNS server and DNS quotas](https://docs.aws.amazon.com/vpc/latest/userguide/AmazonDNS-concepts.html)
- [VPC peering basics](https://docs.aws.amazon.com/vpc/latest/peering/vpc-peering-basics.html)
- [What is IPAM?](https://docs.aws.amazon.com/vpc/latest/ipam/what-it-is-ipam.html)
- [What is Reachability Analyzer?](https://docs.aws.amazon.com/vpc/latest/reachability/what-is-reachability-analyzer.html)
- [AWS Regions（opt-in 狀態）](https://docs.aws.amazon.com/global-infrastructure/latest/regions/aws-regions.html)
- [Amazon VPC pricing](https://aws.amazon.com/vpc/pricing/)
- [AWS PrivateLink pricing](https://aws.amazon.com/privatelink/pricing/)
- [What's New：AWS NAT Gateway now supports regional availability（2025 年 11 月）](https://aws.amazon.com/about-aws/whats-new/2025/11/aws-nat-gateway-regional-availability/)
- [What's New：VPC Block Public Access（2024 年 11 月）](https://aws.amazon.com/about-aws/whats-new/2024/11/block-public-access-amazon-virtual-private-cloud/)
- [Create a VPC](https://docs.aws.amazon.com/vpc/latest/userguide/create-vpc.html)
- [Manage subnet route tables](https://docs.aws.amazon.com/vpc/latest/userguide/WorkWithRouteTables.html)
- [Gateway endpoints for Amazon S3](https://docs.aws.amazon.com/vpc/latest/privatelink/vpc-endpoints-s3.html)
- [Create a flow log that publishes to CloudWatch Logs](https://docs.aws.amazon.com/vpc/latest/userguide/flow-logs-cwl-create-flow-log.html)
- [Working with log groups and log streams](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/Working-with-log-groups-and-streams.html)
- [VPC BPA basics](https://docs.aws.amazon.com/vpc/latest/userguide/security-vpc-bpa-basics.html)
- [Terraform: aws_nat_gateway](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/nat_gateway)
- [Terraform AWS provider 6.24.0 changelog (Regional NAT gateway support)](https://github.com/hashicorp/terraform-provider-aws/blob/v6.24.0/CHANGELOG.md)
