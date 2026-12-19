---
sidebar_position: 2
description: How I set up an AWS CloudTrail organization trail with a locked S3 log archive, KMS encryption, CloudWatch Logs alarms and Athena queries, with ap-east-1 opt-in Region notes.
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
  - organization trail
  - multi-Region trail
  - log file integrity validation
  - CloudTrail Lake
  - CloudWatch Logs metric filter
  - Athena CloudTrail
  - opt-in Region
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# AWS CloudTrail

CloudTrail is the audit log of an AWS account: who called which API, from where, and what happened. This page is how I run it across an organization: one multi-Region organization trail, logs delivered to a locked bucket in a separate log archive account, a CloudWatch Logs copy for real-time alarms, and Athena for investigations. Metrics and dashboards live in [CloudWatch](/docs/cloud/aws/monitoring-governance/cloudwatch); the compliance view built on top of these logs is in [Audit and Compliance](/docs/cloud/aws/monitoring-governance/audit-compliance).

Checked against the official docs in December 2026.

## When to use what

CloudTrail has three ways to keep events, and they are easy to confuse:

| Option | What you get | Retention | Cost |
| --- | --- | --- | --- |
| [Event history](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/view-cloudtrail-events.html) | Management events, per Region, searchable in the console or with `LookupEvents` | 90 days, immutable | No charge |
| Trail | Events delivered as gzip JSON files to S3, optionally to CloudWatch Logs | As long as you keep the objects | First copy of management events free; data, network activity and Insights events billed |
| [CloudTrail Lake](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/cloudtrail-lake.html) | Managed event data store with SQL queries | Up to 3,653 days (one-year extendable pricing) or 2,557 days (seven-year pricing) | Billed by ingestion, retention and query |

:::warning CloudTrail Lake availability
CloudTrail Lake is [closed to new customers from May 31, 2026](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/cloudtrail-lake-service-availability-change.html). Existing customers can keep using it, but it only receives critical bug fixes and security updates, and AWS recommends moving analytics to Amazon CloudWatch. Trails, CloudTrail Insights and aggregated events are not affected. For a new setup I use a trail plus Athena.
:::

Use event history for a quick "who changed this yesterday" question. Use a trail for anything you need to keep, alert on or prove later. Do not rely on event history alone: it only covers management events, only 90 days, and only one Region at a time.

## Event types

From [CloudTrail concepts](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/cloudtrail-concepts.html):

- **Management events**: control plane operations such as `CreateBucket`, `RunInstances`, `AttachRolePolicy`, and console sign-ins. Trails log these by default.
- **[Data events](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/logging-data-events-with-cloudtrail.html)**: resource operations such as S3 `GetObject` or Lambda `Invoke`. High volume, off by default, billed per event. Select only the resources you need.
- **[Network activity events](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/logging-network-events-with-cloudtrail.html)**: for VPC endpoint owners, API calls made through your VPC endpoints, including denied calls (`VpceAccessDenied`). Useful to prove a data perimeter works.
- **[Insights events](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/logging-insights-events-with-cloudtrail.html)**: CloudTrail learns a baseline of API call rate and API error rate and records an event when activity is unusual.

Global services such as IAM, AWS STS and CloudFront are delivered to trails that include global service events. Most of them are logged as occurring in US East (N. Virginia), so do not filter us-east-1 out of your queries even if you never deploy there.

## Architecture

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

Design decisions:

- **Organization trail**, created by the management account or a delegated administrator, so every member account is covered automatically and [member accounts cannot modify or delete it](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/creating-trail-organization.html).
- **Separate log archive account** for the bucket and the KMS key, so an administrator in a workload account cannot touch the evidence.
- **Object Lock and versioning** on the bucket, plus lifecycle rules that move old logs to a colder storage class and expire them after your retention period.
- **SSE-KMS** with a customer managed key and **log file integrity validation** so you can prove files were not changed.

## Opt-in Regions and the home Region

ap-east-1 (Hong Kong) is an opt-in Region. CloudTrail is supported in both [ap-east-1 and ap-southeast-1](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/cloudtrail-supported-regions.html), but the trail's home Region matters:

- A [multi-Region trail](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/cloudtrail-multi-region-trails.html) applies to all Regions enabled in the account. When you enable an opt-in Region later, CloudTrail creates a copy of the trail there. This is eventually consistent and can take hours. Only change the trail in its home Region.
- For an organization trail that is multi-Region with a home Region that is **not** opt-in, a copy is created in every enabled Region of every member account, and new opt-in Regions are added when a member enables them.
- If the home Region **is** an opt-in Region, member accounts only send activity if they have enabled that Region.

That is why the organization trail below uses **ap-southeast-1** as its home Region even though my workloads default to ap-east-1. The trail still records ap-east-1 activity in every account that enabled Hong Kong.

## Step-by-step setup with Terraform

The Terraform below is illustrative and targets the hashicorp/aws provider v6. Review it before using it. Prerequisites: AWS Organizations with all features, and trusted access for CloudTrail (`cloudtrail.amazonaws.com` in `aws_service_access_principals`).

### 1. Providers and names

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

### 2. KMS key in the log archive account

The key policy follows the [CloudTrail KMS key policy](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/create-kms-key-policy-for-cloudtrail.html) guidance. The key and the bucket are in the same Region.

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

### 3. Log archive bucket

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

### 4. Bucket policy

Statements from the [CloudTrail S3 bucket policy](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/create-s3-bucket-policy-for-cloudtrail.html) page: an ACL check, a write statement for the management account prefix, and a write statement for the organization prefix. I add a TLS-only deny.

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

### 5. CloudWatch Logs delivery

The log group must be in the trail's home Region. See [Sending events to CloudWatch Logs](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/send-cloudtrail-events-to-cloudwatch-logs.html).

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

### 6. The organization trail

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

### 7. Metric filters and alarms

The patterns are the ones used by the [Security Hub CloudWatch controls](https://docs.aws.amazon.com/securityhub/latest/userguide/cloudwatch-controls.html) (CIS benchmark).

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

### 8. EventBridge rule for trail tampering

CloudTrail sends events to the [default event bus](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-service-event-cloudtrail.html) with detail type `AWS API Call via CloudTrail`. Rules in the default `ENABLED` state match write management events; read-only events need the `ENABLED_WITH_ALL_CLOUDTRAIL_MANAGEMENT_EVENTS` state. A trail with logging enabled is required.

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

The SNS topic needs a topic policy that lets `events.amazonaws.com` and `cloudwatch.amazonaws.com` publish.

### Validate log file integrity (AWS CLI, illustrative)

[`validate-logs`](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/cloudtrail-log-file-validation-cli.html) checks the log files against the hourly digest files. You need read access to the bucket (and `kms:Decrypt`), and the files must not have been moved.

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

## Querying the logs

### Athena

Create the table with [partition projection](https://docs.aws.amazon.com/athena/latest/ug/create-cloudtrail-table-partition-projection.html) so you never run `MSCK REPAIR TABLE`. For an organization trail the location includes the organization ID, for example `s3://example-org-cloudtrail-444455556666/AWSLogs/o-exampleorgid/111122223333/CloudTrail/ap-east-1/`. The table uses a `timestamp` partition in `yyyy/MM/dd` format. More examples are in the [Athena CloudTrail guide](https://docs.aws.amazon.com/athena/latest/ug/cloudtrail-logs.html).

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

### CloudTrail Lake (existing customers only)

```sql
SELECT eventTime, eventName, userIdentity.arn, sourceIPAddress
FROM example-event-data-store-id
WHERE eventTime > '2026-12-01 00:00:00'
  AND eventSource = 'iam.amazonaws.com'
  AND readOnly = false
ORDER BY eventTime DESC
LIMIT 50
```

## Quotas

From the [CloudTrail quotas page](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/WhatIsCloudTrail-Limits.html). None of these can be increased.

| Quota | Value |
| --- | --- |
| Trails per Region per account | 5 |
| Event data stores per Region | 10 |
| Channels | 25 |
| Event selectors per trail | 5 |
| Conditions across all advanced event selectors | 500 |
| Data resources across event selectors | 250 |
| Event size sent to CloudWatch Logs and EventBridge | Events over 256 KB are not sent |
| S3 log file size before compression | 50 MB |
| Concurrent CloudTrail Lake queries | 10 |
| `LookupEvents` rate | 2 transactions per second |

## Cost notes

From the [CloudTrail pricing page](https://aws.amazon.com/cloudtrail/pricing/):

- Event history: no charge.
- The first copy of management events delivered to S3 by a trail is free. Additional copies (a second trail logging the same management events) are billed per 100,000 events. This is the most common surprise.
- Data events and network activity events are billed per 100,000 events delivered. Use advanced event selectors to scope them.
- Data event aggregation (5-minute summaries) is billed per 100,000 data events analyzed, on top of data event charges.
- Insights is billed per event analyzed, per Insights type.
- The pricing page also lists delivering management and data events to CloudWatch Logs without a trail, billed as CloudTrail delivery plus CloudWatch Logs ingestion. I have not used this path yet.
- Do not forget the downstream bill: S3 storage and requests, KMS requests (S3 Bucket Keys reduce them), CloudWatch Logs ingestion and storage, and Athena data scanned.

## Security best practices

From the [CloudTrail security best practices](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/best-practices-security.html) and my own setup:

- One organization trail, multi-Region, created from the management account or a delegated administrator.
- Bucket and KMS key in a dedicated log archive account; nobody in workload accounts has write or delete access.
- `aws:SourceArn` conditions in the bucket and key policies to prevent confused deputy access.
- Log file integrity validation on, Object Lock on, versioning on, public access blocked, TLS required.
- Alarms on root usage, console login without MFA, IAM policy changes and CloudTrail configuration changes.
- Service control policies that deny `cloudtrail:StopLogging`, `cloudtrail:DeleteTrail` and `cloudtrail:UpdateTrail` outside the management account; see [Audit and Compliance](/docs/cloud/aws/monitoring-governance/audit-compliance).

## Monitoring and troubleshooting

- **Delivery errors**: `aws cloudtrail get-trail-status --name org-trail` shows `LatestDeliveryError`, `LatestDigestDeliveryError` and `LatestCloudWatchLogsDeliveryError`. Most failures are a bucket policy, KMS key policy or IAM role problem.
- **Organization trail exists but member logs missing**: CloudTrail creates member copies even if validation fails (for example a wrong bucket policy). Check the bucket prefix `AWSLogs/o-exampleorgid/` for each account.
- **No events in a new Region**: copies of multi-Region trails in a newly enabled opt-in Region can take hours.
- **Alarm never fires**: check the metric filter with "Test pattern" against a real event, and confirm the event is under 256 KB.
- **EventBridge rule never matches a read-only call**: the rule state must be `ENABLED_WITH_ALL_CLOUDTRAIL_MANAGEMENT_EVENTS`.
- Use [CloudWatch alarms for CloudTrail](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/cloudwatch-alarms-for-cloudtrail.html) as a reference for more filters.

## Common pitfalls

| Pitfall | Symptom | Fix |
| --- | --- | --- |
| Home Region is opt-in | Some member accounts send nothing to the organization trail | Use a Region that is enabled by default (ap-southeast-1) as home |
| Two trails both log management events | Unexpected CloudTrail charges | Keep one trail for management events; scope others to data events |
| Data events for all S3 buckets | Large bill, noisy logs | Use advanced event selectors with `resources.ARN` |
| KMS key policy missing `kms:Decrypt` for readers | Athena or `validate-logs` fails with access denied | Grant decrypt to the audit role |
| Log group ARN without `:*` | Trail update fails | Use `"${arn}:*"` for `cloud_watch_logs_group_arn` |
| Filtering out us-east-1 | IAM and STS global events missing from queries | Keep us-east-1 in Athena queries |
| Relying on event history | Evidence gone after 90 days | Create a trail to S3 |
| Starting a new CloudTrail Lake design | Not possible for new customers since May 31, 2026 | Use a trail plus Athena or CloudWatch |
| Lifecycle rules shorter than Object Lock retention | Locked object versions stay until retention ends, storage costs more than planned | Align lifecycle expiration with the Object Lock retention period |

## Production checklist

- [ ] One multi-Region organization trail with home Region ap-southeast-1 (or another Region enabled by default).
- [ ] Log archive account owns the bucket and the KMS key.
- [ ] Object Lock, versioning, public access block, TLS-only policy and lifecycle rules are on the bucket.
- [ ] SSE-KMS with key rotation and `aws:SourceArn` conditions.
- [ ] Log file integrity validation enabled and `validate-logs` tested.
- [ ] CloudWatch Logs delivery with metric filters and alarms for root, no-MFA console login, IAM policy and CloudTrail changes.
- [ ] EventBridge rule for `StopLogging` and `DeleteTrail`.
- [ ] Data events scoped to sensitive resources only.
- [ ] Athena table with partition projection and saved queries.
- [ ] SCP protects the trail.

## References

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
