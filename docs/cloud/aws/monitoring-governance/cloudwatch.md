---
sidebar_position: 1
description: Practical Amazon CloudWatch setup for metrics, alarms, dashboards and logs, with log classes, retention, cross-account observability, quotas, cost control and Terraform.
author: ShigureDD
tags:
  - AWS
  - CloudWatch
  - Observability
  - Monitoring
  - Terraform
keywords:
  - Amazon CloudWatch
  - CloudWatch Logs
  - composite alarm
  - anomaly detection
  - Logs Insights
  - Embedded Metric Format
  - log class
  - cross-account observability
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# Amazon CloudWatch

CloudWatch is where AWS sends metrics and logs by default, so it is the cheapest place to start
observing a workload. This is the setup I use: AWS vended metrics plus a small set of custom
metrics, alarms that page on symptoms (not on every cause), log groups with an explicit retention
and a central monitoring account that can see the other accounts.

Checked against the official docs in December 2026.

## When to use it, and when not to

| Use CloudWatch when | Look elsewhere (or add a tool) when |
| --- | --- |
| You run on AWS and want vended metrics (EC2, ALB, RDS, Lambda, ECS, EKS) with no agent | You need one observability tool across several clouds and on-premises with the same UI |
| You need alarms that trigger SNS, Auto Scaling, EC2 actions or Systems Manager | You need long-term (multi-year) metric history at full resolution |
| You want logs, metrics, traces and synthetic checks in the same account boundary | You need very high-cardinality custom metrics (per user, per request ID) |
| You want AWS-native cross-account observability with AWS Organizations | Your team already standardised on another backend and only needs AWS data exported |

CloudWatch is not either-or: the CloudWatch agent is built on the OpenTelemetry Collector, so you
can send the same telemetry to CloudWatch and to another OTLP backend.

## Architecture

```mermaid
flowchart LR
    SVC["AWS services (EC2, ALB, RDS, Lambda)"] -->|vended metrics| CW[CloudWatch metrics]
    APP["App with EMF or OTel SDK"] --> AGENT["CloudWatch agent (OTel)"]
    AGENT --> CW
    AGENT --> LOGS[CloudWatch Logs]
    SVC -->|vended logs| LOGS
    LOGS -->|metric filter| CW
    CW --> ALARM[Alarms and composite alarms]
    ALARM --> SNS[SNS topic]
    SNS --> ONCALL["On-call (email, chat, pager)"]
    LOGS -->|subscription filter| FH["Firehose or Lambda"]
    CW --> MON["Monitoring account (OAM)"]
    LOGS --> MON
```

## Metrics

### Namespaces, dimensions and resolution

- A **namespace** groups metrics (`AWS/EC2`, `AWS/ApplicationELB`). There is no default
  namespace: every custom metric needs one. I use `App/<service>` style names written as
  `App/checkout` in practice.
- A **dimension** is a name and value pair that is part of the metric identity. A metric can have
  up to 30 dimensions. Every unique combination of dimension values is a separate metric, which is
  what drives cost.
- **Resolution**: AWS services publish standard resolution (1 minute) by default. Custom metrics
  can be standard resolution or high resolution (1 second).

### Retention schedule

CloudWatch keeps metric data for 15 months and rolls it up as it ages:

| Data point period | Kept for |
| --- | --- |
| Under 60 seconds (high resolution) | 3 hours |
| 60 seconds | 15 days |
| 5 minutes | 63 days |
| 1 hour | 455 days (15 months) |

Older data is aggregated into the coarser period, so a 1 minute graph from three weeks ago is
not available, only the 5 minute view. If you need raw history longer than that, stream metrics
out (metric streams to Firehose) or keep the source data in logs.

### Custom metrics and Embedded Metric Format

Two ways to publish your own metrics:

1. `PutMetricData`: a request can carry up to 1,000 metrics and is limited to 1 MB (gzip is
   allowed). Timestamps can be up to two weeks in the past and two hours in the future.
2. **Embedded Metric Format (EMF)**: write a structured JSON log line with an `_aws` metadata
   block and CloudWatch Logs automatically extracts the metric values. You get the log line and
   the metric from one write, and Lambda needs no extra API call.

```json
{
  "_aws": {
    "Timestamp": 1797724800000,
    "CloudWatchMetrics": [
      {
        "Namespace": "App/checkout",
        "Dimensions": [["Service", "Operation"]],
        "Metrics": [{ "Name": "Latency", "Unit": "Milliseconds" }]
      }
    ]
  },
  "Service": "checkout",
  "Operation": "PlaceOrder",
  "Latency": 182,
  "requestId": "4f1c2a9e"
}
```

Keep `requestId` as a plain field (searchable in Logs Insights), never as a dimension. The EMF
docs warn that high-cardinality dimensions create a metric per unique value.

## Alarms

| Alarm type | What it does | When I use it |
| --- | --- | --- |
| Static threshold | Compares a statistic to a fixed value over N of M periods | Saturation and hard limits (disk, 5XX count) |
| Anomaly detection | Alarms when the metric leaves a band learned from history | Traffic and latency with daily or weekly patterns |
| Metric math | Alarms on an expression, for example error rate = errors / requests | Ratios instead of raw counts |
| Composite | Combines other alarms with `ALARM()`, `OK()`, `INSUFFICIENT_DATA()` and AND, OR, NOT | Paging only when the user-facing symptom is real |
| PromQL alarm | Alarms on a PromQL query over OTLP metrics | Teams already on Prometheus-style queries |

### Missing data treatment

Every metric alarm needs an explicit choice for missing data:

| Setting | Meaning | Typical use |
| --- | --- | --- |
| `missing` | If all points in the evaluation range are missing, go to INSUFFICIENT_DATA (the default) | Most metrics |
| `notBreaching` | Treat missing points as good | Error counts that are only published when errors happen |
| `breaching` | Treat missing points as bad | Heartbeat metrics: no data means the job died |
| `ignore` | Keep the current alarm state | Sparse metrics where you do not want flapping |

### Composite alarms and suppression

A composite alarm lets you keep many low-level alarms with **no actions** and page only on the
combination. An **actions suppressor** mutes the composite while another alarm (for example a
maintenance window alarm or an upstream outage alarm) is in ALARM. Child alarms can be metric
alarms, PromQL alarms or other composite alarms.

### Anomaly detection

Anomaly detection works on AWS vended metrics and custom metrics, and from a monitoring account
it can target metrics in linked source accounts. The model trains on up to two weeks of metric
data, so expect a noisy band on new metrics, and exclude known abnormal periods (load tests,
incidents) from training.

## Dashboards and cross-account observability

Two different features, often confused:

| Feature | Scope | What is shared | Notes |
| --- | --- | --- | --- |
| Cross-account observability (Observability Access Manager) | Within one Region | Metrics, logs, X-Ray traces, Application Signals, Application Insights, Internet Monitor | A monitoring account has one sink per Region; source accounts create links. Use AWS Organizations to onboard accounts automatically |
| Cross-account cross-Region console and dashboards | Many accounts and Regions | Dashboards, alarms and metrics in the console | Does not cover logs; you cannot create alarms on metrics in another account or Region this way |

My default: one monitoring account per Region set (ap-east-1 and ap-southeast-1 each get a sink),
all workload accounts linked through Organizations, and dashboards built in the monitoring
account. Metric alarms in the monitoring account can read source-account metrics by setting the
account ID in the metric query (`account_id` in a Terraform `metric_query` block).

## CloudWatch Logs

### Log groups and retention

- Log events are grouped into log streams inside **log groups**. Set retention per log group.
- **The default retention is never expire.** Every log group created by a service (Lambda, EKS
  control plane, VPC Flow Logs) without an explicit retention keeps data forever and keeps billing
  storage.
- Account-level retention policies (up to 20 per Region, optionally matched by log group name
  prefix) override log group settings, which is a good guardrail for logs created by services
  you do not control.
- Deletion after the retention period is not instant; it can take up to 72 hours.

### Log classes: Standard and Essentials

The Infrequent Access class has been renamed **Essentials**. The APIs accept both
`INFREQUENT_ACCESS` and `ESSENTIALS`, and from December 2026 read APIs return `ESSENTIALS`. The
Terraform provider docs still list `STANDARD`, `INFREQUENT_ACCESS` and `DELIVERY`.

| | Standard | Essentials (formerly Infrequent Access) |
| --- | --- | --- |
| Price difference | Higher ingestion price | Lower ingestion price; storage and Logs Insights pricing are the same |
| Logs Insights queries | Yes | Yes (most commands) |
| Metric filters, subscription filters | Yes | No |
| Live Tail, GetLogEvents, FilterLogEvents | Yes | No |
| EMF metric extraction, Container Insights, Lambda Insights | Yes | No |
| Export to S3, KMS encryption, data protection masking | Yes | Yes |
| Change class later | No, the class is fixed at creation | No |

There is also a **Delivery** class, only for AWS Lambda logs that are delivered on to S3 or
Firehose, with retention fixed at 2 days. Rule of thumb: Essentials for audit and debug logs that you only query
occasionally; Standard for anything that drives a metric filter, subscription or alarm.

### Subscription filters

A subscription filter streams matching events in near real time (usually under three minutes) to
Kinesis Data Streams, Firehose, Lambda or an OTLP HTTPS endpoint. Each log group allows up to 5
subscription filters, and each Region allows one account-level subscription filter. I use one
account-level filter to Firehose to ship everything to the log archive account, instead of
configuring every log group.

### Logs Insights query examples

Logs Insights charges per GB of data scanned, so always narrow the time range and log groups
first. It supports Logs Insights QL, OpenSearch PPL and OpenSearch SQL.

```text
# Latest errors
fields @timestamp, @logStream, @message
| filter @message like /ERROR/
| sort @timestamp desc
| limit 50
```

```text
# Error count per 5 minutes
filter level = "error"
| stats count(*) as errors by bin(5m)
```

```text
# p95 and p99 latency per operation from EMF or JSON logs
filter ispresent(Latency)
| stats pct(Latency, 95) as p95, pct(Latency, 99) as p99, count(*) as calls by Operation
| sort p99 desc
```

```text
# Lambda cold starts and memory headroom
filter @type = "REPORT"
| stats count(*) as invocations,
        sum(strcontains(@message, "Init Duration")) as coldStarts,
        max(@maxMemoryUsed / 1000 / 1000) as maxMemoryMB
  by bin(1h)
```

Queries time out after 60 minutes and results are kept for 7 days.

### Live Tail

Live Tail streams new events to the console or CLI while you debug a deployment. It is billed per
session minute (with a monthly free allowance), supports up to 10 log groups per session and works
only on the Standard class. Close sessions when you are done.

```bash
aws logs start-live-tail \
  --region ap-east-1 \
  --log-group-identifiers arn:aws:logs:ap-east-1:111122223333:log-group:/app/checkout \
  --log-event-filter-pattern "ERROR"
```

#### Console steps {#console-live-tail}

1. Open the [CloudWatch console](https://console.aws.amazon.com/cloudwatch/). In the Region selector in the upper-right corner, choose **Asia Pacific (Hong Kong)** (ap-east-1).
2. In the navigation pane, choose **Logs**, **Live tail**.
3. For **Select log groups**, select `/app/checkout`. You can select up to 10 log groups.
4. Optional. With only one log group selected, you can pick log streams under **Select log streams**, or enter a stream name prefix in the second box.
5. In **Add filter patterns**, enter `ERROR`. The filter is case-sensitive.
6. Choose **Apply filters**. Matching events start to appear. The timer shows how long the session has run, and **events/sec** shows how many events per second match.
7. Choose anywhere in the events window to pause the flow. Choose the arrow next to an event to expand it.
8. Choose **Stop** when you are done, because the session is billed per minute.

The Live Tail console needs web sockets. If your network blocks them, use the CLI command above.

### Data protection (masking)

A data protection policy detects sensitive data such as emails, credit card numbers or access keys
and masks it when it is read. Only principals with `logs:Unmask` can see the original. Masking
applies to events ingested after the policy is set, not to old data. Policies can be set at
account level or per log group, and work on both Standard and Essentials.

## CloudWatch agent and OpenTelemetry

The CloudWatch agent is built on the OpenTelemetry Collector and offers three configuration
styles:

| Mode | Metrics land as | Billing model |
| --- | --- | --- |
| Classic agent config | `CWAgent` namespace custom metrics | Per custom metric |
| Curated OpenTelemetry config (recommended by AWS) | OTLP metrics queried with PromQL | Per GB ingested |
| Native OpenTelemetry Collector YAML | OTLP metrics, logs and traces | Per GB ingested |

OTLP metric ingestion, PromQL and Query Studio are listed as available in **ap-east-1 and
ap-southeast-1**. For new hosts I start with the curated OpenTelemetry mode, because per-GB billing
is more predictable than one custom metric per host and per dimension.

## Container Insights, Application Signals and Synthetics

| Feature | What it gives you | ap-east-1 | ap-southeast-1 |
| --- | --- | --- | --- |
| Container Insights | Cluster, node, pod and container metrics for EKS and ECS. On EKS, install the `amazon-cloudwatch-observability` add-on (Enhanced mode, or OTel Container Insights) | Not verified | Not verified |
| Application Signals | APM: service map, latency, errors, SLOs for Java, Python, Node.js and .NET on EKS, ECS and EC2 | Yes (all commercial Regions except Canada West) | Yes |
| Synthetics canaries | Scheduled scripts that probe URLs, APIs and user flows | Yes (all commercial Regions) | Yes |

Application Signals allows 250 SLOs per Region (100 per service). Canaries are limited to 500 per
Region by default.

## Cost notes

CloudWatch is pay as you go; see the [pricing page](https://aws.amazon.com/cloudwatch/pricing/)
for current rates in each Region. The billing drivers I watch:

- **Custom metrics** are billed per metric per month. Each unique dimension combination is a
  metric, so a `UserId` dimension can create thousands of metrics. Keep dimensions bounded
  (service, operation, status class).
- **Log ingestion** is usually the biggest line item. Drop debug logs in production, use the
  Essentials class where you do not need metric filters or subscriptions, and remember vended logs
  have their own tiered pricing.
- **Storage** grows forever with the never-expire default. Set retention on every log group and
  add an account-level retention policy as a safety net.
- **Logs Insights** is billed per GB scanned; dashboards that run queries on every refresh add up.
- **API calls**: `GetMetricData` is always charged (it is not part of the free tier), which
  matters for third-party tools that poll CloudWatch.
- **Free tier** covers a small amount of logs (5 GB), 10 custom metrics, 10 alarm metrics,
  3 dashboards and some Live Tail minutes per month.

## Quotas and limits

Verified against the CloudWatch and CloudWatch Logs quota pages in December 2026. Most can be
raised through Service Quotas unless marked otherwise.

| Item | Limit |
| --- | --- |
| Dimensions per metric | 30 |
| `PutMetricData` request size | 1 MB, up to 1,000 metrics, up to 150 values per metric |
| Metrics Insights alarms | 200 (not adjustable) |
| PromQL alarms | 15,000 |
| Contributor Insights rules | 100 |
| Synthetics canaries | 500 per Region |
| Application Signals SLOs | 250 per Region, 100 per service |
| Log event size | 1,024 KB |
| `PutLogEvents` batch size | 1 MB |
| `PutLogEvents` rate | 5,000 transactions per second per account per Region (adjustable) |
| Log groups | 1,000,000 per account per Region (adjustable) |
| Metric filters | 100 per log group |
| Subscription filters | 5 per log group, plus 1 account-level filter per Region |
| Account-level retention policies | 20 per Region |
| Logs Insights concurrent queries | 100 (Logs Insights QL), 15 (OpenSearch PPL and SQL) |
| Live Tail | 15 concurrent sessions (adjustable), 10 log groups per session |
| Active export tasks | 1 per account |

## Step by step setup with Terraform

Illustrative only, for hashicorp/aws provider v6. Review it before use and never apply it blindly.

### Provider, KMS key and SNS topic

One customer managed key for logs and the alert topic. Do not encrypt the alert topic with the AWS
managed `alias/aws/sns` key: its policy cannot be changed to let CloudWatch alarms use it, so
notifications fail.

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

# KMS key that CloudWatch Logs and CloudWatch alarms are allowed to use
data "aws_iam_policy_document" "observability_kms" {
  statement {
    sid       = "AccountAdmin"
    actions   = ["kms:*"]
    resources = ["*"]
    principals {
      type        = "AWS"
      identifiers = ["arn:aws:iam::${data.aws_caller_identity.current.account_id}:root"]
    }
  }

  statement {
    sid = "AllowCloudWatchLogs"
    actions = [
      "kms:Encrypt*",
      "kms:Decrypt*",
      "kms:ReEncrypt*",
      "kms:GenerateDataKey*",
      "kms:Describe*",
    ]
    resources = ["*"]
    principals {
      type        = "Service"
      identifiers = ["logs.${data.aws_region.current.region}.amazonaws.com"]
    }
    condition {
      test     = "ArnLike"
      variable = "kms:EncryptionContext:aws:logs:arn"
      values   = ["arn:aws:logs:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:log-group:*"]
    }
  }

  statement {
    sid       = "AllowCloudWatchAlarmsToPublish"
    actions   = ["kms:Decrypt", "kms:GenerateDataKey*"]
    resources = ["*"]
    principals {
      type        = "Service"
      identifiers = ["cloudwatch.amazonaws.com"]
    }
  }
}

resource "aws_kms_key" "observability" {
  description         = "CloudWatch Logs and alert topic encryption"
  enable_key_rotation = true
  policy              = data.aws_iam_policy_document.observability_kms.json
}

resource "aws_sns_topic" "alerts" {
  name              = "ops-alerts"
  kms_master_key_id = aws_kms_key.observability.arn
}

resource "aws_sns_topic_subscription" "email" {
  topic_arn = aws_sns_topic.alerts.arn
  protocol  = "email"
  endpoint  = "oncall@example.com"
}
```

#### Console steps {#console-kms-sns}

1. Open the [AWS KMS console](https://console.aws.amazon.com/kms). In the Region selector, choose **Asia Pacific (Hong Kong)** (ap-east-1).
2. In the navigation pane, choose **Customer managed keys**, then choose **Create key**.
3. For **Key type**, choose **Symmetric**. For **Key usage**, choose **Encrypt and decrypt**. Choose **Next**.
4. Enter an alias, for example `observability`, and the description `CloudWatch Logs and alert topic encryption`. Choose **Next**.
5. Choose the IAM users and roles that administer the key and choose **Next**. Do not add key users. CloudWatch Logs and CloudWatch alarms get access from the key policy. Choose **Next**.
6. Review the settings and choose **Finish**.
7. Choose the new alias to open the key details. In the **Key policy** section, choose **Switch to policy view**, then choose **Edit**. Replace the policy with the JSON below, which has the same statements as the HCL above, and choose **Save changes**.
8. Choose the **Key rotation** tab. In the **Automatic key rotation** section, choose **Edit**. Set **Key rotation** to **Enable** and choose **Save**.
9. Open the [Amazon SNS console](https://console.aws.amazon.com/sns/home) in the same Region. Choose **Topics**, then **Create topic**. For **Type**, choose **Standard**. For **Name**, enter `ops-alerts`.
10. Expand the **Encryption** section and choose **Enable encryption**. In the **KMS key** field, choose the `observability` key. Do not keep the **(Default) alias/aws/sns** key. Choose **Create topic**.
11. Choose **Subscriptions**, then **Create subscription**. Select the `ops-alerts` topic in **Topic ARN**, choose **Email** for **Protocol**, enter `oncall@example.com` in **Endpoint**, and choose **Create subscription**.
12. Confirm the subscription from the email that SNS sends to `oncall@example.com`.
13. To check, the key policy view shows the three statement IDs, the **Key rotation** tab shows automatic rotation enabled, and the topic details show the `observability` key.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "AccountAdmin",
      "Effect": "Allow",
      "Principal": { "AWS": "arn:aws:iam::111122223333:root" },
      "Action": "kms:*",
      "Resource": "*"
    },
    {
      "Sid": "AllowCloudWatchLogs",
      "Effect": "Allow",
      "Principal": { "Service": "logs.ap-east-1.amazonaws.com" },
      "Action": [
        "kms:Encrypt*",
        "kms:Decrypt*",
        "kms:ReEncrypt*",
        "kms:GenerateDataKey*",
        "kms:Describe*"
      ],
      "Resource": "*",
      "Condition": {
        "ArnLike": { "kms:EncryptionContext:aws:logs:arn": "arn:aws:logs:ap-east-1:111122223333:log-group:*" }
      }
    },
    {
      "Sid": "AllowCloudWatchAlarmsToPublish",
      "Effect": "Allow",
      "Principal": { "Service": "cloudwatch.amazonaws.com" },
      "Action": ["kms:Decrypt", "kms:GenerateDataKey*"],
      "Resource": "*"
    }
  ]
}
```

Pick one path for these resources. If Terraform manages the key or the topic, the next `terraform apply` reverts edits made in the console.

### Log group with retention and KMS, plus a metric filter

```hcl
resource "aws_cloudwatch_log_group" "app" {
  name              = "/app/checkout"
  retention_in_days = 30
  kms_key_id        = aws_kms_key.observability.arn
  log_group_class   = "STANDARD" # needed for metric filters and subscriptions

  deletion_protection_enabled = true
}

resource "aws_cloudwatch_log_metric_filter" "app_errors" {
  name           = "checkout-errors"
  log_group_name = aws_cloudwatch_log_group.app.name
  pattern        = "{ $.level = \"error\" }"

  metric_transformation {
    name          = "ErrorCount"
    namespace     = "App/checkout"
    value         = "1"
    default_value = "0"
  }
}
```

#### Console steps {#console-log-group-metric-filter}

1. Open the [CloudWatch console](https://console.aws.amazon.com/cloudwatch/) in **Asia Pacific (Hong Kong)** (ap-east-1). In the navigation pane, choose **Log Management**.
2. Choose **Actions**, then **Create log group**. Enter `/app/checkout` as the name.
3. On the same page, set retention to 30 days, keep the Standard log class, select the `observability` key, and enable deletion protection (field labels not verified against the current console). Choose **Create log group**.
4. Set the key and the log class at creation. The console cannot associate a KMS key with an existing log group, and the log class cannot change after creation. If you missed the key, run `aws logs associate-kms-key` instead.
5. If you missed retention, choose the value in the **Retention** column of the log group, such as **Never Expire**. In **Retention setting**, set **Expire events after** to 30 days and choose **Save**. If you missed deletion protection, select the log group and choose **Actions**, **Edit deletion protection**.
6. Choose the `/app/checkout` log group name. Choose **Actions**, then **Create metric filter**.
7. For **Filter pattern**, enter `{ $.level = "error" }`. Optionally paste a sample JSON log line under **Test Pattern** to test it. Choose **Next**.
8. Enter `checkout-errors` as the filter name. Under **Metric details**, set **Metric namespace** to `App/checkout` (choose **Create new** the first time), **Metric name** to `ErrorCount` and **Metric value** to `1`. Set the default value to `0` (not verified against the current console). Choose **Create metric filter**.
9. To check, the **Metric filters** tab of the log group lists `checkout-errors`. The `ErrorCount` metric appears only after the first matching event.

### Alarms: static, metric math and composite

```hcl
resource "aws_cloudwatch_metric_alarm" "app_errors" {
  alarm_name          = "checkout-errors-high"
  alarm_description   = "More than 10 application errors in 5 minutes"
  namespace           = "App/checkout"
  metric_name         = "ErrorCount"
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 10
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  # no actions: this alarm only feeds the composite alarm
}

resource "aws_cloudwatch_metric_alarm" "alb_5xx_rate" {
  alarm_name          = "checkout-alb-5xx-rate"
  alarm_description   = "Target 5XX rate above 5 percent for 3 of 5 minutes"
  comparison_operator = "GreaterThanThreshold"
  threshold           = 5
  evaluation_periods  = 5
  datapoints_to_alarm = 3
  treat_missing_data  = "notBreaching"

  metric_query {
    id          = "rate"
    expression  = "100 * errors / MAX([errors, requests])"
    label       = "5XX rate (%)"
    return_data = true
  }

  metric_query {
    id = "errors"
    metric {
      namespace   = "AWS/ApplicationELB"
      metric_name = "HTTPCode_Target_5XX_Count"
      period      = 60
      stat        = "Sum"
      dimensions = {
        LoadBalancer = "app/checkout-alb/0123456789abcdef"
      }
    }
  }

  metric_query {
    id = "requests"
    metric {
      namespace   = "AWS/ApplicationELB"
      metric_name = "RequestCount"
      period      = 60
      stat        = "Sum"
      dimensions = {
        LoadBalancer = "app/checkout-alb/0123456789abcdef"
      }
    }
  }
}

resource "aws_cloudwatch_composite_alarm" "checkout_user_impact" {
  alarm_name        = "checkout-user-impact"
  alarm_description = "Page only when users see errors and the app logs errors"
  alarm_rule        = "ALARM(${aws_cloudwatch_metric_alarm.alb_5xx_rate.alarm_name}) AND ALARM(${aws_cloudwatch_metric_alarm.app_errors.alarm_name})"

  alarm_actions = [aws_sns_topic.alerts.arn]
  ok_actions    = [aws_sns_topic.alerts.arn]

  actions_suppressor {
    alarm            = "maintenance-window"
    extension_period = 300
    wait_period      = 120
  }
}
```

#### Console steps {#console-alarms}

1. Open the [CloudWatch console](https://console.aws.amazon.com/cloudwatch/) in **Asia Pacific (Hong Kong)** (ap-east-1). In the navigation pane, choose **Alarms**, **All alarms**, then **Create alarm**.
2. Choose **Select Metric**. Open the `App/checkout` namespace under **Custom namespaces** and select `ErrorCount`. On the **Graphed metrics** tab, set **Statistic** to Sum and **Period** to 5 minutes. Choose **Select metric**.
3. Under **Conditions**, for **Whenever metric is**, choose greater than, and enter `10` under **than...**. Choose **Additional configuration**. Set **Datapoints to alarm** to 1 out of 1, and set **Missing data treatment** to treat missing data as not breaching. Choose **Next**.
4. Under **Notification**, choose **Remove** so that this alarm has no actions. Choose **Next**. Enter `checkout-errors-high` as the name and `More than 10 application errors in 5 minutes` as the description. Choose **Next**, then **Create alarm**.
5. Choose **Create alarm** again, then **Select Metric**. In the search box, enter `app/checkout-alb/0123456789abcdef` and select `HTTPCode_Target_5XX_Count` and `RequestCount` for that load balancer.
6. On the **Graphed metrics** tab, set **Statistic** to Sum and **Period** to 1 minute for both metrics.
7. Choose **Add math**, then **Start with an empty expression**. Enter `100 * errors / MAX([errors, requests])` and choose **Apply**. In the **ID** column, choose the pen icon and change the IDs of `HTTPCode_Target_5XX_Count` and `RequestCount` to `errors` and `requests`. Optionally change the expression label to `5XX rate (%)`.
8. Clear the check boxes of both metrics so that only the expression is selected, and choose **Select metric**.
9. For **Whenever expression is**, choose greater than, and enter `5` under **than...**. Choose **Additional configuration**. Set **Datapoints to alarm** to 3 out of 5, and set **Missing data treatment** to treat missing data as not breaching. Choose **Next**.
10. Under **Notification**, choose **Remove**. Choose **Next**. Enter `checkout-alb-5xx-rate` as the name and `Target 5XX rate above 5 percent for 3 of 5 minutes` as the description. Choose **Next**, then **Create alarm**.
11. In **All alarms**, select the check boxes next to `checkout-alb-5xx-rate` and `checkout-errors-high`, then choose **Create composite alarm**.
12. Under **Specify composite alarm conditions**, the **Conditions** box lists both alarms with the `ALARM` function joined by `OR`. Change `OR` to `AND`. Choose **Next**.
13. Under **Configure actions**, for **Notification**, keep the In alarm trigger, choose to select an existing SNS topic, and choose `ops-alerts`. Choose **Add notification**, set the trigger to OK, and choose `ops-alerts` again. Choose **Next**.
14. Under **Add name and description**, enter `checkout-user-impact` and the description `Page only when users see errors and the app logs errors`. Choose **Next**. Under **Preview and create**, choose **Create composite alarm**.
15. The console procedure in the AWS documentation does not cover the actions suppressor. Set `maintenance-window` as the suppressor alarm, with a wait period of 120 seconds and an extension period of 300 seconds, in the action suppression settings of the composite alarm (not verified against the current console). The `maintenance-window` alarm must already exist.
16. To check, **All alarms** lists the three alarms. Only `checkout-user-impact` has actions, the same as in the HCL.

### Dashboard

```hcl
resource "aws_cloudwatch_dashboard" "checkout" {
  dashboard_name = "checkout"

  dashboard_body = jsonencode({
    widgets = [
      {
        type   = "metric"
        x      = 0
        y      = 0
        width  = 12
        height = 6
        properties = {
          title  = "ALB requests and target 5XX"
          region = "ap-east-1"
          stat   = "Sum"
          period = 60
          metrics = [
            ["AWS/ApplicationELB", "RequestCount", "LoadBalancer", "app/checkout-alb/0123456789abcdef"],
            [".", "HTTPCode_Target_5XX_Count", ".", "."]
          ]
        }
      },
      {
        type   = "alarm"
        x      = 12
        y      = 0
        width  = 12
        height = 6
        properties = {
          title  = "Checkout alarms"
          alarms = [aws_cloudwatch_composite_alarm.checkout_user_impact.arn]
        }
      }
    ]
  })
}
```

#### Console steps {#console-dashboard}

1. Open the [CloudWatch console](https://console.aws.amazon.com/cloudwatch/) in **Asia Pacific (Hong Kong)** (ap-east-1). Dashboards are global, but new metric widgets use the Region that you select.
2. In the navigation pane, choose **Dashboards**, then choose **Create dashboard**. In the **Create new dashboard** dialog box, enter `checkout` and choose **Create dashboard**.
3. In the **Add to this dashboard** dialog box, choose **Line**, then **Configure**. In the **Add metric graph** dialog box, search for `app/checkout-alb/0123456789abcdef` and select `RequestCount` and `HTTPCode_Target_5XX_Count`. Set the statistic to Sum and the period to 1 minute. Choose **Create widget**.
4. Rename the graph to `ALB requests and target 5XX`.
5. Choose the **+** symbol, then choose **Alarm status**. Select the check box next to `checkout-user-impact` and choose **Create widget**. Choose **Add to dashboard**.
6. Choose **Save dashboard**.
7. To check, the `checkout` dashboard shows the ALB graph and the alarm status of `checkout-user-impact`.

If Terraform manages this dashboard, console edits are lost on the next apply, because Terraform rewrites the whole `dashboard_body`.

The same retention change with the AWS CLI, useful for cleaning up service-created log groups:

```bash
aws logs put-retention-policy \
  --region ap-east-1 \
  --log-group-name /aws/lambda/checkout-worker \
  --retention-in-days 30
```

#### Console steps {#console-log-retention}

1. Open the [CloudWatch console](https://console.aws.amazon.com/cloudwatch/) in **Asia Pacific (Hong Kong)** (ap-east-1).
2. In the navigation pane, choose **Logs**, **Log groups**. The newer layout labels this page **Log Management**.
3. Find `/aws/lambda/checkout-worker`. In its **Retention** column, choose the current setting, such as **Never Expire**.
4. In **Retention setting**, set **Expire events after** to 30 days and choose **Save**.
5. To check, the **Retention** column of the log group shows the new value.

## Starter alarm set

Starting points that I tune against each workload's baseline, not universal thresholds. The metric
names are the AWS vended ones; AWS also publishes its own recommended alarms per service.

| Service | Metric | Starting condition | Missing data |
| --- | --- | --- | --- |
| EC2 | `StatusCheckFailed` | Maximum above 0 for 2 minutes | `breaching` |
| EC2 | `CPUUtilization` | Average above 80 percent for 15 minutes (anomaly detection for spiky hosts) | `missing` |
| ALB | `HTTPCode_Target_5XX_Count` / `RequestCount` | Rate above 5 percent for 3 of 5 minutes | `notBreaching` |
| ALB | `HTTPCode_ELB_5XX_Count` | Sum above 0 for 5 minutes (load balancer side errors) | `notBreaching` |
| ALB | `UnHealthyHostCount` | Maximum above 0 for 5 minutes per target group | `missing` |
| ALB | `TargetResponseTime` | p99 above your SLO for 10 minutes | `notBreaching` |
| RDS | `FreeStorageSpace` | Below 10 percent of allocated storage | `missing` |
| RDS | `FreeableMemory`, `DatabaseConnections` | Anomaly detection band, or near the instance class limit | `missing` |
| RDS | `ReadLatency`, `WriteLatency` | Above baseline for 10 minutes | `missing` |
| Lambda | `Errors` / `Invocations` | Error rate above 1 to 5 percent | `notBreaching` |
| Lambda | `Throttles` | Sum above 0 for 5 minutes | `notBreaching` |
| Lambda | `Duration` | p99 above 80 percent of the timeout | `notBreaching` |
| Lambda | `ConcurrentExecutions` | Above 80 percent of the account or reserved concurrency | `notBreaching` |

## Security best practices

- Encrypt log groups that hold application data with a customer managed KMS key, and restrict
  `kms:Decrypt` to the people who should read logs.
- Turn on data protection policies for log groups that may contain personal data, and grant
  `logs:Unmask` only to a break-glass role.
- Encrypt the SNS alert topic with a customer managed key that allows `cloudwatch.amazonaws.com`,
  and allow only CloudWatch and your accounts to publish to it.
- Use cross-account observability instead of sharing IAM users or roles into workload accounts.
- Turn on deletion protection for log groups that hold audit evidence, and ship a copy to the log
  archive account.

## Monitoring and troubleshooting

| Symptom | Check |
| --- | --- |
| Alarm stays in INSUFFICIENT_DATA | Metric name, namespace and dimensions must match exactly; the period must not be shorter than the publishing interval |
| Alarm never fires for sparse errors | `treat_missing_data` is `missing` and the metric only exists when errors happen; use `notBreaching` with a `default_value` on the metric filter |
| Metric filter produces no data | Filter pattern syntax, the log group class (Essentials has no metric filters) and that events arrived after the filter was created |
| Logs missing from a Lambda function | Execution role needs `logs:CreateLogStream` and `logs:PutLogEvents`; check the function's logging config for a custom log group |
| Logs Insights query is slow or expensive | Narrow the time range and log groups, filter early, and consider field indexes on Standard class groups |
| Monitoring account cannot see a source account | The link exists in that Region, the sink policy allows the account or organization, and the resource types are selected |

## Common pitfalls

| Pitfall | Fix |
| --- | --- |
| Log groups created by services keep data forever | Set retention in IaC and add an account-level retention policy |
| Request ID or user ID used as a metric dimension | Keep high-cardinality values as log fields; query them with Logs Insights |
| Essentials class chosen, then a metric filter is needed | The class cannot be changed; create a new Standard log group and move writers |
| Every low-level alarm pages on-call | Keep cause alarms without actions and page on a composite symptom alarm |
| Expecting 1 minute data from last month | Plan for the retention roll-up, or keep raw data elsewhere |
| Cross-Region dashboards assumed to include logs | Cross-account cross-Region dashboards cover metrics and alarms, not logs |
| Third-party tool polling `GetMetricData` | It is always billed; prefer metric streams for exports |
| Alert topic encrypted with `alias/aws/sns` | Alarms cannot use that key; use a customer managed key that allows CloudWatch |

## Production checklist

- [ ] Every log group has an explicit retention, plus an account-level retention policy.
- [ ] Log classes chosen deliberately: Standard where metric filters or subscriptions are needed.
- [ ] Sensitive log groups use a customer managed KMS key and a data protection policy.
- [ ] Custom metric dimensions are bounded and reviewed.
- [ ] Each alarm has an explicit missing data setting and a runbook link in its description.
- [ ] On-call is paged by composite or symptom alarms only.
- [ ] SNS alert topic is encrypted and subscriptions are confirmed.
- [ ] Cross-account observability links exist for every workload account in ap-east-1 and ap-southeast-1.
- [ ] Logs are copied to the log archive account (account-level subscription filter or export).
- [ ] Quotas for log groups, alarms and canaries are reviewed before large rollouts.

Related pages: [AWS CloudTrail](/docs/cloud/aws/monitoring-governance/cloudtrail) for API audit
logs and [Auditing and compliance on AWS](/docs/cloud/aws/monitoring-governance/audit-compliance)
for AWS Config and Security Hub.

## References

- [Amazon CloudWatch concepts](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/cloudwatch_concepts.html)
- [CloudWatch service quotas](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/cloudwatch_limits.html)
- [CloudWatch Logs quotas](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/cloudwatch_limits_cwl.html)
- [PutMetricData API reference](https://docs.aws.amazon.com/AmazonCloudWatch/latest/APIReference/API_PutMetricData.html)
- [Embedded metric format specification](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/CloudWatch_Embedded_Metric_Format_Specification.html)
- [Configuring how CloudWatch alarms treat missing data](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/alarms-and-missing-data.html)
- [Create a composite alarm](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/Create_Composite_Alarm.html)
- [Using CloudWatch anomaly detection](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/CloudWatch_Anomaly_Detection.html)
- [CloudWatch cross-account observability](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/CloudWatch-Unified-Cross-Account.html)
- [Cross-account cross-Region CloudWatch console](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/Cross-Account-Cross-Region.html)
- [Working with log groups and log streams](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/Working-with-log-groups-and-streams.html)
- [Log classes](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/CloudWatch_Logs_Log_Classes.html)
- [Real-time processing of log data with subscriptions](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/Subscriptions.html)
- [Analyzing log data with CloudWatch Logs Insights](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/AnalyzingLogData.html)
- [Use Live Tail to view logs in near real time](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/CloudWatchLogs_LiveTail.html)
- [Help protect sensitive log data with masking](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/mask-sensitive-log-data.html)
- [Install the CloudWatch agent](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/Install-CloudWatch-Agent.html)
- [PromQL querying in CloudWatch](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/CloudWatch-PromQL.html)
- [Container Insights](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/ContainerInsights.html)
- [Application Signals](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/CloudWatch-Application-Monitoring-Sections.html)
- [Synthetic monitoring (canaries)](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/CloudWatch_Synthetics_Canaries.html)
- [Recommended alarms for AWS services](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/Best_Practice_Recommended_Alarms_AWS_Services.html)
- [CloudWatch metrics for your Application Load Balancer](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/load-balancer-cloudwatch-metrics.html)
- [Amazon CloudWatch pricing](https://aws.amazon.com/cloudwatch/pricing/)
- [Terraform aws_cloudwatch_log_group](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/cloudwatch_log_group)
- [Terraform aws_cloudwatch_metric_alarm](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/cloudwatch_metric_alarm)
- [Terraform aws_cloudwatch_composite_alarm](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/cloudwatch_composite_alarm)
- [Encrypt log data in CloudWatch Logs using AWS Key Management Service](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/encrypt-log-data-kms.html)
- [Protecting log groups from deletion](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/protecting-log-groups-from-deletion.html)
- [Create a metric filter for a log group](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/CreateMetricFilterProcedure.html)
- [Create a CloudWatch alarm based on a static threshold](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/ConsoleAlarms.html)
- [Create a CloudWatch alarm based on a metric math expression](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/Create-alarm-on-metric-math-expression.html)
- [Creating a customized CloudWatch dashboard](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/create_dashboard.html)
- [Adding an alarm status widget to a CloudWatch dashboard](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/add_alarm_widget_dashboard.html)
- [Create a symmetric encryption KMS key](https://docs.aws.amazon.com/kms/latest/developerguide/create-symmetric-cmk.html)
- [Change a key policy](https://docs.aws.amazon.com/kms/latest/developerguide/key-policy-modifying.html)
- [Enable automatic key rotation](https://docs.aws.amazon.com/kms/latest/developerguide/rotating-keys-enable.html)
- [Creating an Amazon SNS topic](https://docs.aws.amazon.com/sns/latest/dg/sns-create-topic.html)
- [Creating a subscription to an Amazon SNS topic](https://docs.aws.amazon.com/sns/latest/dg/sns-create-subscribe-endpoint-to-topic.html)
