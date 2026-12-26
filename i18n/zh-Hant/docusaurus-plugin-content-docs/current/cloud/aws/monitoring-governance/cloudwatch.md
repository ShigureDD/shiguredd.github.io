---
sidebar_position: 1
description: 實用的 Amazon CloudWatch 設定，涵蓋 metric、alarm、dashboard 及日誌，包括 log class、保留期、跨帳戶可觀測性、配額、成本控制及 Terraform。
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

CloudWatch 是 AWS 預設傳送 metric 與日誌的地方，所以它是開始觀察工作負載最便宜的起點。這是我使用的設定：
AWS vended metric 加上少量 custom metric、針對症狀（而不是每個成因）發出通知的 alarm、設定了明確保留期的
log group，以及一個能看到其他帳戶的中央監控帳戶。

已於 2026 年 12 月對照官方文件核實。

## 何時使用，何時不用

| 適合使用 CloudWatch 的情況 | 應另找方案（或加入其他工具）的情況 |
| --- | --- |
| 在 AWS 上運行，想要無需 agent 的 vended metric（EC2、ALB、RDS、Lambda、ECS、EKS） | 需要一個橫跨多個雲端及內部部署、介面一致的可觀測性工具 |
| 需要能觸發 SNS、Auto Scaling、EC2 動作或 Systems Manager 的 alarm | 需要保留全解析度的長期（多年）metric 歷史 |
| 想在同一帳戶邊界內取得日誌、metric、trace 及合成檢查 | 需要極高基數的 custom metric（按使用者、按 request ID） |
| 想透過 AWS Organizations 使用 AWS 原生的跨帳戶可觀測性 | 團隊已統一使用其他後端，只需要匯出 AWS 資料 |

CloudWatch 不是二選一：CloudWatch agent 建基於 OpenTelemetry Collector，所以你可以把同一份遙測資料同時傳送到
CloudWatch 及其他 OTLP 後端。

## 架構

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

## Metrics（指標）

### Namespace、dimension 及解析度

- **Namespace** 用來分組 metric（`AWS/EC2`、`AWS/ApplicationELB`）。沒有預設 namespace：每個 custom
  metric 都需要一個。我使用 `App/<service>` 形式的名稱，實際寫成 `App/checkout`。
- **Dimension** 是一組名稱與值，屬於 metric 身份的一部分。一個 metric 最多可有 30 個 dimension。每個獨特的
  dimension 值組合都是一個獨立的 metric，這正是成本的來源。
- **解析度**：AWS 服務預設發佈標準解析度（1 分鐘）。Custom metric 可以是標準解析度或高解析度（1 秒）。

### 保留期安排

CloudWatch 保留 metric 資料 15 個月，並隨時間把資料彙總：

| 資料點週期 | 保留時間 |
| --- | --- |
| 少於 60 秒（高解析度） | 3 小時 |
| 60 秒 | 15 日 |
| 5 分鐘 | 63 日 |
| 1 小時 | 455 日（15 個月） |

較舊的資料會彙總為較粗的週期，所以三星期前的 1 分鐘圖表已不存在，只剩 5 分鐘的檢視。如需更長的原始歷史，請把
metric 串流出去（metric stream 到 Firehose），或在日誌中保留來源資料。

### Custom metric 與 Embedded Metric Format

發佈自訂 metric 有兩種方法：

1. `PutMetricData`：一個請求最多可帶 1,000 個 metric，大小上限為 1 MB（可使用 gzip）。時間戳記最早可為兩星期前，
   最遲可為兩小時後。
2. **Embedded Metric Format（EMF）**：寫入一行帶有 `_aws` metadata 區塊的結構化 JSON 日誌，CloudWatch Logs
   會自動擷取 metric 值。一次寫入就同時得到日誌與 metric，Lambda 也不需要額外的 API 呼叫。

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

`requestId` 應保留為普通欄位（可在 Logs Insights 搜尋），絕不要作為 dimension。EMF 文件警告，高基數 dimension
會為每個獨特值建立一個 metric。

## Alarms（警報）

| Alarm 類型 | 作用 | 我何時使用 |
| --- | --- | --- |
| Static threshold | 在 M 個週期中的 N 個，把統計值與固定值比較 | 飽和度與硬性上限（磁碟、5XX 數量） |
| Anomaly detection | 當 metric 偏離從歷史學習到的範圍時發出警報 | 有每日或每週規律的流量與延遲 |
| Metric math | 對運算式發出警報，例如 error rate = errors / requests | 用比率代替原始數量 |
| Composite | 以 `ALARM()`、`OK()`、`INSUFFICIENT_DATA()` 及 AND、OR、NOT 組合其他 alarm | 只在使用者可見的症狀確實出現時才通知 |
| PromQL alarm | 對 OTLP metric 的 PromQL 查詢發出警報 | 已使用 Prometheus 風格查詢的團隊 |

### 缺失資料處理

每個 metric alarm 都需要明確選擇如何處理缺失資料：

| 設定 | 意思 | 典型用途 |
| --- | --- | --- |
| `missing` | 如果評估範圍內所有資料點都缺失，進入 INSUFFICIENT_DATA（預設） | 大部分 metric |
| `notBreaching` | 把缺失資料點視為正常 | 只在出錯時才發佈的錯誤數量 |
| `breaching` | 把缺失資料點視為異常 | Heartbeat metric：沒有資料代表工作已停止 |
| `ignore` | 保持目前的 alarm 狀態 | 不想來回跳動的稀疏 metric |

### Composite alarm 與抑制

Composite alarm 讓你保留大量**沒有動作**的低層 alarm，只在組合條件成立時才通知。**Actions suppressor** 會在另一個
alarm（例如維護時段 alarm 或上游故障 alarm）處於 ALARM 時，令 composite alarm 靜音。子 alarm 可以是 metric
alarm、PromQL alarm 或其他 composite alarm。

### Anomaly detection

Anomaly detection 適用於 AWS vended metric 及 custom metric，而在監控帳戶中，它可以針對已連結來源帳戶的 metric。
模型最多以兩星期的 metric 資料訓練，所以新 metric 的範圍會較嘈雜；訓練時請排除已知的異常時段（負載測試、事故）。

## Dashboard 與跨帳戶可觀測性

兩個常被混淆的不同功能：

| 功能 | 範圍 | 共享甚麼 | 備註 |
| --- | --- | --- | --- |
| Cross-account observability（Observability Access Manager） | 單一區域內 | Metric、日誌、X-Ray trace、Application Signals、Application Insights、Internet Monitor | 監控帳戶每個區域有一個 sink；來源帳戶建立 link。使用 AWS Organizations 自動加入帳戶 |
| 跨帳戶跨區域 console 與 dashboard | 多個帳戶及區域 | Console 中的 dashboard、alarm 及 metric | 不包括日誌；不能用這方式為另一帳戶或區域的 metric 建立 alarm |

我的預設：每組區域一個監控帳戶（ap-east-1 與 ap-southeast-1 各有一個 sink），所有工作負載帳戶透過 Organizations
連結，dashboard 在監控帳戶建立。監控帳戶中的 metric alarm 可以在 metric query 中設定帳戶 ID 來讀取來源帳戶的
metric（Terraform `metric_query` 區塊中的 `account_id`）。

## CloudWatch Logs

### Log group 與保留期

- 日誌事件在 **log group** 內按 log stream 分組。保留期按 log group 設定。
- **預設保留期是永不過期。** 每個由服務（Lambda、EKS control plane、VPC Flow Logs）建立而沒有明確保留期的 log
  group，都會永久保留資料，並持續產生儲存費用。
- 帳戶層級保留政策（每個區域最多 20 個，可按 log group 名稱前綴匹配）會覆寫 log group 設定，是針對你無法控制的服務所建立日誌的好防護。
- 保留期過後的刪除並非即時；最多可能需要 72 小時。

### Log class：Standard 與 Essentials

Infrequent Access class 已改名為 **Essentials**。API 同時接受 `INFREQUENT_ACCESS` 及 `ESSENTIALS`，而由 2026
年 12 月起，讀取 API 會傳回 `ESSENTIALS`。Terraform provider 文件仍然列出 `STANDARD`、`INFREQUENT_ACCESS` 及
`DELIVERY`。

| | Standard | Essentials（前稱 Infrequent Access） |
| --- | --- | --- |
| 價格差異 | 匯入價格較高 | 匯入價格較低；儲存與 Logs Insights 價格相同 |
| Logs Insights 查詢 | 支援 | 支援（大部分指令） |
| Metric filter、subscription filter | 支援 | 不支援 |
| Live Tail、GetLogEvents、FilterLogEvents | 支援 | 不支援 |
| EMF metric 擷取、Container Insights、Lambda Insights | 支援 | 不支援 |
| 匯出到 S3、KMS 加密、data protection 遮蔽 | 支援 | 支援 |
| 之後更改 class | 不可以，class 在建立時固定 | 不可以 |

另外還有 **Delivery** class，只適用於轉送到 S3 或 Firehose 的 AWS Lambda 日誌，保留期固定為 2 天。經驗法則：只偶爾查詢的審計及除錯日誌用
Essentials；任何需要驅動 metric filter、subscription 或 alarm 的日誌用 Standard。

### Subscription filter

Subscription filter 以接近即時的方式（通常少於三分鐘）把符合條件的事件串流到 Kinesis Data Streams、Firehose、Lambda
或 OTLP HTTPS 端點。每個 log group 最多可有 5 個 subscription filter，每個區域可有一個帳戶層級 subscription
filter。我使用一個帳戶層級 filter 串流到 Firehose，把所有日誌送到 log archive 帳戶，而不是逐個 log group 設定。

### Logs Insights 查詢範例

Logs Insights 按掃描的資料 GB 收費，所以一定要先收窄時間範圍及 log group。它支援 Logs Insights QL、OpenSearch PPL
及 OpenSearch SQL。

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

查詢在 60 分鐘後逾時，結果保留 7 日。

### Live Tail

Live Tail 在你為部署除錯時，把新事件串流到 console 或 CLI。它按 session 分鐘計費（每月有免費額度），每個 session
最多支援 10 個 log group，而且只適用於 Standard class。用完請關閉 session。

```bash
aws logs start-live-tail \
  --region ap-east-1 \
  --log-group-identifiers arn:aws:logs:ap-east-1:111122223333:log-group:/app/checkout \
  --log-event-filter-pattern "ERROR"
```

#### 主控台步驟 {#console-live-tail}

1. 開啟 [CloudWatch console](https://console.aws.amazon.com/cloudwatch/)。在右上角的區域選擇器選擇 **Asia Pacific (Hong Kong)**（ap-east-1）。
2. 在導覽窗格選擇 **Logs**、**Live tail**。
3. 在 **Select log groups** 選取 `/app/checkout`。最多可選取 10 個 log group。
4. 選用步驟。只選取一個 log group 時，可在 **Select log streams** 選取 log stream，或在第二個方塊輸入 stream 名稱前綴。
5. 在 **Add filter patterns** 輸入 `ERROR`。篩選條件區分大小寫。
6. 選擇 **Apply filters**。符合的事件開始出現。計時器顯示 session 已執行的時間，**events/sec** 顯示每秒符合的事件數目。
7. 在事件視窗任何位置點選即可暫停事件流。選擇事件旁的箭頭可展開該事件。
8. 完成後選擇 **Stop**，因為 session 按分鐘計費。

Live Tail 主控台需要 web socket。如網絡封鎖 web socket，請改用上面的 CLI 指令。

### Data protection（遮蔽）

Data protection policy 會偵測電郵、信用卡號碼或 access key 等敏感資料，並在讀取時遮蔽。只有擁有 `logs:Unmask`
的 principal 才能看到原文。遮蔽只適用於設定政策後匯入的事件，不適用於舊資料。政策可以在帳戶層級或按 log group
設定，Standard 及 Essentials 都適用。

## CloudWatch agent 與 OpenTelemetry

CloudWatch agent 建基於 OpenTelemetry Collector，提供三種配置方式：

| 模式 | Metric 落地為 | 計費模式 |
| --- | --- | --- |
| Classic agent config | `CWAgent` namespace 的 custom metric | 按 custom metric |
| Curated OpenTelemetry config（AWS 建議） | 以 PromQL 查詢的 OTLP metric | 按匯入 GB |
| 原生 OpenTelemetry Collector YAML | OTLP metric、日誌及 trace | 按匯入 GB |

OTLP metric 匯入、PromQL 及 Query Studio 均列為在 **ap-east-1 及 ap-southeast-1** 提供。新主機我會先用 curated
OpenTelemetry 模式，因為按 GB 計費比每台主機、每個 dimension 一個 custom metric 更容易預測。

## Container Insights、Application Signals 及 Synthetics

| 功能 | 提供甚麼 | ap-east-1 | ap-southeast-1 |
| --- | --- | --- | --- |
| Container Insights | EKS 及 ECS 的 cluster、node、pod 及 container metric。在 EKS 上安裝 `amazon-cloudwatch-observability` add-on（Enhanced 模式，或 OTel Container Insights） | 未核實 | 未核實 |
| Application Signals | APM：服務地圖、延遲、錯誤、SLO，支援在 EKS、ECS 及 EC2 上運行的 Java、Python、Node.js 及 .NET | 有（除 Canada West 外所有商業區域） | 有 |
| Synthetics canaries | 按排程執行的腳本，探測 URL、API 及使用者流程 | 有（所有商業區域） | 有 |

Application Signals 每個區域可有 250 個 SLO（每個服務 100 個）。Canary 預設每個區域上限為 500 個。

## 費用注意事項

CloudWatch 按用量付費；各區域的現行價格見[定價頁面](https://aws.amazon.com/cloudwatch/pricing/)。我會留意的計費因素：

- **Custom metric** 按每個 metric 每月計費。每個獨特的 dimension 組合都是一個 metric，所以 `UserId` dimension
  可以產生數以千計的 metric。Dimension 要有界（service、operation、status class）。
- **日誌匯入**通常是最大的支出項目。在生產環境停用除錯日誌，在不需要 metric filter 或 subscription 的地方使用
  Essentials class，並記住 vended log 有自己的分級定價。
- **儲存**在永不過期的預設下會無限增長。每個 log group 都要設定保留期，並加入帳戶層級保留政策作為安全網。
- **Logs Insights** 按掃描 GB 計費；每次重新整理都執行查詢的 dashboard 會累積費用。
- **API 呼叫**：`GetMetricData` 一律收費（不包括在免費額度內），這對輪詢 CloudWatch 的第三方工具很重要。
- **免費額度**每月包括少量日誌（5 GB）、10 個 custom metric、10 個 alarm metric、3 個 dashboard 及部分 Live
  Tail 分鐘。

## 配額與限制

已於 2026 年 12 月對照 CloudWatch 及 CloudWatch Logs 配額頁面核實。除非另有標示，大部分都可以透過 Service Quotas 提高。

| 項目 | 限制 |
| --- | --- |
| 每個 metric 的 dimension | 30 |
| `PutMetricData` 請求大小 | 1 MB，最多 1,000 個 metric，每個 metric 最多 150 個值 |
| Metrics Insights alarm | 200（不可調整） |
| PromQL alarm | 15,000 |
| Contributor Insights rule | 100 |
| Synthetics canary | 每個區域 500 個 |
| Application Signals SLO | 每個區域 250 個，每個服務 100 個 |
| 日誌事件大小 | 1,024 KB |
| `PutLogEvents` 批次大小 | 1 MB |
| `PutLogEvents` 速率 | 每個帳戶每個區域每秒 5,000 次交易（可調整） |
| Log group | 每個帳戶每個區域 1,000,000 個（可調整） |
| Metric filter | 每個 log group 100 個 |
| Subscription filter | 每個 log group 5 個，另加每個區域 1 個帳戶層級 filter |
| 帳戶層級保留政策 | 每個區域 20 個 |
| Logs Insights 同時查詢 | 100（Logs Insights QL）、15（OpenSearch PPL 及 SQL） |
| Live Tail | 15 個同時 session（可調整），每個 session 10 個 log group |
| 進行中的匯出工作 | 每個帳戶 1 個 |

## 以 Terraform 逐步設定

僅供說明，適用於 hashicorp/aws provider v6。使用前請先審閱，切勿盲目 apply。

### Provider、KMS key 及 SNS topic

日誌及警報 topic 共用一把 customer managed key。不要用 AWS managed 的 `alias/aws/sns` key 加密警報 topic：它的
policy 不能修改為容許 CloudWatch alarm 使用，因此通知會失敗。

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

#### 主控台步驟 {#console-kms-sns}

1. 開啟 [AWS KMS console](https://console.aws.amazon.com/kms)。在區域選擇器選擇 **Asia Pacific (Hong Kong)**（ap-east-1）。
2. 在導覽窗格選擇 **Customer managed keys**，然後選擇 **Create key**。
3. **Key type** 選擇 **Symmetric**，**Key usage** 選擇 **Encrypt and decrypt**，然後選擇 **Next**。
4. 輸入別名，例如 `observability`，以及描述 `CloudWatch Logs and alert topic encryption`。選擇 **Next**。
5. 選擇管理此金鑰的 IAM 使用者及角色，然後選擇 **Next**。不要加入金鑰使用者（key users）。CloudWatch Logs 及 CloudWatch alarm 的存取權限來自金鑰政策。選擇 **Next**。
6. 檢查設定，然後選擇 **Finish**。
7. 選擇新的別名以開啟金鑰詳情。在 **Key policy** 部分選擇 **Switch to policy view**，再選擇 **Edit**。以下方的 JSON 取代整份政策，其陳述式與上面的 HCL 相同，然後選擇 **Save changes**。
8. 選擇 **Key rotation** 分頁。在 **Automatic key rotation** 部分選擇 **Edit**，將 **Key rotation** 設為 **Enable**，然後選擇 **Save**。
9. 在同一區域開啟 [Amazon SNS console](https://console.aws.amazon.com/sns/home)。選擇 **Topics**，然後選擇 **Create topic**。**Type** 選擇 **Standard**，**Name** 輸入 `ops-alerts`。
10. 展開 **Encryption** 部分並選擇 **Enable encryption**。在 **KMS key** 欄位選擇 `observability` 金鑰。不要保留 **(Default) alias/aws/sns** 金鑰。選擇 **Create topic**。
11. 選擇 **Subscriptions**，然後選擇 **Create subscription**。在 **Topic ARN** 選取 `ops-alerts` topic，**Protocol** 選擇 **Email**，在 **Endpoint** 輸入 `oncall@example.com`，然後選擇 **Create subscription**。
12. 從 SNS 寄到 `oncall@example.com` 的電郵確認訂閱。
13. 如要檢查，金鑰的政策檢視應顯示三個陳述式 ID，**Key rotation** 分頁應顯示已啟用自動輪替，topic 詳情應顯示 `observability` 金鑰。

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

這些資源只應選用一種管理方式。如金鑰或 topic 由 Terraform 管理，下一次 `terraform apply` 會還原在主控台所作的修改。

### 設定保留期及 KMS 的 log group，加上 metric filter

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

#### 主控台步驟 {#console-log-group-metric-filter}

1. 開啟 [CloudWatch console](https://console.aws.amazon.com/cloudwatch/)，區域為 **Asia Pacific (Hong Kong)**（ap-east-1）。在導覽窗格選擇 **Log Management**。
2. 選擇 **Actions**，然後選擇 **Create log group**。名稱輸入 `/app/checkout`。
3. 在同一頁面將保留期設為 30 日，保留 Standard log class，選取 `observability` 金鑰，並啟用刪除保護（欄位標籤 not verified against the current console）。選擇 **Create log group**。
4. 金鑰及 log class 必須在建立時設定。主控台無法為現有 log group 關聯 KMS 金鑰，而 log class 在建立後不能更改。如漏設金鑰，請改為執行 `aws logs associate-kms-key`。
5. 如漏設保留期，選擇該 log group 在 **Retention** 欄的值，例如 **Never Expire**。在 **Retention setting** 將 **Expire events after** 設為 30 日，然後選擇 **Save**。如漏設刪除保護，選取該 log group，然後選擇 **Actions**、**Edit deletion protection**。
6. 選擇 `/app/checkout` log group 名稱。選擇 **Actions**，然後選擇 **Create metric filter**。
7. 在 **Filter pattern** 輸入 `{ $.level = "error" }`。可在 **Test Pattern** 貼上一行 JSON 日誌範例進行測試。選擇 **Next**。
8. Filter 名稱輸入 `checkout-errors`。在 **Metric details** 下，**Metric namespace** 設為 `App/checkout`（第一次需選擇 **Create new**），**Metric name** 設為 `ErrorCount`，**Metric value** 設為 `1`。將預設值設為 `0`（not verified against the current console）。選擇 **Create metric filter**。
9. 如要檢查，log group 的 **Metric filters** 分頁應列出 `checkout-errors`。`ErrorCount` 指標要在第一個符合的事件出現後才會顯示。

### Alarm：static、metric math 及 composite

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

#### 主控台步驟 {#console-alarms}

1. 開啟 [CloudWatch console](https://console.aws.amazon.com/cloudwatch/)，區域為 **Asia Pacific (Hong Kong)**（ap-east-1）。在導覽窗格選擇 **Alarms**、**All alarms**，然後選擇 **Create alarm**。
2. 選擇 **Select Metric**。在 **Custom namespaces** 下開啟 `App/checkout` 命名空間並選取 `ErrorCount`。在 **Graphed metrics** 分頁將 **Statistic** 設為 Sum，**Period** 設為 5 分鐘。選擇 **Select metric**。
3. 在 **Conditions** 下，**Whenever metric is** 選擇大於，並在 **than...** 輸入 `10`。選擇 **Additional configuration**。將 **Datapoints to alarm** 設為 1 out of 1，**Missing data treatment** 設為將缺失資料視為未違反閾值。選擇 **Next**。
4. 在 **Notification** 下選擇 **Remove**，令此警報沒有任何動作。選擇 **Next**。名稱輸入 `checkout-errors-high`，描述輸入 `More than 10 application errors in 5 minutes`。選擇 **Next**，然後選擇 **Create alarm**。
5. 再次選擇 **Create alarm**，然後選擇 **Select Metric**。在搜尋方塊輸入 `app/checkout-alb/0123456789abcdef`，並選取該 load balancer 的 `HTTPCode_Target_5XX_Count` 及 `RequestCount`。
6. 在 **Graphed metrics** 分頁將兩個指標的 **Statistic** 設為 Sum，**Period** 設為 1 分鐘。
7. 選擇 **Add math**，然後選擇 **Start with an empty expression**。輸入 `100 * errors / MAX([errors, requests])`，然後選擇 **Apply**。在 **ID** 欄選擇筆形圖示，把 `HTTPCode_Target_5XX_Count` 及 `RequestCount` 的 ID 分別改為 `errors` 及 `requests`。可選擇把運算式的標籤改為 `5XX rate (%)`。
8. 取消勾選兩個指標，只保留運算式，然後選擇 **Select metric**。
9. **Whenever expression is** 選擇大於，並在 **than...** 輸入 `5`。選擇 **Additional configuration**。將 **Datapoints to alarm** 設為 3 out of 5，**Missing data treatment** 設為將缺失資料視為未違反閾值。選擇 **Next**。
10. 在 **Notification** 下選擇 **Remove**。選擇 **Next**。名稱輸入 `checkout-alb-5xx-rate`，描述輸入 `Target 5XX rate above 5 percent for 3 of 5 minutes`。選擇 **Next**，然後選擇 **Create alarm**。
11. 在 **All alarms** 勾選 `checkout-alb-5xx-rate` 及 `checkout-errors-high`，然後選擇 **Create composite alarm**。
12. 在 **Specify composite alarm conditions** 下，**Conditions** 方塊列出兩個警報，各自使用 `ALARM` 函數並以 `OR` 連接。將 `OR` 改為 `AND`。選擇 **Next**。
13. 在 **Configure actions** 的 **Notification** 下，保留 In alarm 觸發，選擇使用現有 SNS topic，然後選擇 `ops-alerts`。選擇 **Add notification**，將觸發設為 OK，再次選擇 `ops-alerts`。選擇 **Next**。
14. 在 **Add name and description** 下輸入 `checkout-user-impact` 及描述 `Page only when users see errors and the app logs errors`。選擇 **Next**。在 **Preview and create** 下選擇 **Create composite alarm**。
15. AWS 文件中的主控台程序沒有涵蓋 actions suppressor。請在 composite alarm 的動作抑制設定中，將 `maintenance-window` 設為抑制警報，等待期為 120 秒，延長期為 300 秒（not verified against the current console）。`maintenance-window` 警報必須已經存在。
16. 如要檢查，**All alarms** 應列出三個警報。只有 `checkout-user-impact` 設有動作，與 HCL 相同。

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

#### 主控台步驟 {#console-dashboard}

1. 開啟 [CloudWatch console](https://console.aws.amazon.com/cloudwatch/)，區域為 **Asia Pacific (Hong Kong)**（ap-east-1）。Dashboard 是全域資源，但新增的指標 widget 會使用你所選的區域。
2. 在導覽窗格選擇 **Dashboards**，然後選擇 **Create dashboard**。在 **Create new dashboard** 對話方塊輸入 `checkout`，然後選擇 **Create dashboard**。
3. 在 **Add to this dashboard** 對話方塊選擇 **Line**，然後選擇 **Configure**。在 **Add metric graph** 對話方塊搜尋 `app/checkout-alb/0123456789abcdef`，並選取 `RequestCount` 及 `HTTPCode_Target_5XX_Count`。將統計方式設為 Sum，週期設為 1 分鐘。選擇 **Create widget**。
4. 將圖表重新命名為 `ALB requests and target 5XX`。
5. 選擇 **+** 符號，然後選擇 **Alarm status**。勾選 `checkout-user-impact`，然後選擇 **Create widget**。選擇 **Add to dashboard**。
6. 選擇 **Save dashboard**。
7. 如要檢查，`checkout` dashboard 應顯示 ALB 圖表及 `checkout-user-impact` 的警報狀態。

如此 dashboard 由 Terraform 管理，主控台的修改會在下一次 apply 時遺失，因為 Terraform 會重寫整個 `dashboard_body`。

以 AWS CLI 作同樣的保留期更改，適合用來清理服務建立的 log group：

```bash
aws logs put-retention-policy \
  --region ap-east-1 \
  --log-group-name /aws/lambda/checkout-worker \
  --retention-in-days 30
```

#### 主控台步驟 {#console-log-retention}

1. 開啟 [CloudWatch console](https://console.aws.amazon.com/cloudwatch/)，區域為 **Asia Pacific (Hong Kong)**（ap-east-1）。
2. 在導覽窗格選擇 **Logs**、**Log groups**。較新的版面將此頁面標示為 **Log Management**。
3. 找出 `/aws/lambda/checkout-worker`。在其 **Retention** 欄選擇目前的設定，例如 **Never Expire**。
4. 在 **Retention setting** 將 **Expire events after** 設為 30 日，然後選擇 **Save**。
5. 如要檢查，該 log group 的 **Retention** 欄應顯示新的值。

## 入門 alarm 組合

這些是我按每個工作負載的基線調整的起點，不是通用門檻。Metric 名稱是 AWS vended 的名稱；AWS 也為每個服務發佈了自己的建議 alarm。

| 服務 | Metric | 起始條件 | 缺失資料 |
| --- | --- | --- | --- |
| EC2 | `StatusCheckFailed` | Maximum 大於 0 持續 2 分鐘 | `breaching` |
| EC2 | `CPUUtilization` | Average 高於 80% 持續 15 分鐘（波動大的主機用 anomaly detection） | `missing` |
| ALB | `HTTPCode_Target_5XX_Count` / `RequestCount` | 5 分鐘中有 3 分鐘比率高於 5% | `notBreaching` |
| ALB | `HTTPCode_ELB_5XX_Count` | Sum 大於 0 持續 5 分鐘（load balancer 端錯誤） | `notBreaching` |
| ALB | `UnHealthyHostCount` | 每個 target group 的 Maximum 大於 0 持續 5 分鐘 | `missing` |
| ALB | `TargetResponseTime` | p99 高於你的 SLO 持續 10 分鐘 | `notBreaching` |
| RDS | `FreeStorageSpace` | 低於已分配儲存的 10% | `missing` |
| RDS | `FreeableMemory`、`DatabaseConnections` | Anomaly detection 範圍，或接近執行個體類別上限 | `missing` |
| RDS | `ReadLatency`、`WriteLatency` | 高於基線持續 10 分鐘 | `missing` |
| Lambda | `Errors` / `Invocations` | 錯誤率高於 1% 至 5% | `notBreaching` |
| Lambda | `Throttles` | Sum 大於 0 持續 5 分鐘 | `notBreaching` |
| Lambda | `Duration` | p99 高於逾時設定的 80% | `notBreaching` |
| Lambda | `ConcurrentExecutions` | 高於帳戶或 reserved concurrency 的 80% | `notBreaching` |

## 安全最佳實踐

- 以 customer managed KMS key 加密存放應用程式資料的 log group，並只讓應該閱讀日誌的人擁有 `kms:Decrypt`。
- 為可能包含個人資料的 log group 開啟 data protection policy，並只把 `logs:Unmask` 授予 break-glass role。
- 以容許 `cloudwatch.amazonaws.com` 的 customer managed key 加密 SNS 警報 topic，並只容許 CloudWatch 及你的帳戶發佈到它。
- 使用 cross-account observability，而不是把 IAM user 或 role 共享到工作負載帳戶。
- 為存放審計證據的 log group 開啟 deletion protection，並把副本送到 log archive 帳戶。

## 監控與疑難排解

| 症狀 | 檢查 |
| --- | --- |
| Alarm 一直停留在 INSUFFICIENT_DATA | Metric 名稱、namespace 及 dimension 必須完全一致；週期不能短於發佈間隔 |
| 稀疏錯誤從不觸發 alarm | `treat_missing_data` 為 `missing`，而 metric 只在出錯時存在；改用 `notBreaching`，並在 metric filter 設定 `default_value` |
| Metric filter 沒有產生資料 | Filter pattern 語法、log group class（Essentials 沒有 metric filter），以及事件是否在建立 filter 之後才到達 |
| Lambda function 缺少日誌 | Execution role 需要 `logs:CreateLogStream` 及 `logs:PutLogEvents`；檢查 function 的 logging config 是否指定了自訂 log group |
| Logs Insights 查詢緩慢或昂貴 | 收窄時間範圍及 log group、盡早過濾，並考慮在 Standard class group 使用 field index |
| 監控帳戶看不到某個來源帳戶 | 該區域存在 link、sink policy 容許該帳戶或 organization，並已選擇相關資源類型 |

## 常見陷阱

| 陷阱 | 解決方法 |
| --- | --- |
| 服務建立的 log group 永久保留資料 | 在 IaC 設定保留期，並加入帳戶層級保留政策 |
| 以 request ID 或 user ID 作為 metric dimension | 把高基數值保留為日誌欄位；以 Logs Insights 查詢 |
| 選了 Essentials class，之後才需要 metric filter | Class 不能更改；建立新的 Standard log group 並把寫入端遷移過去 |
| 每個低層 alarm 都通知 on-call | 成因 alarm 不設動作，只以 composite 症狀 alarm 通知 |
| 期望取得上個月的 1 分鐘資料 | 按保留期彙總規劃，或在其他地方保留原始資料 |
| 以為跨區域 dashboard 包括日誌 | 跨帳戶跨區域 dashboard 涵蓋 metric 及 alarm，不包括日誌 |
| 第三方工具輪詢 `GetMetricData` | 它一律收費；匯出請優先使用 metric stream |
| 警報 topic 以 `alias/aws/sns` 加密 | Alarm 不能使用該 key；改用容許 CloudWatch 的 customer managed key |

## 生產環境檢查清單

- [ ] 每個 log group 都有明確保留期，另有帳戶層級保留政策。
- [ ] 刻意選擇 log class：需要 metric filter 或 subscription 的地方用 Standard。
- [ ] 敏感 log group 使用 customer managed KMS key 及 data protection policy。
- [ ] Custom metric 的 dimension 有界並經過檢視。
- [ ] 每個 alarm 都有明確的缺失資料設定，描述中附有 runbook 連結。
- [ ] On-call 只由 composite 或症狀 alarm 通知。
- [ ] SNS 警報 topic 已加密，subscription 已確認。
- [ ] ap-east-1 及 ap-southeast-1 的每個工作負載帳戶都有 cross-account observability link。
- [ ] 日誌已複製到 log archive 帳戶（帳戶層級 subscription filter 或匯出）。
- [ ] 大規模推出前已檢視 log group、alarm 及 canary 的配額。

相關頁面：API 審計日誌見 [AWS CloudTrail](/docs/cloud/aws/monitoring-governance/cloudtrail)，AWS Config 及 Security Hub
見 [AWS 上的審計與合規](/docs/cloud/aws/monitoring-governance/audit-compliance)。

## 參考資料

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
