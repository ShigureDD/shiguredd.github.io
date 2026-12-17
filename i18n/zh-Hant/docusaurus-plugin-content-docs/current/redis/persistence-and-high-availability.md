---
sidebar_position: 5
description: Redis 如何在重啟和故障後保留資料，涵蓋 RDB 快照、AOF、複寫、Sentinel 和 Cluster，以及安全基礎和維運檢查清單。
author: ShigureDD
tags:
  - Redis
keywords:
  - redis rdb vs aof
  - redis appendfsync everysec
  - redis replication
  - redis sentinel
  - redis cluster hash slots
  - redis hash tags
  - redis acl
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# Redis 持久化與高可用性

Redis 把所有資料放在記憶體中，所以依賴它之前有兩個問題很重要：重啟後還剩下甚麼，以及伺服器故障時會怎樣。如果 Redis 只是快取，誠實的答案可以是「甚麼都不剩，而這沒有問題」。如果它存放 session、佇列或鎖，兩者都要規劃。

## 持久化：RDB 與 AOF

| | RDB 快照 | AOF（只附加檔案） |
| --- | --- | --- |
| 寫入內容 | 整個資料集的時間點副本 | 每個寫入指令，附加到日誌 |
| 當機時遺失的資料 | 自上次快照以來的所有資料（通常是數分鐘） | 使用 `appendfsync everysec` 時約一秒 |
| 重啟速度 | 載入快 | 較慢；需要重播日誌 |
| 檔案大小 | 精簡 | 較大；在背景重寫以壓縮 |
| 適用於 | 備份、快速重啟、快取 | 不想遺失的資料 |

```text
# redis.conf
save 3600 1 300 100 60 10000   # snapshot if N changes happened within M seconds
appendonly yes
appendfsync everysec           # always = safest and slowest, no = leave it to the OS
```

常見選擇：

- **純快取：** 不做持久化，或只用 RDB 讓重啟後更快預熱。
- **重視的資料：** AOF 配合 `everysec`，再加上 RDB 作備份。Redis 可載入 AOF 內的 RDB 前置段（preamble）以加快重啟。

RDB 快照和 AOF 重寫都會 `fork()` 程序。fork 期間的寫入會複製記憶體分頁（copy-on-write），所以要預留空間：在寫入頻繁的實例上，`maxmemory` 要遠低於機器的 RAM。託管服務通常會透過一個參數為你保留這部分記憶體，在決定節點大小前值得先了解。

## 複寫

主節點把它的寫入串流到一個或多個副本。

- **複寫是非同步的。** 主節點已確認的寫入，若主節點在副本收到前故障，可能會遺失。`WAIT <numreplicas> <timeout>` 會阻塞直到副本確認，這能收窄差距，但不會令 Redis 變成強一致。
- **副本可以處理讀取，** 但可能稍為落後。寫入後不要立即從副本讀取自己剛寫的資料。
- **沒有持久化又會自動重啟的主節點很危險：** 它可能以空白狀態回來，副本隨後會同步成空的資料集。請在主節點啟用持久化，或關閉自動重啟。

## Sentinel 與 Cluster

| | Sentinel | Cluster |
| --- | --- | --- |
| 用途 | 為一個主節點及其副本提供自動容錯移轉 | 把資料分片到多個主節點，每個都有副本 |
| 擴展寫入 | 否，只有一個主節點 | 是，增加分片 |
| 資料大小 | 受限於單一節點的記憶體 | 分散到各分片 |
| 用戶端支援 | 用戶端向 Sentinel 查詢目前的主節點 | 用戶端必須支援 cluster 並跟隨重新導向 |
| 多鍵指令 | 適用於任何鍵 | 只限所有鍵都在同一個 hash slot 時 |
| 最小配置 | 3 個 Sentinel 程序、1 個主節點、1 個以上副本 | 3 個主節點（最好每個都有副本） |

### Hash slot 與 hash tag

Cluster 把鍵分配到 **16,384 個 hash slot**，每個主節點擁有其中一段範圍。鍵所屬的 slot 由鍵的雜湊值決定，所以跨鍵的 `MGET`、交易和 Lua 腳本，除非所有鍵都落在同一個 slot，否則會以 `CROSSSLOT` 錯誤失敗。

使用 **hash tag** 把相關的鍵強制放在一起。只有 `{...}` 內的部分會被雜湊：

```text
SET {user:42}:profile "..."
SET {user:42}:cart "..."
MGET {user:42}:profile {user:42}:cart     # same slot, so this works
```

不要在所有鍵上都用同一個 tag，否則一個分片會承受全部流量。另外請注意，Redis Cluster 只支援 database 0，所以不能使用 `SELECT`。（Valkey 9.0 及之後的版本在 cluster 模式下支援編號資料庫。）

## 安全基礎

- **切勿把 6379 埠暴露到互聯網。** 把 Redis 放在私有子網，只允許應用程式的安全群組或網絡存取。
- **使用 ACL，而不只是一個共用密碼。** 為每個應用程式建立一個使用者，只給予它需要的指令和鍵模式：

  ```text
  ACL SETUSER shop-api on >long-random-password ~shop:* +@read +@write -@dangerous
  ```

- **啟用 TLS** 保護應用程式與 Redis 之間的流量，尤其是跨網絡或跨 VPC 時。
- **透過 ACL 為應用程式使用者封鎖危險指令**，例如 `FLUSHALL`、`FLUSHDB`、`KEYS`、`CONFIG` 和 `DEBUG`。
- **不要把機密寫在程式碼中。** 在執行時從機密儲存區載入 Redis URL 和密碼。

## 維運檢查清單

| 檢查項目 | 方法 |
| --- | --- |
| 已用記憶體與上限 | `INFO memory`：`used_memory`、`maxmemory`、`mem_fragmentation_ratio` |
| 淘汰次數與命中率 | `INFO stats`：`evicted_keys`、`keyspace_hits`、`keyspace_misses` |
| 慢指令 | `SLOWLOG GET 10`，以及 `LATENCY DOCTOR` |
| 大型鍵與熱門鍵 | `redis-cli --bigkeys`、`redis-cli --hotkeys`（需要 LFU 策略）、`MEMORY USAGE <key>` |
| 已連線的用戶端 | `INFO clients`；留意連線洩漏和被阻塞的用戶端 |
| 複寫健康狀況 | `INFO replication`：副本延遲和連線狀態 |
| 持久化健康狀況 | `INFO persistence`：上次儲存狀態、AOF 重寫狀態 |

能預防大部分事故的習慣：

- 在用戶端設定**連線和指令逾時**，並透過連線池重用連線，而不是每個請求開一條新連線。
- 在熱門路徑上避免對大型鍵使用 O(n) 指令（對巨大 hash 用 `HGETALL`、對長 list 用 `LRANGE 0 -1`、對大型 set 用 `SMEMBERS`）。改用 `HSCAN`、`SSCAN` 和分頁。
- 在需要之前先測試容錯移轉。大部分託管服務都有「測試容錯移轉」功能；確認應用程式能自行重新連線。
- 按排程用 RDB 快照備份，並真的還原一次以確認可用。

## 參考資料

- [Redis persistence](https://redis.io/docs/latest/operate/oss_and_stack/management/persistence/)
- [Redis replication](https://redis.io/docs/latest/operate/oss_and_stack/management/replication/)
- [WAIT](https://redis.io/docs/latest/commands/wait/)
- [High availability with Redis Sentinel](https://redis.io/docs/latest/operate/oss_and_stack/management/sentinel/)
- [Scale with Redis Cluster](https://redis.io/docs/latest/operate/oss_and_stack/management/scaling/)
- [Redis cluster specification](https://redis.io/docs/latest/operate/oss_and_stack/reference/cluster-spec/)
- [Numbered databases in Valkey 9.0](https://valkey.io/blog/numbered-databases/)
- [Redis ACL](https://redis.io/docs/latest/operate/oss_and_stack/management/security/acl/)
- [redis-cli](https://redis.io/docs/latest/develop/tools/cli/)
- [Diagnosing latency issues](https://redis.io/docs/latest/operate/oss_and_stack/management/optimization/latency/)
