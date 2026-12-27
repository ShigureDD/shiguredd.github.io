---
sidebar_position: 2
description: "Trace SQL Server workloads safely: the deprecation status of SQL Server Profiler and SQL Trace, Extended Events sessions for slow queries, deadlocks, errors and blocking, Query Store, key DMVs, and the differences in Azure SQL Database and Managed Instance."
author: ShigureDD
tags:
  - SQL Server
  - Database
  - Performance
keywords:
  - sql server profiler
  - extended events
  - xevent profiler
  - query store
  - system_health deadlock
  - sys.fn_xe_file_target_read_file
  - sql trace deprecated
  - azure sql extended events
last_update:
  date: 2026/12/24 GMT+8
  author: ShigureDD
---

# SQL Server Profiler, Extended Events and Query Store

When an application team says "the database is slow", the first job is to see what SQL Server is
actually running. For years the answer was SQL Server Profiler. Today the answer is Extended Events
(XE) for event capture, Query Store for query history and plans, and DMVs for what is happening right
now. This page shows how to use each one, how to keep Profiler from hurting production when you still
have to use it, and what changes in Azure SQL.

For the fundamentals of the engine, isolation levels and deadlocks, see
[SQL Server Overview](/docs/sql-server/overview).

## Status of SQL Server Profiler and SQL Trace

Microsoft's wording on the SQL Trace and SQL Server Profiler pages:

- "SQL Trace and SQL Server Profiler are deprecated. Use Extended Events instead. This feature will be
  removed in a future version of SQL Server."
- On the Profiler page: "SQL Server Profiler is deprecated and should only be used with Analysis
  Services."

Deprecated means it still works in SQL Server 2022 and 2025, but you should not build anything new on
it. Plan every new trace as an Extended Events session, and treat existing Profiler runbooks as
migration work.

| Platform | SQL Server Profiler / SQL Trace | Extended Events | Query Store |
| --- | --- | --- | --- |
| SQL Server 2019, 2022, 2025 (Database Engine) | Deprecated, still works | Yes, server-scoped sessions | Yes, on by default for new databases since 2022 |
| SQL Server Analysis Services | Profiler is still the supported tool | Yes | Not applicable |
| Azure SQL Database | No | Yes, database-scoped sessions only | Yes, on by default |
| Azure SQL Managed Instance | Yes (features comparison page) | Yes, server-scoped recommended | Yes, on by default |

## If you still have to use Profiler

Sometimes you inherit a runbook or a vendor asks for a `.trc` file. Use Profiler carefully:

- **Never run the Profiler GUI against a busy production server.** The GUI pulls every event across the
  network to your workstation, and on a busy server that overhead can be large. Run it against a test
  server, or use a server-side trace that writes to a file.
- **Start from a template.** Standard (the default), TSQL_Duration (`RPC:Completed` and
  `SQL:BatchCompleted`, grouped by duration), TSQL_Locks (deadlock graph, lock timeouts and
  escalations) and Tuning (input for the Database Engine Tuning Advisor) cover most needs.
- **Filter at the source.** Filter on `DatabaseName`, `Duration` and `ApplicationName`, and exclude
  Profiler itself. A filter applied on the server is cheap; capturing everything and filtering later is
  not.
- **Limit the capture.** Set a stop time and a maximum file size, and stop the trace as soon as you have
  what you need.

A server-side trace with the SQL Trace stored procedures avoids the GUI entirely. This one captures
completed RPCs and batches that take at least one second:

```sql
DECLARE @TraceID int;
DECLARE @On bit = 1;
DECLARE @MaxFileSizeMB bigint = 256;
DECLARE @MinDuration bigint = 1000000; -- Duration is in microseconds, so this is 1 second

-- @options = 2 is TRACE_FILE_ROLLOVER. .trc is appended to the file name automatically.
EXEC sp_trace_create
    @traceid = @TraceID OUTPUT,
    @options = 2,
    @tracefile = N'D:\Traces\SlowQueries',
    @maxfilesize = @MaxFileSizeMB,
    @stoptime = NULL,
    @filecount = 10;

-- Event 10 = RPC:Completed, event 12 = SQL:BatchCompleted
-- Columns: 1 TextData, 10 ApplicationName, 11 LoginName, 12 SPID, 13 Duration,
--          14 StartTime, 18 CPU, 35 DatabaseName
EXEC sp_trace_setevent @TraceID, 10, 1, @On;
EXEC sp_trace_setevent @TraceID, 10, 10, @On;
EXEC sp_trace_setevent @TraceID, 10, 11, @On;
EXEC sp_trace_setevent @TraceID, 10, 12, @On;
EXEC sp_trace_setevent @TraceID, 10, 13, @On;
EXEC sp_trace_setevent @TraceID, 10, 14, @On;
EXEC sp_trace_setevent @TraceID, 10, 18, @On;
EXEC sp_trace_setevent @TraceID, 10, 35, @On;
EXEC sp_trace_setevent @TraceID, 12, 1, @On;
EXEC sp_trace_setevent @TraceID, 12, 10, @On;
EXEC sp_trace_setevent @TraceID, 12, 11, @On;
EXEC sp_trace_setevent @TraceID, 12, 12, @On;
EXEC sp_trace_setevent @TraceID, 12, 13, @On;
EXEC sp_trace_setevent @TraceID, 12, 14, @On;
EXEC sp_trace_setevent @TraceID, 12, 18, @On;
EXEC sp_trace_setevent @TraceID, 12, 35, @On;

-- Duration (13) >= 1 second. Comparison operator 4 is >=, and the value must be bigint.
EXEC sp_trace_setfilter @TraceID, 13, 0, 4, @MinDuration;
-- ApplicationName (10) NOT LIKE (7) Profiler
EXEC sp_trace_setfilter @TraceID, 10, 0, 7, N'%Profiler%';

-- 1 = start
EXEC sp_trace_setstatus @TraceID, 1;

SELECT @TraceID AS TraceID;
```

Read the files, then stop and delete the trace definition:

```sql
SELECT TOP (50)
       StartTime,
       Duration / 1000 AS duration_ms,
       CPU AS cpu_ms,
       DatabaseName,
       ApplicationName,
       LoginName,
       CAST(TextData AS nvarchar(4000)) AS sql_text
FROM sys.fn_trace_gettable(N'D:\Traces\SlowQueries.trc', DEFAULT)
ORDER BY Duration DESC;

-- Find the trace id, then stop (0) and close (2). A trace must be stopped before it is closed.
SELECT id, path, status FROM sys.traces;

EXEC sp_trace_setstatus @traceid = 2, @status = 0;
EXEC sp_trace_setstatus @traceid = 2, @status = 2;
```

Notes:

- The folder must exist and the SQL Server service account needs write access to it.
- Avoid underscores in the trace file name. SQL Trace uses underscores for rollover file numbers.
- `DEFAULT` as the second argument of `sys.fn_trace_gettable` reads all rollover files.
- The trace id `2` above is an example. Use the id returned by `sp_trace_create` or `sys.traces`.

## Extended Events concepts

| Term | Meaning |
| --- | --- |
| Session | A named collection of events, actions, predicates and targets. Created with `CREATE EVENT SESSION`. |
| Event | Something that happened, such as `sql_batch_completed` or `xml_deadlock_report`. Each event has its own fields. |
| Action | Extra data attached to an event, such as `sqlserver.client_app_name` or `sqlserver.sql_text`. Actions cost more than fields. |
| Predicate | The `WHERE` filter, evaluated before the event is collected. This is what keeps XE cheap. |
| Target | Where events go: `event_file`, `ring_buffer`, `histogram`, `event_counter` and others. |

Scope differs by platform:

- SQL Server: sessions are `ON SERVER`.
- Azure SQL Database: sessions are `ON DATABASE`.
- Azure SQL Managed Instance: both are supported, and `ON SERVER` is the recommended choice.

## Capture slow queries

This session captures completed RPCs (stored procedure and parameterized calls from drivers) and ad hoc
batches that take one second or longer. The `duration` field is filtered in the predicate, so short
queries are never collected.

```sql
CREATE EVENT SESSION [slow_queries] ON SERVER
ADD EVENT sqlserver.rpc_completed
(
    ACTION (sqlserver.client_app_name, sqlserver.client_hostname,
            sqlserver.database_name, sqlserver.username)
    WHERE ([duration] >= (1000000))
),
ADD EVENT sqlserver.sql_batch_completed
(
    ACTION (sqlserver.client_app_name, sqlserver.client_hostname,
            sqlserver.database_name, sqlserver.username)
    WHERE ([duration] >= (1000000))
)
ADD TARGET package0.event_file
(
    SET filename = N'slow_queries.xel',
        max_file_size = (100),
        max_rollover_files = (10)
)
WITH (MAX_DISPATCH_LATENCY = 30 SECONDS, STARTUP_STATE = OFF);
GO

ALTER EVENT SESSION [slow_queries] ON SERVER STATE = START;
GO
```

Details that matter:

- `rpc_completed` has a `statement` field and `sql_batch_completed` has a `batch_text` field, so you do
  not need the more expensive `sql_text` action for them.
- `sql_statement_completed` (and `sp_statement_completed` inside procedures) fires once per statement.
  It is much noisier than batch or RPC events. Add it only with a tight predicate, for example on
  `sqlserver.database_name` and `duration`.
- `duration` is in microseconds, the same unit as the SQL Trace `Duration` column. Confirm the unit
  and description on your build with the query below.
- A bare file name writes to the instance's default log folder (`\MSSQL\Log` on Windows,
  `/var/opt/mssql/log` on Linux). Use a full path if you want the files elsewhere.
- `STARTUP_STATE = OFF` means the session does not come back after a restart. Turn it on only for
  sessions you intend to keep running.

Confirm field descriptions from the engine itself:

```sql
SELECT o.name AS event_name,
       c.name AS field_name,
       c.type_name,
       c.description
FROM sys.dm_xe_object_columns AS c
JOIN sys.dm_xe_objects AS o
    ON o.name = c.object_name
   AND o.package_guid = c.object_package_guid
WHERE o.object_type = 'event'
  AND o.name IN (N'rpc_completed', N'sql_batch_completed', N'sql_statement_completed')
  AND c.name IN (N'duration', N'cpu_time');
```

## Read the event_file target

`sys.fn_xe_file_target_read_file(path, mdpath, initial_file_name, initial_offset)` returns one row per
event with the payload in `event_data` as XML text. Local paths can use the `*` wildcard. From SQL
Server 2017 the function also returns `timestamp_utc`.

```sql
WITH events AS
(
    SELECT CAST(event_data AS xml) AS x
    FROM sys.fn_xe_file_target_read_file(N'slow_queries*.xel', NULL, NULL, NULL)
)
SELECT x.value('(event/@timestamp)[1]', 'datetime2(3)') AS event_time_utc,
       x.value('(event/@name)[1]', 'nvarchar(60)') AS event_name,
       x.value('(event/data[@name="duration"]/value)[1]', 'bigint') / 1000 AS duration_ms,
       x.value('(event/data[@name="cpu_time"]/value)[1]', 'bigint') / 1000 AS cpu_ms,
       x.value('(event/data[@name="logical_reads"]/value)[1]', 'bigint') AS logical_reads,
       x.value('(event/action[@name="database_name"]/value)[1]', 'nvarchar(128)') AS database_name,
       x.value('(event/action[@name="client_app_name"]/value)[1]', 'nvarchar(256)') AS client_app_name,
       COALESCE(x.value('(event/data[@name="statement"]/value)[1]', 'nvarchar(max)'),
                x.value('(event/data[@name="batch_text"]/value)[1]', 'nvarchar(max)')) AS sql_text
FROM events
ORDER BY duration_ms DESC;
```

Shredding XML is CPU heavy. For big files, copy them off the server and open them in SSMS (File, Open,
Merge Extended Events Files) or read them on a non-production instance.

## Deadlocks

You usually do not need a new session for deadlocks. The built-in `system_health` session (SQL Server
and Azure SQL Managed Instance) already records `xml_deadlock_report` with the deadlock graph, together
with errors of severity 20 or higher, memory errors, non-yielding schedulers, long latch waits and
`sp_server_diagnostics` output. It writes to both an `event_file` and a `ring_buffer` target.

```sql
SELECT x.value('(event/@timestamp)[1]', 'datetime2(3)') AS event_time_utc,
       x.query('(event/data[@name="xml_report"]/value/deadlock)[1]') AS deadlock_graph
FROM
(
    SELECT CAST(event_data AS xml) AS x
    FROM sys.fn_xe_file_target_read_file(N'system_health*.xel', NULL, NULL, NULL)
    WHERE object_name = N'xml_deadlock_report'
) AS d
ORDER BY event_time_utc DESC;
```

Save the `deadlock_graph` value as a `.xdl` file and open it in SSMS to see the graph.

`system_health` keeps a limited number of small files, so on a busy server old deadlocks roll off. If
you need a longer history, add a dedicated session:

```sql
CREATE EVENT SESSION [deadlocks] ON SERVER
ADD EVENT sqlserver.xml_deadlock_report
ADD TARGET package0.event_file
(
    SET filename = N'deadlocks.xel',
        max_file_size = (50),
        max_rollover_files = (20)
)
WITH (STARTUP_STATE = ON);
GO

ALTER EVENT SESSION [deadlocks] ON SERVER STATE = START;
GO
```

Azure SQL Database has no built-in `system_health` session. Create a database-scoped session with
`xml_deadlock_report` (see the Azure section below).

## Errors

`error_reported` captures errors returned to clients, including errors that the application swallows.
Severity 11 and higher are user and system errors; lower severities are informational messages.

```sql
CREATE EVENT SESSION [errors] ON SERVER
ADD EVENT sqlserver.error_reported
(
    ACTION (sqlserver.client_app_name, sqlserver.client_hostname,
            sqlserver.database_name, sqlserver.username, sqlserver.sql_text)
    WHERE ([severity] >= (11))
)
ADD TARGET package0.event_file
(
    SET filename = N'errors.xel',
        max_file_size = (50),
        max_rollover_files = (5)
)
WITH (STARTUP_STATE = OFF);
GO

ALTER EVENT SESSION [errors] ON SERVER STATE = START;
GO
```

An application that retries a failing statement in a tight loop can produce a lot of events. Watch the
file size during the first minutes, and filter out known noise (for example a specific `error_number`).

## Blocking

To capture long blocking chains, set the `blocked process threshold` (in seconds, 0 disables it, SQL
Server only) and collect `blocked_process_report`:

```sql
EXEC sp_configure 'show advanced options', 1;
RECONFIGURE;
EXEC sp_configure 'blocked process threshold', 10;
RECONFIGURE;
GO

CREATE EVENT SESSION [blocking] ON SERVER
ADD EVENT sqlserver.blocked_process_report
ADD TARGET package0.event_file
(
    SET filename = N'blocking.xel',
        max_file_size = (50),
        max_rollover_files = (5)
)
WITH (STARTUP_STATE = OFF);
GO

ALTER EVENT SESSION [blocking] ON SERVER STATE = START;
GO
```

Each report shows the blocked and the blocking process with their input buffers. A blocking chain that
lasts 60 seconds with a threshold of 10 produces several reports, one per interval. For what is
blocked right now, query `sys.dm_exec_requests` (see [DMVs for right now](#dmvs-for-right-now)).

## event_file or ring_buffer

| | `event_file` | `ring_buffer` |
| --- | --- | --- |
| Storage | `.xel` files on disk, or blobs in Azure Storage | Memory only |
| Survives session stop or restart | Yes | No, data is lost when the session stops |
| When full | Rolls over to a new file, keeps `max_rollover_files` files | Discards the oldest events |
| Read with | `sys.fn_xe_file_target_read_file`, SSMS | `sys.dm_xe_session_targets`, SSMS live data |
| Good for | Anything you want to keep or analyze later | Short checks, small volumes |
| Azure SQL Database and Managed Instance | Azure Storage blob only | Yes |

Other targets: `histogram` counts events grouped by a field or action (for example, which database
produces most errors), and `event_counter` just counts. `pair_matching` and `etw_classic_sync_target`
exist only in SQL Server, not in Azure SQL.

Read a `ring_buffer` target:

```sql
SELECT CAST(t.target_data AS xml) AS ring_buffer_xml
FROM sys.dm_xe_session_targets AS t
JOIN sys.dm_xe_sessions AS s
    ON s.address = t.event_session_address
WHERE s.name = N'system_health'
  AND t.target_name = N'ring_buffer';
```

On Azure SQL Database, use `sys.dm_xe_database_sessions` and `sys.dm_xe_database_session_targets`
instead.

## XEvent Profiler in SSMS

If you liked the instant feedback of Profiler, use the **XEvent Profiler** node in SSMS Object Explorer
(SSMS 17.3 or later). It offers two preconfigured sessions:

- **Standard**: a broad set of events, similar to the Profiler Standard template.
- **T-SQL**: the logged SQL statements.

Double-click a session and SSMS creates it if needed, starts it and opens the Live Data viewer. You can
add columns, filter and group in the viewer, and stop the session from the toolbar. It is built on
Extended Events, so it is far lighter than the Profiler GUI, but a live viewer on a busy server still
costs something: filter it and stop it when you are done. XEvent Profiler is not available for Azure
SQL Database.

## Query Store

Query Store keeps the history of queries, plans and runtime statistics inside each database. It answers
"what changed?" questions that a live trace cannot: which plan did this query use yesterday, and when
did it get slower.

| Platform | Default |
| --- | --- |
| SQL Server 2016, 2017, 2019 | Off. Enable it per database. |
| SQL Server 2022 and 2025 | On (`READ_WRITE`) for new databases. Check databases restored or upgraded from older versions. |
| Azure SQL Database and Managed Instance | On |

Enable and check it:

```sql
ALTER DATABASE AppDb SET QUERY_STORE = ON
(
    OPERATION_MODE = READ_WRITE,
    QUERY_CAPTURE_MODE = AUTO,
    MAX_STORAGE_SIZE_MB = 1024,
    SIZE_BASED_CLEANUP_MODE = AUTO,
    CLEANUP_POLICY = (STALE_QUERY_THRESHOLD_DAYS = 30)
);
GO

USE AppDb;
GO

-- If actual_state_desc is READ_ONLY while desired_state_desc is READ_WRITE, Query Store
-- has stopped collecting (often because it ran out of space). readonly_reason says why.
SELECT actual_state_desc,
       desired_state_desc,
       readonly_reason,
       current_storage_size_mb,
       max_storage_size_mb,
       query_capture_mode_desc
FROM sys.database_query_store_options;
```

Set `QUERY_CAPTURE_MODE = AUTO` explicitly. With `ALL`, every ad hoc query is stored, and an
application that does not parameterize can fill Query Store quickly.

Top queries by total duration in the last 24 hours (`avg_duration` is in microseconds):

```sql
SELECT TOP (20)
       q.query_id,
       p.plan_id,
       OBJECT_NAME(q.object_id) AS object_name,
       SUM(rs.count_executions) AS executions,
       SUM(rs.avg_duration * rs.count_executions) / 1000.0 AS total_duration_ms,
       SUM(rs.avg_cpu_time * rs.count_executions) / 1000.0 AS total_cpu_ms,
       SUM(rs.avg_logical_io_reads * rs.count_executions) AS total_logical_reads,
       qt.query_sql_text
FROM sys.query_store_query AS q
JOIN sys.query_store_query_text AS qt ON qt.query_text_id = q.query_text_id
JOIN sys.query_store_plan AS p ON p.query_id = q.query_id
JOIN sys.query_store_runtime_stats AS rs ON rs.plan_id = p.plan_id
JOIN sys.query_store_runtime_stats_interval AS i
    ON i.runtime_stats_interval_id = rs.runtime_stats_interval_id
WHERE i.start_time >= DATEADD(HOUR, -24, SYSUTCDATETIME())
GROUP BY q.query_id, p.plan_id, q.object_id, qt.query_sql_text
ORDER BY total_duration_ms DESC;
```

### Regressed queries and forced plans

The SSMS Query Store reports (Regressed Queries, Top Resource Consuming Queries, Queries With Forced
Plans) are the fastest way to find a plan regression. When you find a query whose new plan is worse,
force the last good plan:

```sql
-- Force plan 42 for query 7
EXEC sp_query_store_force_plan @query_id = 7, @plan_id = 42;

-- Which plans are forced, and did forcing fail?
SELECT p.query_id,
       p.plan_id,
       p.is_forced_plan,
       p.force_failure_count,
       p.last_force_failure_reason_desc
FROM sys.query_store_plan AS p
WHERE p.is_forced_plan = 1;

-- Remove the forcing when the underlying cause (statistics, index, code) is fixed
EXEC sp_query_store_unforce_plan @query_id = 7, @plan_id = 42;
```

A forced plan is a workaround, not a fix. Forcing can fail later, for example when an index the plan
uses is dropped, so monitor `force_failure_count`.

Automatic tuning can do this for you. `FORCE_LAST_GOOD_PLAN` forces the previous plan when it detects a
plan regression and unforces it if the forced plan is not better:

```sql
ALTER DATABASE AppDb SET AUTOMATIC_TUNING (FORCE_LAST_GOOD_PLAN = ON);

SELECT name, reason, score, state, details
FROM sys.dm_db_tuning_recommendations;
```

## DMVs for right now

DMVs show the current state and cumulative counters since the last restart. They need
`VIEW SERVER STATE` (or `VIEW SERVER PERFORMANCE STATE` in SQL Server 2022 and later) on SQL Server.

What is running now:

```sql
SELECT r.session_id,
       r.status,
       r.command,
       r.blocking_session_id,
       r.wait_type,
       r.wait_time,
       r.cpu_time,
       r.total_elapsed_time,
       r.logical_reads,
       DB_NAME(r.database_id) AS database_name,
       SUBSTRING(t.text, r.statement_start_offset / 2 + 1,
           (CASE WHEN r.statement_end_offset = -1 THEN DATALENGTH(t.text)
                 ELSE r.statement_end_offset END - r.statement_start_offset) / 2 + 1) AS statement_text
FROM sys.dm_exec_requests AS r
CROSS APPLY sys.dm_exec_sql_text(r.sql_handle) AS t
WHERE r.session_id <> @@SPID
ORDER BY r.total_elapsed_time DESC;
```

Top cached queries by CPU (`total_worker_time` and `total_elapsed_time` are in microseconds). The plan
cache only holds what is cached now, so a restart, a memory pressure event or `RECOMPILE` hides queries:

```sql
SELECT TOP (20)
       qs.execution_count,
       qs.total_worker_time / 1000 AS total_cpu_ms,
       qs.total_elapsed_time / 1000 AS total_elapsed_ms,
       qs.total_logical_reads,
       qs.total_worker_time / qs.execution_count / 1000 AS avg_cpu_ms,
       SUBSTRING(t.text, qs.statement_start_offset / 2 + 1,
           (CASE WHEN qs.statement_end_offset = -1 THEN DATALENGTH(t.text)
                 ELSE qs.statement_end_offset END - qs.statement_start_offset) / 2 + 1) AS statement_text
FROM sys.dm_exec_query_stats AS qs
CROSS APPLY sys.dm_exec_sql_text(qs.sql_handle) AS t
ORDER BY qs.total_worker_time DESC;
```

Wait statistics tell you what the instance spends its time waiting on. They are cumulative since the
last restart (or the last manual clear), so take two snapshots and compare them:

```sql
SELECT TOP (15)
       wait_type,
       waiting_tasks_count,
       wait_time_ms,
       signal_wait_time_ms
FROM sys.dm_os_wait_stats
WHERE wait_type NOT IN (N'SLEEP_TASK', N'LAZYWRITER_SLEEP', N'BROKER_TASK_STOP',
                        N'XE_TIMER_EVENT', N'XE_DISPATCHER_WAIT', N'REQUEST_FOR_DEADLOCK_SEARCH',
                        N'SQLTRACE_INCREMENTAL_FLUSH_SLEEP', N'CHECKPOINT_QUEUE', N'WAITFOR')
ORDER BY wait_time_ms DESC;

-- Resets the counters for the whole instance. Coordinate with whoever else monitors the server.
DBCC SQLPERF ('sys.dm_os_wait_stats', CLEAR);
```

The exclusion list above is a short example of benign waits, not a complete list. In Azure SQL
Database, use `sys.dm_db_wait_stats` for waits in the current database.

## Azure SQL Database and Managed Instance

| | SQL Server | Azure SQL Managed Instance | Azure SQL Database |
| --- | --- | --- | --- |
| SQL Server Profiler | Deprecated | Yes | No |
| XE session scope | `ON SERVER` | `ON SERVER` (recommended) or `ON DATABASE` | `ON DATABASE` |
| `event_file` location | Local disk or Azure Storage | Azure Storage only | Azure Storage only |
| Credential for storage | Server credential | Server credential (`CREATE CREDENTIAL` in `master`) | Database scoped credential |
| `system_health` session | Yes | Yes | No |
| XEvent Profiler in SSMS | Yes | Yes | No |
| Session DMVs | `sys.dm_xe_sessions` | `sys.dm_xe_sessions` | `sys.dm_xe_database_sessions` |

In Azure, `event_file` writes to a blob container. The credential name must be the container URL. Use a
managed identity where you can, so there is no secret to rotate. The examples use a placeholder storage
account `contososqlxe` and container `xe`; keep the storage account in the same Azure region as the
database (for example `southeastasia`). The identity needs a data role on the container (for example
Storage Blob Data Contributor) to write blobs.

Azure SQL Database, managed identity:

```sql
-- Run in the user database, not in master
IF NOT EXISTS (SELECT 1 FROM sys.symmetric_keys WHERE name = '##MS_DatabaseMasterKey##')
    CREATE MASTER KEY;
GO

CREATE DATABASE SCOPED CREDENTIAL [https://contososqlxe.blob.core.windows.net/xe]
    WITH IDENTITY = 'MANAGED IDENTITY';
GO

CREATE EVENT SESSION [slow_queries] ON DATABASE
ADD EVENT sqlserver.rpc_completed
(
    ACTION (sqlserver.client_app_name, sqlserver.username)
    WHERE ([duration] >= (1000000))
),
ADD EVENT sqlserver.sql_batch_completed
(
    ACTION (sqlserver.client_app_name, sqlserver.username)
    WHERE ([duration] >= (1000000))
),
ADD EVENT sqlserver.xml_deadlock_report
ADD TARGET package0.event_file
(
    SET filename = N'https://contososqlxe.blob.core.windows.net/xe/slow_queries.xel',
        max_file_size = (50),
        max_rollover_files = (10)
);
GO

ALTER EVENT SESSION [slow_queries] ON DATABASE STATE = START;
GO
```

If you must use a SAS token instead, create the credential like this. The SAS token is a secret: never
commit it, and give it only the permissions and expiry the session needs.

```sql
CREATE DATABASE SCOPED CREDENTIAL [https://contososqlxe.blob.core.windows.net/xe]
    WITH IDENTITY = 'SHARED ACCESS SIGNATURE',
         SECRET = '<sas-token>';
```

Azure SQL Managed Instance, server scope:

```sql
USE master;
GO

CREATE CREDENTIAL [https://contososqlxe.blob.core.windows.net/xe]
    WITH IDENTITY = 'MANAGED IDENTITY';
GO

CREATE EVENT SESSION [slow_queries] ON SERVER
ADD EVENT sqlserver.rpc_completed
(
    ACTION (sqlserver.client_app_name, sqlserver.database_name, sqlserver.username)
    WHERE ([duration] >= (1000000))
)
ADD TARGET package0.event_file
(
    SET filename = N'https://contososqlxe.blob.core.windows.net/xe/slow_queries.xel'
);
GO

ALTER EVENT SESSION [slow_queries] ON SERVER STATE = START;
GO
```

Read blobs with the same function. For Azure Storage, the first argument is a URL prefix, and wildcards
are not supported:

```sql
SELECT CAST(event_data AS xml) AS x
FROM sys.fn_xe_file_target_read_file(
    N'https://contososqlxe.blob.core.windows.net/xe/slow_queries',
    NULL, NULL, NULL);
```

For Azure SQL Database and Managed Instance setup with infrastructure as code, see
[Azure SQL](/docs/cloud/azure/azure-sql) and
[Azure SQL Managed Instance](/docs/cloud/azure/azure-sql-managed-instance).

## Profiler event to Extended Events mapping

| SQL Trace / Profiler event class | Extended Events event |
| --- | --- |
| `SQL:BatchStarting` | `sqlserver.sql_batch_starting` |
| `SQL:BatchCompleted` | `sqlserver.sql_batch_completed` |
| `RPC:Completed` | `sqlserver.rpc_completed` |
| `SQL:StmtCompleted` | `sqlserver.sql_statement_completed` |
| `SP:StmtCompleted` | `sqlserver.sp_statement_completed` |
| `Deadlock graph` | `sqlserver.xml_deadlock_report` |
| `Blocked process report` | `sqlserver.blocked_process_report` |
| `Attention` | `sqlserver.attention` |
| `User Error Message`, `Exception` | `sqlserver.error_reported` |
| `Lock:Timeout` | `sqlserver.lock_timeout` |
| `Lock:Escalation` | `sqlserver.lock_escalation` |
| `UserConfigurable:0` to `UserConfigurable:9` | `sqlserver.user_event` |
| `Showplan XML Statistics Profile` | `sqlserver.query_post_execution_showplan` (unverified, and very expensive) |

The engine has the authoritative mapping. This query, from the Microsoft Learn page on Extended Events
equivalents, lists every event class with its XE event, the trace columns and the matching actions:

```sql
SELECT DISTINCT
       tb.trace_event_id,
       te.name AS 'Event Class',
       em.package_name AS 'Package',
       em.xe_event_name AS 'XEvent Name',
       tb.trace_column_id,
       tc.name AS 'SQL Trace Column',
       am.xe_action_name AS 'Extended Events action'
FROM sys.trace_events AS te
LEFT JOIN sys.trace_xe_event_map AS em ON te.trace_event_id = em.trace_event_id
LEFT JOIN sys.trace_event_bindings AS tb ON em.trace_event_id = tb.trace_event_id
LEFT JOIN sys.trace_columns AS tc ON tb.trace_column_id = tc.trace_column_id
LEFT JOIN sys.trace_xe_action_map AS am ON tc.trace_column_id = am.trace_column_id
ORDER BY te.name, tc.name;
```

A `NULL` action means the trace column is an event field in XE, not an action. To convert an existing
trace script, follow the Microsoft Learn procedure in the references: list the event classes and
columns in the trace, look up each one with this query, then write the `CREATE EVENT SESSION`.

## References

- [SQL Server Profiler](https://learn.microsoft.com/en-us/sql/tools/sql-server-profiler/sql-server-profiler)
- [SQL Server Profiler templates](https://learn.microsoft.com/en-us/sql/tools/sql-server-profiler/sql-server-profiler-templates)
- [SQL Trace](https://learn.microsoft.com/en-us/sql/relational-databases/sql-trace/sql-trace)
- [Deprecated Database Engine features in SQL Server 2025](https://learn.microsoft.com/en-us/sql/database-engine/deprecated-database-engine-features-in-sql-server-2025)
- [Create a trace (Transact-SQL)](https://learn.microsoft.com/en-us/sql/relational-databases/sql-trace/create-a-trace-transact-sql)
- [sp_trace_create (Transact-SQL)](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-trace-create-transact-sql)
- [sp_trace_setevent (Transact-SQL)](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-trace-setevent-transact-sql)
- [sp_trace_setfilter (Transact-SQL)](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-trace-setfilter-transact-sql)
- [sp_trace_setstatus (Transact-SQL)](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-trace-setstatus-transact-sql)
- [sys.fn_trace_gettable (Transact-SQL)](https://learn.microsoft.com/en-us/sql/relational-databases/system-functions/sys-fn-trace-gettable-transact-sql)
- [Extended Events overview](https://learn.microsoft.com/en-us/sql/relational-databases/extended-events/extended-events)
- [Quickstart: Extended Events](https://learn.microsoft.com/en-us/sql/relational-databases/extended-events/quick-start-extended-events-in-sql-server)
- [CREATE EVENT SESSION (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/statements/create-event-session-transact-sql)
- [Extended Events targets](https://learn.microsoft.com/en-us/sql/relational-databases/extended-events/targets-for-extended-events-in-sql-server)
- [sys.fn_xe_file_target_read_file (Transact-SQL)](https://learn.microsoft.com/en-us/sql/relational-databases/system-functions/sys-fn-xe-file-target-read-file-transact-sql)
- [Use the system_health session](https://learn.microsoft.com/en-us/sql/relational-databases/extended-events/use-the-system-health-session)
- [Deadlocks guide](https://learn.microsoft.com/en-us/sql/relational-databases/sql-server-deadlocks-guide)
- [blocked process threshold (server configuration option)](https://learn.microsoft.com/en-us/sql/database-engine/configure-windows/blocked-process-threshold-server-configuration-option)
- [Understand and resolve blocking problems](https://learn.microsoft.com/en-us/troubleshoot/sql/database-engine/performance/understand-resolve-blocking)
- [Use the SSMS XEvent Profiler](https://learn.microsoft.com/en-us/sql/relational-databases/extended-events/use-the-ssms-xe-profiler)
- [Monitor performance by using the Query Store](https://learn.microsoft.com/en-us/sql/relational-databases/performance/monitoring-performance-by-using-the-query-store)
- [Best practices for monitoring workloads with Query Store](https://learn.microsoft.com/en-us/sql/relational-databases/performance/best-practice-with-the-query-store)
- [sys.database_query_store_options (Transact-SQL)](https://learn.microsoft.com/en-us/sql/relational-databases/system-catalog-views/sys-database-query-store-options-transact-sql)
- [sys.query_store_runtime_stats (Transact-SQL)](https://learn.microsoft.com/en-us/sql/relational-databases/system-catalog-views/sys-query-store-runtime-stats-transact-sql)
- [sp_query_store_force_plan (Transact-SQL)](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-query-store-force-plan-transact-sql)
- [sp_query_store_unforce_plan (Transact-SQL)](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-query-store-unforce-plan-transact-sql)
- [Automatic tuning](https://learn.microsoft.com/en-us/sql/relational-databases/automatic-tuning/automatic-tuning)
- [sys.dm_db_tuning_recommendations (Transact-SQL)](https://learn.microsoft.com/en-us/sql/relational-databases/system-dynamic-management-views/sys-dm-db-tuning-recommendations-transact-sql)
- [sys.dm_exec_requests (Transact-SQL)](https://learn.microsoft.com/en-us/sql/relational-databases/system-dynamic-management-views/sys-dm-exec-requests-transact-sql)
- [sys.dm_exec_query_stats (Transact-SQL)](https://learn.microsoft.com/en-us/sql/relational-databases/system-dynamic-management-views/sys-dm-exec-query-stats-transact-sql)
- [sys.dm_os_wait_stats (Transact-SQL)](https://learn.microsoft.com/en-us/sql/relational-databases/system-dynamic-management-views/sys-dm-os-wait-stats-transact-sql)
- [sys.dm_db_wait_stats (Azure SQL Database)](https://learn.microsoft.com/en-us/sql/relational-databases/system-dynamic-management-views/sys-dm-db-wait-stats-azure-sql-database)
- [Extended Events in Azure SQL Database and Azure SQL Managed Instance](https://learn.microsoft.com/en-us/azure/azure-sql/database/xevent-db-diff-from-svr)
- [Create an event session with an event_file target in Azure Storage](https://learn.microsoft.com/en-us/azure/azure-sql/database/xevent-code-event-file)
- [Features comparison: Azure SQL Database and Azure SQL Managed Instance](https://learn.microsoft.com/en-us/azure/azure-sql/database/features-comparison)
- [View the Extended Events equivalents to SQL Trace event classes](https://learn.microsoft.com/en-us/sql/relational-databases/extended-events/view-the-extended-events-equivalents-to-sql-trace-event-classes)
- [Convert an existing SQL Trace script to an Extended Events session](https://learn.microsoft.com/en-us/sql/relational-databases/extended-events/convert-an-existing-sql-trace-script-to-an-extended-events-session)
