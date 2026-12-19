---
sidebar_position: 1
description: What Redis is, when to use it and when not to, Redis vs Valkey after the 2024 licence change, and the managed options on AWS, Azure and Google Cloud.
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

# Redis Overview

Redis is an in-memory data store. It keeps data in RAM, serves most commands in well under a
millisecond, and gives you real data structures (hashes, lists, sets, sorted sets, streams) instead
of plain key-value blobs. Most teams first meet it as a cache, then start using it for sessions, rate
limits, queues and leaderboards.

## When Redis is a good fit

| Use case | Why Redis works | Note |
| --- | --- | --- |
| Cache in front of a database or API | Fast reads, per-key TTL, eviction policies | [Caching patterns](./caching-patterns.md) |
| Sessions and short-lived tokens | Keys expire on their own | Set a TTL on every key |
| Rate limiting | Atomic `INCR` and sorted sets | [Rate limiting and locks](./rate-limiting-and-locks.md) |
| Leaderboards and rankings | Sorted sets keep members ordered by score | [Data structures](./data-structures.md) |
| Lightweight queues and event logs | Lists and streams with consumer groups | Streams over Pub/Sub when you need replay |
| Counting unique visitors | HyperLogLog counts with about 12 KB per key | Approximate, about 0.81% standard error |

## When it is not

- **As the only copy of important data.** Redis can persist to disk, but it is designed around
  memory. Keep the source of truth in a database unless you have planned persistence and
  replication carefully. See [Persistence and high availability](./persistence-and-high-availability.md).
- **For data much bigger than RAM.** Memory is the cost driver. A dataset that does not fit in memory
  belongs in a database.
- **For ad hoc queries.** There is no SQL and no secondary index by default. You design keys around
  the queries you already know. (Redis 8 bundles a query engine, but that is a different design.)
- **As a message broker with delivery guarantees.** Pub/Sub is fire-and-forget. Streams are better,
  but a broker such as SQS, Kafka or RabbitMQ is the safer choice for business-critical messages.

## Redis, Valkey and the licence change

| Version | Licence | Note |
| --- | --- | --- |
| Redis 7.2 and earlier | BSD 3-Clause | Open source, used by every cloud provider |
| Redis 7.4 (2024) | RSALv2 or SSPLv1 | Source-available, not OSI-approved |
| Redis 8 (2025) | AGPLv3, RSALv2 or SSPLv1 | AGPLv3 is OSI-approved, but copyleft |
| Valkey 7.2.4+ | BSD 3-Clause | Linux Foundation fork of Redis 7.2.4 |

What this means in practice:

- **Valkey** is a drop-in replacement for Redis 7.2 clients and commands. AWS and Google Cloud offer
  it as a managed engine, often at a lower price than their Redis OSS engine.
- **Redis 8** bundles the former Redis Stack modules (JSON, the query engine with vector search, time
  series and probabilistic types) into the core server.
- Check the licence with whoever approves dependencies before you self-host a recent version.
  Using a managed service usually moves that question to the provider.

## Managed options

| Cloud | Service | Engines |
| --- | --- | --- |
| AWS | Amazon ElastiCache | Valkey, Redis OSS, Memcached |
| AWS | Amazon MemoryDB | Valkey, Redis OSS, with a durable multi-AZ transaction log |
| Azure | Azure Managed Redis (Azure Cache for Redis is being retired: Enterprise tiers on 31 March 2027, Basic, Standard and Premium on 30 September 2028) | Redis |
| Google Cloud | Memorystore | Valkey, Redis, Redis Cluster |

A managed service handles patching, failover and backups. You still own key design, TTLs, memory
sizing and the eviction policy.

## Try it locally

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

For Valkey, use the `valkey/valkey` image and `valkey-cli`. The commands are the same.

## Notes in this section

- [Data structures](./data-structures.md): which type to pick, with the commands you use most.
- [Caching patterns](./caching-patterns.md): cache-aside, TTLs, eviction and cache stampedes.
- [Rate limiting and locks](./rate-limiting-and-locks.md): fixed and sliding windows, and safe locks.
- [Persistence and high availability](./persistence-and-high-availability.md): RDB, AOF, replicas,
  Sentinel, Cluster and an operations checklist.

## References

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
