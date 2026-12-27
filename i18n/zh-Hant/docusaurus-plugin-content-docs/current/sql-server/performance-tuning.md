---
sidebar_position: 7
description: "實用的 SQL Server 效能調校方法。先建立基準，再閱讀等待統計資料、找出高成本查詢、閱讀執行計劃、處理索引與參數探查問題、檢查伺服器及資料庫設定，並了解 Azure SQL Database 與 Managed Instance 容許修改哪些設定。"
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

# SQL Server 效能調校

效能調校若從某個聽說過的設定開始，通常會走錯方向。從量測開始，才會走對方向。這一頁是我在 SQL Server
2019、2022 及 2025 上使用的方法，以及在 Azure SQL Database 與 Azure SQL Managed Instance 上需要留意的差異。

擷取工作負載的工具（Extended Events、Query Store 設定、主要 DMV）已在
[SQL Server Profiler、Extended Events 與 Query Store](/docs/sql-server/sql-profiler) 介紹。引擎基礎、索引原則
及隔離等級請參閱 [SQL Server 概覽](/docs/sql-server/overview)。碎片及統計資料的維護請參閱
[索引與統計資料維護](/docs/sql-server/index-statistics-maintenance)。

## 調校方法 {#a-tuning-method}

1. **建立基準。** 在修改任何東西之前，先記錄正常狀態。在一個完整的業務週期內擷取 CPU、等待、主要查詢及其
   執行時間。Query Store 可為每個資料庫提供大部分資料。
2. **找出瓶頸。** 等待統計資料顯示執行個體在等待甚麼。CPU、I/O、鎖定、記憶體授與及記錄寫入各自指向不同的
   修正方向。
3. **修正最重的查詢。** 通常一兩個查詢造成大部分負載。閱讀它們的執行計劃並修正成因。成因往往是索引、非
   SARGable 述詞、過時的統計資料或不理想的快取計劃。
4. **重新量測。** 與基準比較。只有數字改善時才保留修改。然後回到第 2 步。

一次只改一樣東西。同時做兩項修改，便無法分辨哪一項有效。

```mermaid
flowchart LR
    A["Baseline (Query Store, waits, CPU)"] --> B["Find the bottleneck (wait statistics)"]
    B --> C["Find the top queries"]
    C --> D["Read the plan and fix one thing"]
    D --> E["Re-measure against the baseline"]
    E --> B
```

## 等待統計資料 {#wait-statistics}

每當工作者無法執行，SQL Server 都會記錄原因。`sys.dm_os_wait_stats` 保存自上次重新啟動或上次手動清除以來，
每種等待類型的累計數字。它適用於 SQL Server、Azure SQL Database 及 Azure SQL Managed Instance。在 SQL Server
及 Managed Instance 上需要 `VIEW SERVER STATE` 權限，SQL Server 2022 及以後版本亦可使用
`VIEW SERVER PERFORMANCE STATE`。

許多等待類型屬於按設計休眠的背景工作。請將它們排除，否則它們會佔據整個清單：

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

`signal_s` 是資源已可用之後等待 CPU 的時間。若所有等待中訊號等待的比例偏高，表示 CPU 有壓力。

自數星期前重新啟動以來的累計數字，會掩蓋今天發生的事。請在變慢的時段前後各取一次快照並比較。結果同樣要套用
上述排除清單：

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

常見等待通常代表的意思：

| 等待類型 | 含義 | 檢查方向 |
| --- | --- | --- |
| `PAGEIOLATCH_SH`、`PAGEIOLATCH_EX` | 等待一個正在進行 I/O 要求的緩衝區閂鎖，通常是從磁碟讀取頁面 | 讀取過多的掃描、缺少的索引、記憶體大小、磁碟延遲 |
| `CXPACKET`、`CXCONSUMER` | 平行查詢的交換。`CXCONSUMER` 是取用端，屬正常現象 | 分佈不均的平行計劃，先檢查查詢及其索引，再檢查平行處理成本臨界值及 MAXDOP |
| `LCK_M_S`、`LCK_M_X` 及其他 `LCK_M_*` | 等待取得另一個工作階段持有的鎖定 | 阻擋、長時間交易、鎖定過多資料列的掃描 |
| `WRITELOG` | 等待記錄排清完成，通常發生在認可時 | 記錄磁碟延遲、可以合併的大量細小交易 |
| `SOS_SCHEDULER_YIELD` | 工作用完 CPU 時間配量後讓出排程器 | 耗用大量 CPU 的查詢、掃描、計劃效能退化 |
| `RESOURCE_SEMAPHORE` | 等待查詢記憶體授與 | 大型排序及雜湊、錯誤的估計、同時執行過多大型查詢 |

`CXCONSUMER` 自 SQL Server 2016 SP2 及 SQL Server 2017 CU3 起從 `CXPACKET` 分拆出來。在 SQL Server 2022 及
Azure SQL 中，`CXPACKET` 只涵蓋產生資料列的執行緒，同步則顯示為 `CXSYNC_PORT` 及 `CXSYNC_CONSUMER`。平行處理
等待偏高只是症狀。不要為了令等待消失而把 MAXDOP 降到 1。

### Azure SQL Database 的等待 {#waits-in-azure-sql-database}

在 Azure SQL Database 中，請使用 `sys.dm_db_wait_stats` 查看目前資料庫的等待。Managed Instance 亦提供此檢視。
它需要 `VIEW DATABASE STATE` 權限。資料庫被移動或離線時計數器會重設，容錯移轉後亦不會保留。

```sql
SELECT TOP (15)
       wait_type,
       waiting_tasks_count,
       wait_time_ms,
       signal_wait_time_ms
FROM sys.dm_db_wait_stats
ORDER BY wait_time_ms DESC;
```

`LOG_RATE_GOVERNOR` 等 Azure 特有的等待類型、資源限制及擴展，請參閱
[Azure SQL 效能調校](/docs/cloud/azure/azure-sql-performance-tuning)。

## 找出高成本查詢 {#find-expensive-queries}

計劃快取 DMV 會列出每個已快取的陳述式及其累計計數器。`total_worker_time` 及 `total_elapsed_time` 以微秒為
單位。快取只保存目前已快取的內容。重新啟動、記憶體壓力或 `OPTION (RECOMPILE)` 都會令查詢從此檢視中消失。

[Profiler 頁面](/docs/sql-server/sql-profiler#dmvs-for-right-now)已有基本的 CPU 排行查詢。以下版本加入平均值、
溢出及快取計劃，讓你可以直接從結果開啟執行計劃：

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

處理 I/O 問題時按 `total_logical_reads` 排序，處理使用者感受到的緩慢時按 `total_elapsed_time` 排序。
`total_spills` 自 SQL Server 2016 SP2 及 SQL Server 2017 CU3 起提供。

沒有參數化的應用程式會產生大量幾乎相同的陳述式，每個的累計數字都不大。按 `query_hash` 分組，便可把它們視為
同一個查詢：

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

### Query Store 資源耗用排行 {#query-store-top-resource-consumers}

Query Store 為每個資料庫保存歷史記錄，因此重新啟動後仍然存在，並可顯示某個查詢昨天使用的計劃。設定方法、按
執行時間排序的主要查詢及強制計劃，請參閱 [Profiler 頁面](/docs/sql-server/sql-profiler#query-store)。若瓶頸
是 CPU，可執行同一查詢並改按 `total_cpu_ms` 排序，或開啟 SSMS 報表 **Top Resource Consuming Queries** 並把
度量改為 CPU 時間。

## 閱讀執行計劃 {#read-execution-plans}

**估計執行計劃**是最佳化工具打算執行的方式。**實際執行計劃**是同一計劃再加上執行階段數字，例如實際資料列數、
執行次數及記憶體授與的使用量。調校時請使用實際執行計劃。查詢太慢或執行風險太高時，估計執行計劃便很有用。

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

在 SSMS 中，執行查詢前先在「查詢」功能表選取 **Include Actual Execution Plan**。

對於無法重新執行的查詢，SQL Server 2019 及以後版本可以為每個快取計劃保留最後一次的實際執行計劃。請為資料庫
開啟 `LAST_QUERY_PLAN_STATS`，然後讀取 `sys.dm_exec_query_plan_stats`。此設定預設為關閉。請在調查期間開啟：

```sql
ALTER DATABASE SCOPED CONFIGURATION SET LAST_QUERY_PLAN_STATS = ON;

SELECT t.text, ps.query_plan
FROM sys.dm_exec_cached_plans AS cp
CROSS APPLY sys.dm_exec_sql_text(cp.plan_handle) AS t
CROSS APPLY sys.dm_exec_query_plan_stats(cp.plan_handle) AS ps
WHERE t.text LIKE N'%sales.Orders%';
```

大致按以下次序檢查：

| 計劃中的現象 | 為何重要 | 常見修正 |
| --- | --- | --- |
| 估計資料列數與實際資料列數相差很遠 | 最佳化工具按錯誤的資料列數選擇聯結、記憶體及次序 | 更新統計資料、簡化述詞、檢查參數探查 |
| 大型資料表上的資料表掃描或叢集索引掃描 | 為了傳回少量資料列而讀取每一列 | 合適的索引，或 SARGable 述詞 |
| 執行次數很多的索引鍵查閱 | 非叢集索引的每一列都要額外查閱一次 | 把缺少的資料行加入 `INCLUDE` |
| 隱含轉換警告 | 資料行被轉換以配合參數型別，可能令搜尋無法使用 | 令參數型別與資料行型別一致 |
| 排序或雜湊上的溢出警告 | 記憶體授與太小，運算子改用 tempdb | 先修正估計，再考慮以索引省去排序 |
| 計劃前段出現粗箭頭 | 大量資料列流經整個計劃 | 更早篩選，檢查聯結次序及述詞 |

估計與實際資料列數之間的巨大差距，是計劃中最有用的訊號。它通常表示統計資料過時或缺失。檢查及更新方法請參閱
[索引與統計資料維護](/docs/sql-server/index-statistics-maintenance)。

## 為效能而設計的索引 {#indexing-for-performance}

一般的索引設計原則請參閱[概覽](/docs/sql-server/overview#索引)。本節說明如何找出應該新增及應該移除的索引。

### 缺少索引建議 {#missing-index-suggestions}

最佳化工具在編譯計劃時，會記錄它希望存在的索引。這些建議是有用的參考，而非處方：

- 建議不會指定索引鍵資料行的次序。請先放相等資料行，再放不等資料行。
- 建議忽略索引對寫入的成本，同一資料表上相似的建議亦不會自動合併。
- 最多只收集 600 個缺少索引群組。
- 重新啟動、容錯移轉、資料庫離線或資料表中繼資料變更時，建議會被清除。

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

請把同一資料表的建議與該資料表現有的索引一併檢視。正確做法往往是擴闊現有索引，而不是新增一個。

### 未使用的索引 {#unused-indexes}

每個索引都會耗用寫入、儲存空間及記憶體。`sys.dm_db_index_usage_stats` 顯示每個索引被讀取及寫入的次數。引擎
啟動時計數器會清空，資料庫卸離或關閉時，該資料庫的資料列亦會被移除。刪除任何索引之前，請檢查
`sys.dm_os_sys_info` 中的 `sqlserver_start_time`，確保資料涵蓋一個完整的業務週期，包括月結作業。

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

讀取次數為零而更新次數很多的索引是移除的候選。刪除前請先產生其指令碼。

### SARGable 述詞 {#sargable-predicates}

當引擎可以使用索引搜尋來評估一個述詞時，該述詞便是 SARGable。以下三種模式最常破壞這一點：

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

當用戶端把每個字串參數都以 `nvarchar` 傳送，而資料行是 `varchar` 時，便常見隱含轉換。`nvarchar` 的資料型別
優先順序較高，因此被轉換的是資料行。請宣告與資料行一致的參數型別及長度。

## 參數探查 {#parameter-sniffing}

SQL Server 以第一次執行時的參數值編譯參數化查詢，並快取該計劃。這通常是好事。資料分佈不均時便會出問題。為只有
10 張訂單的客戶建立的計劃，用在有 1,000 萬張訂單的客戶身上可能非常差。

症狀：

- 同一個預存程序對某些參數很快，對其他參數很慢。
- 重新啟動、更新統計資料或重建索引後，效能突然改變，因為這些操作會以新探查到的值重新編譯。
- `sp_recompile` 或清除某個計劃後，問題暫時消失。

可用的做法，由最針對性到最廣泛：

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

| 做法 | 適用情況 | 取捨 |
| --- | --- | --- |
| `OPTION (RECOMPILE)` | 不常執行的重型查詢，例如報表及搜尋畫面 | 每次執行都耗用編譯 CPU。計劃快取不再顯示該查詢 |
| `OPTIMIZE FOR (@p = value)` | 有一個明顯佔多數的值 | 其他值會用上為別人建立的計劃。合適的值亦可能隨時間改變 |
| `OPTIMIZE FOR UNKNOWN` | 穩定的平均計劃 | 對少量及大量資料的值往往都只是普通 |
| Query Store 強制計劃 | 有已知良好計劃的效能退化 | 強制日後可能失敗，例如索引被刪除之後 |
| Query Store 提示 | 無法修改的廠商程式碼 | 隱藏的相依性。Microsoft 將其定位為最後手段 |
| 參數敏感計劃最佳化 | SQL Server 2022 及以後版本上分佈不均的資料 | 自動處理，但範圍有限。詳見下文 |

**參數敏感計劃（PSP）最佳化**適用於 SQL Server 2022 及以後版本、Azure SQL Database 及 Azure SQL Managed
Instance。它需要資料庫相容性層級 160 或以上，並在該層級預設開啟。編譯時，它利用統計資料長條圖找出最多三個
資料分佈不均的參數化述詞。然後快取一個分派器計劃，按執行階段的基數把每次執行導向擁有獨立計劃的查詢變體。
建議開啟 Query Store，但並非必要。資料庫或查詢關閉了參數探查時，不會使用 PSP。

```sql
SELECT name, compatibility_level
FROM sys.databases
WHERE name = N'AppDb';

-- Run in AppDb
SELECT name, value
FROM sys.database_scoped_configurations
WHERE name = N'PARAMETER_SENSITIVE_PLAN_OPTIMIZATION';
```

可以的話請修正根本成因。一個更好的索引，往往能令單一計劃對所有值都足夠好。

## 伺服器與資料庫設定 {#server-and-database-configuration}

設定很少能修正一個差劣的查詢，但有幾項預設值對大多數伺服器並不合適。每個執行個體檢查一次即可。

```sql
SELECT name, value, value_in_use, is_dynamic, is_advanced
FROM sys.configurations
WHERE name IN (N'max degree of parallelism',
               N'cost threshold for parallelism',
               N'max server memory (MB)',
               N'optimize for ad hoc workloads');
```

### MAXDOP {#maxdop}

Microsoft 對 SQL Server 2016 及以後版本的建議，以每個 NUMA 節點計算（軟體 NUMA 亦計算在內）：

| 伺服器配置 | 建議的 MAXDOP |
| --- | --- |
| 單一 NUMA 節點，8 個或以下邏輯處理器 | 等於或少於邏輯處理器數目 |
| 單一 NUMA 節點，多於 8 個邏輯處理器 | 8 |
| 多個 NUMA 節點，每節點 16 個或以下邏輯處理器 | 等於或少於每節點的邏輯處理器數目 |
| 多個 NUMA 節點，每節點多於 16 個邏輯處理器 | 每節點邏輯處理器數目的一半，最多 16 |

`0` 表示使用所有處理器（最多 64 個），不建議使用。`1` 會停用平行處理。SQL Server 2019 安裝程式會在安裝時建議
一個值。你可以用資料庫範圍設定按資料庫覆寫 MAXDOP，用 `MAXDOP` 提示按查詢覆寫，或用 Resource Governor 按工作
負載覆寫。

### 平行處理成本臨界值 {#cost-threshold-for-parallelism}

估計成本高於此值的查詢，才會考慮使用平行計劃。預設值為 5。Microsoft 表示預設值只是起點，並非建議值。提高此值
可令小型 OLTP 查詢維持序列執行。請以小幅度調整，並觀察一個完整的業務週期。如果平行處理等待佔主導，而且有大量
短小的平行查詢，此值可能太低。如果 `SOS_SCHEDULER_YIELD` 佔主導，而大型查詢以序列方式執行，此值可能太高。

### 最大伺服器記憶體 {#max-server-memory}

預設值為 2,147,483,647 MB，令 SQL Server 可以持續增長，直至與作業系統爭用記憶體。Microsoft 建議設定為未被其他
處理序（包括同一主機上的其他執行個體）使用的可用記憶體的 75%。SQL Server 2019 及以後版本在 Windows 上的安裝
程式會建議一個值。不要把 `min server memory` 設為與 `max server memory` 相同。在 Linux 上，請改用 mssql-conf
的 `memory.memorylimitmb`。

### tempdb 與 optimize for ad hoc workloads {#tempdb-and-optimize-for-ad-hoc-workloads}

tempdb 檔案的建議請參閱[概覽](/docs/sql-server/overview)。簡而言之，每個邏輯處理器一個資料檔案，最多 8 個；
如果爭用仍然存在，才以 4 的倍數增加檔案。

`optimize for ad hoc workloads` 在第一次執行時只快取一個細小的計劃虛設常式，第二次執行時才快取完整計劃。當大量
查詢只執行一次時，它可節省計劃快取記憶體。代價是只執行一次的查詢不再在快取中顯示計劃。資料庫範圍的對應設定
`OPTIMIZE_FOR_AD_HOC_WORKLOADS` 適用於 SQL Server 2019 及以後版本與 Azure SQL。同時亦要修正成因。未參數化的
查詢，以及型別或長度不一致的參數，都會產生只用一次的計劃。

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

MAXDOP、平行處理成本臨界值及最大伺服器記憶體無須重新啟動即可生效。

### 相容性層級與智慧查詢處理 {#compatibility-level-and-intelligent-query-processing}

決定資料庫可使用哪些最佳化工具功能的，是資料庫相容性層級，而非引擎版本。從舊版還原或附加的資料庫會保留其舊有
層級。

| 相容性層級 | 版本 | 解鎖的智慧查詢處理功能 |
| --- | --- | --- |
| 140 | SQL Server 2017 | 批次模式自適性聯結、交錯執行、批次模式記憶體授與意見反應 |
| 150 | SQL Server 2019 | 資料列模式記憶體授與意見反應、資料列存放區上的批次模式、純量 UDF 內嵌、資料表變數延後編譯 |
| 160 | SQL Server 2022 | PSP 最佳化、基數估計意見反應、DOP 意見反應 |
| 170 | SQL Server 2025 | 選擇性參數計劃最佳化及進一步的 PSP 改進 |

DOP 意見反應需要 Query Store 處於 `READ_WRITE` 模式。請以 `DOP_FEEDBACK` 資料庫範圍設定檢查其狀態。變更相容性
層級時請開啟 Query Store 進行測試，以便找出效能退化的查詢並強制使用舊計劃。

```sql
ALTER DATABASE AppDb SET COMPATIBILITY_LEVEL = 160;

-- Run in AppDb. Database scoped settings override the server value for this database.
ALTER DATABASE SCOPED CONFIGURATION SET MAXDOP = 4;
ALTER DATABASE SCOPED CONFIGURATION SET OPTIMIZE_FOR_AD_HOC_WORKLOADS = ON;

SELECT name, value, value_for_secondary
FROM sys.database_scoped_configurations
ORDER BY name;
```

### 查詢最佳化工具修正與追蹤旗標 4199 {#query-optimizer-hotfixes-and-trace-flag-4199}

累積更新經常包含查詢最佳化工具的修正。會改變計劃選擇的修正預設為關閉，因此安裝修補程式不會改變正常運作系統的
執行計劃。追蹤旗標 4199 會開啟這些修正。處理錯誤結果或存取違規的修正不受 4199 控制，安裝更新後即會啟用。

自 SQL Server 2016 起，大部分工作改由相容性層級負責。每個版本會在其預設相容性層級自動啟用先前版本的 4199 修正，
無須開啟旗標。旗標此後只控制目前版本 RTM 之後推出的修正。

| 相容性層級 | 追蹤旗標 4199 | 先前相容性層級的最佳化工具修正 | 此版本 RTM 之後推出的最佳化工具修正 |
| --- | --- | --- | --- |
| 100 至 120 | 關閉 | 停用 | 停用 |
| 100 至 120 | 開啟 | 啟用 | 啟用 |
| 130 或以上 | 關閉 | 啟用 | 停用 |
| 130 或以上 | 開啟 | 啟用 | 啟用 |

目前版本的最新相容性層級已包含 4199 在上一個版本提供的所有修正。KB974006 建議在資料庫移至最新相容性層級後移除
此旗標。Microsoft 會重用 4199 推出日後的修正，這些修正可能改變你未打算改變的計劃。

可在多個範圍啟用這些修正：

| 範圍 | 啟用方法 | 備註 |
| --- | --- | --- |
| 伺服器，持久 | `-T4199` 啟動參數，或 Linux 上的 `mssql-conf` | 重新啟動後生效。影響執行個體上所有資料庫 |
| 伺服器，直至重新啟動 | `DBCC TRACEON (4199, -1);` | 重新啟動後失效。需要 sysadmin |
| 工作階段 | `DBCC TRACEON (4199);` | 只影響目前連線。需要 sysadmin |
| 資料庫 | `QUERY_OPTIMIZER_HOTFIXES = ON` 資料庫範圍設定 | SQL Server 2016 及更新版本、Azure SQL Database 及 Managed Instance。預設為 `OFF` |
| 查詢 | `USE HINT ('ENABLE_QUERY_OPTIMIZER_HOTFIXES')` | SQL Server 2016 SP1 及更新版本、Azure SQL Database 及 Managed Instance。亦可作為 Query Store 提示使用 |
| 查詢，舊語法 | `QUERYTRACEON 4199` | 建議改用 `USE HINT`。請參閱下文的權限說明 |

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

`DBCC TRACESTATUS` 只需要 public 角色，因此任何登入都可以檢查。`DBCC TRACEON` 需要 sysadmin。查詢提示頁面沒有
說明 `QUERYTRACEON` 所需的權限。不少報告指出沒有 sysadmin 的登入會執行失敗，因此請把它視為管理員工具，並在應用
程式碼中改用 `USE HINT`。KB974006 亦指出 `DBCC TRACEON` 及 `DBCC TRACEOFF` 不會重新編譯快取中已有的計劃。現有的預存
程序計劃會繼續使用，直至重新編譯為止。

4199 下的每項修正都是刻意改變計劃選擇。大部分計劃會改善，部分會變差。每個累積更新都可能在同一旗標下加入新修正，
因此開啟 4199 的伺服器在任何一次修補後都可能改變計劃，而不只是在開啟當日。請在開啟 Query Store 的情況下測試。先
擷取基準，在測試環境中為單一資料庫或單一查詢啟用修正，重播工作負載並比較主要查詢。若某查詢效能退化，請從 Query
Store 強制使用其先前的計劃，或再次關閉設定。

建議順序：

1. 將資料庫移至目前版本支援的最新相容性層級，並以 Query Store 測試。單是這一步已會啟用所有先前的 4199 修正。
2. 預設保持 4199 關閉，這也是 KB974006 的建議。
3. 當查詢問題符合某項 RTM 之後推出的修正時，先在該查詢上測試 `USE HINT ('ENABLE_QUERY_OPTIMIZER_HOTFIXES')`。若無法
   修改程式碼，請使用 Query Store 提示。
4. 若同一資料庫中有許多查詢受惠，再為該資料庫設定 `QUERY_OPTIMIZER_HOTFIXES = ON`。
5. 只有在執行個體上所有資料庫都需要這些修正，而且已全部測試時，才使用全域追蹤旗標。

Azure SQL Database 不支援追蹤旗標。Managed Instance 只支援少數全域追蹤旗標，4199 不在其中。Managed Instance 亦不
支援工作階段追蹤旗標。兩者都應使用 `QUERY_OPTIMIZER_HOTFIXES` 或 `USE HINT`。

經常被引用的 DBA Stack Exchange 全域啟用 4199 問題來自 2015 年。它針對 SQL Server 2008 至 2014，當時此旗標是唯一的
開關。上述相容性層級模型已改變了這項建議。

### Azure 容許修改的設定 {#what-azure-lets-you-change}

| 設定 | SQL Server | Azure SQL Managed Instance | Azure SQL Database |
| --- | --- | --- | --- |
| `sp_configure` 及 `RECONFIGURE` | 可以 | 可以，少數選項不支援 | 不支援 |
| MAXDOP | 伺服器、資料庫、查詢 | 伺服器、資料庫、查詢。預設為 8 | 資料庫範圍設定或查詢提示。新資料庫預設為 8 |
| 平行處理成本臨界值 | 可以 | 可以 | 不提供。請改用 MAXDOP |
| 最大伺服器記憶體 | 可以 | 請查閱 Managed Instance 文件 | 由服務管理 |
| tempdb 檔案 | 自行管理 | 預設值與 SQL Server 不同 | 由服務管理 |
| 資料庫範圍設定、相容性層級、Query Store 提示 | 可以 | 可以 | 可以 |
| 追蹤旗標 4199 | 啟動、全域、工作階段或查詢 | 不在支援的追蹤旗標清單中。請使用 `QUERY_OPTIMIZER_HOTFIXES` 或 `USE HINT` | 不支援。請使用 `QUERY_OPTIMIZER_HOTFIXES` 或 `USE HINT` |

## 阻擋與鎖定快速檢查 {#blocking-and-locking-quick-checks}

當使用者回報所有東西都停頓時，請先檢查阻擋，再看執行計劃。基本的「誰阻擋誰」查詢請參閱
[概覽](/docs/sql-server/overview#鎖定與死結)。下一步是找出阻擋鏈頂端的工作階段，即首要阻擋者：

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

若首要阻擋者的狀態為 `sleeping`，而 `open_transaction_count` 大於 0，通常表示應用程式開啟了交易卻從未認可。請
修正應用程式。終止該工作階段會回復其工作，只能爭取時間。

READ COMMITTED 下讀取者與寫入者之間頻繁的阻擋，正是 RCSI 要解決的問題。請參閱
[隔離等級與資料列版本控制](/docs/sql-server/overview#隔離等級與資料列版本控制)。若要擷取無人監看時發生的阻擋，
請使用 [Profiler 頁面](/docs/sql-server/sql-profiler#阻擋)介紹的 blocked process report。

## 檢查清單 {#checklist}

| 步驟 | 檢查項目 | 位置 |
| --- | --- | --- |
| 1 | Query Store 已開啟並處於 `READ_WRITE` 模式 | `sys.database_query_store_options` |
| 2 | 已有等待、CPU 及主要查詢的基準 | Query Store、等待快照 |
| 3 | 已知道並能解釋主要等待 | `sys.dm_os_wait_stats` 或 `sys.dm_db_wait_stats` |
| 4 | 已知道按 CPU、讀取及執行時間排序的主要查詢 | `sys.dm_exec_query_stats`、Query Store |
| 5 | 已檢查計劃中的估計偏差、掃描、查閱、轉換及溢出 | 實際執行計劃、`sys.dm_exec_query_plan_stats` |
| 6 | 述詞屬 SARGable，參數型別與資料行一致 | 查詢文字、計劃警告 |
| 7 | 已審慎檢視缺少及未使用的索引 | 索引 DMV |
| 8 | 已在查詢層面處理參數探查 | 提示、Query Store、PSP |
| 9 | 已刻意設定 MAXDOP、平行處理成本臨界值及最大伺服器記憶體 | `sys.configurations` |
| 10 | 已檢視相容性層級並以 Query Store 測試 | `sys.databases` |
| 11 | 追蹤旗標 4199 為關閉或經刻意設定，並優先按資料庫使用 `QUERY_OPTIMIZER_HOTFIXES` | `DBCC TRACESTATUS`、`sys.database_scoped_configurations` |
| 12 | 沒有長時間的首要阻擋者或未認可的交易 | `sys.dm_exec_requests`、`sys.dm_exec_sessions` |
| 13 | 每項修改都已與基準重新比較 | Query Store、等待快照 |

## 參考資料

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
