---
sidebar_position: 3.6
description: "Tune Azure SQL Database and Managed Instance. Resource governance and service tiers, finding the bottleneck with resource stats views and Azure-specific waits, Azure portal steps, Query Store, automatic tuning, scaling decisions, log rate, tempdb, memory and application retry practices."
author: ShigureDD
tags:
  - Azure
  - SQL Server
  - Database
  - Performance
keywords:
  - azure sql performance tuning
  - azure sql database resource limits
  - sys.dm_db_resource_stats
  - sys.resource_stats
  - sys.dm_user_db_resource_governance
  - log_rate_governor
  - azure sql automatic tuning
  - query performance insight
  - read scale-out
  - serverless auto-pause
last_update:
  date: 2026/12/27 GMT+8
  author: ShigureDD
---

# Azure SQL Performance Tuning

Azure SQL Database runs the same engine as SQL Server. Most tuning work is the same. You read waits, find the expensive queries, fix plans and fix indexes. That method is on [SQL Server Performance Tuning](/docs/sql-server/performance-tuning), and this page does not repeat it.

This page covers what is different in Azure. The service caps every database at the limits of the service objective you pay for. Many "the database is slow" tickets are a limit being hit, not a bad plan. Check the limits first, then tune queries. Managed Instance differences are noted where they matter.

For the service basics, see [Azure SQL](/docs/cloud/azure/azure-sql) and [Azure SQL Managed Instance](/docs/cloud/azure/azure-sql-managed-instance).

## How Azure SQL performance differs

### Resource governance

Azure SQL Database enforces limits with an implementation based on SQL Server Resource Governor. When a workload reaches a limit, most requests do not fail. They slow down.

- At the CPU limit, queries wait for CPU.
- At the data IO limit, reads and writes are queued, which adds latency.
- At the log rate limit, log writes are throttled.
- At the worker or session limit, new requests are rejected with an error.

Limits apply at more than one level. A single database has its own limits. A database in an elastic pool has per-database limits and also shares the pool limits. A slow database is often a database that has reached a limit. It does not mean the service is unhealthy.

### Purchasing model and service tiers

The DTU and vCore models are compared on [Azure SQL](/docs/cloud/azure/azure-sql#deployment-options-and-purchasing-models). For tuning, the key point is how limits are bundled. In the DTU model one number covers CPU, data IO and log IO. In the vCore model you choose vCores and hardware, and the limits for workers, IOPS and log rate grow with the vCore count up to a cap.

The service tier decides the storage design. Storage design decides IO latency.

| Service tier | Storage | Approximate IO latency | Readable secondary |
| --- | --- | --- | --- |
| General Purpose | Remote SSD storage | Read 5 to 10 ms, write 5 to 7 ms | No |
| Business Critical | Local SSD on each replica | 1 to 2 ms | Yes, read scale-out is on by default |
| Hyperscale | Page servers and a separate log service, with a local SSD cache on compute | Local read 1 to 2 ms, remote read 1 to 4 ms, write 1 to 4 ms | Yes, HA replicas and named replicas |

:::note
The latency values come from the vCore single database resource limits page, checked in December 2026. Microsoft says they are approximate and not guaranteed. Check the current page before you rely on them.
:::

### Serverless, provisioned and elastic pools

- **Provisioned** compute gives a fixed number of vCores, billed per hour. Performance is the most predictable.
- **Serverless** compute scales between a minimum and a maximum vCore setting and is billed per second. It can auto-pause. The first connection to a paused database fails with error 40613. Resume usually takes less than one minute. Auto-pause is generally available in General Purpose and in preview in Hyperscale.
- **Elastic pools** share CPU, data IO, log rate, workers and tempdb across the databases in the pool. One busy database can slow the others. Per-database minimum and maximum settings limit that effect.

### Which limits apply

| Resource | What happens at the limit | Where to see it |
| --- | --- | --- |
| CPU | Queries wait for CPU | `avg_cpu_percent`, the CPU percentage metric |
| Data IO | IO requests are queued and file latency rises | `avg_data_io_percent`, the Data IO percentage metric |
| Log rate | Log writes are throttled, with `LOG_RATE_GOVERNOR` waits | `avg_log_write_percent`, the Log IO percentage metric |
| Workers | New requests fail with error 10928, or 10936 in an elastic pool | `max_worker_percent`, the Workers percentage metric |
| Sessions | New connections are rejected | `max_session_percent` |
| tempdb | Statements that need more tempdb space fail | `tempdb.sys.dm_db_file_space_usage`, the Tempdb Percent Log Used metric |
| Memory | Memory near 100 percent is normal cache use. Real pressure shows as out-of-memory errors | `avg_memory_usage_percent`, `sys.dm_os_out_of_memory_events` |

Error 10928 mentions a request limit. In practice it means the worker limit. Each running request uses at least one worker, and parallel plans use more.

## Find the bottleneck

Work in three steps. Look at resource use, compare it with your limits, then look at waits. Most queries below need the `VIEW DATABASE STATE` permission in the user database.

### Recent resource use

`sys.dm_db_resource_stats` returns one row every 15 seconds, even when the database is idle. It keeps about one hour of history and resets after a failover. Each value is a percent of the limit of the current service objective.

```sql
-- Run in the user database. One row every 15 seconds, about one hour kept.
SELECT TOP (40)
       end_time,
       avg_cpu_percent,
       avg_instance_cpu_percent,
       avg_data_io_percent,
       avg_log_write_percent,
       avg_memory_usage_percent,
       max_worker_percent,
       max_session_percent,
       (SELECT MAX(v)
        FROM (VALUES (avg_cpu_percent),
                     (avg_data_io_percent),
                     (avg_log_write_percent)) AS value(v)) AS avg_dtu_percent
FROM sys.dm_db_resource_stats
ORDER BY end_time DESC;
```

The DTU column follows the Microsoft example. It takes the highest of CPU, data IO and log write. The column that sits near 100 tells you which resource is the bottleneck.

`avg_cpu_percent` is user workload CPU. `avg_instance_cpu_percent` is total CPU for the SQL instance, including background work. They use different scales. Performance can suffer when either one stays between 70 and 100 percent.

In Managed Instance this view is not supported. Use `sys.server_resource_stats` in `master` instead.

### Longer history

`sys.resource_stats` is in the `master` database of the logical server. It keeps 5-minute rows for about 14 days. Times are in UTC. An idle database can have gaps. The `sku` and `cpu_limit` columns show the service objective at that time, so you can see the effect of a past scale operation.

```sql
-- Run in master. 5-minute rows, about 14 days kept.
SELECT start_time,
       end_time,
       sku,
       dtu_limit,
       cpu_limit,
       avg_cpu_percent,
       avg_data_io_percent,
       avg_log_write_percent,
       max_worker_percent,
       max_session_percent
FROM sys.resource_stats
WHERE database_name = 'AppDb'
  AND start_time > DATEADD(DAY, -7, SYSUTCDATETIME())
ORDER BY start_time DESC;
```

### Elastic pool history

`sys.elastic_pool_resource_stats` is also in `master`. It returns one row per pool for each 15-second window and keeps 14 days.

```sql
-- Run in master. 15-second rows per pool, 14 days kept.
SELECT TOP (40)
       end_time,
       elastic_pool_name,
       avg_cpu_percent,
       avg_data_io_percent,
       avg_log_write_percent,
       avg_storage_percent,
       max_worker_percent,
       max_session_percent
FROM sys.elastic_pool_resource_stats
WHERE elastic_pool_name = 'contoso-pool'
ORDER BY end_time DESC;
```

If the pool is near 100 percent, the pool is the limit. Check `sys.dm_db_resource_stats` in each database to find the busy one. Then raise the pool size, lower that database's maximum, or move it out of the pool.

### Your actual limits

`sys.dm_user_db_resource_governance` shows the limits that apply to the database right now. Run it in the user database. In an elastic pool it also shows the pool limits.

```sql
-- Run in the user database. Log rate columns are in bytes per second.
SELECT database_name,
       slo_name,
       cpu_limit,
       max_dop,
       max_sessions,
       primary_group_max_workers,
       primary_group_max_io AS max_data_iops,
       primary_max_log_rate / 1024 / 1024 AS max_log_rate_mb_per_sec,
       pool_max_io,
       pool_max_log_rate / 1024 / 1024 AS pool_max_log_rate_mb_per_sec,
       user_data_directory_space_quota_mb,
       user_data_directory_space_usage_mb
FROM sys.dm_user_db_resource_governance;
```

These values are caps, not guarantees. In Basic, Standard and General Purpose, many small commits can be limited by remote storage IOPS before the log rate cap is reached.

### Azure-specific waits

The generic wait query for `sys.dm_db_wait_stats` is on [Waits in Azure SQL Database](/docs/sql-server/performance-tuning#waits-in-azure-sql-database). The waits below are the ones that point to Azure resource governance.

| Wait type | Meaning |
| --- | --- |
| `LOG_RATE_GOVERNOR` | The database log rate limit is throttling log writes |
| `POOL_LOG_RATE_GOVERNOR` | The elastic pool log rate limit is throttling log writes |
| `INSTANCE_LOG_RATE_GOVERNOR` | The instance level log rate limit is throttling log writes |
| `HADR_THROTTLE_LOG_RATE_SEND_RECV_QUEUE_SIZE` | Log rate is reduced because a secondary replica is not keeping up |
| `HADR_THROTTLE_LOG_RATE_LOG_SIZE` | Log rate is reduced to avoid running out of log space |
| `HADR_THROTTLE_LOG_RATE_MISMATCHED_SLO` | Log rate is reduced because a geo-secondary has a smaller service objective than the primary |
| `RESMGR_THROTTLED` | A new request is throttled by the `GROUP_MAX_REQUESTS` setting |

Check which of these waits have built up since the last restart or failover.

```sql
-- Run in the user database.
SELECT wait_type,
       waiting_tasks_count,
       wait_time_ms,
       max_wait_time_ms
FROM sys.dm_db_wait_stats
WHERE wait_type LIKE '%LOG_RATE%'
   OR wait_type = 'RESMGR_THROTTLED'
ORDER BY wait_time_ms DESC;
```

Find the statements that wait on them now.

```sql
SELECT r.session_id,
       r.status,
       r.command,
       r.wait_type,
       r.wait_time,
       r.cpu_time,
       r.logical_reads,
       t.text AS sql_text
FROM sys.dm_exec_requests AS r
CROSS APPLY sys.dm_exec_sql_text(r.sql_handle) AS t
WHERE r.wait_type LIKE '%LOG_RATE%'
   OR r.wait_type = 'RESMGR_THROTTLED';
```

:::note
Some lists of Azure waits also name `HADR_THROTTLE_LOG_RATE_GOVERNOR` and `SOS_WORK_DISPATCHER`. Microsoft documents both only as internal use. This page does not interpret them.
:::

### Storage latency per file

`sys.dm_io_virtual_file_stats` shows latency per file. The two `io_stall_queued` columns show the latency added by IO resource governance. A high queued value means the database hit its IO limit. It does not mean the storage itself was slow.

```sql
SELECT file_id,
       num_of_reads,
       num_of_writes,
       io_stall_read_ms / NULLIF(num_of_reads, 0) AS avg_read_ms,
       io_stall_write_ms / NULLIF(num_of_writes, 0) AS avg_write_ms,
       io_stall_queued_read_ms,
       io_stall_queued_write_ms
FROM sys.dm_io_virtual_file_stats(DB_ID(), NULL);
```

## Azure portal steps

The portal shows the same data as the views above, with charts and history. Menu names below were checked on Microsoft Learn in December 2026 unless marked unconfirmed.

### Query Performance Insight

Query Performance Insight works for single and pooled databases. It needs Query Store, which is on by default in Azure SQL Database. A new database needs a few hours of data before the charts are useful.

1. In the Azure portal, open the database.
2. In the left menu, select **Intelligent Performance** > **Query Performance Insight**.
3. On the first tab, review the top resource-consuming queries.
4. Select a query to see its text and its resource use over time.
5. Use the other tabs to find long-running queries or to change the metric and time range.

Viewing the charts needs Reader, Owner, Contributor, SQL DB Contributor or SQL Server Contributor permissions.

### Metrics

1. In the Azure portal, open the database or elastic pool.
2. Select **Monitoring** > **Metrics**. You can also select **See all metrics** under **Key metrics** on the **Overview** page.
3. Add a chart with **Add chart** and pick a metric.
4. Start with **CPU percentage**, **SQL instance CPU percent**, **Data IO percentage**, **Log IO percentage** and **Workers percentage**. Use **DTU percentage** for DTU databases and **App CPU percentage** for serverless.
5. Set the aggregation to **Max** to see peaks, and widen the time range to compare with a normal day.

### Alerts

Microsoft publishes a set of recommended alert rules for Azure SQL Database as a starting point. The CPU, workers, IO and tempdb rules check every 1 minute. The data space rule checks every 15 minutes. Adjust the thresholds to your workload.

| Metric | Aggregation and threshold | Lookback |
| --- | --- | --- |
| CPU percentage | Average greater than 90 | 10 minutes |
| SQL instance CPU percent | Average greater than 90 | 10 minutes |
| Workers percentage | Minimum greater than 60 | 5 minutes |
| Data IO percentage | Average greater than 90 | 15 minutes |
| Tempdb Percent Log Used | Minimum greater than 60 | 5 minutes |
| Data space used percent | Minimum greater than 95 | 15 minutes |

1. In the Azure portal, open the database.
2. Select **Monitoring** > **Alerts** (unconfirmed label).
3. Select **Create** > **Alert rule** (unconfirmed label).
4. Choose the signal, aggregation, threshold, evaluation frequency and lookback period.
5. Link an action group so that the alert sends an email, SMS or other notification.
6. Name the rule and create it.

### Automatic tuning and performance recommendations

Set automatic tuning on the logical server, then let each database inherit it.

1. In the Azure portal, open the logical server.
2. Select **Automatic tuning** in the menu. The menu group is unconfirmed.
3. Choose whether to inherit from **Azure defaults** or not.
4. Turn each option on or off, then select **Apply**.
5. Open each database and select **Automatic tuning**. Choose to inherit from the server, then select **Apply**.

Review recommendations per database.

1. Open the database.
2. Select **Intelligent Performance** > **Performance recommendations**.
3. Select a recommendation to see its details. You can apply it yourself, or let automatic tuning apply it.
4. Select **Intelligent Performance** > **Performance overview** for a summary of tuning activity and top queries.

Managing automatic tuning in the portal needs at least the SQL DB Contributor role. In Managed Instance the portal options do not apply. Use T-SQL as shown in [Automatic tuning](#automatic-tuning).

### Diagnostic settings and Intelligent Insights

Diagnostic settings stream metrics and resource logs out of the database.

1. Open the database.
2. Open the **Diagnostic settings** page. Its menu group is unconfirmed.
3. Add a diagnostic setting.
4. Pick categories. Useful ones for tuning are **Basic metrics**, **QueryStoreRuntimeStatistics**, **QueryStoreWaitStatistics**, **DatabaseWaitStatistics**, **Timeouts**, **Blocks**, **Deadlocks**, **Errors**, **AutomaticTuning** and **SQLInsights**.
5. Pick a destination. The choices are **Send to Log Analytics**, **Archive to storage account** and **Stream to an event hub**.
6. Save the setting.

Intelligent Insights uses the **SQLInsights** category. It is in preview. It is not available in some regions, including West Europe, North Europe, West US 1 and East US 1.

### Database watcher and Database Hub

Database watcher was a preview monitoring service for Azure SQL. It will not reach general availability and retires on April 30, 2027. Since November 9, 2026 you cannot create or edit watchers. Microsoft points users to Database Hub in Microsoft Fabric. Do not start new monitoring work on database watcher.

### Scale in the portal

1. Open the database.
2. Under **Settings**, select **Compute + storage**.
3. Change the service tier, hardware, compute tier or vCores. Read scale-out is also set in this pane.
4. Review the cost summary and apply the change. The final button label is unconfirmed.
5. Watch the operation in the portal notifications.

The scale operation copies or attaches data in the background while the database stays online. At the end the engine restarts on the new compute. Open connections drop at that switch, so the application needs retry logic. For Managed Instance, scaling is also done in **Compute + storage** but takes longer. See [Azure SQL Managed Instance](/docs/cloud/azure/azure-sql-managed-instance).

## Query Store in Azure SQL

Query Store is on by default in Azure SQL Database. Query Performance Insight and automatic tuning both read from it. If Query Store is off, read-only or full, automatic tuning shows the status "Disabled by the system".

Setup, top queries and forced plans are on [SQL Server Profiler, Extended Events and Query Store](/docs/sql-server/sql-profiler#query-store). Query Store hints let you add a hint to a query without changing the application code. The syntax is on [What Azure lets you change](/docs/sql-server/performance-tuning#what-azure-lets-you-change).

## Automatic tuning

| Option | What it does | Azure SQL Database | Managed Instance |
| --- | --- | --- | --- |
| `FORCE_LAST_GOOD_PLAN` | Forces the last known good plan when a plan change causes a regression | Yes, on by default | Yes, T-SQL only |
| `CREATE_INDEX` | Creates indexes that the workload would use | Yes, off by default | No |
| `DROP_INDEX` | Drops duplicate indexes, and indexes unused for 90 days | Yes, off by default | No |

Each action is validated after it runs. Validation takes from 30 minutes to 72 hours. If the action makes performance worse, the service reverts it. Tuning history is kept for 21 days.

Some limits apply to index recommendations.

- No index recommendation is generated for a table whose clustered index or heap is larger than 10 GB.
- No index is created if it would push space use over 90 percent of the maximum size.
- In Premium and Business Critical, `DROP_INDEX` drops only duplicate indexes.
- Configure automatic tuning on the geo-primary only.
- ARM templates are not supported for automatic tuning configuration.

Set the options with T-SQL. `INHERIT` takes the server setting, which is the recommended default.

```sql
-- Run in the user database.
ALTER DATABASE CURRENT SET AUTOMATIC_TUNING = INHERIT;

-- Or set each option yourself.
ALTER DATABASE CURRENT SET AUTOMATIC_TUNING (FORCE_LAST_GOOD_PLAN = ON, CREATE_INDEX = ON, DROP_INDEX = OFF);

-- Check desired and actual state.
SELECT name,
       desired_state_desc,
       actual_state_desc,
       reason_desc
FROM sys.database_automatic_tuning_options;
```

`sys.dm_db_tuning_recommendations` lists plan recommendations with the script that applies them.

```sql
SELECT name,
       type,
       reason,
       score,
       JSON_VALUE(state, '$.currentValue') AS current_state,
       JSON_VALUE(details, '$.implementationDetails.script') AS script
FROM sys.dm_db_tuning_recommendations
ORDER BY score DESC;
```

Auto-created indexes are flagged in `sys.indexes`. Index maintenance basics and how automatic tuning fits with it are on [Index and statistics maintenance](/docs/sql-server/index-statistics-maintenance#azure-sql-notes).

## Scaling decisions

Tune first when one query or one missing index causes the load. Scale when the workload is healthy but steadily uses most of a limit.

| Situation | Option |
| --- | --- |
| CPU, IO or log rate near the limit for long periods | Scale up to more vCores or a higher tier |
| High read load from reports | Use read scale-out with `ApplicationIntent=ReadOnly` |
| Many read workloads that need isolation from each other | Use Hyperscale named replicas, up to 30, each with its own size |
| Many small databases with peaks at different times | Use an elastic pool |
| Long idle periods, such as development databases | Use serverless with auto-pause, and accept the cold-start delay |
| General Purpose IO latency is too high | Move to Business Critical or Hyperscale |

Read scale-out is on by default in Premium, Business Critical and Hyperscale. It is not available in Basic, Standard or General Purpose. In Premium and Business Critical only one read replica is reachable at a time. Add `ApplicationIntent=ReadOnly` to the connection string of read-only workloads.

Hyperscale supports 0 to 4 high availability replicas and up to 30 named replicas. Storage grows from 10 GB to 128 TB for a single database.

Scale with Azure CLI. These commands use placeholders only.

```bash
# Placeholders only. Review before running against your own subscription.
# Scale a provisioned General Purpose database to 4 vCores.
az sql db update \
  --subscription 00000000-0000-0000-0000-000000000000 \
  --resource-group rg-contoso \
  --server contoso-sql \
  --name AppDb \
  --edition GeneralPurpose \
  --family Gen5 \
  --capacity 4

# Move to serverless, 0.5 to 2 vCores, auto-pause after 60 idle minutes.
az sql db update \
  --subscription 00000000-0000-0000-0000-000000000000 \
  --resource-group rg-contoso \
  --server contoso-sql \
  --name AppDb \
  --edition GeneralPurpose \
  --compute-model Serverless \
  --family Gen5 \
  --capacity 2 \
  --min-capacity 0.5 \
  --auto-pause-delay 60

# Disable auto-pause for a serverless database that must answer at once.
az sql db update \
  --subscription 00000000-0000-0000-0000-000000000000 \
  --resource-group rg-contoso \
  --server contoso-sql \
  --name AppDb \
  --auto-pause-delay -1
```

The serverless auto-pause delay is at least 15 minutes in General Purpose and 60 minutes in Hyperscale. The default is 60 minutes. A value of `-1` turns auto-pause off.

## Log rate and IO

Log rate is the limit that surprises people most. Bulk inserts, `SELECT INTO`, index rebuilds and large updates all write log. Governance works at the subsecond level, so short bursts hit it too.

- **Batch commits.** Many single-row transactions mean many small log flushes. Group rows into one transaction per batch, or use bulk copy or table-valued parameters. In General Purpose this matters more, because each flush goes to remote storage.
- **Stage transient data in tempdb.** Operations in tempdb are minimally logged. ETL staging data that you can reload is a good fit.
- **Reduce log volume.** Clustered columnstore indexes and data compression write less log for the same data.
- **Spread large jobs.** Run index rebuilds and large data loads in smaller pieces, and outside peak hours.
- **Scale up for the load window.** Log rate grows with vCores. Scale up for a large load and scale down afterwards.

Do not assume that SQL Server minimal logging behavior carries over to user databases in Azure SQL Database. Plan bulk loads against the log rate limit in the resource limits pages.

:::note
As of December 2026, the Hyperscale log rate limit is 150 MiB/s per database and 150 MiB/s per elastic pool on premium-series hardware, and 100 MiB/s per database and 125 MiB/s per pool on other hardware. Check the [resource limits](https://learn.microsoft.com/en-us/azure/azure-sql/database/resource-limits-logical-server) page before you size for it.
:::

For IO latency, General Purpose uses remote storage and Business Critical uses local SSD. If file latency is high and the `io_stall_queued` columns are low, the latency comes from storage, not from governance. Moving to Business Critical or Hyperscale is then the fix, not more vCores in the same tier.

## tempdb and memory

### tempdb

Each single database on a logical server has its own tempdb. In an elastic pool, tempdb is shared by all databases in the pool, but temporary objects of one database are not visible to the others. The maximum tempdb size depends on the service objective and is listed on the resource limits pages. You cannot add tempdb files or change their size yourself.

```sql
-- Run in the user database. tempdb is reachable by a cross-database reference.
SELECT SUM(unallocated_extent_page_count) * 8.0 / 1024 AS tempdb_free_data_space_mb,
       SUM(internal_object_reserved_page_count) * 8.0 / 1024 AS tempdb_internal_object_space_mb,
       SUM(user_object_reserved_page_count) * 8.0 / 1024 AS tempdb_user_object_space_mb
FROM tempdb.sys.dm_db_file_space_usage;
```

Large sorts and hash joins that spill, big temporary tables and large table variables all use tempdb. Fix the query or the memory grant first. Scale up when the workload needs more tempdb by design.

### Memory

Memory use near 100 percent is normal. Most of it is the data cache. Look for real memory pressure instead.

```sql
-- Out-of-memory events in the user database.
SELECT *
FROM sys.dm_os_out_of_memory_events;

-- Current memory grants, largest first.
SELECT session_id,
       requested_memory_kb,
       granted_memory_kb,
       wait_time_ms,
       query_cost
FROM sys.dm_exec_query_memory_grants
ORDER BY requested_memory_kb DESC;
```

To reduce memory pressure, follow the Microsoft guidance.

- Keep statistics current so memory grants are sized well. Memory grant feedback also corrects grants over time. It works in batch mode from compatibility level 140 and in row mode from 150.
- Parameterize queries, and turn on `OPTIMIZE_FOR_AD_HOC_WORKLOADS` to reduce plan cache bloat.
- Avoid very large transactions, which hold a lot of lock memory.

## Application-side practices

### Connection pooling

Keep connection pooling on in the driver. Open a connection late, close it early and return it to the pool. Use the same connection string so connections are reused. Opening a new physical connection for every request adds latency and uses sessions.

### Retry transient errors

Azure SQL drops connections during failovers, scale operations and maintenance. Most of these reconfigurations finish in less than 60 seconds. Serverless databases also return an error while they resume. Retry these errors in the application.

| Error | Meaning |
| --- | --- |
| 40613 | The database is not currently available. Common during failover, scaling and serverless resume |
| 40501 | The service is busy. Retry after 10 seconds |
| 40197 | The service had an error processing the request. The message embeds another error code that tells you the cause |
| 49918 | Not enough resources to process the request |
| 49919 | Too many create or update operations in progress for the subscription |
| 49920 | Too many operations in progress for the subscription |
| 4060 | Cannot open the database requested by the login |
| 4221 | Login to a read-secondary failed because of a long wait on `HADR_DATABASE_WAIT_FOR_TRANSITION_TO_VERSIONING` |
| 615 | Could not find the database ID. A stale cache entry after a reconfiguration |
| 926 | The `replicatedmaster` database cannot be opened. Can appear briefly on Managed Instance during a reconfiguration |

Microsoft suggests waiting at least 5 seconds before the first retry, then backing off exponentially up to 60 seconds. Retry only operations that are safe to run twice, or check whether the first attempt committed. Errors 10928, 10929 and 10936 are resource governance errors. Retrying them at once adds load. Reduce concurrency or scale up instead.

### Avoid chatty round trips

Each round trip to Azure SQL crosses the network. An application that runs many small queries per page is called chatty. Reduce round trips with set-based queries, batching, table-valued parameters and client-side caching of data that rarely changes.

### Connection policy

The logical server connection policy is Redirect, Proxy or Default. With Redirect, the client connects directly to the database node after the first login. With Proxy, every packet goes through the gateway. Default means Redirect for clients inside Azure that use TDS 7.4 or later, and Proxy for clients outside Azure. Microsoft recommends Redirect whenever possible because it gives lower latency. Over the public endpoint, Redirect needs outbound TCP 1433 and 11000 to 11999 to the Azure SQL addresses of the region, which the Sql service tag for that region covers. Through a private endpoint, Redirect needs outbound 1433 to 65535. The full rules are in [Connection policy](https://learn.microsoft.com/en-us/azure/azure-sql/database/connectivity-connection-policy). The port details are on [Azure SQL](/docs/cloud/azure/azure-sql#firewall-rules-vs-private-endpoint).

## Index and statistics maintenance

Statistics still drive plan quality in Azure. Statistics updates, rebuild scripts, log rate waits during rebuilds and scheduling with elastic jobs are on [Index and statistics maintenance](/docs/sql-server/index-statistics-maintenance#azure-sql-notes). To set up the elastic job agent itself, see [Azure SQL Elastic Jobs](/docs/cloud/azure/azure-sql-elastic-jobs).

## Checklist

| Check | How |
| --- | --- |
| Which resource is near its limit | `sys.dm_db_resource_stats`, or the Metrics blade with Max aggregation |
| Whether the problem is new or long-standing | `sys.resource_stats` in `master` for about 14 days |
| Elastic pool limits | `sys.elastic_pool_resource_stats` in `master` |
| The actual limits of this database | `sys.dm_user_db_resource_governance` |
| Azure governance waits | `LOG_RATE_GOVERNOR`, `POOL_LOG_RATE_GOVERNOR` and `RESMGR_THROTTLED` in `sys.dm_db_wait_stats` |
| IO governance or slow storage | `io_stall_queued` columns in `sys.dm_io_virtual_file_stats` |
| Top queries | Query Performance Insight, or Query Store |
| Plan regressions | Automatic tuning with `FORCE_LAST_GOOD_PLAN` on |
| Alerts in place | CPU, workers, data IO and tempdb log alerts from the recommended list |
| Scale choice | Scale up, read scale-out, Hyperscale named replicas, elastic pool or serverless |
| Application resilience | Pooling, retry with backoff, fewer round trips, Redirect policy |

## References

- [Resource management in Azure SQL Database](https://learn.microsoft.com/en-us/azure/azure-sql/database/resource-limits-logical-server)
- [Single database vCore resource limits](https://learn.microsoft.com/en-us/azure/azure-sql/database/resource-limits-vcore-single-databases)
- [DTU resource limits for single databases](https://learn.microsoft.com/en-us/azure/azure-sql/database/resource-limits-dtu-single-databases)
- [Elastic pool vCore resource limits](https://learn.microsoft.com/en-us/azure/azure-sql/database/resource-limits-vcore-elastic-pools)
- [Resource management in dense elastic pools](https://learn.microsoft.com/en-us/azure/azure-sql/database/elastic-pool-resource-management)
- [Resource limits for Azure SQL Managed Instance](https://learn.microsoft.com/en-us/azure/azure-sql/managed-instance/resource-limits)
- [Monitoring and performance tuning in Azure SQL Database and Azure SQL Managed Instance](https://learn.microsoft.com/en-us/azure/azure-sql/database/monitor-tune-overview)
- [Monitor performance using DMVs](https://learn.microsoft.com/en-us/azure/azure-sql/database/monitoring-with-dmvs)
- [sys.dm_db_resource_stats](https://learn.microsoft.com/en-us/sql/relational-databases/system-dynamic-management-views/sys-dm-db-resource-stats-azure-sql-database)
- [sys.resource_stats](https://learn.microsoft.com/en-us/sql/relational-databases/system-catalog-views/sys-resource-stats-azure-sql-database)
- [sys.elastic_pool_resource_stats](https://learn.microsoft.com/en-us/sql/relational-databases/system-catalog-views/sys-elastic-pool-resource-stats-azure-sql-database)
- [sys.dm_user_db_resource_governance](https://learn.microsoft.com/en-us/sql/relational-databases/system-dynamic-management-views/sys-dm-user-db-resource-governor-azure-sql-database)
- [sys.dm_db_wait_stats](https://learn.microsoft.com/en-us/sql/relational-databases/system-dynamic-management-views/sys-dm-db-wait-stats-azure-sql-database)
- [sys.dm_os_wait_stats](https://learn.microsoft.com/en-us/sql/relational-databases/system-dynamic-management-views/sys-dm-os-wait-stats-transact-sql)
- [Automatic tuning in Azure SQL Database and Azure SQL Managed Instance](https://learn.microsoft.com/en-us/azure/azure-sql/database/automatic-tuning-overview)
- [Enable automatic tuning](https://learn.microsoft.com/en-us/azure/azure-sql/database/automatic-tuning-enable)
- [sys.database_automatic_tuning_options](https://learn.microsoft.com/en-us/sql/relational-databases/system-catalog-views/sys-database-automatic-tuning-options-transact-sql)
- [sys.dm_db_tuning_recommendations](https://learn.microsoft.com/en-us/sql/relational-databases/system-dynamic-management-views/sys-dm-db-tuning-recommendations-transact-sql)
- [Query Performance Insight for Azure SQL Database](https://learn.microsoft.com/en-us/azure/azure-sql/database/query-performance-insight-use)
- [Database advisor performance recommendations](https://learn.microsoft.com/en-us/azure/azure-sql/database/database-advisor-implement-performance-recommendations)
- [Monitor database performance with Intelligent Insights (preview)](https://learn.microsoft.com/en-us/azure/azure-sql/database/intelligent-insights-overview)
- [Monitor Azure SQL workloads with database watcher](https://learn.microsoft.com/en-us/azure/azure-sql/database-watcher-overview)
- [Monitoring Azure SQL Database with metrics and alerts](https://learn.microsoft.com/en-us/azure/azure-sql/database/monitoring-metrics-alerts)
- [Configure streaming export of metrics and resource logs](https://learn.microsoft.com/en-us/azure/azure-sql/database/metrics-diagnostic-telemetry-logging-streaming-export-configure)
- [Scale single database resources](https://learn.microsoft.com/en-us/azure/azure-sql/database/single-database-scale)
- [Scale resources](https://learn.microsoft.com/en-us/azure/azure-sql/database/scale-resources)
- [Read queries on replicas](https://learn.microsoft.com/en-us/azure/azure-sql/database/read-scale-out)
- [What is the Hyperscale service tier?](https://learn.microsoft.com/en-us/azure/azure-sql/database/service-tier-hyperscale)
- [Hyperscale secondary replicas](https://learn.microsoft.com/en-us/azure/azure-sql/database/service-tier-hyperscale-replicas)
- [Serverless compute tier](https://learn.microsoft.com/en-us/azure/azure-sql/database/serverless-tier-overview)
- [Serverless auto-pause and auto-resume](https://learn.microsoft.com/en-us/azure/azure-sql/database/serverless-tier-auto-pause-resume)
- [Manage multiple databases with elastic pools](https://learn.microsoft.com/en-us/azure/azure-sql/database/elastic-pool-overview)
- [Troubleshoot common connection issues](https://learn.microsoft.com/en-us/azure/azure-sql/database/troubleshoot-common-errors-issues)
- [Working with transient errors](https://learn.microsoft.com/en-us/azure/azure-sql/database/troubleshoot-common-connectivity-issues)
- [Connectivity architecture](https://learn.microsoft.com/en-us/azure/azure-sql/database/connectivity-architecture)
- [Connection policy](https://learn.microsoft.com/en-us/azure/azure-sql/database/connectivity-connection-policy)
- [Performance tuning guidance for applications and databases](https://learn.microsoft.com/en-us/azure/azure-sql/database/performance-guidance)
- [Troubleshoot transaction log issues](https://learn.microsoft.com/en-us/azure/azure-sql/database/troubleshoot-transaction-log-errors-issues)
- [Query Store hints](https://learn.microsoft.com/en-us/sql/relational-databases/performance/query-store-hints)
- [tempdb database](https://learn.microsoft.com/en-us/sql/relational-databases/databases/tempdb-database)
- [az sql db](https://learn.microsoft.com/en-us/cli/azure/sql/db)
