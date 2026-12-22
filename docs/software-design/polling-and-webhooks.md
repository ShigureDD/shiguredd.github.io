---
sidebar_position: 4
description: Polling and webhooks in practice, from short polling, long polling and HTTP callbacks to ETag and cursor feeds, backoff with jitter, HMAC signature verification, idempotent receivers, safe senders, reconciliation and AWS options, with tested Go, C# and Python code.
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
last_update:
  date: 2026/12/22 GMT+8
  author: ShigureDD
---

import Tabs from '@theme/Tabs';
import TabItem from '@theme/TabItem';

# Polling and Webhooks

Two systems need to share a change: an invoice was paid, a build finished, a shipment moved. Either
the consumer keeps asking ("anything new?"), which is **polling**, or the producer calls the
consumer when something happens, which is a **webhook**. This page covers how each works, how to
choose, and how to build each one so that it survives retries, outages, replays and attackers.

Go (standard library only) is the complete implementation: poller, receiver with queue and worker,
and sender with SSRF protection. The core functions (signing, verification and backoff) are also
shown in Python (standard library only) and C# (.NET 10), in tabs. Every block was compiled and
tested, and all three signature implementations produce the same output (see the Test vector
section). See also
[Domain-Driven Design: tactical design](/docs/software-design/domain-driven-design-tactical) for
domain events and the outbox, and
[Test-Driven Development](/docs/software-design/test-driven-development) for the testing style.

## The patterns

### Short polling

The client sends a request on a fixed interval and the server answers at once, usually with
"nothing new". It is the easiest pattern to build, cache and debug, and it works from anywhere the
client can make an outbound HTTPS call. The cost is wasted requests and latency of up to one
interval.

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

### Long polling

The client sends a request and the server **holds it open** until there is data or a timeout
expires, then the client reconnects at once. RFC 6202 notes that timeouts as high as 120 seconds
have worked but that 30 seconds is generally a safer value. Latency is close to push, but every
waiting client holds a connection and the server needs a way to wake the right waiting requests.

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

### Webhooks

The producer sends an HTTP POST to a URL that the consumer registered, once per event. Latency is
low and nobody wastes requests, but the consumer must run a **public HTTPS endpoint**, must prove
that each request came from the producer, and must cope with retries, duplicates and
out-of-order delivery.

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

### Server-Sent Events and WebSockets

Server-Sent Events (one-way stream over HTTP) and WebSockets (RFC 6455, full duplex) push to a
client that is **already connected**, such as your own browser front end, so they suit live
dashboards and chat. They do not replace webhooks between backends that may be offline, so a common
design uses webhooks or a queue between backends and SSE or WebSockets to the front end.

## Choosing between them

| Concern | Short polling | Long polling | Webhooks |
| --- | --- | --- | --- |
| Latency | Up to one interval | Near real time | Near real time, longer when retries kick in |
| Server cost | Many requests, most of them empty; cheap with 304 responses | One open connection per waiting client | One request per event, plus retry and delivery-log storage |
| Client cost | A timer and a few requests | A connection per stream and reconnect logic | A public endpoint, a queue, verification and dedupe |
| Firewall and NAT reachability | Outbound HTTPS only; works behind NAT | Outbound HTTPS only; idle timeouts on proxies apply | Consumer needs a public HTTPS endpoint the producer can reach |
| Reliability | The consumer controls it; a cursor makes gaps impossible | Same as short polling, if a cursor is used | At least once while the producer retries; gaps after retries run out |
| Ordering | Natural, if the feed is ordered by cursor | Natural, if the feed is ordered by cursor | Not guaranteed; concurrent deliveries and retries reorder events |
| Complexity | Low | Medium (server must park and wake requests) | High on both sides (signatures, retries, idempotency, SSRF) |
| Consumer is down | Nothing is lost; it resumes from the saved cursor | Same as short polling | Producer retries for a limited time, then the consumer must reconcile or ask for redelivery |

Rules of thumb:

- **Polling** when the consumer cannot expose an endpoint, when minutes of latency are fine, when
  you need an exact, replayable history, or when the producer offers no webhooks.
- **Webhooks** when latency matters, events are rare compared with how often you would poll, and the
  consumer can run a reliable public endpoint.
- **Both** for anything that matters: webhooks for speed, plus periodic polling to repair whatever
  the webhooks missed (see the Hybrid section).

## Polling done right

### Conditional requests with ETag and Last-Modified

HTTP already has a "has this changed?" mechanism (RFC 9110). The server sends an `ETag` or a
`Last-Modified` date; the client sends it back in `If-None-Match` or `If-Modified-Since`, and the
server answers **304 Not Modified** with no body when nothing changed. Some APIs also make empty
polls cheaper on quota: GitHub's REST API, for example, does not count a 304 against the primary
rate limit when the request is authorised with an `Authorization` header. Check your provider's
documentation before relying on that.

Prefer `ETag` over dates, because `Last-Modified` has one-second resolution. An ETag belongs to
**one URL**, so the poller below drops it whenever the cursor, and therefore the URL, changes.

### Cursors instead of timestamps

Ask for "everything after cursor `c42`", not "everything since 10:00". A cursor is an opaque,
server-issued position in an ordered feed. Timestamps break with clock skew, with several events in
the same millisecond, and with transactions that commit late. Persist the cursor only **after** the
items are processed, so a crash re-reads a page instead of skipping it, and make item handling
idempotent because of that re-read. If the response says `has_more`, fetch the next page at once.

### Backoff with jitter, and Retry-After

When a poll fails, wait longer before the next attempt, and randomise the wait so that a fleet of
clients does not retry in lockstep. The AWS Architecture Blog compares strategies; the examples use
**full jitter**: a random wait between zero and `min(cap, base * 2^attempt)`, where `attempt`
counts the previous consecutive failures from 0. The exponent is capped at 30 so that a long outage
cannot overflow the arithmetic, and a server's `Retry-After` is clamped to a maximum (1 hour in the
poller) so that a buggy or hostile server cannot park the client for days.

| Response | What the poller does |
| --- | --- |
| 200 | Process items, advance the cursor, reset the failure count, wait the normal interval (or zero if `has_more`) |
| 304 | Nothing new: wait the normal interval |
| 429 or 503 with `Retry-After` | Wait what the server asked for, up to the clamp. RFC 6585 defines 429; RFC 9110 allows seconds or an HTTP date |
| 408, 429, 5xx, timeouts, connection errors | Back off with full jitter |
| Other 4xx (400, 401, 403, 404) | Stop and alert; retrying will not fix a bad request or a revoked token |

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

### Choosing the interval

- Start from the freshness the business needs. A nightly export does not need a 5-second poll.
- Stay well below the provider's documented rate limits so retries have room.
- Add a little random spread to the interval if many clients start together, for example after a
  deploy.
- For long polling, keep the server's wait **below every idle timeout on the path**. An Application
  Load Balancer closes idle connections after 60 seconds by default, API Gateway HTTP APIs allow at
  most 30 seconds for an integration and REST APIs 29 seconds by default, and corporate proxies are
  often stricter. A wait of 20 to 25 seconds is a common, safe choice.

### Polling client in Go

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

## Webhooks done right: the receiver

The examples follow the [Standard Webhooks](https://www.standardwebhooks.com/) specification, an
open, vendor-neutral convention for signing and delivering webhooks. Each request carries three
headers:

| Header | Content |
| --- | --- |
| `webhook-id` | Unique message ID; the same value on every retry of the same message |
| `webhook-timestamp` | Unix time in seconds when this attempt was signed |
| `webhook-signature` | Space-separated list of signatures such as `v1,<base64>` |

The signature is `base64(HMAC-SHA256(secret, "<webhook-id>.<webhook-timestamp>.<raw body>"))`, and
the secret is `whsec_` followed by base64-encoded random bytes.

### Verify the signature over the raw body

- Compute the HMAC over the **exact bytes received**. Parsing the JSON and serialising it again
  changes whitespace, key order or number formats and breaks the signature.
- Compare in **constant time** (`hmac.Equal` in Go, `hmac.compare_digest` in Python,
  `CryptographicOperations.FixedTimeEquals` in .NET). A normal string comparison stops at the first
  different byte, and the timing difference can leak the expected signature.
- Accept only signature versions you know (`v1` here) and ignore the rest.
- Never parse or act on the payload before it is verified.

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

### Reject old timestamps

A valid signed request can be captured and replayed. The timestamp is part of the signed content, so
reject requests whose timestamp is too far from your clock. The examples allow five minutes in both
directions, the same default that Stripe's libraries use. Keep server clocks synchronised with NTP.

### Rotate secrets with two active secrets

Standard Webhooks allows several signatures in one header, so rotation need not drop deliveries:

1. Generate a new secret and configure the receiver to accept **both** the new and the old one.
2. Switch the sender to sign with the new secret (or with both during the overlap).
3. After the overlap window, remove the old secret from the receiver.

Stripe works the same way: when you roll an endpoint secret you can keep the old one valid for up
to 7 days, and each `Stripe-Signature` header then carries a `v1` signature per active secret.

### Acknowledge fast, process asynchronously

GitHub expects a 2xx response within 10 seconds, and Standard Webhooks recommends senders use a
request timeout of 15 to 30 seconds. Do only the cheap, safe steps in the request: verify, check for
a known ID, put the message on a durable queue, return 2xx. A worker does the business logic. If the
queue is unavailable, return 503 so the producer retries, rather than 2xx followed by data loss.

### Idempotency by event ID

Delivery is **at least once**: a timeout after you processed the event, a lost 2xx, or a manual
redelivery all produce duplicates. Use the event ID (`webhook-id`, `X-GitHub-Delivery`, or the Stripe
event ID) as an idempotency key, at two levels:

- **Authoritative**: the worker records the event ID under a unique constraint in the same database
  transaction as the business effect, for example an inbox table written with
  `INSERT ... ON CONFLICT DO NOTHING`. If the insert does nothing, the event was already applied.
- **Optimisation only**: at the edge, a fast "seen" cache (for example Redis
  `SET key value NX EX 86400`) skips obvious duplicates. Set it only **after** the enqueue succeeds,
  otherwise a failed enqueue marks an event as seen and its retry is wrongly dropped. Two concurrent
  duplicates can still pass this check, which is why the database constraint must exist.

### Out-of-order delivery

Retries and parallel deliveries reorder events; Stripe states that it does not guarantee order. Do
not let an older `subscription.updated` overwrite a newer state:

- Compare a version or `updated_at` from the payload with what you stored, and ignore older ones.
- Treat the event as a hint and fetch the current state from the API (next section).
- Model state transitions so that applying them in any order converges.

### Thin events versus full payloads

| Style | Payload | Strengths | Weaknesses |
| --- | --- | --- | --- |
| Full payload | The whole resource as it was when the event fired | No extra API call; easy to log and replay | Can be stale when it arrives; larger; more sensitive data in transit and in logs |
| Thin event, then fetch | Type, ID and maybe a version | Always acts on current state; small; a forged or replayed event alone cannot inject data | One extra authenticated API call per event; depends on the API being up |

Standard Webhooks discusses both styles and recommends keeping payloads small, usually under 20 KB.
Thin events pair naturally with out-of-order delivery, because the fetch returns the latest state.

### Receiver and worker in Go

| Situation | Status | Why |
| --- | --- | --- |
| Missing webhook headers, or unreadable body | 400 | Not a valid webhook request |
| Bad signature or timestamp outside tolerance | 401 | Do not reveal which check failed |
| Duplicate `webhook-id` already queued | 200 | Acknowledge so the sender stops retrying |
| Verified and enqueued | 202 | Accepted for asynchronous processing |
| Body larger than the limit, by `Content-Length` or while reading a chunked body | 413 | Protects memory; set the limit above the provider's largest payload |
| Queue full or unavailable | 503 | Ask the sender to retry later; the ID is not marked as seen |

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

The worker parses only verified messages. A parse error or a panic in `process` sends that message
to the dead-letter handler and the loop continues, so one bad message cannot stop the worker. In
production the channel is a durable queue (SQS, Service Bus or an outbox table) with its own
dead-letter queue.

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

## Test vector

All three signature implementations are tested against the same inputs and must produce the same
output. The secrets are **fake and for documentation only**.

| Input | Value |
| --- | --- |
| Secret | `whsec_ZmFrZS13ZWJob29rLXNlY3JldC1mb3ItZG9jcy1vbmx5LTAx` (base64 of the ASCII text `fake-webhook-secret-for-docs-only-01`) |
| Previous secret | `whsec_ZmFrZS13ZWJob29rLXNlY3JldC1mb3ItZG9jcy1vbmx5LTAy` (`...-02`) |
| `webhook-id` | `msg_test_0001` |
| `webhook-timestamp` | `1767225600` (2026-01-01T00:00:00Z) |
| Body | `{"type":"invoice.paid","timestamp":"2026-01-01T00:00:00Z","data":{"id":"inv_test_123"}}` |
| Signed content | `msg_test_0001.1767225600.` followed by the body bytes |
| Signature with the secret | `v1,pNQFlvQrhzpGB4EGU73UccQc3J0C0wUF6/oJkKYzHCQ=` |
| Signature with the previous secret | `v1,PdF05ukZ8Vmt/nsg/+lMgHLUrgg7P8/+RvZvJUJVCWI=` |
| Header during rotation | `v1,PdF05ukZ8Vmt/nsg/+lMgHLUrgg7P8/+RvZvJUJVCWI= v1,pNQFlvQrhzpGB4EGU73UccQc3J0C0wUF6/oJkKYzHCQ=` |

Each test suite also checks GitHub's published example for `X-Hub-Signature-256`: secret
`It's a Secret to Everybody` and payload `Hello, World!` give
`sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17`.

The suites cover the vector, a tampered body, the edge of the tolerance (300 seconds passes, 301
fails, in both directions), rotation with two secrets, full jitter with `attempt` 2000 staying under
the cap, and a clamped `Retry-After`. The Go suite also covers duplicates, a full queue that leaves
the ID unmarked, a chunked body that is accepted and an oversized one that gets 413, a worker that dead-letters a bad message and keeps going, URL
validation and the blocked address ranges, and a polling sequence of 200, 200, 304, 429 with
`Retry-After`, 503, 200 with `has_more`, and 404. Run them with:

```bash
python -W error -m unittest -v                  # in python/
gofmt -l . && go vet ./... && go test ./...     # in go/
dotnet test --project PollHooks.Tests           # in csharp/
```

## Webhooks done right: the sender

### Retries with backoff

Treat any non-2xx response, timeout or connection error as a failed attempt and retry with
exponential backoff and jitter. Keep the `webhook-id` the same on every attempt so receivers can
dedupe, and sign each attempt with a fresh timestamp. What real systems document:

| System | Automatic retries (as documented) |
| --- | --- |
| Standard Webhooks | An example schedule in the spec: immediately, then 5 s, 5 min, 30 min, 2 h, 5 h, 10 h, 14 h, 20 h and 24 h, about 75.5 hours in total |
| Stripe | Up to three days with exponential backoff in live mode |
| GitHub | No automatic redelivery of failed deliveries; redeliver manually or through the REST API |
| Amazon EventBridge API destinations | Retries timeouts, 401, 407, 409, 429 and 5xx for up to 24 hours and 185 attempts by default, honouring `Retry-After`; other 4xx and 3xx responses are not retried |

Status handling worth copying from Standard Webhooks: do not follow redirects (a `3xx` counts as a
failure), treat `410 Gone` as "disable this endpoint", slow down on 429, 502 and 504, and respect
`Retry-After` when present.

### Delivery log, redelivery and disabling

Record every attempt: message ID, endpoint, attempt number, time, status code, latency and a
truncated response body. It answers "did you send it?" and powers **redelivery** in the dashboard
and through an API (GitHub lets you redeliver deliveries from the past 3 days, and Stripe lets you
resend events from the Dashboard and the CLI). Keep the original message ID so receivers dedupe.
After a long run of failures, or an immediate `410`, disable the endpoint, notify the owner, and let
them re-enable it and redeliver once fixed.

### SSRF protection for user-supplied URLs

When customers can type any URL, your sender can be used to reach `169.254.169.254` (the EC2
instance metadata service), `localhost` admin ports or internal services. Following the OWASP SSRF
Prevention Cheat Sheet:

- At registration, accept only `https` URLs with a host and no credentials (`ValidateURL` below).
- Reject private, loopback, link-local, multicast, documentation and other special ranges, for IPv4
  and IPv6, including IPv4-mapped and IPv4-compatible addresses, the deprecated site-local range,
  and the NAT64, 6to4 and Teredo prefixes that embed an IPv4 address.
- **Check the address you actually connect to**, on every delivery, after DNS resolution. A check at
  registration time is not enough, because DNS can later point the same name at an internal address
  (DNS rebinding).
- Do not follow redirects, and do not let an environment proxy setting route around the check.
- Better still, send from an isolated network segment or through an egress proxy that enforces the
  same rules. Standard Webhooks mentions Stripe's open-source proxy smokescreen for this.

### Sender in Go

The sender signs with every active secret, retries with full jitter and a clamped `Retry-After`,
writes one delivery-log row per attempt, returns `ErrGone` on 410, and uses a client whose dialler
checks each resolved IP before connecting. The tests show that the safe client refuses an
`httptest` server on `127.0.0.1` without sending a byte.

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

## Real-world signature schemes

| Scheme | Header | Signed content | MAC encoding | Rotation |
| --- | --- | --- | --- | --- |
| Standard Webhooks | `webhook-signature: v1,<base64>` plus `webhook-id` and `webhook-timestamp` | `id.timestamp.body` | Base64 | Several space-separated signatures |
| GitHub | `X-Hub-Signature-256: sha256=<hex>` | Raw body only | Hex | Change the secret on the webhook; no timestamp in the signature |
| Stripe | `Stripe-Signature: t=<unix>,v1=<hex>` | `timestamp.body` | Hex | Several `v1` entries while the old secret is still valid |

GitHub's signature has no timestamp, so it does not prevent replay by itself; GitHub suggests the
`X-GitHub-Delivery` header, which stays the same on redelivery, to detect duplicates. Stripe's header
may also contain `v0` entries, which Stripe tells you to ignore. When a provider ships an official
library that verifies signatures, prefer it over hand-written code.

## Hybrid: webhooks plus reconciliation

Webhooks are fast but lossy at the edges: retries run out during a long outage, an endpoint is
disabled, or a bug acknowledges an event it did not process. Polling is slow but complete. Use both:

1. Process webhooks as the fast path, idempotently.
2. On a schedule (every few minutes to every hour, depending on the cost of a miss), list changes
   from the provider's API since your last reconciliation cursor and apply anything you have not
   seen.
3. Alert when reconciliation finds many misses; it means the webhook path is broken.

Because both paths share the same idempotency key, applying an event twice is harmless. It is the
same idea as the transactional outbox on the producer side: never rely on one delivery attempt for
something that matters.

## On AWS

Receiving webhooks:

- **API Gateway HTTP API** in front of a Lambda function that verifies the signature, sends the
  message to **Amazon SQS** or **Amazon EventBridge** and returns 202. Decode the body first when
  `isBase64Encoded` is true.
- **Lambda function URL** instead of API Gateway, for a single function with its own HTTPS endpoint
  (`https://<url-id>.lambda-url.<region>.on.aws`). Function URLs are not available in every
  Region, so check availability for your Region first.
- **Direct integration**: HTTP APIs have `SQS-SendMessage` and `EventBridge-PutEvents` integrations
  with no Lambda function. They cannot verify an HMAC signature, so pass the signature headers
  through as message attributes and verify in the consumer before acting.
- Keep the signing secret in AWS Secrets Manager, and remember the 30-second HTTP API integration
  timeout.

Example resources for Region `ap-east-1` and account `111122223333`:

| Resource | Example ARN |
| --- | --- |
| Inbox queue | `arn:aws:sqs:ap-east-1:111122223333:webhook-inbox` |
| Dead-letter queue | `arn:aws:sqs:ap-east-1:111122223333:webhook-inbox-dlq` |
| Event bus | `arn:aws:events:ap-east-1:111122223333:event-bus/integrations` |

Sending webhooks:

- **EventBridge API destinations** call an HTTPS endpoint as a rule target. A connection holds the
  credentials (Basic, OAuth client credentials or API key) and the call times out after 5 seconds.
  EventBridge retries only timeouts, 401, 407, 409, 429 and 5xx, for up to 24 hours and 185
  attempts by default, and honours `Retry-After`. Other 4xx and 3xx responses are not retried;
  those events go to the dead-letter queue if one is configured.
- API destinations do not add a Standard Webhooks HMAC signature over the body. If your consumers
  expect one, sign and send from a Lambda function or a container worker that uses the safe client
  above.

For Lambda details on this site, see
[Lambda cold starts](/docs/cloud/aws/serverless/lambda-cold-starts) and
[Go Lambda behind API Gateway with Terraform](/docs/cloud/aws/serverless/lambda-go-api-gateway-terraform).

## Pitfalls and checklist

| Pitfall | Why it hurts | Checklist item |
| --- | --- | --- |
| Verifying a re-serialised JSON body | Signature fails at random, or someone disables verification to "fix" it | HMAC-SHA256 over the raw bytes, before parsing |
| Comparing signatures with `==` | Timing leaks the expected value | Constant-time comparison |
| No timestamp check | Captured requests can be replayed forever | Reject timestamps outside a few minutes; clocks on NTP |
| One secret, no rotation plan | Rotation means downtime, so it never happens | Two active secrets during an overlap; rotation rehearsed |
| Doing the work before returning 2xx | Timeouts cause retries, which cause duplicate work | Verify, enqueue, return 2xx, process in a worker |
| Marking an event as seen before it is queued | A failed enqueue makes the retry look like a duplicate | Mark only after the enqueue succeeds |
| Assuming exactly once | Duplicate charges, emails or shipments | Unique constraint on the event ID in the worker's transaction |
| Assuming order | Old events overwrite new state | Versions, or thin events plus fetch |
| One bad message kills the worker | The queue backs up behind a poison message | Catch parse errors and panics; dead-letter and continue |
| Polling with timestamps | Missed or duplicated items around clock skew and late commits | Opaque cursors, saved after processing |
| Retrying in lockstep, or without limits | Thundering herd, overflow, or a client parked by a huge `Retry-After` | Full jitter with a capped exponent; clamped `Retry-After` |
| Long-poll wait above an idle timeout | Connections cut by a load balancer or proxy, then reconnect storms | Wait 20 to 25 seconds, below every hop |
| Sender follows redirects or skips IP checks | SSRF into metadata services and internal APIs | `https` only, dialled IP checked, special ranges blocked, no redirects |
| Webhooks as the only source of truth | Events lost during outages are lost for good | Reconciliation polling that alerts on many misses |
| Untested signature code in one of several languages | Integrations break only in production | A shared test vector in every language you ship |

## References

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
- [Domain-Driven Design: tactical design (this site)](/docs/software-design/domain-driven-design-tactical)
- [Test-Driven Development (this site)](/docs/software-design/test-driven-development)
