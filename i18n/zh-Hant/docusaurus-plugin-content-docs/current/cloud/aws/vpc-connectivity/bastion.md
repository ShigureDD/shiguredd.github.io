---
sidebar_position: 4
description: 不開放公開 SSH 或 RDP，改用 Session Manager、EC2 Instance Connect Endpoint 或經強化的 bastion host 存取私有 EC2 執行個體和資料庫。
author: ShigureDD
tags:
  - AWS
  - Networking
  - Security
  - Systems Manager
  - Terraform
keywords:
  - bastion host
  - jump host
  - AWS Systems Manager Session Manager
  - port forwarding
  - EC2 Instance Connect Endpoint
  - VPC endpoints
  - SSH
  - RDP
  - CloudTrail
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# Bastion 與安全管理存取

這是我讓工程師取得私有 EC2 執行個體 shell 存取權、以及通往私有資料庫路徑的做法，過程中不需要向互聯網開放 SSH (22) 或 RDP (3389)。我的預設選擇是 **AWS Systems Manager Session Manager**；需要原生 SSH 或 RDP 用戶端時，則用 **EC2 Instance Connect Endpoint (EICE)**；傳統 EC2 bastion 是最後手段。本頁建基於 [Amazon VPC](/docs/cloud/aws/vpc-connectivity/vpc) 的子網佈局。範例使用 **ap-east-1（香港）**。

已於 2026 年 12 月對照官方文件核實。

## 為甚麼公開 SSH 或 RDP 有風險

- 任何向 `0.0.0.0/0` 開放 port 22 或 3389 的執行個體，在取得公有 IP 後數分鐘內就會被掃描和暴力破解。
- SSH key 會被複製、分享，而且從不輪換。有人離職時，你很少知道哪些伺服器仍然信任他的 key。
- 存取權綁定網絡位置和 key 檔案，而不是身份，所以沒有清晰的審計記錄顯示誰做了甚麼。
- 每個公有 IPv4 位址都按小時收費，包括 bastion 上的那一個。

以下選項把身份驗證轉移到 IAM，並讓執行個體留在私有子網，不設任何來自互聯網的 inbound 管理 port。

## 選項

| | Session Manager | EC2 Instance Connect Endpoint | 傳統 EC2 bastion |
| --- | --- | --- | --- |
| 執行個體上的 inbound port | 沒有 | 只允許來自 endpoint security group 的 22 或 3389 | 來自 bastion 的 22 或 3389 |
| 是否需要公有 IP | 不需要 | 不需要 | 需要，在 bastion 上 |
| 身份驗證 | IAM（`ssm:StartSession`） | IAM（`ec2-instance-connect:OpenTunnel`）加 SSH key 或 Windows 密碼 | bastion 和目標上的 SSH key |
| 執行個體上的 agent | SSM Agent（很多 AWS AMI 已預先安裝） | 無（只有在 CLI 推送臨時 key 時才需要 EC2 Instance Connect 套件） | 無 |
| 執行個體的網絡路徑 | SSM endpoints：interface VPC endpoint 或 NAT | 不需要對外；endpoint 在 VPC 內連到執行個體 | Bastion 需要 internet gateway |
| Port forwarding 到 RDS 等 | 可以（`AWS-StartPortForwardingSessionToRemoteHost`） | 到 VPC 內執行個體的 TCP tunnel | 可以（SSH `-L`） |
| Session 記錄 | Shell session 記錄到 S3 或 CloudWatch Logs（port forwarding 或 SSH session 除外） | API 呼叫記錄在 CloudTrail；沒有 session 內容 | 只有你自己在 bastion 上建立的記錄 |
| 成本 | Session Manager 本身在 EC2 上不另收費；需付 interface endpoint 或 NAT 費用 | 不另收費；跨 AZ 數據傳輸照收 | 執行個體、EBS、公有 IPv4 |
| 主要限制 | Agent 必須已註冊且健康 | 每個 VPC 1 個 endpoint，每個 endpoint 20 個同時連線，每次連線最長 1 小時 | 你要自己修補、強化和監控 |

## 應該選哪一個

```mermaid
flowchart TD
    A{"Need admin access to a private instance or database?"} --> B{"Can the instance run SSM Agent and reach SSM endpoints?"}
    B -->|Yes| SSM["Session Manager: shell and port forwarding"]
    B -->|No| C{"Native SSH or RDP to instances in one VPC is enough?"}
    C -->|Yes| EICE["EC2 Instance Connect Endpoint"]
    C -->|No| D{"Tool needs a long-lived jump host?"}
    D -->|Yes| BAS["Hardened EC2 bastion with IP allowlist"]
    D -->|No| VPN["Private network path such as Site-to-Site VPN"]
```

很多團隊最終兩者並用：Session Manager（shell 和資料庫 tunnel 的預設方式），加上每個 VPC 一個 EICE（break-glass 用途，或堅持使用純 SSH 的工具）。

## Session Manager

運作方式：執行個體上的 SSM Agent 向 Systems Manager 開啟一條對外的 HTTPS 連線。你的 CLI 或主控台以 IAM 憑證連到 Systems Manager，由服務轉接 session。沒有任何連線以 inbound 方式進入執行個體。

你需要：

1. 執行個體上運行中的 **SSM Agent**（很多 AWS 提供的 AMI 已預先安裝，包括 Amazon Linux 2023 和 Windows Server AMI；請檢查你的 AMI）。
2. **執行個體權限**：附有 AWS managed policy `AmazonSSMManagedInstanceCore` 的 instance profile，或帳戶層級的 Default Host Management Configuration。
3. 通往 Systems Manager endpoints 的**網絡路徑**：NAT，或在私有子網為 `ssm`、`ssmmessages` 和 `ec2messages` 建立 interface VPC endpoint，並配上允許來自執行個體子網 HTTPS (443) 的 security group，以及開啟 private DNS。
4. 你自己電腦上 AWS CLI 的 **Session Manager plugin**。

關於 `ec2messages`：由 SSM Agent 3.3.40.0 版起，只要 `ssmmessages` endpoint 可用，agent 就會用它取代 `ec2messages`。我在 ap-east-1 仍然會建立 `ec2messages`，因為較舊的 agent 和部分 AMI 需要它，而多一個 endpoint 的成本，比起整批執行個體失效小得多。如果你在沒有互聯網存取的情況下把 session 記錄送到 CloudWatch Logs，還要加一個 `logs` interface endpoint；記錄到 S3 則可經 S3 gateway endpoint 進行。

Session Manager preferences 中值得更改的設定：

- **閒置逾時**：預設 20 分鐘；可設定為 1 至 60 分鐘。
- 以你自己的 KMS key 對 session 數據進行 **KMS 加密**，這是在連線本身的 TLS 之上的額外一層。
- **Session 記錄**到 S3 bucket 和／或 CloudWatch Logs。Port forwarding 或 SSH session 不支援記錄，因為它們的數據在 session 內以端對端方式加密。
- **Run As**（Linux）讓 session 以指定的作業系統使用者啟動，而不是預設的 `ssm-user`。

## EC2 Instance Connect Endpoint

EICE 是一個能識別身份的 TCP proxy。你在一個子網建立一個 endpoint；它會在該子網取得一個網絡介面，並在 route table 和 security group 允許下連到 VPC 內的執行個體。使用者執行 AWS CLI，以 IAM 驗證身份，再經 endpoint 開啟通往 port 22 或 3389 的 tunnel。

需要知道的事：

- **配額**（不可調整）：每個帳戶每個 Region 5 個 endpoint、每個 VPC 1 個、每個子網 1 個、每個 endpoint 20 個同時連線。
- **最長連線時間**：1 小時（3,600 秒）。你可以用 IAM 條件 `ec2-instance-connect:maxTunnelDuration` 縮短。
- **只用於管理流量**：大量傳輸會被限速。檔案傳輸請用 S3 或其他途徑。
- **Security group**：endpoint security group 需要允許 outbound 22 或 3389 到執行個體 security group，而執行個體 security group 需要允許來自 endpoint security group 的 inbound 流量。進入 endpoint 本身的 inbound 流量永遠允許；誰可以連線由 IAM 控制。
- **Client IP preservation**：AWS 文件中預設關閉，只支援 IPv4，經 Transit Gateway 時不支援。Terraform 資源把 `preserve_client_ip` 預設為 `true`，所以要明確設定。關閉時，執行個體 security group 必須允許 endpoint security group（或 VPC 網段），這也正是我想要的。
- **Region 可用性**：AWS General Reference 列出 ap-east-1 和 ap-southeast-1 都有 EC2 Instance Connect 服務 endpoint。我找不到 EICE 獨立的逐個 Region 功能列表，所以在 ap-east-1 依賴它之前，請先在主控台確認。

## 傳統 EC2 bastion（真的需要時）

有些第三方工具只懂得「SSH 到一部 jump host」。如果你必須運行一部：

- 把它放在公有子網，security group 只允許來自辦公室網段（例如 `203.0.113.0/24`）的 22，永遠不要用 `0.0.0.0/0`。
- 以 Auto Scaling group 運行，min、max 和 desired 都設為 1 並橫跨多個 AZ，讓故障的執行個體或 AZ 自動被取代。
- 強制使用 IMDSv2、使用精簡的 AMI、以 Patch Manager 修補，並停用密碼登入。
- 在它上面也安裝 SSM Agent，即使 SSH 路徑壞了仍然能連上。
- 把它的身份驗證記錄送到 CloudWatch Logs，並對登入發出警報。

老實說，自從有了 Session Manager port forwarding，新環境我已經不再需要傳統 bastion。

## 使用 Terraform 逐步設定

以下內容僅供說明。它假設使用 [Amazon VPC](/docs/cloud/aws/vpc-connectivity/vpc) 頁面的 VPC，並以變數接收其 ID。請先檢閱，並在你自己的帳戶執行 `terraform plan`；我沒有為本頁實際 apply 這段程式碼。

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

variable "vpc_id" {
  type = string
}

variable "vpc_cidr" {
  type    = string
  default = "10.20.0.0/16"
}

variable "private_subnet_ids" {
  description = "Private app subnets, one per AZ"
  type        = list(string)
}

# 1. Instance profile so SSM Agent can register the instance
data "aws_iam_policy_document" "ec2_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ec2.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "ssm_instance" {
  name               = "ssm-managed-instance"
  assume_role_policy = data.aws_iam_policy_document.ec2_assume.json
}

resource "aws_iam_role_policy_attachment" "ssm_core" {
  role       = aws_iam_role.ssm_instance.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

resource "aws_iam_instance_profile" "ssm" {
  name = "ssm-managed-instance"
  role = aws_iam_role.ssm_instance.name
}

# 2. Interface endpoints for Systems Manager (no NAT required)
resource "aws_security_group" "ssm_endpoints" {
  name        = "ssm-endpoints"
  description = "HTTPS from the VPC to Systems Manager interface endpoints"
  vpc_id      = var.vpc_id
}

resource "aws_vpc_security_group_ingress_rule" "ssm_endpoints_https" {
  security_group_id = aws_security_group.ssm_endpoints.id
  cidr_ipv4         = var.vpc_cidr
  from_port         = 443
  to_port           = 443
  ip_protocol       = "tcp"
}

resource "aws_vpc_endpoint" "ssm" {
  for_each = toset(["ssm", "ssmmessages", "ec2messages"]) # add "logs" for CloudWatch session logs

  vpc_id              = var.vpc_id
  service_name        = "com.amazonaws.ap-east-1.${each.key}"
  vpc_endpoint_type   = "Interface"
  subnet_ids          = var.private_subnet_ids
  security_group_ids  = [aws_security_group.ssm_endpoints.id]
  private_dns_enabled = true
  tags                = { Name = "ssm-${each.key}" }
}

# 3. EC2 Instance Connect Endpoint and security groups
resource "aws_security_group" "eice" {
  name        = "eice"
  description = "EC2 Instance Connect Endpoint"
  vpc_id      = var.vpc_id
}

resource "aws_security_group" "admin_target" {
  name        = "admin-target"
  description = "Attach to instances that accept SSH from the EICE"
  vpc_id      = var.vpc_id
}

resource "aws_vpc_security_group_egress_rule" "eice_to_ssh" {
  security_group_id            = aws_security_group.eice.id
  referenced_security_group_id = aws_security_group.admin_target.id
  from_port                    = 22
  to_port                      = 22
  ip_protocol                  = "tcp"
}

resource "aws_vpc_security_group_ingress_rule" "ssh_from_eice" {
  security_group_id            = aws_security_group.admin_target.id
  referenced_security_group_id = aws_security_group.eice.id
  from_port                    = 22
  to_port                      = 22
  ip_protocol                  = "tcp"
}

resource "aws_ec2_instance_connect_endpoint" "this" {
  subnet_id          = var.private_subnet_ids[0]
  security_group_ids = [aws_security_group.eice.id]
  preserve_client_ip = false # AWS default; the Terraform default is true
  tags               = { Name = "eice" }
}
```

給工程師的 IAM policy（僅供說明，帳戶和 endpoint ID 為佔位符）。它只允許在標記了 `Environment = prod` 的執行個體上使用 Session Manager、允許資料庫 port forwarding、只能結束自己的 session，以及經 EICE SSH 到應用子網，每次最多一小時。

如果工程師自備 key（即下面 `ssh -i ... open-tunnel` 的例子），只需要 `OpenTunnel`。若執行 `aws ec2-instance-connect ssh` 時不加 `--private-key-file`，CLI 會推送一個臨時 public key，這樣還需要 `ec2-instance-connect:SendSSHPublicKey`（以 `ec2:osuser` 限制範圍）及 `ec2:DescribeInstances`。`EiceSendSshPublicKey` 這個 statement 就是為此而設；如果工程師一律用自己的 key，可以刪去。

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "StartSessionOnTaggedInstances",
      "Effect": "Allow",
      "Action": "ssm:StartSession",
      "Resource": "arn:aws:ec2:ap-east-1:111122223333:instance/*",
      "Condition": {
        "StringEquals": { "ssm:resourceTag/Environment": "prod" }
      }
    },
    {
      "Sid": "AllowedSessionDocuments",
      "Effect": "Allow",
      "Action": "ssm:StartSession",
      "Resource": [
        "arn:aws:ssm:ap-east-1::document/AWS-StartPortForwardingSessionToRemoteHost",
        "arn:aws:ssm:ap-east-1:111122223333:document/SSM-SessionManagerRunShell"
      ]
    },
    {
      "Sid": "ManageOwnSessions",
      "Effect": "Allow",
      "Action": ["ssm:TerminateSession", "ssm:ResumeSession"],
      "Resource": "arn:aws:ssm:*:*:session/${aws:userid}-*"
    },
    {
      "Sid": "EiceTunnel",
      "Effect": "Allow",
      "Action": "ec2-instance-connect:OpenTunnel",
      "Resource": "arn:aws:ec2:ap-east-1:111122223333:instance-connect-endpoint/eice-0123456789abcdef0",
      "Condition": {
        "NumericEquals": { "ec2-instance-connect:remotePort": "22" },
        "IpAddress": { "ec2-instance-connect:privateIpAddress": "10.20.16.0/20" },
        "NumericLessThanEquals": { "ec2-instance-connect:maxTunnelDuration": "3600" }
      }
    },
    {
      "Sid": "EiceSendSshPublicKey",
      "Effect": "Allow",
      "Action": "ec2-instance-connect:SendSSHPublicKey",
      "Resource": "arn:aws:ec2:ap-east-1:111122223333:instance/*",
      "Condition": {
        "StringEquals": { "ec2:osuser": "ec2-user" }
      }
    },
    {
      "Sid": "Describe",
      "Effect": "Allow",
      "Action": ["ec2:DescribeInstances", "ec2:DescribeInstanceConnectEndpoints"],
      "Resource": "*"
    }
  ]
}
```

### 主控台步驟 {#console-setup-admin-access}

1. 開啟 IAM 主控台 https://console.aws.amazon.com/iam/ 。選擇 **Roles**，然後選擇 **Create role**（建立角色）。
2. 在 **Trusted entity type** 選擇 **AWS service**。在 **Use case** 下選擇 **EC2**，然後選擇 **Next**。
3. 在 **Add permissions** 頁面，使用 **Search** 欄位找出 **AmazonSSMManagedInstanceCore**，並選取旁邊的核取方塊。選擇 **Next**。
4. 在 **Role name** 輸入 `ssm-managed-instance`，然後選擇 **Create role**。主控台亦會建立同名的 instance profile（未按現行主控台核實）。啟動需要由 Systems Manager 管理的執行個體時，請選擇此角色。
5. 開啟 Amazon EC2 主控台 https://console.aws.amazon.com/ec2/ ，並在區域選擇器中選擇 Asia Pacific (Hong Kong) ap-east-1。選擇 **Security Groups**，然後選擇 **Create security group**（建立 security group）。名稱輸入 `ssm-endpoints`，描述輸入 `HTTPS from the VPC to Systems Manager interface endpoints`。在 **VPC** 選擇你的 VPC。
6. 在 **Inbound rules** 下選擇 **Add rule**。把 **Type** 設為 HTTPS，**Source** 設為 `10.20.0.0/16`。在 **Outbound rules** 下刪除允許所有對外流量的預設規則，令此群組與 Terraform 程式碼一致。選擇 **Create security group**。
7. 在 ap-east-1 開啟 Amazon VPC 主控台 https://console.aws.amazon.com/vpc/ 。選擇 **Endpoints**，然後選擇 **Create endpoint**（建立端點）。
8. 在 **Type** 選擇 **AWS services**。在 **Service name** 選擇 `com.amazonaws.ap-east-1.ssm`。在 **VPC** 選擇你的 VPC。
9. 保持選取 **Additional settings** 中的 **Enable DNS name**。在 **Subnets** 選取每個 Availability Zone 的私有應用程式子網。在 **IP address type** 選擇 **IPv4**。在 **Security groups** 選擇 `ssm-endpoints`。**Policy** 保留 **Full access**。
10. 選擇 **Add new tag**，加入鍵 `Name` 及值 `ssm-ssm`。選擇 **Create endpoint**。
11. 為 `com.amazonaws.ap-east-1.ssmmessages` 及 `com.amazonaws.ap-east-1.ec2messages` 重複步驟 7 至 10。如把工作階段日誌傳送到 CloudWatch Logs，請同時加入 `com.amazonaws.ap-east-1.logs`。
12. 在 EC2 主控台中，於你的 VPC 建立名為 `admin-target` 的 security group，描述為 `Attach to instances that accept SSH from the EICE`，不設任何對內規則。
13. 建立名為 `eice` 的 security group，描述為 `EC2 Instance Connect Endpoint`。在 **Outbound rules** 下刪除預設規則。選擇 **Add rule**，把 **Type** 設為 **SSH**，並選擇 `admin-target` security group 作為目的地。選擇 **Create security group**。
14. 選取 `admin-target`，加入一條對內規則，**Type** 設為 **SSH**，**Source** 為 `eice` security group。本文所用的程序沒有涵蓋編輯規則對話方塊的標籤（未按現行主控台核實）。
15. 在 VPC 主控台選擇 **Endpoints**，然後選擇 **Create endpoint**。在 **Name tag** 輸入 `eice`。在 **Type** 選擇 **EC2 Instance Connect Endpoint**。
16. 在 **Network settings** 下的 **VPC** 選擇你的 VPC。展開 **Additional settings**，保持 **Preserve Client IP** 未選取。在 **Security groups** 選擇 `eice`。在 **Subnet** 選擇第一個私有應用程式子網。在 **IP address type** 選擇 **IPv4**。選擇 **Create endpoint**。
17. 等待端點狀態由 **Pending** 變為 **Available**。
18. 在 IAM 主控台選擇 **Policies**，然後選擇 **Create policy**（建立政策）。在 **Policy editor** 區段選擇 **JSON**，貼上上文的工程師政策，並換上你自己的帳戶 ID 及端點 ID。選擇 **Next**。
19. 輸入 **Policy Name**，例如 `engineer-admin-access`，以及 **Description**。選擇 **Create policy**，然後把政策附加到工程師使用的群組或角色。

主控台預設不選取 **Preserve Client IP**，而 Terraform 資源的 `preserve_client_ip` 預設為 `true`。如這些資源由 Terraform 管理，請只用主控台檢視它們，因為在主控台作出的更改會在下一次 `terraform plan` 顯示為偏移。

## 連線（CLI）

以下指令僅供說明，ID 為佔位符。Session Manager 需要在本機安裝 Session Manager plugin。

```bash
# Shell on a private instance, no SSH key and no open port
aws ssm start-session --region ap-east-1 --target i-0123456789abcdef0

# Forward local port 5432 to a private RDS endpoint through an SSM-managed instance
aws ssm start-session --region ap-east-1 \
  --target i-0123456789abcdef0 \
  --document-name AWS-StartPortForwardingSessionToRemoteHost \
  --parameters '{"host":["mydb.example.ap-east-1.rds.amazonaws.com"],"portNumber":["5432"],"localPortNumber":["5432"]}'
# then: psql -h localhost -p 5432 -U app_user appdb

# SSH through the EC2 Instance Connect Endpoint. Without --private-key-file the CLI pushes a temporary
# key (needs SendSSHPublicKey and EC2 Instance Connect on the instance)
aws ec2-instance-connect ssh --region ap-east-1 \
  --instance-id i-0123456789abcdef0 --os-user ec2-user --connection-type eice

# Plain OpenSSH with your own key, using open-tunnel as the proxy
ssh -i my-key.pem ec2-user@i-0123456789abcdef0 \
  -o ProxyCommand='aws ec2-instance-connect open-tunnel --instance-id i-0123456789abcdef0'

# RDP to a Windows instance: open a local listener on 13389, then point the RDP client at localhost:13389
aws ec2-instance-connect open-tunnel --region ap-east-1 \
  --instance-id i-0123456789abcdef0 --remote-port 3389 --local-port 13389
```

在 Windows PowerShell 上，`--parameters` 中的 JSON 需要不同的引號寫法；用簡寫形式 `host="mydb.example.ap-east-1.rds.amazonaws.com",portNumber="5432",localPortNumber="5432"` 會比較容易。

### 主控台步驟 {#console-connect}

1. 如要以 Session Manager 開啟 shell，請在 ap-east-1 開啟 AWS Systems Manager 主控台 https://console.aws.amazon.com/systems-manager/ 。
2. 選擇 **Session Manager**，然後選擇 **Start session**（開始工作階段）。
3. 可選擇在 **Reason for session** 輸入描述。在 **Target instances** 選擇 `i-0123456789abcdef0` 旁邊的選項按鈕。
4. 選擇 **Start session**。瀏覽器會開啟一個 shell。
5. 如要改經 EC2 Instance Connect Endpoint 使用 SSH，請在 ap-east-1 開啟 Amazon EC2 主控台 https://console.aws.amazon.com/ec2/ ，並選擇 **Instances**。
6. 選取執行個體，然後選擇 **Connect**。選擇 **EC2 Instance Connect** 分頁。
7. 在 **Connection type** 選擇 **Connect using a Private IP**，然後選擇 **Private IPv4 address**。
8. 在 **EC2 Instance Connect Endpoint** 選擇 `eice-0123456789abcdef0`。**Username** 保留 `ec2-user`，或輸入你的 AMI 所用的使用者名稱。
9. 在 **Max tunnel duration (seconds)** 輸入 IAM 政策允許、不超過 `3600` 的數值。選擇 **Connect**。瀏覽器會開啟一個終端機。

主控台無法轉送本機連接埠。資料庫連接埠轉送、以自備金鑰使用的普通 OpenSSH，以及經 `open-tunnel` 的 RDP，都需要使用上文的 CLI 指令。

## 配額

| 項目 | 數值 | 可調整 |
| --- | --- | --- |
| 每個帳戶每個 Region 的 EC2 Instance Connect Endpoint | 5 | 不可以 |
| 每個 VPC 的 EC2 Instance Connect Endpoint | 1 | 不可以 |
| 每個子網的 EC2 Instance Connect Endpoint | 1 | 不可以 |
| 每個 EC2 Instance Connect Endpoint 的同時連線 | 20 | 不可以 |
| EICE 最長連線時間 | 1 小時 | 可用 IAM 縮短，不能延長 |
| Session Manager 閒置逾時 | 預設 20 分鐘，可設 1 至 60 分鐘 | 可以，在 preferences 設定 |
| 每個 VPC 的 interface VPC endpoint | 50 | 可以 |

## 成本備註

這裏不列出確實價格；請查看你所在 Region 的定價頁面。

- **Session Manager** 用於 EC2 執行個體時不另收費。成本在於網絡路徑：三個 interface endpoint（`ssm`、`ssmmessages`、`ec2messages`）按每個 AZ 每小時收費，另加每 GB 處理費。如果 VPC 已有 NAT gateway，執行個體數量少時改用 NAT 而不建立 endpoint 可能較便宜；endpoint 的優勢在於隔離（不需要互聯網路徑）。由 2026 年 9 月 30 日起，連到 hybrid 和 multicloud 節點（已向 Systems Manager 註冊的內部部署伺服器）的 session 按每個 session 收費。
- **EC2 Instance Connect Endpoint**：不另收費；如果 endpoint 和執行個體位於不同 AZ，跨 AZ 數據傳輸會收費。
- **傳統 bastion**：EC2 執行個體、EBS、公有 IPv4 位址，以及你修補它所花的時間。
- **Session 記錄**：S3 儲存，或 CloudWatch Logs 的擷取和儲存費用。

## 安全最佳實踐

- 移除所有來自 `0.0.0.0/0` 的 inbound 22 和 3389 規則。AWS Config managed rule 或 Security Hub control 可以標示出這些規則。
- 以 resource tag 和允許的 document 限制 `ssm:StartSession`；不要授予 `ssm:*`。
- 存取資料庫時優先使用 port forwarding，而不是在執行個體上運行資料庫用戶端。
- 為 shell session 開啟 KMS 加密和 session 記錄；把記錄存放在管理員無法刪除的 bucket。
- 以 `remotePort`、`privateIpAddress` 和 `maxTunnelDuration` 條件限制 EICE。
- 保持 `AmazonSSMManagedInstanceCore` instance role 精簡；應用程式權限放在另一個 policy。
- 如果需要限制可經 SSM endpoint 存取的帳戶，請在這些 endpoint 上使用 VPC endpoint policy。

## 監控與審計

- **CloudTrail** 會記錄 Session Manager 的 `StartSession`、`ResumeSession` 和 `TerminateSession`，以及 EICE 的 `OpenTunnel` 和 `CreateInstanceConnectEndpoint` 呼叫，連同 IAM 身份。請把 CloudTrail 送到中央帳戶。
- **EventBridge** 可以對 Session Manager session 事件作出反應，例如有人在生產環境開啟 shell 時通知某個頻道。
- **Session 記錄**存放在 S3 或 CloudWatch Logs，顯示 shell session 的指令和輸出。
- **Fleet Manager／managed nodes** 畫面顯示哪些執行個體在 Systems Manager 中在線；`start-session` 失敗時，首先要檢查執行個體是否不在那裏。

`start-session` 疑難排解：

| 症狀 | 可能原因 |
| --- | --- |
| `TargetNotConnected` | Agent 沒有運行、缺少 instance profile，或沒有通往 SSM endpoints 的路徑 |
| 執行個體從未顯示為 managed | Endpoint security group 不允許來自執行個體子網的 443，或 private DNS 已關閉 |
| 用 NAT 可以，用 endpoint 失敗 | 自訂 DNS 伺服器無法解析 endpoint 的 private DNS 名稱；把 `amazonaws.com` 查詢轉發到 Route 53 Resolver |
| `SessionManagerPlugin is not found` | 你的電腦沒有安裝 Session Manager plugin |

## 常見陷阱

| 陷阱 | 症狀 | 解決方法 |
| --- | --- | --- |
| 建立 interface endpoint 但沒有開啟 `enableDnsHostnames` | Agent 仍然嘗試連到公有 endpoint | 開啟兩個 VPC DNS 屬性及 `private_dns_enabled` |
| 忘記為較舊的 agent 建立 `ec2messages` | 部分執行個體從未註冊 | 建立它，或把 SSM Agent 升級到 3.3.40.0 或以上 |
| 以為 port forwarding 會有 session 記錄 | 資料庫 tunnel 的記錄是空的 | 記錄只涵蓋 shell session；以 CloudTrail 和資料庫記錄審計 tunnel |
| Terraform `preserve_client_ip` 預設值 | 因執行個體 SG 不允許用戶端 IP 而連線失敗 | 設定 `preserve_client_ip = false`，並允許 endpoint SG |
| 在同一 VPC 建立第二個 EICE | 建立失敗 | 每個 VPC 只限 1 個；共用它 |
| 用 EICE 複製檔案 | 傳輸緩慢或被限速 | 大量數據用 S3 |
| EICE session 太長 | 一小時後斷線 | 屬正常；重新連線，或改用 Session Manager |
| Bastion SG「暫時」向 `0.0.0.0/0` 開放 | 記錄中出現暴力破解嘗試 | 只允許辦公室網段，或移除 bastion |

## 生產環境檢查清單

- [ ] 沒有 security group 允許來自 `0.0.0.0/0` 的 22 或 3389
- [ ] 執行個體已有 SSM Agent 和 `AmazonSSMManagedInstanceCore`（或 Default Host Management Configuration）
- [ ] 每個私有 VPC 都有 `ssm`、`ssmmessages`、`ec2messages` interface endpoint（或 NAT）
- [ ] Session Manager preferences：閒置逾時、KMS 加密、S3 或 CloudWatch 記錄
- [ ] IAM policy 以 tag 和 document 限制範圍；工程師只能結束自己的 session
- [ ] 每個 VPC 一個 EICE，設定 `preserve_client_ip = false` 及 IAM 條件
- [ ] CloudTrail 和 session 記錄送到中央帳戶
- [ ] Break-glass 程序已記錄並測試
- [ ] 傳統 bastion 已移除；如仍需要，已強化並設定允許清單

## 參考資料

- [AWS Systems Manager Session Manager](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager.html)
- [Start a session（包括 port forwarding）](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-sessions-start.html)
- [Improve the security of EC2 instances by using VPC endpoints for Systems Manager](https://docs.aws.amazon.com/systems-manager/latest/userguide/setup-create-vpc.html)
- [Configure instance permissions required for Systems Manager](https://docs.aws.amazon.com/systems-manager/latest/userguide/setup-instance-permissions.html)
- [Logging session activity](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-logging.html)
- [Specify an idle session timeout value](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-preferences-timeout.html)
- [Turn on KMS key encryption of session data](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-preferences-enable-encryption.html)
- [Auditing session activity](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-auditing.html)
- [Connect to your instances using EC2 Instance Connect Endpoint](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/connect-with-ec2-instance-connect-endpoint.html)
- [Quotas for EC2 Instance Connect Endpoint](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/eice-quotas.html)
- [Security groups for EC2 Instance Connect Endpoint](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/eice-security-groups.html)
- [Grant permissions to use EC2 Instance Connect Endpoint](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/permissions-for-ec2-instance-connect-endpoint.html)
- [Connect to an instance using EC2 Instance Connect Endpoint](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/connect-using-eice.html)
- [AWS CLI reference: ec2-instance-connect ssh](https://docs.aws.amazon.com/cli/latest/reference/ec2-instance-connect/ssh.html)
- [AWS Systems Manager endpoints and quotas](https://docs.aws.amazon.com/general/latest/gr/ssm.html)
- [EC2 Instance Connect endpoints and quotas](https://docs.aws.amazon.com/general/latest/gr/ec2-instance-connect.html)
- [AWS Systems Manager pricing](https://aws.amazon.com/systems-manager/pricing/)
- [Create a role to delegate permissions to an AWS service](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_create_for-service.html)
- [Create IAM policies (console)](https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies_create-console.html)
- [Create a security group for your Amazon EC2 instance](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/creating-security-group.html)
- [Access an AWS service using an interface VPC endpoint](https://docs.aws.amazon.com/vpc/latest/privatelink/create-interface-endpoint.html)
- [Create an EC2 Instance Connect Endpoint](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/create-ec2-instance-connect-endpoints.html)
- [Terraform: aws_ec2_instance_connect_endpoint](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/ec2_instance_connect_endpoint)
