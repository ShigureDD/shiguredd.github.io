---
sidebar_position: 4
description: Rate limiting and distributed locks with Redis, including fixed windows with INCR, sliding windows with sorted sets and Lua, safe lock release, and when Redlock is not enough.
author: ShigureDD
tags:
  - Redis
keywords:
  - redis rate limiting
  - redis sliding window rate limit
  - redis distributed lock
  - redis set nx px
  - redlock
  - fencing token
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# Rate Limiting and Locks with Redis

Both problems need the same thing: a check and an update that happen as one atomic step, shared by
every app instance. Redis runs each command, transaction and Lua script one at a time, which makes
that easy as long as you do not split the check and the update across round trips.

## Fixed window

Count requests per client per window. Simple, cheap and good enough for most APIs.

```text
INCR ratelimit:user:42:202612161530        # key includes the current minute
EXPIRE ratelimit:user:42:202612161530 60 NX
```

- `EXPIRE ... NX` (Redis 7.0+) only sets the TTL when the key has none, so you can send both
  commands in one pipeline without resetting the window on every request.
- Allow the request if the `INCR` result is at or below the limit.
- The weakness: a client can send the full limit at 15:30:59 and again at 15:31:00, so up to twice
  the limit can pass in a short burst across the boundary.

## Sliding window with a sorted set

Store one member per request, scored by its timestamp, and count only the members inside the last
window. This removes the boundary burst. Run it as a Lua script so the trim, count and add are
atomic.

```lua
-- KEYS[1] = rate limit key
-- ARGV[1] = now (ms), ARGV[2] = window (ms), ARGV[3] = limit, ARGV[4] = unique request id
local now    = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit  = tonumber(ARGV[3])

redis.call('ZREMRANGEBYSCORE', KEYS[1], 0, now - window)
local count = redis.call('ZCARD', KEYS[1])

if count < limit then
  redis.call('ZADD', KEYS[1], now, ARGV[4])
  redis.call('PEXPIRE', KEYS[1], window)
  return 1   -- allowed
end
return 0     -- rejected
```

```ts
const allowed = await redis.eval(SLIDING_WINDOW_LUA, {
  keys: [`ratelimit:user:${userId}`],
  arguments: [String(Date.now()), '60000', '100', crypto.randomUUID()],
});
```

The cost is one sorted set member per request in the window, so it suits limits in the hundreds
per window, not millions. For high volumes, use a **token bucket** (store `tokens` and
`last_refill` in a hash, refill in the Lua script) or a **sliding window counter** (weight the
previous fixed window by how much of it still overlaps).

Practical points:

- **Take the time from one place.** Clocks on app servers drift. Either pass a timestamp from a
  trusted source or read Redis time inside the script with `redis.call('TIME')`.
- **Tell clients when to retry:** return HTTP 429 with a `Retry-After` header, and consider the
  remaining quota in rate limit headers so well-behaved clients can slow down early.
- **Decide what happens when Redis is down.** Failing open (allow everything) keeps the API up;
  failing closed protects the backend. Choose per endpoint.

## Distributed locks

A lock stops two workers doing the same job at once, for example two instances of a cron job.

### Acquire

```text
SET lock:report:daily 3f9c2a7e-... NX PX 30000
```

- `NX`: only set it if nobody holds the lock.
- `PX 30000`: the lock expires after 30 seconds even if the holder crashes, so it can never be
  stuck forever.
- The value is a random token unique to this holder. You need it to release safely.

### Release

Never release with a plain `DEL`. If your work took longer than the TTL, the lock already expired
and another worker took it, and `DEL` would delete **their** lock. Compare the token and delete in
one atomic script:

```lua
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
else
  return 0
end
```

If the work can run longer than the TTL, extend the lock periodically with a similar
compare-then-`PEXPIRE` script while you hold it.

### Know what the lock guarantees

A single-node Redis lock is fine when the lock is about **efficiency**: avoiding duplicate work that
would be wasteful but harmless if it happened twice now and then.

It is not enough when the lock protects **correctness**, for example making sure money is moved
exactly once:

- A long garbage-collection pause or network delay can make a holder believe it still owns a lock
  that has already expired.
- With asynchronous replication, a failover can lose a lock that was just acquired on the old
  primary.

Redlock (acquiring the lock on a majority of independent Redis nodes) addresses the failover case,
but it still depends on timing assumptions and has been widely debated. For correctness, use a
**fencing token**: a number that increases with every lock grant (for example from `INCR`), which
the protected resource checks and rejects if it is older than one it has already seen. Better
still, enforce it in the database itself with a unique constraint, a conditional update or a
row lock.

## Summary

| Need | Use |
| --- | --- |
| Simple per-minute API limits | Fixed window with `INCR` + `EXPIRE NX` |
| No bursts at window edges, modest volume | Sliding window with a sorted set and Lua |
| High-volume, smooth limits | Token bucket or sliding window counter in Lua |
| Avoid duplicate cron or background work | `SET NX PX` + token check on release |
| Exactly-once side effects | Fencing tokens or database constraints, not just a Redis lock |

## References

- [EXPIRE](https://redis.io/docs/latest/commands/expire/)
- [SET](https://redis.io/docs/latest/commands/set/)
- [Scripting with Lua](https://redis.io/docs/latest/develop/programmability/eval-intro/)
- [Distributed locks with Redis](https://redis.io/docs/latest/develop/clients/patterns/distributed-locks/)
- [How to do distributed locking (Martin Kleppmann)](https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html)
- [RFC 6585: Additional HTTP Status Codes (429 Too Many Requests)](https://www.rfc-editor.org/rfc/rfc6585.html)
- [RFC 9110: HTTP Semantics (Retry-After)](https://www.rfc-editor.org/rfc/rfc9110.html)
