---
sidebar_position: 4
description: 輪詢與 webhook 實務：由短輪詢、長輪詢及 HTTP 回呼，到 ETag 與游標、帶抖動的退避、HMAC 簽名驗證、冪等接收端、安全的發送端、對帳以及 AWS 方案，附經測試的 Go、C# 及 Python 程式碼。
author: ShigureDD
tags:
  - Software Design
  - Architecture
  - Webhooks
  - Security
  - Reliability
  - AWS
  - C#
  - Go
  - Python
keywords:
  - polling
  - long polling
  - webhooks
  - http callbacks
  - etag
  - if-none-match
  - exponential backoff
  - jitter
  - retry-after
  - hmac signature
  - standard webhooks
  - idempotency
  - ssrf
  - eventbridge api destinations
  - 輪詢
  - 長輪詢
  - 冪等
last_update:
  date: 2026/12/22 GMT+8
  author: ShigureDD
---

import Tabs from '@theme/Tabs';
import TabItem from '@theme/TabItem';

# 輪詢與 Webhook

兩個系統需要同步一項變更：發票已付款、建置完成、貨件移動了。要麼由消費端不斷詢問（「有新東西嗎？」），即
**輪詢**（polling）；要麼由生產端在事情發生時主動呼叫消費端，即 **webhook**。本頁說明兩者如何運作、如何取捨，
以及如何把它們做得經得起重試、服務中斷、重放攻擊與惡意攻擊者。

Go（只用標準函式庫）是完整的實作：輪詢客戶端、帶隊列與工作程序的接收端，以及具 SSRF 防護的發送端。核心函式
（簽名、驗證與退避）另以 Python（只用標準函式庫）及 C#（.NET 10）在分頁中展示。每段程式碼都經過編譯與測試，
三種語言的簽名實作對相同輸入會產生相同輸出（見「測試向量」一節）。另可參考
[領域驅動設計：戰術設計](/docs/software-design/domain-driven-design-tactical) 了解領域事件與 outbox，以及
[測試驅動開發](/docs/software-design/test-driven-development) 了解本頁採用的測試風格。

## 各種模式

### 短輪詢

客戶端按固定間隔發出請求，伺服器立即回應，通常是「沒有新資料」。這是最容易建置、快取及除錯的模式，只要客戶端
能發出對外 HTTPS 呼叫就能使用。代價是大量白費的請求，以及最多一個間隔的延遲。

```mermaid
sequenceDiagram
    participant C as Client
    participant S as Server
    loop every interval
        C->>S: GET /events?after=c41 with If-None-Match e7
        alt nothing new
            S-->>C: 304 Not Modified
        else new events
            S-->>C: 200 items, next_cursor c42, ETag e8
        end
    end
```

### 長輪詢

客戶端發出請求後，伺服器會**保持連線不回應**，直至有資料或逾時，客戶端隨即重新連線。RFC 6202 指出逾時設到
120 秒也曾經可行，但 30 秒一般較為安全。延遲接近推送，但每個等待中的客戶端都佔用一條連線，伺服器亦需要機制
喚醒正確的等待請求。

```mermaid
sequenceDiagram
    participant C as Client
    participant S as Server
    C->>S: GET /events?after=c42 and wait up to 25 s
    Note over S: hold the request until an event arrives or the wait expires
    alt event arrives
        S-->>C: 200 items, next_cursor c43
    else wait expires
        S-->>C: 200 with no items
    end
    C->>S: reconnect at once with after=c43
```

### Webhook

生產端每發生一個事件，就向消費端登記的網址發出一次 HTTP POST。延遲低，亦沒有白費的請求，但消費端必須運行一個
**公開的 HTTPS 端點**，必須證明每個請求確實來自生產端，並要應付重試、重複及亂序送達。

```mermaid
sequenceDiagram
    participant P as Provider
    participant R as Receiver
    participant Q as Queue
    participant W as Worker
    P->>R: POST /webhooks with webhook-id, webhook-timestamp, webhook-signature
    R->>R: verify signature and timestamp, skip known ids
    R->>Q: enqueue
    R-->>P: 202 Accepted within a few seconds
    Q->>W: deliver
    W->>W: process idempotently
    opt timeout or non-2xx
        P->>R: retry later with the same webhook-id
    end
```

### 伺服器推送事件與 WebSocket

伺服器推送事件（Server-Sent Events，經 HTTP 的單向串流）與 WebSocket（RFC 6455，全雙工）向**已連線**的客戶端
推送，例如你自己的瀏覽器前端，適合即時儀表板與聊天。它們不能取代可能離線的後端之間的 webhook，所以常見設計是
後端之間用 webhook 或隊列，再以 SSE 或 WebSocket 推送到前端。

## 如何取捨

| 考慮因素 | 短輪詢 | 長輪詢 | Webhook |
| --- | --- | --- | --- |
| 延遲 | 最多一個間隔 | 接近即時 | 接近即時，觸發重試時較長 |
| 伺服器成本 | 大量請求，多數是空的；用 304 回應則便宜 | 每個等待中的客戶端一條開啟的連線 | 每個事件一個請求，另加重試及送達記錄的儲存 |
| 客戶端成本 | 一個計時器及少量請求 | 每條串流一條連線，加重新連線邏輯 | 公開端點、隊列、驗證及去重 |
| 防火牆與 NAT 可達性 | 只需對外 HTTPS；在 NAT 後也可用 | 只需對外 HTTPS；受代理伺服器的閒置逾時影響 | 消費端需要生產端可到達的公開 HTTPS 端點 |
| 可靠性 | 由消費端掌控；有游標便不會出現缺口 | 若使用游標，與短輪詢相同 | 生產端重試期間至少一次；重試用盡後會有缺口 |
| 順序 | 若資料流按游標排序，順序自然 | 若資料流按游標排序，順序自然 | 不保證；並行送達及重試會打亂次序 |
| 複雜度 | 低 | 中（伺服器要掛起及喚醒請求） | 雙方都高（簽名、重試、冪等、SSRF） |
| 消費端停機 | 不會遺失；由已儲存的游標繼續 | 與短輪詢相同 | 生產端只重試一段時間，之後消費端必須對帳或要求重新送達 |

經驗法則：

- **輪詢**：消費端無法公開端點、可接受數分鐘延遲、需要精確可重播的歷史，或生產端不提供 webhook。
- **Webhook**：延遲重要、事件相對於輪詢頻率很少，而且消費端能運行可靠的公開端點。
- **兩者並用**：凡是重要的事都應如此，以 webhook 求快，再定期輪詢修補 webhook 漏掉的事件（見「混合模式」一節）。

## 正確地輪詢

### 以 ETag 及 Last-Modified 發出條件請求

HTTP 本身已有「有沒有變更？」的機制（RFC 9110）。伺服器送出 `ETag` 或 `Last-Modified` 日期；客戶端在
`If-None-Match` 或 `If-Modified-Since` 中送回，沒有變更時伺服器回應不帶主體的 **304 Not Modified**。部分 API
亦會讓空輪詢更省配額：例如 GitHub 的 REST API，在請求以 `Authorization` 標頭授權時，304 不計入主要速率限制。
依賴這一點前，請先查閱供應商的文件。

應優先使用 `ETag` 而非日期，因為 `Last-Modified` 只有一秒的解析度。ETag 只屬於**一個網址**，所以下面的輪詢
客戶端在游標（亦即網址）改變時會丟棄它。

### 用游標取代時間戳

要求「游標 `c42` 之後的所有項目」，而不是「10:00 之後的所有項目」。游標是伺服器發出、在有序資料流中不透明的
位置。時間戳會因時鐘偏差、同一毫秒內的多個事件，以及延遲提交的交易而出錯。只在項目處理**之後**才儲存游標，
這樣當機時只會重讀一頁而不會跳過；亦因為會重讀，項目處理必須冪等。若回應帶有 `has_more`，就立即取下一頁。

### 帶抖動的退避與 Retry-After

輪詢失敗時，下一次嘗試前要等更久，並把等待時間隨機化，以免一群客戶端同步重試。AWS Architecture Blog 比較了
多種策略；範例採用**完全抖動**（full jitter）：在零與 `min(cap, base * 2^attempt)` 之間隨機等待，其中
`attempt` 是之前連續失敗的次數，由 0 起計。指數上限為 30，長時間中斷亦不會令運算溢位；伺服器的 `Retry-After`
亦會被限制在上限之內（輪詢客戶端為 1 小時），以免有問題或惡意的伺服器把客戶端擱置數天。

| 回應 | 輪詢客戶端的處理 |
| --- | --- |
| 200 | 處理項目、推進游標、重設失敗次數，等待正常間隔（若有 `has_more` 則不等） |
| 304 | 沒有新資料：等待正常間隔 |
| 429 或 503 帶 `Retry-After` | 按伺服器要求等待，但不超過上限。RFC 6585 定義 429；RFC 9110 容許秒數或 HTTP 日期 |
| 408、429、5xx、逾時、連線錯誤 | 以完全抖動退避 |
| 其他 4xx（400、401、403、404） | 停止並發出警報；重試無法修正錯誤的請求或已撤銷的權杖 |

<Tabs groupId="lang">
<TabItem value="go" label="Go">

```go title="go/backoff/backoff.go"
// Package backoff computes retry delays: full jitter plus Retry-After.
package backoff

import (
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// FullJitter returns a random delay in [0, min(maxDelay, base*2^attempt)).
// attempt counts previous failures from 0; the exponent is capped at 30 so
// a long outage cannot overflow the multiplication.
func FullJitter(attempt int, base, maxDelay time.Duration, rand func() float64) time.Duration {
	exp := math.Pow(2, float64(min(max(attempt, 0), 30)))
	ceiling := math.Min(float64(maxDelay), float64(base)*exp)
	return time.Duration(rand() * ceiling)
}

// RetryAfter parses a Retry-After value given as delta-seconds or an HTTP-date
// and clamps it to limit, so a hostile or buggy server cannot park the client.
func RetryAfter(value string, now time.Time, limit time.Duration) (time.Duration, bool) {
	value = strings.TrimSpace(value)
	if value == "" {
		return 0, false
	}
	if secs, err := strconv.ParseInt(value, 10, 64); err == nil && secs >= 0 {
		if secs > int64(limit/time.Second) {
			return limit, true
		}
		return time.Duration(secs) * time.Second, true
	}
	if when, err := http.ParseTime(value); err == nil {
		return min(max(0, when.Sub(now)), limit), true
	}
	return 0, false
}
```

</TabItem>
<TabItem value="python" label="Python">

```python title="python/backoff.py"
"""Retry delays: full jitter plus a clamped Retry-After."""
import email.utils
import random
import time


def full_jitter(attempt, base, max_delay, rand=random.random):
    """Random delay in [0, min(max_delay, base * 2**attempt)).

    attempt counts previous failures from 0; the exponent is capped at 30.
    """
    return rand() * min(max_delay, base * 2 ** min(max(attempt, 0), 30))


def retry_after(value, now=None, limit=3600.0):
    """Parse Retry-After (delta-seconds or HTTP-date), clamped to limit."""
    if not value:
        return None
    value = value.strip()
    if value.isascii() and value.isdigit():
        return min(float(value), limit)
    try:
        when = email.utils.parsedate_to_datetime(value)
    except (TypeError, ValueError):
        return None
    now = time.time() if now is None else now
    return min(max(0.0, when.timestamp() - now), limit)
```

</TabItem>
<TabItem value="csharp" label="C#">

```csharp title="csharp/PollHooks/Backoff.cs"
using System.Net.Http.Headers;

namespace PollHooks;

/// <summary>Retry delays: full jitter plus a clamped Retry-After.</summary>
public static class Backoff
{
    /// <summary>Random delay in [0, min(max, baseDelay * 2^attempt)).</summary>
    /// <remarks>attempt counts previous failures from 0; the exponent is capped at 30.</remarks>
    public static TimeSpan FullJitter(int attempt, TimeSpan baseDelay, TimeSpan max, Func<double> rand)
    {
        double ceiling = Math.Min(max.TotalSeconds,
            baseDelay.TotalSeconds * Math.Pow(2, Math.Clamp(attempt, 0, 30)));
        return TimeSpan.FromSeconds(rand() * ceiling);
    }

    /// <summary>Retry-After as delta-seconds or an HTTP-date, clamped to limit.</summary>
    public static TimeSpan? RetryAfter(RetryConditionHeaderValue? value, DateTimeOffset now, TimeSpan limit)
    {
        TimeSpan? wait = value switch
        {
            { Delta: { } delta } => delta,
            { Date: { } date } => date > now ? date - now : TimeSpan.Zero,
            _ => null,
        };
        return wait > limit ? limit : wait;
    }
}
```

</TabItem>
</Tabs>

### 選擇輪詢間隔

- 由業務需要的新鮮度出發。每晚一次的匯出不需要每 5 秒輪詢一次。
- 與供應商公布的速率限制保持充足距離，讓重試有空間。
- 若大量客戶端同時啟動（例如部署之後），為間隔加入少許隨機偏移。
- 長輪詢時，伺服器的等待時間要**低於路徑上每一個閒置逾時**。Application Load Balancer 預設在 60 秒後關閉閒置
  連線，API Gateway HTTP API 的整合最多 30 秒，REST API 預設 29 秒，企業代理伺服器往往更嚴格。等待 20 至 25 秒
  是常見而安全的選擇。

### Go 輪詢客戶端

```go title="go/poller/poller.go"
// Package poller polls a cursor feed with ETag, jittered backoff and Retry-After.
package poller

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand/v2"
	"net/http"
	"net/url"
	"time"

	"example.com/pollhooks/backoff"
)

var ErrFatal = errors.New("fatal poll error")

type Page struct {
	Items      []json.RawMessage `json:"items"`
	NextCursor string            `json:"next_cursor"`
	HasMore    bool              `json:"has_more"`
}

type Poller struct {
	URL                           string
	Client                        *http.Client
	Handle                        func(item json.RawMessage) error // must be idempotent
	Interval, BaseDelay, MaxDelay time.Duration
	MaxRetryAfter                 time.Duration // clamp for the server's Retry-After
	Rand                          func() float64
	Now                           func() time.Time
	Cursor, ETag                  string // persist Cursor to resume after a restart
	failures                      int    // consecutive failures, counted from 0
}

func New(feedURL string, handle func(json.RawMessage) error) *Poller {
	return &Poller{URL: feedURL, Client: &http.Client{Timeout: 10 * time.Second},
		Handle: handle, Interval: 30 * time.Second, BaseDelay: time.Second,
		MaxDelay: 5 * time.Minute, MaxRetryAfter: time.Hour, Rand: rand.Float64, Now: time.Now}
}

func (p *Poller) backoff() time.Duration {
	d := backoff.FullJitter(p.failures, p.BaseDelay, p.MaxDelay, p.Rand)
	p.failures++
	return d
}

// PollOnce makes one request and returns how long to wait before the next one.
func (p *Poller) PollOnce(ctx context.Context) (time.Duration, error) {
	u := p.URL
	if p.Cursor != "" {
		u += "?" + url.Values{"after": {p.Cursor}}.Encode()
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return 0, err
	}
	req.Header.Set("Accept", "application/json")
	if p.ETag != "" {
		req.Header.Set("If-None-Match", p.ETag)
	}
	resp, err := p.Client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return 0, ctx.Err()
		}
		return p.backoff(), nil // network error or timeout
	}
	defer resp.Body.Close()

	switch status := resp.StatusCode; {
	case status == http.StatusNotModified:
		p.failures = 0
		return p.Interval, nil
	case status == http.StatusOK:
		var page Page
		if err := json.NewDecoder(resp.Body).Decode(&page); err != nil {
			return 0, err
		}
		for _, item := range page.Items {
			if err := p.Handle(item); err != nil {
				return 0, err
			}
		}
		if page.NextCursor != "" && page.NextCursor != p.Cursor {
			p.Cursor, p.ETag = page.NextCursor, "" // new URL, new ETag
		} else {
			p.ETag = resp.Header.Get("ETag")
		}
		p.failures = 0
		if page.HasMore {
			return 0, nil
		}
		return p.Interval, nil
	case status == http.StatusTooManyRequests || status == http.StatusServiceUnavailable:
		if wait, ok := backoff.RetryAfter(resp.Header.Get("Retry-After"), p.Now(), p.MaxRetryAfter); ok {
			p.failures++
			return wait, nil
		}
		return p.backoff(), nil
	case status == http.StatusRequestTimeout || status >= 500:
		return p.backoff(), nil
	default:
		return 0, fmt.Errorf("%w: HTTP %d", ErrFatal, status)
	}
}

func (p *Poller) Run(ctx context.Context) error {
	for {
		wait, err := p.PollOnce(ctx)
		if err != nil {
			return err
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(wait):
		}
	}
}
```

## 正確地處理 Webhook：接收端

範例遵循 [Standard Webhooks](https://www.standardwebhooks.com/) 規格，這是一套開放、不依附任何供應商的 webhook
簽名與送達慣例。每個請求帶有三個標頭：

| 標頭 | 內容 |
| --- | --- |
| `webhook-id` | 唯一的訊息 ID；同一訊息每次重試都相同 |
| `webhook-timestamp` | 這次嘗試簽名時的 Unix 時間（秒） |
| `webhook-signature` | 以空格分隔的簽名清單，例如 `v1,<base64>` |

簽名是 `base64(HMAC-SHA256(secret, "<webhook-id>.<webhook-timestamp>.<raw body>"))`，密鑰則是 `whsec_` 加上
經 base64 編碼的隨機位元組。

### 驗證原始請求主體的簽名

- 對**實際收到的位元組**計算 HMAC。先解析 JSON 再序列化，會改變空白、鍵的次序或數字格式，令簽名失效。
- 以**常數時間**比較（Go 用 `hmac.Equal`，Python 用 `hmac.compare_digest`，.NET 用
  `CryptographicOperations.FixedTimeEquals`）。一般字串比較會在第一個不同的位元組停止，時間差可能洩漏預期的簽名。
- 只接受已知的簽名版本（此處為 `v1`），其餘一律忽略。
- 驗證之前，絕不解析或處理負載。

<Tabs groupId="lang">
<TabItem value="go" label="Go">

```go title="go/webhook/sig.go"
// Package webhook signs and verifies Standard Webhooks style signatures.
package webhook

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"strconv"
	"strings"
	"time"
)

const Tolerance = 5 * time.Minute

var ErrInvalid = errors.New("invalid webhook")

func DecodeSecret(secret string) ([]byte, error) {
	raw, ok := strings.CutPrefix(secret, "whsec_")
	if !ok {
		return nil, errors.New("secret must start with whsec_")
	}
	return base64.StdEncoding.DecodeString(raw)
}

func mac(key []byte, msgID, timestamp string, body []byte) []byte {
	h := hmac.New(sha256.New, key)
	h.Write([]byte(msgID + "." + timestamp + "."))
	h.Write(body)
	return h.Sum(nil)
}

// Sign returns "v1," + base64(HMAC-SHA256(key, "id.timestamp.body")).
func Sign(secret, msgID string, timestamp int64, body []byte) (string, error) {
	key, err := DecodeSecret(secret)
	if err != nil {
		return "", err
	}
	ts := strconv.FormatInt(timestamp, 10)
	return "v1," + base64.StdEncoding.EncodeToString(mac(key, msgID, ts, body)), nil
}

// Verify succeeds if any v1 signature matches any active secret and the
// timestamp is within Tolerance of now.
func Verify(secrets []string, msgID, timestamp, header string, body []byte, now time.Time) error {
	if msgID == "" || timestamp == "" || header == "" {
		return ErrInvalid
	}
	ts, err := strconv.ParseInt(timestamp, 10, 64)
	if err != nil || timestamp[0] < '0' || timestamp[0] > '9' {
		return ErrInvalid
	}
	expected := make([][]byte, 0, len(secrets))
	for _, s := range secrets {
		key, err := DecodeSecret(s)
		if err != nil {
			return err
		}
		expected = append(expected, mac(key, msgID, timestamp, body))
	}
	matched := false
	for _, entry := range strings.Split(header, " ") {
		version, value, _ := strings.Cut(entry, ",")
		if version != "v1" {
			continue
		}
		candidate, err := base64.StdEncoding.DecodeString(value)
		if err != nil {
			continue
		}
		for _, m := range expected {
			if hmac.Equal(candidate, m) { // constant time
				matched = true
			}
		}
	}
	if !matched {
		return ErrInvalid
	}
	if age := now.Sub(time.Unix(ts, 0)); age > Tolerance || age < -Tolerance {
		return ErrInvalid
	}
	return nil
}

// VerifyGitHub checks X-Hub-Signature-256: "sha256=" + hex HMAC of the raw body.
func VerifyGitHub(secret, header string, body []byte) bool {
	h := hmac.New(sha256.New, []byte(secret))
	h.Write(body)
	expected := "sha256=" + hex.EncodeToString(h.Sum(nil))
	return hmac.Equal([]byte(expected), []byte(header))
}
```

</TabItem>
<TabItem value="python" label="Python">

```python title="python/webhook_sig.py"
"""Standard Webhooks style HMAC-SHA256 signing and verification (stdlib only)."""
import base64
import binascii
import hashlib
import hmac
import time

SECRET_PREFIX = "whsec_"
TOLERANCE_SECONDS = 5 * 60


class InvalidWebhook(Exception):
    pass


def decode_secret(secret: str) -> bytes:
    if not secret.startswith(SECRET_PREFIX):
        raise ValueError("secret must start with whsec_")
    return base64.b64decode(secret[len(SECRET_PREFIX):], validate=True)


def _mac(key: bytes, msg_id: str, timestamp: str, body: bytes) -> bytes:
    signed_content = f"{msg_id}.{timestamp}.".encode() + body
    return hmac.new(key, signed_content, hashlib.sha256).digest()


def sign(secret: str, msg_id: str, timestamp: int, body: bytes) -> str:
    mac = _mac(decode_secret(secret), msg_id, str(timestamp), body)
    return "v1," + base64.b64encode(mac).decode()


def verify(secrets, msg_id, timestamp, signature_header, body: bytes,
           now=None, tolerance=TOLERANCE_SECONDS) -> None:
    """Raise InvalidWebhook unless one signature matches one active secret."""
    if not msg_id or not timestamp or not signature_header:
        raise InvalidWebhook("missing webhook headers")
    if not timestamp.isascii() or not timestamp.isdigit():
        raise InvalidWebhook("bad timestamp")
    expected = [_mac(decode_secret(s), msg_id, timestamp, body) for s in secrets]
    matched = False
    for entry in signature_header.split(" "):
        version, _, value = entry.partition(",")
        if version != "v1":
            continue
        try:
            candidate = base64.b64decode(value, validate=True)
        except binascii.Error:
            continue
        for mac in expected:
            # Constant-time compare; never use == on signatures.
            if hmac.compare_digest(candidate, mac):
                matched = True
    if not matched:
        raise InvalidWebhook("no matching signature")
    now = int(time.time()) if now is None else now
    if abs(now - int(timestamp)) > tolerance:
        raise InvalidWebhook("timestamp outside tolerance")


def verify_github(secret: str, signature_header: str, body: bytes) -> bool:
    """GitHub X-Hub-Signature-256: "sha256=" + hex HMAC-SHA256 of the raw body."""
    expected = "sha256=" + hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected.encode(), (signature_header or "").encode())
```

</TabItem>
<TabItem value="csharp" label="C#">

```csharp title="csharp/PollHooks/WebhookSignature.cs"
using System.Globalization;
using System.Security.Cryptography;
using System.Text;

namespace PollHooks;

public sealed class InvalidWebhookException(string message) : Exception(message);

/// <summary>Standard Webhooks style HMAC-SHA256 signing and verification.</summary>
public static class WebhookSignature
{
    public static readonly TimeSpan Tolerance = TimeSpan.FromMinutes(5);
    private const string SecretPrefix = "whsec_";

    public static byte[] DecodeSecret(string secret) =>
        secret.StartsWith(SecretPrefix, StringComparison.Ordinal)
            ? Convert.FromBase64String(secret[SecretPrefix.Length..])
            : throw new ArgumentException("secret must start with whsec_", nameof(secret));

    private static byte[] Mac(byte[] key, string msgId, string timestamp, ReadOnlySpan<byte> body)
    {
        byte[] prefix = Encoding.UTF8.GetBytes($"{msgId}.{timestamp}.");
        byte[] content = new byte[prefix.Length + body.Length];
        prefix.CopyTo(content, 0);
        body.CopyTo(content.AsSpan(prefix.Length));
        return HMACSHA256.HashData(key, content);
    }

    public static string Sign(string secret, string msgId, long timestamp, ReadOnlySpan<byte> body)
    {
        string ts = timestamp.ToString(CultureInfo.InvariantCulture);
        return "v1," + Convert.ToBase64String(Mac(DecodeSecret(secret), msgId, ts, body));
    }

    public static void Verify(IEnumerable<string> secrets, string? msgId, string? timestamp,
        string? signatureHeader, ReadOnlySpan<byte> body, DateTimeOffset now)
    {
        if (string.IsNullOrEmpty(msgId) || string.IsNullOrEmpty(timestamp) ||
            string.IsNullOrEmpty(signatureHeader))
            throw new InvalidWebhookException("missing webhook headers");
        if (!long.TryParse(timestamp, NumberStyles.None, CultureInfo.InvariantCulture, out long ts))
            throw new InvalidWebhookException("bad timestamp");

        var expected = new List<byte[]>();
        foreach (string secret in secrets)
            expected.Add(Mac(DecodeSecret(secret), msgId, timestamp, body));

        bool matched = false;
        foreach (string entry in signatureHeader.Split(' '))
        {
            string[] parts = entry.Split(',', 2);
            if (parts.Length != 2 || parts[0] != "v1")
                continue;
            byte[] candidate;
            try { candidate = Convert.FromBase64String(parts[1]); }
            catch (FormatException) { continue; }
            foreach (byte[] mac in expected)
                if (CryptographicOperations.FixedTimeEquals(candidate, mac)) // constant time
                    matched = true;
        }
        if (!matched)
            throw new InvalidWebhookException("no matching signature");
        if (Math.Abs(now.ToUnixTimeSeconds() - ts) > (long)Tolerance.TotalSeconds)
            throw new InvalidWebhookException("timestamp outside tolerance");
    }

    /// <summary>GitHub X-Hub-Signature-256: "sha256=" + hex HMAC-SHA256 of the raw body.</summary>
    public static bool VerifyGitHub(string secret, string? signatureHeader, ReadOnlySpan<byte> body)
    {
        byte[] mac = HMACSHA256.HashData(Encoding.UTF8.GetBytes(secret), body);
        byte[] expected = Encoding.ASCII.GetBytes("sha256=" + Convert.ToHexStringLower(mac));
        return CryptographicOperations.FixedTimeEquals(expected, Encoding.ASCII.GetBytes(signatureHeader ?? ""));
    }
}
```

</TabItem>
</Tabs>

### 拒絕過舊的時間戳

有效的已簽名請求可以被截取並重放。時間戳是簽名內容的一部分，所以應拒絕與本機時鐘相差太遠的請求。範例容許前後
各五分鐘，與 Stripe 函式庫的預設相同。伺服器時鐘要以 NTP 同步。

### 以兩個有效密鑰輪換密鑰

Standard Webhooks 容許一個標頭內有多個簽名，所以輪換時不必遺失任何送達：

1. 產生新密鑰，並設定接收端同時接受新舊**兩個**密鑰。
2. 把發送端切換為以新密鑰簽名（或在重疊期內兩者都簽）。
3. 重疊期過後，從接收端移除舊密鑰。

Stripe 的做法相同：輪換端點密鑰時，可讓舊密鑰最多保持有效 7 日，期間每個 `Stripe-Signature` 標頭會為每個有效
密鑰各附一個 `v1` 簽名。

### 快速確認，非同步處理

GitHub 期望在 10 秒內收到 2xx 回應，Standard Webhooks 則建議發送端使用 15 至 30 秒的請求逾時。請求內只做便宜而
安全的步驟：驗證、檢查是否已知 ID、把訊息放入持久隊列、回應 2xx。業務邏輯交給工作程序。若隊列無法使用，就回應
503 讓生產端重試，而不是先回 2xx 再遺失資料。

### 以事件 ID 實現冪等

送達是**至少一次**：處理後才逾時、2xx 回應遺失，或人手重新送達，都會產生重複。以事件 ID（`webhook-id`、
`X-GitHub-Delivery` 或 Stripe 事件 ID）作為冪等鍵，分兩個層次：

- **權威做法**：工作程序在與業務效果相同的資料庫交易中，以唯一約束記錄事件 ID，例如用
  `INSERT ... ON CONFLICT DO NOTHING` 寫入 inbox 表。若插入沒有效果，代表事件已處理過。
- **只是優化**：在邊緣用快速的「已見」快取（例如 Redis `SET key value NX EX 86400`）略過明顯的重複。只在加入
  隊列**成功之後**才設定標記，否則加入隊列失敗時事件會被標為已見，其重試會被錯誤丟棄。兩個並行的重複請求仍可能
  同時通過這項檢查，所以資料庫約束必不可少。

### 亂序送達

重試與並行送達會打亂事件次序；Stripe 明言不保證順序。不要讓較舊的 `subscription.updated` 覆蓋較新的狀態：

- 比較負載中的版本或 `updated_at` 與已儲存的值，忽略較舊的事件。
- 把事件視為提示，再向 API 取得目前狀態（見下一節）。
- 設計狀態轉移，使其以任何次序套用都會收斂到同一結果。

### 精簡事件與完整負載

| 方式 | 負載 | 優點 | 缺點 |
| --- | --- | --- | --- |
| 完整負載 | 事件觸發時的整個資源 | 不需額外 API 呼叫；易於記錄及重播 | 送達時可能已過時；較大；傳輸及記錄中有更多敏感資料 |
| 精簡事件後再取得 | 類型、ID，或加上版本 | 總是根據目前狀態行事；體積小；單憑偽造或重放的事件無法注入資料 | 每個事件多一次需驗證的 API 呼叫；依賴 API 可用 |

Standard Webhooks 討論了兩種方式，並建議負載保持細小，通常在 20 KB 以下。精簡事件與亂序送達特別相配，因為取得
的總是最新狀態。

### Go 接收端與工作程序

| 情況 | 狀態碼 | 原因 |
| --- | --- | --- |
| 缺少 webhook 標頭，或無法讀取主體 | 400 | 不是有效的 webhook 請求 |
| 簽名錯誤，或時間戳超出容許範圍 | 401 | 不透露是哪項檢查失敗 |
| 重複且已入隊列的 `webhook-id` | 200 | 確認收到，讓發送端停止重試 |
| 已驗證並加入隊列 | 202 | 已接受，留待非同步處理 |
| 主體超出上限，不論是 `Content-Length` 所示或讀取分塊主體時超出 | 413 | 保護記憶體；上限應高於供應商最大的負載 |
| 隊列已滿或無法使用 | 503 | 要求發送端稍後重試；該 ID 不會被標為已見 |

```go title="go/webhook/receiver.go"
package webhook

import (
	"errors"
	"io"
	"net/http"
	"sync"
	"time"
)

const MaxBodyBytes = 256 << 10

type Delivery struct {
	ID   string
	Body []byte
}

// Receiver verifies, dedupes by webhook-id and enqueues. Workers drain Jobs.
type Receiver struct {
	Secrets []string // current secret plus the previous one during rotation
	Jobs    chan Delivery
	Now     func() time.Time
	TTL     time.Duration

	mu   sync.Mutex
	seen map[string]time.Time // in production: Redis SET NX EX
}

func NewReceiver(secrets []string, jobs chan Delivery) *Receiver {
	return &Receiver{Secrets: secrets, Jobs: jobs, Now: time.Now, TTL: 24 * time.Hour,
		seen: map[string]time.Time{}}
}

// The edge cache only saves work. Two concurrent duplicates can both pass it,
// so the worker's unique constraint on the event ID is the real dedupe.
func (r *Receiver) isSeen(id string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	exp, ok := r.seen[id]
	return ok && exp.After(r.Now())
}

func (r *Receiver) remember(id string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	now := r.Now()
	if len(r.seen) > 100_000 {
		for k, exp := range r.seen {
			if !exp.After(now) {
				delete(r.seen, k)
			}
		}
	}
	r.seen[id] = now.Add(r.TTL)
}

// Handle returns the HTTP status to send. It never parses JSON before verifying.
func (r *Receiver) Handle(h http.Header, body []byte) int {
	id, ts, sig := h.Get("webhook-id"), h.Get("webhook-timestamp"), h.Get("webhook-signature")
	if id == "" || ts == "" || sig == "" {
		return http.StatusBadRequest
	}
	if err := Verify(r.Secrets, id, ts, sig, body, r.Now()); err != nil {
		return http.StatusUnauthorized
	}
	if r.isSeen(id) {
		return http.StatusOK // duplicate delivery: acknowledge, do not reprocess
	}
	select {
	case r.Jobs <- Delivery{ID: id, Body: body}:
		r.remember(id) // only after the enqueue succeeded
		return http.StatusAccepted
	default:
		return http.StatusServiceUnavailable // queue full: the sender retries
	}
}

func (r *Receiver) ServeHTTP(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodPost {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	if req.ContentLength > MaxBodyBytes { // declared too large: reject before reading
		w.WriteHeader(http.StatusRequestEntityTooLarge)
		return
	}
	// Chunked HTTP/1.1 and HTTP/2 bodies may have no Content-Length, so the
	// limit is enforced while reading.
	body, err := io.ReadAll(http.MaxBytesReader(w, req.Body, MaxBodyBytes)) // raw bytes
	if err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			w.WriteHeader(http.StatusRequestEntityTooLarge)
		} else {
			w.WriteHeader(http.StatusBadRequest)
		}
		return
	}
	w.WriteHeader(r.Handle(req.Header, body))
}
```

工作程序只解析已驗證的訊息。解析錯誤或 `process` 內的 panic 會把該訊息交給死信處理函式，迴圈則繼續運行，所以
單一壞訊息不會令工作程序停止。在生產環境中，channel 應換成持久隊列（SQS、Service Bus 或 outbox 表），並配備
自己的死信隊列。

```go title="go/webhook/worker.go"
package webhook

import (
	"context"
	"encoding/json"
	"fmt"
)

// Event is the minimal envelope the worker needs.
type Event struct {
	ID   string          `json:"-"` // from the webhook-id header
	Type string          `json:"type"`
	Data json.RawMessage `json:"data"`
}

// Work drains jobs until ctx ends or jobs is closed. process must be
// idempotent: insert the event ID into an inbox table with a unique key
// (INSERT ... ON CONFLICT DO NOTHING) in the same transaction as the side
// effect. With a durable queue a crash here means the queue redelivers;
// with this in-memory channel the message is lost.
func Work(ctx context.Context, jobs <-chan Delivery,
	process func(context.Context, Event) error, deadLetter func(Delivery, error)) {
	for {
		select {
		case <-ctx.Done():
			return
		case d, ok := <-jobs:
			if !ok {
				return
			}
			if err := handleOne(ctx, d, process); err != nil {
				deadLetter(d, err) // one bad message must not stop the worker
			}
		}
	}
}

func handleOne(ctx context.Context, d Delivery,
	process func(context.Context, Event) error) (err error) {
	defer func() {
		if p := recover(); p != nil {
			err = fmt.Errorf("panic: %v", p)
		}
	}()
	var e Event
	if err := json.Unmarshal(d.Body, &e); err != nil {
		return fmt.Errorf("parse: %w", err)
	}
	e.ID = d.ID
	return process(ctx, e)
}
```

## 測試向量

三種簽名實作都以相同輸入測試，必須產生相同輸出。以下密鑰**是假的，只供文件使用**。

| 輸入 | 值 |
| --- | --- |
| 密鑰 | `whsec_ZmFrZS13ZWJob29rLXNlY3JldC1mb3ItZG9jcy1vbmx5LTAx`（ASCII 文字 `fake-webhook-secret-for-docs-only-01` 的 base64） |
| 前一個密鑰 | `whsec_ZmFrZS13ZWJob29rLXNlY3JldC1mb3ItZG9jcy1vbmx5LTAy`（`...-02`） |
| `webhook-id` | `msg_test_0001` |
| `webhook-timestamp` | `1767225600`（2026-01-01T00:00:00Z） |
| 主體 | `{"type":"invoice.paid","timestamp":"2026-01-01T00:00:00Z","data":{"id":"inv_test_123"}}` |
| 簽名內容 | `msg_test_0001.1767225600.` 後接主體位元組 |
| 以密鑰簽名 | `v1,pNQFlvQrhzpGB4EGU73UccQc3J0C0wUF6/oJkKYzHCQ=` |
| 以前一個密鑰簽名 | `v1,PdF05ukZ8Vmt/nsg/+lMgHLUrgg7P8/+RvZvJUJVCWI=` |
| 輪換期間的標頭 | `v1,PdF05ukZ8Vmt/nsg/+lMgHLUrgg7P8/+RvZvJUJVCWI= v1,pNQFlvQrhzpGB4EGU73UccQc3J0C0wUF6/oJkKYzHCQ=` |

每套測試亦會檢查 GitHub 公布的 `X-Hub-Signature-256` 範例：密鑰 `It's a Secret to Everybody` 及負載
`Hello, World!` 會得出 `sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17`。

測試涵蓋測試向量、被竄改的主體、容許範圍的邊界（前後方向皆是 300 秒通過、301 秒失敗）、兩個密鑰的輪換、
`attempt` 為 2000 時完全抖動仍在上限之內，以及被限制的 `Retry-After`。Go 測試另涵蓋重複請求、隊列已滿時 ID 不被
標記、分塊主體被接受而過大的分塊主體得到 413、工作程序把壞訊息送往死信後繼續運行、網址驗證與被封鎖的位址範圍，以及 200、200、304、帶
`Retry-After` 的 429、503、帶 `has_more` 的 200、404 的輪詢序列。執行方式：

```bash
python -W error -m unittest -v                  # in python/
gofmt -l . && go vet ./... && go test ./...     # in go/
dotnet test --project PollHooks.Tests           # in csharp/
```

## 正確地處理 Webhook：發送端

### 帶退避的重試

任何非 2xx 回應、逾時或連線錯誤都視為一次失敗，並以指數退避加抖動重試。每次嘗試保持相同的 `webhook-id`，讓
接收端可以去重，並以新的時間戳為每次嘗試簽名。各系統的文件說明如下：

| 系統 | 自動重試（按文件所述） |
| --- | --- |
| Standard Webhooks | 規格中的範例排程：立即，然後 5 秒、5 分鐘、30 分鐘、2 小時、5 小時、10 小時、14 小時、20 小時及 24 小時，合共約 75.5 小時 |
| Stripe | 正式模式下以指數退避重試最多三日 |
| GitHub | 不會自動重新送達失敗的送達；需人手或透過 REST API 重新送達 |
| Amazon EventBridge API destinations | 對逾時、401、407、409、429 及 5xx 重試，預設最多 24 小時及 185 次，並遵從 `Retry-After`；其他 4xx 及 3xx 回應不會重試 |

值得參考 Standard Webhooks 的狀態處理：不跟隨重新導向（`3xx` 視為失敗），把 `410 Gone` 視為「停用此端點」，遇到
429、502 及 504 時放慢，並在有 `Retry-After` 時遵從。

### 送達記錄、重新送達與停用

記錄每次嘗試：訊息 ID、端點、嘗試次數、時間、狀態碼、延遲，以及截短的回應主體。它能回答「你們有沒有發送？」，
亦是在控制台及 API 提供**重新送達**的基礎（GitHub 可重新送達過去 3 日內的送達，Stripe 可從 Dashboard 及 CLI
重送事件）。保留原本的訊息 ID，讓接收端正確去重。連續失敗一段長時間，或立即收到 `410` 時，停用該端點並通知擁有人，
待修正後讓對方重新啟用並重新送達。

### 防範使用者提供網址的 SSRF

當客戶可以輸入任何網址時，發送端可能被利用來存取 `169.254.169.254`（EC2 執行個體中繼資料服務）、`localhost`
管理埠或內部服務。按照 OWASP SSRF Prevention Cheat Sheet：

- 登記時只接受有主機名稱、沒有憑證的 `https` 網址（見下面的 `ValidateURL`）。
- 拒絕私有、回送、鏈路本地、多播、文件用途及其他特殊範圍，包括 IPv4 與 IPv6、IPv4 對映及 IPv4 相容位址、已棄用的
  站點本地範圍，以及內嵌 IPv4 位址的 NAT64、6to4 與 Teredo 前綴。
- 每次送達時，在 DNS 解析之後**檢查實際連線的位址**。只在登記時檢查並不足夠，因為 DNS 之後可把同一名稱指向內部
  位址（DNS rebinding）。
- 不跟隨重新導向，亦不要讓環境變數中的代理設定繞過檢查。
- 更好的做法是從隔離的網段發送，或經過執行相同規則的對外代理。Standard Webhooks 提到 Stripe 的開源代理
  smokescreen 可作此用途。

### Go 發送端

發送端以每個有效密鑰簽名，以完全抖動及被限制的 `Retry-After` 重試，每次嘗試寫一行送達記錄，收到 410 時回傳
`ErrGone`，並使用一個在連線前檢查每個解析所得 IP 的撥號器。測試證明安全客戶端會拒絕 `127.0.0.1` 上的
`httptest` 伺服器，連一個位元組都不會送出。

```go title="go/sender/sender.go"
// Package sender delivers signed webhooks with retries and SSRF protection.
package sender

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"syscall"
	"time"

	"example.com/pollhooks/backoff"
	"example.com/pollhooks/webhook"
)

var (
	ErrGone           = errors.New("endpoint returned 410 Gone: disable it")
	ErrBlockedAddress = errors.New("destination address is not allowed")
	ErrInvalidURL     = errors.New("webhook URL must be https with a host and no credentials")
)

// ValidateURL runs when a user registers an endpoint. The dial-time check in
// NewSafeClient still runs on every delivery, because DNS can change.
func ValidateURL(raw string) (*url.URL, error) {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Hostname() == "" {
		return nil, ErrInvalidURL
	}
	return u, nil
}

// Ranges that IsPrivate, IsLoopback and friends do not cover.
var blocked = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"),
	netip.MustParsePrefix("100.64.0.0/10"), // carrier-grade NAT
	netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("192.0.2.0/24"), // documentation (TEST-NET-1)
	netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("198.51.100.0/24"), // TEST-NET-2
	netip.MustParsePrefix("203.0.113.0/24"),  // TEST-NET-3
	netip.MustParsePrefix("240.0.0.0/4"),
	netip.MustParsePrefix("::/96"),          // deprecated IPv4-compatible
	netip.MustParsePrefix("fec0::/10"),      // deprecated site-local
	netip.MustParsePrefix("64:ff9b::/96"),   // NAT64 can map to private IPv4
	netip.MustParsePrefix("64:ff9b:1::/48"), // local-use NAT64
	netip.MustParsePrefix("2001::/32"),      // Teredo embeds an IPv4 address
	netip.MustParsePrefix("2001:db8::/32"),  // documentation
	netip.MustParsePrefix("2002::/16"),      // 6to4 embeds an IPv4 address
}

func Allowed(addr netip.Addr) bool {
	addr = addr.Unmap()
	if !addr.IsGlobalUnicast() || addr.IsPrivate() || addr.IsLoopback() {
		return false // also rejects link-local such as 169.254.169.254
	}
	for _, p := range blocked {
		if p.Contains(addr) {
			return false
		}
	}
	return true
}

// NewSafeClient checks the IP actually dialled, after DNS resolution, so a
// hostname that resolves (or rebinds) to an internal address is refused.
func NewSafeClient(timeout time.Duration) *http.Client {
	dialer := &net.Dialer{
		Timeout: 5 * time.Second,
		Control: func(_, address string, _ syscall.RawConn) error {
			ap, err := netip.ParseAddrPort(address)
			if err != nil || !Allowed(ap.Addr()) {
				return ErrBlockedAddress
			}
			return nil
		},
	}
	return &http.Client{
		Timeout: timeout,
		Transport: &http.Transport{
			Proxy:               nil, // never let an env proxy bypass the check
			DialContext:         dialer.DialContext,
			TLSHandshakeTimeout: 5 * time.Second,
		},
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse // a 3xx counts as a failed attempt
		},
	}
}

// Attempt is one row of the delivery log.
type Attempt struct {
	N      int
	Status int
	Err    error
	Wait   time.Duration
}

type Sender struct {
	Client              *http.Client
	Secrets             []string // sign with every active secret during rotation
	MaxAttempts         int
	BaseDelay, MaxDelay time.Duration
	Rand                func() float64
	Now                 func() time.Time
	Sleep               func(context.Context, time.Duration) error
}

func New(secrets []string) *Sender {
	return &Sender{Client: NewSafeClient(15 * time.Second), Secrets: secrets,
		MaxAttempts: 8, BaseDelay: 5 * time.Second, MaxDelay: time.Hour,
		Rand: rand.Float64, Now: time.Now, Sleep: sleepCtx}
}

func sleepCtx(ctx context.Context, d time.Duration) error {
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(d):
		return nil
	}
}

// Deliver keeps msgID stable across retries and signs each attempt afresh.
func (s *Sender) Deliver(ctx context.Context, endpoint, msgID string, body []byte, log func(Attempt)) error {
	for n := 1; ; n++ {
		status, retryAfter, err := s.post(ctx, endpoint, msgID, body)
		a := Attempt{N: n, Status: status, Err: err}
		switch {
		case err == nil && status >= 200 && status < 300:
			log(a)
			return nil
		case errors.Is(err, ErrBlockedAddress):
			log(a)
			return err
		case err == nil && status == http.StatusGone:
			log(a)
			return ErrGone
		case err == nil && status >= 400 && status < 500 &&
			status != http.StatusRequestTimeout && status != http.StatusTooManyRequests:
			log(a)
			return fmt.Errorf("permanent failure: HTTP %d", status)
		}
		if n >= s.MaxAttempts {
			log(a)
			return fmt.Errorf("gave up after %d attempts", n)
		}
		a.Wait = backoff.FullJitter(n-1, s.BaseDelay, s.MaxDelay, s.Rand)
		if ra, ok := backoff.RetryAfter(retryAfter, s.Now(), s.MaxDelay); ok && ra > a.Wait {
			a.Wait = ra
		}
		log(a)
		if err := s.Sleep(ctx, a.Wait); err != nil {
			return err
		}
	}
}

func (s *Sender) post(ctx context.Context, endpoint, msgID string, body []byte) (int, string, error) {
	ts := s.Now().Unix()
	sigs := make([]string, 0, len(s.Secrets))
	for _, secret := range s.Secrets {
		sig, err := webhook.Sign(secret, msgID, ts, body)
		if err != nil {
			return 0, "", err
		}
		sigs = append(sigs, sig)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return 0, "", err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("webhook-id", msgID)
	req.Header.Set("webhook-timestamp", strconv.FormatInt(ts, 10))
	req.Header.Set("webhook-signature", strings.Join(sigs, " "))
	resp, err := s.Client.Do(req)
	if err != nil {
		return 0, "", err
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
	return resp.StatusCode, resp.Header.Get("Retry-After"), nil
}
```

## 實際的簽名方案

| 方案 | 標頭 | 簽名內容 | MAC 編碼 | 輪換 |
| --- | --- | --- | --- | --- |
| Standard Webhooks | `webhook-signature: v1,<base64>` 加上 `webhook-id` 及 `webhook-timestamp` | `id.timestamp.body` | Base64 | 多個以空格分隔的簽名 |
| GitHub | `X-Hub-Signature-256: sha256=<hex>` | 只有原始主體 | Hex | 在 webhook 上更換密鑰；簽名不含時間戳 |
| Stripe | `Stripe-Signature: t=<unix>,v1=<hex>` | `timestamp.body` | Hex | 舊密鑰仍有效期間有多個 `v1` 項目 |

GitHub 的簽名不含時間戳，本身無法防止重放；GitHub 建議以重新送達時保持不變的 `X-GitHub-Delivery` 標頭偵測重複。
Stripe 的標頭亦可能含有 `v0` 項目，Stripe 指示應予忽略。若供應商提供能驗證簽名的官方函式庫，應優先使用，而非
自行編寫。

## 混合模式：Webhook 加對帳

Webhook 快速，但在邊緣情況會遺失：長時間中斷令重試用盡、端點被停用，或程式錯誤確認了未處理的事件。輪詢較慢但
完整。兩者並用：

1. 以 webhook 作為快速路徑，並冪等處理。
2. 按排程（視乎遺漏的代價，每數分鐘至每小時一次），從供應商 API 列出上次對帳游標之後的變更，套用尚未見過的項目。
3. 對帳發現大量遺漏時發出警報；這代表 webhook 路徑壞了。

由於兩條路徑共用同一冪等鍵，同一事件套用兩次也無害。這與生產端的交易式 outbox 是同一理念：重要的事絕不依賴單次
送達。

## 在 AWS 上

接收 webhook：

- **API Gateway HTTP API** 前置一個 Lambda 函式，驗證簽名後把訊息送往 **Amazon SQS** 或 **Amazon EventBridge**，
  然後回應 202。若 `isBase64Encoded` 為 true，先解碼主體。
- 以 **Lambda function URL** 取代 API Gateway，讓單一函式擁有自己的 HTTPS 端點
  （`https://<url-id>.lambda-url.<region>.on.aws`）。並非每個區域都提供 function URL，請先確認你的區域是否可用。
- **直接整合**：HTTP API 有 `SQS-SendMessage` 及 `EventBridge-PutEvents` 整合，不需 Lambda 函式。它們無法驗證
  HMAC 簽名，所以要把簽名標頭作為訊息屬性傳遞，並在消費端行動前驗證。
- 簽名密鑰存放於 AWS Secrets Manager，並留意 HTTP API 整合的 30 秒逾時。

以區域 `ap-east-1` 及帳戶 `111122223333` 為例的資源：

| 資源 | ARN 範例 |
| --- | --- |
| 收件隊列 | `arn:aws:sqs:ap-east-1:111122223333:webhook-inbox` |
| 死信隊列 | `arn:aws:sqs:ap-east-1:111122223333:webhook-inbox-dlq` |
| 事件匯流排 | `arn:aws:events:ap-east-1:111122223333:event-bus/integrations` |

發送 webhook：

- **EventBridge API destinations** 以規則目標的形式呼叫 HTTPS 端點。連線（connection）保存憑證（Basic、OAuth
  用戶端憑證或 API key），呼叫在 5 秒後逾時。EventBridge 只對逾時、401、407、409、429 及 5xx 重試，預設最多 24
  小時及 185 次，並遵從 `Retry-After`。其他 4xx 及 3xx 回應不會重試；若已設定死信隊列，這些事件會送往該處。
- API destinations 不會為主體加上 Standard Webhooks 的 HMAC 簽名。若消費端需要，請改由 Lambda 函式或容器工作程序
  使用上面的安全客戶端簽名及發送。

本站的 Lambda 相關內容，請參閱
[Lambda 冷啟動](/docs/cloud/aws/serverless/lambda-cold-starts) 及
[以 Terraform 部署 API Gateway 後的 Go Lambda](/docs/cloud/aws/serverless/lambda-go-api-gateway-terraform)。

## 常見陷阱與檢查清單

| 陷阱 | 為何有害 | 檢查項目 |
| --- | --- | --- |
| 驗證重新序列化後的 JSON 主體 | 簽名隨機失敗，或有人為「修正」而停用驗證 | 解析前對原始位元組做 HMAC-SHA256 |
| 用 `==` 比較簽名 | 時間差洩漏預期值 | 常數時間比較 |
| 沒有檢查時間戳 | 截取的請求可被無限重放 | 拒絕相差數分鐘以上的時間戳；時鐘以 NTP 同步 |
| 只有一個密鑰，沒有輪換計劃 | 輪換等於停機，於是永遠不做 | 重疊期內兩個有效密鑰；演練過輪換 |
| 回應 2xx 前先做完工作 | 逾時引發重試，重試引發重複工作 | 驗證、加入隊列、回應 2xx，交由工作程序處理 |
| 加入隊列前已把事件標為已見 | 加入隊列失敗後，重試會被當成重複 | 只在加入隊列成功後才標記 |
| 假設剛好一次 | 重複收費、電郵或發貨 | 在工作程序的交易中對事件 ID 設唯一約束 |
| 假設有順序 | 舊事件覆蓋新狀態 | 版本號，或精簡事件後再取得 |
| 一個壞訊息令工作程序停止 | 毒訊息後的隊列不斷積壓 | 捕捉解析錯誤及 panic；送往死信後繼續 |
| 以時間戳輪詢 | 時鐘偏差及延遲提交時遺漏或重複項目 | 不透明的游標，處理後才儲存 |
| 同步重試，或重試沒有上限 | 驚群效應、溢位，或被巨大的 `Retry-After` 擱置 | 指數設上限的完全抖動；限制 `Retry-After` |
| 長輪詢等待時間高於閒置逾時 | 連線被負載平衡器或代理切斷，引發重新連線風暴 | 等待 20 至 25 秒，低於每一跳 |
| 發送端跟隨重新導向或略過 IP 檢查 | SSRF 存取中繼資料服務及內部 API | 只用 `https`、檢查實際連線的 IP、封鎖特殊範圍、不跟隨重新導向 |
| 以 webhook 作為唯一事實來源 | 中斷期間遺失的事件永遠遺失 | 對帳輪詢，遺漏多時發出警報 |
| 多種語言中有一種的簽名程式碼未經測試 | 整合只在生產環境才出錯 | 每種交付語言都用共同的測試向量 |

## 參考資料

- [Standard Webhooks specification (GitHub)](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md)
- [Standard Webhooks (standardwebhooks.com)](https://www.standardwebhooks.com/)
- [Validating webhook deliveries (GitHub Docs)](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries)
- [Best practices for using webhooks (GitHub Docs)](https://docs.github.com/en/webhooks/using-webhooks/best-practices-for-using-webhooks)
- [Handling failed webhook deliveries (GitHub Docs)](https://docs.github.com/en/webhooks/using-webhooks/handling-failed-webhook-deliveries)
- [Redelivering webhooks (GitHub Docs)](https://docs.github.com/en/webhooks/testing-and-troubleshooting-webhooks/redelivering-webhooks)
- [Best practices for using the REST API (GitHub Docs)](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api)
- [Receive Stripe events in your webhook endpoint (Stripe Docs)](https://docs.stripe.com/webhooks)
- [RFC 9110: HTTP Semantics (RFC Editor)](https://www.rfc-editor.org/rfc/rfc9110)
- [RFC 6202: Known Issues and Best Practices for the Use of Long Polling and Streaming in Bidirectional HTTP (RFC Editor)](https://www.rfc-editor.org/rfc/rfc6202)
- [RFC 6585: Additional HTTP Status Codes (RFC Editor)](https://www.rfc-editor.org/rfc/rfc6585)
- [RFC 6455: The WebSocket Protocol (RFC Editor)](https://www.rfc-editor.org/rfc/rfc6455)
- [Using server-sent events (MDN)](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events)
- [Exponential Backoff And Jitter (AWS Architecture Blog)](https://aws.amazon.com/blogs/architecture/exponential-backoff-and-jitter/)
- [API destinations as targets in Amazon EventBridge (AWS Docs)](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-api-destinations.html)
- [Authorization methods for connections in EventBridge (AWS Docs)](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-target-connection-auth.html)
- [Integration subtype reference for HTTP APIs (AWS Docs)](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-develop-integrations-aws-services-reference.html)
- [Creating and managing Lambda function URLs (AWS Docs)](https://docs.aws.amazon.com/lambda/latest/dg/urls-configuration.html)
- [Edit attributes for your Application Load Balancer (AWS Docs)](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/edit-load-balancer-attributes.html)
- [Server-Side Request Forgery Prevention Cheat Sheet (OWASP)](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)
- [hmac: Keyed-Hashing for Message Authentication (Python docs)](https://docs.python.org/3/library/hmac.html)
- [CryptographicOperations.FixedTimeEquals (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/api/system.security.cryptography.cryptographicoperations.fixedtimeequals)
- [net.Dialer (Go package documentation)](https://pkg.go.dev/net#Dialer)
- [領域驅動設計：戰術設計（本站）](/docs/software-design/domain-driven-design-tactical)
- [測試驅動開發（本站）](/docs/software-design/test-driven-development)
