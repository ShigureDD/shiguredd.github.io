---
sidebar_position: 2
description: 按工作需要選擇合適的 Redis 資料結構，包括 string、hash、list、set、sorted set、stream 及特殊類型最常用的指令，以及鍵的命名規則。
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

# Redis 資料結構

選對資料類型就是 Redis 設計的大部分工作。選對了，操作只需一個原子指令。選錯了，就要讀取整個 blob、在應用程式中修改，再寫回去，中間還有競爭條件。

## 快速選擇

| 你需要 | 使用 | 主要指令 |
| --- | --- | --- |
| 一個值、計數器或旗標 | String | `SET`、`GET`、`INCR`、`SET ... NX EX` |
| 有多個欄位的物件 | Hash | `HSET`、`HGET`、`HGETALL`、`HINCRBY` |
| 佇列或最近項目清單 | List | `LPUSH`、`RPOP`、`BLMOVE`、`LRANGE`、`LTRIM` |
| 不重複成員、成員檢查 | Set | `SADD`、`SISMEMBER`、`SINTER`、`SCARD` |
| 按分數排序的成員 | Sorted set | `ZADD`、`ZINCRBY`、`ZRANGE`、`ZREMRANGEBYSCORE` |
| 只可附加的事件日誌 | Stream | `XADD`、`XREADGROUP`、`XACK`、`XAUTOCLAIM` |
| 近似的不重複計數 | HyperLogLog | `PFADD`、`PFCOUNT`、`PFMERGE` |
| 每個 ID 的是／否旗標 | Bitmap | `SETBIT`、`GETBIT`、`BITCOUNT` |
| 附近地點 | Geo | `GEOADD`、`GEOSEARCH` |

## Strings

String 可存放文字、數字或二進位資料，上限 512 MB（實際應遠小於此）。

```text
SET user:42:name "Tom"
SET session:abc123 "{...}" EX 1800        # expires in 30 minutes
SET job:daily-report:lock "worker-1" NX EX 60   # only if it does not exist
INCR page:home:views                       # atomic counter
INCRBY credits:user:42 -5
GETEX session:abc123 EX 1800               # read and extend the TTL
```

## Hashes

Hash 是一個鍵下的小型映射表。當你要讀取或更新物件的單一欄位時使用。

```text
HSET user:42 name "Tom" plan "pro" logins 0
HGET user:42 plan
HINCRBY user:42 logins 1
HGETALL user:42
HEXPIRE user:42 3600 FIELDS 1 plan         # Redis 7.4+ / Valkey 9+: TTL on one field
```

用 hash 還是 JSON 字串？逐個欄位更新時用 hash。總是整個物件讀寫，或物件有巢狀結構時，用 JSON 字串。

## Lists

List 有順序，允許重複。在任何一端推入和彈出都是 O(1)。按索引讀取中間的元素是 O(n)。

```text
LPUSH recent:user:42 "post:9" "post:8"     # newest first
LTRIM recent:user:42 0 49                  # keep the last 50
LRANGE recent:user:42 0 9                  # first page

# A simple reliable queue: move the job to a processing list while you work on it
BLMOVE queue:emails queue:emails:processing RIGHT LEFT 5
LREM queue:emails:processing 1 "<job>"     # remove when done
```

如果不只是簡單佇列，應優先使用 stream。

## Sets

Set 存放不重複、無序的成員。

```text
SADD post:9:likes user:42 user:7
SISMEMBER post:9:likes user:42             # 1 = liked
SCARD post:9:likes                         # like count
SINTER user:42:following user:7:following  # mutual follows
```

## Sorted sets

每個成員都有一個分數，成員會按分數保持排序。排行榜、優先佇列、按時間的索引和滑動窗口限流背後都是這個類型。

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

Stream 是帶 ID 的只可附加日誌。Consumer group 把工作分配給多個 worker，追蹤每個 worker 已確認的訊息，並讓你重播或取回卡住的訊息。

```text
XADD events MAXLEN ~ 100000 * type "signup" user "42"
XGROUP CREATE events mailers $ MKSTREAM
XREADGROUP GROUP mailers worker-1 COUNT 10 BLOCK 5000 STREAMS events >
XACK events mailers 1765862400000-0
XAUTOCLAIM events mailers worker-2 60000 0-0   # take over messages idle for 60 s
```

Pub/Sub 與 stream 的分別：Pub/Sub 只會傳送給當下已連線的訂閱者，不會儲存任何內容。即時通知用 Pub/Sub。錯過訊息會有影響時用 stream。

## 特殊類型

```text
PFADD visitors:2026-12-16 "user:42" "user:7"
PFCOUNT visitors:2026-12-16                # approximate unique count

SETBIT active:2026-12-16 42 1              # user 42 was active
BITCOUNT active:2026-12-16

GEOADD shops 114.1694 22.3193 "mong-kok"
GEOSEARCH shops FROMLONLAT 114.17 22.32 BYRADIUS 2 km ASC
```

Redis 8 的核心伺服器亦內建 JSON、vector set、時間序列及機率型資料類型（Bloom 和 Cuckoo 過濾器、Top-K、Count-Min sketch）。圍繞它們設計之前，先確認你的託管服務和引擎是否支援。

## 鍵的命名與良好習慣

- **使用清晰、以冒號分隔的命名空間：** `app:entity:id[:field]`，例如 `shop:user:42:cart`。這樣在工具中容易閱讀，也方便用 `SCAN` 匹配。
- **非永久的資料一律設定 TTL。** 沒有 TTL 的鍵，正是快取慢慢變成記憶體洩漏的原因。
- **切勿在正式環境執行 `KEYS *`。** 它會逐一走訪所有鍵，期間阻塞伺服器。請使用 `SCAN 0 MATCH shop:user:* COUNT 1000` 並按 cursor 迴圈。
- **大型鍵用 `UNLINK` 代替 `DEL`。** 它會在背景執行緒釋放記憶體。
- **避免大型鍵。** 有數百萬成員的 hash、list 或 set，或數 MB 的字串，會令單一指令變慢，複寫也不均勻。應把它們拆分，例如按 ID 分桶。可用 `redis-cli --bigkeys` 或 `MEMORY USAGE <key>` 找出它們。
- **合併往返。** 在一個 pipeline 中傳送多個指令，或使用 `MGET` 這類多鍵指令。網絡往返的成本遠高於指令本身。

## 參考資料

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
