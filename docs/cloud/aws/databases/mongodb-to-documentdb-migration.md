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
  date: 2026/12/26 GMT+8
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
- Pick the DocumentDB engine version (MongoDB API 4.0 / 5.0 / 8.0) that matches what the code uses.
  [DocumentDB 8.0](https://docs.aws.amazon.com/documentdb/latest/devguide/release-notes.html)
  adds collation, views and text index v2, so re-check anything that was a blocker on older
  versions. Version 3.6 left standard support on March 30, 2026.

## 2. Choose a migration method

| Method | Downtime | Good for |
| --- | --- | --- |
| `mongodump` / `mongorestore` | Full write freeze | Small datasets, simple cutover |
| AWS DMS (full load + CDC) | Minutes | Large datasets, live systems (check the [supported DocumentDB target versions](https://docs.aws.amazon.com/dms/latest/userguide/CHAP_Target.DocumentDB.html) first) |
| Custom script (batch copy + change streams) | Minutes | Fine control over transforms and validation |

For a live system: **full load, then continuous replication (CDC), then a short write freeze for
the final sync and cutover.**

### Console steps {#console-dms-full-load-cdc}

These steps run the AWS DMS full load + CDC path in the AWS DMS console. The source MongoDB must be
a replica set, because DMS reads changes from the oplog. AWS recommends an oplog that keeps at
least 24 hours of changes. Create the DocumentDB cluster first, get its cluster endpoint with the
[connection console steps](#console-connection-string), and download `global-bundle.pem`.

1. Open the [AWS DMS console](https://console.aws.amazon.com/dms/v2/). In the Region selector,
   choose **Asia Pacific (Hong Kong) ap-east-1**, the same Region as the DocumentDB cluster.
2. In the navigation pane, choose **Certificates**, then **Import certificate**. For
   **Certificate identifier**, enter `docdb-cert`. For **Import file**, choose `global-bundle.pem`.
   Choose **Add new CA certificate**.
3. Choose **Replication instances**, then **Create replication instance**, and set these fields.
   - For **Name**, enter `mongo-to-docdb`.
   - For **Instance class**, choose a class with enough CPU, memory and network for the data volume.
   - For **Engine version**, choose 3.5.0 or later. From 3.5.0, DMS applies CDC to DocumentDB about
     20 times faster than earlier releases.
   - Turn on **High Availability**. AWS recommends it for CDC.
   - For **VPC** and **Replication Subnet Group**, choose the VPC and subnets of the DocumentDB
     cluster.
   - Clear **Publicly accessible**. The console default is publicly accessible, and you can't
     change it after creation.
   - On the **Advanced** tab, for **VPC Security group(s)**, choose a group that can reach MongoDB
     and the DocumentDB cluster on port 27017.

   Choose **Create replication instance**.
4. Choose **Endpoints**, then **Create endpoint**, and create the source endpoint.
   - For **Endpoint type**, choose source. For **Endpoint identifier**, enter `mongodb-source`.
     For **Source engine**, choose MongoDB.
   - For **Access to endpoint database**, choose **AWS Secrets Manager** and enter the
     **Secret ID** and **IAM role**. Or choose **Provide access information manually** and fill in
     **Server name**, **Port** (`27017`), **User name** and **Password**.
   - Set **Authentication mode** to password and **Authentication source** to `admin`. Set
     **Metadata mode** to document and select **_id as a separate column**. AWS requires document
     mode for a DocumentDB target, and the `_id` column is mandatory when the source uses
     transactions.
   - Under **Test endpoint connection (optional)**, choose the VPC and `mongo-to-docdb`, then
     choose **Run test**. Save the endpoint after the test succeeds.
5. Create the target endpoint the same way. For **Endpoint type**, choose target. For
   **Endpoint identifier**, enter `docdb-target`. For **Target engine**, choose Amazon DocumentDB.
   For **Server name**, enter the cluster endpoint, and for **Port**, enter `27017`. For
   **Secure Socket Layer (SSL) mode**, choose `verify-full` and select the `docdb-cert` certificate.
   Run the connection test again.
6. Choose **Database migration tasks**, then **Create task**. In **Task configuration**, set these
   fields.
   - For **Task identifier**, enter `mongo-to-docdb-cdc`.
   - For **Replication instance**, **Source database endpoint** and **Target database endpoint**,
     choose `mongo-to-docdb`, `mongodb-source` and `docdb-target`.
   - For **Migration type**, choose **Migrate existing data and replicate ongoing changes**.
7. In **Task Settings**, keep **Editing mode** on **Wizard**.
   - For **Target table preparation mode**, choose **Do nothing** if you pre-created the
     collections and indexes. Don't choose **Truncate**. DMS does not support truncate before load
     for a DocumentDB target.
   - For **Stop task after full load completes**, choose **Stop before applying cached changes** if
     you still need to build secondary indexes. DMS does not create them for you. Otherwise choose
     **Don't stop**.
   - Select **Enable CloudWatch logs**.
8. In **Table mapping**, enter the MongoDB database name as the schema name and `%` as the table
   name. Keep the include action and choose **Add new selection rule**. DMS treats a MongoDB
   database as a schema and a collection as a table.
9. Optionally run a **Premigration assessment**. In **Migration task startup configuration**,
   choose whether the task starts on create, then choose **Create task**.
10. To check progress, choose the task and open the **Table statistics** tab. Each collection moves
    from Full load to Table completed, and then the task keeps applying CDC. Before the write
    freeze, check in CloudWatch that the task's `CDCLatencySource` and `CDCLatencyTarget` stay low.

The console lets you pick the replication engine version. The AWS CLI uses the latest non-beta
version unless you set one.

## 3. Connection settings that matter

```text
mongodb://<user>:<password>@<cluster-endpoint>:27017/?tls=true&tlsCAFile=global-bundle.pem&replicaSet=rs0&readPreference=secondaryPreferred&retryWrites=false
```

- **TLS is on by default.** Ship the AWS `global-bundle.pem` CA with the app.
- **`retryWrites=false`.** DocumentDB engine versions before 8.0.2 don't support retryable writes,
  and modern drivers enable them by default. From 8.0.2 (with query planner v3) retryable writes
  work, but `updateMany`, `deleteMany` and writes inside transactions are still not retried. See
  [functional differences](https://docs.aws.amazon.com/documentdb/latest/devguide/functional-differences.html).
- **`readPreference=secondaryPreferred`** sends reads to replicas and keeps the primary for writes.
- Connect to the **cluster endpoint**, not to individual instance endpoints.

### Console steps {#console-connection-string}

1. Open the [Amazon DocumentDB console](https://console.aws.amazon.com/docdb). In the Region
   selector, choose **Asia Pacific (Hong Kong) ap-east-1**.
2. In the navigation pane, choose **Clusters**, then choose the cluster name.
3. On the **Configuration** tab, in **Configurations and status**, copy the **Cluster endpoint**.
   Use it as `<cluster-endpoint>` in the string above. Don't copy an instance endpoint.
4. On the **Connectivity & security** tab, copy the connection string for application code.
   Compare it with the string above and add `readPreference=secondaryPreferred` and
   `retryWrites=false` if they are missing.
5. To confirm TLS, note the **Cluster parameter group** under **Cluster details** on the
   **Configuration** tab. Choose **Parameter groups** in the navigation pane and choose that group.
   In **Cluster parameters**, find the `tls` row. **Values** should be `enabled`, `tls1.2+` or
   `tls1.3+`.
6. A default group such as `default.docdb5.0` can't be edited. To change `tls`, create a custom
   cluster parameter group, attach it to the cluster and edit it there.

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

:::note Instance classes and storage
The newer provisioned classes are Graviton-based (for example `db.r8g`, `db.r6g` and the burstable
`db.t4g`); see [instance classes](https://docs.aws.amazon.com/documentdb/latest/devguide/db-instance-classes.html)
and the per-class [connection limits](https://docs.aws.amazon.com/documentdb/latest/devguide/limits.html).
DocumentDB Serverless (engine 5.0+) is also an option; its connection limit scales with the
current capacity in DCUs, so size pools for the minimum capacity. For I/O-heavy workloads,
I/O-Optimized storage (5.0+) removes per-I/O charges; AWS suggests it when I/O is over about
25% of cluster spend.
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

### Console steps {#console-monitor-after-cutover}

1. In the [Amazon DocumentDB console](https://console.aws.amazon.com/docdb), Region
   **Asia Pacific (Hong Kong) ap-east-1**, choose **Clusters**. Choose the primary instance name
   under the cluster and open the **Monitoring** tab. The graphs can take a few minutes to load.
2. For one metric at a time, open the [CloudWatch console](https://console.aws.amazon.com/cloudwatch)
   in the same Region. Choose **Metrics**, then **DocDB**, then a dimension such as
   **Cluster Metrics**. Select `DatabaseConnections`, `CPUUtilization` and `BufferCacheHitRatio`.
3. To turn on the profiler, choose **Parameter groups** in the DocumentDB console. If the cluster
   uses a default group, choose **Create**. Enter a **New cluster parameter group name** such as
   `docdb-migration-params`, choose the **Family** that matches the engine version, and choose
   **Create**. Wait at least 5 minutes before you use the new group.
4. Open the custom group. Select `profiler`, choose **Edit**, set it to `enabled` and choose
   **Modify cluster parameter**. Set `profiler_threshold_ms` the same way. AWS suggests starting
   high, for example 500 ms, because a low threshold can slow a busy cluster.
5. Choose **Clusters**, select the button next to the cluster, then choose **Actions** and
   **Modify**. Under **Cluster options**, choose the custom parameter group. Under
   **Log exports**, select **Profiler logs**. Choose **Continue**, pick when to apply under
   **Scheduling of modifications**, and choose **Modify cluster**.
6. In the CloudWatch console, choose **Logs** and open the log group
   `/aws/docdb/yourClusterName/profiler`. Each instance logs under its own name.

If Terraform or CloudFormation manages the cluster, make the parameter group and log export
changes in that code instead. A console change drifts, and the next apply reverts it.

## References

- [Amazon DocumentDB release notes](https://docs.aws.amazon.com/documentdb/latest/devguide/release-notes.html)
- [MongoDB compatibility in Amazon DocumentDB](https://docs.aws.amazon.com/documentdb/latest/devguide/compatibility.html)
- [Functional differences: Amazon DocumentDB and MongoDB](https://docs.aws.amazon.com/documentdb/latest/devguide/functional-differences.html)
- [Using Amazon DocumentDB as a target for AWS DMS](https://docs.aws.amazon.com/dms/latest/userguide/CHAP_Target.DocumentDB.html)
- [Connecting to Amazon DocumentDB programmatically (TLS)](https://docs.aws.amazon.com/documentdb/latest/devguide/connect_programmatically.html)
- [Amazon DocumentDB instance classes](https://docs.aws.amazon.com/documentdb/latest/devguide/db-instance-classes.html)
- [Amazon DocumentDB quotas and limits](https://docs.aws.amazon.com/documentdb/latest/devguide/limits.html)
- [Amazon DocumentDB Tools (awslabs on GitHub)](https://github.com/awslabs/amazon-documentdb-tools)
- [Creating an AWS DMS replication instance](https://docs.aws.amazon.com/dms/latest/userguide/CHAP_ReplicationInstance.Creating.html)
- [Creating source and target endpoints (AWS DMS)](https://docs.aws.amazon.com/dms/latest/userguide/CHAP_Endpoints.Creating.html)
- [Using MongoDB as a source for AWS DMS](https://docs.aws.amazon.com/dms/latest/userguide/CHAP_Source.MongoDB.html)
- [Creating an AWS DMS task](https://docs.aws.amazon.com/dms/latest/userguide/CHAP_Tasks.Creating.html)
- [Specifying table selection and transformations rules from the console (AWS DMS)](https://docs.aws.amazon.com/dms/latest/userguide/CHAP_Tasks.CustomizingTasks.TableMapping.Console.html)
- [Monitoring AWS DMS tasks](https://docs.aws.amazon.com/dms/latest/userguide/CHAP_Monitoring.html)
- [Finding a cluster's endpoints (Amazon DocumentDB)](https://docs.aws.amazon.com/documentdb/latest/devguide/db-cluster-endpoints-find.html)
- [Encrypting data in transit (Amazon DocumentDB TLS settings)](https://docs.aws.amazon.com/documentdb/latest/devguide/security.encryption.ssl.html)
- [Creating Amazon DocumentDB cluster parameter groups](https://docs.aws.amazon.com/documentdb/latest/devguide/cluster_parameter_groups-create.html)
- [Modifying Amazon DocumentDB cluster parameter groups](https://docs.aws.amazon.com/documentdb/latest/devguide/cluster_parameter_groups-modify.html)
- [Profiling Amazon DocumentDB operations](https://docs.aws.amazon.com/documentdb/latest/devguide/profiling.html)
- [Monitoring Amazon DocumentDB with CloudWatch](https://docs.aws.amazon.com/documentdb/latest/devguide/cloud_watch.html)
