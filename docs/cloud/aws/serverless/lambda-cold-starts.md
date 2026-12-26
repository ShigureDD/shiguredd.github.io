---
sidebar_position: 2
description: Why AWS Lambda cold starts happen, how to measure them, and how to reduce or remove them with init tuning, SnapStart, provisioned concurrency, and a keep-warm ping, with Terraform and Go examples.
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

# Preventing AWS Lambda cold starts

A Lambda function does not "sleep". When no requests arrive for a while, Lambda reclaims the
idle execution environment, and the next request has to build a new one from scratch. That
extra setup time is the **cold start**.

AWS does not document how long an idle environment is kept. The documentation only says Lambda
keeps it "for a period of time" and calls the period "non-deterministic". In practice an idle
environment is commonly observed to disappear after roughly 5 to 15 minutes, but this is
**commonly observed, not documented by AWS**, so do not build on that number.

This page follows on from
[Go on AWS Lambda + API Gateway with Terraform](/docs/cloud/aws/serverless/lambda-go-api-gateway-terraform)
and uses the same stack: a Go binary on `provided.al2023`, an API Gateway HTTP API, and Terraform.
Examples use the function name `my-api`, the account ID `123456789012`, and the Region
`ap-east-1` (Hong Kong). Everything also applies to `ap-southeast-1` (Singapore) unless noted.

## 1. The execution environment lifecycle

Every environment goes through three phases:

- **INIT**: Lambda starts any extensions, starts the runtime, and runs your function's
  initialization code (everything outside the handler). For on-demand functions this phase is
  limited to 10 seconds. If it takes longer, Lambda retries it at the first invocation with the
  function's configured timeout.
- **INVOKE**: Lambda calls your handler. A warm environment skips INIT and goes straight here.
- **SHUTDOWN**: Lambda stops the runtime and extensions and removes the environment.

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

Two details matter for everything below:

- **One environment serves one request at a time.** If ten requests arrive at once and only one
  warm environment exists, nine of them start new environments and pay a cold start.
- **Environments are recycled even when busy.** Lambda terminates environments every few hours,
  even for functions invoked continuously, so some cold starts are unavoidable on on-demand
  capacity.

AWS states that cold starts typically occur in under 1% of invocations and take from under
100 ms to over 1 second. They are much more noticeable on low-traffic dev, test, and internal
APIs, which is exactly where people complain about them.

## 2. Measure before you fix

Each invocation writes a `REPORT` line to CloudWatch Logs. Cold invocations include an extra
`Init Duration` field:

```text
REPORT RequestId: 3f5c...  Duration: 12.41 ms  Billed Duration: 98 ms  Memory Size: 256 MB  Max Memory Used: 41 MB  Init Duration: 85.10 ms
```

This CloudWatch Logs Insights query counts cold starts per hour. `count(@initDuration)` only
counts records that contain the field, so it counts cold invocations:

```text
filter @type = "REPORT"
| stats count(*) as invocations,
        count(@initDuration) as coldStarts,
        pct(@initDuration, 50) as p50InitMs,
        pct(@initDuration, 99) as p99InitMs
  by bin(1h)
```

### Console steps {#console-run-logs-insights}

1. Open the CloudWatch console at https://console.aws.amazon.com/cloudwatch/ and choose **Asia Pacific (Hong Kong)** (`ap-east-1`) in the Region selector.
2. In the navigation pane, choose **Logs**, then **Logs Insights**.
3. In the log group selector, choose `/aws/lambda/my-api`.
4. Choose a time range above the query editor. Pick at least 1 day so that quiet hours are included.
5. Keep the query language set to **Logs Insights QL**, paste the query above into the editor, and choose **Run query**.
6. Check the results table. Each row is one hour, and `coldStarts` should be far lower than `invocations` on a busy function.

Notes:

- Provisioned concurrency environments are initialized ahead of time, so their invocations do
  not carry `Init Duration`. Lambda logs the init time in a `platform.initReport` event when you
  use JSON log format with at least `INFO` level.
- If you need a per-request view, turn on AWS X-Ray active tracing. The provisioned concurrency
  documentation suggests X-Ray for measuring cold starts as Lambda scales up.
- Measure end-to-end latency at the client too. A slow first request can also come from DNS,
  TLS, or a database connection that the function opens lazily.

## 3. Make each cold start cheaper

These changes help every function and cost nothing extra.

**Do expensive work once, outside the handler.** Code in `init()` or at package level runs during
INIT and is reused by every warm invocation. AWS recommends initializing SDK clients and
database connections there.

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

**Give the function more memory.** Lambda allocates CPU in proportion to memory (1,769 MB equals
one vCPU, range 128 MB to 10,240 MB). INIT work such as TLS handshakes and JSON parsing often
finishes noticeably faster at 512 MB than at 128 MB, and the shorter duration can offset part of
the higher per-ms price. Test it with your own code.

**Keep the package small and consider arm64.** Fewer dependencies mean less to load. Go already
compiles to a single static binary named `bootstrap` on an OS-only runtime, which is one of the
fastest cold start profiles available. arm64 (Graviton) gives better price performance and is
available in most Regions; check the Arm tab of the
[Lambda pricing page](https://aws.amazon.com/lambda/pricing/) for your Region.

```bash
GOOS=linux GOARCH=arm64 CGO_ENABLED=0 go build -tags lambda.norpc -o bootstrap .
```

**Know that INIT is billed.** Since August 1, 2025, the INIT phase is billed for on-demand
functions that use managed runtimes with ZIP packages, the same way it already was for custom
runtimes (`provided.*`), container images, and provisioned concurrency. A slow INIT now costs
money as well as latency.

## 4. SnapStart

SnapStart takes a snapshot of the initialized environment when you publish a version and
restores from the snapshot instead of running INIT again.

- **ZIP packages**: supported for the Java 11+, Python 3.12+, and .NET 8+ managed runtimes.
  Other managed runtimes and OS-only runtimes such as `provided.al2023` are not supported, so a
  ZIP-packaged Go function cannot use it.
- **Container images**: since September 2, 2026, SnapStart also works with container image
  functions. Lambda base images for `provided.al2023`, Node.js, and Ruby, and custom base images,
  need either the Dockerfile label `com.amazonaws.lambda.feature.snapstart="Allow"` or runtime
  hooks, otherwise publishing fails.
- **Regions**: all commercial Regions except Asia Pacific (New Zealand) and Asia Pacific
  (Taipei), so both `ap-east-1` and `ap-southeast-1` are covered.
- **Limits**: works only on published versions and aliases (not `$LATEST`), and cannot be
  combined with provisioned concurrency, Amazon EFS, or ephemeral storage above 512 MB.
- **Pricing**: no extra charge for Java managed runtimes. Other runtimes pay a cache charge per
  published version and a restore charge. See the pricing page for container image functions.

Snapshots bring their own bugs. Anything generated during INIT, such as random seeds, unique IDs,
or temporary credentials, is shared by every environment restored from the same snapshot, and
network connections are not guaranteed to survive a restore. For a Go binary that already starts
in tens of milliseconds, SnapStart rarely pays for this extra care.

## 5. Provisioned concurrency

Provisioned concurrency keeps a fixed number of environments initialized and ready, so requests
that land on them never see INIT. It is the AWS-recommended option when you need predictable
start times.

Rules that catch people out:

- It only works on a **published version or an alias**, never on `$LATEST`.
- **The caller must invoke that alias.** If API Gateway still calls the unqualified function,
  traffic goes to on-demand environments and the provisioned ones sit unused while you pay for
  them.
- You pay for provisioned environments for every hour they are configured, including their INIT,
  even if they never serve a request. AWS notes it becomes cost-effective at roughly 60% or
  higher utilization compared with on-demand.

### Terraform: version, alias, and provisioned concurrency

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

#### Console steps {#console-provisioned-concurrency}

1. Open the Lambda console at https://console.aws.amazon.com/lambda/ and choose **Asia Pacific (Hong Kong)** (`ap-east-1`) in the Region selector.
2. Choose **Functions**, then choose `my-api`.
3. Publish a version. Choose **Actions**, then **Publish new version**. Enter an optional **Description** and choose **Publish**. The new version number appears on the **Versions** tab.
4. Create the alias. On the **Aliases** tab, choose **Create alias**. For **Name**, enter `live`. For **Version**, choose the version you just published. Choose **Save**.
5. Add provisioned concurrency. Choose the **Configuration** tab, then **Concurrency**. Under **Provisioned concurrency configurations**, choose **Add configuration**.
6. For **Qualifier type**, choose **Alias**, then choose `live`. For **Provisioned concurrency**, enter `1`. Choose **Save**.
7. Wait until the new configuration shows the status **Ready** (not verified against the current console). Allocation is not instant.

Use the console only for a function that Terraform does not manage. Terraform does not see console changes, so the next `terraform apply` can repoint `live` to its own version or fail because the alias already exists.

### The gotcha: point every trigger at the alias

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

The same applies to EventBridge targets, Scheduler targets, and any other trigger: use the alias
ARN, and give `aws_lambda_permission` the alias as `qualifier`.

#### Console steps {#console-point-trigger-at-alias}

1. Open the API Gateway console at https://console.aws.amazon.com/apigateway and choose **Asia Pacific (Hong Kong)** (`ap-east-1`) in the Region selector.
2. Choose the HTTP API, then choose **Integrations** in the navigation pane.
3. Choose **Manage integrations**, select the Lambda integration, and choose **Edit** (not verified against the current console).
4. In the **Lambda function** field, enter the alias ARN `arn:aws:lambda:ap-east-1:123456789012:function:my-api:live` (not verified against the current console). Choose **Save**.
5. If the stage does not deploy automatically, deploy the API so that the change takes effect.
6. Check the permission. Open `my-api` in the Lambda console, choose the `live` alias on the **Aliases** tab, then choose **Configuration** and **Permissions**. Under **Resource-based policy statements**, look for a statement that allows `apigateway.amazonaws.com` (the per-alias view is not verified against the current console). If it is missing, add it with `aws lambda add-permission --qualifier live` or the `aws_lambda_permission` resource above.

For Scheduler targets, choose the alias in the target step, as shown in the [keep-warm console steps](#console-create-keep-warm-schedule).

### Scheduled scaling for business hours

If traffic only matters during office hours, let Application Auto Scaling raise provisioned
concurrency in the morning and drop it to zero at night. Use this **instead of** the fixed
`aws_lambda_provisioned_concurrency_config` above for the same alias, otherwise Terraform and
Auto Scaling fight over the value.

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

The console has no page for Application Auto Scaling scheduled actions on Lambda, so keep them in Terraform, the AWS CLI, or an SDK (not verified against the current console).

Target tracking on `LambdaProvisionedConcurrencyUtilization` is the other option for spiky
traffic.

### Metrics to watch

| Metric | What it tells you |
| --- | --- |
| `ProvisionedConcurrencyInvocations` | Requests served by provisioned environments. Zero means the trigger is not calling the alias. |
| `ProvisionedConcurrencySpilloverInvocations` | Requests that overflowed to on-demand (and may cold start). Raise the value if this is often above zero. |
| `ProvisionedConcurrencyUtilization` | Share of provisioned environments in use, per alias or version. Not emitted while idle, so alarms can show `INSUFFICIENT_DATA`. |
| `ConcurrentExecutions` | Peak concurrency, to size the provisioned value (AWS suggests about 10% headroom). |

## 6. The keep-warm ping

A cheaper, best-effort alternative is to invoke the function on a schedule so one environment
rarely sits idle long enough to be reclaimed. This is fine for UAT and low-traffic internal tools.
It is not a guarantee.

### Terraform: EventBridge Scheduler

AWS recommends EventBridge Scheduler over EventBridge scheduled rules, which the console now labels
"Scheduled rule (legacy)". Scheduler invokes the target through an IAM role, so no
`aws_lambda_permission` is needed. Because the module is usually shared across environments,
expose the schedule as a variable.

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

#### Console steps {#console-create-keep-warm-schedule}

1. Open the Amazon EventBridge console at https://console.aws.amazon.com/events/ and choose **Asia Pacific (Hong Kong)** (`ap-east-1`) in the Region selector.
2. In the navigation pane, under **Scheduler**, choose **Schedules**, then choose **Create schedule**.
3. For **Schedule name**, enter `my-api-keep-warm`.
4. Under **Schedule pattern**, choose **Recurring schedule**, then **Rate-based schedule**. Enter `5` and choose **minutes**. Set the time zone to `Asia/Hong_Kong`.
5. Set **Flexible time window** to **Off**. Choose **Next**.
6. For the target, choose **AWS Lambda Invoke**. For the Lambda function, choose `my-api` and select the `live` alias (not verified against the current console). For the payload, enter `{"warmup": true}`. Choose **Next**.
7. On the settings page, under **Retry policy**, set **Maximum age of event** to 1 minute and turn off **Retry**.
8. Under **Permissions**, choose **Create new role for this schedule**. Choose **Next**, review the details, and choose **Create schedule**.
9. Check that the schedule status is **Enabled**. After 10 minutes, the `Invocations` metric of `my-api` should show new data points.

The console names the new role itself, and the schedule is not in Terraform state. Pick one path per environment, otherwise `terraform apply` fails because `my-api-keep-warm` already exists.

If you already use an EventBridge rule, the legacy version is three resources. Note the
`qualifier` on the permission:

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

### Go: short-circuit the warm-up event

A Gin API behind API Gateway usually runs through
[aws-lambda-go-api-proxy](https://github.com/awslabs/aws-lambda-go-api-proxy). The scheduled
event is not an HTTP request, so check for it first and return before touching the router:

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

An alternative is to send a minimal API Gateway v2 event for `GET /health` as the schedule input,
so the request flows through the router unchanged. Either way, make sure the health path is
exempt from origin-verify headers and auth middleware, or every ping returns 403 and you will not
notice.

### Limitations

- **It keeps one environment warm, not N.** A burst of concurrent requests still creates new
  environments, each with a cold start.
- **Lambda can recycle the warm environment at any time**, including the periodic recycling every
  few hours, so a user occasionally still hits INIT.
- **A health check without a database keeps only Lambda warm.** If the slow part is the first DB
  connection or a pooled connection that timed out, add a route that runs `SELECT 1` on the
  pool and ping that instead.
- **The interval is a guess.** Because the idle lifetime is undocumented, 5 minutes is a common
  safe choice; 10 minutes or longer leaves gaps.
- **Cost is tiny.** A 5-minute ping is about 8,640 short invocations a month.

### Verify that it works

Invoke the alias by hand with the same payload:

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

AWS CLI v2 needs `--cli-binary-format raw-in-base64-out` to send raw JSON. Then check in
CloudWatch:

- The function's `Invocations` metric shows about 12 per hour for a 5-minute schedule.
- For Scheduler, `AWS/Scheduler` metrics such as `InvocationAttemptCount` and `TargetErrorCount`.
  For a legacy rule, `AWS/Events` `Invocations` and `FailedInvocations` should stay at zero
  failures.
- The Logs Insights query from section 2 shows cold starts dropping during quiet hours.

#### Console steps {#console-invoke-alias}

1. Open the Lambda console at https://console.aws.amazon.com/lambda/, choose **Asia Pacific (Hong Kong)** (`ap-east-1`), and choose `my-api`.
2. On the **Aliases** tab, choose `live` so that the test runs against the alias and not `$LATEST` (not verified against the current console).
3. Choose the **Test** tab, then **Create new event**. For **Event name**, enter `warmup`. In **Event JSON**, enter `{"warmup": true}`. Choose **Save**.
4. Choose **Test**. Check that the execution succeeds and that the response contains `"body": "warm"`.
5. Open the **Monitor** tab and check that `Invocations` shows the new invocation.

## 7. A note on VPC functions

VPC-attached functions used to create a network interface on every cold start. Since 2019, Lambda
uses shared Hyperplane ENIs created when the function is created or its VPC settings change, so
being in a VPC no longer adds per-cold-start ENI latency. Hong Kong and Singapore received this
change in November 2019.

One VPC-specific behavior remains: if a function is not invoked for 14 days, Lambda reclaims its
Hyperplane ENIs and marks the function `Inactive`. The next invocation fails while the function
moves to `Pending` and the ENIs are recreated. Any regular ping prevents this, but it is a 14-day
problem, not a minutes-long one, and on its own it is not a reason to ping every 5 minutes.

## 8. Other options

- **Lambda Managed Instances** (announced at re:Invent 2025) run Lambda functions on EC2 instances
  in your account through a capacity provider. Environments are pre-provisioned and handle
  multiple requests each, so there are no per-request cold starts, but it scales to a configured
  minimum rather than zero and is priced as EC2 plus a management fee. It launched in a handful of
  Regions; check AWS Capabilities by Region for `ap-east-1` and `ap-southeast-1` before planning
  on it.
- **Amazon ECS on AWS Fargate** keeps containers running all the time. A Gin API runs there
  unchanged (without the proxy adapter). You lose scale-to-zero and pay for the tasks around the
  clock, but there is no cold start per request.

## 9. Choosing an approach

| Approach | Removes cold starts? | Cost model | Good fit |
| --- | --- | --- | --- |
| Init tuning, memory, arm64 | No, makes them shorter | Free or small | Every function |
| Keep-warm ping | Mostly, for one environment | Negligible | UAT, low-traffic internal APIs |
| SnapStart | Shortens INIT via restore | Free for Java, cache and restore charges otherwise | Java, Python, .NET with slow INIT |
| Provisioned concurrency | Yes, up to the configured count | Per hour configured, plus usage | Production APIs with latency targets |
| Scheduled provisioned concurrency | Yes, during scheduled hours | Per hour while scaled up | Office-hours workloads |
| Lambda Managed Instances | Yes | EC2 plus management fee | Steady high volume, Region permitting |
| ECS on Fargate | Yes | Per running task | Always-on services |

## 10. Case study: an internal Go API

An anonymized example from a real review:

- **Setup**: a Go (Gin) API on `provided.al2023`, `x86_64`, 256 MB, attached to a VPC in
  `ap-east-1`, behind CloudFront and an API Gateway HTTP API. An EventBridge rule pinged it every
  10 minutes.
- **Evidence**: over 24 hours the rule recorded 144 invocations and no `FailedInvocations`, so
  the ping itself was healthy.
- **Problem**: users still reported a slow first request after quiet periods. A 10-minute
  interval leaves gaps against an undocumented idle lifetime, the ping only ever warmed one
  environment, and secrets and the DB connection were loaded inside the handler on first use, so
  even a warm environment paid for them on the first real request.

Recommendations:

1. **Production**: provisioned concurrency of 1 on a `live` alias, with API Gateway and every
   other trigger pointed at the alias, and spillover monitored.
2. **UAT**: keep the ping but move it to EventBridge Scheduler at `rate(5 minutes)`, driven by
   the `keep_alive_schedule` variable, and remove the ping from production once provisioned
   concurrency is in place.
3. **Code**: move secret loading and DB pool setup into `init()`, and expose a `SELECT 1` health
   route if the database is the slow part.
4. **Size**: test 512 MB and arm64. More CPU shortens INIT, and the shorter duration may make it
   close to cost-neutral.

## 11. Checklist

- [ ] Measure cold starts with the Logs Insights query before changing anything.
- [ ] Move SDK clients, secrets, and connection pools out of the handler.
- [ ] Try more memory and arm64; compare `Init Duration` and cost.
- [ ] For latency-sensitive production paths, add provisioned concurrency on an alias.
- [ ] Point API Gateway, Scheduler, and EventBridge targets at the alias, with `qualifier` on permissions.
- [ ] Watch `ProvisionedConcurrencySpilloverInvocations` and utilization.
- [ ] For non-production, use an EventBridge Scheduler ping every 5 minutes, configurable per environment.
- [ ] Exempt the health route from origin-verify and auth middleware.
- [ ] Verify with `aws lambda invoke` and the `Invocations` metric.

## References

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
- [AWS Lambda pricing](https://aws.amazon.com/lambda/pricing/)
- [AWS Lambda standardizes billing for INIT phase (AWS Compute Blog)](https://aws.amazon.com/blogs/compute/aws-lambda-standardizes-billing-for-init-phase/)
- [Scheduling AWS Lambda provisioned concurrency for recurring peak usage (AWS Compute Blog)](https://aws.amazon.com/blogs/compute/scheduling-aws-lambda-provisioned-concurrency-for-recurring-peak-usage/)
- [Announcing improved VPC networking for AWS Lambda functions (AWS Compute Blog)](https://aws.amazon.com/blogs/compute/announcing-improved-vpc-networking-for-aws-lambda-functions/)
- [Introducing AWS Lambda Managed Instances (AWS News Blog)](https://aws.amazon.com/blogs/aws/introducing-aws-lambda-managed-instances-serverless-simplicity-with-ec2-flexibility/)
- [Terraform: aws_lambda_provisioned_concurrency_config](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/lambda_provisioned_concurrency_config)
- [Terraform: aws_appautoscaling_scheduled_action](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/appautoscaling_scheduled_action)
- [Terraform: aws_scheduler_schedule](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/scheduler_schedule)
- [awslabs/aws-lambda-go-api-proxy](https://github.com/awslabs/aws-lambda-go-api-proxy)
