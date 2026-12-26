---
sidebar_position: 3
description: How CloudTrail, AWS Config, Security Hub, Audit Manager and IAM Access Analyzer fit together for audit evidence and compliance, with Region availability, quotas, cost drivers and Terraform.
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

# Auditing and compliance on AWS

An auditor usually asks three questions: who changed what, what did the configuration look like at
a point in time, and how do you know your controls are working. AWS has a service for each
question, and they overlap just enough to be confusing. This is the setup I use: CloudTrail and
AWS Config everywhere, Security Hub CSPM standards on top, all aggregated into a security tooling
account, with logs kept in a separate log archive account.

Checked against the official docs in December 2026.

## How the pieces fit

| Service | Answers | Evidence it produces |
| --- | --- | --- |
| [CloudTrail](/docs/cloud/aws/monitoring-governance/cloudtrail) | Who did what, when, from where | API activity records (management, data and other event types) |
| AWS Config | What the configuration is now, and what it was | Configuration items, configuration history, rule compliance results |
| Security Hub CSPM | Do my resources pass security best practice checks | Control findings against standards (FSBP, CIS, NIST, PCI DSS) |
| Security Hub (unified) | What are my highest-risk issues across services | Correlated findings from CSPM, GuardDuty, Inspector, Macie and Access Analyzer |
| Audit Manager | Collect evidence mapped to a framework | Assessment reports (legacy, closed to new customers, see below) |
| IAM Access Analyzer | Who outside (or inside) can reach my resources, and what access is unused | External, internal and unused access findings |

Rule of thumb: CloudTrail is the log, Config is the state, Security Hub is the scorecard. Logs and
alarms for day to day operations live in [CloudWatch](/docs/cloud/aws/monitoring-governance/cloudwatch).

## When to use it, and when not to

| Use this stack when | Look elsewhere (or add a tool) when |
| --- | --- |
| You need continuous evidence that controls are in place (ISO 27001, SOC 2, PCI DSS, internal policy) | You need policy documents, risk registers and auditor workflows: that is a GRC tool, not AWS Config |
| You run several accounts under AWS Organizations and want one place to see compliance | You run a single sandbox account with no audit scope (CloudTrail event history may be enough) |
| You want drift detection and history for resource configuration | You need AWS's own compliance reports (SOC, ISO): download them from AWS Artifact |
| You want automated remediation for common misconfigurations | You need preventive guardrails only: start with SCPs and IaC policy checks, then add Config |

Passing every Security Hub control does not make you compliant with a framework. The controls are
technical checks; an auditor also looks at process, people and documentation.

## Evidence flow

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

### The recorder

The configuration recorder is what makes AWS Config work. It records configuration items (CIs)
for supported resource types in one account and one Region. Points that matter in practice:

- **Recorder types.** A customer managed recorder is the one you create and control. Some AWS
  services create a service-linked recorder for their own use; you cannot change its scope.
- **Recording frequency.** Continuous recording delivers a CI whenever a resource changes. Daily
  recording delivers at most one CI per resource every 24 hours, and only if it changed. You can
  set a default frequency and override it per resource type.
- **Global resources.** Global resource types onboarded after February 2022 are recorded only in
  their home Region. Global IAM resource types (users, groups, roles, customer managed policies)
  can be recorded only in Regions that AWS Config supported before February 2022. Record IAM types
  in one Region only, otherwise you pay for the same CIs in every Region.
- **Per Region.** Config must be enabled in every Region you use, including opt-in Regions such as
  ap-east-1 after you enable them. A Region you never use is still a Region an attacker can use.

### Rules

- **Managed rules** are written by AWS and referenced by an identifier such as
  `S3_BUCKET_PUBLIC_READ_PROHIBITED` or `ENCRYPTED_VOLUMES`. The identifier is not always the rule
  name: `restricted-ssh` uses `INCOMING_SSH_DISABLED`.
- **Custom rules** are either Lambda backed (`CUSTOM_LAMBDA`) or written in AWS CloudFormation
  Guard (`CUSTOM_POLICY`). Start with Guard; it needs no Lambda to maintain.
- **Trigger types.** Change-triggered rules run when a matching resource changes. Periodic rules
  run on a schedule (for example `root-account-mfa-enabled`).
- **Evaluation modes.** Detective mode evaluates resources that already exist. Proactive mode
  evaluates a resource configuration before deployment (only some managed rules support it).

### Conformance packs

A conformance pack is a YAML template with a set of rules and optional remediation actions,
deployed as one unit. AWS publishes sample packs (operational best practices for CIS, NIST, PCI
DSS and others), and you can write your own. Packs can be deployed to one account or across an
organization, and custom templates can be stored as Systems Manager documents.

Two things to know: rules inside packs count toward the per-account Config rule quota, and AWS
Config does not provide templates for every framework (for example SOC 2 or GDPR), so you map those
yourself.

### Aggregators

An aggregator collects Config data (CIs and compliance) from many accounts and Regions into one
account. It is read-only: you cannot deploy rules or remediation from an aggregator. Use an
organization aggregator in the security tooling account so new accounts are included
automatically.

### Remediation

Remediation actions run Systems Manager Automation documents, either the managed documents that
AWS Config provides or your own. They can be manual (someone clicks remediate) or automatic. Start manual for anything that can break a workload, and make it automatic
only after it has run cleanly for a while.

## AWS Security Hub

### Security Hub vs Security Hub CSPM

AWS renamed and split the product, which confuses people reading older blog posts:

- **Security Hub CSPM** is the service that used to be called Security Hub. It runs security
  checks (controls) grouped into standards and produces findings. It uses service-linked AWS
  Config rules for most controls, so the Config recorder must be on and recording the relevant
  resources.
- **Security Hub** (the new, unified one) correlates findings from Security Hub CSPM, GuardDuty,
  Inspector, Macie and IAM Access Analyzer in the OCSF format, and adds automation rules and
  ticketing integrations (Jira Cloud, ServiceNow). It is available at no additional charge with
  Security Hub CSPM, GuardDuty or Inspector; you pay for the services you enable.
- **Security Hub Essentials** is an optional paid plan (priced per resource, with a 30-day free
  trial) that adds exposure findings, attack path graphs, resource inventory, unused access
  findings and integrations with other clouds. See the pricing page before enabling it at scale.

### Standards in Security Hub CSPM

| Standard | Notes |
| --- | --- |
| AWS Foundational Security Best Practices (FSBP) | My default for every account |
| CIS AWS Foundations Benchmark | Versions 5.0.0, 3.0.0, 1.4.0 and 1.2.0 are available; pick the newest your auditor accepts |
| NIST SP 800-53 Rev. 5 | Broad; expect many findings at first |
| NIST SP 800-171 Rev. 2 | For controlled unclassified information requirements |
| PCI DSS | Only for accounts in cardholder data scope |
| AWS Resource Tagging Standard | Useful to enforce cost and ownership tags |
| AI Security Best Practices | Newer standard for AI workloads |

Use consolidated control findings (`SECURITY_CONTROL`), so one control produces one finding even
when it belongs to several standards.

### Central configuration

With a delegated administrator, Security Hub CSPM central configuration lets you pick a home
Region and linked Regions, then apply configuration policies (which standards and controls are
on) to the organization, OUs or accounts. Centrally managed accounts cannot change those settings
themselves. Cross-Region aggregation collects findings into the home Region.

## AWS Audit Manager: status in 2026

:::warning

AWS Audit Manager is in maintenance mode. From April 30, 2026 it is no longer open to new
customers. Existing customers can keep using it in their current accounts and Regions, but cannot
add new Regions or new organizations (if it was set up from an organization's management account,
accounts from that organization can still be added to assessments), and AWS plans no new features,
frameworks or Regions.

:::

Audit Manager collects evidence (from AWS Config, CloudTrail, Security Hub and manual uploads) and
maps it to controls in prebuilt frameworks such as CIS, PCI DSS, GDPR, HIPAA, SOC 2 and GxP. It is
not listed for ap-east-1 at all; it is listed for ap-southeast-1.

For a new build, AWS recommends AWS Config conformance packs instead. In practice I use:

1. Config conformance packs for framework-shaped rule sets and history.
2. Security Hub CSPM standards for scored control status.
3. CloudTrail and Config delivery to a locked log archive bucket for raw evidence.
4. A GRC tool (or a spreadsheet, for small teams) for the narrative, policies and auditor workflow.

Note what you lose: Config evidence is configuration items, not CloudTrail activity mapped to
controls, and there is no ready-made SOC 2 or GDPR pack.

## IAM Access Analyzer

| Analyzer | What it finds | Cost model |
| --- | --- | --- |
| External access | Resources shared outside your account or organization | No charge |
| Internal access | Which principals inside your organization can reach critical resources | Per resource monitored per Region per month |
| Unused access | Unused roles, users, access keys, passwords and permissions | Per IAM role or user analyzed per month |

Policy validation and policy generation have no charge; custom policy checks are billed per check.
Create an external access analyzer with the organization as the zone of trust in every Region you
use. One unused access analyzer per partition is enough, because IAM is global.

## Multi-account setup

```mermaid
flowchart TD
    MGMT["Management account"] -->|delegated admin| SEC["Security tooling account"]
    MGMT --> LOG["Log archive account"]
    WL["Workload accounts"] -->|CIs and findings| SEC
    WL -->|CloudTrail and Config files| LOG
    SEC --> AGG["Config aggregator and Security Hub home Region"]
```

1. Keep the management account empty of workloads. Use it only to enable trusted access and
   register delegated administrators.
2. Create a **log archive account** that owns the S3 buckets for CloudTrail and Config delivery,
   with S3 Object Lock, versioning, a deny-delete bucket policy and SSE-KMS.
3. Create a **security tooling account** and make it the delegated administrator for AWS Config,
   Security Hub CSPM, GuardDuty and IAM Access Analyzer.
4. Deploy the Config recorder and delivery channel to every account and Region with StackSets,
   Terraform or AWS Control Tower.

Enable trusted access and register the delegated administrator for AWS Config from the management
account (illustrative, do not run without reviewing):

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

Registering the AWS Config delegated administrator has no console path. The AWS Config guide says to
use the AWS CLI for it.

## Region availability

| Service | ap-east-1 (Hong Kong) | ap-southeast-1 (Singapore) |
| --- | --- | --- |
| AWS Config | Yes | Yes |
| Security Hub CSPM | Yes | Yes |
| Security Hub (unified) and Essentials | Not verified | Not verified |
| AWS Audit Manager | Not listed (not available) | Yes, but closed to new customers |
| IAM Access Analyzer | Yes | Yes |
| CloudTrail | See the [CloudTrail page](/docs/cloud/aws/monitoring-governance/cloudtrail) | See the CloudTrail page |

Sources: the AWS General Reference endpoint pages for each service (see References). ap-east-1 is
an opt-in Region: enable it in the account first, then enable Config and Security Hub CSPM in it.

## Step by step setup with Terraform

Illustrative, for the hashicorp/aws provider v6, one workload account in ap-east-1. The delivery
bucket would normally live in the log archive account; it is local here to keep the example short.

### Provider and IAM role for AWS Config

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

### Delivery bucket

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

### Recorder, delivery channel and status

Continuous recording by default, daily for elastic network interfaces (high churn with Lambda in
a VPC or ECS tasks), and global IAM types recorded in this Region only.

```hcl
resource "aws_config_configuration_recorder" "this" {
  name     = "default"
  role_arn = aws_iam_role.config.arn

  recording_group {
    all_supported                 = true
    include_global_resource_types = true # set to false in every other Region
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

#### Console steps {#console-config-recorder}

The console wizard sets up the role, bucket, recorder and delivery channel in one pass. If
Terraform manages these resources, a console edit is drift and the next `terraform apply` reverts
it.

1. Open the [AWS Config console](https://console.aws.amazon.com/config/home).
2. In the Region selector, choose **Asia Pacific (Hong Kong)** (ap-east-1). Repeat these steps in
   every Region you use.
3. Choose **Get started**. Do not use **1-click setup** here. It records all resource types
   continuously and excludes IAM types, so it cannot apply the daily override in this example.
4. On the **Settings** page, in the **Recording method** section, choose **All resource types with
   customizable overrides**.
5. Under **Default settings**, keep continuous recording.
6. Under **Override settings**, add `AWS::EC2::NetworkInterface` with daily recording.
7. The console adds an override that excludes the global IAM resource types. Choose **Remove** on
   that override in ap-east-1 only. Keep it in every other Region.
8. For **Data retention period**, keep the default or set your own. For **IAM role for AWS
   Config**, choose the service-linked role (recommended) or the existing role
   `aws-config-recorder`.
9. For **Delivery method**, choose **Choose a bucket from your account** and select
   `config-delivery-111122223333-ap-east-1`. Use **Choose a bucket from another account** when the
   bucket lives in the log archive account.
10. Optionally, under **Amazon SNS topic**, choose **Stream configuration changes and notifications
    to an Amazon SNS topic**. Choose **Next**.
11. On the **Rules** page, choose **Next** without adding rules. The next section adds them.
12. On the **Review** page, choose **Confirm**.
13. To check, choose **Settings** in the navigation pane and confirm the recording method,
    overrides and bucket.

The console setup has no field for the snapshot delivery frequency (`TwentyFour_Hours` above). Set
it with the AWS CLI or Terraform.

### A few managed rules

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

#### Console steps {#console-managed-rule}

1. In the AWS Config console, Region ap-east-1, choose **Rules** in the navigation pane, then
   **Add rule**.
2. On the **Specify rule type** page, type `restricted-ssh` in the search field, select the
   managed rule and continue.
3. On the **Configure rule** page, check the **Name** (for example `restricted-ssh`) and
   **Description**.
4. Under **Evaluation mode**, keep **Turn on detective evaluation**.
5. Keep the default **Parameters**. Check the summary on the **Review and create** page and add
   the rule.
6. Repeat for each rule in `local.managed_rules`.
7. To check, open **Rules**. The new rule shows **Evaluating...** and then its compliance result.

### A small conformance pack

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

#### Console steps {#console-conformance-pack}

1. Save the YAML inside `template_body` as a local file, without the `<<-EOT` and `EOT` lines.
2. In the AWS Config console, Region ap-east-1, choose **Conformance packs**, then **Deploy
   conformance pack**.
3. For **Conformance pack type**, choose **Custom conformance pack**.
4. Under **Specify template**, choose **Template is ready** and upload the file. A template larger
   than 50 KB must come from an S3 bucket. Choose **Next**.
5. On the **Specify conformance pack details** page, enter the name `baseline-storage-encryption`
   and choose **Next**.
6. On the **Review and deploy** page, choose **Deploy conformance pack**.
7. To check, open **Conformance packs** and wait until the pack finishes deploying.

For an AWS sample pack, choose **Managed conformance pack** in step 3 and pick it under **Managed
conformance pack source**.

### Organization aggregator (security tooling account)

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

#### Console steps {#console-org-aggregator}

Sign in to the security tooling account (111122223333). It must already be registered as a
delegated administrator for `config.amazonaws.com` with the CLI shown in the multi-account setup.

1. Open the AWS Config console and choose the Region that holds the aggregator, for example
   ap-east-1.
2. Choose **Aggregators**, then **Create aggregator**.
3. Choose the check box **Allow AWS Config to replicate data from source account(s)** into the
   aggregator account.
4. For **Aggregator name**, enter `organization`.
5. Under **Select source accounts**, choose **Add my organization**.
6. Choose **Choose a role from your account** and select `aws-config-org-aggregator`, or choose
   **Create a role** to let AWS Config create it.
7. Under **Regions**, select all Regions and **Include future AWS Regions**.
8. Choose **Save**.
9. To check, open **Aggregators**. AWS Config lists `organization`, and its views fill in as the
   source accounts report.

### Security Hub CSPM with explicit standards

`enable_default_standards` defaults to true, which turns on FSBP and the old CIS 1.2.0. Turn it off
and subscribe to the standards you chose.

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

#### Console steps {#console-security-hub-cspm}

1. Open the [Security Hub CSPM console](https://console.aws.amazon.com/securityhub/) and choose
   **Asia Pacific (Hong Kong)** (ap-east-1) in the Region selector.
2. The first time, choose **Go to Security Hub CSPM**.
3. On the welcome page, the **Security standards** section lists check boxes. Keep AWS
   Foundational Security Best Practices selected and clear CIS AWS Foundations Benchmark v1.2.0.
4. Choose **Enable Security Hub**.
5. In the navigation pane, choose **Security standards**. In the section for CIS AWS Foundations
   Benchmark v3.0.0, choose **Enable standard**.
6. Choose **Settings**, then **General**. In the **Controls** section, choose **Edit**, turn on
   **Consolidated control findings** and choose **Save**. The change can take up to 24 hours.
7. Repeat in every Region you use.
8. To check, open **Summary** or **Security standards**. The security score usually appears within
   30 minutes of your first visit.

The console lets you choose the standards on the welcome page, while the API and Terraform default
turns on FSBP and CIS 1.2.0. If the organization uses central configuration, set standards in a
configuration policy from the delegated administrator instead.

From the management account, designate the security tooling account as the delegated
administrator:

```hcl
resource "aws_securityhub_organization_admin_account" "this" {
  admin_account_id = "111122223333"
}

resource "aws_organizations_delegated_administrator" "config" {
  account_id        = "111122223333"
  service_principal = "config-multiaccountsetup.amazonaws.com"
}
```

#### Console steps {#console-securityhub-delegated-admin}

1. Sign in to the management account and open the Security Hub CSPM console in ap-east-1.
2. If Security Hub CSPM is not enabled there, choose **Go to Security Hub CSPM**. On the
   **Designate delegated administrator** page, in the **Delegated administrator account** section,
   enter `111122223333` and choose **Set delegated administrator**. If you do not want to start
   central configuration yet, choose **Cancel** at the next prompt.
3. If Security Hub CSPM is already enabled, choose **Settings**, then **General**. Under
   **Delegated Administrator**, enter `111122223333` and choose **Delegate**.
4. To check, open **Settings**, then **General** in the management account. **Delegated
   Administrator** shows 111122223333.

The console sets the delegated administrator for the current Region only. Use the same account in
every Region. The AWS Config delegated administrator resource in this block has no console path.

I did not check provider resources specific to the new unified Security Hub or the Essentials
plan; manage those in the console or check the provider changelog first.

## Cost notes

No prices here; they change. What drives the bill:

- **AWS Config:** each configuration item delivered, per account per Region, plus each rule
  evaluation (tiered) and each conformance pack rule evaluation (tiered). If a rule runs in both
  detective and proactive mode, only the detective evaluations are billed. High-churn resources
  under continuous recording (network interfaces, auto scaling instances) are the usual surprise.
  See the [AWS Config pricing page](https://aws.amazon.com/config/pricing/).
- **Security Hub CSPM:** billed on security checks and finding ingestion. Config rules that are
  activated only by Security Hub CSPM standards are not charged as Config rules, but the
  configuration items they need are.
- **Security Hub (unified):** no additional charge on its own; Essentials is priced per resource.
  See the [Security Hub pricing page](https://aws.amazon.com/security-hub/pricing/).
- **IAM Access Analyzer:** external access is free; internal and unused access analyzers are
  billed per resource or per principal per month.
- **Storage:** S3 for Config snapshots and history, and KMS requests if you use SSE-KMS.

Ways to keep it down: daily recording for noisy types, record global IAM types in one Region,
exclude resource types you never audit, and do not enable every standard in every account.

## Quotas and limits

| Item | Default | Adjustable |
| --- | --- | --- |
| AWS Config rules per account per Region (rules in packs count) | 1,000 | No |
| Conformance packs per account | 50 | No |
| Rules per conformance pack | 130 | No |
| Config aggregators per account | 50 | Yes |
| Accounts per aggregator | 10,000 | No |
| Config advanced query saved queries per account per Region | 300 | Yes |
| Security Hub CSPM member accounts per administrator | 10,000 | No |
| Security Hub CSPM automation rules | 100 | No |
| Security Hub CSPM custom actions | 50 | No |
| Security Hub CSPM custom insights | 100 | No |
| Security Hub CSPM finding retention | 90 days | No |
| Audit Manager accounts in assessment scope | 250 | Yes |
| Audit Manager custom controls / custom frameworks | 500 / 100 | Yes |

Always confirm current values in Service Quotas for your account and Region.

## Security best practices

- Store CloudTrail and Config delivery in a separate log archive account with Object Lock,
  versioning and a bucket policy that denies deletes and limits writes to the AWS service
  principals with `aws:SourceAccount` conditions.
- Protect the setup itself with SCPs: deny `config:StopConfigurationRecorder`,
  `config:DeleteDeliveryChannel`, `securityhub:DisableSecurityHub` and CloudTrail stop or delete
  actions for everyone except a break-glass role.
- Turn on Config and Security Hub CSPM in every enabled Region, including opt-in Regions, and
  disable Regions you do not use.
- Use the delegated administrator model so day to day security work never happens in the
  management account.
- Encrypt delivery buckets with a customer managed KMS key whose key policy allows only the
  services and roles that need it.

## Monitoring and troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| Most Security Hub CSPM controls show no data | Config recorder off, or not recording the resource types the control needs | Enable the recorder and record all supported types (or the ones the controls need) |
| Config delivery fails | Bucket policy missing the Config service principal, wrong prefix or KMS key policy denies Config | Fix the bucket and key policies; check the delivery channel status |
| Aggregator shows no data from some accounts | Organization trusted access not enabled, or recorder not running in those accounts and Regions | Enable trusted access; deploy the recorder everywhere |
| Duplicate IAM findings in every Region | Global IAM types recorded in all Regions | Record global types in one Region only |
| Config bill jumps | Continuous recording of high-churn types | Switch those types to daily recording or exclude them |
| Conformance pack deployment fails with a quota error | Rule quota reached (pack rules count toward it) | Remove duplicate rules; consolidate packs |

Watch these signals: EventBridge events for Config compliance changes and Security Hub findings
(route to a ticket queue, not a pager), and the `cloudtrail-enabled` and recorder status checks
in the aggregator.

## Common pitfalls

| Pitfall | Why it hurts | What to do |
| --- | --- | --- |
| Leaving `enable_default_standards` at true | You get CIS 1.2.0 (old) plus FSBP in every account | Set it to false and subscribe explicitly |
| Planning a new build on Audit Manager | It is closed to new customers and not available in ap-east-1 | Use Config conformance packs, Security Hub CSPM and a GRC tool |
| Assuming Security Hub score equals compliance | Controls are technical checks only | Map controls to the framework and keep process evidence too |
| Forgetting opt-in Regions | ap-east-1 has no recorder or standards until you enable them there | Include opt-in Regions in your StackSet or Terraform loop |
| Expecting an aggregator to push rules | Aggregators are read-only | Use organization rules or organization conformance packs |
| Relying on 90-day Security Hub CSPM finding retention for audits | Older findings are gone | Export findings to S3 through EventBridge and Firehose |
| Turning on auto remediation on day one | It can change production resources unexpectedly | Start manual, then automate the safe ones |

## Audit-readiness checklist

- [ ] CloudTrail organization trail delivering to the log archive account, with log file
      validation on.
- [ ] Config recorder and delivery channel running in every account and every enabled Region.
- [ ] Organization aggregator in the security tooling account showing all accounts.
- [ ] Conformance packs deployed that match the frameworks in audit scope.
- [ ] Security Hub CSPM standards chosen and enabled through central configuration.
- [ ] External access analyzer per Region with the organization as zone of trust.
- [ ] Evidence retention period agreed with the auditor and enforced with S3 Object Lock and
      lifecycle rules.
- [ ] A documented exception process for controls you deliberately disable.

## Production checklist

- [ ] Delegated administrators registered for Config, Security Hub CSPM and Access Analyzer.
- [ ] SCPs prevent stopping the recorder, deleting delivery channels and disabling Security Hub.
- [ ] Daily recording overrides set for high-churn resource types.
- [ ] Global IAM types recorded in one Region only.
- [ ] Findings routed to a ticketing system with owners per account.
- [ ] Remediation actions tested in a non-production account first.
- [ ] Quotas reviewed (Config rules, conformance packs) before adding more packs.
- [ ] Budgets alarm on Config and Security Hub spend.

## Related pages

- [Amazon CloudWatch](/docs/cloud/aws/monitoring-governance/cloudwatch)
- [AWS CloudTrail](/docs/cloud/aws/monitoring-governance/cloudtrail)
- [AWS Certificate Manager](/docs/cloud/aws/networking-edge/acm)

## References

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
