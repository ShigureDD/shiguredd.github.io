---
sidebar_position: 2
description: 我如何設定 AWS CloudTrail 組織追蹤，配合已鎖定的 S3 日誌封存、KMS 加密、CloudWatch Logs 警報及 Athena 查詢，並附 ap-east-1 選擇加入區域的注意事項。
author: ShigureDD
tags:
  - AWS
  - CloudTrail
  - Monitoring
  - Governance
  - Security
  - Terraform
keywords:
  - AWS CloudTrail
  - 組織追蹤
  - 多區域追蹤
  - 日誌檔案完整性驗證
  - CloudTrail Lake
  - CloudWatch Logs metric filter
  - Athena CloudTrail
  - 選擇加入區域
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# AWS CloudTrail

CloudTrail 是 AWS 帳戶的稽核日誌：誰呼叫了哪個 API、從哪裡呼叫、結果如何。本頁記錄我如何在整個組織中運行它：一條多區域組織追蹤（organization trail），日誌送往獨立日誌封存帳戶中已鎖定的 bucket，另有一份 CloudWatch Logs 副本用於即時警報，並以 Athena 進行調查。指標及儀表板見 [CloudWatch](/docs/cloud/aws/monitoring-governance/cloudwatch)；建基於這些日誌的合規視圖見[稽核與合規](/docs/cloud/aws/monitoring-governance/audit-compliance)。

已於 2026 年 12 月對照官方文件核實。

## 何時用哪一種

CloudTrail 有三種保存事件的方式，很容易混淆：

| 選項 | 你會得到 | 保留期 | 費用 |
| --- | --- | --- | --- |
| [Event history](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/view-cloudtrail-events.html) | 管理事件，按區域劃分，可在主控台或以 `LookupEvents` 搜尋 | 90 日，不可變更 | 不收費 |
| Trail | 事件以 gzip JSON 檔案送往 S3，亦可選擇送往 CloudWatch Logs | 物件保留多久便多久 | 第一份管理事件副本免費；資料、網絡活動及 Insights 事件收費 |
| [CloudTrail Lake](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/cloudtrail-lake.html) | 受管事件資料存放區，支援 SQL 查詢 | 最長 3,653 日（一年可延長定價）或 2,557 日（七年定價） | 按擷取量、保留期及查詢收費 |

:::warning CloudTrail Lake 可用性
CloudTrail Lake [自 2026 年 5 月 31 日起不再接受新客戶](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/cloudtrail-lake-service-availability-change.html)。現有客戶可以繼續使用，但只會收到重大錯誤修正及安全更新，AWS 建議把分析工作遷移到 Amazon CloudWatch。Trail、CloudTrail Insights 及彙總事件不受影響。新建的設定我會用 trail 加 Athena。
:::

想快速回答「昨天誰改了這個」，用 event history。任何需要保存、發出警報或日後作為證明的東西，用 trail。不要只依賴 event history：它只涵蓋管理事件、只保留 90 日，而且每次只看一個區域。

## 事件類型

摘自 [CloudTrail 概念](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/cloudtrail-concepts.html)：

- **管理事件**：控制平面操作，例如 `CreateBucket`、`RunInstances`、`AttachRolePolicy` 及主控台登入。Trail 預設記錄這些事件。
- **[資料事件](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/logging-data-events-with-cloudtrail.html)**：資源操作，例如 S3 `GetObject` 或 Lambda `Invoke`。數量龐大，預設關閉，按事件收費。只選擇你需要的資源。
- **[網絡活動事件](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/logging-network-events-with-cloudtrail.html)**：供 VPC endpoint 擁有者使用，記錄經你的 VPC endpoint 發出的 API 呼叫，包括被拒絕的呼叫（`VpceAccessDenied`）。適合用來證明資料邊界有效。
- **[Insights 事件](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/logging-insights-events-with-cloudtrail.html)**：CloudTrail 學習 API 呼叫率及 API 錯誤率的基線，在活動異常時記錄事件。

IAM、AWS STS 及 CloudFront 等全球服務的事件，會送往包含全球服務事件的 trail。它們大多會記錄為在美國東部（維吉尼亞北部）發生，所以即使你從不在 us-east-1 部署，查詢時也不要把它過濾掉。

## 架構

```mermaid
flowchart LR
  subgraph ORG["AWS Organizations o-exampleorgid"]
    MA["Management account"]
    MEM["Member accounts"]
  end
  TRAIL["Organization trail, multi-Region, home ap-southeast-1"]
  subgraph LA["Log archive account"]
    S3["S3 bucket, Object Lock, SSE-KMS"]
    KMS["KMS key"]
  end
  CWL["CloudWatch Logs group"]
  MF["Metric filters"]
  AL["CloudWatch alarms"]
  EB["EventBridge rules"]
  SNS["SNS security topic"]
  ATH["Athena"]
  MA --> TRAIL
  MEM --> TRAIL
  TRAIL --> S3
  KMS -.-> S3
  TRAIL --> CWL
  CWL --> MF
  MF --> AL
  AL --> SNS
  TRAIL -. "AWS API Call via CloudTrail" .-> EB
  EB --> SNS
  ATH --> S3
```

設計決定：

- **組織追蹤**，由管理帳戶或委派管理員建立，所以每個成員帳戶都會自動涵蓋，而且[成員帳戶無法修改或刪除它](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/creating-trail-organization.html)。
- **獨立的日誌封存帳戶**存放 bucket 及 KMS 金鑰，工作負載帳戶的管理員便無法觸碰證據。
- Bucket 啟用 **Object Lock 及版本控制**，再加上生命週期規則，把舊日誌移到較冷的儲存類別，並在保留期後到期刪除。
- 使用客戶受管金鑰的 **SSE-KMS** 及**日誌檔案完整性驗證**，讓你能證明檔案未被更改。

## 選擇加入區域及主區域

ap-east-1（香港）是需選擇加入的區域。CloudTrail 在 [ap-east-1 及 ap-southeast-1](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/cloudtrail-supported-regions.html) 均受支援，但 trail 的主區域（home Region）很重要：

- [多區域 trail](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/cloudtrail-multi-region-trails.html) 套用於帳戶中所有已啟用的區域。日後啟用選擇加入區域時，CloudTrail 會在該區域建立 trail 副本。這是最終一致的，可能需時數小時。只在主區域修改 trail。
- 若組織追蹤是多區域，而主區域**不是**選擇加入區域，每個成員帳戶的每個已啟用區域都會建立副本，成員啟用新的選擇加入區域時亦會加入。
- 若主區域**是**選擇加入區域，成員帳戶只有在啟用了該區域後才會傳送活動。

因此，即使我的工作負載預設在 ap-east-1，下面的組織追蹤仍以 **ap-southeast-1** 作為主區域。對於每個已啟用香港區域的帳戶，trail 仍會記錄 ap-east-1 的活動。

## 以 Terraform 逐步設定

以下 Terraform 僅作示例，目標為 hashicorp/aws provider v6。使用前請先審閱。前提：已啟用全部功能的 AWS Organizations，以及 CloudTrail 的受信任存取（`aws_service_access_principals` 中包含 `cloudtrail.amazonaws.com`）。

### 1. Provider 及名稱

```hcl
terraform {
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
}

# Management account; the trail's home Region is not an opt-in Region
provider "aws" {
  region = "ap-southeast-1"
}

# Log archive account holds the bucket and the KMS key
provider "aws" {
  alias  = "log_archive"
  region = "ap-southeast-1"

  assume_role {
    role_arn = "arn:aws:iam::444455556666:role/TerraformDeploy"
  }
}

locals {
  org_id              = "o-exampleorgid"
  management_account  = "111122223333"
  log_archive_account = "444455556666"
  trail_name          = "org-trail"
  trail_arn           = "arn:aws:cloudtrail:ap-southeast-1:111122223333:trail/org-trail"
  bucket_name         = "example-org-cloudtrail-444455556666"
}
```

### 2. 日誌封存帳戶中的 KMS 金鑰

金鑰政策依照 [CloudTrail KMS 金鑰政策](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/create-kms-key-policy-for-cloudtrail.html)的指引。金鑰與 bucket 位於同一區域。

```hcl
data "aws_iam_policy_document" "trail_kms" {
  statement {
    sid       = "EnableAccountAdministration"
    actions   = ["kms:*"]
    resources = ["*"]

    principals {
      type        = "AWS"
      identifiers = ["arn:aws:iam::${local.log_archive_account}:root"]
    }
  }

  statement {
    sid       = "AllowCloudTrailEncryptLogs"
    actions   = ["kms:GenerateDataKey*"]
    resources = ["*"]

    principals {
      type        = "Service"
      identifiers = ["cloudtrail.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:SourceArn"
      values   = [local.trail_arn]
    }

    condition {
      test     = "StringLike"
      variable = "kms:EncryptionContext:aws:cloudtrail:arn"
      values   = ["arn:aws:cloudtrail:*:${local.management_account}:trail/*"]
    }
  }

  statement {
    sid       = "AllowCloudTrailDescribeKey"
    actions   = ["kms:DescribeKey"]
    resources = ["*"]

    principals {
      type        = "Service"
      identifiers = ["cloudtrail.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:SourceArn"
      values   = [local.trail_arn]
    }
  }

  statement {
    sid       = "AllowAuditorsDecrypt"
    actions   = ["kms:Decrypt"]
    resources = ["*"]

    principals {
      type        = "AWS"
      identifiers = ["arn:aws:iam::${local.log_archive_account}:role/SecurityAudit"]
    }
  }
}

resource "aws_kms_key" "trail" {
  provider                = aws.log_archive
  description             = "CloudTrail organization trail logs"
  enable_key_rotation     = true
  deletion_window_in_days = 30
  policy                  = data.aws_iam_policy_document.trail_kms.json
}
```

#### 主控台步驟 {#console-kms-key}

1. 登入日誌封存帳戶（444455556666），開啟 [AWS KMS console](https://console.aws.amazon.com/kms)。在右上角的區域選擇器選擇 **Asia Pacific (Singapore)**（ap-southeast-1）。
2. 在導覽窗格選擇 **Customer managed keys**，然後選擇 **Create key**。
3. **Key type** 選擇 **Symmetric**，**Key usage** 選擇 **Encrypt and decrypt**，然後選擇 **Next**。
4. 輸入別名，例如 `org-cloudtrail`，以及描述 `CloudTrail organization trail logs`。主控台規定必須設定別名。選擇 **Next**。
5. 選擇管理此金鑰的 IAM 使用者及角色，然後選擇 **Next**。不要加入金鑰使用者（key users）。CloudTrail 的存取權限來自金鑰政策。選擇 **Next**。
6. 檢查設定，然後選擇 **Finish**。
7. 選擇新的別名以開啟金鑰詳情。在 **Key policy** 部分選擇 **Switch to policy view**，再選擇 **Edit**。以下方的 JSON 取代整份政策，其陳述式與上面的 HCL 相同，然後選擇 **Save changes**。
8. 選擇 **Key rotation** 分頁。在 **Automatic key rotation** 部分選擇 **Edit**，將 **Key rotation** 設為 **Enable**，保留預設的 365 日輪替週期，然後選擇 **Save**。
9. 如要檢查，重新開啟金鑰。政策檢視應顯示四個陳述式 ID，**Key rotation** 分頁應顯示已啟用自動輪替。

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "EnableAccountAdministration",
      "Effect": "Allow",
      "Principal": { "AWS": "arn:aws:iam::444455556666:root" },
      "Action": "kms:*",
      "Resource": "*"
    },
    {
      "Sid": "AllowCloudTrailEncryptLogs",
      "Effect": "Allow",
      "Principal": { "Service": "cloudtrail.amazonaws.com" },
      "Action": "kms:GenerateDataKey*",
      "Resource": "*",
      "Condition": {
        "StringEquals": { "aws:SourceArn": "arn:aws:cloudtrail:ap-southeast-1:111122223333:trail/org-trail" },
        "StringLike": { "kms:EncryptionContext:aws:cloudtrail:arn": "arn:aws:cloudtrail:*:111122223333:trail/*" }
      }
    },
    {
      "Sid": "AllowCloudTrailDescribeKey",
      "Effect": "Allow",
      "Principal": { "Service": "cloudtrail.amazonaws.com" },
      "Action": "kms:DescribeKey",
      "Resource": "*",
      "Condition": {
        "StringEquals": { "aws:SourceArn": "arn:aws:cloudtrail:ap-southeast-1:111122223333:trail/org-trail" }
      }
    },
    {
      "Sid": "AllowAuditorsDecrypt",
      "Effect": "Allow",
      "Principal": { "AWS": "arn:aws:iam::444455556666:role/SecurityAudit" },
      "Action": "kms:Decrypt",
      "Resource": "*"
    }
  ]
}
```

主控台建立金鑰時沒有刪除等待期欄位。只有在排程刪除金鑰時才會選擇等待期。主控台寫入的預設金鑰政策亦與 HCL 政策不同，因此必須將其取代。

### 3. 日誌封存 bucket

```hcl
resource "aws_s3_bucket" "trail" {
  provider            = aws.log_archive
  bucket              = local.bucket_name
  object_lock_enabled = true
}

resource "aws_s3_bucket_versioning" "trail" {
  provider = aws.log_archive
  bucket   = aws_s3_bucket.trail.id

  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_object_lock_configuration" "trail" {
  provider = aws.log_archive
  bucket   = aws_s3_bucket.trail.id

  rule {
    default_retention {
      mode = "GOVERNANCE"
      days = 365
    }
  }
}

resource "aws_s3_bucket_public_access_block" "trail" {
  provider                = aws.log_archive
  bucket                  = aws_s3_bucket.trail.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "trail" {
  provider = aws.log_archive
  bucket   = aws_s3_bucket.trail.id

  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "trail" {
  provider = aws.log_archive
  bucket   = aws_s3_bucket.trail.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm     = "aws:kms"
      kms_master_key_id = aws_kms_key.trail.arn
    }
    bucket_key_enabled = true
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "trail" {
  provider = aws.log_archive
  bucket   = aws_s3_bucket.trail.id

  rule {
    id     = "archive-then-expire"
    status = "Enabled"

    filter {}

    transition {
      days          = 90
      storage_class = "GLACIER_IR"
    }

    # Set this to your own retention requirement
    expiration {
      days = 2557
    }

    noncurrent_version_expiration {
      noncurrent_days = 30
    }
  }
}
```

#### 主控台步驟 {#console-log-archive-bucket}

1. 留在日誌封存帳戶，開啟 [Amazon S3 console](https://console.aws.amazon.com/s3/)。在導覽列的區域選擇器選擇 **Asia Pacific (Singapore)**（ap-southeast-1）。Bucket 必須與 KMS 金鑰位於同一區域。
2. 選擇 **General purpose buckets**，然後選擇 **Create bucket**。
3. **Bucket name** 輸入 `example-org-cloudtrail-444455556666`。
4. 在 **Object Ownership** 下保留 **Bucket owner enforced (default)**。在 **Block Public Access settings for this bucket** 下保留全部四項設定開啟。
5. 在 **Bucket Versioning** 下選擇 **Enable**。
6. 在 **Default encryption** 下，**Encryption type** 選擇 **Server-side encryption with AWS Key Management Service keys (SSE-KMS)**。**AWS KMS key** 選擇 **Choose from your AWS KMS keys**，並選取 `org-cloudtrail` 金鑰。保留 **Bucket Key** 啟用。
7. 展開 **Advanced settings**。在 Object Lock 下選擇 **Enable** 並確認警告。選擇 **Create bucket**。
8. 開啟該 bucket，選擇 **Properties** 分頁。在 **Object Lock** 部分選擇 **Edit**。將 **Default retention** 設為 **Enable**，**Retention mode** 設為 **Governance mode**，**Default retention period** 設為 `365` 日。選擇 **Save changes**。
9. 選擇 **Management** 分頁，然後選擇 **Create lifecycle rule**。**Lifecycle rule name** 輸入 `archive-then-expire`。選擇 **This rule applies to all objects in the bucket**，並勾選 **I acknowledge that this rule applies to all objects in the bucket**。
10. 在 **Lifecycle rule actions** 下勾選 **Transition current versions of objects between storage classes**、**Expire current versions of objects** 及 **Permanently delete previous versions of objects**。
11. 在 **Storage class transitions** 下選擇 **S3 Glacier Instant Retrieval**，並在 **Days after object creation** 輸入 `90`。在 **Expire current versions of objects** 下，於 **Number of days after object creation** 輸入 `2557`。在 **Permanently delete noncurrent versions of objects** 下，於 **Days after objects become noncurrent** 輸入 `30`。選擇 **Create rule**。
12. 如要檢查，規則應出現在 **Lifecycle rules** 之下，**Properties** 分頁應顯示已啟用版本控制、使用該金鑰的 SSE-KMS，以及 Object Lock 預設保留設定。

### 4. Bucket 政策

陳述式來自 [CloudTrail S3 bucket 政策](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/create-s3-bucket-policy-for-cloudtrail.html)頁面：一條 ACL 檢查、一條寫入管理帳戶前綴的陳述式，以及一條寫入組織前綴的陳述式。我另外加上只允許 TLS 的拒絕陳述式。

```hcl
data "aws_iam_policy_document" "trail_bucket" {
  statement {
    sid       = "AWSCloudTrailAclCheck"
    actions   = ["s3:GetBucketAcl"]
    resources = [aws_s3_bucket.trail.arn]

    principals {
      type        = "Service"
      identifiers = ["cloudtrail.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:SourceArn"
      values   = [local.trail_arn]
    }
  }

  statement {
    sid       = "AWSCloudTrailWrite"
    actions   = ["s3:PutObject"]
    resources = ["${aws_s3_bucket.trail.arn}/AWSLogs/${local.management_account}/*"]

    principals {
      type        = "Service"
      identifiers = ["cloudtrail.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "s3:x-amz-acl"
      values   = ["bucket-owner-full-control"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:SourceArn"
      values   = [local.trail_arn]
    }
  }

  statement {
    sid       = "AWSCloudTrailOrganizationWrite"
    actions   = ["s3:PutObject"]
    resources = ["${aws_s3_bucket.trail.arn}/AWSLogs/${local.org_id}/*"]

    principals {
      type        = "Service"
      identifiers = ["cloudtrail.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "s3:x-amz-acl"
      values   = ["bucket-owner-full-control"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:SourceArn"
      values   = [local.trail_arn]
    }
  }

  statement {
    sid       = "DenyInsecureTransport"
    effect    = "Deny"
    actions   = ["s3:*"]
    resources = [aws_s3_bucket.trail.arn, "${aws_s3_bucket.trail.arn}/*"]

    principals {
      type        = "AWS"
      identifiers = ["*"]
    }

    condition {
      test     = "Bool"
      variable = "aws:SecureTransport"
      values   = ["false"]
    }
  }
}

resource "aws_s3_bucket_policy" "trail" {
  provider = aws.log_archive
  bucket   = aws_s3_bucket.trail.id
  policy   = data.aws_iam_policy_document.trail_bucket.json
}
```

#### 主控台步驟 {#console-bucket-policy}

1. 在 S3 主控台選擇 **General purpose buckets**，開啟 `example-org-cloudtrail-444455556666`。
2. 選擇 **Permissions** 分頁。在 **Bucket policy** 下選擇 **Edit**。
3. 在 **Policy** 方塊貼上下方的 JSON。其四個陳述式與上面的 HCL 相同。選擇 **Save changes**。
4. 如要檢查，**Permissions** 分頁的 **Bucket policy** 下應顯示該政策。

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "AWSCloudTrailAclCheck",
      "Effect": "Allow",
      "Principal": { "Service": "cloudtrail.amazonaws.com" },
      "Action": "s3:GetBucketAcl",
      "Resource": "arn:aws:s3:::example-org-cloudtrail-444455556666",
      "Condition": {
        "StringEquals": { "aws:SourceArn": "arn:aws:cloudtrail:ap-southeast-1:111122223333:trail/org-trail" }
      }
    },
    {
      "Sid": "AWSCloudTrailWrite",
      "Effect": "Allow",
      "Principal": { "Service": "cloudtrail.amazonaws.com" },
      "Action": "s3:PutObject",
      "Resource": "arn:aws:s3:::example-org-cloudtrail-444455556666/AWSLogs/111122223333/*",
      "Condition": {
        "StringEquals": {
          "s3:x-amz-acl": "bucket-owner-full-control",
          "aws:SourceArn": "arn:aws:cloudtrail:ap-southeast-1:111122223333:trail/org-trail"
        }
      }
    },
    {
      "Sid": "AWSCloudTrailOrganizationWrite",
      "Effect": "Allow",
      "Principal": { "Service": "cloudtrail.amazonaws.com" },
      "Action": "s3:PutObject",
      "Resource": "arn:aws:s3:::example-org-cloudtrail-444455556666/AWSLogs/o-exampleorgid/*",
      "Condition": {
        "StringEquals": {
          "s3:x-amz-acl": "bucket-owner-full-control",
          "aws:SourceArn": "arn:aws:cloudtrail:ap-southeast-1:111122223333:trail/org-trail"
        }
      }
    },
    {
      "Sid": "DenyInsecureTransport",
      "Effect": "Deny",
      "Principal": { "AWS": "*" },
      "Action": "s3:*",
      "Resource": [
        "arn:aws:s3:::example-org-cloudtrail-444455556666",
        "arn:aws:s3:::example-org-cloudtrail-444455556666/*"
      ],
      "Condition": {
        "Bool": { "aws:SecureTransport": "false" }
      }
    }
  ]
}
```

如果此 bucket 由 Terraform 管理，在主控台修改政策會造成漂移（drift）。下次執行 `terraform apply` 時，HCL 版本會將其覆寫。

### 5. 送往 CloudWatch Logs

Log group 必須位於 trail 的主區域。見[把事件送往 CloudWatch Logs](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/send-cloudtrail-events-to-cloudwatch-logs.html)。

```hcl
resource "aws_cloudwatch_log_group" "trail" {
  name              = "/aws/cloudtrail/org-trail"
  retention_in_days = 365
}

data "aws_iam_policy_document" "trail_cwl_assume" {
  statement {
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["cloudtrail.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "trail_cwl" {
  name               = "cloudtrail-to-cloudwatch-logs"
  assume_role_policy = data.aws_iam_policy_document.trail_cwl_assume.json
}

data "aws_iam_policy_document" "trail_cwl" {
  statement {
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.trail.arn}:log-stream:*"]
  }
}

resource "aws_iam_role_policy" "trail_cwl" {
  name   = "cloudtrail-to-cloudwatch-logs"
  role   = aws_iam_role.trail_cwl.id
  policy = data.aws_iam_policy_document.trail_cwl.json
}
```

主控台沒有獨立的步驟處理這部分。下一步的追蹤精靈可以建立 log group 及 IAM 角色（**New**），或使用上面建立的資源（**Existing**）。

### 6. 組織追蹤

```hcl
resource "aws_cloudtrail" "org" {
  name                          = local.trail_name
  s3_bucket_name                = aws_s3_bucket.trail.id
  is_organization_trail         = true
  is_multi_region_trail         = true
  include_global_service_events = true
  enable_log_file_validation    = true
  kms_key_id                    = aws_kms_key.trail.arn
  cloud_watch_logs_group_arn    = "${aws_cloudwatch_log_group.trail.arn}:*"
  cloud_watch_logs_role_arn     = aws_iam_role.trail_cwl.arn

  # All management events
  advanced_event_selector {
    name = "Management events"

    field_selector {
      field  = "eventCategory"
      equals = ["Management"]
    }
  }

  # Data events for one sensitive bucket only
  advanced_event_selector {
    name = "S3 data events for the sensitive bucket"

    field_selector {
      field  = "eventCategory"
      equals = ["Data"]
    }

    field_selector {
      field  = "resources.type"
      equals = ["AWS::S3::Object"]
    }

    field_selector {
      field       = "resources.ARN"
      starts_with = ["arn:aws:s3:::example-sensitive-bucket/"]
    }
  }

  # Optional, billed per event analyzed
  # insight_selector {
  #   insight_type = "ApiCallRateInsight"
  # }

  depends_on = [
    aws_s3_bucket_policy.trail,
    aws_iam_role_policy.trail_cwl,
  ]
}
```

#### 主控台步驟 {#console-organization-trail}

1. 登入管理帳戶（111122223333），開啟 [CloudTrail console](https://console.aws.amazon.com/cloudtrail/)。在區域選擇器選擇 **Asia Pacific (Singapore)**（ap-southeast-1）。建立追蹤時所在的區域會成為其主區域。
2. 在導覽窗格選擇 **Trails**，然後選擇 **Create trail**。
3. **Trail name** 輸入 `org-trail`。勾選 **Enable for all accounts in my organization**。
4. **Storage location** 選擇 **Use existing S3 bucket**。在 **Trail log bucket name** 輸入 `example-org-cloudtrail-444455556666`。該 bucket 位於另一個帳戶，因此需要手動輸入名稱。
5. **Log file SSE-KMS encryption** 保留 **Enabled**。選擇 **Existing**，並在 **AWS KMS Alias** 輸入日誌封存帳戶中 `org-cloudtrail` 金鑰的完整 ARN。位於另一個帳戶的金鑰必須使用 ARN。
6. 在 **Additional settings** 下，將 **Log file validation** 設為 **Enabled**。
7. **CloudWatch Logs** 選擇 **Enabled**。Log group 選擇 **Existing** 並輸入 `/aws/cloudtrail/org-trail`，或選擇 **New** 並使用相同名稱。IAM 角色選擇 **Existing** 並選取 `cloudtrail-to-cloudwatch-logs`，或選擇 **New** 並檢查 **Policy document**。在主控台中，只有管理帳戶可以為組織追蹤設定 CloudWatch Logs。
8. 選擇 **Next**。在 **Choose log events** 頁面勾選 **Management events** 及 **Data events**。在 **Management events** 下，**API activity** 保留勾選 **Read** 及 **Write**。
9. 在 **Data events** 下，**Resource type** 選擇 S3 物件資源類型。將日誌選擇器範本改為 **Custom**，並在 **Selector name** 輸入 `S3 data events for the sensitive bucket`。為 **resources.ARN** 欄位加入條件，運算子選擇「starts with」，值為 `arn:aws:s3:::example-sensitive-bucket/`。可在 **JSON view** 檢查結果。
10. 不要勾選 **Insights events**。選擇 **Next**。在 **Review and create** 頁面選擇 **Create trail**。
11. 如要檢查，**Trails** 頁面應列出 `org-trail`，並顯示為多區域組織追蹤。數分鐘後，bucket 的 `AWSLogs/o-exampleorgid/` 之下應出現物件。

在主控台建立的追蹤一律是多區域追蹤，與 `is_multi_region_trail = true` 一致。如果 log group 選擇了 **New**，請在 CloudWatch 主控台開啟該 log group 並修改 **Retention**，將 **Expire events after** 設為 365 日，與 HCL 相同。

### 7. Metric filter 及警報

模式取自 [Security Hub CloudWatch 控制項](https://docs.aws.amazon.com/securityhub/latest/userguide/cloudwatch-controls.html)（CIS 基準）。

```hcl
resource "aws_sns_topic" "security" {
  name = "cloudtrail-security-alerts"
}

locals {
  security_filters = {
    "root-account-usage"       = "{ $.userIdentity.type=\"Root\" && $.userIdentity.invokedBy NOT EXISTS && $.eventType !=\"AwsServiceEvent\"}"
    "console-login-without-mfa" = "{ ($.eventName = \"ConsoleLogin\") && ($.additionalEventData.MFAUsed != \"Yes\") && ($.userIdentity.type = \"IAMUser\") && ($.responseElements.ConsoleLogin = \"Success\") }"
    "iam-policy-changes"       = "{ ($.eventSource=iam.amazonaws.com) && (($.eventName=DeleteGroupPolicy) || ($.eventName=DeleteRolePolicy) || ($.eventName=DeleteUserPolicy) || ($.eventName=PutGroupPolicy) || ($.eventName=PutRolePolicy) || ($.eventName=PutUserPolicy) || ($.eventName=CreatePolicy) || ($.eventName=DeletePolicy) || ($.eventName=CreatePolicyVersion) || ($.eventName=DeletePolicyVersion) || ($.eventName=AttachRolePolicy) || ($.eventName=DetachRolePolicy) || ($.eventName=AttachUserPolicy) || ($.eventName=DetachUserPolicy) || ($.eventName=AttachGroupPolicy) || ($.eventName=DetachGroupPolicy))}"
    "cloudtrail-config-changes" = "{ ($.eventName=CreateTrail) || ($.eventName=UpdateTrail) || ($.eventName=DeleteTrail) || ($.eventName=StartLogging) || ($.eventName=StopLogging)}"
  }
}

resource "aws_cloudwatch_log_metric_filter" "security" {
  for_each       = local.security_filters
  name           = each.key
  log_group_name = aws_cloudwatch_log_group.trail.name
  pattern        = each.value

  metric_transformation {
    name      = each.key
    namespace = "CloudTrailSecurity"
    value     = "1"
  }
}

resource "aws_cloudwatch_metric_alarm" "security" {
  for_each            = local.security_filters
  alarm_name          = "cloudtrail-${each.key}"
  namespace           = "CloudTrailSecurity"
  metric_name         = each.key
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.security.arn]

  depends_on = [aws_cloudwatch_log_metric_filter.security]
}
```

#### 主控台步驟 {#console-metric-filters-alarms}

1. 在管理帳戶開啟 [Amazon SNS console](https://console.aws.amazon.com/sns/home)，區域為 **Asia Pacific (Singapore)**（ap-southeast-1）。選擇 **Topics**，然後選擇 **Create topic**。**Type** 選擇 **Standard**，**Name** 輸入 `cloudtrail-security-alerts`。選擇 **Create topic**。
2. 選用步驟。選擇 **Subscriptions**，然後選擇 **Create subscription**。在 **Topic ARN** 選取該 topic，**Protocol** 選擇 **Email**，在 **Endpoint** 輸入安全團隊的郵箱，然後選擇 **Create subscription**。從電郵確認訂閱。
3. 在同一區域開啟 [CloudWatch console](https://console.aws.amazon.com/cloudwatch/)。在導覽窗格選擇 **Logs**，再選擇 **Log groups**，然後選擇 `/aws/cloudtrail/org-trail`。
4. 選擇 **Actions**，然後選擇 **Create metric filter**。在 **Filter pattern** 貼上上面 map 中 `root-account-usage` 的模式，並將每個 `\"` 改為普通的 `"`。可在 **Test Pattern** 貼上真實事件進行測試。選擇 **Next**。
5. Filter 名稱輸入 `root-account-usage`。在 **Metric details** 下，**Metric namespace** 設為 `CloudTrailSecurity`（第一次需選擇 **Create new**），**Metric name** 設為 `root-account-usage`，**Metric value** 設為 `1`。選擇 **Create metric filter**。
6. 為 `console-login-without-mfa`、`iam-policy-changes` 及 `cloudtrail-config-changes` 重複步驟 4 及 5。Log group 的 **Metric filters** 分頁應列出全部四個。
7. 在導覽窗格選擇 **Alarms**、**All alarms**，然後選擇 **Create alarm**。選擇 **Select Metric**，開啟 `CloudTrailSecurity` 命名空間並選取 `root-account-usage` 指標。在 **Graphed metrics** 分頁將 **Statistic** 設為 Sum，**Period** 設為 5 分鐘。選擇 **Select metric**。
8. 在 **Conditions** 下，**Whenever metric is** 選擇大於或等於，並在 **than...** 輸入 `1`。選擇 **Additional configuration**。將 **Datapoints to alarm** 設為 1 out of 1，**Missing data treatment** 設為將缺失資料視為未違反閾值。選擇 **Next**。
9. 在 **Notification** 下保留 In alarm 狀態觸發，並選取 `cloudtrail-security-alerts`。選擇 **Next**。名稱輸入 `cloudtrail-root-account-usage`，然後選擇 **Next**。在 **Preview and create** 頁面選擇 **Create alarm**。
10. 為其餘三個指標重複步驟 7 至 9，名稱分別為 `cloudtrail-console-login-without-mfa`、`cloudtrail-iam-policy-changes` 及 `cloudtrail-cloudtrail-config-changes`。
11. 如要檢查，**All alarms** 應列出四個警報。

新 filter 產生的指標在有資料點之前不會顯示。在主控台中，可能需要等到出現符合的事件，才能在步驟 7 選取指標。Terraform 以名稱建立警報，因此沒有這個問題。

### 8. 偵測篡改 trail 的 EventBridge 規則

CloudTrail 把事件送往[預設 event bus](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-service-event-cloudtrail.html)，detail type 為 `AWS API Call via CloudTrail`。預設 `ENABLED` 狀態的規則會匹配寫入類管理事件；唯讀事件則需要 `ENABLED_WITH_ALL_CLOUDTRAIL_MANAGEMENT_EVENTS` 狀態。必須有一條已啟用記錄的 trail。

```hcl
resource "aws_cloudwatch_event_rule" "trail_tampering" {
  name = "cloudtrail-tampering"
  event_pattern = jsonencode({
    source        = ["aws.cloudtrail"]
    "detail-type" = ["AWS API Call via CloudTrail"]
    detail = {
      eventSource = ["cloudtrail.amazonaws.com"]
      eventName   = ["StopLogging", "DeleteTrail", "UpdateTrail", "PutEventSelectors"]
    }
  })
}

resource "aws_cloudwatch_event_target" "trail_tampering_sns" {
  rule = aws_cloudwatch_event_rule.trail_tampering.name
  arn  = aws_sns_topic.security.arn
}
```

SNS topic 需要 topic policy，允許 `events.amazonaws.com` 及 `cloudwatch.amazonaws.com` 發佈。

#### 主控台步驟 {#console-eventbridge-rule}

1. 在管理帳戶開啟 [EventBridge console](https://console.aws.amazon.com/events/)，區域為 **Asia Pacific (Singapore)**（ap-southeast-1）。
2. 在導覽窗格選擇 **Event buses**，然後選擇預設 bus。選擇 **Rules**、**Create rule**，再選擇 **Advanced Builder**。
3. **Name** 輸入 `cloudtrail-tampering`。**Event bus** 選擇 **AWS default event bus**。**Rule type** 選擇 **Rule with an event pattern**。選擇 **Next**。
4. **Event source** 選擇 **AWS events or EventBridge partner events**。在 **Creation method** 下，**Method** 選擇 **Custom pattern (JSON editor)**。將下方的模式貼到 **Event pattern**，然後選擇 **Next**。
5. **Target type** 選擇 **AWS service**。在 **Select a target** 下選擇 SNS topic 目標，選擇 **Target in this account**，並選取 `cloudtrail-security-alerts`。選擇 **Next**，在標籤頁面再選擇 **Next**，然後選擇 **Create rule**。
6. 開啟 SNS 主控台，選擇 **Topics**，選取 `cloudtrail-security-alerts` 並選擇 **Edit**。在 **Access policy** 下，將下方的陳述式加入 `Statement` 陣列，然後選擇 **Save changes**。
7. 如要檢查，預設 event bus 的 **Rules** 清單應出現該規則，topic 的存取政策應包含新的陳述式。

```json
{
  "source": ["aws.cloudtrail"],
  "detail-type": ["AWS API Call via CloudTrail"],
  "detail": {
    "eventSource": ["cloudtrail.amazonaws.com"],
    "eventName": ["StopLogging", "DeleteTrail", "UpdateTrail", "PutEventSelectors"]
  }
}
```

```json
{
  "Sid": "AllowEventsAndAlarmsPublish",
  "Effect": "Allow",
  "Principal": {
    "Service": ["events.amazonaws.com", "cloudwatch.amazonaws.com"]
  },
  "Action": "sns:Publish",
  "Resource": "arn:aws:sns:ap-southeast-1:111122223333:cloudtrail-security-alerts"
}
```

### 驗證日誌檔案完整性（AWS CLI，示例）

[`validate-logs`](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/cloudtrail-log-file-validation-cli.html) 會以每小時的摘要（digest）檔案核對日誌檔案。你需要 bucket 的讀取權限（以及 `kms:Decrypt`），而且檔案不能被移動過。

```bash
aws cloudtrail validate-logs \
  --region ap-southeast-1 \
  --trail-arn arn:aws:cloudtrail:ap-southeast-1:111122223333:trail/org-trail \
  --start-time 2026-12-01T00:00:00Z \
  --verbose

# Quick look at event history in Hong Kong (management events, last 90 days)
aws cloudtrail lookup-events \
  --region ap-east-1 \
  --lookup-attributes AttributeKey=EventName,AttributeValue=ConsoleLogin \
  --max-results 20
```

#### 主控台步驟 {#console-event-history}

主控台沒有與 `validate-logs` 相等的功能。只能使用 AWS CLI 或自行編寫的程式驗證日誌檔案。事件歷史查詢則可以在主控台進行。

1. 開啟 [CloudTrail console](https://console.aws.amazon.com/cloudtrail/)。在區域選擇器選擇 **Asia Pacific (Hong Kong)**（ap-east-1）。
2. 在導覽窗格選擇 **Event history**。選擇預設 **Read-only** 篩選條件旁的 **X** 將其移除。
3. 選擇 **Event name** 查詢屬性，並輸入 `ConsoleLogin`。
4. 選擇 **Relative range** 或 **Absolute range** 設定時間範圍，最多為過去 90 日。
5. 選擇一個事件以開啟其 **Event record**。如要匯出結果，選擇 **Download events**，再選擇 **Download as CSV** 或 **Download as JSON**。

## 查詢日誌

### Athena

用 [partition projection](https://docs.aws.amazon.com/athena/latest/ug/create-cloudtrail-table-partition-projection.html) 建立資料表，便永遠不用執行 `MSCK REPAIR TABLE`。組織追蹤的位置包含組織 ID，例如 `s3://example-org-cloudtrail-444455556666/AWSLogs/o-exampleorgid/111122223333/CloudTrail/ap-east-1/`。資料表使用 `yyyy/MM/dd` 格式的 `timestamp` 分割區。更多例子見 [Athena CloudTrail 指南](https://docs.aws.amazon.com/athena/latest/ug/cloudtrail-logs.html)。

```sql
-- Root activity in December 2026
SELECT eventtime, eventsource, eventname, awsregion, sourceipaddress
FROM cloudtrail_logs_pp
WHERE useridentity.type = 'Root'
  AND "timestamp" BETWEEN '2026/12/01' AND '2026/12/31'
ORDER BY eventtime DESC
LIMIT 100;

-- Who denied what, top callers of AccessDenied
SELECT useridentity.arn, eventsource, eventname, count(*) AS denied
FROM cloudtrail_logs_pp
WHERE errorcode IN ('AccessDenied', 'Client.UnauthorizedOperation')
  AND "timestamp" >= '2026/12/01'
GROUP BY useridentity.arn, eventsource, eventname
ORDER BY denied DESC
LIMIT 20;
```

### CloudTrail Lake（只限現有客戶）

```sql
SELECT eventTime, eventName, userIdentity.arn, sourceIPAddress
FROM example-event-data-store-id
WHERE eventTime > '2026-12-01 00:00:00'
  AND eventSource = 'iam.amazonaws.com'
  AND readOnly = false
ORDER BY eventTime DESC
LIMIT 50
```

## 配額

摘自 [CloudTrail 配額頁](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/WhatIsCloudTrail-Limits.html)。以下全部不能提高。

| 配額 | 數值 |
| --- | --- |
| 每個帳戶每個區域的 trail | 5 |
| 每個區域的事件資料存放區 | 10 |
| Channel | 25 |
| 每條 trail 的事件選取器 | 5 |
| 所有進階事件選取器的條件總數 | 500 |
| 事件選取器中的資料資源總數 | 250 |
| 送往 CloudWatch Logs 及 EventBridge 的事件大小 | 超過 256 KB 的事件不會送出 |
| 壓縮前的 S3 日誌檔案大小 | 50 MB |
| 同時執行的 CloudTrail Lake 查詢 | 10 |
| `LookupEvents` 速率 | 每秒 2 次交易 |

## 費用注意事項

摘自 [CloudTrail 定價頁](https://aws.amazon.com/cloudtrail/pricing/)：

- Event history：不收費。
- Trail 送往 S3 的第一份管理事件副本免費。額外副本（第二條 trail 記錄相同的管理事件）按每 100,000 個事件收費。這是最常見的意外開支。
- 資料事件及網絡活動事件按每送出 100,000 個事件收費。用進階事件選取器限定範圍。
- 資料事件彙總（5 分鐘摘要）按每分析 100,000 個資料事件收費，另加資料事件本身的費用。
- Insights 按每種 Insights 類型分析的事件數收費。
- 定價頁亦列出不經 trail、直接把管理及資料事件送往 CloudWatch Logs 的方式，按 CloudTrail 傳送費加 CloudWatch Logs 擷取費計算。我暫時未用過這個方式。
- 別忘記下游帳單：S3 儲存及請求、KMS 請求（S3 Bucket Key 可減少請求）、CloudWatch Logs 擷取及儲存，以及 Athena 掃描的資料量。

## 安全最佳實踐

摘自 [CloudTrail 安全最佳實踐](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/best-practices-security.html)及我自己的設定：

- 一條多區域組織追蹤，由管理帳戶或委派管理員建立。
- Bucket 及 KMS 金鑰放在專用的日誌封存帳戶；工作負載帳戶中沒有人擁有寫入或刪除權限。
- 在 bucket 及金鑰政策中使用 `aws:SourceArn` 條件，防止 confused deputy 存取。
- 啟用日誌檔案完整性驗證、Object Lock、版本控制，封鎖公開存取，並要求 TLS。
- 為 root 使用、未用 MFA 的主控台登入、IAM 政策變更及 CloudTrail 設定變更設定警報。
- 以服務控制政策（SCP）在管理帳戶以外拒絕 `cloudtrail:StopLogging`、`cloudtrail:DeleteTrail` 及 `cloudtrail:UpdateTrail`；見[稽核與合規](/docs/cloud/aws/monitoring-governance/audit-compliance)。

## 監察及疑難排解

- **傳送錯誤**：`aws cloudtrail get-trail-status --name org-trail` 會顯示 `LatestDeliveryError`、`LatestDigestDeliveryError` 及 `LatestCloudWatchLogsDeliveryError`。大部分失敗源於 bucket 政策、KMS 金鑰政策或 IAM 角色問題。
- **組織追蹤存在但缺少成員日誌**：即使驗證失敗（例如 bucket 政策錯誤），CloudTrail 仍會建立成員副本。逐個帳戶檢查 bucket 前綴 `AWSLogs/o-exampleorgid/`。
- **新區域沒有事件**：在新啟用的選擇加入區域建立多區域 trail 副本可能需時數小時。
- **警報從不觸發**：用「Test pattern」以真實事件測試 metric filter，並確認事件小於 256 KB。
- **EventBridge 規則從不匹配唯讀呼叫**：規則狀態必須是 `ENABLED_WITH_ALL_CLOUDTRAIL_MANAGEMENT_EVENTS`。
- 更多 filter 可參考 [CloudTrail 的 CloudWatch 警報](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/cloudwatch-alarms-for-cloudtrail.html)。

## 常見陷阱

| 陷阱 | 徵狀 | 解決方法 |
| --- | --- | --- |
| 主區域是選擇加入區域 | 部分成員帳戶沒有向組織追蹤傳送任何內容 | 以預設啟用的區域（ap-southeast-1）作主區域 |
| 兩條 trail 都記錄管理事件 | 出現意料之外的 CloudTrail 費用 | 只保留一條 trail 記錄管理事件；其他 trail 只限資料事件 |
| 為所有 S3 bucket 記錄資料事件 | 帳單龐大、日誌雜亂 | 用帶 `resources.ARN` 的進階事件選取器 |
| KMS 金鑰政策沒有給讀取者 `kms:Decrypt` | Athena 或 `validate-logs` 出現拒絕存取 | 把解密權限授予稽核角色 |
| Log group ARN 沒有 `:*` | 更新 trail 失敗 | `cloud_watch_logs_group_arn` 使用 `"${arn}:*"` |
| 過濾掉 us-east-1 | 查詢中缺少 IAM 及 STS 全球事件 | Athena 查詢保留 us-east-1 |
| 依賴 event history | 90 日後證據消失 | 建立送往 S3 的 trail |
| 以 CloudTrail Lake 開展新設計 | 自 2026 年 5 月 31 日起新客戶無法使用 | 改用 trail 加 Athena 或 CloudWatch |
| 生命週期規則短於 Object Lock 保留期 | 已鎖定的物件版本保留至保留期結束，儲存費用高於預期 | 令生命週期到期設定與 Object Lock 保留期一致 |

## 生產環境檢查清單

- [ ] 一條多區域組織追蹤，主區域為 ap-southeast-1（或其他預設啟用的區域）。
- [ ] 日誌封存帳戶擁有 bucket 及 KMS 金鑰。
- [ ] Bucket 已啟用 Object Lock、版本控制、公開存取封鎖、只限 TLS 的政策及生命週期規則。
- [ ] 使用啟用金鑰輪換的 SSE-KMS 及 `aws:SourceArn` 條件。
- [ ] 已啟用日誌檔案完整性驗證，並測試過 `validate-logs`。
- [ ] 已送往 CloudWatch Logs，並為 root、未用 MFA 的主控台登入、IAM 政策及 CloudTrail 變更設定 metric filter 及警報。
- [ ] 已為 `StopLogging` 及 `DeleteTrail` 設定 EventBridge 規則。
- [ ] 資料事件只限敏感資源。
- [ ] 已建立使用 partition projection 的 Athena 資料表及已儲存的查詢。
- [ ] SCP 保護 trail。

## 參考資料

- [What is AWS CloudTrail?](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/cloudtrail-user-guide.html)
- [CloudTrail concepts](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/cloudtrail-concepts.html)
- [Working with CloudTrail event history](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/view-cloudtrail-events.html)
- [CloudTrail Lake availability change](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/cloudtrail-lake-service-availability-change.html)
- [Working with CloudTrail Lake](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/cloudtrail-lake.html)
- [Logging data events](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/logging-data-events-with-cloudtrail.html)
- [Logging network activity events](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/logging-network-events-with-cloudtrail.html)
- [Working with CloudTrail Insights](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/logging-insights-events-with-cloudtrail.html)
- [Multi-Region trails and opt-in Regions](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/cloudtrail-multi-region-trails.html)
- [Creating a trail for an organization](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/creating-trail-organization.html)
- [CloudTrail supported Regions](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/cloudtrail-supported-regions.html)
- [Amazon S3 bucket policy for CloudTrail](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/create-s3-bucket-policy-for-cloudtrail.html)
- [Configure AWS KMS key policies for CloudTrail](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/create-kms-key-policy-for-cloudtrail.html)
- [Validating CloudTrail log file integrity with the AWS CLI](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/cloudtrail-log-file-validation-cli.html)
- [Sending events to CloudWatch Logs](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/send-cloudtrail-events-to-cloudwatch-logs.html)
- [Creating CloudWatch alarms for CloudTrail events](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/cloudwatch-alarms-for-cloudtrail.html)
- [Security best practices in CloudTrail](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/best-practices-security.html)
- [CloudTrail quotas](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/WhatIsCloudTrail-Limits.html)
- [Security Hub controls for CloudWatch](https://docs.aws.amazon.com/securityhub/latest/userguide/cloudwatch-controls.html)
- [AWS service events delivered via CloudTrail (EventBridge)](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-service-event-cloudtrail.html)
- [Querying CloudTrail logs with Athena](https://docs.aws.amazon.com/athena/latest/ug/cloudtrail-logs.html)
- [Athena CloudTrail table with partition projection](https://docs.aws.amazon.com/athena/latest/ug/create-cloudtrail-table-partition-projection.html)
- [AWS CloudTrail pricing](https://aws.amazon.com/cloudtrail/pricing/)
- [Terraform aws_cloudtrail resource](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/cloudtrail)
- [Creating a trail for your organization in the console](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/creating-an-organizational-trail-in-the-console.html)
- [Validating CloudTrail log file integrity](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/cloudtrail-log-file-validation-intro.html)
- [Viewing recent management events with the console](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/view-cloudtrail-events-console.html)
- [Create a symmetric encryption KMS key](https://docs.aws.amazon.com/kms/latest/developerguide/create-symmetric-cmk.html)
- [Change a key policy](https://docs.aws.amazon.com/kms/latest/developerguide/key-policy-modifying.html)
- [Enable automatic key rotation](https://docs.aws.amazon.com/kms/latest/developerguide/rotating-keys-enable.html)
- [Creating a general purpose bucket](https://docs.aws.amazon.com/AmazonS3/latest/userguide/create-bucket-overview.html)
- [Configuring S3 Object Lock](https://docs.aws.amazon.com/AmazonS3/latest/userguide/object-lock-configure.html)
- [Setting an S3 Lifecycle configuration on a bucket](https://docs.aws.amazon.com/AmazonS3/latest/userguide/how-to-set-lifecycle-configuration-intro.html)
- [Adding a bucket policy by using the Amazon S3 console](https://docs.aws.amazon.com/AmazonS3/latest/userguide/add-bucket-policy.html)
- [Working with log groups and log streams](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/Working-with-log-groups-and-streams.html)
- [Creating an Amazon SNS topic](https://docs.aws.amazon.com/sns/latest/dg/sns-create-topic.html)
- [Creating a subscription to an Amazon SNS topic](https://docs.aws.amazon.com/sns/latest/dg/sns-create-subscribe-endpoint-to-topic.html)
- [Create a metric filter for a log group](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/CreateMetricFilterProcedure.html)
- [Create a CloudWatch alarm based on a static threshold](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/ConsoleAlarms.html)
- [Creating rules using the Advanced Builder](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-create-rule-wizard.html)
- [Using resource-based policies for Amazon EventBridge](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-use-resource-based.html)
