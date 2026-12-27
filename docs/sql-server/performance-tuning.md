---
sidebar_position: 7
description: "A practical SQL Server performance tuning method. Baseline first, read wait statistics, find the expensive queries, read execution plans, fix indexing and parameter sniffing, check server and database configuration, and know what Azure SQL Database and Managed Instance let you change."
author: ShigureDD
tags:
  - SQL Server
  - Database
  - Performance
keywords:
  - sql server performance tuning
  - sys.dm_os_wait_stats
  - sys.dm_exec_query_stats
  - execution plan
  - missing index
  - parameter sniffing
  - parameter sensitive plan optimization
  - maxdop
  - cost threshold for parallelism
  - azure sql performance
last_update:
  date: 2026/12/27 GMT+8
  author: ShigureDD
---

# SQL Server Performance Tuning

Performance tuning goes wrong when it starts with a setting someone read about. It goes right when it
starts with a measurement. This page is the method I use on SQL Server 2019, 2022 and 2025, and the
differences that matter on Azure SQL Database and Azure SQL Managed Instance.

Tools for capturing workloads (Extended Events, Query Store setup, the main DMVs) are covered in
[SQL Server Profiler, Extended Events and Query Store](/docs/sql-server/sql-profiler). Engine basics,
indexing rules and isolation levels are in the [SQL Server overview](/docs/sql-server/overview).
Fragmentation and statistics upkeep are in
[Index and statistics maintenance](/docs/sql-server/index-statistics-maintenance).

## A tuning method

1. **Baseline.** Record what normal looks like before you change anything. Capture CPU, waits, the top
   queries and their durations over a full business cycle. Query Store gives you most of this per
   database.
2. **Find the bottleneck.** Wait statistics tell you what the instance waits on. CPU, I/O, locks,
   memory grants and log writes each point to different fixes.
3. **Fix the top query.** One or two queries usually cause most of the load. Read their plans and fix
   the cause. That is often an index, a non-SARGable predicate, stale statistics or a bad cached plan.
4. **Re-measure.** Compare with the baseline. Keep the change only if the numbers improved. Then go back
   to step 2.

Change one thing at a time. Two changes at once make it impossible to tell which one helped.

```mermaid
flowchart LR
    A["Baseline (Query Store, waits, CPU)"] --> B["Find the bottleneck (wait statistics)"]
    B --> C["Find the top queries"]
    C --> D["Read the plan and fix one thing"]
    D --> E["Re-measure against the baseline"]
    E --> B
```

## Wait statistics

Every time a worker cannot run, SQL Server records why. `sys.dm_os_wait_stats` holds the totals per wait
type since the last restart or the last manual clear. It works on SQL Server, Azure SQL Database and
Azure SQL Managed Instance. On SQL Server and Managed Instance it needs `VIEW SERVER STATE`, or
`VIEW SERVER PERFORMANCE STATE` on SQL Server 2022 and later.

Many wait types are background tasks that sleep by design. Exclude them, or they dominate the list:

```sql
WITH waits AS
(
    SELECT wait_type,
           wait_time_ms / 1000.0 AS wait_s,
           (wait_time_ms - signal_wait_time_ms) / 1000.0 AS resource_s,
           signal_wait_time_ms / 1000.0 AS signal_s,
           waiting_tasks_count
    FROM sys.dm_os_wait_stats
    WHERE waiting_tasks_count > 0
      AND wait_type NOT LIKE N'SLEEP[_]%'
      AND wait_type NOT IN (
          N'BROKER_EVENTHANDLER', N'BROKER_RECEIVE_WAITFOR', N'BROKER_TASK_STOP',
          N'BROKER_TO_FLUSH', N'BROKER_TRANSMITTER', N'CHECKPOINT_QUEUE',
          N'CLR_AUTO_EVENT', N'CLR_MANUAL_EVENT', N'DIRTY_PAGE_POLL',
          N'DISPATCHER_QUEUE_SEMAPHORE', N'FT_IFTS_SCHEDULER_IDLE_WAIT',
          N'HADR_FILESTREAM_IOMGR_IOCOMPLETION', N'HADR_WORK_QUEUE',
          N'LAZYWRITER_SLEEP', N'LOGMGR_QUEUE', N'ONDEMAND_TASK_QUEUE',
          N'QDS_ASYNC_QUEUE', N'QDS_PERSIST_TASK_MAIN_LOOP_SLEEP',
          N'QDS_CLEANUP_STALE_QUERIES_TASK_MAIN_LOOP_SLEEP',
          N'REQUEST_FOR_DEADLOCK_SEARCH', N'SP_SERVER_DIAGNOSTICS_SLEEP',
          N'SQLTRACE_BUFFER_FLUSH', N'SQLTRACE_INCREMENTAL_FLUSH_SLEEP',
          N'WAITFOR', N'XE_DISPATCHER_WAIT', N'XE_TIMER_EVENT')
)
SELECT TOP (15)
       wait_type,
       CAST(wait_s AS decimal(18, 1)) AS wait_s,
       CAST(resource_s AS decimal(18, 1)) AS resource_s,
       CAST(signal_s AS decimal(18, 1)) AS signal_s,
       waiting_tasks_count,
       CAST(100.0 * wait_s / SUM(wait_s) OVER () AS decimal(5, 1)) AS pct
FROM waits
ORDER BY wait_s DESC;
```

`signal_s` is time spent waiting for a CPU after the resource became available. A high signal share
across all waits points to CPU pressure.

Totals since a restart weeks ago hide what is happening today. Take two snapshots around the slow
period and compare them. Apply the same exclusion list to the result:

```sql
SELECT wait_type, waiting_tasks_count, wait_time_ms, signal_wait_time_ms
INTO #waits_before
FROM sys.dm_os_wait_stats;

WAITFOR DELAY '00:05:00';

SELECT TOP (15)
       w.wait_type,
       w.wait_time_ms - b.wait_time_ms AS wait_ms,
       w.signal_wait_time_ms - b.signal_wait_time_ms AS signal_ms,
       w.waiting_tasks_count - b.waiting_tasks_count AS tasks
FROM sys.dm_os_wait_stats AS w
JOIN #waits_before AS b ON b.wait_type = w.wait_type
WHERE w.wait_time_ms - b.wait_time_ms > 0
ORDER BY wait_ms DESC;

DROP TABLE #waits_before;
```

What the common waits usually mean:

| Wait type | What it means | Look at |
| --- | --- | --- |
| `PAGEIOLATCH_SH`, `PAGEIOLATCH_EX` | Waiting on a latch for a buffer that is in an I/O request, usually a page read from disk | Scans that read too much, missing indexes, memory size, disk latency |
| `CXPACKET`, `CXCONSUMER` | Parallel query exchange. `CXCONSUMER` is the consumer side and is normal | Skewed parallel plans, the query and its indexes first, then cost threshold and MAXDOP |
| `LCK_M_S`, `LCK_M_X`, other `LCK_M_*` | Waiting to acquire a lock another session holds | Blocking, long transactions, scans that lock too many rows |
| `WRITELOG` | Waiting for a log flush to complete, usually at commit | Log disk latency, many tiny transactions that could be batched |
| `SOS_SCHEDULER_YIELD` | A task used its CPU quantum and yielded | CPU-heavy queries, scans, plan regressions |
| `RESOURCE_SEMAPHORE` | Waiting for a query memory grant | Large sorts and hashes, bad estimates, too many concurrent big queries |

`CXCONSUMER` was split out of `CXPACKET` in SQL Server 2016 SP2 and SQL Server 2017 CU3. In SQL Server
2022 and Azure SQL, `CXPACKET` covers only threads producing rows, and synchronization shows up as
`CXSYNC_PORT` and `CXSYNC_CONSUMER`. A high parallelism wait is a symptom. Do not drop MAXDOP to 1 to
make the wait disappear.

### Waits in Azure SQL Database

In Azure SQL Database, use `sys.dm_db_wait_stats` for the waits of the current database. It is also
available in Managed Instance. It needs `VIEW DATABASE STATE`. The counters reset when the database is
moved or taken offline, and they do not survive a failover.

```sql
SELECT TOP (15)
       wait_type,
       waiting_tasks_count,
       wait_time_ms,
       signal_wait_time_ms
FROM sys.dm_db_wait_stats
ORDER BY wait_time_ms DESC;
```

For Azure-only waits such as `LOG_RATE_GOVERNOR`, resource limits and scaling, see
[Azure SQL Performance Tuning](/docs/cloud/azure/azure-sql-performance-tuning).

## Find expensive queries

The plan cache DMVs show every cached statement with cumulative counters. `total_worker_time` and
`total_elapsed_time` are in microseconds. The cache only holds what is cached now. A restart, memory
pressure or `OPTION (RECOMPILE)` removes queries from this view.

[The profiler page](/docs/sql-server/sql-profiler#dmvs-for-right-now) has the basic top CPU query. This
version adds averages, spills and the cached plan, so you can open the plan directly from the result:

```sql
SELECT TOP (20)
       qs.execution_count,
       qs.total_worker_time / 1000 AS total_cpu_ms,
       qs.total_worker_time / qs.execution_count / 1000 AS avg_cpu_ms,
       qs.total_elapsed_time / qs.execution_count / 1000 AS avg_elapsed_ms,
       qs.total_logical_reads / qs.execution_count AS avg_logical_reads,
       qs.total_spills,
       DB_NAME(t.dbid) AS database_name,
       SUBSTRING(t.text, qs.statement_start_offset / 2 + 1,
           (CASE WHEN qs.statement_end_offset = -1 THEN DATALENGTH(t.text)
                 ELSE qs.statement_end_offset END - qs.statement_start_offset) / 2 + 1) AS statement_text,
       qp.query_plan
FROM sys.dm_exec_query_stats AS qs
CROSS APPLY sys.dm_exec_sql_text(qs.sql_handle) AS t
OUTER APPLY sys.dm_exec_query_plan(qs.plan_handle) AS qp
ORDER BY qs.total_worker_time DESC;
```

Sort by `total_logical_reads` for I/O problems and by `total_elapsed_time` for user-facing slowness.
`total_spills` is available from SQL Server 2016 SP2 and SQL Server 2017 CU3.

An application that does not parameterize produces many near-identical statements, each with a small
total. Group by `query_hash` to see them as one query:

```sql
SELECT TOP (20)
       qs.query_hash,
       COUNT(*) AS cached_statements,
       SUM(qs.execution_count) AS executions,
       SUM(qs.total_worker_time) / 1000 AS total_cpu_ms,
       SUM(qs.total_logical_reads) AS total_logical_reads,
       MIN(SUBSTRING(t.text, qs.statement_start_offset / 2 + 1, 200)) AS sample_text
FROM sys.dm_exec_query_stats AS qs
CROSS APPLY sys.dm_exec_sql_text(qs.sql_handle) AS t
GROUP BY qs.query_hash
ORDER BY total_cpu_ms DESC;
```

### Query Store top resource consumers

Query Store keeps history per database, so it survives restarts and shows which plan a query used
yesterday. Setup, the top queries by duration and plan forcing are on the
[profiler page](/docs/sql-server/sql-profiler#query-store). For a CPU bottleneck, run the same query
ordered by `total_cpu_ms`, or open the SSMS report **Top Resource Consuming Queries** and switch the
metric to CPU time.

## Read execution plans

An **estimated plan** is what the optimizer intends to do. An **actual plan** is the same plan plus
runtime numbers such as actual rows, executions and memory grant use. Use the actual plan when you
tune. The estimated plan is useful when the query is too slow or too risky to run.

```sql
-- Logical reads and CPU per statement, printed in the Messages tab
SET STATISTICS IO ON;
SET STATISTICS TIME ON;

SELECT OrderId, OrderDate, TotalDue
FROM sales.Orders
WHERE CustomerId = 42;

SET STATISTICS IO OFF;
SET STATISTICS TIME OFF;
```

In SSMS, select **Include Actual Execution Plan** on the Query menu before running the query.

For a query you cannot rerun, SQL Server 2019 and later can keep the last actual plan for each cached
plan. Turn on `LAST_QUERY_PLAN_STATS` per database and read `sys.dm_exec_query_plan_stats`. It is off by
default. Enable it while you investigate:

```sql
ALTER DATABASE SCOPED CONFIGURATION SET LAST_QUERY_PLAN_STATS = ON;

SELECT t.text, ps.query_plan
FROM sys.dm_exec_cached_plans AS cp
CROSS APPLY sys.dm_exec_sql_text(cp.plan_handle) AS t
CROSS APPLY sys.dm_exec_query_plan_stats(cp.plan_handle) AS ps
WHERE t.text LIKE N'%sales.Orders%';
```

What to look for, roughly in this order:

| In the plan | Why it matters | Typical fix |
| --- | --- | --- |
| Estimated rows far from actual rows | The optimizer chose joins, memory and order for the wrong row count | Update statistics, simplify the predicate, check parameter sniffing |
| Table scan or clustered index scan on a large table | Reads every row to return a few | A suitable index, or a SARGable predicate |
| Key lookup with many executions | One extra lookup per row from a nonclustered index | Add the missing columns to `INCLUDE` |
| Implicit conversion warning | A column is converted to match a parameter type, which can block a seek | Match the parameter type to the column type |
| Spill warning on a sort or hash | The memory grant was too small and the operator used tempdb | Fix the estimate first, then consider indexing to remove the sort |
| Thick arrows early in the plan | Large row counts flow through the whole plan | Filter earlier, check the join order and predicates |

A large gap between estimated and actual rows is the most useful signal in a plan. It often means
statistics are stale or missing. See
[Index and statistics maintenance](/docs/sql-server/index-statistics-maintenance) for how to check and
update them.

## Indexing for performance

General index design rules are in the [overview](/docs/sql-server/overview#indexing). This section is
about finding the indexes to add and the ones to drop.

### Missing index suggestions

The optimizer records an index it would have liked while compiling a plan. The suggestions are a
useful input, not a prescription:

- They do not specify a key column order. Put equality columns first, then inequality columns.
- They ignore the cost of the index on writes, and similar suggestions for the same table are not
  combined for you.
- At most 600 missing index groups are collected.
- They are cleared on restart, failover, when the database goes offline, or when the table metadata
  changes.

```sql
SELECT TOP (20)
       d.statement AS table_name,
       d.equality_columns,
       d.inequality_columns,
       d.included_columns,
       s.user_seeks,
       s.avg_total_user_cost,
       s.avg_user_impact,
       s.last_user_seek
FROM sys.dm_db_missing_index_details AS d
JOIN sys.dm_db_missing_index_groups AS g ON g.index_handle = d.index_handle
JOIN sys.dm_db_missing_index_group_stats AS s ON s.group_handle = g.index_group_handle
WHERE d.database_id = DB_ID()
ORDER BY s.user_seeks * s.avg_total_user_cost * (s.avg_user_impact / 100.0) DESC;
```

Review the suggestions for one table together with the indexes that already exist on it. Often the
right answer is to widen an existing index instead of adding a new one.

### Unused indexes

Every index costs writes, storage and memory. `sys.dm_db_index_usage_stats` shows how often each index
was read and written. The counters are emptied when the engine starts, and the rows for a database are
removed when it is detached or shut down. Check `sqlserver_start_time` in `sys.dm_os_sys_info` and make
sure the data covers a full business cycle, including month-end jobs, before you drop anything.

```sql
SELECT OBJECT_SCHEMA_NAME(i.object_id) AS schema_name,
       OBJECT_NAME(i.object_id) AS table_name,
       i.name AS index_name,
       ISNULL(us.user_seeks, 0) AS user_seeks,
       ISNULL(us.user_scans, 0) AS user_scans,
       ISNULL(us.user_lookups, 0) AS user_lookups,
       ISNULL(us.user_updates, 0) AS user_updates
FROM sys.indexes AS i
LEFT JOIN sys.dm_db_index_usage_stats AS us
    ON us.object_id = i.object_id
   AND us.index_id = i.index_id
   AND us.database_id = DB_ID()
WHERE OBJECTPROPERTY(i.object_id, 'IsUserTable') = 1
  AND i.type_desc = N'NONCLUSTERED'
  AND i.is_primary_key = 0
  AND i.is_unique_constraint = 0
ORDER BY ISNULL(us.user_seeks, 0) + ISNULL(us.user_scans, 0) + ISNULL(us.user_lookups, 0),
         ISNULL(us.user_updates, 0) DESC;

SELECT sqlserver_start_time FROM sys.dm_os_sys_info;
```

An index with zero reads and many updates is a candidate. Script it out before you drop it.

### SARGable predicates

A predicate is SARGable when the engine can use an index seek to evaluate it. Three patterns break
this often:

```sql
-- 1. A function on the column. Not SARGable.
SELECT OrderId, OrderDate, TotalDue
FROM sales.Orders
WHERE YEAR(OrderDate) = 2026;

-- SARGable. A range on the bare column.
SELECT OrderId, OrderDate, TotalDue
FROM sales.Orders
WHERE OrderDate >= '20260101' AND OrderDate < '20270101';

-- 2. Implicit conversion. CustomerCode is varchar(20) and the literal is nvarchar,
--    so the column side is converted.
SELECT OrderId
FROM sales.Orders
WHERE CustomerCode = N'C-1001';

-- Match the column type.
SELECT OrderId
FROM sales.Orders
WHERE CustomerCode = 'C-1001';

-- 3. A leading wildcard. The index cannot seek.
SELECT OrderId
FROM sales.Orders
WHERE CustomerCode LIKE '%1001';

-- A fixed prefix can seek.
SELECT OrderId
FROM sales.Orders
WHERE CustomerCode LIKE 'C-1001%';
```

Implicit conversion is common when a client sends every string parameter as `nvarchar` against
`varchar` columns. `nvarchar` has the higher data type precedence, so the column is converted. Declare
parameter types and lengths that match the columns.

## Parameter sniffing

SQL Server compiles a parameterized query with the parameter values of the first execution and caches
that plan. This is usually good. It becomes a problem when the data is skewed. A plan built for a
customer with 10 orders can be terrible for a customer with 10 million.

Symptoms:

- The same procedure is fast for some parameters and slow for others.
- Performance changes suddenly after a restart, a statistics update or an index rebuild, because those
  cause a recompile with new sniffed values.
- `sp_recompile` or clearing one plan fixes it for a while.

Options, from the most targeted to the broadest:

```sql
-- Compile a fresh plan for this statement on every execution
SELECT OrderId, OrderDate, TotalDue
FROM sales.Orders
WHERE CustomerId = @CustomerId
OPTION (RECOMPILE);

-- Compile for a typical value
SELECT OrderId, OrderDate, TotalDue
FROM sales.Orders
WHERE CustomerId = @CustomerId
OPTION (OPTIMIZE FOR (@CustomerId = 42));

-- Compile for the average density instead of the sniffed value
SELECT OrderId, OrderDate, TotalDue
FROM sales.Orders
WHERE CustomerId = @CustomerId
OPTION (OPTIMIZE FOR UNKNOWN);

-- Force a known good plan from Query Store, without a code change
EXEC sys.sp_query_store_force_plan @query_id = 48, @plan_id = 49;

-- Attach a hint to a query without a code change (SQL Server 2022 and later, Azure SQL)
EXEC sys.sp_query_store_set_hints
     @query_id = 48,
     @query_hints = N'OPTION (RECOMPILE)';

-- Remove the hint again
EXEC sys.sp_query_store_clear_hints @query_id = 48;
```

| Option | Good for | Trade-off |
| --- | --- | --- |
| `OPTION (RECOMPILE)` | Infrequent, heavy queries such as reports and search screens | Compile CPU on every execution. The plan cache no longer shows the query |
| `OPTIMIZE FOR (@p = value)` | A known dominant value | The other values get a plan built for someone else. The right value can drift |
| `OPTIMIZE FOR UNKNOWN` | Stable, average plans | Often mediocre for both small and large values |
| Query Store plan forcing | A regression with a known good plan | Forcing can fail later, for example after an index is dropped |
| Query Store hints | Vendor code you cannot change | A hidden dependency. Microsoft positions them as a last resort |
| Parameter Sensitive Plan optimization | Skewed data on SQL Server 2022 and later | Automatic, but limited in scope. See below |

**Parameter Sensitive Plan (PSP) optimization** is available in SQL Server 2022 and later, Azure SQL
Database and Azure SQL Managed Instance. It requires database compatibility level 160 or higher and is
on by default at that level. During compilation it uses statistics histograms to find up to three
parameterized predicates with skewed data. It then caches a dispatcher plan that routes each execution
to a query variant with its own plan, based on the runtime cardinality. Query Store is recommended but
not required. PSP is not used when parameter sniffing is turned off for the database or the query.

```sql
SELECT name, compatibility_level
FROM sys.databases
WHERE name = N'AppDb';

-- Run in AppDb
SELECT name, value
FROM sys.database_scoped_configurations
WHERE name = N'PARAMETER_SENSITIVE_PLAN_OPTIMIZATION';
```

Fix the root cause when you can. A better index often makes one plan good enough for every value.

## Server and database configuration

Configuration rarely fixes a bad query, but a few defaults are wrong for most servers. Check them once
per instance.

```sql
SELECT name, value, value_in_use, is_dynamic, is_advanced
FROM sys.configurations
WHERE name IN (N'max degree of parallelism',
               N'cost threshold for parallelism',
               N'max server memory (MB)',
               N'optimize for ad hoc workloads');
```

### MAXDOP

Microsoft's guidance for SQL Server 2016 and later, per NUMA node (soft-NUMA counts):

| Server layout | Recommended MAXDOP |
| --- | --- |
| Single NUMA node, 8 or fewer logical processors | At or below the number of logical processors |
| Single NUMA node, more than 8 logical processors | 8 |
| Multiple NUMA nodes, 16 or fewer logical processors per node | At or below the number of logical processors per node |
| Multiple NUMA nodes, more than 16 logical processors per node | Half the logical processors per node, at most 16 |

`0` means use all processors up to 64 and is not recommended. `1` disables parallelism. SQL Server 2019
setup suggests a value during installation. You can override MAXDOP per database with a database
scoped configuration, per query with the `MAXDOP` hint, or per workload with Resource Governor.

### Cost threshold for parallelism

Queries with an estimated cost above this value are considered for a parallel plan. The default is 5.
Microsoft states that the default is a starting point, not a recommendation. Raising it keeps small
OLTP queries serial. Change it in small steps and watch a full business cycle. If parallelism waits
dominate with many short parallel queries, it is probably too low. If `SOS_SCHEDULER_YIELD` dominates
while large queries run serially, it may be too high.

### Max server memory

The default is 2,147,483,647 MB, which lets SQL Server keep growing until it competes with the OS.
Microsoft recommends 75% of the available memory that is not used by other processes, including other
instances on the same host. SQL Server 2019 and later setup on Windows suggests a value. Do not set
`min server memory` equal to `max server memory`. On Linux, use `memory.memorylimitmb` in mssql-conf
instead.

### tempdb and optimize for ad hoc workloads

tempdb file guidance is in the [overview](/docs/sql-server/overview). In short, use one data file per
logical processor up to 8, then add files in multiples of 4 only if contention continues.

`optimize for ad hoc workloads` caches a small plan stub on the first execution and the full plan on
the second. It saves plan cache memory when many queries run only once. The cost is that single-use
queries no longer show a plan in the cache. A database scoped equivalent,
`OPTIMIZE_FOR_AD_HOC_WORKLOADS`, exists in SQL Server 2019 and later and Azure SQL. Fix the cause too.
Unparameterized queries and parameters with inconsistent types or lengths create single-use plans.

```sql
EXEC sys.sp_configure N'show advanced options', 1;
RECONFIGURE;

-- Example for one NUMA node with 16 logical processors and 64 GB of RAM used only by SQL Server
EXEC sys.sp_configure N'max degree of parallelism', 8;
EXEC sys.sp_configure N'max server memory (MB)', 49152;   -- 75% of 64 GB
EXEC sys.sp_configure N'cost threshold for parallelism', 10;   -- one small step up from 5
EXEC sys.sp_configure N'optimize for ad hoc workloads', 1;
RECONFIGURE;
```

MAXDOP, cost threshold for parallelism and max server memory take effect without a restart.

### Compatibility level and Intelligent Query Processing

The database compatibility level decides which optimizer features a database gets, not the engine
version. A database restored or attached from an older version keeps its old level.

| Compatibility level | Version | Intelligent Query Processing features it unlocks |
| --- | --- | --- |
| 140 | SQL Server 2017 | Batch mode adaptive joins, interleaved execution, batch mode memory grant feedback |
| 150 | SQL Server 2019 | Row mode memory grant feedback, batch mode on rowstore, scalar UDF inlining, table variable deferred compilation |
| 160 | SQL Server 2022 | PSP optimization, cardinality estimation feedback, DOP feedback |
| 170 | SQL Server 2025 | Optional parameter plan optimization and further PSP improvements |

DOP feedback needs Query Store in `READ_WRITE` mode. Check its state with the `DOP_FEEDBACK` database
scoped configuration. Test a compatibility level change with Query Store on, so you can find and force
the old plan for any query that regresses.

```sql
ALTER DATABASE AppDb SET COMPATIBILITY_LEVEL = 160;

-- Run in AppDb. Database scoped settings override the server value for this database.
ALTER DATABASE SCOPED CONFIGURATION SET MAXDOP = 4;
ALTER DATABASE SCOPED CONFIGURATION SET OPTIMIZE_FOR_AD_HOC_WORKLOADS = ON;

SELECT name, value, value_for_secondary
FROM sys.database_scoped_configurations
ORDER BY name;
```

### Query optimizer hotfixes and trace flag 4199

Cumulative updates often include query optimizer fixes. A fix that changes plan choice ships off by
default, so installing a patch does not change plans on a system that works. Trace flag 4199 turns these
fixes on. Fixes for wrong results or access violations are not behind 4199. They are on as soon as the
update is installed.

Since SQL Server 2016 the compatibility level does most of this work. Each release enables the 4199
fixes from earlier releases at its default compatibility level, without the flag. The flag then only
controls the fixes shipped after RTM of the version you run.

| Compatibility level | Trace flag 4199 | Optimizer fixes from earlier compatibility levels | Optimizer fixes shipped after RTM of this version |
| --- | --- | --- | --- |
| 100 to 120 | Off | Disabled | Disabled |
| 100 to 120 | On | Enabled | Enabled |
| 130 or higher | Off | Enabled | Disabled |
| 130 or higher | On | Enabled | Enabled |

The newest compatibility level of your version already includes every fix that 4199 gave you on the
previous version. KB974006 advises removing the flag after you move databases to the latest compatibility
level. Microsoft reuses 4199 for future fixes, and those can change plans you did not plan to change.

You can enable the fixes at several scopes:

| Scope | How to enable | Notes |
| --- | --- | --- |
| Server, persistent | `-T4199` startup parameter, or `mssql-conf` on Linux | Takes effect after a restart. Affects every database on the instance |
| Server, until restart | `DBCC TRACEON (4199, -1);` | Lost on restart. Needs sysadmin |
| Session | `DBCC TRACEON (4199);` | Current connection only. Needs sysadmin |
| Database | `QUERY_OPTIMIZER_HOTFIXES = ON` database scoped configuration | SQL Server 2016 and later, Azure SQL Database and Managed Instance. Default `OFF` |
| Query | `USE HINT ('ENABLE_QUERY_OPTIMIZER_HOTFIXES')` | SQL Server 2016 SP1 and later, Azure SQL Database and Managed Instance. Also works as a Query Store hint |
| Query, older syntax | `QUERYTRACEON 4199` | Prefer `USE HINT`. See the permission note below |

```sql
-- Is trace flag 4199 on globally or for this session?
DBCC TRACESTATUS (4199, -1);

-- Is the database scoped setting on? Run in AppDb.
SELECT name, value, value_for_secondary
FROM sys.database_scoped_configurations
WHERE name = N'QUERY_OPTIMIZER_HOTFIXES';

-- Test the fixes on one query first
SELECT OrderId, OrderDate, TotalDue
FROM sales.Orders
WHERE CustomerId = @CustomerId
OPTION (USE HINT ('ENABLE_QUERY_OPTIMIZER_HOTFIXES'));

-- Then turn them on for one database. Run in AppDb.
ALTER DATABASE SCOPED CONFIGURATION SET QUERY_OPTIMIZER_HOTFIXES = ON;
```

`DBCC TRACESTATUS` needs only the public role, so any login can check it. `DBCC TRACEON` needs sysadmin.
The query hints page does not state a permission for `QUERYTRACEON`. It is widely reported to fail for
logins without sysadmin, so treat it as an administrator tool and use `USE HINT` in application code.
KB974006 also notes that `DBCC TRACEON` and `DBCC TRACEOFF` do not recompile plans already in cache.
Existing stored procedure plans keep running until they recompile.

Every fix behind 4199 changes plan choice on purpose. Most plans improve. Some get worse. Each cumulative
update can add new fixes under the same flag, so a server with 4199 on can change plans after any patch,
not only on the day you enable it. Test with Query Store on. Capture a baseline, enable the fixes for one
database or one query in a test environment, replay the workload and compare the top queries. If a query
regresses, force its previous plan from Query Store or turn the setting off again.

Recommended order:

1. Move the database to the newest compatibility level your version supports, tested with Query Store.
   That alone enables every earlier 4199 fix.
2. Leave 4199 off by default, as KB974006 recommends.
3. When a query problem matches a fix shipped after RTM, test `USE HINT ('ENABLE_QUERY_OPTIMIZER_HOTFIXES')`
   on that query. Use a Query Store hint if you cannot change the code.
4. If many queries in one database benefit, set `QUERY_OPTIMIZER_HOTFIXES = ON` for that database.
5. Use a global trace flag only when every database on the instance needs the fixes and you tested them
   all.

Azure SQL Database does not support trace flags. Managed Instance supports a short list of global trace
flags, and 4199 is not on it. Session trace flags are not supported on Managed Instance. On both, use
`QUERY_OPTIMIZER_HOTFIXES` or `USE HINT`.

The often cited DBA Stack Exchange question on enabling 4199 globally is from 2015. It was written for SQL
Server 2008 to 2014, where the flag was the only switch. The compatibility level model above changed the advice.

### What Azure lets you change

| Setting | SQL Server | Azure SQL Managed Instance | Azure SQL Database |
| --- | --- | --- | --- |
| `sp_configure` and `RECONFIGURE` | Yes | Yes, with a few unsupported options | Not supported |
| MAXDOP | Server, database, query | Server, database, query. Default 8 | Database scoped configuration or query hint. Default 8 for new databases |
| Cost threshold for parallelism | Yes | Yes | Not available. Use MAXDOP instead |
| Max server memory | Yes | Check the Managed Instance documentation | Managed by the service |
| tempdb files | You manage them | Defaults differ from SQL Server | Managed by the service |
| Database scoped configuration, compatibility level, Query Store hints | Yes | Yes | Yes |
| Trace flag 4199 | Startup, global, session or query | Not in the supported trace flag list. Use `QUERY_OPTIMIZER_HOTFIXES` or `USE HINT` | Not supported. Use `QUERY_OPTIMIZER_HOTFIXES` or `USE HINT` |

## Blocking and locking quick checks

When users report that everything froze, check blocking before you look at plans. The basic
who-blocks-whom query is in the [overview](/docs/sql-server/overview#locking-and-deadlocks). The next
step is to find the head blocker, the session at the top of the chain:

```sql
-- Sessions that block others but are not blocked themselves
SELECT s.session_id,
       s.login_name,
       s.host_name,
       s.program_name,
       s.status,
       s.open_transaction_count,
       s.last_request_end_time
FROM sys.dm_exec_sessions AS s
WHERE s.session_id IN (SELECT blocking_session_id
                       FROM sys.dm_exec_requests
                       WHERE blocking_session_id <> 0)
  AND s.session_id NOT IN (SELECT session_id
                           FROM sys.dm_exec_requests
                           WHERE blocking_session_id <> 0);
```

A head blocker with status `sleeping` and `open_transaction_count` above 0 usually means an application
opened a transaction and never committed it. Fix the application. Killing the session rolls back its
work and only buys time.

Frequent reader and writer blocking under READ COMMITTED is what RCSI solves. See
[isolation levels and row versioning](/docs/sql-server/overview#isolation-levels-and-row-versioning). To
capture blocking that happens when nobody is watching, use the blocked process report described on the
[profiler page](/docs/sql-server/sql-profiler#blocking).

## Checklist

| Step | Check | Where |
| --- | --- | --- |
| 1 | Query Store is on and in `READ_WRITE` mode | `sys.database_query_store_options` |
| 2 | A baseline of waits, CPU and top queries exists | Query Store, wait snapshots |
| 3 | Top waits are known and explained | `sys.dm_os_wait_stats` or `sys.dm_db_wait_stats` |
| 4 | Top queries by CPU, reads and duration are known | `sys.dm_exec_query_stats`, Query Store |
| 5 | Plans checked for estimate skew, scans, lookups, conversions and spills | Actual plan, `sys.dm_exec_query_plan_stats` |
| 6 | Predicates are SARGable and parameter types match columns | Query text, plan warnings |
| 7 | Missing and unused indexes reviewed with care | Index DMVs |
| 8 | Parameter sniffing handled at the query level | Hints, Query Store, PSP |
| 9 | MAXDOP, cost threshold and max server memory set deliberately | `sys.configurations` |
| 10 | Compatibility level reviewed and tested with Query Store | `sys.databases` |
| 11 | Trace flag 4199 is off or deliberate, with `QUERY_OPTIMIZER_HOTFIXES` preferred per database | `DBCC TRACESTATUS`, `sys.database_scoped_configurations` |
| 12 | No long head blockers or open transactions | `sys.dm_exec_requests`, `sys.dm_exec_sessions` |
| 13 | Every change re-measured against the baseline | Query Store, wait snapshots |

## References

- [sys.dm_os_wait_stats](https://learn.microsoft.com/en-us/sql/relational-databases/system-dynamic-management-objects/sys-dm-os-wait-stats-transact-sql)
- [sys.dm_db_wait_stats](https://learn.microsoft.com/en-us/sql/relational-databases/system-dynamic-management-objects/sys-dm-db-wait-stats-azure-sql-database)
- [sys.dm_exec_query_stats](https://learn.microsoft.com/en-us/sql/relational-databases/system-dynamic-management-objects/sys-dm-exec-query-stats-transact-sql)
- [sys.dm_exec_query_plan_stats](https://learn.microsoft.com/en-us/sql/relational-databases/system-dynamic-management-objects/sys-dm-exec-query-plan-stats-transact-sql)
- [Execution plan overview](https://learn.microsoft.com/en-us/sql/relational-databases/performance/execution-plans)
- [Tune nonclustered indexes with missing index suggestions](https://learn.microsoft.com/en-us/sql/relational-databases/indexes/tune-nonclustered-missing-index-suggestions)
- [sys.dm_db_index_usage_stats](https://learn.microsoft.com/en-us/sql/relational-databases/system-dynamic-management-objects/sys-dm-db-index-usage-stats-transact-sql)
- [Parameter Sensitive Plan optimization](https://learn.microsoft.com/en-us/sql/relational-databases/performance/parameter-sensitive-plan-optimization)
- [Query Store hints](https://learn.microsoft.com/en-us/sql/relational-databases/performance/query-store-hints)
- [Query hints](https://learn.microsoft.com/en-us/sql/t-sql/queries/hints-transact-sql-query)
- [Configure the max degree of parallelism server configuration option](https://learn.microsoft.com/en-us/sql/database-engine/configure-windows/configure-the-max-degree-of-parallelism-server-configuration-option)
- [Configure the cost threshold for parallelism server configuration option](https://learn.microsoft.com/en-us/sql/database-engine/configure-windows/configure-the-cost-threshold-for-parallelism-server-configuration-option)
- [Server memory configuration options](https://learn.microsoft.com/en-us/sql/database-engine/configure-windows/server-memory-server-configuration-options)
- [Optimize for ad hoc workloads server configuration option](https://learn.microsoft.com/en-us/sql/database-engine/configure-windows/optimize-for-ad-hoc-workloads-server-configuration-option)
- [ALTER DATABASE SCOPED CONFIGURATION](https://learn.microsoft.com/en-us/sql/t-sql/statements/alter-database-scoped-configuration-transact-sql)
- [ALTER DATABASE compatibility level](https://learn.microsoft.com/en-us/sql/t-sql/statements/alter-database-transact-sql-compatibility-level)
- [Set trace flags with DBCC TRACEON](https://learn.microsoft.com/en-us/sql/t-sql/database-console-commands/dbcc-traceon-trace-flags-transact-sql)
- [DBCC TRACEON](https://learn.microsoft.com/en-us/sql/t-sql/database-console-commands/dbcc-traceon-transact-sql)
- [DBCC TRACESTATUS](https://learn.microsoft.com/en-us/sql/t-sql/database-console-commands/dbcc-tracestatus-transact-sql)
- [KB974006 SQL Server query optimizer hotfix trace flag 4199 servicing model](https://support.microsoft.com/en-us/servicing/sql/performance-query/kb974006-sql-server-query-optimizer-hotfix-trace-flag-4199-servicing-model)
- [Intelligent query processing in SQL databases](https://learn.microsoft.com/en-us/sql/relational-databases/performance/intelligent-query-processing)
- [Configure the max degree of parallelism in Azure SQL Database](https://learn.microsoft.com/en-us/azure/azure-sql/database/configure-max-degree-of-parallelism)
- [T-SQL differences between SQL Server and Azure SQL Database](https://learn.microsoft.com/en-us/azure/azure-sql/database/transact-sql-tsql-differences-sql-server)
- [T-SQL differences between SQL Server and Azure SQL Managed Instance](https://learn.microsoft.com/en-us/azure/azure-sql/managed-instance/transact-sql-tsql-differences-sql-server)
- [Troubleshoot slow-running queries in SQL Server](https://learn.microsoft.com/en-us/troubleshoot/sql/database-engine/performance/troubleshoot-slow-running-queries)
- [Trace Flag 4199, enable globally? (DBA Stack Exchange, 2015)](https://dba.stackexchange.com/questions/102292/trace-flag-4199-enable-globally)
