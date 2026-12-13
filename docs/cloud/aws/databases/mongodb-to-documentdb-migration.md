---
sidebar_position: 1
description: A practical playbook for migrating MongoDB to Amazon DocumentDB, covering compatibility checks, migration options, connection settings, a singleton client, and parity validation.
author: ShigureDD
tags:
  - AWS
  - DocumentDB
  - MongoDB
  - Migration
keywords:
  - DocumentDB migration
  - MongoClient singleton
  - connection pool
  - retryWrites
  - AWS DMS
  - parity check
last_update:
  date: 2026/12/14 GMT+8
  author: ShigureDD
---

# Migrating MongoDB to Amazon DocumentDB

I migrated a production database of **14.5 million documents** from MongoDB to Amazon
DocumentDB and verified **99.99% parity** before cutover. This is the playbook I'd follow again.

## 1. Check compatibility first

DocumentDB implements the MongoDB **API**, but it is not MongoDB. Some operators, index types and
commands are missing or behave differently.

- Run the [DocumentDB compatibility tool](https://github.com/awslabs/amazon-documentdb-tools)
  against your application code or MongoDB profiler logs.
- Pay attention to aggregation stages, `$where` / JavaScript execution, map-reduce, text and
  geospatial indexes, and collation.
- Pick the DocumentDB engine version (MongoDB API 4.0 / 5.0) that matches what the code uses.

## 2. Choose a migration method

| Method | Downtime | Good for |
| --- | --- | --- |
| `mongodump` / `mongorestore` | Full write freeze | Small datasets, simple cutover |
| AWS DMS (full load + CDC) | Minutes | Large datasets, live systems |
| Custom script (batch copy + change streams) | Minutes | Fine control over transforms and validation |

For a live system: **full load, then continuous replication (CDC), then a short write freeze for
the final sync and cutover.**

## 3. Connection settings that matter

```text
mongodb://<user>:<password>@<cluster-endpoint>:27017/?tls=true&tlsCAFile=global-bundle.pem&replicaSet=rs0&readPreference=secondaryPreferred&retryWrites=false
```

- **TLS is on by default.** Ship the AWS `global-bundle.pem` CA with the app.
- **`retryWrites=false`.** DocumentDB doesn't support retryable writes, and modern drivers enable
  them by default.
- **`readPreference=secondaryPreferred`** sends reads to replicas and keeps the primary for writes.
- Connect to the **cluster endpoint**, not to individual instance endpoints.

## 4. Use one client per process (singleton)

The bug that hurt most wasn't in the migration. It was **connection exhaustion**: code created new
`MongoClient` instances instead of reusing one, and every client opened its own pool. DocumentDB instances have a
connection limit tied to their instance class, and we hit it under load.

```ts
// mongo.ts - one MongoClient per Node.js process
import { MongoClient } from 'mongodb';

let client: MongoClient | undefined;

export async function getMongoClient(): Promise<MongoClient> {
  if (!client) {
    client = new MongoClient(process.env.MONGO_URI!, {
      maxPoolSize: 20,          // per process; sum across all pods/tasks must fit the instance limit
      minPoolSize: 2,
      maxIdleTimeMS: 60_000,
      retryWrites: false,
    });
    await client.connect();
  }
  return client;
}
```

In NestJS, register the client as a **provider** so dependency injection shares one instance. In
Lambda, create it **outside the handler** so warm invocations reuse it.

:::tip Pool sizing
`total connections = maxPoolSize x processes per container x containers`. Check this number
against the instance limit **before** you scale out.
:::

## 5. Validate parity before cutover

1. **Counts per collection**: source vs target.
2. **Sample hashing**: pick random `_id`s, hash the canonical JSON of each document on both sides,
   and compare.
3. **Index parity**: same indexes, same options (unique, TTL, partial).
4. **Application smoke tests** against the new endpoint (read and write paths).
5. **Explain the differences.** At 99.99% parity, the remaining gap should be documents you can
   list, such as ones written during the sync window, and reconcile one by one.

## 6. Cutover and rollback

- Freeze writes, finish the CDC sync, validate again, then switch the connection string.
- Keep the source database read-only (not deleted) until you've run on DocumentDB through a full
  business cycle.
- Watch `DatabaseConnections`, `CPUUtilization`, `BufferCacheHitRatio` and slow-query logs
  (profiler) closely for the first few days.
