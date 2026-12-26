---
sidebar_position: 1
description: 在 provided.al2023 執行時期建置 Go AWS Lambda 函式、透過 API Gateway HTTP API 對外開放，並全程以 Terraform 佈建。
author: ShigureDD
tags:
  - AWS
  - Lambda
  - API Gateway
  - Go
  - Terraform
keywords:
  - Go Lambda
  - provided.al2023
  - bootstrap
  - HTTP API
  - aws_apigatewayv2
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# 使用 Terraform 建置 Go + AWS Lambda + API Gateway

我將一個舊有的 C# Windows 服務（每日處理高達 10,000 則訊息的通知發送器）改寫為 API Gateway 後端的 Go Lambda。無需維護伺服器修補程式、閒置時可縮減至零，且冷啟動時間極短。

## 架構圖

```mermaid
flowchart LR
    Client[Internal client] -->|HTTPS| APIGW[API Gateway HTTP API]
    APIGW -->|AWS_PROXY v2.0| L[Lambda - Go, arm64]
    L --> Provider[3rd-party provider API]
    L --> CW[CloudWatch Logs]
    L -.-> SM[Secrets Manager / SSM]
```

## 1. Go Handler

`go1.x` 託管執行時期已於 [2024 年 1 月棄用](https://docs.aws.amazon.com/lambda/latest/dg/lambda-runtimes.html)。Go 函式現在執行於 **OS-only runtime**（`provided.al2023`），執行檔名稱必須為 `bootstrap`。請避免使用 `provided.al2`：Amazon Linux 2 已於 2026 年 6 月 30 日終止支援。

```go
package main

import (
	"context"
	"encoding/json"
	"net/http"

	"github.com/aws/aws-lambda-go/events"
	"github.com/aws/aws-lambda-go/lambda"
)

type sendRequest struct {
	To      string `json:"to"`
	Message string `json:"message"`
}

func handler(ctx context.Context, req events.APIGatewayV2HTTPRequest) (events.APIGatewayV2HTTPResponse, error) {
	var body sendRequest
	if err := json.Unmarshal([]byte(req.Body), &body); err != nil || body.To == "" {
		return events.APIGatewayV2HTTPResponse{StatusCode: http.StatusBadRequest, Body: `{"error":"invalid body"}`}, nil
	}

	// ... call the provider, log a correlation ID, etc.

	return events.APIGatewayV2HTTPResponse{StatusCode: http.StatusAccepted, Body: `{"status":"queued"}`}, nil
}

func main() {
	lambda.Start(handler)
}
```

針對 Graviton 建置（`arm64` 每 GB-second 費用更低）：

```bash
GOOS=linux GOARCH=arm64 CGO_ENABLED=0 go build -tags lambda.norpc -o build/bootstrap .
```

## 2. Terraform

```hcl
data "archive_file" "lambda_zip" {
  type        = "zip"
  source_file = "${path.module}/build/bootstrap"
  output_path = "${path.module}/build/function.zip"
}

resource "aws_iam_role" "lambda" {
  name = "notify-sender-lambda"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy_attachment" "logs" {
  role       = aws_iam_role.lambda.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

resource "aws_lambda_function" "sender" {
  function_name    = "notify-sender"
  role             = aws_iam_role.lambda.arn
  runtime          = "provided.al2023"
  handler          = "bootstrap"
  architectures    = ["arm64"]
  filename         = data.archive_file.lambda_zip.output_path
  source_code_hash = data.archive_file.lambda_zip.output_base64sha256
  timeout          = 10
  memory_size      = 128
}

resource "aws_apigatewayv2_api" "http" {
  name          = "notify-api"
  protocol_type = "HTTP"
}

resource "aws_apigatewayv2_integration" "lambda" {
  api_id                 = aws_apigatewayv2_api.http.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.sender.invoke_arn
  payload_format_version = "2.0"
}

resource "aws_apigatewayv2_route" "send" {
  api_id             = aws_apigatewayv2_api.http.id
  route_key          = "POST /send"
  target             = "integrations/${aws_apigatewayv2_integration.lambda.id}"
  authorization_type = "AWS_IAM" # or a JWT authorizer, never leave it open
}

resource "aws_apigatewayv2_stage" "default" {
  api_id      = aws_apigatewayv2_api.http.id
  name        = "$default"
  auto_deploy = true
}

resource "aws_lambda_permission" "apigw" {
  statement_id  = "AllowAPIGatewayInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.sender.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.http.execution_arn}/*/*"
}
```

### 主控台步驟 {#console-create-function-and-api}

以下主控台做法以手動方式建立相同的函式、API、路由與 Stage，適合一次性測試。同一套架構不要與 Terraform 混用。Terraform 不會匯入主控台建立的資源，因此 `terraform apply` 會因 `notify-sender` 函式已存在而失敗。

**建立函式**

1. 壓縮執行檔，讓 `bootstrap` 位於壓縮檔的根目錄，例如在 `build` 目錄執行 `zip function.zip bootstrap`。
2. 在 https://console.aws.amazon.com/lambda/ 開啟 Lambda 主控台，並在區域選擇器中選擇 **Asia Pacific (Hong Kong)**（`ap-east-1`）。
3. 選擇 **Create function**，再選擇 **Author from scratch**。
4. **Function name** 輸入 `notify-sender`。**Runtime** 選擇 **Amazon Linux 2023**。**Architecture** 選擇 **arm64**。
5. 展開 **Change default execution role**，保留 **Create a new role with basic Lambda permissions**，然後選擇 **Create function**。
6. 在 **Code** 分頁的 **Code source** 下，選擇 **Upload from**，再選擇 **.zip file**。選擇 **Upload**，選取 `function.zip`，然後選擇 **Save**。
7. 在 **Runtime settings** 下選擇 **Edit**。把 **Handler** 設為 `bootstrap`，然後選擇 **Save**。
8. 選擇 **Configuration** 分頁，再選擇 **General configuration** 與 **Edit**。**Memory** 設為 `128` MB，**Timeout** 設為 `10` 秒，然後選擇 **Save**。

主控台會自行為執行角色命名，而不是使用 `notify-sender-lambda`。與上面附加的政策相同，該角色只能寫入 CloudWatch Logs。

**建立 HTTP API**

1. 在 https://console.aws.amazon.com/apigateway 開啟 API Gateway 主控台，並使用相同區域。
2. 選擇 **Create API**。在 **HTTP API** 下選擇 **Build**。
3. 選擇 **Add integration**，再選擇 **Lambda**。**Lambda function** 選擇 `notify-sender`。
4. **API name** 輸入 `notify-api`，然後選擇 **Next**。
5. 在 **Configure routes** 頁面，把 **Method** 設為 `POST`，**Resource path** 設為 `/send`，**Integration target** 設為 `notify-sender`，然後選擇 **Next**。
6. 保留會自動部署的 `$default` Stage。選擇 **Next**，再選擇 **Create**。
7. 保護路由。在導覽窗格中選擇 **Authorization**。在 **Attach authorizers to routes** 中選擇 `POST /send`，並附加 IAM 授權（該選項的標籤未與目前主控台核對）。
8. 從 API 詳細資料頁面複製調用 URL。未簽署的 `POST /send` 請求應回傳 `403`。以 SigV4 簽署、附上有效 JSON 本文，且呼叫者具備 `execute-api:Invoke` 權限的請求，應回傳 `202`。

主控台為新的 Lambda 整合預設使用 Payload 格式 2.0，與 Terraform 中的 `payload_format_version` 一致。主控台也會加入 Terraform 以 `aws_lambda_permission` 宣告的 Lambda 權限（未與目前主控台核對）。

## 實戰心得

- **保護路由安全。** HTTP API 預設對外公開，務必加上 IAM 驗證、JWT Authorizer 或 Lambda Authorizer，並在 Stage 開啟節流（Throttling）。
- **切勿將機密以明文放進環境變數。** 於冷啟動時從 Secrets Manager 或 SSM Parameter Store 讀取並快取於記憶體。
- **確保冪等性（Idempotency）。** 用戶端會重試，接收 Idempotency Key 以免重試時重複發送通知。
- **設定日誌保留期限**（`aws_cloudwatch_log_group` 的 `retention_in_days`），預設會永久保存日誌。
- **趁改寫時補上測試。** 針對請求驗證與第三方供應商 Client 撰寫 Go 的 Table-driven 測試成本很低，能有效保障從舊服務切換的穩定性。

## 參考資料

- [以 Go 建置 Lambda 函式](https://docs.aws.amazon.com/lambda/latest/dg/lambda-golang.html)
- [在 Go 中定義 Lambda 函式 Handler](https://docs.aws.amazon.com/lambda/latest/dg/golang-handler.html)
- [Lambda 執行環境（支援與已棄用版本）](https://docs.aws.amazon.com/lambda/latest/dg/lambda-runtimes.html)
- [將 AWS Lambda 函式從 go1.x 執行環境遷移（AWS Compute Blog）](https://aws.amazon.com/blogs/compute/migrating-aws-lambda-functions-from-the-go1-x-runtime-to-the-custom-runtime-on-amazon-linux-2/)
- [Lambda 指令集架構（arm64 與 x86_64）](https://docs.aws.amazon.com/lambda/latest/dg/foundation-arch.html)
- [為 HTTP API 建立 AWS Lambda Proxy 整合（Payload 格式 2.0）](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-develop-integrations-lambda.html)
- [為 HTTP API 設定請求節流](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-throttling.html)
- [建立第一個 Lambda 函式](https://docs.aws.amazon.com/lambda/latest/dg/getting-started.html)
- [以 .zip 壓縮檔部署 Go Lambda 函式](https://docs.aws.amazon.com/lambda/latest/dg/golang-package.html)
- [設定 Lambda 函式記憶體](https://docs.aws.amazon.com/lambda/latest/dg/configuration-memory.html)
- [設定 Lambda 函式逾時](https://docs.aws.amazon.com/lambda/latest/dg/configuration-timeout.html)
- [開始使用 API Gateway](https://docs.aws.amazon.com/apigateway/latest/developerguide/getting-started.html)
- [以 IAM 授權控制 HTTP API 存取](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-access-control-iam.html)
- [Terraform AWS Provider：aws_apigatewayv2_api](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/apigatewayv2_api)
