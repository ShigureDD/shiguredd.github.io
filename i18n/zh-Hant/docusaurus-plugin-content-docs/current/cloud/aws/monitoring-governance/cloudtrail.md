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
