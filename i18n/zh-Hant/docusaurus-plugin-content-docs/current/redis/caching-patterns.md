---
sidebar_position: 3
description: 在正式環境經得起考驗的 Redis 快取模式，包括 cache-aside、write-through、帶抖動的 TTL、失效處理、淘汰策略，以及如何防止快取雪崩。
author: ShigureDD
tags:
  - Redis
  - Cache
keywords:
  - redis cache aside
  - redis write through
  - redis ttl jitter
  - redis maxmemory-policy
  - redis allkeys-lru vs allkeys-lfu
  - cache stampede
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# Redis 快取模式

快取容易加上去，卻難以做好。困難的地方總是那兩個：保持足夠新鮮，以及在大量鍵同時缺失的那一刻撐得住。

## Cache-aside（延遲載入）

應用程式先查 Redis。未命中時讀取資料庫，把結果連同 TTL 寫入 Redis，然後回傳。這是預設模式，因為只有真正被讀取的資料才會被快取，而且 Redis 故障時只會變成「較慢」，而不是「停擺」。

```ts
import {createClient} from 'redis';

const redis = createClient({url: process.env.REDIS_URL});
await redis.connect();

const TTL_SECONDS = 300;

export async function getProduct(id: string): Promise<Product | null> {
  const key = `shop:product:${id}`;

  try {
    const cached = await redis.get(key);
    if (cached !== null) return JSON.parse(cached);
  } catch (err) {
    // Redis is down or slow: log it and fall through to the database.
    console.warn('cache read failed', err);
  }

  const product = await db.products.findById(id);

  // Cache misses too (negative caching), with a shorter TTL, so a missing ID
  // cannot hammer the database.
  const ttl = product ? withJitter(TTL_SECONDS) : 30;
  await redis.set(key, JSON.stringify(product), {EX: ttl}).catch(() => {});

  return product;
}

/** Spread expiries by +/-10% so keys written together do not expire together. */
function withJitter(seconds: number): number {
  return Math.round(seconds * (0.9 + Math.random() * 0.2));
}
```

## Write-through 與 write-behind

| 模式 | 運作方式 | 適用於 | 注意 |
| --- | --- | --- | --- |
| Cache-aside | 應用程式在未命中時讀取資料庫並填入快取 | 大部分以讀取為主的資料 | 在 TTL 到期或失效前資料可能過時 |
| Write-through | 應用程式寫入資料庫，然後在同一個請求中更新快取 | 寫入後隨即被讀取的資料 | 快取了沒人讀取的資料 |
| Write-behind | 應用程式寫入快取，由 worker 稍後寫回資料庫 | 極高寫入量、計數器 | 若 Redis 在寫回前故障會遺失資料 |

Write-behind 會令 Redis 在一段時間內成為唯一可信來源。只有在你已規劃好持久化，並能承受遺失最後幾秒寫入的情況下才使用。

## 失效處理

- **寫入時刪除，而不是更新。** 資料庫寫入提交後，`DEL`（或 `UNLINK`）該鍵，讓下一次讀取重新填入。從寫入路徑更新快取，會與正在用較舊資料重新填入快取的並行讀取發生競爭。
- **一律保留 TTL 作為安全網。** 失效訊息會遺失。TTL 限制了過時值可以存活多久。
- **大量變更時為鍵加上版本。** 在鍵中加入版本（`shop:v3:product:42`），當快取資料的結構改變時遞增版本。舊鍵會自行過期。
- **如果有很多應用程式實例並各自有本機的程序內快取，** 可考慮用戶端快取（`CLIENT TRACKING`），或用一個 Pub/Sub 頻道通知每個實例丟棄某個鍵。

## 淘汰策略

當 Redis 達到 `maxmemory` 時，由 `maxmemory-policy` 決定怎樣處理。

| 策略 | 淘汰對象 | 使用時機 |
| --- | --- | --- |
| `noeviction` | 不淘汰；寫入以 OOM 錯誤失敗 | Redis 存放不能遺失的資料（佇列、鎖） |
| `allkeys-lru` | 最近最少使用的鍵 | 純快取，安全的首選 |
| `allkeys-lfu` | 最不常使用的鍵 | 熱門鍵組合穩定的純快取 |
| `volatile-lru` / `volatile-lfu` | 在**有** TTL 的鍵中按 LRU / LFU | 混合用途：快取鍵有 TTL，其他鍵沒有 |
| `volatile-ttl` | 最快到期的鍵 | 你希望由 TTL 決定先淘汰誰 |
| `allkeys-lrm` / `volatile-lrm` | 最近最少修改的鍵（Redis 8.6+）；讀取不計算在內 | 當生產者停止更新時應逐漸淘汰的資料 |
| `allkeys-random` / `volatile-random` | 隨機一個鍵 | 很少是最佳選擇 |

開源版本的預設值是 `noeviction`。對純快取而言，這代表記憶體滿了之後寫入會開始失敗，通常不是你想要的。託管服務往往會設定自己的預設值（有幾個使用 `volatile-lru`），所以應查看參數群組或設定，而不是想當然。

```text
CONFIG GET maxmemory-policy
INFO memory          # used_memory, maxmemory, mem_fragmentation_ratio
INFO stats           # evicted_keys, keyspace_hits, keyspace_misses
```

命中率 = `keyspace_hits / (keyspace_hits + keyspace_misses)`。如可以，按每個快取分別追蹤，因為一個有問題的鍵模式可能被良好的整體數字掩蓋。

## 快取雪崩

快取雪崩（cache stampede，又稱 thundering herd）是指一個熱門鍵過期時，數百個請求同時未命中，全部執行同一個昂貴的查詢，令資料庫倒下。阻止它的方法，由最簡單開始：

1. **TTL 抖動。** 上面的範例已包含。避免大量鍵在同一秒過期。
2. **重建鎖。** 只有取得鎖的請求負責重建；其他請求短暫等待後重試快取，或提供過時的副本。

   ```ts
   const lockKey = `${key}:rebuild`;
   const gotLock = await redis.set(lockKey, '1', {NX: true, EX: 10});
   if (!gotLock) {
     await sleep(50);
     return getProduct(id); // retry; add a retry limit in real code
   }
   ```

3. **Stale-while-revalidate。** 在值內存放一個軟到期時間，並在鍵上設定較長的硬 TTL。過了軟到期時間後，先提供過時的值，並在背景重新整理（用上面的鎖保護）。
4. **提前重新整理。** 對少量極熱門的鍵，由排程工作在它們過期前重新整理，讓讀取者永遠不會遇到未命中。

## 檢查清單

- [ ] 每個快取鍵都有 TTL，批量寫入的鍵帶有抖動。
- [ ] Redis 無法使用時，應用程式仍能運作，只是較慢（已設定逾時、已捕捉錯誤）。
- [ ] 寫入在資料庫提交後使鍵失效。
- [ ] `maxmemory` 和 `maxmemory-policy` 是刻意設定的。
- [ ] 命中率、淘汰次數和記憶體已放上儀表板並設有警報。
- [ ] 熱門鍵有防雪崩保護。
- [ ] 值保持細小：只快取頁面需要的內容，而不是整個資料庫的資料列關係圖。

## 參考資料

- [Key eviction (Redis)](https://redis.io/docs/latest/develop/reference/eviction/)
- [What's new in Redis 8.6](https://redis.io/docs/latest/develop/whats-new/8-6/)
- [Client-side caching in Redis](https://redis.io/docs/latest/develop/reference/client-side-caching/)
- [Caching strategies (Amazon ElastiCache)](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/Strategies.html)
- [Engine-specific parameters (Amazon ElastiCache)](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/ParameterGroups.Engine.html)
