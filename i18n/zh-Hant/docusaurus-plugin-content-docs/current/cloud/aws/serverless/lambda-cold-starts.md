---
sidebar_position: 2
description: 解析 AWS Lambda 冷啟動的成因與量測方式，並透過初始化調校、SnapStart、佈建並行（Provisioned Concurrency）及定時預熱 Ping 來減少或消除冷啟動，附 Terraform 與 Go 範例。
author: ShigureDD
tags:
  - AWS
  - Lambda
  - Performance
  - Terraform
  - Go
keywords:
  - Lambda cold start
  - provisioned concurrency
  - SnapStart
  - keep warm
  - EventBridge Scheduler
  - Init Duration
last_update:
  date: 2026/12/18 GMT+8
  author: ShigureDD
---

# 預防 AWS Lambda 冷啟動

Lambda 函式並不會「休眠」。當一段時間沒有請求進來，Lambda 會回收閒置的執行環境，下一個請求就必須從頭建立新的環境。這段額外的準備時間就是**冷啟動（Cold Start）**。

AWS 並沒有公開閒置環境會保留多久。官方文件只說 Lambda 會保留環境「一段時間」，並形容這段時間是「非確定性」的。實務上常見閒置環境在大約 5 至 15 分鐘後消失，但這是**實務上常見的觀察，並非 AWS 官方文件所記載**，因此不要依賴這個數字做設計。

本文延續 [使用 Terraform 建置 Go + AWS Lambda + API Gateway](/docs/cloud/aws/serverless/lambda-go-api-gateway-terraform)，沿用同一套技術棧：在 `provided.al2023` 上執行的 Go 執行檔、API Gateway HTTP API，以及 Terraform。範例使用函式名稱 `my-api`、帳號 ID `123456789012`，以及區域 `ap-east-1`（香港）。除特別註明外，內容同樣適用於 `ap-southeast-1`（新加坡）。

## 1. 執行環境的生命週期

每個執行環境都會經歷三個階段：

- **INIT**：Lambda 啟動擴充功能（Extensions）、啟動執行時期，並執行函式的初始化程式碼（Handler 以外的所有程式碼）。隨需（On-demand）函式的這個階段上限為 10 秒；若超過，Lambda 會在第一次調用時以函式設定的逾時時間重試初始化。
- **INVOKE**：Lambda 呼叫你的 Handler。溫熱（Warm）的環境會跳過 INIT，直接進入此階段。
- **SHUTDOWN**：Lambda 停止執行時期與擴充功能，並移除環境。

```mermaid
flowchart LR
    Req[Request] --> Warm{Free warm environment?}
    Warm -->|Yes| Invoke[INVOKE: run handler]
    Warm -->|No| Init[INIT: extensions, runtime, init code]
    Init --> Invoke
    Invoke --> Idle[Idle, kept for an undocumented period]
    Idle -->|Next request| Invoke
    Idle -->|Reclaimed| Shutdown[SHUTDOWN]
```

以下兩個細節是後續所有內容的基礎：

- **一個環境同一時間只處理一個請求。** 如果十個請求同時抵達，而只有一個溫熱環境，其餘九個請求都會建立新環境並承受冷啟動。
- **即使持續忙碌，環境也會被回收。** Lambda 每隔數小時就會終止執行環境，即使函式一直被持續調用也一樣，因此在隨需容量上，部分冷啟動無法避免。

AWS 表示冷啟動通常佔調用次數不到 1%，耗時從不到 100 毫秒到超過 1 秒不等。在低流量的開發、測試與內部 API 上會明顯得多，而這正是大家最常抱怨的地方。

## 2. 先量測，再修正

每次調用都會在 CloudWatch Logs 寫入一行 `REPORT`。冷啟動的調用會多出一個 `Init Duration` 欄位：

```text
REPORT RequestId: 3f5c...  Duration: 12.41 ms  Billed Duration: 98 ms  Memory Size: 256 MB  Max Memory Used: 41 MB  Init Duration: 85.10 ms
```

以下 CloudWatch Logs Insights 查詢會按小時統計冷啟動次數。`count(@initDuration)` 只會計算包含該欄位的紀錄，因此得到的就是冷啟動調用的數量：

```text
filter @type = "REPORT"
| stats count(*) as invocations,
        count(@initDuration) as coldStarts,
        pct(@initDuration, 50) as p50InitMs,
        pct(@initDuration, 99) as p99InitMs
  by bin(1h)
```

### 主控台步驟 {#console-run-logs-insights}

1. 在 https://console.aws.amazon.com/cloudwatch/ 開啟 CloudWatch 主控台，並在區域選擇器中選擇 **Asia Pacific (Hong Kong)**（`ap-east-1`）。
2. 在導覽窗格中選擇 **Logs**（日誌），再選擇 **Logs Insights**。
3. 在日誌群組選擇器中選擇 `/aws/lambda/my-api`。
4. 在查詢編輯器上方選擇時間範圍。請至少選擇 1 天，以涵蓋離峰時段。
5. 保持查詢語言為 **Logs Insights QL**，把上面的查詢貼到編輯器，然後選擇 **Run query**（執行查詢）。
6. 檢查結果表格。每一列代表一小時；在流量較高的函式上，`coldStarts` 應遠低於 `invocations`。

注意事項：

- 佈建並行的環境會預先初始化，因此其調用不會帶有 `Init Duration`。若使用 JSON 日誌格式且日誌層級至少為 `INFO`，Lambda 會在 `platform.initReport` 事件中記錄初始化時間。
- 若需要逐一請求的視角，可開啟 AWS X-Ray 主動追蹤。佈建並行的官方文件也建議以 X-Ray 量測 Lambda 擴展時的冷啟動。
- 也要在用戶端量測端到端延遲。第一個請求變慢，也可能來自 DNS、TLS，或函式延遲建立的資料庫連線。

## 3. 讓每次冷啟動更便宜

以下調整對所有函式都有幫助，而且不需額外費用。

**昂貴的工作只做一次，放在 Handler 之外。** `init()` 或套件層級的程式碼會在 INIT 期間執行，並被每次溫熱調用重複使用。AWS 建議在這裡初始化 SDK 用戶端與資料庫連線。

```go
package main

import (
	"context"
	"log"

	"github.com/aws/aws-lambda-go/lambda"
	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/service/secretsmanager"
)

var sm *secretsmanager.Client

func init() {
	// Runs once per execution environment, during INIT.
	cfg, err := config.LoadDefaultConfig(context.Background())
	if err != nil {
		log.Fatalf("load AWS config: %v", err)
	}
	sm = secretsmanager.NewFromConfig(cfg)
	// Also a good place to read secrets once and open a DB pool.
}

func handler(ctx context.Context) (string, error) {
	// Reuse sm here. Do not create clients per request.
	return "ok", nil
}

func main() {
	lambda.Start(handler)
}
```

**給函式更多記憶體。** Lambda 依記憶體比例分配 CPU（1,769 MB 等於一個 vCPU，範圍為 128 MB 至 10,240 MB）。TLS 交握、JSON 解析等 INIT 工作，在 512 MB 下往往比 128 MB 快上不少，較短的執行時間也能抵銷部分較高的每毫秒單價。請用你自己的程式碼實測。

**保持部署套件精簡，並考慮 arm64。** 相依套件越少，需要載入的東西就越少。Go 本身已編譯為單一靜態執行檔 `bootstrap`，在 OS-only runtime 上執行，是冷啟動最快的組合之一。arm64（Graviton）的性價比更好，且在大多數區域都可使用；請到 [Lambda 定價頁面](https://aws.amazon.com/lambda/pricing/) 的 Arm 分頁確認你所在的區域。

```bash
GOOS=linux GOARCH=arm64 CGO_ENABLED=0 go build -tags lambda.norpc -o bootstrap .
```

**INIT 階段是要計費的。** 自 2025 年 8 月 1 日起，使用託管執行時期並以 ZIP 套件部署的隨需函式，其 INIT 階段開始計費，與早已計費的自訂執行時期（`provided.*`）、容器映像及佈建並行一致。INIT 太慢，現在不只影響延遲，也會增加成本。

## 4. SnapStart

SnapStart 會在你發佈版本時為已初始化的環境建立快照，之後直接從快照還原，而不必重新執行 INIT。

- **ZIP 套件**：支援 Java 11+、Python 3.12+ 與 .NET 8+ 託管執行時期。其他託管執行時期及 `provided.al2023` 等 OS-only runtime 均不支援，因此以 ZIP 部署的 Go 函式無法使用。
- **容器映像**：自 2026 年 9 月 2 日起，SnapStart 也支援容器映像函式。`provided.al2023`、Node.js、Ruby 的 Lambda 基礎映像以及自訂基礎映像，需要在 Dockerfile 加上標籤 `com.amazonaws.lambda.feature.snapstart="Allow"` 或實作執行時期 Hook，否則發佈會失敗。
- **區域**：除亞太區域（紐西蘭）與亞太區域（台北）以外的所有商業區域，因此 `ap-east-1` 與 `ap-southeast-1` 都可使用。
- **限制**：只能用於已發佈的版本與別名（Alias），不能用於 `$LATEST`，且不能與佈建並行、Amazon EFS 或超過 512 MB 的暫存儲存空間同時使用。
- **定價**：Java 託管執行時期不另收費。其他執行時期需支付每個已發佈版本的快取費用及還原費用。容器映像函式的費用請參考定價頁面。

快照也會帶來新的問題。INIT 期間產生的任何東西，例如亂數種子、唯一 ID 或臨時憑證，都會被所有從同一快照還原的環境共用，而且網絡連線在還原後不保證仍然有效。對於本來就能在數十毫秒內啟動的 Go 執行檔而言，SnapStart 很少值得這些額外的工夫。

## 5. 佈建並行（Provisioned Concurrency）

佈建並行會維持固定數量已初始化、隨時可用的環境，落在這些環境上的請求永遠不會經歷 INIT。當你需要可預期的啟動時間時，這是 AWS 建議的做法。

容易踩到的規則：

- 只能設定在**已發佈的版本或別名**上，不能設定在 `$LATEST`。
- **呼叫端必須調用該別名。** 如果 API Gateway 仍然呼叫未加限定詞的函式，流量會走到隨需環境，佈建的環境則閒置在一旁，你卻照樣付費。
- 只要有設定，佈建的環境每小時都要計費，包括其 INIT，即使從未處理任何請求。AWS 指出，與隨需相比，使用率大約達到 60% 以上時才划算。

### Terraform：版本、別名與佈建並行

```hcl
resource "aws_lambda_function" "api" {
  function_name    = "my-api"
  role             = aws_iam_role.lambda.arn
  runtime          = "provided.al2023"
  handler          = "bootstrap"
  architectures    = ["arm64"]
  filename         = data.archive_file.lambda_zip.output_path
  source_code_hash = data.archive_file.lambda_zip.output_base64sha256
  memory_size      = 512
  timeout          = 10
  publish          = true # every code change publishes a new version
}

resource "aws_lambda_alias" "live" {
  name             = "live"
  function_name    = aws_lambda_function.api.function_name
  function_version = aws_lambda_function.api.version
}

variable "provisioned_concurrency" {
  description = "Provisioned environments on the live alias. 0 disables it (for example in UAT)."
  type        = number
  default     = 0
}

resource "aws_lambda_provisioned_concurrency_config" "live" {
  count                             = var.provisioned_concurrency > 0 ? 1 : 0
  function_name                     = aws_lambda_function.api.function_name
  qualifier                         = aws_lambda_alias.live.name
  provisioned_concurrent_executions = var.provisioned_concurrency
}
```

#### 主控台步驟 {#console-provisioned-concurrency}

1. 在 https://console.aws.amazon.com/lambda/ 開啟 Lambda 主控台，並在區域選擇器中選擇 **Asia Pacific (Hong Kong)**（`ap-east-1`）。
2. 選擇 **Functions**（函式），再選擇 `my-api`。
3. 發佈版本。選擇 **Actions**（動作），再選擇 **Publish new version**。可選擇填寫 **Description**（描述），然後選擇 **Publish**。新的版本號碼會出現在 **Versions** 分頁。
4. 建立別名。在 **Aliases** 分頁選擇 **Create alias**。**Name** 輸入 `live`，**Version** 選擇剛發佈的版本，然後選擇 **Save**。
5. 加入佈建並行。選擇 **Configuration** 分頁，再選擇 **Concurrency**。在 **Provisioned concurrency configurations** 下選擇 **Add configuration**。
6. **Qualifier type** 選擇 **Alias**，再選擇 `live`。**Provisioned concurrency** 輸入 `1`，然後選擇 **Save**。
7. 等待新設定的狀態顯示為 **Ready**（未與目前主控台核對）。配置需要一些時間，不會即時完成。

只在 Terraform 未管理的函式上使用主控台。Terraform 不會察覺主控台所做的變更，下一次 `terraform apply` 可能把 `live` 改為指向它自己的版本，或因別名已存在而失敗。

### 陷阱：所有觸發來源都要指向別名

```hcl
resource "aws_apigatewayv2_integration" "lambda" {
  api_id                 = aws_apigatewayv2_api.http.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_alias.live.invoke_arn # not aws_lambda_function.api.invoke_arn
  payload_format_version = "2.0"
}

resource "aws_lambda_permission" "apigw" {
  statement_id  = "AllowAPIGatewayInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.api.function_name
  qualifier     = aws_lambda_alias.live.name # permission must cover the alias
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.http.execution_arn}/*/*"
}
```

EventBridge 目標、Scheduler 目標及其他任何觸發來源也一樣：使用別名的 ARN，並在 `aws_lambda_permission` 中把別名設為 `qualifier`。

#### 主控台步驟 {#console-point-trigger-at-alias}

1. 在 https://console.aws.amazon.com/apigateway 開啟 API Gateway 主控台，並在區域選擇器中選擇 **Asia Pacific (Hong Kong)**（`ap-east-1`）。
2. 選擇該 HTTP API，再於導覽窗格中選擇 **Integrations**（整合）。
3. 選擇 **Manage integrations**，選取 Lambda 整合，然後選擇 **Edit**（未與目前主控台核對）。
4. 在 **Lambda function** 欄位輸入別名 ARN `arn:aws:lambda:ap-east-1:123456789012:function:my-api:live`（未與目前主控台核對），然後選擇 **Save**。
5. 如果 Stage 沒有自動部署，請部署 API，讓變更生效。
6. 檢查權限。在 Lambda 主控台開啟 `my-api`，於 **Aliases** 分頁選擇 `live` 別名，再選擇 **Configuration** 與 **Permissions**。在 **Resource-based policy statements** 下，確認有一條允許 `apigateway.amazonaws.com` 的陳述式（以別名為單位的檢視畫面未與目前主控台核對）。若沒有，請以 `aws lambda add-permission --qualifier live` 或上面的 `aws_lambda_permission` 資源加入。

Scheduler 目標同樣要在選擇目標的步驟中選擇別名，做法見[預熱排程的主控台步驟](#console-create-keep-warm-schedule)。

### 依上班時間排程擴展

如果只有上班時間的流量才重要，可以讓 Application Auto Scaling 在早上提高佈建並行，晚上降到零。請以此**取代**上面針對同一別名的固定 `aws_lambda_provisioned_concurrency_config`，否則 Terraform 與 Auto Scaling 會互相搶著改數值。

```hcl
resource "aws_appautoscaling_target" "live" {
  service_namespace  = "lambda"
  resource_id        = "function:${aws_lambda_function.api.function_name}:${aws_lambda_alias.live.name}"
  scalable_dimension = "lambda:function:ProvisionedConcurrency"
  min_capacity       = 0
  max_capacity       = 5
}

resource "aws_appautoscaling_scheduled_action" "office_hours_on" {
  name               = "my-api-pc-on"
  service_namespace  = aws_appautoscaling_target.live.service_namespace
  resource_id        = aws_appautoscaling_target.live.resource_id
  scalable_dimension = aws_appautoscaling_target.live.scalable_dimension
  schedule           = "cron(0 8 ? * MON-FRI *)"
  timezone           = "Asia/Hong_Kong"

  scalable_target_action {
    min_capacity = 2
    max_capacity = 5
  }
}

resource "aws_appautoscaling_scheduled_action" "office_hours_off" {
  name               = "my-api-pc-off"
  service_namespace  = aws_appautoscaling_target.live.service_namespace
  resource_id        = aws_appautoscaling_target.live.resource_id
  scalable_dimension = aws_appautoscaling_target.live.scalable_dimension
  schedule           = "cron(0 20 ? * MON-FRI *)"
  timezone           = "Asia/Hong_Kong"

  scalable_target_action {
    min_capacity = 0
    max_capacity = 0
  }
}
```

主控台沒有為 Lambda 的 Application Auto Scaling 排程動作提供設定頁面，因此請以 Terraform、AWS CLI 或 SDK 管理（未與目前主控台核對）。

對於突發型流量，另一個選擇是以 `LambdaProvisionedConcurrencyUtilization` 進行目標追蹤（Target Tracking）擴展。

### 需要觀察的指標

| 指標 | 代表意義 |
| --- | --- |
| `ProvisionedConcurrencyInvocations` | 由佈建環境處理的請求數。若為零，代表觸發來源沒有呼叫別名。 |
| `ProvisionedConcurrencySpilloverInvocations` | 溢出到隨需環境（可能遇到冷啟動）的請求數。若經常大於零，請調高數值。 |
| `ProvisionedConcurrencyUtilization` | 佈建環境的使用比例，以別名或版本為單位。閒置時不會發出，因此告警可能顯示 `INSUFFICIENT_DATA`。 |
| `ConcurrentExecutions` | 尖峰並行數，用來決定佈建數量（AWS 建議預留約 10% 的餘裕）。 |

## 6. 定時預熱 Ping

較便宜但屬盡力而為（Best Effort）的做法，是定時調用函式，讓一個環境很少閒置到被回收。這適用於 UAT 與低流量的內部工具，但並不是保證。

### Terraform：EventBridge Scheduler

AWS 建議使用 EventBridge Scheduler，而不是 EventBridge 排程規則；後者在主控台中已標示為「Scheduled rule (legacy)」。Scheduler 透過 IAM 角色調用目標，因此不需要 `aws_lambda_permission`。由於模組通常由多個環境共用，請把排程設定開放為變數。

```hcl
variable "keep_alive_schedule" {
  description = "Scheduler expression for the warm-up ping, or null to disable it."
  type        = string
  default     = "rate(5 minutes)"
}

resource "aws_iam_role" "keep_warm" {
  count = var.keep_alive_schedule == null ? 0 : 1
  name  = "my-api-keep-warm"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "scheduler.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy" "keep_warm" {
  count = var.keep_alive_schedule == null ? 0 : 1
  name  = "invoke-my-api"
  role  = aws_iam_role.keep_warm[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = "lambda:InvokeFunction"
      Resource = aws_lambda_alias.live.arn
    }]
  })
}

resource "aws_scheduler_schedule" "keep_warm" {
  count                        = var.keep_alive_schedule == null ? 0 : 1
  name                         = "my-api-keep-warm"
  schedule_expression          = var.keep_alive_schedule
  schedule_expression_timezone = "Asia/Hong_Kong"

  flexible_time_window {
    mode = "OFF"
  }

  target {
    arn      = aws_lambda_alias.live.arn
    role_arn = aws_iam_role.keep_warm[0].arn
    input    = jsonencode({ warmup = true })

    retry_policy {
      maximum_event_age_in_seconds = 60 # a late ping is useless
      maximum_retry_attempts       = 0
    }
  }
}
```

#### 主控台步驟 {#console-create-keep-warm-schedule}

1. 在 https://console.aws.amazon.com/events/ 開啟 Amazon EventBridge 主控台，並在區域選擇器中選擇 **Asia Pacific (Hong Kong)**（`ap-east-1`）。
2. 在導覽窗格的 **Scheduler** 下選擇 **Schedules**，再選擇 **Create schedule**。
3. **Schedule name** 輸入 `my-api-keep-warm`。
4. 在 **Schedule pattern** 下選擇 **Recurring schedule**，再選擇 **Rate-based schedule**。輸入 `5` 並選擇 **minutes**。時區設為 `Asia/Hong_Kong`。
5. 把 **Flexible time window** 設為 **Off**，然後選擇 **Next**。
6. 目標選擇 **AWS Lambda Invoke**。Lambda 函式選擇 `my-api`，並選取 `live` 別名（未與目前主控台核對）。Payload 輸入 `{"warmup": true}`，然後選擇 **Next**。
7. 在設定頁面的 **Retry policy** 下，把 **Maximum age of event** 設為 1 分鐘，並關閉 **Retry**。
8. 在 **Permissions** 下選擇 **Create new role for this schedule**。選擇 **Next**，檢查設定後選擇 **Create schedule**。
9. 確認排程狀態為 **Enabled**。10 分鐘後，`my-api` 的 `Invocations` 指標應出現新的資料點。

主控台會自行為新角色命名，而且這個排程不在 Terraform 狀態中。每個環境只採用一種做法，否則 `terraform apply` 會因 `my-api-keep-warm` 已存在而失敗。

如果你已經在使用 EventBridge 規則，舊版做法需要三個資源。請注意權限上的 `qualifier`：

```hcl
resource "aws_cloudwatch_event_rule" "keep_warm" {
  name                = "my-api-keep-warm"
  schedule_expression = "rate(5 minutes)"
}

resource "aws_cloudwatch_event_target" "keep_warm" {
  rule  = aws_cloudwatch_event_rule.keep_warm.name
  arn   = aws_lambda_alias.live.arn
  input = jsonencode({ warmup = true })
}

resource "aws_lambda_permission" "keep_warm" {
  statement_id  = "AllowEventBridgeKeepWarm"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.api.function_name
  qualifier     = aws_lambda_alias.live.name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.keep_warm.arn
}
```

### Go：提前攔截預熱事件

API Gateway 後端的 Gin API 通常透過 [aws-lambda-go-api-proxy](https://github.com/awslabs/aws-lambda-go-api-proxy) 執行。排程事件並不是 HTTP 請求，因此要先檢查它，並在進入路由之前直接回傳：

```go
package main

import (
	"context"
	"encoding/json"
	"net/http"

	"github.com/aws/aws-lambda-go/events"
	"github.com/aws/aws-lambda-go/lambda"
	ginadapter "github.com/awslabs/aws-lambda-go-api-proxy/gin"
	"github.com/gin-gonic/gin"
)

var adapter *ginadapter.GinLambdaV2

type warmupEvent struct {
	Warmup bool `json:"warmup"`
}

func init() {
	r := gin.New()
	r.Use(gin.Recovery())

	// Health route sits outside the origin-verify and auth middleware.
	r.GET("/health", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"status": "ok"})
	})

	// originVerify, requireAuth and listOrders are defined elsewhere.
	api := r.Group("/", originVerify(), requireAuth())
	api.GET("/orders", listOrders)

	adapter = ginadapter.NewV2(r)
}

func handler(ctx context.Context, raw json.RawMessage) (events.APIGatewayV2HTTPResponse, error) {
	var w warmupEvent
	if err := json.Unmarshal(raw, &w); err == nil && w.Warmup {
		return events.APIGatewayV2HTTPResponse{StatusCode: http.StatusOK, Body: "warm"}, nil
	}

	var req events.APIGatewayV2HTTPRequest
	if err := json.Unmarshal(raw, &req); err != nil {
		return events.APIGatewayV2HTTPResponse{StatusCode: http.StatusBadRequest}, nil
	}
	return adapter.ProxyWithContext(ctx, req)
}

func main() {
	lambda.Start(handler)
}
```

另一種做法是把一個最精簡的 API Gateway v2 `GET /health` 事件設為排程輸入，讓請求原封不動地經過路由。無論採用哪種方式，都要確保健康檢查路徑不受 Origin Verify 標頭與驗證 Middleware 限制，否則每次 Ping 都會回傳 403，而你完全不會察覺。

### 限制

- **它只能讓一個環境保持溫熱，而不是 N 個。** 一波並行請求仍會建立新環境，每個都要經歷冷啟動。
- **Lambda 隨時可能回收這個溫熱環境**，包括每隔數小時的定期回收，因此使用者偶爾仍會碰到 INIT。
- **不連資料庫的健康檢查只會讓 Lambda 保持溫熱。** 如果慢的是第一次資料庫連線或已逾時的連線池連線，請新增一個在連線池上執行 `SELECT 1` 的路由，改為 Ping 它。
- **間隔只是估計值。** 由於閒置保留時間沒有公開，5 分鐘是常見的安全選擇；10 分鐘以上會留下空窗。
- **成本極低。** 每 5 分鐘一次的 Ping，每月約 8,640 次短暫調用。

### 驗證是否生效

以相同的 Payload 手動調用別名：

```bash
echo '{"warmup": true}' > ping.json
aws lambda invoke \
  --function-name my-api \
  --qualifier live \
  --cli-binary-format raw-in-base64-out \
  --payload file://ping.json \
  --region ap-east-1 \
  response.json
cat response.json
```

AWS CLI v2 需要加上 `--cli-binary-format raw-in-base64-out` 才能傳送原始 JSON。接著到 CloudWatch 檢查：

- 函式的 `Invocations` 指標，在 5 分鐘排程下應約為每小時 12 次。
- Scheduler 請看 `AWS/Scheduler` 的指標，例如 `InvocationAttemptCount` 與 `TargetErrorCount`。舊版規則請看 `AWS/Events` 的 `Invocations` 與 `FailedInvocations`，失敗次數應維持為零。
- 第 2 節的 Logs Insights 查詢，應顯示離峰時段的冷啟動次數下降。

#### 主控台步驟 {#console-invoke-alias}

1. 在 https://console.aws.amazon.com/lambda/ 開啟 Lambda 主控台，選擇 **Asia Pacific (Hong Kong)**（`ap-east-1`），再選擇 `my-api`。
2. 在 **Aliases** 分頁選擇 `live`，讓測試針對別名而不是 `$LATEST` 執行（未與目前主控台核對）。
3. 選擇 **Test** 分頁，再選擇 **Create new event**。**Event name** 輸入 `warmup`，**Event JSON** 輸入 `{"warmup": true}`，然後選擇 **Save**。
4. 選擇 **Test**。確認執行成功，且回應包含 `"body": "warm"`。
5. 開啟 **Monitor** 分頁，確認 `Invocations` 出現這次調用。

## 7. 關於 VPC 函式

過去連接 VPC 的函式在每次冷啟動時都要建立網絡介面。自 2019 年起，Lambda 改用共用的 Hyperplane ENI，於建立函式或變更 VPC 設定時建立，因此位於 VPC 內不再為每次冷啟動增加 ENI 延遲。香港與新加坡區域已於 2019 年 11 月完成此項變更。

VPC 仍有一個特有行為：如果函式 14 天沒有被調用，Lambda 會回收其 Hyperplane ENI，並將函式標記為 `Inactive`。下一次調用會失敗，函式會轉為 `Pending`，直到 ENI 重新建立。任何定期 Ping 都能避免這種情況，但這是 14 天尺度的問題，而不是幾分鐘尺度的問題，單憑這一點並不構成每 5 分鐘 Ping 一次的理由。

## 8. 其他選項

- **Lambda Managed Instances**（於 re:Invent 2025 發表）透過容量提供者（Capacity Provider），在你帳號內的 EC2 執行個體上執行 Lambda 函式。環境會預先佈建，且每個環境可同時處理多個請求，因此沒有逐請求的冷啟動；但它會縮減到設定的最小值而非零，費用為 EC2 加上管理費。它推出時只在少數區域提供；規劃前請先在 AWS Capabilities by Region 確認 `ap-east-1` 與 `ap-southeast-1` 是否可用。
- **Amazon ECS on AWS Fargate** 會讓容器持續執行。Gin API 可以原樣在上面執行（不需要 Proxy 轉接器）。你會失去縮減至零的能力，並需全天候為工作（Task）付費，但不會有逐請求的冷啟動。

## 9. 如何選擇

| 做法 | 能消除冷啟動嗎？ | 計費模式 | 適用情境 |
| --- | --- | --- | --- |
| 初始化調校、記憶體、arm64 | 不能，但能縮短 | 免費或很少 | 所有函式 |
| 定時預熱 Ping | 大致可以，限一個環境 | 幾乎可忽略 | UAT、低流量內部 API |
| SnapStart | 以還原縮短 INIT | Java 免費，其他需快取與還原費用 | INIT 較慢的 Java、Python、.NET |
| 佈建並行 | 可以，上限為設定數量 | 依設定時數計費，另加用量 | 有延遲目標的正式環境 API |
| 排程式佈建並行 | 可以，限排程時段 | 擴展期間按小時計費 | 只在上班時間使用的工作負載 |
| Lambda Managed Instances | 可以 | EC2 加管理費 | 穩定高流量（視區域是否提供） |
| ECS on Fargate | 可以 | 依執行中的工作計費 | 需常駐的服務 |

## 10. 案例：一個內部 Go API

以下是來自實際檢視的匿名範例：

- **架構**：在 `provided.al2023`、`x86_64`、256 MB 上執行的 Go（Gin）API，連接 `ap-east-1` 的 VPC，前方為 CloudFront 與 API Gateway HTTP API。有一條 EventBridge 規則每 10 分鐘 Ping 它一次。
- **證據**：24 小時內，該規則記錄了 144 次調用且沒有任何 `FailedInvocations`，代表 Ping 本身運作正常。
- **問題**：使用者仍反映在閒置一段時間後，第一個請求很慢。面對沒有公開的閒置保留時間，10 分鐘的間隔會留下空窗；Ping 永遠只能預熱一個環境；而且密鑰與資料庫連線是在 Handler 內首次使用時才載入，所以即使環境是溫熱的，第一個真正的請求仍要付出這些成本。

建議：

1. **正式環境**：在 `live` 別名上設定 1 個佈建並行，讓 API Gateway 及其他所有觸發來源都指向該別名，並監控溢出量。
2. **UAT**：保留 Ping，但改用 EventBridge Scheduler，以 `keep_alive_schedule` 變數設定為 `rate(5 minutes)`；正式環境啟用佈建並行後，即可移除該環境的 Ping。
3. **程式碼**：把密鑰載入與資料庫連線池建立移到 `init()`；如果慢的是資料庫，就提供一個執行 `SELECT 1` 的健康檢查路由。
4. **規格**：測試 512 MB 與 arm64。更多 CPU 能縮短 INIT，而較短的執行時間可能讓整體成本接近持平。

## 11. 檢查清單

- [ ] 在做任何變更之前，先用 Logs Insights 查詢量測冷啟動。
- [ ] 把 SDK 用戶端、密鑰與連線池移出 Handler。
- [ ] 嘗試更多記憶體與 arm64，比較 `Init Duration` 與成本。
- [ ] 對延遲敏感的正式環境路徑，在別名上加入佈建並行。
- [ ] 讓 API Gateway、Scheduler 與 EventBridge 目標指向別名，並在權限上設定 `qualifier`。
- [ ] 觀察 `ProvisionedConcurrencySpilloverInvocations` 與使用率。
- [ ] 非正式環境使用每 5 分鐘一次的 EventBridge Scheduler Ping，並可依環境調整。
- [ ] 讓健康檢查路由不受 Origin Verify 與驗證 Middleware 限制。
- [ ] 以 `aws lambda invoke` 與 `Invocations` 指標驗證。

## 參考資料

- [Understanding the Lambda execution environment lifecycle](https://docs.aws.amazon.com/lambda/latest/dg/lambda-runtime-environment.html)
- [Best practices for working with AWS Lambda functions](https://docs.aws.amazon.com/lambda/latest/dg/best-practices.html)
- [Configure Lambda function memory](https://docs.aws.amazon.com/lambda/latest/dg/configuration-memory.html)
- [Selecting and configuring an instruction set architecture](https://docs.aws.amazon.com/lambda/latest/dg/foundation-arch.html)
- [Deploy Go Lambda functions with .zip file archives](https://docs.aws.amazon.com/lambda/latest/dg/golang-package.html)
- [Improving startup performance with Lambda SnapStart](https://docs.aws.amazon.com/lambda/latest/dg/snapstart.html)
- [Handling uniqueness with Lambda SnapStart](https://docs.aws.amazon.com/lambda/latest/dg/snapstart-uniqueness.html)
- [Implementing SnapStart hooks for container images](https://docs.aws.amazon.com/lambda/latest/dg/snapstart-runtime-hooks-custom.html)
- [AWS Lambda SnapStart now supports container images (What's New)](https://aws.amazon.com/about-aws/whats-new/2026/07/aws-lambda-snapstart-container/)
- [Configuring provisioned concurrency for a function](https://docs.aws.amazon.com/lambda/latest/dg/provisioned-concurrency.html)
- [Create an alias for a Lambda function](https://docs.aws.amazon.com/lambda/latest/dg/configuration-aliases.html)
- [Manage Lambda function versions](https://docs.aws.amazon.com/lambda/latest/dg/configuration-versions.html)
- [Testing Lambda functions in the console](https://docs.aws.amazon.com/lambda/latest/dg/testing-functions.html)
- [Viewing resource-based IAM policies in Lambda](https://docs.aws.amazon.com/lambda/latest/dg/access-control-resource-based.html)
- [Create AWS Lambda proxy integrations for HTTP APIs in API Gateway](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-develop-integrations-lambda.html)
- [Tutorial: Run and modify a sample query (CloudWatch Logs Insights)](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/CWL_AnalyzeLogData_RunSampleQuery.html)
- [Getting started with EventBridge Scheduler](https://docs.aws.amazon.com/scheduler/latest/UserGuide/getting-started.html)
- [Types of metrics for Lambda functions](https://docs.aws.amazon.com/lambda/latest/dg/monitoring-metrics-types.html)
- [AWS Lambda and Application Auto Scaling](https://docs.aws.amazon.com/autoscaling/application/userguide/services-that-can-integrate-lambda.html)
- [Giving Lambda functions access to resources in an Amazon VPC](https://docs.aws.amazon.com/lambda/latest/dg/configuration-vpc.html)
- [Lambda function states](https://docs.aws.amazon.com/lambda/latest/dg/functions-states.html)
- [Lambda Managed Instances](https://docs.aws.amazon.com/lambda/latest/dg/lambda-managed-instances.html)
- [CloudWatch Logs Insights stats command](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/CWL_QuerySyntax-Stats.html)
- [Using Amazon EventBridge Scheduler](https://docs.aws.amazon.com/eventbridge/latest/userguide/using-eventbridge-scheduler.html)
- [Setting up EventBridge Scheduler (execution role)](https://docs.aws.amazon.com/scheduler/latest/UserGuide/setting-up.html)
- [Monitoring EventBridge Scheduler with CloudWatch](https://docs.aws.amazon.com/scheduler/latest/UserGuide/monitoring-cloudwatch.html)
- [Monitoring Amazon EventBridge](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-monitoring.html)
- [AWS CLI lambda invoke](https://docs.aws.amazon.com/cli/latest/reference/lambda/invoke.html)
- [Architect for AWS Fargate for Amazon ECS](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/AWS_Fargate.html)
- [AWS Lambda 定價](https://aws.amazon.com/lambda/pricing/)
- [AWS Lambda standardizes billing for INIT phase (AWS Compute Blog)](https://aws.amazon.com/blogs/compute/aws-lambda-standardizes-billing-for-init-phase/)
- [Scheduling AWS Lambda provisioned concurrency for recurring peak usage (AWS Compute Blog)](https://aws.amazon.com/blogs/compute/scheduling-aws-lambda-provisioned-concurrency-for-recurring-peak-usage/)
- [Announcing improved VPC networking for AWS Lambda functions (AWS Compute Blog)](https://aws.amazon.com/blogs/compute/announcing-improved-vpc-networking-for-aws-lambda-functions/)
- [Introducing AWS Lambda Managed Instances (AWS News Blog)](https://aws.amazon.com/blogs/aws/introducing-aws-lambda-managed-instances-serverless-simplicity-with-ec2-flexibility/)
- [Terraform: aws_lambda_provisioned_concurrency_config](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/lambda_provisioned_concurrency_config)
- [Terraform: aws_appautoscaling_scheduled_action](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/appautoscaling_scheduled_action)
- [Terraform: aws_scheduler_schedule](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/scheduler_schedule)
- [awslabs/aws-lambda-go-api-proxy](https://github.com/awslabs/aws-lambda-go-api-proxy)
