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

#### Console steps {#console-kms-key}

1. Sign in to the log archive account (444455556666) and open the [AWS KMS console](https://console.aws.amazon.com/kms). In the Region selector in the upper-right corner, choose **Asia Pacific (Singapore)** (ap-southeast-1).
2. In the navigation pane, choose **Customer managed keys**, then choose **Create key**.
3. For **Key type**, choose **Symmetric**. For **Key usage**, choose **Encrypt and decrypt**. Choose **Next**.
4. Enter an alias, for example `org-cloudtrail`, and the description `CloudTrail organization trail logs`. The console requires an alias. Choose **Next**.
5. Choose the IAM users and roles that administer the key and choose **Next**. Do not add key users. CloudTrail gets access from the key policy. Choose **Next**.
6. Review the settings and choose **Finish**.
7. Choose the new alias to open the key details. In the **Key policy** section, choose **Switch to policy view**, then choose **Edit**. Replace the policy with the JSON below, which has the same statements as the HCL above, and choose **Save changes**.
8. Choose the **Key rotation** tab. In the **Automatic key rotation** section, choose **Edit**. Set **Key rotation** to **Enable**, keep the default rotation period of 365 days, and choose **Save**.
9. To check, reopen the key. The policy view shows the four statement IDs and the **Key rotation** tab shows automatic rotation enabled.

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

The console has no deletion window field when you create the key. You choose the waiting period only when you schedule deletion. The default key policy the console writes also differs from the HCL policy, so always replace it.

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

#### Console steps {#console-log-archive-bucket}

1. Stay in the log archive account and open the [Amazon S3 console](https://console.aws.amazon.com/s3/). In the Region selector in the navigation bar, choose **Asia Pacific (Singapore)** (ap-southeast-1). The bucket must be in the same Region as the KMS key.
2. Choose **General purpose buckets**, then choose **Create bucket**.
3. For **Bucket name**, enter `example-org-cloudtrail-444455556666`.
4. Under **Object Ownership**, keep **Bucket owner enforced (default)**. Under **Block Public Access settings for this bucket**, keep all four settings on.
5. Under **Bucket Versioning**, choose **Enable**.
6. Under **Default encryption**, for **Encryption type**, choose **Server-side encryption with AWS Key Management Service keys (SSE-KMS)**. For **AWS KMS key**, choose **Choose from your AWS KMS keys** and select the `org-cloudtrail` key. Keep **Bucket Key** enabled.
7. Expand **Advanced settings**. Under Object Lock, choose **Enable** and acknowledge the warning. Choose **Create bucket**.
8. Open the bucket and choose the **Properties** tab. In the **Object Lock** section, choose **Edit**. Set **Default retention** to **Enable**, **Retention mode** to **Governance mode** and **Default retention period** to `365` days. Choose **Save changes**.
9. Choose the **Management** tab, then **Create lifecycle rule**. For **Lifecycle rule name**, enter `archive-then-expire`. Choose **This rule applies to all objects in the bucket** and select **I acknowledge that this rule applies to all objects in the bucket**.
10. Under **Lifecycle rule actions**, select **Transition current versions of objects between storage classes**, **Expire current versions of objects** and **Permanently delete previous versions of objects**.
11. Under **Storage class transitions**, choose **S3 Glacier Instant Retrieval** and enter `90` in **Days after object creation**. Under **Expire current versions of objects**, enter `2557` in **Number of days after object creation**. Under **Permanently delete noncurrent versions of objects**, enter `30` in **Days after objects become noncurrent**. Choose **Create rule**.
12. To check, the rule appears under **Lifecycle rules**, and the **Properties** tab shows versioning enabled, SSE-KMS with the key, and the Object Lock default retention.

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

#### Console steps {#console-bucket-policy}

1. In the S3 console, choose **General purpose buckets** and open `example-org-cloudtrail-444455556666`.
2. Choose the **Permissions** tab. Under **Bucket policy**, choose **Edit**.
3. In the **Policy** box, paste the JSON below. It has the same four statements as the HCL above. Choose **Save changes**.
4. To check, the policy appears under **Bucket policy** on the **Permissions** tab.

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

If Terraform manages this bucket, a console edit to the policy is drift. The next `terraform apply` replaces it with the HCL version.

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

The console has no separate step for this. The trail wizard in the next step can create the log group and the IAM role (**New**) or use the ones above (**Existing**).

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

#### Console steps {#console-organization-trail}

1. Sign in to the management account (111122223333) and open the [CloudTrail console](https://console.aws.amazon.com/cloudtrail/). In the Region selector, choose **Asia Pacific (Singapore)** (ap-southeast-1). The Region you create the trail in becomes its home Region.
2. In the navigation pane, choose **Trails**, then choose **Create trail**.
3. For **Trail name**, enter `org-trail`. Select **Enable for all accounts in my organization**.
4. For **Storage location**, choose **Use existing S3 bucket**. In **Trail log bucket name**, enter `example-org-cloudtrail-444455556666`. The bucket is in another account, so type the name.
5. For **Log file SSE-KMS encryption**, keep **Enabled**. Choose **Existing**, and in **AWS KMS Alias** enter the full ARN of the `org-cloudtrail` key from the log archive account. A key in another account needs the ARN.
6. Under **Additional settings**, set **Log file validation** to **Enabled**.
7. For **CloudWatch Logs**, choose **Enabled**. For the log group, choose **Existing** and enter `/aws/cloudtrail/org-trail`, or choose **New** with that name. For the IAM role, choose **Existing** and select `cloudtrail-to-cloudwatch-logs`, or choose **New** and review the **Policy document**. Only the management account can set CloudWatch Logs for an organization trail in the console.
8. Choose **Next**. On **Choose log events**, select **Management events** and **Data events**. Under **Management events**, keep **API activity** with **Read** and **Write** selected.
9. Under **Data events**, for **Resource type** choose the S3 object resource type. Change the log selector template to **Custom** and enter `S3 data events for the sensitive bucket` as the **Selector name**. Add a condition on the **resources.ARN** field with the starts with operator and the value `arn:aws:s3:::example-sensitive-bucket/`. You can review the result in **JSON view**.
10. Leave **Insights events** cleared. Choose **Next**. On **Review and create**, choose **Create trail**.
11. To check, the **Trails** page lists `org-trail` as a multi-Region organization trail. After a few minutes, objects appear under `AWSLogs/o-exampleorgid/` in the bucket.

Trails created in the console are always multi-Region, which matches `is_multi_region_trail = true`. If you chose **New** for the log group, open it in the CloudWatch console and change **Retention** so that **Expire events after** is 365 days, as the HCL does.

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

#### Console steps {#console-metric-filters-alarms}

1. In the management account, open the [Amazon SNS console](https://console.aws.amazon.com/sns/home) in **Asia Pacific (Singapore)** (ap-southeast-1). Choose **Topics**, then **Create topic**. For **Type**, choose **Standard**. For **Name**, enter `cloudtrail-security-alerts`. Choose **Create topic**.
2. Optional. Choose **Subscriptions**, then **Create subscription**. Select the topic in **Topic ARN**, choose **Email** for **Protocol**, enter your security mailbox in **Endpoint**, and choose **Create subscription**. Confirm the subscription from the email.
3. Open the [CloudWatch console](https://console.aws.amazon.com/cloudwatch/) in the same Region. In the navigation pane, choose **Logs**, then **Log groups**, and choose `/aws/cloudtrail/org-trail`.
4. Choose **Actions**, then **Create metric filter**. In **Filter pattern**, paste the `root-account-usage` pattern from the map above and replace every `\"` with a plain `"`. Optionally paste a real event under **Test Pattern** to test it. Choose **Next**.
5. Enter `root-account-usage` as the filter name. Under **Metric details**, set **Metric namespace** to `CloudTrailSecurity` (choose **Create new** the first time), **Metric name** to `root-account-usage` and **Metric value** to `1`. Choose **Create metric filter**.
6. Repeat steps 4 and 5 for `console-login-without-mfa`, `iam-policy-changes` and `cloudtrail-config-changes`. The **Metric filters** tab of the log group lists all four.
7. In the navigation pane, choose **Alarms**, **All alarms**, then **Create alarm**. Choose **Select Metric**, open the `CloudTrailSecurity` namespace and select the `root-account-usage` metric. On the **Graphed metrics** tab, set **Statistic** to Sum and **Period** to 5 minutes. Choose **Select metric**.
8. Under **Conditions**, for **Whenever metric is**, choose greater than or equal to, and enter `1` under **than...**. Choose **Additional configuration**. Set **Datapoints to alarm** to 1 out of 1, and set **Missing data treatment** to treat missing data as not breaching. Choose **Next**.
9. Under **Notification**, keep the alarm state trigger for In alarm and select `cloudtrail-security-alerts`. Choose **Next**. Enter `cloudtrail-root-account-usage` as the name and choose **Next**. On **Preview and create**, choose **Create alarm**.
10. Repeat steps 7 to 9 for the other three metrics, with the names `cloudtrail-console-login-without-mfa`, `cloudtrail-iam-policy-changes` and `cloudtrail-cloudtrail-config-changes`.
11. To check, **All alarms** lists the four alarms.

A metric from a new filter is not visible until it has data points. In the console you may have to wait for a matching event before you can select it in step 7. Terraform does not have this problem because it creates the alarm by name.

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

#### Console steps {#console-eventbridge-rule}

1. In the management account, open the [EventBridge console](https://console.aws.amazon.com/events/) in **Asia Pacific (Singapore)** (ap-southeast-1).
2. In the navigation pane, choose **Event buses** and choose the default bus. Choose **Rules**, **Create rule**, then **Advanced Builder**.
3. For **Name**, enter `cloudtrail-tampering`. For **Event bus**, choose **AWS default event bus**. For **Rule type**, choose **Rule with an event pattern**. Choose **Next**.
4. For **Event source**, choose **AWS events or EventBridge partner events**. Under **Creation method**, for **Method**, choose **Custom pattern (JSON editor)**. Paste the pattern below into **Event pattern** and choose **Next**.
5. For **Target type**, choose **AWS service**. Under **Select a target**, choose the SNS topic target, choose **Target in this account**, and select `cloudtrail-security-alerts`. Choose **Next**, choose **Next** again on the tags page, and choose **Create rule**.
6. Open the SNS console, choose **Topics**, select `cloudtrail-security-alerts` and choose **Edit**. Under **Access policy**, add the statement below to the `Statement` array and choose **Save changes**.
7. To check, the rule appears in the **Rules** list of the default event bus, and the topic access policy contains the new statement.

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

#### Console steps {#console-event-history}

The console has no equivalent of `validate-logs`. You can only validate log files with the AWS CLI or your own code. The event history lookup has a console path.

1. Open the [CloudTrail console](https://console.aws.amazon.com/cloudtrail/). In the Region selector, choose **Asia Pacific (Hong Kong)** (ap-east-1).
2. In the navigation pane, choose **Event history**. Remove the default **Read-only** filter by choosing its **X**.
3. Choose the **Event name** lookup attribute and enter `ConsoleLogin`.
4. Choose **Relative range** or **Absolute range** to set the time window, up to the last 90 days.
5. Choose an event to open its **Event record**. To export the results, choose **Download events**, then **Download as CSV** or **Download as JSON**.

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
