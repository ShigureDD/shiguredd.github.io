---
sidebar_position: 3
description: "How SQL Server replication works: the publishing model, replication agents, snapshot, transactional, merge and peer-to-peer types, a step-by-step transactional setup in T-SQL, Azure SQL Database and Managed Instance limits, monitoring and operational gotchas."
author: ShigureDD
tags:
  - SQL Server
  - Database
  - Replication
  - Azure
keywords:
  - sql server replication
  - transactional replication
  - merge replication
  - peer-to-peer replication
  - distribution agent
  - log reader agent
  - tracer token
  - azure sql managed instance replication
last_update:
  date: 2026/12/24 GMT+8
  author: ShigureDD
---

# SQL Server Replication

SQL Server replication copies data and database objects from one database to another and keeps them in sync. It works at the table (article) level, so you can send a subset of tables, rows or columns to many targets. That is the main difference from Always On availability groups and log shipping, which copy whole databases.

This page covers the model, the agents, the replication types, a full transactional replication setup in T-SQL, the Azure limits, and how to monitor it. Conflicts are covered in [Replication Conflicts](/docs/sql-server/replication-conflicts), and checking that source and target still match is covered in [Data Reconciliation](/docs/sql-server/data-reconciliation). For engine basics and a local lab, start with [SQL Server Overview](/docs/sql-server/overview).

:::note
The T-SQL on this page follows the Microsoft Learn syntax. Test every script in a lab before you use it.
:::

## The Publishing Model

Replication uses a publishing industry metaphor.

| Term | Meaning |
| --- | --- |
| Publisher | The instance that owns the source database and makes data available. |
| Distributor | The instance that stores replication metadata, history and, for transactional replication, the queued commands in the `distribution` database. It can be the Publisher itself (local Distributor) or a separate instance (remote Distributor). |
| Subscriber | The instance that receives the replicated data. |
| Publication | A named set of articles from one database. Subscribers subscribe to a publication, not to single articles. |
| Article | One published object: a table, a filtered subset of a table, a view, a stored procedure or a function. |
| Subscription | A request for a copy of a publication. It defines the Subscriber database, the schedule and where the agent runs. |

A **push** subscription runs the Distribution Agent (or Merge Agent) at the Distributor. Use it when you want central administration or the Subscriber is always connected. A **pull** subscription runs the agent at the Subscriber. Use it for many Subscribers or when the Subscriber decides when to sync.

```mermaid
flowchart LR
  subgraph PUB["Publisher SQLPUB01"]
    DB["SalesDb (publication database)"]
    LOG["Transaction log"]
  end
  subgraph DIST["Distributor (local or remote)"]
    DDB["distribution database"]
    SNAP["Snapshot folder (UNC share)"]
  end
  subgraph SUB["Subscribers"]
    S1["SQLSUB01 SalesDb_Replica"]
    S2["Azure SQL Database (push only)"]
  end
  DB --> LOG
  LOG -- "Log Reader Agent" --> DDB
  DB -- "Snapshot Agent" --> SNAP
  SNAP -- "Distribution Agent (initial sync)" --> S1
  DDB -- "Distribution Agent" --> S1
  DDB -- "Distribution Agent" --> S2
```

## Replication Agents

Every agent is a standalone program that runs as a SQL Server Agent job. If SQL Server Agent is stopped, replication stops. The Agent service is disabled by default on a new install, so set it to start automatically before you configure replication. Azure SQL Database has no SQL Server Agent, which is one reason it can only be a push Subscriber.

| Agent | Used by | Where it runs | What it does |
| --- | --- | --- | --- |
| Snapshot Agent | All types | Distributor | Writes schema and bulk copy files for the initial snapshot to the snapshot folder and records sync jobs in the distribution database. |
| Log Reader Agent | Transactional | Distributor | Reads committed transactions marked for replication from the Publisher log and copies them to the distribution database. One per published database. |
| Distribution Agent | Snapshot, transactional | Distributor (push) or Subscriber (pull) | Applies the snapshot and then the queued transactions to the Subscriber. |
| Merge Agent | Merge | Distributor (push) or Subscriber (pull) | Applies the snapshot, then exchanges incremental changes in both directions and resolves conflicts. One per merge subscription. |
| Queue Reader Agent | Transactional with queued updating subscriptions | Distributor | Moves changes made at the Subscriber back to the Publisher. One per distribution database. |

## Replication Types

| Type | Direction | Typical use | SQL Server | Azure SQL Managed Instance | Azure SQL Database |
| --- | --- | --- | --- | --- | --- |
| Snapshot | One way, full copy each time | Small or rarely changing data, or the initial copy for other types | Yes | Yes | Push Subscriber only |
| Transactional | One way, near real time | Reporting copies, offloading reads, feeding other systems, migrations | Yes | Yes | Push Subscriber only |
| Merge | Two way, occasionally connected | Mobile or branch databases that change offline | Yes | No | No |
| Peer-to-peer | Multi-master on top of transactional | Scale out reads and writes across nodes where writes are partitioned | Yes (Enterprise) | No | No |
| Bidirectional transactional | Two way between two servers | Two servers that each publish to the other | Yes | Yes | No |
| Updatable subscriptions | Subscriber changes flow back | Legacy designs only | Deprecated | No | No |

Notes on the less common types:

- **Peer-to-peer** builds on transactional replication and is available only in Enterprise edition. Each node publishes and subscribes to every other node. All nodes need identical schema and data, and Learn asks applications to partition writes so that each row is only written at one node. See [Replication Conflicts](/docs/sql-server/replication-conflicts) for conflict detection.
- **Bidirectional transactional** uses `@loopback_detection = N'true'` on `sp_addsubscription` so a change is not sent back to where it came from. Learn warns that if `@@SERVERNAME` does not return the fully qualified name, primary key violations can occur.
- **Updatable subscriptions** (immediate and queued updating) are documented on Learn as supported from SQL Server 2012 through 2016 and scheduled for removal, with the advice to avoid them in new development. Whether the options still work on SQL Server 2019, 2022 and 2025 is unverified here. Do not design new systems around them; use peer-to-peer or bidirectional transactional replication instead.

## Choosing Replication or an Alternative

Replication is not the only way to copy data. Pick the tool by what you need to copy and why.

| Option | Scope | Target readable | Main purpose | Notes |
| --- | --- | --- | --- | --- |
| Transactional replication | Selected tables, rows, columns | Yes, fully writable (changes are not sent back) | Distribute data to other systems, reporting | Target can have different indexes. Needs a primary key per table. |
| Always On availability groups | Whole databases | Readable secondaries optional | High availability and disaster recovery | Automatic failover, same schema and data. Not for subsets of tables. |
| Log shipping | Whole database | Only in standby mode, between restores | Warm standby, simple DR | Backup, copy and restore jobs. Manual failover. |
| Change Data Capture (CDC) | Selected tables | Change tables you query | Feed ETL or streaming pipelines with full change history | Reads the log asynchronously into change tables. Uses SQL Server Agent capture and cleanup jobs. |
| Change Tracking | Selected tables | Change metadata you query | Tell an app or sync process which rows changed | Synchronous and lightweight. Records that a row changed, not the old values. |

Rules of thumb:

- Need failover for the whole database: availability groups (or failover groups in Azure).
- Need a reporting copy with its own indexes, or only some tables: transactional replication.
- Need your own pipeline to pull changes into a lake or warehouse: CDC.
- Need a mobile or offline client to sync net changes: Change Tracking.
- CDC and transactional replication can be enabled on the same database. In that case the transactional Log Reader alone harvests changes for both, and some performance options are not supported (see the gotchas below).

## Step by Step Transactional Replication

The example uses a local Distributor on the Publisher `SQLPUB01`, the database `SalesDb` with the table `dbo.Orders`, and a push subscription to `SalesDb_Replica` on `SQLSUB01`. All scripts use sqlcmd scripting variables, the same approach Learn uses, so logins and passwords are passed at runtime and never stored in the script files.

Prerequisites:

1. SQL Server Agent running on the Publisher and Subscriber, set to start automatically.
2. A Windows account for the agents (here `CONTOSO\svc-repl`) with the permissions described in the replication agent security model.
3. A snapshot share, for example `\\SQLPUB01\repldata`, where the Snapshot Agent account can write and the Distribution Agent account can read.
4. The empty database `SalesDb_Replica` created on the Subscriber.
5. Every published table has a primary key.

Run the scripts with sqlcmd. The password comes from an environment variable set by your secret store or pipeline.

```powershell
# Run from an admin workstation with sqlcmd installed.
$vars = @(
    "PublisherServer=SQLPUB01",
    "SubscriberServer=SQLSUB01",
    "ReplLogin=CONTOSO\svc-repl",
    "ReplPassword=$env:REPL_JOB_PASSWORD"
)
sqlcmd -S SQLPUB01 -E -b -i .\01-distributor.sql -v $vars
sqlcmd -S SQLPUB01 -E -b -i .\02-publication.sql -v $vars
sqlcmd -S SQLPUB01 -E -b -i .\03-subscription.sql -v $vars
```

:::warning
Values passed with `-v` can be visible in the process list while sqlcmd runs. On shared machines prefer running the script interactively in SSMS with SQLCMD mode, or from a pipeline agent that nobody else can log on to.
:::

### Step 1 Configure the Distributor

`sp_adddistributor` registers the Distributor. With a local Distributor you can leave `@password` empty; it is then set to a random value. `sp_adddistributiondb` creates the `distribution` database. The retention values below are the defaults: commands are kept for at least 0 and at most 72 hours, and agent history for 48 hours. `sp_adddistpublisher` registers the Publisher with this Distributor and sets the default snapshot folder.

```sql
-- 01-distributor.sql
-- Run on the Publisher, which is also the local Distributor.
USE master;
GO
EXEC sp_adddistributor
    @distributor = N'$(PublisherServer)';
GO
EXEC sp_adddistributiondb
    @database = N'distribution',
    @security_mode = 1,
    @min_distretention = 0,
    @max_distretention = 72,
    @history_retention = 48;
GO
EXEC sp_adddistpublisher
    @publisher = N'$(PublisherServer)',
    @distribution_db = N'distribution',
    @security_mode = 1,
    @working_directory = N'\\$(PublisherServer)\repldata';
GO
```

SQL Server 2025 changes the connection to a remote Distributor: `sp_adddistributor` adds `@encrypt_distributor_connection` (default mandatory) and `@trust_distributor_certificate`, so the Distributor needs a certificate the Publisher trusts. SQL Server 2025 CU8 adds `@multi_subnet_failover`. Check these parameters before upgrading a topology with a remote Distributor.

### Step 2 Enable the Database and Create the Log Reader Agent

```sql
-- 02-publication.sql (part 1)
-- Run on the Publisher.
USE SalesDb;
GO
EXEC sp_replicationdboption
    @dbname = N'SalesDb',
    @optname = N'publish',
    @value = N'true';
GO
EXEC sp_addlogreader_agent
    @job_login = N'$(ReplLogin)',
    @job_password = N'$(ReplPassword)',
    @publisher_security_mode = 1;
GO
```

`@optname = N'publish'` enables transactional and snapshot publishing. Merge publishing uses `N'merge publish'`.

### Step 3 Create the Publication and the Snapshot Agent

```sql
-- 02-publication.sql (part 2)
EXEC sp_addpublication
    @publication = N'SalesDb_Orders_Tran',
    @status = N'active',
    @repl_freq = N'continuous',
    @allow_push = N'true',
    @allow_pull = N'true',
    @independent_agent = N'true',
    @replicate_ddl = 1;
GO
EXEC sp_addpublication_snapshot
    @publication = N'SalesDb_Orders_Tran',
    @frequency_type = 1,
    @job_login = N'$(ReplLogin)',
    @job_password = N'$(ReplPassword)',
    @publisher_security_mode = 1;
GO
```

The default `@frequency_type` for the Snapshot Agent is 4 (daily). For transactional replication you rarely need a new snapshot every day, so the example uses 1 (once) and starts the agent manually in step 5.

### Step 4 Add Articles

```sql
-- 02-publication.sql (part 3)
EXEC sp_addarticle
    @publication = N'SalesDb_Orders_Tran',
    @article = N'Orders',
    @source_owner = N'dbo',
    @source_object = N'Orders',
    @type = N'logbased',
    @destination_owner = N'dbo',
    @destination_table = N'Orders',
    @identityrangemanagementoption = N'manual';
GO
```

`@identityrangemanagementoption = N'manual'` marks identity columns `NOT FOR REPLICATION` at the Subscriber, so replicated inserts keep the Publisher values. Use `@filter_clause` for a row filter and `sp_articlecolumn` for a column filter.

### Step 5 Create the Push Subscription and Start the Snapshot

```sql
-- 03-subscription.sql
-- Run on the Publisher, in the publication database.
USE SalesDb;
GO
EXEC sp_addsubscription
    @publication = N'SalesDb_Orders_Tran',
    @subscriber = N'$(SubscriberServer)',
    @destination_db = N'SalesDb_Replica',
    @subscription_type = N'push',
    @sync_type = N'automatic',
    @article = N'all';
GO
EXEC sp_addpushsubscription_agent
    @publication = N'SalesDb_Orders_Tran',
    @subscriber = N'$(SubscriberServer)',
    @subscriber_db = N'SalesDb_Replica',
    @job_login = N'$(ReplLogin)',
    @job_password = N'$(ReplPassword)',
    @subscriber_security_mode = 1,
    @frequency_type = 64;
GO
EXEC sp_startpublication_snapshot
    @publication = N'SalesDb_Orders_Tran';
GO
```

`@frequency_type = 64` (the default) runs the Distribution Agent continuously. `@sync_type = N'automatic'` applies the snapshot first. For large databases, `N'initialize with backup'` seeds the Subscriber from a backup instead, which avoids a long bulk copy. This requires the publication to be created with `@allow_initialize_from_backup = N'true'` (with `@immediate_sync = N'true'`), and `sp_addsubscription` must pass `@backupdevicetype` and `@backupdevicename`.

### Step 6 Verify

```sql
-- At the Publisher
USE SalesDb;
GO
EXEC sp_helppublication @publication = N'SalesDb_Orders_Tran';
EXEC sp_helpsubscription @publication = N'SalesDb_Orders_Tran';
GO
```

Then open Replication Monitor, check that the snapshot was delivered, insert a test row at the Publisher and confirm it arrives at the Subscriber. Post a tracer token (see the monitoring section) to measure end-to-end latency.

## Replication with Azure SQL

### Azure SQL Database as a Subscriber

Azure SQL Database can only be a **push Subscriber** of one-way transactional or snapshot replication. It cannot be a Publisher or Distributor. Key rules from Learn:

- The Publisher and Distributor must be SQL Server 2016 or later (on-premises or on an Azure VM) or Azure SQL Managed Instance. An unsupported version fails with errors such as MSSQL_REPL20084 and MSSQL_REPL40532.
- Configure it with T-SQL or SSMS on the Publisher, not in the Azure portal. Monitor and troubleshoot from the SQL Server side.
- Use SQL authentication to connect to Azure SQL Database, or Microsoft Entra ID with a service principal. Azure Arc enabled SQL Servers can use Microsoft Entra ID.
- Only `@subscriber_type = 0` is supported in `sp_addsubscription`.
- Every replicated table needs a primary key.
- Bidirectional, immediate updating, queued updating and peer-to-peer replication are not supported.

```sql
-- Push subscription from SQLPUB01 to Azure SQL Database.
USE SalesDb;
GO
EXEC sp_addsubscription
    @publication = N'SalesDb_Orders_Tran',
    @subscriber = N'contoso-sqldb.database.windows.net',
    @destination_db = N'SalesDb_Replica',
    @subscription_type = N'push',
    @sync_type = N'automatic',
    @article = N'all',
    @subscriber_type = 0;
GO
EXEC sp_addpushsubscription_agent
    @publication = N'SalesDb_Orders_Tran',
    @subscriber = N'contoso-sqldb.database.windows.net',
    @subscriber_db = N'SalesDb_Replica',
    @job_login = N'$(ReplLogin)',
    @job_password = N'$(ReplPassword)',
    @subscriber_security_mode = 0,
    @subscriber_login = N'$(AzureSqlLogin)',
    @subscriber_password = N'$(AzureSqlPassword)',
    @frequency_type = 64;
GO
```

The Distributor needs outbound TCP 1433 to the logical server and a server firewall rule or private endpoint that allows it. See [Azure SQL](/docs/cloud/azure/azure-sql) for networking options.

### Azure SQL Managed Instance

Managed Instance supports transactional and snapshot replication and can be a Publisher, Distributor, push Subscriber and pull Subscriber. Merge, peer-to-peer and updatable subscriptions are not supported. Bidirectional transactional replication is supported. More detail on the service itself is in [Azure SQL Managed Instance](/docs/cloud/azure/azure-sql-managed-instance).

Constraints worth knowing before you design:

- A Managed Instance Subscriber needs a SQL Server 2017 or later Publisher.
- The Distributor version must be equal to or newer than the Publisher version.
- Publisher and Distributor must both be in the cloud or both on-premises. A remote Distributor on Managed Instance must be in the same virtual network and location as the Publisher.
- Pull subscriptions are not supported when the Distributor is a Managed Instance and the Subscriber is not.
- The snapshot working directory is an Azure Files share. `sp_adddistpublisher` takes `@storage_connection_string`. The instance needs outbound TCP 445 to the storage account (error 53 otherwise), and outbound 1433 when the Subscriber is not a Managed Instance. Instances in different virtual networks need VNet peering.
- Microsoft Entra managed identity authentication is recommended for agent connections.
- Limits: at most 30 Distribution Agents per instance, and snapshot files in the Azure Files share are not deleted automatically.
- If a Publisher or Distributor instance is in a failover group, you must drop and reconfigure the publications on the new primary after a failover.

## Monitoring

### Replication Monitor

Replication Monitor (in SSMS, right-click **Replication** and choose **Launch Replication Monitor**) shows every Publisher, publication and subscription with status, latency and agent history. It also lets you post tracer tokens and see warnings for thresholds such as latency and expiring subscriptions.

### Tracer Tokens

A tracer token is a small marker written to the Publisher log. The time it takes to reach the Distributor and each Subscriber is the real latency. Run this at the Publisher in the publication database. The latency columns are in seconds, and NULL means the token has not arrived yet.

```sql
USE SalesDb;
GO
DECLARE @token_id int;
EXEC sp_posttracertoken
    @publication = N'SalesDb_Orders_Tran',
    @tracer_token_id = @token_id OUTPUT;
WAITFOR DELAY '00:00:30';
EXEC sp_helptracertokenhistory
    @publication = N'SalesDb_Orders_Tran',
    @tracer_id = @token_id;
GO
```

### Agent History, Errors and Pending Commands

These queries run at the Distributor. `MSdistribution_history.runstatus` is 1 start, 2 succeed, 3 in progress, 4 idle, 5 retry, 6 fail. Latency columns in this table are in milliseconds.

```sql
USE distribution;
GO
-- Latest errors from all agents.
SELECT TOP (20) [time], error_code, error_text, xact_seqno, command_id
FROM dbo.MSrepl_errors
ORDER BY [time] DESC;

-- Latest Distribution Agent history.
SELECT TOP (20) agent_id, runstatus, start_time, [time], comments,
       current_delivery_latency, delivered_commands, error_id
FROM dbo.MSdistribution_history
ORDER BY [time] DESC;

-- Commands waiting for one subscription and the estimated seconds to deliver them.
EXEC sp_replmonitorsubscriptionpendingcmds
    @publisher = N'$(PublisherServer)',
    @publisher_db = N'SalesDb',
    @publication = N'SalesDb_Orders_Tran',
    @subscriber = N'$(SubscriberServer)',
    @subscriber_db = N'SalesDb_Replica',
    @subscription_type = 0;
GO
```

Before SQL Server 2019 CU17, `sp_replmonitorsubscriptionpendingcmds` returned wrong counts for peer-to-peer publications.

### Distribution Cleanup

The distribution database keeps commands until every Subscriber has received them and the minimum retention has passed, and never longer than `@max_distretention` (72 hours by default). A cleanup Agent job deletes expired rows in batches (`@deletebatchsize_xact` 5000 and `@deletebatchsize_cmd` 2000 by default). A subscription that has not synchronized within the maximum retention is marked inactive and must be reinitialized. A large or growing distribution database usually means a Subscriber is behind or offline, so check pending commands first.

## Operational Gotchas

- **Primary keys.** Tables in a transactional publication must have a primary key. You cannot publish a heap. Azure SQL Database Subscribers need one too.
- **Schema changes.** With `@replicate_ddl = 1` (the default for SQL Server Publishers), an `ALTER TABLE ... ADD` column made with T-SQL is replicated. Altering or dropping a column is always replicated, even with `@replicate_ddl = 0`. You cannot drop a column that is part of the primary key. Make changes with T-SQL or SMO; the SSMS table designer drops and re-creates the table, which fails on a published table. Adding an identity column to a published table is not supported.
- **Identity ranges.** With one-way transactional replication and no Subscriber writes, manual identity management is enough. If Subscribers also insert (bidirectional, peer-to-peer), give each node its own range, for example by seed and increment, and make sure the columns are `NOT FOR REPLICATION`.
- **Large transactions.** One `DELETE` of ten million rows becomes ten million commands. Batch big data changes. The Log Reader `-MaxCmdsInTran` parameter splits large transactions, but Learn says it is not meant to stay on and is not supported when CDC is also enabled on the database. `-SubscriptionStreams` on the Distribution Agent can speed up apply, but if a stream fails the agent falls back to a single connection.
- **Transaction log growth.** The Publisher log is not truncated past transactions that the Log Reader Agent has not processed yet, so a stopped Log Reader Agent means a growing log. The Managed Instance guidance for a full log is to stop the Log Reader Agent, run `sp_repldone` with `@reset = 1`, and then reinitialize the subscriptions.
- **Reinitialization.** Transactional and snapshot replication can reinitialize a single article; merge replication reinitializes all articles. Reinitialization of a big table means a new snapshot and a bulk copy, so schedule it. Peer-to-peer nodes cannot be reinitialized; restore from a backup instead.
- **Subscriber writes.** In one-way transactional replication the Subscriber is not read only. Any local write can later cause errors 20598 or 2627. See [Replication Conflicts](/docs/sql-server/replication-conflicts).
- **Validate regularly.** Run publication validation on a schedule and after incidents. See [Data Reconciliation](/docs/sql-server/data-reconciliation).
- **Trace slow apply.** Use Extended Events on the Subscriber to find slow replicated commands or blocking. See [SQL Server Profiler and Extended Events](/docs/sql-server/sql-profiler).

## References

- [SQL Server replication](https://learn.microsoft.com/en-us/sql/relational-databases/replication/sql-server-replication)
- [Types of replication](https://learn.microsoft.com/en-us/sql/relational-databases/replication/types-of-replication)
- [Replication publishing model overview](https://learn.microsoft.com/en-us/sql/relational-databases/replication/publish/replication-publishing-model-overview)
- [Replication agents overview](https://learn.microsoft.com/en-us/sql/relational-databases/replication/agents/replication-agents-overview)
- [Transactional replication](https://learn.microsoft.com/en-us/sql/relational-databases/replication/transactional/transactional-replication)
- [Peer-to-peer transactional replication](https://learn.microsoft.com/en-us/sql/relational-databases/replication/transactional/peer-to-peer-transactional-replication)
- [Bidirectional transactional replication](https://learn.microsoft.com/en-us/sql/relational-databases/replication/transactional/bidirectional-transactional-replication)
- [Updatable subscriptions for transactional replication](https://learn.microsoft.com/en-us/sql/relational-databases/replication/transactional/updatable-subscriptions-for-transactional-replication)
- [Configure distribution](https://learn.microsoft.com/en-us/sql/relational-databases/replication/configure-distribution)
- [Tutorial: Configure replication between two fully connected servers (transactional)](https://learn.microsoft.com/en-us/sql/relational-databases/replication/tutorial-replicating-data-between-continuously-connected-servers)
- [sp_adddistributor](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-adddistributor-transact-sql)
- [sp_adddistributiondb](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-adddistributiondb-transact-sql)
- [sp_adddistpublisher](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-adddistpublisher-transact-sql)
- [sp_replicationdboption](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-replicationdboption-transact-sql)
- [sp_addlogreader_agent](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-addlogreader-agent-transact-sql)
- [sp_addpublication](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-addpublication-transact-sql)
- [sp_addpublication_snapshot](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-addpublication-snapshot-transact-sql)
- [sp_addarticle](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-addarticle-transact-sql)
- [sp_addsubscription](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-addsubscription-transact-sql)
- [sp_addpushsubscription_agent](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-addpushsubscription-agent-transact-sql)
- [sp_startpublication_snapshot](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-startpublication-snapshot-transact-sql)
- [Replication to Azure SQL Database](https://learn.microsoft.com/en-us/azure/azure-sql/database/replication-to-sql-database)
- [Transactional replication with Azure SQL Managed Instance](https://learn.microsoft.com/en-us/azure/azure-sql/managed-instance/replication-transactional-overview)
- [Configure replication between two managed instances](https://learn.microsoft.com/en-us/azure/azure-sql/managed-instance/replication-between-two-instances-configure-tutorial)
- [Monitoring replication](https://learn.microsoft.com/en-us/sql/relational-databases/replication/monitor/monitoring-replication-overview)
- [Measure latency and validate connections for transactional replication](https://learn.microsoft.com/en-us/sql/relational-databases/replication/monitor/measure-latency-and-validate-connections-for-transactional-replication)
- [sp_posttracertoken](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-posttracertoken-transact-sql)
- [sp_helptracertokenhistory](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-helptracertokenhistory-transact-sql)
- [sp_replmonitorsubscriptionpendingcmds](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-replmonitorsubscriptionpendingcmds-transact-sql)
- [MSrepl_errors](https://learn.microsoft.com/en-us/sql/relational-databases/system-tables/msrepl-errors-transact-sql)
- [MSdistribution_history](https://learn.microsoft.com/en-us/sql/relational-databases/system-tables/msdistribution-history-transact-sql)
- [Make schema changes on publication databases](https://learn.microsoft.com/en-us/sql/relational-databases/replication/publish/make-schema-changes-on-publication-databases)
- [Replicate identity columns](https://learn.microsoft.com/en-us/sql/relational-databases/replication/publish/replicate-identity-columns)
- [Enhance transactional replication performance](https://learn.microsoft.com/en-us/sql/relational-databases/replication/administration/enhance-transactional-replication-performance)
- [Reinitialize subscriptions](https://learn.microsoft.com/en-us/sql/relational-databases/replication/reinitialize-subscriptions)
- [Best practices for replication administration](https://learn.microsoft.com/en-us/sql/relational-databases/replication/administration/best-practices-for-replication-administration)
- [Replication agent security model](https://learn.microsoft.com/en-us/sql/relational-databases/replication/security/replication-agent-security-model)
- [What is an Always On availability group?](https://learn.microsoft.com/en-us/sql/database-engine/availability-groups/windows/overview-of-always-on-availability-groups-sql-server)
- [About log shipping](https://learn.microsoft.com/en-us/sql/database-engine/log-shipping/about-log-shipping-sql-server)
- [What is change data capture (CDC)?](https://learn.microsoft.com/en-us/sql/relational-databases/track-changes/about-change-data-capture-sql-server)
- [About change tracking](https://learn.microsoft.com/en-us/sql/relational-databases/track-changes/about-change-tracking-sql-server)
