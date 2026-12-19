---
sidebar_position: 5
description: How Redis keeps data across restarts and failures, covering RDB snapshots, AOF, replication, Sentinel and Cluster, plus security basics and an operations checklist.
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

# Redis Persistence and High Availability

Redis keeps everything in memory, so two questions matter before you rely on it: what is left after
a restart, and what happens when the server dies. If Redis is only a cache, the honest answer can
be "nothing, and that is fine". If it holds sessions, queues or locks, plan both.

## Persistence: RDB and AOF

| | RDB snapshots | AOF (append-only file) |
| --- | --- | --- |
| What it writes | A point-in-time copy of the whole dataset | Every write command, appended to a log |
| Data loss on crash | Everything since the last snapshot (often minutes) | About one second with `appendfsync everysec` |
| Restart speed | Fast to load | Slower; replays the log |
| File size | Compact | Larger; rewritten in the background to compact it |
| Good for | Backups, fast restarts, caches | Data you do not want to lose |

```text
# redis.conf
save 3600 1 300 100 60 10000   # snapshot if N changes happened within M seconds
appendonly yes
appendfsync everysec           # always = safest and slowest, no = leave it to the OS
```

Common choices:

- **Pure cache:** no persistence, or RDB only for faster warm-up after a restart.
- **Data you care about:** AOF with `everysec`, plus RDB for backups. Redis can load the RDB preamble
  inside the AOF for faster restarts.

Both RDB snapshots and AOF rewrites `fork()` the process. Writes during the fork copy memory pages
(copy-on-write), so leave headroom: on a write-heavy instance, keep `maxmemory` well below the
machine's RAM. Managed services usually reserve this memory for you through a parameter, which is
worth reading before you size the node.

## Replication

A primary streams its writes to one or more replicas.

- **Replication is asynchronous.** A write acknowledged by the primary can be lost if the primary
  dies before the replica receives it. `WAIT <numreplicas> <timeout>` blocks until replicas confirm,
  which narrows the gap but does not make Redis strongly consistent.
- **Replicas can serve reads,** but they may be slightly behind. Do not read your own write from a
  replica straight after writing it.
- **A primary without persistence and with automatic restart is dangerous:** it can come back empty,
  and the replicas will then sync to the empty dataset. Turn on persistence on the primary or turn
  off automatic restart.

## Sentinel vs Cluster

| | Sentinel | Cluster |
| --- | --- | --- |
| Purpose | Automatic failover for one primary and its replicas | Shard data across several primaries, each with replicas |
| Scales writes | No, one primary | Yes, add shards |
| Data size | Limited to one node's memory | Spread across shards |
| Client support | Client asks Sentinel for the current primary | Client must be cluster-aware and follow redirects |
| Multi-key commands | Work on any keys | Only when all keys are in the same hash slot |
| Minimum setup | 3 Sentinel processes, 1 primary, 1+ replica | 3 primaries (each ideally with a replica) |

### Hash slots and hash tags

Cluster splits keys across **16,384 hash slots**, and each primary owns a range of them. A key's
slot comes from a hash of the key, so `MGET`, transactions and Lua scripts across keys fail with a
`CROSSSLOT` error unless all keys land in the same slot.

Use a **hash tag** to force related keys together. Only the part inside `{...}` is hashed:

```text
SET {user:42}:profile "..."
SET {user:42}:cart "..."
MGET {user:42}:profile {user:42}:cart     # same slot, so this works
```

Do not put the same tag on everything, or one shard gets all the traffic. Also note that Redis
Cluster only supports database 0, so `SELECT` is not available. (Valkey 9.0 and later support
numbered databases in cluster mode.)

## Security basics

- **Never expose port 6379 to the internet.** Keep Redis in a private subnet and allow only the app's
  security group or network.
- **Use ACLs, not just one shared password.** Give each app a user with only the commands and key
  patterns it needs:

  ```text
  ACL SETUSER shop-api on >long-random-password ~shop:* +@read +@write -@dangerous
  ```

- **Turn on TLS** for traffic between the app and Redis, especially across networks or VPCs.
- **Block dangerous commands** such as `FLUSHALL`, `FLUSHDB`, `KEYS`, `CONFIG` and `DEBUG` for app
  users through ACLs.
- **Keep secrets out of code.** Load the Redis URL and password from a secret store at runtime.

## Operations checklist

| Check | How |
| --- | --- |
| Memory used vs limit | `INFO memory`: `used_memory`, `maxmemory`, `mem_fragmentation_ratio` |
| Evictions and hit ratio | `INFO stats`: `evicted_keys`, `keyspace_hits`, `keyspace_misses` |
| Slow commands | `SLOWLOG GET 10`, and `LATENCY DOCTOR` |
| Big keys and hot keys | `redis-cli --bigkeys`, `redis-cli --hotkeys` (needs an LFU policy), `MEMORY USAGE <key>` |
| Connected clients | `INFO clients`; watch for connection leaks and blocked clients |
| Replication health | `INFO replication`: replica lag and link status |
| Persistence health | `INFO persistence`: last save status, AOF rewrite status |

Habits that prevent most incidents:

- Set client-side **connect and command timeouts**, and reuse connections through a pool instead of
  opening one per request.
- Avoid O(n) commands on large keys in hot paths (`HGETALL` on a huge hash, `LRANGE 0 -1` on a long
  list, `SMEMBERS` on a big set). Use `HSCAN`, `SSCAN` and paging.
- Test failover before you need it. Most managed services have a "test failover" action; check that
  the app reconnects on its own.
- Back up with RDB snapshots on a schedule, and actually restore one to check that it works.

## References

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
