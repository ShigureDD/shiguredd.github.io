---
sidebar_position: 2
description: "安全地追蹤 SQL Server 工作負載：SQL Server Profiler 與 SQL Trace 的棄用狀態、用於慢查詢、死結、錯誤及阻擋的 Extended Events 工作階段、Query Store、主要 DMV，以及 Azure SQL Database 與 Managed Instance 的差異。"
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

# SQL Server Profiler、Extended Events 與 Query Store

當應用程式團隊說「資料庫很慢」時，第一件事是看清楚 SQL Server 實際在執行甚麼。多年來答案是 SQL
Server Profiler。今天的答案是：用 Extended Events（XE）擷取事件，用 Query Store 查看查詢歷史及執行
計劃，用 DMV 查看此刻正在發生的事。這一頁說明每種工具的用法、在仍然要用 Profiler 時如何避免拖垮正式
環境，以及 Azure SQL 有甚麼不同。

引擎基礎、隔離等級及死結，請參閱 [SQL Server 概覽](/docs/sql-server/overview)。

## SQL Server Profiler 與 SQL Trace 的狀態

Microsoft 在 SQL Trace 及 SQL Server Profiler 頁面上的原文：

- "SQL Trace and SQL Server Profiler are deprecated. Use Extended Events instead. This feature will be
  removed in a future version of SQL Server."
- Profiler 頁面上："SQL Server Profiler is deprecated and should only be used with Analysis
  Services."

棄用代表它在 SQL Server 2022 及 2025 仍然可用，但你不應再以它建立任何新東西。所有新的追蹤都應規劃為
Extended Events 工作階段，現有的 Profiler 操作手冊則應視為遷移工作。

| 平台 | SQL Server Profiler / SQL Trace | Extended Events | Query Store |
| --- | --- | --- | --- |
| SQL Server 2019、2022、2025（Database Engine） | 已棄用，仍可使用 | 有，伺服器範圍工作階段 | 有，自 2022 起新資料庫預設啟用 |
| SQL Server Analysis Services | Profiler 仍是支援的工具 | 有 | 不適用 |
| Azure SQL Database | 沒有 | 有，只限資料庫範圍工作階段 | 有，預設啟用 |
| Azure SQL Managed Instance | 有（功能比較頁面） | 有，建議使用伺服器範圍 | 有，預設啟用 |

## 如果你仍然要用 Profiler

有時你會繼承一份操作手冊，或供應商要求一個 `.trc` 檔案。使用 Profiler 時要小心：

- **永遠不要對繁忙的正式伺服器執行 Profiler GUI。** GUI 會把每個事件經網絡拉到你的工作站，在繁忙的
  伺服器上這個開銷可以很大。請對測試伺服器執行，或使用寫入檔案的伺服器端追蹤。
- **由範本開始。** Standard（預設）、TSQL_Duration（`RPC:Completed` 及 `SQL:BatchCompleted`，按
  持續時間分組）、TSQL_Locks（死結圖、鎖定逾時及擴大）及 Tuning（Database Engine Tuning Advisor 的
  輸入）已涵蓋大部分需要。
- **在來源篩選。** 按 `DatabaseName`、`Duration` 及 `ApplicationName` 篩選，並排除 Profiler 本身。
  在伺服器上套用的篩選成本很低；先擷取所有事件再篩選則不然。
- **限制擷取量。** 設定停止時間及檔案大小上限，取得所需資料後立即停止追蹤。

使用 SQL Trace 預存程序的伺服器端追蹤可以完全避開 GUI。以下追蹤擷取耗時至少一秒的已完成 RPC 及
批次：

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

讀取檔案，然後停止並刪除追蹤定義：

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

備註：

- 資料夾必須存在，而 SQL Server 服務帳戶需要該資料夾的寫入權限。
- 追蹤檔案名稱避免使用底線。SQL Trace 以底線表示換檔的檔案編號。
- `sys.fn_trace_gettable` 第二個引數使用 `DEFAULT` 會讀取所有換檔檔案。
- 上面的追蹤 id `2` 只是例子。請使用 `sp_trace_create` 或 `sys.traces` 回傳的 id。

## Extended Events 概念

| 術語 | 意思 |
| --- | --- |
| Session | 事件、動作、述詞及目標的具名集合。以 `CREATE EVENT SESSION` 建立。 |
| Event | 發生了的事，例如 `sql_batch_completed` 或 `xml_deadlock_report`。每個事件有自己的欄位。 |
| Action | 附加在事件上的額外資料，例如 `sqlserver.client_app_name` 或 `sqlserver.sql_text`。動作的成本比欄位高。 |
| Predicate | `WHERE` 篩選，在收集事件之前評估。這是 XE 成本低的原因。 |
| Target | 事件的去向：`event_file`、`ring_buffer`、`histogram`、`event_counter` 等。 |

範圍因平台而異：

- SQL Server：工作階段為 `ON SERVER`。
- Azure SQL Database：工作階段為 `ON DATABASE`。
- Azure SQL Managed Instance：兩者都支援，建議使用 `ON SERVER`。

## 擷取慢查詢

這個工作階段擷取耗時一秒或以上的已完成 RPC（來自 driver 的預存程序及參數化呼叫）及特定批次。
`duration` 欄位在述詞中篩選，所以短查詢永遠不會被收集。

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

重要細節：

- `rpc_completed` 有 `statement` 欄位，`sql_batch_completed` 有 `batch_text` 欄位，所以這兩個事件
  不需要成本較高的 `sql_text` 動作。
- `sql_statement_completed`（以及程序內的 `sp_statement_completed`）每個陳述式觸發一次，比批次或 RPC
  事件嘈雜得多。只在有嚴格述詞時才加入，例如以 `sqlserver.database_name` 及 `duration` 篩選。
- `duration` 的單位是微秒，與 SQL Trace 的 `Duration` 欄位相同。可用以下查詢在你的版本上確認單位及
  描述。
- 只寫檔案名稱會寫入執行個體的預設日誌資料夾（Windows 上為 `\MSSQL\Log`，Linux 上為
  `/var/opt/mssql/log`）。若要放在其他位置，請使用完整路徑。
- `STARTUP_STATE = OFF` 代表工作階段在重新啟動後不會自動恢復。只為打算持續執行的工作階段開啟它。

從引擎本身確認欄位說明：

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

## 讀取 event_file 目標

`sys.fn_xe_file_target_read_file(path, mdpath, initial_file_name, initial_offset)` 每個事件回傳一列，
內容以 XML 文字形式放在 `event_data`。本機路徑可使用 `*` 萬用字元。自 SQL Server 2017 起，此函數亦
回傳 `timestamp_utc`。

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

拆解 XML 很耗 CPU。大型檔案請複製離開伺服器，在 SSMS 開啟（File、Open、Merge Extended Events
Files），或在非正式環境的執行個體上讀取。

## 死結

死結通常毋須新的工作階段。內建的 `system_health` 工作階段（SQL Server 及 Azure SQL Managed Instance）
已經記錄包含死結圖的 `xml_deadlock_report`，同時記錄嚴重性 20 或以上的錯誤、記憶體錯誤、
non-yielding schedulers、長時間 latch 等待及 `sp_server_diagnostics` 輸出。它同時寫入 `event_file`
及 `ring_buffer` 目標。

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

把 `deadlock_graph` 的值另存為 `.xdl` 檔案，再在 SSMS 開啟即可看到死結圖。

`system_health` 只保留有限數量的小檔案，所以在繁忙的伺服器上舊的死結會被換走。如需較長的歷史，
加入專用工作階段：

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

Azure SQL Database 沒有內建的 `system_health` 工作階段。請建立包含 `xml_deadlock_report` 的資料庫
範圍工作階段（見下面的 Azure 章節）。

## 錯誤

`error_reported` 擷取回傳給用戶端的錯誤，包括被應用程式吞掉的錯誤。嚴重性 11 及以上是使用者及系統
錯誤；較低的嚴重性是資訊訊息。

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

在緊密迴圈中重試失敗陳述式的應用程式可以產生大量事件。頭幾分鐘請留意檔案大小，並篩走已知的雜訊
（例如特定的 `error_number`）。

## 阻擋

要擷取長時間的阻擋鏈，設定 `blocked process threshold`（單位為秒，0 代表停用，只限 SQL Server）並
收集 `blocked_process_report`：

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

每份報告會顯示被阻擋及阻擋中的處理程序及其輸入緩衝區。在閾值為 10 的情況下，持續 60 秒的阻擋鏈會
產生多份報告，每個間隔一份。要查看此刻被阻擋的情況，請查詢 `sys.dm_exec_requests`（見
[即時狀態的 DMV](#dmvs-for-right-now)）。

## event_file 還是 ring_buffer

| | `event_file` | `ring_buffer` |
| --- | --- | --- |
| 儲存 | 磁碟上的 `.xel` 檔案，或 Azure Storage 中的 blob | 只在記憶體 |
| 工作階段停止或重新啟動後保留 | 會 | 不會，工作階段停止時資料會遺失 |
| 滿了的時候 | 換到新檔案，保留 `max_rollover_files` 個檔案 | 捨棄最舊的事件 |
| 讀取方式 | `sys.fn_xe_file_target_read_file`、SSMS | `sys.dm_xe_session_targets`、SSMS 即時資料 |
| 適合 | 任何你想保留或稍後分析的資料 | 短時間檢查、少量資料 |
| Azure SQL Database 及 Managed Instance | 只限 Azure Storage blob | 有 |

其他目標：`histogram` 按欄位或動作分組計算事件（例如哪個資料庫產生最多錯誤），`event_counter` 只
計數。`pair_matching` 及 `etw_classic_sync_target` 只存在於 SQL Server，Azure SQL 沒有。

讀取 `ring_buffer` 目標：

```sql
SELECT CAST(t.target_data AS xml) AS ring_buffer_xml
FROM sys.dm_xe_session_targets AS t
JOIN sys.dm_xe_sessions AS s
    ON s.address = t.event_session_address
WHERE s.name = N'system_health'
  AND t.target_name = N'ring_buffer';
```

在 Azure SQL Database，請改用 `sys.dm_xe_database_sessions` 及 `sys.dm_xe_database_session_targets`。

## SSMS 中的 XEvent Profiler

如果你喜歡 Profiler 的即時回饋，請使用 SSMS Object Explorer 中的 **XEvent Profiler** 節點（SSMS 17.3
或之後）。它提供兩個預先設定的工作階段：

- **Standard**：範圍較廣的一組事件，類似 Profiler 的 Standard 範本。
- **T-SQL**：記錄的 SQL 陳述式。

按兩下工作階段，SSMS 會在需要時建立並啟動它，然後開啟 Live Data 檢視器。你可以在檢視器中加入欄位、
篩選及分組，並從工具列停止工作階段。它建基於 Extended Events，所以比 Profiler GUI 輕得多，但在繁忙
伺服器上開著即時檢視器仍然有成本：請加上篩選，用完即停。Azure SQL Database 不提供 XEvent Profiler。

## Query Store

Query Store 在每個資料庫內保存查詢、執行計劃及執行階段統計的歷史。它能回答即時追蹤無法回答的「改變了
甚麼？」問題：這個查詢昨天用哪個計劃，何時開始變慢。

| 平台 | 預設 |
| --- | --- |
| SQL Server 2016、2017、2019 | 關閉。逐個資料庫啟用。 |
| SQL Server 2022 及 2025 | 新資料庫啟用（`READ_WRITE`）。請檢查由舊版本還原或升級的資料庫。 |
| Azure SQL Database 及 Managed Instance | 啟用 |

啟用並檢查：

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

請明確設定 `QUERY_CAPTURE_MODE = AUTO`。使用 `ALL` 時每個特定查詢都會被儲存，沒有參數化的應用程式
可以很快填滿 Query Store。

過去 24 小時按總持續時間排列的熱門查詢（`avg_duration` 的單位是微秒）：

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

### 效能退化的查詢與強制計劃

SSMS 的 Query Store 報告（Regressed Queries、Top Resource Consuming Queries、Queries With Forced
Plans）是找出計劃退化最快的方法。當你發現某個查詢的新計劃更差時，強制使用上一個好的計劃：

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

強制計劃是權宜之計，不是修正。強制之後仍可能失敗，例如計劃使用的索引被刪除，所以請監察
`force_failure_count`。

自動調整可以替你做這件事。`FORCE_LAST_GOOD_PLAN` 在偵測到計劃退化時強制使用之前的計劃，如果強制的
計劃沒有更好就會取消強制：

```sql
ALTER DATABASE AppDb SET AUTOMATIC_TUNING (FORCE_LAST_GOOD_PLAN = ON);

SELECT name, reason, score, state, details
FROM sys.dm_db_tuning_recommendations;
```

## 即時狀態的 DMV {#dmvs-for-right-now}

DMV 顯示目前狀態，以及自上次重新啟動以來的累計計數器。在 SQL Server 上需要 `VIEW SERVER STATE`
（SQL Server 2022 及之後為 `VIEW SERVER PERFORMANCE STATE`）。

目前正在執行甚麼：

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

按 CPU 排列的熱門快取查詢（`total_worker_time` 及 `total_elapsed_time` 的單位是微秒）。計劃快取只
保存目前已快取的內容，所以重新啟動、記憶體壓力或 `RECOMPILE` 都會令查詢消失：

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

等候統計告訴你執行個體把時間花在等待甚麼。它們自上次重新啟動（或上次手動清除）起累計，所以請取兩次
快照再比較：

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

上面的排除清單只是良性等候的簡短例子，並非完整清單。在 Azure SQL Database，請使用
`sys.dm_db_wait_stats` 查看目前資料庫的等候。

## Azure SQL Database 與 Managed Instance

| | SQL Server | Azure SQL Managed Instance | Azure SQL Database |
| --- | --- | --- | --- |
| SQL Server Profiler | 已棄用 | 有 | 沒有 |
| XE 工作階段範圍 | `ON SERVER` | `ON SERVER`（建議）或 `ON DATABASE` | `ON DATABASE` |
| `event_file` 位置 | 本機磁碟或 Azure Storage | 只限 Azure Storage | 只限 Azure Storage |
| 儲存體認證 | 伺服器認證 | 伺服器認證（在 `master` 執行 `CREATE CREDENTIAL`） | Database scoped credential |
| `system_health` 工作階段 | 有 | 有 | 沒有 |
| SSMS 中的 XEvent Profiler | 有 | 有 | 沒有 |
| 工作階段 DMV | `sys.dm_xe_sessions` | `sys.dm_xe_sessions` | `sys.dm_xe_database_sessions` |

在 Azure，`event_file` 寫入 blob 容器。認證名稱必須是容器 URL。盡可能使用受控識別，這樣就沒有需要
輪換的密鑰。例子使用佔位儲存體帳戶 `contososqlxe` 及容器 `xe`；請把儲存體帳戶放在與資料庫相同的
Azure 區域（例如 `southeastasia`）。該識別需要容器的資料角色（例如 Storage Blob Data Contributor）
才能寫入 blob。

Azure SQL Database，受控識別：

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

如果一定要改用 SAS token，請這樣建立認證。SAS token 是機密：永遠不要提交，並只給予工作階段所需的
權限及到期時間。

```sql
CREATE DATABASE SCOPED CREDENTIAL [https://contososqlxe.blob.core.windows.net/xe]
    WITH IDENTITY = 'SHARED ACCESS SIGNATURE',
         SECRET = '<sas-token>';
```

Azure SQL Managed Instance，伺服器範圍：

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

用同一個函數讀取 blob。對於 Azure Storage，第一個引數是 URL 前綴，並且不支援萬用字元：

```sql
SELECT CAST(event_data AS xml) AS x
FROM sys.fn_xe_file_target_read_file(
    N'https://contososqlxe.blob.core.windows.net/xe/slow_queries',
    NULL, NULL, NULL);
```

以基礎架構即代碼設定 Azure SQL Database 及 Managed Instance，請參閱
[Azure SQL](/docs/cloud/azure/azure-sql) 及
[Azure SQL Managed Instance](/docs/cloud/azure/azure-sql-managed-instance)。

## Profiler 事件與 Extended Events 對照

| SQL Trace / Profiler 事件類別 | Extended Events 事件 |
| --- | --- |
| `SQL:BatchStarting` | `sqlserver.sql_batch_starting` |
| `SQL:BatchCompleted` | `sqlserver.sql_batch_completed` |
| `RPC:Completed` | `sqlserver.rpc_completed` |
| `SQL:StmtCompleted` | `sqlserver.sql_statement_completed` |
| `SP:StmtCompleted` | `sqlserver.sp_statement_completed` |
| `Deadlock graph` | `sqlserver.xml_deadlock_report` |
| `Blocked process report` | `sqlserver.blocked_process_report` |
| `Attention` | `sqlserver.attention` |
| `User Error Message`、`Exception` | `sqlserver.error_reported` |
| `Lock:Timeout` | `sqlserver.lock_timeout` |
| `Lock:Escalation` | `sqlserver.lock_escalation` |
| `UserConfigurable:0` 至 `UserConfigurable:9` | `sqlserver.user_event` |
| `Showplan XML Statistics Profile` | `sqlserver.query_post_execution_showplan`（未經核實，而且成本非常高） |

權威的對照在引擎內。以下查詢來自 Microsoft Learn 關於 Extended Events 對應項目的頁面，列出每個事件
類別及其 XE 事件、追蹤欄位及對應的動作：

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

動作為 `NULL` 代表該追蹤欄位在 XE 中是事件欄位，而不是動作。要轉換現有的追蹤指令碼，請按照參考資料中
Microsoft Learn 的步驟：列出追蹤中的事件類別及欄位，用這個查詢逐一查找，然後撰寫
`CREATE EVENT SESSION`。

## 參考資料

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
