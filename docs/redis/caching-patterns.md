---
sidebar_position: 3
description: Redis caching patterns that hold up in production, including cache-aside, write-through, TTLs with jitter, invalidation, eviction policies and how to stop a cache stampede.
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

# Redis Caching Patterns

A cache is easy to add and hard to get right. The two hard parts are always the same: keeping it
fresh enough, and surviving the moment many keys are missing at once.

## Cache-aside (lazy loading)

The app checks Redis first. On a miss it reads the database, writes the result to Redis with a TTL,
and returns it. This is the default pattern, because only data that is actually read gets cached,
and a Redis outage degrades to "slower", not "down".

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

## Write-through and write-behind

| Pattern | How it works | Good for | Watch out for |
| --- | --- | --- | --- |
| Cache-aside | App reads DB on a miss and fills the cache | Most read-heavy data | Stale data until TTL or invalidation |
| Write-through | App writes DB, then updates the cache in the same request | Data read right after it is written | Caching data nobody reads |
| Write-behind | App writes the cache, a worker flushes to the DB later | Very high write rates, counters | Data loss if Redis fails before the flush |

Write-behind makes Redis the source of truth for a while. Only use it when you have planned
persistence and can tolerate losing the last few seconds of writes.

## Invalidation

- **Delete, do not update, on write.** After the database write commits, `DEL` (or `UNLINK`) the key
  and let the next read refill it. Updating the cache from the write path races with concurrent
  reads that are refilling it with older data.
- **Always keep a TTL as the safety net.** Invalidation messages get lost. A TTL bounds how long a
  stale value can live.
- **Version keys for bulk changes.** Put a version in the key (`shop:v3:product:42`) and bump it
  when the shape of the cached data changes. Old keys expire on their own.
- **For many app instances with a local in-process cache,** consider client-side caching
  (`CLIENT TRACKING`) or a Pub/Sub channel that tells every instance to drop a key.

## Eviction policies

When Redis reaches `maxmemory`, the `maxmemory-policy` decides what happens.

| Policy | Evicts | Use when |
| --- | --- | --- |
| `noeviction` | Nothing; writes fail with an OOM error | Redis holds data you cannot lose (queues, locks) |
| `allkeys-lru` | Least recently used key | Pure cache, a safe first choice |
| `allkeys-lfu` | Least frequently used key | Pure cache with a stable set of hot keys |
| `volatile-lru` / `volatile-lfu` | LRU / LFU among keys **with** a TTL | Mixed use: cache keys have TTLs, other keys do not |
| `volatile-ttl` | Key with the nearest expiry | You want TTL to decide what goes first |
| `allkeys-lrm` / `volatile-lrm` | Least recently modified key (Redis 8.6+); reads do not count | Data that should age out when producers stop updating it |
| `allkeys-random` / `volatile-random` | A random key | Rarely the best choice |

The open-source default is `noeviction`. On a pure cache that means writes start failing when memory
is full, which is usually not what you want. Managed services often set their own default (several
use `volatile-lru`), so check the parameter group or configuration rather than assuming.

```text
CONFIG GET maxmemory-policy
INFO memory          # used_memory, maxmemory, mem_fragmentation_ratio
INFO stats           # evicted_keys, keyspace_hits, keyspace_misses
```

Hit ratio = `keyspace_hits / (keyspace_hits + keyspace_misses)`. Track it per cache if you can, since
one bad key pattern can hide behind a good overall number.

## Cache stampede

A stampede (thundering herd) happens when a hot key expires and hundreds of requests miss at once,
all run the same expensive query, and the database falls over. Ways to stop it, from simplest:

1. **TTL jitter.** Already in the example above. Stops many keys expiring in the same second.
2. **A rebuild lock.** Only the request that wins the lock rebuilds; the others wait briefly and
   retry the cache, or serve a stale copy.

   ```ts
   const lockKey = `${key}:rebuild`;
   const gotLock = await redis.set(lockKey, '1', {NX: true, EX: 10});
   if (!gotLock) {
     await sleep(50);
     return getProduct(id); // retry; add a retry limit in real code
   }
   ```

3. **Stale-while-revalidate.** Store the value with a soft expiry inside it and a longer hard TTL on
   the key. After the soft expiry, serve the stale value and refresh it in the background (behind
   the lock above).
4. **Refresh ahead.** For a small number of very hot keys, a scheduled job refreshes them before
   they expire, so readers never see a miss.

## Checklist

- [ ] Every cache key has a TTL, with jitter for keys written in bulk.
- [ ] The app keeps working, just slower, when Redis is unavailable (timeouts set, errors caught).
- [ ] Writes invalidate keys after the database commit.
- [ ] `maxmemory` and `maxmemory-policy` are set on purpose.
- [ ] Hit ratio, evictions and memory are on a dashboard with alerts.
- [ ] Hot keys have stampede protection.
- [ ] Values are small: cache what the page needs, not the whole database row graph.

## References

- [Key eviction (Redis)](https://redis.io/docs/latest/develop/reference/eviction/)
- [What's new in Redis 8.6](https://redis.io/docs/latest/develop/whats-new/8-6/)
- [Client-side caching in Redis](https://redis.io/docs/latest/develop/reference/client-side-caching/)
- [Caching strategies (Amazon ElastiCache)](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/Strategies.html)
- [Engine-specific parameters (Amazon ElastiCache)](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/ParameterGroups.Engine.html)
