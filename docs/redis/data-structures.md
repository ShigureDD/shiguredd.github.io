---
sidebar_position: 2
description: Pick the right Redis data structure for the job, with the commands you use most for strings, hashes, lists, sets, sorted sets, streams and the special types, plus key naming rules.
author: ShigureDD
tags:
  - Redis
keywords:
  - redis data structures
  - redis sorted set leaderboard
  - redis streams consumer group
  - redis hash vs string
  - redis key naming
  - redis scan vs keys
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# Redis Data Structures

Picking the right type is most of Redis design. The right type makes the operation a single atomic
command. The wrong one means reading a blob, changing it in your app and writing it back, with a
race in between.

## Quick picker

| You need | Use | Key commands |
| --- | --- | --- |
| A value, a counter or a flag | String | `SET`, `GET`, `INCR`, `SET ... NX EX` |
| An object with fields | Hash | `HSET`, `HGET`, `HGETALL`, `HINCRBY` |
| A queue or a recent-items list | List | `LPUSH`, `RPOP`, `BLMOVE`, `LRANGE`, `LTRIM` |
| Unique members, membership checks | Set | `SADD`, `SISMEMBER`, `SINTER`, `SCARD` |
| Members ordered by a score | Sorted set | `ZADD`, `ZINCRBY`, `ZRANGE`, `ZREMRANGEBYSCORE` |
| An append-only event log | Stream | `XADD`, `XREADGROUP`, `XACK`, `XAUTOCLAIM` |
| Approximate unique counts | HyperLogLog | `PFADD`, `PFCOUNT`, `PFMERGE` |
| Per-ID yes/no flags | Bitmap | `SETBIT`, `GETBIT`, `BITCOUNT` |
| Nearby places | Geo | `GEOADD`, `GEOSEARCH` |

## Strings

Strings hold text, numbers or binary data up to 512 MB (keep them far smaller).

```text
SET user:42:name "Tom"
SET session:abc123 "{...}" EX 1800        # expires in 30 minutes
SET job:daily-report:lock "worker-1" NX EX 60   # only if it does not exist
INCR page:home:views                       # atomic counter
INCRBY credits:user:42 -5
GETEX session:abc123 EX 1800               # read and extend the TTL
```

## Hashes

A hash is a small map under one key. Use it when you read or update single fields of an object.

```text
HSET user:42 name "Tom" plan "pro" logins 0
HGET user:42 plan
HINCRBY user:42 logins 1
HGETALL user:42
HEXPIRE user:42 3600 FIELDS 1 plan         # Redis 7.4+ / Valkey 9+: TTL on one field
```

Hash or a JSON string? Use a hash when you update fields one at a time. Use a JSON string when you
always read and write the whole object, or when it is nested.

## Lists

Lists are ordered and allow duplicates. Push and pop at either end are O(1). Reading by index in the
middle is O(n).

```text
LPUSH recent:user:42 "post:9" "post:8"     # newest first
LTRIM recent:user:42 0 49                  # keep the last 50
LRANGE recent:user:42 0 9                  # first page

# A simple reliable queue: move the job to a processing list while you work on it
BLMOVE queue:emails queue:emails:processing RIGHT LEFT 5
LREM queue:emails:processing 1 "<job>"     # remove when done
```

For anything more than a simple queue, prefer streams.

## Sets

Sets hold unique, unordered members.

```text
SADD post:9:likes user:42 user:7
SISMEMBER post:9:likes user:42             # 1 = liked
SCARD post:9:likes                         # like count
SINTER user:42:following user:7:following  # mutual follows
```

## Sorted sets

Every member has a score, and members stay ordered by score. This is the type behind leaderboards,
priority queues, time-based indexes and sliding-window rate limits.

```text
ZADD leaderboard 1200 "alice" 950 "bob"
ZINCRBY leaderboard 50 "bob"
ZRANGE leaderboard 0 9 REV WITHSCORES      # top 10
ZREVRANK leaderboard "bob"                 # 0-based rank from the top

# Time index: score = Unix time in ms
ZADD orders:pending 1765862400000 "order:1001"
ZRANGE orders:pending 0 1765866000000 BYSCORE   # everything due by that time
```

## Streams

A stream is an append-only log with IDs. Consumer groups split the work across workers, track what
each one has acknowledged, and let you replay or reclaim stuck messages.

```text
XADD events MAXLEN ~ 100000 * type "signup" user "42"
XGROUP CREATE events mailers $ MKSTREAM
XREADGROUP GROUP mailers worker-1 COUNT 10 BLOCK 5000 STREAMS events >
XACK events mailers 1765862400000-0
XAUTOCLAIM events mailers worker-2 60000 0-0   # take over messages idle for 60 s
```

Pub/Sub vs streams: Pub/Sub only delivers to subscribers connected right now, and nothing is stored.
Use it for live notifications. Use streams when a missed message matters.

## Special types

```text
PFADD visitors:2026-12-16 "user:42" "user:7"
PFCOUNT visitors:2026-12-16                # approximate unique count

SETBIT active:2026-12-16 42 1              # user 42 was active
BITCOUNT active:2026-12-16

GEOADD shops 114.1694 22.3193 "mong-kok"
GEOSEARCH shops FROMLONLAT 114.17 22.32 BYRADIUS 2 km ASC
```

Redis 8 also ships JSON, vector sets, time series and probabilistic types (Bloom and Cuckoo filters,
Top-K, Count-Min sketch) in the core server. Check that your managed service and engine support them
before you design around them.

## Key naming and hygiene

- **Use a clear, colon-separated namespace:** `app:entity:id[:field]`, for example
  `shop:user:42:cart`. It makes keys readable in tools and easy to match with `SCAN`.
- **Set a TTL on anything that is not permanent.** Keys without a TTL are how a cache slowly turns
  into a memory leak.
- **Never run `KEYS *` in production.** It blocks the server while it walks every key. Use
  `SCAN 0 MATCH shop:user:* COUNT 1000` and loop on the cursor.
- **Use `UNLINK` instead of `DEL` for big keys.** It frees the memory in a background thread.
- **Avoid big keys.** A hash, list or set with millions of members, or a multi-megabyte string, makes
  single commands slow and replication uneven. Split them, for example by bucketing on the ID.
  Find them with `redis-cli --bigkeys` or `MEMORY USAGE <key>`.
- **Batch round trips.** Send many commands in one pipeline, or use multi-key commands such as
  `MGET`. Network round trips cost far more than the commands themselves.

## References

- [Redis data types](https://redis.io/docs/latest/develop/data-types/)
- [Redis strings](https://redis.io/docs/latest/develop/data-types/strings/)
- [Redis sorted sets](https://redis.io/docs/latest/develop/data-types/sorted-sets/)
- [Redis Streams](https://redis.io/docs/latest/develop/data-types/streams/)
- [HEXPIRE (Redis)](https://redis.io/docs/latest/commands/hexpire/)
- [HEXPIRE (Valkey)](https://valkey.io/commands/hexpire/)
- [What's new in Redis 8.0](https://redis.io/docs/latest/develop/whats-new/8-0/)
- [SCAN](https://redis.io/docs/latest/commands/scan/)
- [UNLINK](https://redis.io/docs/latest/commands/unlink/)
- [redis-cli](https://redis.io/docs/latest/develop/tools/cli/)
