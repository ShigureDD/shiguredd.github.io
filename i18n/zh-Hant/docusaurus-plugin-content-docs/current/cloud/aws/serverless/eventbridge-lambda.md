---
sidebar_position: 3
description: 我如何在 Amazon EventBridge 事件匯流排（Event Bus）上建置事件驅動的 AWS Lambda 函式，涵蓋事件模式、兩層重試、無效信件佇列（DLQ）、冪等性、封存與重播，附 Terraform 與 Go 範例。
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

# 使用 Amazon EventBridge 建置事件驅動 Lambda

這是我把 Go Lambda 函式接到 Amazon EventBridge 事件匯流排的做法：生產者發佈一個領域事件（Domain Event），規則（Rule）比對到它，EventBridge 就調用函式。程式碼不長，真正需要小心的是失敗處理，因為事件匯流排與你的 Handler 之間有**兩層獨立的重試機制**，而兩層都可能把同一個事件送達多於一次。

本文延續 [使用 Terraform 建置 Go + AWS Lambda + API Gateway](/docs/cloud/aws/serverless/lambda-go-api-gateway-terraform)，沿用同一套技術棧：在 `provided.al2023`（arm64）上執行的 Go 執行檔，以及 Terraform。本文不討論排程。EventBridge Scheduler 與定時預熱 Ping 已在 [預防 AWS Lambda 冷啟動](/docs/cloud/aws/serverless/lambda-cold-starts) 介紹。

範例使用帳號 ID `111122223333`、區域 `ap-east-1`（香港）、名為 `orders` 的自訂匯流排，以及名為 `order-processor` 的函式。除特別註明外，內容同樣適用於 `ap-southeast-1`（新加坡）。

:::note 兩種自訂匯流排

AWS 現在提供兩種自訂匯流排。**Custom Event Bus - Classic** 以**規則與目標（Target）**路由事件；本文介紹的正是這個模型，也是 Terraform 資源 `aws_cloudwatch_event_bus`、`aws_cloudwatch_event_rule` 與 `aws_cloudwatch_event_target` 所管理的對象。較新的 **Custom Event Bus** 以訂閱者（Subscriber）取代規則，並加入事件保留、順序傳遞與重播，AWS 建議新應用程式採用它。在遷移指南中，規則目標會變成訂閱者，目標 DLQ 會變成 `OnFailureConfiguration`，封存會變成保留設定，輸入轉換器則變成 JSONata。決定是否遷移前要留意兩個差異：萬用字元模式不會沿用；訂閱者預設只會重試失敗的傳遞 300 秒及 5 次，而 Classic 目標是 24 小時及 185 次。AWS Provider 在 v6.75.0（2026 年 12 月）加入了 `aws_eventbridgev2_event_bus`，但目前還沒有訂閱者資源，因此 Terraform 無法端到端地把新匯流排接到 Lambda 函式。這也是本文採用 Classic 匯流排的另一個原因。詳見 [Custom event buses](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-custom-bus.html) 與 [遷移指南](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-custom-bus-migrate.html)。

:::

## 1. EventBridge、SNS、SQS，還是直接調用？

| 需求 | 選擇 | 原因 |
| --- | --- | --- |
| 多個消費者，各自只想要按內容篩選後的部分事件 | EventBridge | 規則可按事件任何欄位篩選；一個事件可透過每條規則最多 5 個目標及多條規則分發出去 |
| 把每則訊息簡單地分發給大量訂閱者，吞吐量高 | SNS | 推送模式，支援訂閱篩選政策，需要順序時可用 FIFO 主題 |
| 單一消費者按自己的節奏拉取、需要緩衝或嚴格順序 | SQS | 訊息最多保留 14 天；FIFO 佇列提供順序保證 |
| 呼叫端需要即時取得結果 | 直接調用（同步） | 沒有中介；呼叫端直接取得回應或錯誤 |

AWS 決策指南指出，EventBridge 對目標的傳遞是至少一次（At-least-once），不保證順序，而且除非你加上封存，EventBridge 不會替你保存事件。若慢速消費者前面需要一個持久的緩衝區，請在規則與函式之間加入 SQS 佇列。

## 2. 架構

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

兩條虛線箭咀就是兩條失敗路徑。第 6 節會解釋哪種失敗走哪一條。

## 3. 事件信封與領域事件

匯流排上每個事件都有相同的頂層信封（Envelope）。生產者設定 `source`、`detail-type` 與 `detail`，其餘欄位由 EventBridge 填入，包括每個事件獨一無二的 `id`。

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

信封中的 `version` 永遠是 `"0"`，與你的資料內容無關，所以我在 `detail` 裡放自己的 `schemaVersion`。消費者會按它比對；不相容的變更會以 `schemaVersion: 2` 發佈，並與版本 1 並存，直到所有消費者都遷移完成。

我遵守的命名規則：

- `source` 使用生產服務的反向 DNS 名稱（`com.example.orders`），清楚區分於來源以 `aws.` 開頭的 AWS 服務事件。
- `detail-type` 是過去式的業務事實（`OrderPlaced`、`OrderCancelled`），而不是命令。
- `detail` 帶有足夠資料，讓大部分消費者無需回頭查詢就能處理，但不要放機密資料。

## 4. 預設匯流排還是自訂匯流排

| | 預設匯流排 | 自訂匯流排 |
| --- | --- | --- |
| 是否已存在 | 是，每個帳號每個區域一個 | 需要自行建立 |
| 接收 AWS 服務事件 | 是 | 否（如有需要，可用規則轉送進來） |
| 適合用途 | 回應 AWS 服務事件 | 你自己的應用程式事件 |
| 供其他帳號使用的資源政策 | 可以 | 可以，且範圍限於單一領域 |

我會為每個領域建立一條自訂匯流排（`orders`、`payments`），讓權限、規則、每條匯流排的規則數等配額，以及封存都限於該領域。注意：對不存在的匯流排名稱呼叫 `PutEvents` 仍會回傳 HTTP 200，事件會被靜默丟棄，所以 `EventBusName` 打錯字並不會反映在 `FailedEntryCount`。

## 5. 事件模式

規則的事件模式（Event Pattern）是一段與事件結構對應的 JSON。同一層的欄位以 AND 組合，陣列中的值是 OR，比較運算子只作用於葉節點的值。處理器使用的模式如下：

```json
{
  "source": ["com.example.orders"],
  "detail-type": ["OrderPlaced"],
  "detail": {
    "schemaVersion": [1]
  }
}
```

我實際常用的運算子，全部都支援事件匯流排規則：

| 運算子 | 範例 |
| --- | --- |
| 前綴（Prefix） | `"orderId": [{ "prefix": "ord-" }]` |
| 後綴（Suffix） | `"fileName": [{ "suffix": ".csv" }]` |
| 排除（Anything-but） | `"channel": [{ "anything-but": ["test", "load-test"] }]` |
| 數值範圍 | `"total": [{ "numeric": [">", 0, "<=", 10000] }]` |
| 存在（Exists） | `"couponCode": [{ "exists": true }]` |
| 忽略大小寫相等 | `"currency": [{ "equals-ignore-case": "hkd" }]` |
| 萬用字元（Wildcard） | `"region": [{ "wildcard": "ap-*" }]` |
| 跨欄位 OR | `"$or": [{ "total": [{ "numeric": [">", 5000] }] }, { "vip": [true] }]` |

容易踩中的地方：

- 一定要比對 `source` 與 `detail-type`。只比對 `detail` 欄位的模式，可能會攔截到剛好有同名欄位的無關事件。
- 數值比對以 64 位元雙精度浮點數比較，整數只在 2^53 以內才精確，所以 ID 請以字串比對。
- 根據比較運算子一覽表，萬用字元，以及排除比對搭配前綴、後綴、忽略大小寫或萬用字元的用法，只適用於事件匯流排規則，EventBridge Pipes 的篩選器並不支援。
- 每個模式的預設大小配額為 2,048 個字元，而每條匯流排含萬用字元的規則上限為 30 條。
- 絕對不要讓函式發佈一個會被自己的規則比對到的事件。這會形成無限迴圈，而且要付費。

## 6. 以 Lambda 作為目標，以及兩層重試

### 調用方式與權限

事件匯流排規則會以**非同步**方式調用 Lambda。Lambda 把事件放進內部佇列後，立即向 EventBridge 回傳成功。對 EventBridge 而言，事件一旦排入佇列，傳遞就已成功；之後你的 Handler 是否回傳錯誤，EventBridge 完全看不到。

EventBridge 需要調用函式的權限。我用資源型政策陳述式（`aws_lambda_permission`）授權，主體為 `events.amazonaws.com`，並把 `source_arn` 設為規則 ARN。自訂匯流排上的規則 ARN 包含匯流排名稱，例如 `arn:aws:events:ap-east-1:111122223333:rule/orders/order-placed-to-processor`。若不設定 `source_arn`，任何帳號的任何規則都有可能調用這個函式。

### 兩層機制，兩組設定

| | 第 1 層：EventBridge 到 Lambda | 第 2 層：Lambda 到你的 Handler |
| --- | --- | --- |
| 在這一層失敗的情況 | EventBridge 無法把事件交給 Lambda 的 `Invoke` API（例如節流、服務無法使用、網絡錯誤） | 你的 Handler 回傳錯誤、逾時或當機 |
| 預設重試 | 最多 24 小時及 185 次，指數退避加隨機抖動 | 重試 2 次（先等 1 分鐘，再等 2 分鐘）；節流與系統錯誤最多重試 6 小時 |
| 設定方式 | 目標的 `retry_policy`：事件最長存留時間 60 至 86,400 秒，最大重試次數 0 至 185 | `aws_lambda_function_event_invoke_config`：事件最長存留時間 60 至 21,600 秒，最大重試次數 0 至 2 |
| 重試用盡時 | 事件送往**目標 DLQ**（同一區域的標準 SQS 佇列）；未設定則丟棄 | 事件送往**失敗目的地（On-failure Destination）**（SQS、SNS、S3、Lambda 或事件匯流排）或函式的 DLQ；否則丟棄 |
| 不經重試的錯誤 | 權限錯誤與目標不存在會直接送往 DLQ | 不適用 |
| 反映遺失的指標 | `InvocationsSentToDlq`、`InvocationsFailedToBeSentToDlq` | `AsyncEventsDropped`、`DestinationDeliveryFailures` |

因此 Handler 的程式錯誤永遠不會到達目標 DLQ：它會由 Lambda 重試兩次，然後落入失敗目的地。**兩層都要設定**，否則其中一類失敗會被靜默丟棄：

- EventBridge 目標上的**目標 DLQ**。佇列政策必須允許 `events.amazonaws.com` 呼叫 `sqs:SendMessage`，並以規則 ARN 作為條件。主控台會自動加上這個政策；用 Terraform 時要自己寫。每則 DLQ 訊息都帶有 `RULE_ARN`、`TARGET_ARN`、`ERROR_CODE`、`ERROR_MESSAGE`、`EXHAUSTED_RETRY_CONDITION` 與 `RETRY_ATTEMPTS` 等屬性。
- 函式上的**失敗目的地**。函式的執行角色需要寫入目的地的權限（SQS 目的地需要 `sqs:SendMessage`）。比起舊式的函式 DLQ，我偏好目的地，因為記錄中包含請求、回應與錯誤。

我把 EventBridge 層的設定由 24 小時降到一小時：如果 Lambda 一小時都無法接收事件，我寧願事件進入 DLQ 並觸發告警，也不要默默累積。

## 7. 至少一次傳遞與冪等性

重複事件至少有三個來源：EventBridge 至少傳遞一次；Lambda 的內部佇列是最終一致的，即使沒有任何錯誤，也可能對同一事件調用函式多於一次；以及 Lambda 會重試失敗的 Handler。此外，生產者重試 `PutEvents` 時，發佈出去的是帶有**新** `id` 的新事件。

所以 Handler 必須具備冪等性（Idempotency）。我的規則：

- 當生產者可能重試時，使用**業務鍵**（`OrderPlaced#ord-1001`）；只有在確定同一事件永遠不會重新發佈時，才使用事件 `id`。
- 以 DynamoDB `PutItem` 加上 `attribute_not_exists(pk)` 認領這個鍵。條件失敗代表工作已被認領：記錄日誌並回傳 `nil`，Lambda 就不會重試。
- 如果副作用失敗，刪除認領記錄並回傳錯誤，讓重試可以再執行一次。
- 為認領記錄設定 TTL 屬性，時間要比最長的重試窗口更長（Lambda 為 6 小時，再加上 EventBridge 層）。我用 7 天。

仍有一個缺口：如果函式在認領之後當機或逾時，`Release` 就不會執行。在 `timeout = 10` 的設定下，一次緩慢的下游呼叫就足以觸發。之後 Lambda 重試時會找到這個認領記錄，把事件當作重複事件並回傳 `nil`，於是事件**無聲無息地**遺失：不會進入失敗佇列，也不會觸發任何告警。下面的程式碼保留簡單版本。若這點很重要，可以讓副作用本身具備條件（例如對訂單記錄做條件寫入），或以短租約認領，並只在成功後才記錄完成：

- 認領時寫入 `status = in_progress` 與 `leaseUntil`，租約要比函式逾時長，但要短於逾時加上 Lambda 首次重試延遲（約 1 分鐘）；這裡用 30 秒。
- 使用條件 `attribute_not_exists(pk) OR (#status = :inProgress AND leaseUntil < :now)`，讓重試可以接手已過期的租約。
- 副作用成功後，把項目更新為 `status = done`，並設定 7 天的 TTL。

不要依賴 DynamoDB TTL 來結束租約：TTL 會在背景刪除過期項目，通常在過期後數天內完成。

## 8. 輸入轉換器簡介

目標可以在傳遞前重塑事件。`input_paths` 以 JSONPath 擷取最多 100 個變數，`input_template` 則組合出最終資料。字串變數不需要加引號，因為 EventBridge 會自動加上；指向物件或陣列的變數則不可加引號。另外也可使用 `<aws.events.rule-name>` 與 `<aws.events.event.json>` 等預先定義的變數。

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

Lambda 目標我會避免使用它。因為 Handler 收到的不再是標準信封，`events.EventBridgeEvent` 型別與事件 `id` 都沒有了，而轉換後的結構變成一份藏在 Terraform 裡的隱性契約。它比較適合用於你無法控制的目標，例如 API 目的地（API Destination）。

## 9. Go 程式碼

### 消費者

`github.com/aws/aws-lambda-go/events` 提供 `EventBridgeEvent`，它是 `CloudWatchEvent` 的別名。`Detail` 的型別是 `json.RawMessage`，所以 Handler 會把它解碼成具型別的結構。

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

格式錯誤或版本不符的事件會回傳錯誤，這會耗用兩次 Lambda 重試，然後落入失敗佇列。這裡可以接受，因為規則已篩選 `schemaVersion: 1`，出現這類錯誤代表確實有程式錯誤。由於 `Deduper` 是介面，Handler 很容易用記憶體中的假物件做單元測試。以下是完整的 `consumer/handler_test.go`，可用 `go test ./consumer` 執行：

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

建置方式與 API Gateway 那篇相同：

```bash
GOOS=linux GOARCH=arm64 CGO_ENABLED=0 go build -tags lambda.norpc -o build/bootstrap ./consumer
```

### 生產者

`PutEvents` 每次接受 1 至 10 個項目，所有項目的總大小必須小於 1 MB（1,048,576 位元組）。較舊的資料寫的是 256 KB；目前的 EventBridge 指南寫的是 1 MB。這個呼叫可能**部分失敗**：它回傳 HTTP 200，但 `FailedEntryCount` 大於零；回應中的 `Entries` 與請求順序相同，每個項目會有 `EventId`，或者有 `ErrorCode` 與 `ErrorMessage`。只檢查 `err` 會遺失事件。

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

API 參考文件只把 `InternalFailure` 與 `ThrottlingException` 列為可重試。`MalformedDetail` 或 `AccessDeniedException` 等錯誤碼再送一次也會同樣失敗，所以 `Publish` 會回報它們而不重送，而且最後一次嘗試之後不會再等候。

重新送出的項目會得到新的事件 `id`，這就是消費者以訂單 ID 去重的原因。如果事件必須在資料庫記錄變更時準確發佈，請使用交易式寄件匣（Transactional Outbox）或變更串流發佈，而不是在寫入後才呼叫 `PutEvents`。

## 10. Terraform

完整技術棧：自訂匯流排、封存、規則、帶重試政策與 DLQ 的目標、DLQ 佇列政策、Lambda 權限、冪等性資料表、函式及其非同步調用設定與失敗佇列，以及告警。`aws_cloudwatch_event_*` 是 EventBridge 資源在 Terraform 中的名稱。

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

設定選擇說明：

- 目標 DLQ 必須是與規則同一區域的**標準**佇列，不支援 FIFO 佇列。兩個佇列都把訊息保留 14 天（SQS 的上限），讓你有時間調查和重新驅動（Redrive）。
- `event_pattern` 以 `jsonencode` 建立，因為含有連字號，`"detail-type"` 需要加上引號。
- `aws_cloudwatch_event_rule` 的 `schedule_expression` 只能用於預設匯流排。排程請使用 EventBridge Scheduler，做法見 [冷啟動那篇](/docs/cloud/aws/serverless/lambda-cold-starts)。
- 封存可選擇設定 `event_pattern`，只封存部分事件，並以 `retention_days` 設定保留天數（省略則無限期保留）。封存事件會延遲到達，因此 AWS 建議等候約 10 分鐘再重播某個時段。重播只會把事件送回來源匯流排，可選擇只送往特定規則，而且不保證順序。重播的事件帶有 `replay-name` 欄位，若消費者必須忽略重播，可以比對這個欄位。

## 11. 測試

使用 `TestEventPattern` 可以在不部署任何資源的情況下測試模式。測試事件必須包含 `id`、`account`、`source`、`time`、`region`、`resources` 與 `detail-type`，所以我重用第 3 節的事件並存成 `event.json`，第 5 節的模式則存成 `pattern.json`：

```bash
aws events test-event-pattern \
  --region ap-east-1 \
  --event-pattern file://pattern.json \
  --event file://event.json
```

回應會是 `{"Result": true}` 或 `{"Result": false}`。我會在程式庫中為每條規則保留一個應比對成功與一個應比對失敗的事件，並在 CI 中執行。

把真實事件送到已部署的匯流排：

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

確認 `FailedEntryCount` 為 `0`，然後追蹤函式日誌：

```bash
aws logs tail /aws/lambda/order-processor --region ap-east-1 --follow
```

以相同的 `orderId` 執行 `put-events` 兩次，應該會看到一行 "processing order" 與一行 "duplicate, skipping"。若要觀察失敗路徑，讓 `processOrder` 回傳錯誤，送出一個事件，在兩次 Lambda 重試後（約 3 分鐘）讀取失敗佇列：

```bash
aws sqs receive-message --region ap-east-1 \
  --queue-url https://sqs.ap-east-1.amazonaws.com/111122223333/order-processor-failures \
  --message-attribute-names All
```

## 12. 可觀察性

| 指標 | 命名空間 | 代表意義 |
| --- | --- | --- |
| `MatchedEvents`（維度 `EventBusName`、`RuleName`） | AWS/Events | 規則是否比對到預期的事件；部署後為零通常代表模式打錯字 |
| `FailedInvocations` | AWS/Events | 永久失敗的調用，不包括之後重試成功的調用 |
| `RetryInvocationAttempts` | AWS/Events | EventBridge 正在重試傳遞到目標 |
| `InvocationsSentToDlq`、`InvocationsFailedToBeSentToDlq` | AWS/Events | 第 1 層的遺失，以及損壞的 DLQ 政策 |
| `IngestiontoInvocationStartLatency` | AWS/Events | 由接收事件到首次調用目標的延遲 |
| `PutEventsFailedEntriesCount` | AWS/Events | 生產者端的部分失敗 |
| `Errors`、`Throttles` | AWS/Lambda | Handler 失敗與並行上限 |
| `AsyncEventAge` | AWS/Lambda | 事件正在 Lambda 佇列中等候；持續上升代表積壓 |
| `AsyncEventsDropped`、`DestinationDeliveryFailures` | AWS/Lambda | 第 2 層的遺失，以及損壞的目的地 |
| `ApproximateNumberOfMessagesVisible` | AWS/SQS | DLQ 或失敗佇列中有訊息 |

部分 EventBridge 指標（例如 `InvocationsSentToDlq`）只在非零時才會發送，所以針對它們的告警需要設定 `treat_missing_data = "notBreaching"`。在自訂匯流排上，規則指標同時帶有 `EventBusName` 與 `RuleName` 維度。我一定會建立的告警是上面 Terraform 中的兩個「佇列非空」告警，以及 `AsyncEventsDropped`。

## 13. 跨帳號與跨區域簡介

- **跨帳號**：接收方匯流排的政策允許傳送方呼叫 `events:PutEvents`，傳送方的規則則以接收方匯流排 ARN 為目標。事件不會再轉送到第三個帳號。
- **跨區域**：規則只能以支援的目的地區域中的匯流排為目標；在依賴 `ap-east-1` 到 `ap-southeast-1` 之前，請先查閱跨區域頁面。

## 14. 結構描述登錄檔簡介

結構描述登錄檔（Schema Registry）存放 OpenAPI 3 與 JSONSchema Draft4 結構描述，結構描述探索則可從匯流排上的事件推斷結構描述。我沒有確認是否支援 Go 程式碼繫結，所以 Go 結構是我手寫的。

## 15. 配額與區域可用性

Classic 匯流排每個帳號每個區域的配額，取自 EventBridge 配額頁面：

| 配額 | 數值 | 可調整 |
| --- | --- | --- |
| 事件匯流排 | 100 | 是 |
| 每條匯流排的規則 | 300 | 是 |
| 每條規則的目標 | 5 | 否 |
| 事件模式大小 | 2,048 個字元 | 是 |
| 含萬用字元的規則 | 每條匯流排 30 條 | 否 |
| 每次 `PutEvents` 請求的項目數 | 10 | API 限制 |
| `PutEvents` 請求大小 | 總計小於 1 MB | API 限制 |
| `PutEvents` TPS | `ap-east-1`：600，`ap-southeast-1`：1,200 | 是 |
| 調用 TPS | `ap-east-1`：1,100，`ap-southeast-1`：2,250 | 是 |

達到調用配額時，調用會被節流，意思是延遲而非丟棄。Lambda 端也有自己的上限：非同步調用的資料最大為 1 MB，而由於信封的關係，傳遞出去的事件一定比 `PutEvents` 項目更大。以下是我自己的推論，AWS 並未明言：事件應遠小於 1 MB，大型資料放在 S3，並在 `detail` 中放參照。

區域可用性取自 EventBridge 功能可用性頁面：本文用到的所有功能在 `ap-east-1` 與 `ap-southeast-1` 均有提供，但 EventBridge 全域端點（自動區域容錯移轉）在 `ap-east-1` 不提供。

## 16. 常見錯誤

| 錯誤 | 症狀 | 修正 |
| --- | --- | --- |
| `PutEvents` 只檢查 `err` | 事件無聲無息地消失 | 檢查 `FailedEntryCount` 並重送失敗項目 |
| `EventBusName` 打錯字 | `PutEvents` 成功，卻甚麼都沒發生 | 確認匯流排存在；觀察 `MatchedEvents` |
| 沒有 `aws_lambda_permission`，或 `source_arn` 錯誤 | 事件直接進入目標 DLQ，Lambda 從未執行 | 設定主體為 `events.amazonaws.com` 並使用規則 ARN 的權限 |
| 目標 DLQ 沒有佇列政策 | `InvocationsFailedToBeSentToDlq` | 佇列政策允許 `events.amazonaws.com`，並以 `aws:SourceArn` 作條件 |
| 以為 Handler 錯誤會出現在目標 DLQ | 訂單處理失敗但 DLQ 是空的 | 在函式上加入失敗目的地 |
| Handler 不具冪等性 | 重複收費或重複寄出電郵 | 以條件寫入認領業務鍵 |
| 生產者會重試時仍以事件 `id` 去重 | 重複事件仍被處理 | 改用業務鍵 |
| 模式沒有 `source` 與 `detail-type` | 無關事件觸發函式 | 一定要同時比對兩者 |
| 函式發佈會被自己規則比對到的事件 | 調用失控、費用暴增 | 使用不同的 `detail-type`，或以 `anything-but` 排除 |
| 以 FIFO 佇列作為目標 DLQ | 不支援 | 改用標準佇列 |

## 17. 檢查清單

- [ ] 每個領域一條自訂匯流排；已議定 `source` 與 `detail-type` 的命名；`detail` 中有 `schemaVersion`。
- [ ] 每條規則都比對 `source` 與 `detail-type`；模式已用 `test-event-pattern` 測試。
- [ ] `aws_lambda_permission` 的 `source_arn` 設為規則 ARN。
- [ ] 刻意設定目標 `retry_policy`，並配置帶佇列政策的標準 SQS 目標 DLQ。
- [ ] `aws_lambda_function_event_invoke_config` 設有失敗目的地，並具備寫入它的 IAM 權限。
- [ ] Handler 以業務鍵、條件寫入與 TTL 實現冪等性。
- [ ] 生產者檢查 `FailedEntryCount`，只重送失敗的項目。
- [ ] 兩個失敗佇列及 `AsyncEventsDropped` 都設有告警。
- [ ] 匯流排已設定封存，並在真正需要之前測試過一次重播。
- [ ] 資料遠小於 1 MB；大型資料放在 S3。

## 參考資料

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
