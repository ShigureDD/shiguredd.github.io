---
sidebar_position: 4
description: 用 Redis 實作限流和分散式鎖，包括以 INCR 實作固定窗口、以 sorted set 和 Lua 實作滑動窗口、安全地釋放鎖，以及 Redlock 何時不足夠。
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

# 用 Redis 實作限流與鎖

兩個問題需要的東西相同：一次檢查加一次更新，作為一個原子步驟完成，並由所有應用程式實例共用。Redis 一次只執行一個指令、交易或 Lua 腳本，所以只要不把檢查和更新拆成多次往返，這就很容易做到。

## 固定窗口

按每個用戶端、每個窗口計算請求數。簡單、便宜，對大部分 API 已足夠。

```text
INCR ratelimit:user:42:202612161530        # key includes the current minute
EXPIRE ratelimit:user:42:202612161530 60 NX
```

- `EXPIRE ... NX`（Redis 7.0+）只會在鍵沒有 TTL 時才設定 TTL，所以你可以把兩個指令放在同一個 pipeline 中傳送，而不會在每次請求時重設窗口。
- 如果 `INCR` 的結果不超過上限，就允許該請求。
- 弱點：用戶端可以在 15:30:59 送出整個上限的請求，在 15:31:00 再送一次，所以在窗口交界的短時間突發中，最多可有兩倍上限的請求通過。

## 用 sorted set 實作滑動窗口

每個請求存放一個成員，以時間戳作分數，只計算最近一個窗口內的成員。這樣就消除了交界處的突發。以 Lua 腳本執行，讓修剪、計數和新增成為原子操作。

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

代價是窗口內每個請求都佔用一個 sorted set 成員，所以適合每個窗口數百次的上限，而不是數百萬次。高流量時，可用 **token bucket**（在 hash 中存放 `tokens` 和 `last_refill`，在 Lua 腳本中補充）或 **滑動窗口計數器**（按上一個固定窗口仍重疊的比例加權）。

實務要點：

- **從單一來源取得時間。** 應用程式伺服器的時鐘會漂移。要麼從可信來源傳入時間戳，要麼在腳本內用 `redis.call('TIME')` 讀取 Redis 的時間。
- **告訴用戶端何時重試：** 回傳 HTTP 429 及 `Retry-After` 標頭，並考慮在限流標頭中提供剩餘配額，讓守規矩的用戶端可以提早放慢。
- **決定 Redis 故障時怎樣處理。** 失效開放（全部允許）可保持 API 運作；失效關閉可保護後端。按每個端點選擇。

## 分散式鎖

鎖可以阻止兩個 worker 同時做同一份工作，例如同一個 cron job 的兩個實例。

### 取得

```text
SET lock:report:daily 3f9c2a7e-... NX PX 30000
```

- `NX`：只在沒有人持有鎖時才設定。
- `PX 30000`：即使持有者當機，鎖也會在 30 秒後過期，所以永遠不會卡住。
- 值是這個持有者獨有的隨機 token。安全釋放時需要用到它。

### 釋放

切勿用單純的 `DEL` 釋放。如果你的工作所花的時間比 TTL 長，鎖已經過期並被另一個 worker 取得，`DEL` 就會刪除**他們的**鎖。請在一個原子腳本中比較 token 再刪除：

```lua
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
else
  return 0
end
```

如果工作可能比 TTL 更長，在持有鎖期間用類似的「先比較再 `PEXPIRE`」腳本定期延長鎖。

### 了解鎖能保證甚麼

當鎖是為了**效率**時，單節點 Redis 鎖就足夠：避免重複工作，偶爾重複一次只會浪費，不會造成損害。

當鎖要保護**正確性**時就不足夠，例如確保款項只轉移一次：

- 漫長的垃圾回收暫停或網絡延遲，可能令持有者以為自己仍擁有一個其實已過期的鎖。
- 在非同步複寫下，容錯移轉可能令剛在舊主節點上取得的鎖遺失。

Redlock（在多數獨立 Redis 節點上取得鎖）處理了容錯移轉的情況，但它仍依賴時間假設，並且備受爭議。要保證正確性，請使用 **fencing token**：一個每次授予鎖時都會遞增的數字（例如來自 `INCR`），受保護的資源會檢查它，若比已見過的更舊就拒絕。更好的做法是直接在資料庫中強制執行，例如用唯一約束、條件式更新或資料列鎖。

## 總結

| 需要 | 使用 |
| --- | --- |
| 簡單的每分鐘 API 上限 | 用 `INCR` + `EXPIRE NX` 實作固定窗口 |
| 窗口邊界沒有突發，流量中等 | 用 sorted set 和 Lua 實作滑動窗口 |
| 高流量、平滑的上限 | 在 Lua 中實作 token bucket 或滑動窗口計數器 |
| 避免重複的 cron 或背景工作 | `SET NX PX` + 釋放時檢查 token |
| 只執行一次的副作用 | Fencing token 或資料庫約束，而不只是 Redis 鎖 |

## 參考資料

- [EXPIRE](https://redis.io/docs/latest/commands/expire/)
- [SET](https://redis.io/docs/latest/commands/set/)
- [Scripting with Lua](https://redis.io/docs/latest/develop/programmability/eval-intro/)
- [Distributed locks with Redis](https://redis.io/docs/latest/develop/clients/patterns/distributed-locks/)
- [How to do distributed locking (Martin Kleppmann)](https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html)
- [RFC 6585: Additional HTTP Status Codes (429 Too Many Requests)](https://www.rfc-editor.org/rfc/rfc6585.html)
- [RFC 9110: HTTP Semantics (Retry-After)](https://www.rfc-editor.org/rfc/rfc9110.html)
