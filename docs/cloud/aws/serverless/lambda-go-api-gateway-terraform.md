---
sidebar_position: 1
description: Build a Go AWS Lambda function on the provided.al2023 runtime, expose it through an API Gateway HTTP API, and provision everything with Terraform.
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

# Go on AWS Lambda + API Gateway with Terraform

I rewrote a legacy C# Windows service (a notification sender handling up to 10K messages a day)
as a Go Lambda behind API Gateway. With no servers to patch, it scales to zero, and the
cold starts are tiny.

## Architecture

```mermaid
flowchart LR
    Client[Internal client] -->|HTTPS| APIGW[API Gateway HTTP API]
    APIGW -->|AWS_PROXY v2.0| L[Lambda - Go, arm64]
    L --> Provider[3rd-party provider API]
    L --> CW[CloudWatch Logs]
    L -.-> SM[Secrets Manager / SSM]
```

## 1. The Go handler

The `go1.x` managed runtime was [deprecated in January 2024](https://docs.aws.amazon.com/lambda/latest/dg/lambda-runtimes.html). Go functions now run on an **OS-only runtime**
(`provided.al2023`) as a binary named `bootstrap`. Skip `provided.al2`: Amazon Linux 2 reached end of support on June 30, 2026.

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

Build for Graviton (arm64 is cheaper per GB-second):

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

### Console steps {#console-create-function-and-api}

The console path below builds the same function, API, route, and stage by hand. It suits a one-off test. Do not mix it with Terraform for the same stack. Terraform does not import console-created resources, so `terraform apply` then fails on the existing `notify-sender` function.

**Create the function**

1. Zip the binary so that `bootstrap` sits at the root of the archive, for example by running `zip function.zip bootstrap` in the `build` directory.
2. Open the Lambda console at https://console.aws.amazon.com/lambda/ and choose **Asia Pacific (Hong Kong)** (`ap-east-1`) in the Region selector.
3. Choose **Create function**, then **Author from scratch**.
4. For **Function name**, enter `notify-sender`. For **Runtime**, choose **Amazon Linux 2023**. For **Architecture**, choose **arm64**.
5. Expand **Change default execution role** and keep **Create a new role with basic Lambda permissions**. Choose **Create function**.
6. On the **Code** tab, under **Code source**, choose **Upload from**, then **.zip file**. Choose **Upload**, select `function.zip`, and choose **Save**.
7. Under **Runtime settings**, choose **Edit**. Set **Handler** to `bootstrap` and choose **Save**.
8. Choose the **Configuration** tab, then **General configuration**, then **Edit**. Set **Memory** to `128` MB and **Timeout** to `10` seconds. Choose **Save**.

The console names the execution role itself instead of `notify-sender-lambda`. Like the policy attachment above, the role can only write CloudWatch Logs.

**Create the HTTP API**

1. Open the API Gateway console at https://console.aws.amazon.com/apigateway in the same Region.
2. Choose **Create API**. Under **HTTP API**, choose **Build**.
3. Choose **Add integration**, then **Lambda**. For **Lambda function**, choose `notify-sender`.
4. For **API name**, enter `notify-api`. Choose **Next**.
5. On **Configure routes**, set **Method** to `POST`, **Resource path** to `/send`, and **Integration target** to `notify-sender`. Choose **Next**.
6. Keep the `$default` stage, which deploys automatically. Choose **Next**, then **Create**.
7. Secure the route. In the navigation pane, choose **Authorization**. On **Attach authorizers to routes**, choose `POST /send` and attach IAM authorization (the option label is not verified against the current console).
8. Copy the invoke URL from the API details page. An unsigned `POST /send` request should now return `403`. A SigV4-signed request with a valid JSON body, from a caller allowed `execute-api:Invoke`, should return `202`.

The console sets payload format version 2.0 on new Lambda integrations by default, which matches `payload_format_version` in the Terraform. The console also adds the Lambda permission that Terraform declares with `aws_lambda_permission` (not verified against the current console).

## Lessons learned

- **Secure the route.** HTTP APIs are public by default. Add IAM auth, a JWT authorizer, or a
  Lambda authorizer, and turn on throttling on the stage.
- **Keep secrets out of environment variables in plain text.** Read them from Secrets Manager or
  SSM Parameter Store at cold start and cache them in memory.
- **Make it idempotent.** Clients retry. Accept an idempotency key so a retry doesn't send twice.
- **Set a log retention policy** (`aws_cloudwatch_log_group` with `retention_in_days`). The default
  is to keep logs forever.
- **Treat a rewrite as a chance to add tests.** Table-driven Go tests for request validation and
  the provider client are cheap to write, and they protect the switch-over from the legacy service.

## References

- [Building Lambda functions with Go](https://docs.aws.amazon.com/lambda/latest/dg/lambda-golang.html)
- [Define Lambda function handlers in Go](https://docs.aws.amazon.com/lambda/latest/dg/golang-handler.html)
- [Lambda runtimes (supported and deprecated)](https://docs.aws.amazon.com/lambda/latest/dg/lambda-runtimes.html)
- [Migrating AWS Lambda functions from the go1.x runtime (AWS Compute Blog)](https://aws.amazon.com/blogs/compute/migrating-aws-lambda-functions-from-the-go1-x-runtime-to-the-custom-runtime-on-amazon-linux-2/)
- [Lambda instruction set architectures (arm64 and x86_64)](https://docs.aws.amazon.com/lambda/latest/dg/foundation-arch.html)
- [Create AWS Lambda proxy integrations for HTTP APIs (payload format 2.0)](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-develop-integrations-lambda.html)
- [Throttle requests to your HTTP APIs](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-throttling.html)
- [Create your first Lambda function](https://docs.aws.amazon.com/lambda/latest/dg/getting-started.html)
- [Deploy Go Lambda functions with .zip file archives](https://docs.aws.amazon.com/lambda/latest/dg/golang-package.html)
- [Configure Lambda function memory](https://docs.aws.amazon.com/lambda/latest/dg/configuration-memory.html)
- [Configure Lambda function timeout](https://docs.aws.amazon.com/lambda/latest/dg/configuration-timeout.html)
- [Get started with API Gateway](https://docs.aws.amazon.com/apigateway/latest/developerguide/getting-started.html)
- [Control access to HTTP APIs with IAM authorization in API Gateway](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-access-control-iam.html)
- [Terraform AWS provider: aws_apigatewayv2_api](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/apigatewayv2_api)
