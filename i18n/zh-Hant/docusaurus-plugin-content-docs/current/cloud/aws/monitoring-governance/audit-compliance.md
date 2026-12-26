---
sidebar_position: 3
description: 說明 CloudTrail、AWS Config、Security Hub、Audit Manager 與 IAM Access Analyzer 如何配合，提供審計證據與合規，並涵蓋區域可用性、配額、費用因素及 Terraform。
author: ShigureDD
tags:
  - AWS
  - AWS Config
  - Security Hub
  - Compliance
  - Terraform
keywords:
  - AWS Config
  - conformance pack
  - Security Hub CSPM
  - AWS Audit Manager
  - IAM Access Analyzer
  - delegated administrator
  - audit evidence
  - CIS AWS Foundations Benchmark
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# AWS 上的審計與合規

審計員通常會問三個問題：誰改了甚麼、某個時間點的配置是怎樣、你怎樣知道控制措施有效。AWS
為每個問題都有對應的服務，而它們之間的重疊程度剛好足以令人混淆。這是我使用的設定：所有地方都啟用
CloudTrail 與 AWS Config，上面再加 Security Hub CSPM 標準，全部彙總到 security tooling
帳戶，日誌則存放在獨立的 log archive 帳戶。

已於 2026 年 12 月對照官方文件核實。

## 各部分如何配合

| 服務 | 回答的問題 | 產生的證據 |
| --- | --- | --- |
| [CloudTrail](/docs/cloud/aws/monitoring-governance/cloudtrail) | 誰在何時、從何處做了甚麼 | API 活動記錄（management、data 及其他事件類型） |
| AWS Config | 現在的配置是甚麼，以前又是甚麼 | Configuration item、配置歷史、rule 合規結果 |
| Security Hub CSPM | 我的資源是否通過安全最佳實踐檢查 | 按標準（FSBP、CIS、NIST、PCI DSS）產生的 control finding |
| Security Hub（統一版） | 跨服務來看，風險最高的問題是甚麼 | 關聯 CSPM、GuardDuty、Inspector、Macie 與 Access Analyzer 的 finding |
| Audit Manager | 按框架收集證據 | 評估報告（舊產品，已不接受新客戶，見下文） |
| IAM Access Analyzer | 外部（或內部）誰能存取我的資源，哪些存取權未被使用 | External、internal 及 unused access finding |

經驗法則：CloudTrail 是日誌，Config 是狀態，Security Hub 是記分卡。日常營運用的日誌與 alarm
放在 [CloudWatch](/docs/cloud/aws/monitoring-governance/cloudwatch)。

## 何時使用，何時不用

| 適合使用這套組合的情況 | 應另找方案（或加入其他工具）的情況 |
| --- | --- |
| 需要持續證明控制措施到位（ISO 27001、SOC 2、PCI DSS、內部政策） | 需要政策文件、風險登記冊及審計員工作流程：那是 GRC 工具，不是 AWS Config |
| 在 AWS Organizations 下運行多個帳戶，想在一處查看合規狀況 | 只有一個不在審計範圍內的沙盒帳戶（CloudTrail event history 可能已足夠） |
| 需要資源配置的漂移偵測與歷史 | 需要 AWS 本身的合規報告（SOC、ISO）：請從 AWS Artifact 下載 |
| 想自動修復常見的錯誤配置 | 只需要預防性 guardrail：先用 SCP 與 IaC 政策檢查，再加 Config |

通過所有 Security Hub control 並不代表你符合某個框架。Control 只是技術檢查；審計員還會看流程、人員與文件。

## 證據流程

```mermaid
flowchart LR
    RES["Resources (ap-east-1, ap-southeast-1)"] --> CT[CloudTrail]
    RES --> CFG["AWS Config recorder"]
    CFG --> RULES["Config rules and conformance packs"]
    RULES --> SH["Security Hub CSPM"]
    AA["IAM Access Analyzer"] --> SH
    SH --> SHU["Security Hub (unified)"]
    RULES --> AGG["Config aggregator (security account)"]
    CT --> LA["Log archive S3 (Object Lock)"]
    CFG --> LA
    RULES --> REM["SSM Automation remediation"]
    SH --> EB["EventBridge to ticketing"]
    AGG --> AUD["Auditor evidence pack"]
    LA --> AUD
```

## AWS Config

### Recorder（配置記錄器）

Configuration recorder 是 AWS Config 運作的核心。它在一個帳戶的一個區域內，為支援的資源類型記錄
configuration item（CI）。實務上要注意：

- **Recorder 類型。** Customer managed recorder 是你自己建立和控制的。部分 AWS 服務會為自身用途建立
  service-linked recorder；你不能更改它的範圍。
- **記錄頻率。** Continuous recording 會在資源每次變更時交付一個 CI。Daily recording 每個資源每 24
  小時最多交付一個 CI，而且只在有變更時才交付。你可以設定預設頻率，再按資源類型覆寫。
- **全域資源。** 2022 年 2 月之後加入的全域資源類型只會在其 home Region 記錄。全域 IAM 資源類型（user、
  group、role、customer managed policy）只能在 AWS Config 於 2022 年 2 月之前已支援的區域記錄。IAM
  類型只在一個區域記錄，否則每個區域都要為相同的 CI 付費。
- **按區域啟用。** 每個你使用的區域都必須啟用 Config，包括 ap-east-1 這類 opt-in 區域（在你啟用該區域之後）。
  你從不使用的區域，攻擊者仍然可以使用。

### Rules（規則）

- **Managed rule** 由 AWS 編寫，以識別碼引用，例如 `S3_BUCKET_PUBLIC_READ_PROHIBITED` 或
  `ENCRYPTED_VOLUMES`。識別碼不一定等於 rule 名稱：`restricted-ssh` 使用的是 `INCOMING_SSH_DISABLED`。
- **Custom rule** 可以由 Lambda 支援（`CUSTOM_LAMBDA`），或以 AWS CloudFormation Guard 編寫
  （`CUSTOM_POLICY`）。先從 Guard 開始；它不需要維護 Lambda。
- **觸發類型。** Change-triggered rule 在符合條件的資源變更時執行。Periodic rule 按排程執行（例如
  `root-account-mfa-enabled`）。
- **評估模式。** Detective 模式評估已存在的資源。Proactive 模式在部署前評估資源配置（只有部分 managed
  rule 支援）。

### Conformance pack（合規套件）

Conformance pack 是一個 YAML 範本，包含一組 rule 及可選的修復動作，作為一個單位部署。AWS 提供範例套件
（CIS、NIST、PCI DSS 等的營運最佳實踐），你也可以自行編寫。套件可部署到單一帳戶或整個 organization，自訂範本可以存放為
Systems Manager 文件。

有兩點要知道：套件內的 rule 會計入每個帳戶的 Config rule 配額；而且 AWS Config 並非為每個框架都提供範本（例如 SOC 2
或 GDPR），這些需要你自行對應。

### Aggregator（彙總器）

Aggregator 把多個帳戶及區域的 Config 資料（CI 與合規狀態）彙總到一個帳戶。它是唯讀的：你不能從 aggregator
部署 rule 或修復動作。在 security tooling 帳戶使用 organization aggregator，新帳戶就會自動納入。

### Remediation（修復）

修復動作執行 Systems Manager Automation 文件，可以是 AWS Config 提供的 managed 文件，或你自己的文件。它們可以是手動（有人按下修復）或自動。
任何可能令工作負載出問題的修復都先用手動，運行一段時間沒有問題後才改為自動。

## AWS Security Hub

### Security Hub 與 Security Hub CSPM

AWS 為產品改了名並拆分，令閱讀舊文章的人感到混淆：

- **Security Hub CSPM** 就是以前叫 Security Hub 的服務。它執行按標準分組的安全檢查（control）並產生
  finding。大部分 control 使用 service-linked AWS Config rule，所以 Config recorder 必須開啟，並記錄相關資源。
- **Security Hub**（新的統一版）以 OCSF 格式關聯 Security Hub CSPM、GuardDuty、Inspector、Macie 及
  IAM Access Analyzer 的 finding，並加入 automation rule 與工單整合（Jira Cloud、ServiceNow）。配合 Security Hub
  CSPM、GuardDuty 或 Inspector 使用時不另收費；你只需為啟用的服務付費。
- **Security Hub Essentials** 是可選的付費方案（按資源計價，有 30 天免費試用），加入 exposure finding、attack path
  圖、資源清單、unused access finding 及與其他雲端的整合。大規模啟用前請先看定價頁面。

### Security Hub CSPM 的標準

| 標準 | 備註 |
| --- | --- |
| AWS Foundational Security Best Practices (FSBP) | 我每個帳戶的預設 |
| CIS AWS Foundations Benchmark | 提供 5.0.0、3.0.0、1.4.0 及 1.2.0 版本；選審計員接受的最新版本 |
| NIST SP 800-53 Rev. 5 | 範圍廣；初期預計會有大量 finding |
| NIST SP 800-171 Rev. 2 | 用於受控非機密資訊的要求 |
| PCI DSS | 只用於持卡人資料範圍內的帳戶 |
| AWS Resource Tagging Standard | 有助強制執行成本與擁有者標籤 |
| AI Security Best Practices | 針對 AI 工作負載的較新標準 |

使用 consolidated control finding（`SECURITY_CONTROL`），這樣即使一個 control 屬於多個標準，也只產生一個 finding。

### Central configuration（集中配置）

有了 delegated administrator，Security Hub CSPM central configuration 可讓你選擇 home Region 及 linked
Region，然後把 configuration policy（啟用哪些標準與 control）套用到 organization、OU 或帳戶。集中管理的帳戶不能自行更改這些設定。
Cross-Region aggregation 會把 finding 彙總到 home Region。

## AWS Audit Manager：2026 年的狀況

:::warning

AWS Audit Manager 處於維護模式。由 2026 年 4 月 30 日起，它不再接受新客戶。現有客戶可以在目前的帳戶及區域繼續使用，但不能加入新的區域或新的
organization（如果是由 organization 的管理帳戶設定，仍可把該 organization 內的帳戶加入評估），而且 AWS 不打算推出新功能、框架或區域。

:::

Audit Manager 收集證據（來自 AWS Config、CloudTrail、Security Hub 及手動上傳），並對應到預建框架的 control，例如
CIS、PCI DSS、GDPR、HIPAA、SOC 2 及 GxP。它完全沒有在 ap-east-1 列出；ap-southeast-1 則有列出。

新建置的話，AWS 建議改用 AWS Config conformance pack。實務上我會用：

1. Config conformance pack 提供按框架組織的 rule 集與歷史。
2. Security Hub CSPM 標準提供有評分的 control 狀態。
3. CloudTrail 與 Config 交付到鎖定的 log archive bucket，作為原始證據。
4. GRC 工具（小團隊可用試算表）處理敘述、政策及審計員工作流程。

要留意你失去的部分：Config 的證據是 configuration item，而不是對應到 control 的 CloudTrail 活動，而且沒有現成的 SOC 2 或 GDPR 套件。

## IAM Access Analyzer

| Analyzer | 找出甚麼 | 費用模式 |
| --- | --- | --- |
| External access | 共享到帳戶或 organization 以外的資源 | 不收費 |
| Internal access | Organization 內哪些 principal 可以存取關鍵資源 | 按每個區域每月監控的資源計費 |
| Unused access | 未使用的 role、user、access key、密碼及權限 | 按每月分析的 IAM role 或 user 計費 |

Policy validation 與 policy generation 不收費；custom policy check 按次計費。在每個使用的區域建立 external
access analyzer，以 organization 作為 zone of trust。每個 partition 一個 unused access analyzer 就足夠，因為 IAM 是全域的。

## 多帳戶設定

```mermaid
flowchart TD
    MGMT["Management account"] -->|delegated admin| SEC["Security tooling account"]
    MGMT --> LOG["Log archive account"]
    WL["Workload accounts"] -->|CIs and findings| SEC
    WL -->|CloudTrail and Config files| LOG
    SEC --> AGG["Config aggregator and Security Hub home Region"]
```

1. Management 帳戶不放任何工作負載。只用它來啟用 trusted access 及註冊 delegated administrator。
2. 建立 **log archive 帳戶**，擁有存放 CloudTrail 與 Config 交付的 S3 bucket，並啟用 S3 Object Lock、versioning、
   禁止刪除的 bucket policy 及 SSE-KMS。
3. 建立 **security tooling 帳戶**，並把它設為 AWS Config、Security Hub CSPM、GuardDuty 及 IAM Access Analyzer 的
   delegated administrator。
4. 以 StackSets、Terraform 或 AWS Control Tower 把 Config recorder 與 delivery channel 部署到每個帳戶及區域。

在 management 帳戶為 AWS Config 啟用 trusted access 並註冊 delegated administrator（僅供說明，未經審閱請勿執行）：

```bash
aws organizations enable-aws-service-access \
  --service-principal=config.amazonaws.com

aws organizations enable-aws-service-access \
  --service-principal=config-multiaccountsetup.amazonaws.com

aws organizations register-delegated-administrator \
  --service-principal=config-multiaccountsetup.amazonaws.com \
  --account-id 111122223333

aws organizations register-delegated-administrator \
  --service-principal=config.amazonaws.com \
  --account-id 111122223333
```

註冊 AWS Config 的 delegated administrator 沒有主控台途徑。AWS Config 指南指明這一步要使用 AWS CLI。

## 區域可用性

| 服務 | ap-east-1（香港） | ap-southeast-1（新加坡） |
| --- | --- | --- |
| AWS Config | 有 | 有 |
| Security Hub CSPM | 有 | 有 |
| Security Hub（統一版）及 Essentials | 未核實 | 未核實 |
| AWS Audit Manager | 未列出（不提供） | 有，但不接受新客戶 |
| IAM Access Analyzer | 有 | 有 |
| CloudTrail | 見 [CloudTrail 頁面](/docs/cloud/aws/monitoring-governance/cloudtrail) | 見 CloudTrail 頁面 |

資料來源：各服務的 AWS General Reference endpoint 頁面（見參考資料）。ap-east-1 是 opt-in 區域：先在帳戶啟用該區域，再在其中啟用
Config 與 Security Hub CSPM。

## 以 Terraform 逐步設定

僅供說明，適用於 hashicorp/aws provider v6，示範 ap-east-1 的一個工作負載帳戶。交付 bucket 一般放在 log archive
帳戶；這裏放在本地只是為了縮短範例。

### Provider 及 AWS Config 的 IAM role

```hcl
terraform {
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
}

provider "aws" {
  region = "ap-east-1"
}

data "aws_caller_identity" "current" {}
data "aws_region" "current" {}

data "aws_iam_policy_document" "config_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["config.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "config" {
  name               = "aws-config-recorder"
  assume_role_policy = data.aws_iam_policy_document.config_assume.json
}

resource "aws_iam_role_policy_attachment" "config" {
  role       = aws_iam_role.config.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWS_ConfigRole"
}
```

### 交付 bucket

```hcl
resource "aws_s3_bucket" "config" {
  bucket = "config-delivery-111122223333-ap-east-1"
}

resource "aws_s3_bucket_public_access_block" "config" {
  bucket                  = aws_s3_bucket.config.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

data "aws_iam_policy_document" "config_bucket" {
  statement {
    sid       = "AWSConfigBucketPermissionsCheck"
    actions   = ["s3:GetBucketAcl", "s3:ListBucket"]
    resources = [aws_s3_bucket.config.arn]
    principals {
      type        = "Service"
      identifiers = ["config.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }
  }

  statement {
    sid       = "AWSConfigBucketDelivery"
    actions   = ["s3:PutObject"]
    resources = ["${aws_s3_bucket.config.arn}/AWSLogs/${data.aws_caller_identity.current.account_id}/Config/*"]
    principals {
      type        = "Service"
      identifiers = ["config.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "s3:x-amz-acl"
      values   = ["bucket-owner-full-control"]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }
  }
}

resource "aws_s3_bucket_policy" "config" {
  bucket = aws_s3_bucket.config.id
  policy = data.aws_iam_policy_document.config_bucket.json
}
```

### Recorder、delivery channel 及狀態

預設使用 continuous recording，elastic network interface 則每日記錄（在 VPC 內運行的 Lambda 或 ECS task 會令它頻繁變動），
全域 IAM 類型只在這個區域記錄。

```hcl
resource "aws_config_configuration_recorder" "this" {
  name     = "default"
  role_arn = aws_iam_role.config.arn

  recording_group {
    all_supported                 = true
    include_global_resource_types = true # 其他所有區域設為 false
  }

  recording_mode {
    recording_frequency = "CONTINUOUS"

    recording_mode_override {
      description         = "Record network interfaces daily to control cost"
      resource_types      = ["AWS::EC2::NetworkInterface"]
      recording_frequency = "DAILY"
    }
  }
}

resource "aws_config_delivery_channel" "this" {
  name           = "default"
  s3_bucket_name = aws_s3_bucket.config.bucket

  snapshot_delivery_properties {
    delivery_frequency = "TwentyFour_Hours"
  }

  depends_on = [aws_config_configuration_recorder.this, aws_s3_bucket_policy.config]
}

resource "aws_config_configuration_recorder_status" "this" {
  name       = aws_config_configuration_recorder.this.name
  is_enabled = true
  depends_on = [aws_config_delivery_channel.this]
}
```

#### 主控台步驟 {#console-config-recorder}

主控台精靈會一次完成 role、bucket、recorder 及 delivery channel 的設定。如果這些資源由 Terraform 管理，在主控台修改就會造成漂移，
下次執行 `terraform apply` 時會被還原。

1. 開啟 [AWS Config 主控台](https://console.aws.amazon.com/config/home)。
2. 在區域選擇器選擇 **Asia Pacific (Hong Kong)**（ap-east-1）。在每個使用的區域重複以下步驟。
3. 選擇 **Get started**。這裏不要使用 **1-click setup**。它會以 continuous 方式記錄所有資源類型並排除 IAM 類型，
   因此無法套用本例的每日覆寫。
4. 在 **Settings** 頁面的 **Recording method** 部分，選擇 **All resource types with customizable overrides**。
5. 在 **Default settings** 下保留 continuous recording。
6. 在 **Override settings** 下加入 `AWS::EC2::NetworkInterface`，並設為每日記錄。
7. 主控台會加入一個排除全域 IAM 資源類型的覆寫。只在 ap-east-1 對該覆寫選擇 **Remove**（移除），其他所有區域保留。
8. **Data retention period**（資料保留期）可保留預設值或自行設定。**IAM role for AWS Config** 選擇 service-linked role
   （建議）或現有的 role `aws-config-recorder`。
9. **Delivery method** 選擇 **Choose a bucket from your account**，再選擇
   `config-delivery-111122223333-ap-east-1`。如果 bucket 在 log archive 帳戶，則使用 **Choose a bucket from another account**。
10. 如有需要，在 **Amazon SNS topic** 下選擇 **Stream configuration changes and notifications to an Amazon SNS topic**。
    選擇 **Next**。
11. 在 **Rules** 頁面不加入任何 rule，直接選擇 **Next**。下一節會加入 rule。
12. 在 **Review** 頁面選擇 **Confirm**。
13. 如要檢查，在導覽窗格選擇 **Settings**，確認記錄方式、覆寫及 bucket。

主控台設定沒有 snapshot 交付頻率的欄位（上例的 `TwentyFour_Hours`）。請以 AWS CLI 或 Terraform 設定。

### 幾條 managed rule

```hcl
locals {
  managed_rules = {
    "cloudtrail-enabled"               = "CLOUD_TRAIL_ENABLED"
    "multi-region-cloudtrail-enabled"  = "MULTI_REGION_CLOUD_TRAIL_ENABLED"
    "root-account-mfa-enabled"         = "ROOT_ACCOUNT_MFA_ENABLED"
    "s3-bucket-public-read-prohibited" = "S3_BUCKET_PUBLIC_READ_PROHIBITED"
    "encrypted-volumes"                = "ENCRYPTED_VOLUMES"
    "restricted-ssh"                   = "INCOMING_SSH_DISABLED"
    "cloudwatch-log-group-encrypted"   = "CLOUDWATCH_LOG_GROUP_ENCRYPTED"
  }
}

resource "aws_config_config_rule" "managed" {
  for_each = local.managed_rules

  name = each.key

  source {
    owner             = "AWS"
    source_identifier = each.value
  }

  depends_on = [aws_config_configuration_recorder.this]
}
```

#### 主控台步驟 {#console-managed-rule}

1. 在 AWS Config 主控台（區域 ap-east-1）的導覽窗格選擇 **Rules**，再選擇 **Add rule**。
2. 在 **Specify rule type** 頁面的搜尋欄輸入 `restricted-ssh`，選取該 managed rule 後繼續。
3. 在 **Configure rule** 頁面檢查 **Name**（例如 `restricted-ssh`）及 **Description**。
4. 在 **Evaluation mode** 下保留 **Turn on detective evaluation**。
5. **Parameters** 保留預設值。在 **Review and create** 頁面檢查摘要，然後加入 rule。
6. 為 `local.managed_rules` 中的每條 rule 重複以上步驟。
7. 如要檢查，開啟 **Rules**。新 rule 會先顯示 **Evaluating...**，然後顯示合規結果。

### 一個小型 conformance pack

```hcl
resource "aws_config_conformance_pack" "baseline" {
  name = "baseline-storage-encryption"

  template_body = <<-EOT
    Resources:
      S3BucketServerSideEncryptionEnabled:
        Type: AWS::Config::ConfigRule
        Properties:
          ConfigRuleName: s3-bucket-server-side-encryption-enabled
          Source:
            Owner: AWS
            SourceIdentifier: S3_BUCKET_SERVER_SIDE_ENCRYPTION_ENABLED
      EncryptedVolumesPack:
        Type: AWS::Config::ConfigRule
        Properties:
          ConfigRuleName: encrypted-volumes-pack
          Source:
            Owner: AWS
            SourceIdentifier: ENCRYPTED_VOLUMES
  EOT

  depends_on = [aws_config_configuration_recorder.this]
}
```

#### 主控台步驟 {#console-conformance-pack}

1. 把 `template_body` 內的 YAML 儲存為本機檔案，不包括 `<<-EOT` 及 `EOT` 兩行。
2. 在 AWS Config 主控台（區域 ap-east-1）選擇 **Conformance packs**，再選擇 **Deploy conformance pack**。
3. **Conformance pack type** 選擇 **Custom conformance pack**。
4. 在 **Specify template** 下選擇 **Template is ready**，然後上載檔案。大於 50 KB 的範本必須來自 S3 bucket。選擇 **Next**。
5. 在 **Specify conformance pack details** 頁面輸入名稱 `baseline-storage-encryption`，然後選擇 **Next**。
6. 在 **Review and deploy** 頁面選擇 **Deploy conformance pack**。
7. 如要檢查，開啟 **Conformance packs**，等待套件完成部署。

如要使用 AWS 範例套件，在第 3 步改選 **Managed conformance pack**，並在 **Managed conformance pack source** 下選取。

### Organization aggregator（security tooling 帳戶）

```hcl
data "aws_iam_policy_document" "aggregator_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["config.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "aggregator" {
  name               = "aws-config-org-aggregator"
  assume_role_policy = data.aws_iam_policy_document.aggregator_assume.json
}

resource "aws_iam_role_policy_attachment" "aggregator" {
  role       = aws_iam_role.aggregator.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSConfigRoleForOrganizations"
}

resource "aws_config_configuration_aggregator" "org" {
  name = "organization"

  organization_aggregation_source {
    role_arn    = aws_iam_role.aggregator.arn
    all_regions = true
  }
}
```

#### 主控台步驟 {#console-org-aggregator}

登入 security tooling 帳戶（111122223333）。該帳戶必須已透過多帳戶設定一節的 CLI 註冊為 `config.amazonaws.com` 的
delegated administrator。

1. 開啟 AWS Config 主控台，選擇存放 aggregator 的區域，例如 ap-east-1。
2. 選擇 **Aggregators**，再選擇 **Create aggregator**。
3. 勾選 **Allow AWS Config to replicate data from source account(s)** 核取方塊，容許把資料複製到 aggregator 帳戶。
4. **Aggregator name** 輸入 `organization`。
5. 在 **Select source accounts** 下選擇 **Add my organization**。
6. 選擇 **Choose a role from your account** 並選取 `aws-config-org-aggregator`，或選擇 **Create a role** 讓 AWS Config 建立。
7. 在 **Regions** 下選取所有區域及 **Include future AWS Regions**。
8. 選擇 **Save**。
9. 如要檢查，開啟 **Aggregators**。AWS Config 會列出 `organization`，來源帳戶回報後其檢視便會出現資料。

### 明確指定標準的 Security Hub CSPM

`enable_default_standards` 預設為 true，會開啟 FSBP 及舊版 CIS 1.2.0。把它關掉，再訂閱你選定的標準。

```hcl
resource "aws_securityhub_account" "this" {
  enable_default_standards  = false
  control_finding_generator = "SECURITY_CONTROL"
  auto_enable_controls      = true
}

resource "aws_securityhub_standards_subscription" "fsbp" {
  standards_arn = "arn:aws:securityhub:${data.aws_region.current.region}::standards/aws-foundational-security-best-practices/v/1.0.0"
  depends_on    = [aws_securityhub_account.this]
}

resource "aws_securityhub_standards_subscription" "cis" {
  standards_arn = "arn:aws:securityhub:${data.aws_region.current.region}::standards/cis-aws-foundations-benchmark/v/3.0.0"
  depends_on    = [aws_securityhub_account.this]
}
```

#### 主控台步驟 {#console-security-hub-cspm}

1. 開啟 [Security Hub CSPM 主控台](https://console.aws.amazon.com/securityhub/)，在區域選擇器選擇
   **Asia Pacific (Hong Kong)**（ap-east-1）。
2. 首次使用時選擇 **Go to Security Hub CSPM**。
3. 歡迎頁面的 **Security standards** 部分列出核取方塊。保留選取 AWS Foundational Security Best Practices，並取消選取
   CIS AWS Foundations Benchmark v1.2.0。
4. 選擇 **Enable Security Hub**。
5. 在導覽窗格選擇 **Security standards**。在 CIS AWS Foundations Benchmark v3.0.0 的部分選擇 **Enable standard**。
6. 選擇 **Settings**，再選擇 **General**。在 **Controls** 部分選擇 **Edit**，開啟 **Consolidated control findings**，
   然後選擇 **Save**。變更最多需時 24 小時。
7. 在每個使用的區域重複以上步驟。
8. 如要檢查，開啟 **Summary** 或 **Security standards**。首次瀏覽後，安全分數通常在 30 分鐘內出現。

主控台可在歡迎頁面選擇標準，而 API 及 Terraform 的預設會開啟 FSBP 及 CIS 1.2.0。如果 organization 使用 central
configuration，請改為由 delegated administrator 在 configuration policy 中設定標準。

在 management 帳戶把 security tooling 帳戶指定為 delegated administrator：

```hcl
resource "aws_securityhub_organization_admin_account" "this" {
  admin_account_id = "111122223333"
}

resource "aws_organizations_delegated_administrator" "config" {
  account_id        = "111122223333"
  service_principal = "config-multiaccountsetup.amazonaws.com"
}
```

#### 主控台步驟 {#console-securityhub-delegated-admin}

1. 登入 management 帳戶，在 ap-east-1 開啟 Security Hub CSPM 主控台。
2. 如果該處尚未啟用 Security Hub CSPM，選擇 **Go to Security Hub CSPM**。在 **Designate delegated administrator** 頁面的
   **Delegated administrator account** 部分輸入 `111122223333`，然後選擇 **Set delegated administrator**。如果暫時不想開始
   central configuration，在之後的提示選擇 **Cancel**。
3. 如果 Security Hub CSPM 已經啟用，選擇 **Settings**，再選擇 **General**。在 **Delegated Administrator** 下輸入
   `111122223333`，然後選擇 **Delegate**。
4. 如要檢查，在 management 帳戶開啟 **Settings**，再選擇 **General**。**Delegated Administrator** 會顯示 111122223333。

主控台只為目前的區域設定 delegated administrator。每個區域請使用同一個帳戶。這個區塊中的 AWS Config delegated administrator
resource 沒有主控台途徑。

我沒有核對新的統一版 Security Hub 或 Essentials 方案專用的 provider resource；請在 console 管理，或先查看 provider 的 changelog。

## 費用注意事項

這裏不列價格；價格會變。影響帳單的因素：

- **AWS Config：** 每個帳戶每個區域交付的每個 configuration item，加上每次 rule 評估（分級）及每次 conformance pack rule
  評估（分級）。如果一條 rule 同時以 detective 及 proactive 模式運行，只會為 detective 評估收費。Continuous recording
  下頻繁變動的資源（network interface、auto scaling 執行個體）通常是意外支出的來源。見
  [AWS Config 定價頁面](https://aws.amazon.com/config/pricing/)。
- **Security Hub CSPM：** 按安全檢查及 finding 匯入計費。只由 Security Hub CSPM 標準啟用的 Config rule 不按 Config rule
  收費，但它們需要的 configuration item 仍會收費。
- **Security Hub（統一版）：** 本身不另收費；Essentials 按資源計價。見
  [Security Hub 定價頁面](https://aws.amazon.com/security-hub/pricing/)。
- **IAM Access Analyzer：** External access 免費；internal 及 unused access analyzer 按每月資源數或 principal 數計費。
- **儲存：** Config snapshot 與歷史的 S3 費用，以及使用 SSE-KMS 時的 KMS 請求。

降低費用的方法：頻繁變動的類型改用 daily recording、全域 IAM 類型只在一個區域記錄、排除從不審計的資源類型，以及不要在每個帳戶啟用所有標準。

## 配額與限制

| 項目 | 預設值 | 可調整 |
| --- | --- | --- |
| 每個帳戶每個區域的 AWS Config rule（套件內 rule 也計算在內） | 1,000 | 否 |
| 每個帳戶的 conformance pack | 50 | 否 |
| 每個 conformance pack 的 rule | 130 | 否 |
| 每個帳戶的 Config aggregator | 50 | 是 |
| 每個 aggregator 的帳戶 | 10,000 | 否 |
| 每個帳戶每個區域的 Config advanced query 已儲存查詢 | 300 | 是 |
| 每個 Security Hub CSPM 管理員的成員帳戶 | 10,000 | 否 |
| Security Hub CSPM automation rule | 100 | 否 |
| Security Hub CSPM custom action | 50 | 否 |
| Security Hub CSPM custom insight | 100 | 否 |
| Security Hub CSPM finding 保留期 | 90 日 | 否 |
| Audit Manager 評估範圍內的帳戶 | 250 | 是 |
| Audit Manager custom control / custom framework | 500 / 100 | 是 |

請一律在 Service Quotas 確認你帳戶及區域的現行數值。

## 安全最佳實踐

- 把 CloudTrail 與 Config 交付存放在獨立的 log archive 帳戶，啟用 Object Lock、versioning，並以 bucket policy 禁止刪除，
  只容許附帶 `aws:SourceAccount` 條件的 AWS 服務 principal 寫入。
- 以 SCP 保護設定本身：除 break-glass role 外，禁止所有人執行 `config:StopConfigurationRecorder`、
  `config:DeleteDeliveryChannel`、`securityhub:DisableSecurityHub` 以及 CloudTrail 的停止或刪除動作。
- 在每個已啟用的區域（包括 opt-in 區域）開啟 Config 與 Security Hub CSPM，並停用不使用的區域。
- 採用 delegated administrator 模式，日常安全工作不在 management 帳戶進行。
- 以 customer managed KMS key 加密交付 bucket，key policy 只容許需要的服務與 role。

## 監控與疑難排解

| 症狀 | 可能原因 | 解決方法 |
| --- | --- | --- |
| 大部分 Security Hub CSPM control 沒有資料 | Config recorder 關閉，或沒有記錄 control 需要的資源類型 | 啟用 recorder，並記錄所有支援的類型（或 control 需要的類型） |
| Config 交付失敗 | Bucket policy 缺少 Config 服務 principal、prefix 錯誤，或 KMS key policy 拒絕 Config | 修正 bucket 及 key policy；檢查 delivery channel 狀態 |
| Aggregator 沒有部分帳戶的資料 | 未啟用 organization trusted access，或那些帳戶及區域的 recorder 沒有運行 | 啟用 trusted access；在所有地方部署 recorder |
| 每個區域都有重複的 IAM finding | 所有區域都記錄全域 IAM 類型 | 全域類型只在一個區域記錄 |
| Config 帳單急升 | Continuous recording 記錄頻繁變動的類型 | 把這些類型改為 daily recording 或排除 |
| 部署 conformance pack 時出現配額錯誤 | 已達 rule 配額（套件內 rule 也計算在內） | 移除重複的 rule；合併套件 |

要留意的訊號：Config 合規變更及 Security Hub finding 的 EventBridge 事件（送到工單佇列，而不是 pager），以及 aggregator
中的 `cloudtrail-enabled` 與 recorder 狀態檢查。

## 常見陷阱

| 陷阱 | 為何有害 | 應對方法 |
| --- | --- | --- |
| `enable_default_standards` 保留為 true | 每個帳戶都會開啟 CIS 1.2.0（舊版）及 FSBP | 設為 false 並明確訂閱 |
| 新建置計劃使用 Audit Manager | 它不接受新客戶，而且 ap-east-1 不提供 | 使用 Config conformance pack、Security Hub CSPM 及 GRC 工具 |
| 以為 Security Hub 分數等於合規 | Control 只是技術檢查 | 把 control 對應到框架，並保留流程證據 |
| 忘記 opt-in 區域 | 在 ap-east-1 啟用前，那裏沒有 recorder 或標準 | 把 opt-in 區域加入 StackSet 或 Terraform 迴圈 |
| 期望 aggregator 推送 rule | Aggregator 是唯讀的 | 使用 organization rule 或 organization conformance pack |
| 依賴 Security Hub CSPM 90 日的 finding 保留期應付審計 | 較舊的 finding 已消失 | 透過 EventBridge 及 Firehose 把 finding 匯出到 S3 |
| 第一天就開啟自動修復 | 可能意外更改生產環境資源 | 先手動，再自動化安全的部分 |

## 審計準備檢查清單

- [ ] CloudTrail organization trail 交付到 log archive 帳戶，並開啟 log file validation。
- [ ] 每個帳戶及每個已啟用區域都在運行 Config recorder 與 delivery channel。
- [ ] Security tooling 帳戶的 organization aggregator 顯示所有帳戶。
- [ ] 已部署符合審計範圍內框架的 conformance pack。
- [ ] 已選定 Security Hub CSPM 標準，並透過 central configuration 啟用。
- [ ] 每個區域都有以 organization 為 zone of trust 的 external access analyzer。
- [ ] 與審計員協定證據保留期，並以 S3 Object Lock 及 lifecycle rule 執行。
- [ ] 為刻意停用的 control 建立有文件記錄的例外流程。

## 生產環境檢查清單

- [ ] 已為 Config、Security Hub CSPM 及 Access Analyzer 註冊 delegated administrator。
- [ ] SCP 防止停止 recorder、刪除 delivery channel 及停用 Security Hub。
- [ ] 已為頻繁變動的資源類型設定 daily recording 覆寫。
- [ ] 全域 IAM 類型只在一個區域記錄。
- [ ] Finding 送到工單系統，每個帳戶都有負責人。
- [ ] 修復動作先在非生產帳戶測試。
- [ ] 加入更多套件前已檢視配額（Config rule、conformance pack）。
- [ ] Budgets 對 Config 及 Security Hub 支出設有警示。

## 相關頁面

- [Amazon CloudWatch](/docs/cloud/aws/monitoring-governance/cloudwatch)
- [AWS CloudTrail](/docs/cloud/aws/monitoring-governance/cloudtrail)
- [AWS Certificate Manager](/docs/cloud/aws/networking-edge/acm)

## 參考資料

- [What is AWS Config?](https://docs.aws.amazon.com/config/latest/developerguide/WhatIsConfig.html)
- [Recording AWS resources with AWS Config](https://docs.aws.amazon.com/config/latest/developerguide/select-resources.html)
- [Conformance packs](https://docs.aws.amazon.com/config/latest/developerguide/conformance-packs.html)
- [Remediating noncompliant resources with AWS Config rules](https://docs.aws.amazon.com/config/latest/developerguide/remediation.html)
- [Multi-account multi-Region data aggregation](https://docs.aws.amazon.com/config/latest/developerguide/aggregate-data.html)
- [Register a delegated administrator for AWS Config](https://docs.aws.amazon.com/config/latest/developerguide/aggregated-register-delegated-administrator.html)
- [AWS Config managed rule: restricted-ssh](https://docs.aws.amazon.com/config/latest/developerguide/restricted-ssh.html)
- [AWS Config pricing](https://aws.amazon.com/config/pricing/)
- [What is AWS Security Hub?](https://docs.aws.amazon.com/securityhub/latest/userguide/what-is-securityhub-v2.html)
- [What is AWS Security Hub CSPM?](https://docs.aws.amazon.com/securityhub/latest/userguide/what-is-securityhub.html)
- [Standards reference for Security Hub CSPM](https://docs.aws.amazon.com/securityhub/latest/userguide/standards-reference.html)
- [CIS AWS Foundations Benchmark in Security Hub CSPM](https://docs.aws.amazon.com/securityhub/latest/userguide/cis-aws-foundations-benchmark.html)
- [Understanding central configuration in Security Hub CSPM](https://docs.aws.amazon.com/securityhub/latest/userguide/central-configuration-intro.html)
- [AWS Security Hub pricing](https://aws.amazon.com/security-hub/pricing/)
- [AWS Audit Manager availability change](https://docs.aws.amazon.com/audit-manager/latest/userguide/audit-manager-availability-change.html)
- [What is IAM Access Analyzer?](https://docs.aws.amazon.com/IAM/latest/UserGuide/what-is-access-analyzer.html)
- [IAM Access Analyzer pricing](https://aws.amazon.com/iam/access-analyzer/pricing/)
- [AWS Config endpoints and quotas](https://docs.aws.amazon.com/general/latest/gr/awsconfig.html)
- [Security Hub endpoints and quotas](https://docs.aws.amazon.com/general/latest/gr/sechub.html)
- [AWS Audit Manager endpoints and quotas](https://docs.aws.amazon.com/general/latest/gr/audit-manager.html)
- [IAM Access Analyzer endpoints and quotas](https://docs.aws.amazon.com/general/latest/gr/access-analyzer.html)
- [Terraform: aws_config_configuration_recorder](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/config_configuration_recorder)
- [Terraform: aws_securityhub_standards_subscription](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/securityhub_standards_subscription)
- [Manual setup for AWS Config](https://docs.aws.amazon.com/config/latest/developerguide/manual-setup.title.html)
- [1-click setup for AWS Config](https://docs.aws.amazon.com/config/latest/developerguide/1-click-setup.html)
- [Adding AWS Config Rules](https://docs.aws.amazon.com/config/latest/developerguide/evaluate-config_add-rules.html)
- [Deploying Conformance Packs for AWS Config](https://docs.aws.amazon.com/config/latest/developerguide/conformance-pack-deploy.html)
- [Creating Aggregators for AWS Config](https://docs.aws.amazon.com/config/latest/developerguide/aggregated-create.html)
- [Enabling Security Hub CSPM](https://docs.aws.amazon.com/securityhub/latest/userguide/securityhub-settingup.html)
- [Enabling a security standard](https://docs.aws.amazon.com/securityhub/latest/userguide/enable-standards.html)
- [Generating and updating control findings](https://docs.aws.amazon.com/securityhub/latest/userguide/controls-findings-create-update.html)
- [Integrating Security Hub CSPM with AWS Organizations](https://docs.aws.amazon.com/securityhub/latest/userguide/designate-orgs-admin-account.html)
