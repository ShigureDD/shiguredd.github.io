---
sidebar_position: 3
description: How I build event-driven AWS Lambda functions on Amazon EventBridge event buses, covering event patterns, the two retry layers, dead-letter queues, idempotency, archive and replay, with Terraform and Go examples.
author: ShigureDD
tags:
  - AWS
  - Lambda
  - EventBridge
  - Terraform
  - Go
keywords:
  - Amazon EventBridge
  - EventBridge Lambda
  - event bus
  - event pattern
  - dead-letter queue
  - idempotency
  - PutEvents
last_update:
  date: 2026/12/22 GMT+8
  author: ShigureDD
---

# Event-driven Lambda with Amazon EventBridge

This is how I wire a Go Lambda function to an Amazon EventBridge event bus: a producer publishes
a domain event, a rule matches it, and EventBridge invokes the function. The code is short. The
part that needs care is failure handling, because there are **two separate retry layers** between
the bus and your handler, and both of them can deliver the same event more than once.

This page follows on from
[Go on AWS Lambda + API Gateway with Terraform](/docs/cloud/aws/serverless/lambda-go-api-gateway-terraform)
and uses the same stack: a Go binary on `provided.al2023` (arm64) and Terraform. It is not about
schedules. EventBridge Scheduler and the keep-warm ping are covered in
[Preventing AWS Lambda cold starts](/docs/cloud/aws/serverless/lambda-cold-starts).

Examples use the account ID `111122223333`, the Region `ap-east-1` (Hong Kong), a custom bus
named `orders`, and a function named `order-processor`. Everything also applies to
`ap-southeast-1` (Singapore) unless noted.

:::note Two kinds of custom bus

AWS now offers two custom bus types. The **Custom Event Bus - Classic** routes events with
**rules and targets**; that is the model on this page, and it is what the Terraform resources
`aws_cloudwatch_event_bus`, `aws_cloudwatch_event_rule`, and `aws_cloudwatch_event_target`
manage. The newer **Custom Event Bus** uses subscribers instead of rules and adds event
retention, ordered delivery, and replay, and AWS recommends it for new applications. In the
migration guide a rule target becomes a subscriber, a target DLQ becomes an
`OnFailureConfiguration`, an archive becomes retention, and an input transformer becomes JSONata.
Two differences matter before you migrate: wildcard patterns do not carry over, and a subscriber
retries a failed delivery for 300 seconds and 5 attempts by default, against 24 hours and 185
attempts for a Classic target. The AWS provider added `aws_eventbridgev2_event_bus` in v6.75.0
(December 2026), but it has no subscriber resource yet, so Terraform cannot wire the new bus to a
Lambda function end to end. That is another reason this page uses the Classic bus. See
[Custom event buses](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-custom-bus.html)
and the
[migration guide](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-custom-bus-migrate.html).

:::

## 1. EventBridge, SNS, SQS, or a direct invoke?

| Need | Pick | Why |
| --- | --- | --- |
| Many consumers, each wanting a different subset of events, filtered on content | EventBridge | Rules filter on any field of the event; one event can fan out to up to 5 targets per rule and to many rules |
| Simple fan-out of every message to many subscribers, high throughput | SNS | Push based, subscription filter policies, FIFO topics if you need ordering |
| One consumer that pulls at its own pace, buffering, or strict ordering | SQS | Messages persist up to 14 days; FIFO queues give ordering |
| One caller needs the result right now | Direct invoke (synchronous) | No broker; the caller gets the response or the error |

The AWS decision guide describes EventBridge delivery to targets as at least once, with no
ordering guarantee, and EventBridge does not keep events for you unless you add an archive. If
you need a durable buffer in front of a slow consumer, put an SQS queue between the rule and the
function.

## 2. Architecture

```mermaid
flowchart LR
    Producer[Order service] -->|PutEvents| Bus[Custom bus: orders]
    Bus --> Archive[(Archive: orders-archive)]
    Bus --> Rule[Rule: order-placed-to-processor]
    Rule -->|asynchronous Invoke| Queue[Lambda internal async queue]
    Rule -.->|delivery failed| RuleDLQ[SQS: order-placed-rule-dlq]
    Queue --> Fn[Lambda: order-processor]
    Fn --> Table[(DynamoDB: idempotency table)]
    Fn -.->|retries exhausted| OnFailure[SQS: order-processor-failures]
```

The two dotted arrows are the two failure paths. Section 6 explains which failures go where.

## 3. The event envelope and a domain event

Every event on a bus has the same top-level envelope. The producer sets `source`, `detail-type`,
and `detail`; EventBridge fills in the rest, including a unique `id` per event.

```json
{
  "version": "0",
  "id": "6a7e8feb-b491-4cf7-a9f1-bf3703467718",
  "detail-type": "OrderPlaced",
  "source": "com.example.orders",
  "account": "111122223333",
  "time": "2026-12-22T04:00:00Z",
  "region": "ap-east-1",
  "resources": [],
  "detail": {
    "schemaVersion": 1,
    "orderId": "ord-1001",
    "customerId": "cus-42",
    "total": 388.5,
    "currency": "HKD"
  }
}
```

The envelope `version` is always `"0"` and says nothing about your payload, so I put my own
`schemaVersion` inside `detail`. Consumers match on it, and a breaking change ships as
`schemaVersion: 2` alongside version 1 until every consumer has moved.

Naming rules I follow:

- `source` is a reverse-DNS name of the producing service (`com.example.orders`), which keeps it
  clearly apart from AWS service events, whose sources start with `aws.`.
- `detail-type` is a past-tense business fact (`OrderPlaced`, `OrderCancelled`), not a command.
- `detail` carries enough data for most consumers to act without calling back, but no secrets.

## 4. Default bus or custom bus

| | Default bus | Custom bus |
| --- | --- | --- |
| Exists already | Yes, one per account per Region | You create it |
| Receives AWS service events | Yes | No (route them in with a rule if needed) |
| Good for | Reacting to AWS service events | Your own application events |
| Resource policy for other accounts | Possible | Possible, scoped to one domain |

I keep application events on a custom bus per domain (`orders`, `payments`). Permissions, rules,
quotas such as rules per bus, and archives then stay scoped to that domain. Note that `PutEvents`
to a bus name that does not exist still returns HTTP 200 and the event is silently dropped, so a
typo in `EventBusName` will not show up in `FailedEntryCount`.

## 5. Event patterns

A rule's event pattern is JSON that mirrors the event. Fields at the same level are combined with
AND, values in an array are OR, and comparison operators work on leaf values. The pattern I use
for the processor:

```json
{
  "source": ["com.example.orders"],
  "detail-type": ["OrderPlaced"],
  "detail": {
    "schemaVersion": [1]
  }
}
```

The operators I actually reach for, all supported on event bus rules:

| Operator | Example |
| --- | --- |
| Prefix | `"orderId": [{ "prefix": "ord-" }]` |
| Suffix | `"fileName": [{ "suffix": ".csv" }]` |
| Anything-but | `"channel": [{ "anything-but": ["test", "load-test"] }]` |
| Numeric range | `"total": [{ "numeric": [">", 0, "<=", 10000] }]` |
| Exists | `"couponCode": [{ "exists": true }]` |
| Equals, ignore case | `"currency": [{ "equals-ignore-case": "hkd" }]` |
| Wildcard | `"region": [{ "wildcard": "ap-*" }]` |
| Or across fields | `"$or": [{ "total": [{ "numeric": [">", 5000] }] }, { "vip": [true] }]` |

Things that bite:

- Always match on `source` and `detail-type`. A pattern that matches only on `detail` fields can
  catch unrelated events that happen to share a field name.
- Numeric matching compares 64-bit doubles. Integers are exact only up to 2^53, so match IDs as
  strings.
- Wildcard, and anything-but combined with prefix, suffix, ignore case, or wildcard, work on event
  bus rules but not in EventBridge Pipes filters, according to the comparison operators table.
- The default pattern size quota is 2,048 characters per pattern, and there is a quota of 30 rules
  containing wildcards per bus.
- Never let a function publish an event that its own rule matches. That is an infinite loop that
  you pay for.

## 6. Lambda as a target, and the two retry layers

### Invocation and permission

An event bus rule invokes Lambda **asynchronously**. Lambda puts the event on its internal queue
and immediately returns success to EventBridge. From EventBridge's point of view the delivery
succeeded as soon as the event is queued. Whether your handler then returns an error is something
EventBridge never sees.

EventBridge needs permission to invoke the function. I grant it with a resource-based policy
statement (`aws_lambda_permission`), principal `events.amazonaws.com`, and `source_arn` set to the
rule ARN. For a rule on a custom bus the ARN includes the bus name, for example
`arn:aws:events:ap-east-1:111122223333:rule/orders/order-placed-to-processor`. Without
`source_arn`, any rule in any account could potentially invoke the function.

### Two layers, two sets of knobs

| | Layer 1: EventBridge to Lambda | Layer 2: Lambda to your handler |
| --- | --- | --- |
| What fails here | EventBridge cannot hand the event to the Lambda `Invoke` API (for example throttling, the service is unavailable, a network error) | Your handler returns an error, times out, or crashes |
| Default retries | Up to 24 hours and 185 attempts, exponential backoff with jitter | 2 retries (1 minute, then 2 minutes); throttles and system errors are retried for up to 6 hours |
| Configure with | Target `retry_policy`: maximum event age 60 to 86,400 seconds, maximum retry attempts 0 to 185 | `aws_lambda_function_event_invoke_config`: maximum event age 60 to 21,600 seconds, maximum retry attempts 0 to 2 |
| When retries run out | Event goes to the **target DLQ** (standard SQS queue in the same Region), or is dropped if none is set | Event goes to the **on-failure destination** (SQS, SNS, S3, Lambda, or an event bus) or the function's DLQ, or is dropped |
| Errors that skip retries | Permission errors and a missing target go straight to the DLQ | Not applicable |
| Metric for loss | `InvocationsSentToDlq`, `InvocationsFailedToBeSentToDlq` | `AsyncEventsDropped`, `DestinationDeliveryFailures` |

So a handler bug never reaches the target DLQ. It is retried by Lambda twice and then lands in the
on-failure destination. Configure **both** layers, otherwise one class of failure is silently
dropped:

- **Target DLQ** on the EventBridge target. The queue policy must allow `events.amazonaws.com` to
  call `sqs:SendMessage`, conditioned on the rule ARN. The console adds this for you; with
  Terraform you write it yourself. Each DLQ message carries attributes such as `RULE_ARN`,
  `TARGET_ARN`, `ERROR_CODE`, `ERROR_MESSAGE`, `EXHAUSTED_RETRY_CONDITION`, and `RETRY_ATTEMPTS`.
- **On-failure destination** on the function. The function's execution role needs permission to
  write to it (for an SQS destination, `sqs:SendMessage`). I prefer destinations over the older
  function DLQ because the record includes the request, the response, and the error.

I lower the EventBridge layer from 24 hours to one hour: if Lambda cannot accept events for an
hour, I want them in the DLQ and an alarm, not a silent backlog.

## 7. At-least-once delivery and idempotency

Duplicates come from at least three places: EventBridge delivers at least once, Lambda's internal
queue is eventually consistent and can invoke a function more than once for one event even with
no errors, and Lambda retries a failed handler. On top of that, a producer that retries a
`PutEvents` call publishes a new event with a **new** `id`.

So the handler must be idempotent. My rules:

- Use a **business key** (`OrderPlaced#ord-1001`) when the producer may retry, and the event
  `id` only when you are sure the same event is never republished.
- Claim the key with a DynamoDB `PutItem` and `attribute_not_exists(pk)`. If the condition fails,
  the work was already claimed: log and return `nil`, so Lambda does not retry it.
- If the side effect fails, delete the claim and return the error, so the retry can run again.
- Give the claim a TTL attribute longer than the longest retry window (6 hours for Lambda, plus
  the EventBridge layer). I use 7 days.

One gap remains: if the function crashes or times out after the claim, `Release` never runs. With
`timeout = 10` a slow downstream call is enough. The Lambda retry then finds the claim, treats
the event as a duplicate, and returns `nil`, so the event is lost **silently**: nothing reaches
the on-failure queue and no alarm fires. The code below keeps the simple version. Where that
matters, either make the side effect itself conditional (for example, a conditional write on the
order record), or claim with a short lease and record completion only after success:

- Claim with `status = in_progress` and a `leaseUntil` that is longer than the function timeout
  but shorter than the timeout plus Lambda's first retry delay of about 1 minute (30 seconds here).
- Use the condition `attribute_not_exists(pk) OR (#status = :inProgress AND leaseUntil < :now)`,
  so a retry can take over an expired lease.
- After the side effect succeeds, update the item to `status = done` with the 7-day TTL.

Do not rely on DynamoDB TTL to end a lease: TTL deletes expired items in the background,
typically within a few days of expiry.

## 8. Input transformer, briefly

A target can reshape the event before delivery. `input_paths` extracts up to 100 variables with
JSONPath, and `input_template` builds the payload. String variables do not need quotes, because
EventBridge adds them; variables that point at objects or arrays must not be quoted. Predefined
variables such as `<aws.events.rule-name>` and `<aws.events.event.json>` are also available.

```hcl
  input_transformer {
    input_paths = {
      orderId = "$.detail.orderId"
      total   = "$.detail.total"
    }
    input_template = <<-EOT
      {"orderId": <orderId>, "total": <total>, "rule": <aws.events.rule-name>}
    EOT
  }
```

I avoid it for Lambda targets. The handler then no longer receives the standard envelope, so the
`events.EventBridgeEvent` type and the event `id` are gone, and the transformed shape is a hidden
contract that lives in Terraform. It is more useful for targets you do not control, such as API
destinations.

## 9. Go code

### Consumer

`github.com/aws/aws-lambda-go/events` provides `EventBridgeEvent`, an alias of
`CloudWatchEvent`. `Detail` is a `json.RawMessage`, so the handler decodes it into a typed struct.

```go
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"strconv"
	"time"

	"github.com/aws/aws-lambda-go/events"
	"github.com/aws/aws-lambda-go/lambda"
	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb/types"
)

// OrderPlaced is the detail payload of the OrderPlaced event.
type OrderPlaced struct {
	SchemaVersion int     `json:"schemaVersion"`
	OrderID       string  `json:"orderId"`
	CustomerID    string  `json:"customerId"`
	Total         float64 `json:"total"`
	Currency      string  `json:"currency"`
}

// ErrDuplicate means another invocation already claimed this key.
var ErrDuplicate = errors.New("duplicate event")

// Deduper claims an idempotency key before the side effect runs.
type Deduper interface {
	Claim(ctx context.Context, key string) error
	Release(ctx context.Context, key string) error
}

type dynamoDeduper struct {
	client *dynamodb.Client
	table  string
	ttl    time.Duration
}

func (d dynamoDeduper) Claim(ctx context.Context, key string) error {
	expiresAt := strconv.FormatInt(time.Now().Add(d.ttl).Unix(), 10)
	_, err := d.client.PutItem(ctx, &dynamodb.PutItemInput{
		TableName: aws.String(d.table),
		Item: map[string]types.AttributeValue{
			"pk":        &types.AttributeValueMemberS{Value: key},
			"expiresAt": &types.AttributeValueMemberN{Value: expiresAt},
		},
		ConditionExpression: aws.String("attribute_not_exists(pk)"),
	})
	var ccf *types.ConditionalCheckFailedException
	if errors.As(err, &ccf) {
		return ErrDuplicate
	}
	return err
}

func (d dynamoDeduper) Release(ctx context.Context, key string) error {
	_, err := d.client.DeleteItem(ctx, &dynamodb.DeleteItemInput{
		TableName: aws.String(d.table),
		Key: map[string]types.AttributeValue{
			"pk": &types.AttributeValueMemberS{Value: key},
		},
	})
	return err
}

// Handler processes OrderPlaced events delivered by an EventBridge rule.
type Handler struct {
	Dedupe  Deduper
	Process func(ctx context.Context, o OrderPlaced) error
}

func (h Handler) Handle(ctx context.Context, ev events.EventBridgeEvent) error {
	if ev.Source != "com.example.orders" || ev.DetailType != "OrderPlaced" {
		return fmt.Errorf("event %s: unexpected %s/%s", ev.ID, ev.Source, ev.DetailType)
	}

	var o OrderPlaced
	if err := json.Unmarshal(ev.Detail, &o); err != nil {
		return fmt.Errorf("event %s: decode detail: %w", ev.ID, err)
	}
	if o.SchemaVersion != 1 {
		return fmt.Errorf("event %s: unsupported schemaVersion %d", ev.ID, o.SchemaVersion)
	}

	// Business key, not ev.ID: a producer retry creates a new event ID.
	key := "OrderPlaced#" + o.OrderID
	if err := h.Dedupe.Claim(ctx, key); err != nil {
		if errors.Is(err, ErrDuplicate) {
			slog.InfoContext(ctx, "duplicate, skipping", "eventId", ev.ID, "orderId", o.OrderID)
			return nil
		}
		return err
	}

	if err := h.Process(ctx, o); err != nil {
		// Give the claim back so the retry can run the side effect again.
		if rerr := h.Dedupe.Release(ctx, key); rerr != nil {
			return errors.Join(err, rerr)
		}
		return err
	}
	return nil
}

func processOrder(ctx context.Context, o OrderPlaced) error {
	slog.InfoContext(ctx, "processing order", "orderId", o.OrderID, "total", o.Total)
	return nil
}

func main() {
	cfg, err := config.LoadDefaultConfig(context.Background())
	if err != nil {
		slog.Error("load AWS config", "err", err)
		os.Exit(1)
	}

	h := Handler{
		Dedupe: dynamoDeduper{
			client: dynamodb.NewFromConfig(cfg),
			table:  os.Getenv("IDEMPOTENCY_TABLE"),
			ttl:    7 * 24 * time.Hour,
		},
		Process: processOrder,
	}
	lambda.Start(h.Handle)
}
```

A malformed or wrong-version event returns an error, which costs two Lambda retries before it
lands in the on-failure queue. That is acceptable here because the rule already filters on
`schemaVersion: 1`, so these errors mean a real bug. Because `Deduper` is an interface, the
handler is easy to unit-test with an in-memory fake. This is the complete
`consumer/handler_test.go`; run it with `go test ./consumer`:

```go
package main

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/aws/aws-lambda-go/events"
)

// fakeDeduper is an in-memory Deduper for unit tests.
type fakeDeduper struct {
	claimed  map[string]bool
	released []string
}

func (f *fakeDeduper) Claim(_ context.Context, key string) error {
	if f.claimed[key] {
		return ErrDuplicate
	}
	f.claimed[key] = true
	return nil
}

func (f *fakeDeduper) Release(_ context.Context, key string) error {
	delete(f.claimed, key)
	f.released = append(f.released, key)
	return nil
}

// orderPlacedEvent is the event from section 3 with only the fields the handler reads.
func orderPlacedEvent() events.EventBridgeEvent {
	return events.EventBridgeEvent{
		ID:         "6a7e8feb-b491-4cf7-a9f1-bf3703467718",
		Source:     "com.example.orders",
		DetailType: "OrderPlaced",
		Detail: json.RawMessage(`{"schemaVersion":1,"orderId":"ord-1001",` +
			`"customerId":"cus-42","total":388.5,"currency":"HKD"}`),
	}
}

func TestDuplicateIsSkipped(t *testing.T) {
	calls := 0
	h := Handler{
		Dedupe: &fakeDeduper{claimed: map[string]bool{}},
		Process: func(_ context.Context, o OrderPlaced) error {
			calls++
			if o.OrderID != "ord-1001" || o.Total != 388.5 || o.Currency != "HKD" {
				t.Fatalf("unexpected detail %+v", o)
			}
			return nil
		},
	}
	ev := orderPlacedEvent()
	for i := 0; i < 3; i++ {
		if err := h.Handle(context.Background(), ev); err != nil {
			t.Fatal(err)
		}
	}
	if calls != 1 {
		t.Fatalf("process called %d times, want 1", calls)
	}
}
```

Build it the same way as the API Gateway page:

```bash
GOOS=linux GOARCH=arm64 CGO_ENABLED=0 go build -tags lambda.norpc -o build/bootstrap ./consumer
```

### Producer

`PutEvents` takes 1 to 10 entries, and the total size of the entries must be under 1 MB
(1,048,576 bytes). Older material quotes 256 KB; the current EventBridge guide says 1 MB. The
call can **partially fail**: it returns HTTP 200 with `FailedEntryCount` greater than zero, and
the response `Entries` are in the same order as the request, each with either an `EventId` or an
`ErrorCode` and `ErrorMessage`. Checking only `err` loses events.

```go
package producer

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/eventbridge"
	"github.com/aws/aws-sdk-go-v2/service/eventbridge/types"
)

// PutEventsAPI is the subset of *eventbridge.Client used here.
type PutEventsAPI interface {
	PutEvents(ctx context.Context, params *eventbridge.PutEventsInput,
		optFns ...func(*eventbridge.Options)) (*eventbridge.PutEventsOutput, error)
}

type OrderPlaced struct {
	SchemaVersion int     `json:"schemaVersion"`
	OrderID       string  `json:"orderId"`
	CustomerID    string  `json:"customerId"`
	Total         float64 `json:"total"`
	Currency      string  `json:"currency"`
}

func OrderPlacedEntry(busName string, o OrderPlaced) (types.PutEventsRequestEntry, error) {
	detail, err := json.Marshal(o)
	if err != nil {
		return types.PutEventsRequestEntry{}, err
	}
	return types.PutEventsRequestEntry{
		EventBusName: aws.String(busName),
		Source:       aws.String("com.example.orders"),
		DetailType:   aws.String("OrderPlaced"),
		Detail:       aws.String(string(detail)),
	}, nil
}

// retryable reports whether a failed entry is worth resending. The PutEvents
// API reference lists InternalFailure and ThrottlingException as retryable.
func retryable(code string) bool {
	return code == "InternalFailure" || code == "ThrottlingException"
}

// Publish sends up to 10 entries and resends only the entries that failed
// with a retryable error code.
func Publish(ctx context.Context, api PutEventsAPI, entries []types.PutEventsRequestEntry) error {
	if len(entries) == 0 || len(entries) > 10 {
		return fmt.Errorf("PutEvents takes 1 to 10 entries, got %d", len(entries))
	}

	const maxAttempts = 3
	pending := entries
	rejected := 0 // entries that failed with a non-retryable code
	for attempt := 1; ; attempt++ {
		out, err := api.PutEvents(ctx, &eventbridge.PutEventsInput{Entries: pending})
		if err != nil {
			return fmt.Errorf("put events: %w", err)
		}

		var retry []types.PutEventsRequestEntry
		if out.FailedEntryCount > 0 {
			// Entries in the response are in the same order as the request.
			for i, res := range out.Entries {
				if res.ErrorCode == nil {
					continue
				}
				code := aws.ToString(res.ErrorCode)
				slog.WarnContext(ctx, "entry failed",
					"code", code, "message", aws.ToString(res.ErrorMessage))
				if retryable(code) {
					retry = append(retry, pending[i])
				} else {
					rejected++
				}
			}
		}

		switch {
		case len(retry) == 0 && rejected == 0:
			return nil
		case len(retry) == 0:
			return fmt.Errorf("%d entries rejected with a non-retryable error", rejected)
		case attempt == maxAttempts:
			return fmt.Errorf("%d entries still failing after %d attempts, %d rejected",
				len(retry), attempt, rejected)
		}
		pending = retry

		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(time.Duration(attempt*attempt) * 100 * time.Millisecond):
		}
	}
}
```

Only `InternalFailure` and `ThrottlingException` are listed as retryable in the API reference.
Codes such as `MalformedDetail` or `AccessDeniedException` fail the same way again, so `Publish`
reports them instead of resending, and it does not wait after the last attempt.

A resent entry gets a new event `id`, which is why the consumer deduplicates on the order ID. If
the event must be published exactly when a database row changes, publish from a transactional
outbox or a change stream rather than calling `PutEvents` after the write.

## 10. Terraform

The whole stack: custom bus, archive, rule, target with retry policy and DLQ, the DLQ queue
policy, the Lambda permission, the idempotency table, the function with its async invoke config
and on-failure queue, and alarms. `aws_cloudwatch_event_*` is the Terraform name for EventBridge
resources.

```hcl
terraform {
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
    archive = {
      source  = "hashicorp/archive"
      version = "~> 2.0"
    }
  }
}

provider "aws" {
  region = "ap-east-1"
}

# --- Event bus, archive, rule ---

resource "aws_cloudwatch_event_bus" "orders" {
  name = "orders"
}

resource "aws_cloudwatch_event_archive" "orders" {
  name             = "orders-archive"
  event_source_arn = aws_cloudwatch_event_bus.orders.arn
  retention_days   = 30
}

resource "aws_cloudwatch_event_rule" "order_placed" {
  name           = "order-placed-to-processor"
  event_bus_name = aws_cloudwatch_event_bus.orders.name
  event_pattern = jsonencode({
    source        = ["com.example.orders"]
    "detail-type" = ["OrderPlaced"]
    detail = {
      schemaVersion = [1]
    }
  })
}

# --- Target DLQ (EventBridge layer) ---

resource "aws_sqs_queue" "rule_dlq" {
  name                      = "order-placed-rule-dlq"
  message_retention_seconds = 1209600
}

resource "aws_sqs_queue_policy" "rule_dlq" {
  queue_url = aws_sqs_queue.rule_dlq.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "events.amazonaws.com" }
      Action    = "sqs:SendMessage"
      Resource  = aws_sqs_queue.rule_dlq.arn
      Condition = {
        ArnEquals = { "aws:SourceArn" = aws_cloudwatch_event_rule.order_placed.arn }
      }
    }]
  })
}

resource "aws_cloudwatch_event_target" "processor" {
  rule           = aws_cloudwatch_event_rule.order_placed.name
  event_bus_name = aws_cloudwatch_event_bus.orders.name
  target_id      = "order-processor"
  arn            = aws_lambda_function.processor.arn

  retry_policy {
    maximum_event_age_in_seconds = 3600
    maximum_retry_attempts       = 10
  }

  dead_letter_config {
    arn = aws_sqs_queue.rule_dlq.arn
  }
}

resource "aws_lambda_permission" "eventbridge" {
  statement_id  = "AllowEventBridgeOrderPlaced"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.processor.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.order_placed.arn
}

# --- Idempotency table ---

resource "aws_dynamodb_table" "idempotency" {
  name         = "order-processor-idempotency"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "pk"

  attribute {
    name = "pk"
    type = "S"
  }

  ttl {
    attribute_name = "expiresAt"
    enabled        = true
  }
}

# --- Lambda function ---

data "archive_file" "lambda_zip" {
  type        = "zip"
  source_file = "${path.module}/build/bootstrap"
  output_path = "${path.module}/build/order-processor.zip"
}

resource "aws_iam_role" "processor" {
  name = "order-processor-role"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy_attachment" "basic" {
  role       = aws_iam_role.processor.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

resource "aws_iam_role_policy" "processor" {
  name = "order-processor"
  role = aws_iam_role.processor.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["dynamodb:PutItem", "dynamodb:DeleteItem"]
        Resource = aws_dynamodb_table.idempotency.arn
      },
      {
        Effect   = "Allow"
        Action   = "sqs:SendMessage"
        Resource = aws_sqs_queue.processor_failures.arn
      }
    ]
  })
}

resource "aws_lambda_function" "processor" {
  function_name    = "order-processor"
  role             = aws_iam_role.processor.arn
  runtime          = "provided.al2023"
  handler          = "bootstrap"
  architectures    = ["arm64"]
  filename         = data.archive_file.lambda_zip.output_path
  source_code_hash = data.archive_file.lambda_zip.output_base64sha256
  timeout          = 10
  memory_size      = 128

  environment {
    variables = {
      IDEMPOTENCY_TABLE = aws_dynamodb_table.idempotency.name
    }
  }
}

# --- Async invocation config (Lambda layer) ---

resource "aws_sqs_queue" "processor_failures" {
  name                      = "order-processor-failures"
  message_retention_seconds = 1209600
}

resource "aws_lambda_function_event_invoke_config" "processor" {
  function_name                = aws_lambda_function.processor.function_name
  maximum_event_age_in_seconds = 3600
  maximum_retry_attempts       = 2

  destination_config {
    on_failure {
      destination = aws_sqs_queue.processor_failures.arn
    }
  }
}

# --- Alarms ---

resource "aws_cloudwatch_metric_alarm" "queue_not_empty" {
  for_each = {
    rule-dlq         = aws_sqs_queue.rule_dlq.name
    processor-failed = aws_sqs_queue.processor_failures.name
  }

  alarm_name          = "orders-${each.key}-not-empty"
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateNumberOfMessagesVisible"
  dimensions          = { QueueName = each.value }
  statistic           = "Maximum"
  period              = 300
  evaluation_periods  = 1
  comparison_operator = "GreaterThanThreshold"
  threshold           = 0
  treat_missing_data  = "notBreaching"
}

resource "aws_cloudwatch_metric_alarm" "async_events_dropped" {
  alarm_name          = "order-processor-async-events-dropped"
  namespace           = "AWS/Lambda"
  metric_name         = "AsyncEventsDropped"
  dimensions          = { FunctionName = aws_lambda_function.processor.function_name }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  comparison_operator = "GreaterThanThreshold"
  threshold           = 0
  treat_missing_data  = "notBreaching"
}
```

Notes on the choices:

- The target DLQ must be a **standard** queue in the same Region as the rule; FIFO queues are not
  supported. Both queues keep messages for 14 days, the SQS maximum, which gives time to
  investigate and redrive.
- `event_pattern` is built with `jsonencode`, so `"detail-type"` needs quotes because of the
  hyphen.
- `schedule_expression` on `aws_cloudwatch_event_rule` only works on the default bus. For
  schedules use EventBridge Scheduler, as on the
  [cold starts page](/docs/cloud/aws/serverless/lambda-cold-starts).
- The archive takes an optional `event_pattern` to archive only some events, and `retention_days`
  (omit it to keep events indefinitely). Archived events arrive with a delay, so AWS suggests
  waiting about 10 minutes before replaying a window. A replay sends events back only to the
  source bus, optionally to selected rules, and not in order. Replayed events carry a
  `replay-name` field, which you can match on if a consumer must ignore replays.

## 11. Testing

Test a pattern without deploying anything with `TestEventPattern`. The test event must include
`id`, `account`, `source`, `time`, `region`, `resources`, and `detail-type`, so I reuse the
event from section 3 saved as `event.json` and the pattern from section 5 saved as
`pattern.json`:

```bash
aws events test-event-pattern \
  --region ap-east-1 \
  --event-pattern file://pattern.json \
  --event file://event.json
```

The response is `{"Result": true}` or `{"Result": false}`. I keep one positive and one negative
event per rule in the repository and run this in CI.

Send a real event to the deployed bus:

```bash
aws events put-events --region ap-east-1 --entries file://entries.json
```

```json
[
  {
    "EventBusName": "orders",
    "Source": "com.example.orders",
    "DetailType": "OrderPlaced",
    "Detail": "{\"schemaVersion\":1,\"orderId\":\"ord-1001\",\"customerId\":\"cus-42\",\"total\":388.5,\"currency\":\"HKD\"}"
  }
]
```

Check that `FailedEntryCount` is `0`, then follow the function log:

```bash
aws logs tail /aws/lambda/order-processor --region ap-east-1 --follow
```

Run `put-events` twice with the same `orderId` and you should see one "processing order" line and
one "duplicate, skipping" line. To see the failure path, make `processOrder` return an error,
send one event, and after the two Lambda retries (about 3 minutes) read the on-failure queue:

```bash
aws sqs receive-message --region ap-east-1 \
  --queue-url https://sqs.ap-east-1.amazonaws.com/111122223333/order-processor-failures \
  --message-attribute-names All
```

## 12. Observability

| Metric | Namespace | What it tells you |
| --- | --- | --- |
| `MatchedEvents` (dimensions `EventBusName`, `RuleName`) | AWS/Events | The rule matches what you expect; zero after a deploy usually means a pattern typo |
| `FailedInvocations` | AWS/Events | Invocations that failed permanently, not counting retries that later succeeded |
| `RetryInvocationAttempts` | AWS/Events | EventBridge is retrying deliveries to the target |
| `InvocationsSentToDlq`, `InvocationsFailedToBeSentToDlq` | AWS/Events | Layer 1 loss, and a broken DLQ policy |
| `IngestiontoInvocationStartLatency` | AWS/Events | Delay from ingestion to first target invocation |
| `PutEventsFailedEntriesCount` | AWS/Events | Producer-side partial failures |
| `Errors`, `Throttles` | AWS/Lambda | Handler failures and concurrency limits |
| `AsyncEventAge` | AWS/Lambda | Events are waiting in Lambda's queue; rising means a backlog |
| `AsyncEventsDropped`, `DestinationDeliveryFailures` | AWS/Lambda | Layer 2 loss, and a broken destination |
| `ApproximateNumberOfMessagesVisible` | AWS/SQS | Something is sitting in a DLQ or failure queue |

Several EventBridge metrics, such as `InvocationsSentToDlq`, are only sent when they are not zero,
so alarms on them need `treat_missing_data = "notBreaching"`. On a custom bus the rule metrics
carry both `EventBusName` and `RuleName` dimensions. The alarms I always create are the two
"queue not empty" alarms and `AsyncEventsDropped`, as in the Terraform above.

## 13. Cross-account and cross-Region, briefly

- **Cross-account**: the receiver's bus policy allows `events:PutEvents` from the sender, and the
  sender's rule targets the receiver's bus ARN. Events are not forwarded on to a third account.
- **Cross-Region**: a rule can target a bus in another Region only for supported destination
  Regions; check the cross-Region page before relying on `ap-east-1` to `ap-southeast-1`.

## 14. Schema registry, briefly

The schema registry stores OpenAPI 3 and JSONSchema Draft4 schemas, and discovery infers them from
events on a bus. I did not confirm Go code bindings, so I write the Go structs by hand.

## 15. Quotas and Region availability

Classic bus quotas per account per Region, from the EventBridge quotas page:

| Quota | Value | Adjustable |
| --- | --- | --- |
| Event buses | 100 | Yes |
| Rules per bus | 300 | Yes |
| Targets per rule | 5 | No |
| Event pattern size | 2,048 characters | Yes |
| Rules containing wildcards | 30 per bus | No |
| Entries per `PutEvents` request | 10 | API limit |
| `PutEvents` request size | Under 1 MB in total | API limit |
| `PutEvents` TPS | `ap-east-1`: 600, `ap-southeast-1`: 1,200 | Yes |
| Invocations TPS | `ap-east-1`: 1,100, `ap-southeast-1`: 2,250 | Yes |

When the invocations quota is reached, invocations are throttled, which means delayed, not
dropped. The Lambda side has its own limit: an asynchronous invocation payload is at most 1 MB,
and the delivered event is always larger than the `PutEvents` entry because of the envelope. My
own inference, not stated by AWS: keep events well under 1 MB and put large payloads in S3 with a
reference in `detail`.

Region availability, from the EventBridge feature availability page: everything this page uses is
available in both `ap-east-1` and `ap-southeast-1`, but EventBridge global endpoints (automatic
Regional failover) are not available in `ap-east-1`.

## 16. Common mistakes

| Mistake | Symptom | Fix |
| --- | --- | --- |
| Checking only `err` from `PutEvents` | Events silently missing | Check `FailedEntryCount` and resend failed entries |
| Typo in `EventBusName` | `PutEvents` succeeds, nothing happens | Verify the bus exists; watch `MatchedEvents` |
| No `aws_lambda_permission`, or wrong `source_arn` | Events go straight to the target DLQ, Lambda never runs | Permission with principal `events.amazonaws.com` and the rule ARN |
| Target DLQ without a queue policy | `InvocationsFailedToBeSentToDlq` | Queue policy allowing `events.amazonaws.com` with `aws:SourceArn` |
| Expecting handler errors in the target DLQ | DLQ empty while orders fail | Add an on-failure destination on the function |
| Non-idempotent handler | Double charges or duplicate emails | Claim a business key with a conditional write |
| Deduplicating on event `id` when the producer retries | Duplicates still processed | Use a business key |
| Pattern without `source` and `detail-type` | Unrelated events trigger the function | Always match both |
| Function publishes an event its own rule matches | Runaway invocations and cost | Different `detail-type`, or exclude it with `anything-but` |
| FIFO queue as the target DLQ | Not supported | Use a standard queue |

## 17. Checklist

- [ ] Custom bus per domain; `source` and `detail-type` naming agreed; `schemaVersion` in `detail`.
- [ ] Every rule matches on `source` and `detail-type`; patterns tested with `test-event-pattern`.
- [ ] `aws_lambda_permission` with `source_arn` set to the rule ARN.
- [ ] Target `retry_policy` set deliberately and a standard SQS target DLQ with a queue policy.
- [ ] `aws_lambda_function_event_invoke_config` with an on-failure destination and IAM permission
      to write to it.
- [ ] Handler is idempotent on a business key with a conditional write and a TTL.
- [ ] Producer checks `FailedEntryCount` and resends only failed entries.
- [ ] Alarms on both failure queues and on `AsyncEventsDropped`.
- [ ] Archive on the bus, and a replay tested once before you need it.
- [ ] Payloads well under 1 MB; large data in S3.

## References

- [What is Amazon EventBridge?](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-what-is.html)
- [Event buses in Amazon EventBridge](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-event-bus.html)
- [Custom event buses in Amazon EventBridge](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-custom-bus.html)
- [Migrating to the new Custom Event Bus](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-custom-bus-migrate.html)
- [Amazon EventBridge feature availability by Region](https://docs.aws.amazon.com/eventbridge/latest/userguide/feature-availability.html)
- [Comparison operators for use in event patterns](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-create-pattern-operators.html)
- [Best practices for event patterns](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-patterns-best-practices.html)
- [Setting a retry policy for event bus targets](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-rule-retry-policy.html)
- [Using dead-letter queues to process undelivered events](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-rule-dlq.html)
- [Using resource-based policies for Amazon EventBridge](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-use-resource-based.html)
- [Input transformation in EventBridge](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-transform-target-input.html)
- [Archiving and replaying events](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-archive.html)
- [Sending events with PutEvents](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-putevents.html)
- [Sending and receiving events between AWS accounts](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-cross-account.html)
- [Sending and receiving events between AWS Regions](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-cross-region.html)
- [Amazon EventBridge schema registry](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-schema.html)
- [Monitoring Amazon EventBridge](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-monitoring.html)
- [Amazon EventBridge quotas](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-quota.html)
- [EventBridge API: PutEvents](https://docs.aws.amazon.com/eventbridge/latest/APIReference/API_PutEvents.html)
- [EventBridge API: TestEventPattern](https://docs.aws.amazon.com/eventbridge/latest/APIReference/API_TestEventPattern.html)
- [EventBridge API: RetryPolicy](https://docs.aws.amazon.com/eventbridge/latest/APIReference/API_RetryPolicy.html)
- [EventBridge API: PutEventsResultEntry](https://docs.aws.amazon.com/eventbridge/latest/APIReference/API_PutEventsResultEntry.html)
- [Invoking a Lambda function asynchronously](https://docs.aws.amazon.com/lambda/latest/dg/invocation-async.html)
- [How Lambda handles errors and retries with asynchronous invocation](https://docs.aws.amazon.com/lambda/latest/dg/invocation-async-error-handling.html)
- [Configuring error handling for Lambda asynchronous invocation](https://docs.aws.amazon.com/lambda/latest/dg/invocation-async-configuring.html)
- [Capturing records of Lambda asynchronous invocations](https://docs.aws.amazon.com/lambda/latest/dg/invocation-async-retain-records.html)
- [Invoking Lambda with events from other AWS services](https://docs.aws.amazon.com/lambda/latest/dg/lambda-services.html)
- [Types of metrics for Lambda functions](https://docs.aws.amazon.com/lambda/latest/dg/monitoring-metrics-types.html)
- [Lambda quotas](https://docs.aws.amazon.com/lambda/latest/dg/gettingstarted-limits.html)
- [Define Lambda function handlers in Go](https://docs.aws.amazon.com/lambda/latest/dg/golang-handler.html)
- [Using time to live (TTL) in DynamoDB](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/TTL.html)
- [Choosing between Amazon SQS, Amazon SNS, and Amazon EventBridge](https://docs.aws.amazon.com/decision-guides/latest/sns-or-sqs-or-eventbridge/sns-or-sqs-or-eventbridge.html)
- [aws-lambda-go events package](https://pkg.go.dev/github.com/aws/aws-lambda-go/events)
- [AWS SDK for Go v2: eventbridge package](https://pkg.go.dev/github.com/aws/aws-sdk-go-v2/service/eventbridge)
- [Terraform: aws_eventbridgev2_event_bus](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/eventbridgev2_event_bus)
- [Terraform: aws_cloudwatch_event_target](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/cloudwatch_event_target)
- [Terraform: aws_cloudwatch_event_archive](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/cloudwatch_event_archive)
- [Terraform: aws_lambda_function_event_invoke_config](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/lambda_function_event_invoke_config)
