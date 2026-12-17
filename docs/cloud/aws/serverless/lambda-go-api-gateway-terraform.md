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
- [Terraform AWS provider: aws_apigatewayv2_api](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/apigatewayv2_api)
