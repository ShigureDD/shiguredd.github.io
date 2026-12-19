---
sidebar_position: 1
description: Redis 是甚麼、何時適合使用、何時不適合，2024 年授權變更後 Redis 與 Valkey 的分別，以及 AWS、Azure 和 Google Cloud 上的託管選項。
author: ShigureDD
tags:
  - Redis
  - Cache
keywords:
  - redis overview
  - redis vs valkey
  - redis license
  - elasticache
  - memorystore
  - azure managed redis
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# Redis 概覽

Redis 是一個記憶體內資料儲存。它把資料放在 RAM 中，大部分指令的回應時間遠低於一毫秒，並提供真正的資料結構（hash、list、set、sorted set、stream），而不只是單純的鍵值 blob。大部分團隊最初把它當作快取使用，之後再用於 session、限流、佇列和排行榜。

## Redis 適合的場景

| 使用場景 | Redis 為何適合 | 備註 |
| --- | --- | --- |
| 資料庫或 API 前面的快取 | 讀取快、每個鍵可設 TTL、有淘汰策略 | [快取模式](./caching-patterns.md) |
| Session 及短期 token | 鍵會自行過期 | 每個鍵都要設定 TTL |
| 限流 | 原子性的 `INCR` 和 sorted set | [限流與鎖](./rate-limiting-and-locks.md) |
| 排行榜及排名 | Sorted set 按分數保持成員排序 | [資料結構](./data-structures.md) |
| 輕量佇列及事件日誌 | 帶 consumer group 的 list 和 stream | 需要重播時用 stream 而非 Pub/Sub |
| 計算不重複訪客數 | HyperLogLog 每個鍵約用 12 KB 計數 | 近似值，標準誤差約 0.81% |

## 不適合的場景

- **作為重要資料的唯一副本。** Redis 可以持久化到磁碟，但它的設計以記憶體為中心。除非你已仔細規劃持久化和複寫，否則應把唯一可信來源保留在資料庫中。請參閱[持久化與高可用性](./persistence-and-high-availability.md)。
- **資料量遠大於 RAM。** 記憶體是成本的主要來源。放不進記憶體的資料集應該放在資料庫中。
- **臨時查詢。** 預設沒有 SQL，也沒有次要索引。你要按已知的查詢來設計鍵。（Redis 8 內建查詢引擎，但那是另一種設計。）
- **作為有傳遞保證的訊息代理。** Pub/Sub 是發出即不管（fire-and-forget）。Stream 較好，但對於業務關鍵的訊息，SQS、Kafka 或 RabbitMQ 這類代理是更安全的選擇。

## Redis、Valkey 與授權變更

| 版本 | 授權 | 備註 |
| --- | --- | --- |
| Redis 7.2 及更早 | BSD 3-Clause | 開源，各雲端供應商都在使用 |
| Redis 7.4 (2024) | RSALv2 或 SSPLv1 | 原始碼公開（source-available），未獲 OSI 認可 |
| Redis 8 (2025) | AGPLv3、RSALv2 或 SSPLv1 | AGPLv3 獲 OSI 認可，但屬 copyleft |
| Valkey 7.2.4+ | BSD 3-Clause | Linux Foundation 從 Redis 7.2.4 分支出來的版本 |

實際上這代表：

- **Valkey** 可直接取代 Redis 7.2 的用戶端和指令。AWS 和 Google Cloud 提供它作為託管引擎，價格通常比它們的 Redis OSS 引擎低。
- **Redis 8** 把以前的 Redis Stack 模組（JSON、具向量搜尋的查詢引擎、時間序列及機率型資料類型）整合到核心伺服器中。
- 自行託管較新版本前，先與負責審批相依套件的人確認授權。使用託管服務通常會把這個問題轉移給供應商。

## 託管選項

| 雲端 | 服務 | 引擎 |
| --- | --- | --- |
| AWS | Amazon ElastiCache | Valkey、Redis OSS、Memcached |
| AWS | Amazon MemoryDB | Valkey、Redis OSS，具持久的多可用區交易日誌 |
| Azure | Azure Managed Redis（Azure Cache for Redis 正在退役：Enterprise 層級於 2027 年 3 月 31 日，Basic、Standard 和 Premium 於 2028 年 9 月 30 日） | Redis |
| Google Cloud | Memorystore | Valkey、Redis、Redis Cluster |

託管服務會處理修補、容錯移轉和備份。你仍然要負責鍵的設計、TTL、記憶體容量規劃和淘汰策略。

## 在本機試用

```bash
docker run -d --name redis -p 6379:6379 redis:8
docker exec -it redis redis-cli
```

```text
127.0.0.1:6379> SET greeting "hello" EX 60
OK
127.0.0.1:6379> GET greeting
"hello"
127.0.0.1:6379> TTL greeting
(integer) 57
```

如使用 Valkey，請用 `valkey/valkey` 映像和 `valkey-cli`。指令完全相同。

## 本章節的筆記

- [資料結構](./data-structures.md)：如何選擇資料類型，以及最常用的指令。
- [快取模式](./caching-patterns.md)：cache-aside、TTL、淘汰及快取雪崩（cache stampede）。
- [限流與鎖](./rate-limiting-and-locks.md)：固定窗口、滑動窗口，以及安全的鎖。
- [持久化與高可用性](./persistence-and-high-availability.md)：RDB、AOF、副本、Sentinel、Cluster 及維運檢查清單。

## 參考資料

- [Redis licenses](https://redis.io/legal/licenses/)
- [Redis is now available under the AGPLv3 open source license](https://redis.io/blog/agplv3/)
- [What's new in Redis 8.0](https://redis.io/docs/latest/develop/whats-new/8-0/)
- [Linux Foundation launches open source Valkey community](https://www.linuxfoundation.org/press/linux-foundation-launches-open-source-valkey-community)
- [Redis HyperLogLog](https://redis.io/docs/latest/develop/data-types/probabilistic/hyperloglogs/)
- [What is Amazon ElastiCache?](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/WhatIs.html)
- [What is Amazon MemoryDB?](https://docs.aws.amazon.com/memorydb/latest/devguide/what-is-memorydb.html)
- [What is Azure Managed Redis?](https://learn.microsoft.com/en-us/azure/redis/overview)
- [Azure Cache for Redis retirement FAQ](https://learn.microsoft.com/en-us/azure/azure-cache-for-redis/retirement-faq)
- [Memorystore for Valkey overview](https://docs.cloud.google.com/memorystore/docs/valkey/product-overview)
- [Memorystore for Redis Cluster overview](https://docs.cloud.google.com/memorystore/docs/cluster/memorystore-for-redis-cluster-overview)
- [Memorystore for Redis overview](https://docs.cloud.google.com/memorystore/docs/redis/memorystore-for-redis-overview)
