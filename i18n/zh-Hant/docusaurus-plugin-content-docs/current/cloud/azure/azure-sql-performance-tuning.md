---
sidebar_position: 3.6
description: "調校 Azure SQL Database 與 Managed Instance 的效能。涵蓋資源治理與服務層、以資源統計檢視及 Azure 專屬等待類型找出瓶頸、Azure 入口網站步驟、Query Store、自動調整、擴展決策、記錄速率、tempdb、記憶體，以及應用程式的重試做法。"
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

# Azure SQL 效能調校

Azure SQL Database 與 SQL Server 使用相同的引擎，大部分調校工作亦相同。先閱讀等待類型，再找出高成本查詢，然後修正執行計劃及索引。這套方法已在 [SQL Server 效能調校](/docs/sql-server/performance-tuning) 介紹，本頁不再重複。

本頁說明 Azure 的不同之處。服務會把每個資料庫限制在所購買服務目標的上限之內。許多「資料庫很慢」的個案其實是觸及上限，而不是執行計劃欠佳。請先檢查上限，再調校查詢。Managed Instance 的差異會在相關位置註明。

服務的基礎知識請參閱 [Azure SQL](/docs/cloud/azure/azure-sql) 及 [Azure SQL Managed Instance](/docs/cloud/azure/azure-sql-managed-instance)。

## Azure SQL 效能有何不同 {#how-azure-sql-performance-differs}

### 資源治理 {#resource-governance}

Azure SQL Database 以 SQL Server Resource Governor 為基礎的機制來執行上限。工作負載觸及上限時，大部分要求不會失敗，而是會變慢。

- 觸及 CPU 上限時，查詢需要等待 CPU。
- 觸及資料 IO 上限時，讀寫會排入佇列，延遲因而增加。
- 觸及記錄速率上限時，記錄寫入會被節流。
- 觸及工作者執行緒或工作階段上限時，新要求會被拒絕並傳回錯誤。

上限適用於多個層級。單一資料庫有自己的上限。彈性集區中的資料庫既有每個資料庫的上限，亦共用集區的上限。資料庫變慢，往往是因為觸及上限，並不代表服務不健康。

### 購買模型與服務層 {#purchasing-model-and-service-tiers}

DTU 與 vCore 模型的比較請參閱 [Azure SQL](/docs/cloud/azure/azure-sql#部署選項與購買模型)。就調校而言，重點在於上限如何組合。DTU 模型以一個數字涵蓋 CPU、資料 IO 及記錄 IO。vCore 模型由您選擇 vCore 數目及硬件，工作者執行緒、IOPS 及記錄速率的上限會隨 vCore 數目增加，直至封頂。

服務層決定儲存設計，儲存設計決定 IO 延遲。

| 服務層 | 儲存 | 大約 IO 延遲 | 可讀取的次要複本 |
| --- | --- | --- | --- |
| General Purpose | 遠端 SSD 儲存 | 讀取 5 至 10 毫秒，寫入 5 至 7 毫秒 | 否 |
| Business Critical | 每個複本上的本機 SSD | 1 至 2 毫秒 | 是，讀取擴展預設開啟 |
| Hyperscale | 頁面伺服器及獨立的記錄服務，計算節點上設有本機 SSD 快取 | 本機讀取 1 至 2 毫秒，遠端讀取 1 至 4 毫秒，寫入 1 至 4 毫秒 | 是，包括高可用性複本及具名複本 |

:::note
上述延遲數值取自 vCore 單一資料庫資源限制頁面，於 2026 年 12 月查核。Microsoft 表示這些數值只屬約數，並無保證。使用前請查閱最新頁面。
:::

### 無伺服器、已佈建與彈性集區 {#serverless-provisioned-and-elastic-pools}

- **已佈建** 計算提供固定數目的 vCore，按小時計費，效能最可預測。
- **無伺服器** 計算在最小與最大 vCore 設定之間自動調整，按秒計費，並可自動暫停。對已暫停資料庫的首次連線會以錯誤 40613 失敗。恢復通常少於一分鐘。自動暫停在 General Purpose 已正式推出，在 Hyperscale 仍屬預覽。
- **彈性集區** 讓集區內的資料庫共用 CPU、資料 IO、記錄速率、工作者執行緒及 tempdb。一個繁忙的資料庫可能拖慢其他資料庫。每個資料庫的最小及最大設定可限制這種影響。

### 適用哪些上限 {#which-limits-apply}

| 資源 | 觸及上限時的情況 | 查看位置 |
| --- | --- | --- |
| CPU | 查詢等待 CPU | `avg_cpu_percent`，CPU percentage 計量 |
| 資料 IO | IO 要求排入佇列，檔案延遲上升 | `avg_data_io_percent`，Data IO percentage 計量 |
| 記錄速率 | 記錄寫入被節流，出現 `LOG_RATE_GOVERNOR` 等待 | `avg_log_write_percent`，Log IO percentage 計量 |
| 工作者執行緒 | 新要求以錯誤 10928 失敗，在彈性集區中則為 10936 | `max_worker_percent`，Workers percentage 計量 |
| 工作階段 | 新連線被拒絕 | `max_session_percent` |
| tempdb | 需要更多 tempdb 空間的陳述式失敗 | `tempdb.sys.dm_db_file_space_usage`，Tempdb Percent Log Used 計量 |
| 記憶體 | 接近 100% 屬正常的快取用量，真正的壓力會以記憶體不足錯誤呈現 | `avg_memory_usage_percent`，`sys.dm_os_out_of_memory_events` |

錯誤 10928 提及要求上限，實際上指的是工作者執行緒上限。每個執行中的要求至少使用一個工作者執行緒，平行執行計劃會使用更多。

## 找出瓶頸 {#find-the-bottleneck}

分三步進行。先查看資源用量，再與上限比較，最後查看等待類型。以下大部分查詢需要使用者資料庫中的 `VIEW DATABASE STATE` 權限。

### 近期資源用量 {#recent-resource-use}

`sys.dm_db_resource_stats` 每 15 秒傳回一列，即使資料庫閒置亦然。它保留約一小時的歷史記錄，並在容錯移轉後重設。每個數值都是目前服務目標上限的百分比。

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

DTU 欄位依照 Microsoft 的範例，取 CPU、資料 IO 及記錄寫入三者中的最高值。接近 100 的欄位就是瓶頸所在的資源。

`avg_cpu_percent` 是使用者工作負載的 CPU。`avg_instance_cpu_percent` 是 SQL 執行個體的總 CPU，包括背景工作。兩者使用不同的尺度。任何一項長時間處於 70% 至 100% 之間，效能都可能受影響。

Managed Instance 不支援此檢視，請改用 `master` 中的 `sys.server_resource_stats`。

### 較長的歷史記錄 {#longer-history}

`sys.resource_stats` 位於邏輯伺服器的 `master` 資料庫。它以每 5 分鐘一列保留約 14 天，時間以 UTC 表示。閒置的資料庫可能出現空隙。`sku` 及 `cpu_limit` 欄位顯示當時的服務目標，可用來觀察過往擴展操作的效果。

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

### 彈性集區歷史記錄 {#elastic-pool-history}

`sys.elastic_pool_resource_stats` 同樣位於 `master`。它為每個集區每 15 秒傳回一列，並保留 14 天。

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

如果集區接近 100%，瓶頸就是集區本身。請在每個資料庫中查看 `sys.dm_db_resource_stats`，找出繁忙的資料庫。然後加大集區、降低該資料庫的最大值，或把它移出集區。

### 實際的上限 {#your-actual-limits}

`sys.dm_user_db_resource_governance` 顯示目前套用於資料庫的上限。請在使用者資料庫中執行。在彈性集區中，它亦會顯示集區的上限。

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

這些數值是上限，並非保證。在 Basic、Standard 及 General Purpose 中，大量細小的認可可能在觸及記錄速率上限之前，已先受遠端儲存的 IOPS 所限。

### Azure 專屬等待類型 {#azure-specific-waits}

`sys.dm_db_wait_stats` 的一般等待查詢請參閱 [Azure SQL Database 的等待類型](/docs/sql-server/performance-tuning#waits-in-azure-sql-database)。下列等待類型指向 Azure 的資源治理。

| 等待類型 | 含義 |
| --- | --- |
| `LOG_RATE_GOVERNOR` | 資料庫的記錄速率上限正在節流記錄寫入 |
| `POOL_LOG_RATE_GOVERNOR` | 彈性集區的記錄速率上限正在節流記錄寫入 |
| `INSTANCE_LOG_RATE_GOVERNOR` | 執行個體層級的記錄速率上限正在節流記錄寫入 |
| `HADR_THROTTLE_LOG_RATE_SEND_RECV_QUEUE_SIZE` | 次要複本追趕不及，記錄速率因而降低 |
| `HADR_THROTTLE_LOG_RATE_LOG_SIZE` | 為避免記錄空間耗盡，記錄速率因而降低 |
| `HADR_THROTTLE_LOG_RATE_MISMATCHED_SLO` | 異地次要複本的服務目標小於主要複本，記錄速率因而降低 |
| `RESMGR_THROTTLED` | 新要求受 `GROUP_MAX_REQUESTS` 設定節流 |

檢查自上次重新啟動或容錯移轉以來累積了哪些等待。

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

找出目前正在等待這些類型的陳述式。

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
部分 Azure 等待類型清單亦列出 `HADR_THROTTLE_LOG_RATE_GOVERNOR` 及 `SOS_WORK_DISPATCHER`。Microsoft 只把兩者記載為內部使用，本頁不作解讀。
:::

### 每個檔案的儲存延遲 {#storage-latency-per-file}

`sys.dm_io_virtual_file_stats` 顯示每個檔案的延遲。兩個 `io_stall_queued` 欄位顯示 IO 資源治理所增加的延遲。佇列值偏高代表資料庫觸及 IO 上限，並不代表儲存本身緩慢。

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

## Azure 入口網站步驟 {#azure-portal-steps}

入口網站以圖表及歷史記錄顯示與上述檢視相同的資料。除非註明未經確認，以下選單名稱已於 2026 年 12 月在 Microsoft Learn 查核。

### Query Performance Insight {#query-performance-insight}

Query Performance Insight 適用於單一資料庫及集區資料庫。它需要 Query Store，而 Azure SQL Database 預設已開啟 Query Store。新資料庫需要累積數小時的資料，圖表才有參考價值。

1. 在 Azure 入口網站開啟資料庫。
2. 在左側選單選取 **Intelligent Performance** > **Query Performance Insight**。
3. 在第一個索引標籤檢視耗用最多資源的查詢。
4. 選取查詢，查看其文字及隨時間變化的資源用量。
5. 使用其他索引標籤找出長時間執行的查詢，或變更計量及時間範圍。

檢視圖表需要 Reader、Owner、Contributor、SQL DB Contributor 或 SQL Server Contributor 權限。

### 計量 {#metrics}

1. 在 Azure 入口網站開啟資料庫或彈性集區。
2. 選取 **Monitoring** > **Metrics**。亦可在 **Overview** 頁面的 **Key metrics** 下選取 **See all metrics**。
3. 以 **Add chart** 新增圖表並選擇計量。
4. 先查看 **CPU percentage**、**SQL instance CPU percent**、**Data IO percentage**、**Log IO percentage** 及 **Workers percentage**。DTU 資料庫使用 **DTU percentage**，無伺服器資料庫使用 **App CPU percentage**。
5. 把彙總設為 **Max** 以查看峰值，並擴大時間範圍與正常日子比較。

### 警示 {#alerts}

Microsoft 為 Azure SQL Database 發佈了一組建議的警示規則，可作為起點。CPU、背景工作角色、IO 及 tempdb 規則每 1 分鐘檢查一次，資料空間規則每 15 分鐘檢查一次。請按工作負載調整閾值。

| 計量 | 彙總與閾值 | 回溯期間 |
| --- | --- | --- |
| CPU percentage | 平均值大於 90 | 10 分鐘 |
| SQL instance CPU percent | 平均值大於 90 | 10 分鐘 |
| Workers percentage | 最小值大於 60 | 5 分鐘 |
| Data IO percentage | 平均值大於 90 | 15 分鐘 |
| Tempdb Percent Log Used | 最小值大於 60 | 5 分鐘 |
| Data space used percent | 最小值大於 95 | 15 分鐘 |

1. 在 Azure 入口網站開啟資料庫。
2. 選取 **Monitoring** > **Alerts**（標籤未經確認）。
3. 選取 **Create** > **Alert rule**（標籤未經確認）。
4. 選擇訊號、彙總、閾值、評估頻率及回溯期間。
5. 連結動作群組，讓警示發送電郵、短訊或其他通知。
6. 為規則命名並建立。

### 自動調整與效能建議 {#automatic-tuning-and-performance-recommendations}

在邏輯伺服器上設定自動調整，再讓每個資料庫繼承設定。

1. 在 Azure 入口網站開啟邏輯伺服器。
2. 在選單選取 **Automatic tuning**。其所屬的選單群組未經確認。
3. 選擇是否繼承 **Azure defaults**。
4. 逐一開啟或關閉各選項，然後選取 **Apply**。
5. 開啟每個資料庫並選取 **Automatic tuning**。選擇繼承伺服器設定，然後選取 **Apply**。

按資料庫檢視建議。

1. 開啟資料庫。
2. 選取 **Intelligent Performance** > **Performance recommendations**。
3. 選取建議以查看詳細資料。您可以自行套用，或交由自動調整套用。
4. 選取 **Intelligent Performance** > **Performance overview**，查看調整活動及主要查詢的摘要。

在入口網站管理自動調整至少需要 SQL DB Contributor 角色。Managed Instance 不適用入口網站選項，請依照 [自動調整](#automatic-tuning) 所示使用 T-SQL。

### 診斷設定與 Intelligent Insights {#diagnostic-settings-and-intelligent-insights}

診斷設定會把計量及資源記錄從資料庫串流輸出。

1. 開啟資料庫。
2. 開啟 **Diagnostic settings** 頁面。其所屬的選單群組未經確認。
3. 新增診斷設定。
4. 選擇類別。對調校有用的類別包括 **Basic metrics**、**QueryStoreRuntimeStatistics**、**QueryStoreWaitStatistics**、**DatabaseWaitStatistics**、**Timeouts**、**Blocks**、**Deadlocks**、**Errors**、**AutomaticTuning** 及 **SQLInsights**。
5. 選擇目的地。選項包括 **Send to Log Analytics**、**Archive to storage account** 及 **Stream to an event hub**。
6. 儲存設定。

Intelligent Insights 使用 **SQLInsights** 類別，目前仍屬預覽。部分區域不提供此功能，包括 West Europe、North Europe、West US 1 及 East US 1。

### Database watcher 與 Database Hub {#database-watcher-and-database-hub}

Database watcher 是 Azure SQL 的預覽監控服務。它不會正式推出，並將於 2027 年 4 月 30 日停用。自 2026 年 11 月 9 日起已無法建立或編輯 watcher。Microsoft 建議改用 Microsoft Fabric 中的 Database Hub。請勿在 database watcher 上展開新的監控工作。

### 在入口網站擴展 {#scale-in-the-portal}

1. 開啟資料庫。
2. 在 **Settings** 下選取 **Compute + storage**。
3. 變更服務層、硬件、計算層或 vCore 數目。讀取擴展亦在此窗格設定。
4. 檢視成本摘要並套用變更。最後按鈕的標籤未經確認。
5. 在入口網站的通知中留意操作進度。

擴展操作會在背景複製或附加資料，期間資料庫保持在線。完成時，引擎會在新的計算資源上重新啟動。已開啟的連線會在切換時中斷，因此應用程式需要重試邏輯。Managed Instance 同樣在 **Compute + storage** 擴展，但所需時間較長，請參閱 [Azure SQL Managed Instance](/docs/cloud/azure/azure-sql-managed-instance)。

## Azure SQL 中的 Query Store {#query-store-in-azure-sql}

Azure SQL Database 預設開啟 Query Store。Query Performance Insight 及自動調整都從 Query Store 讀取資料。如果 Query Store 已關閉、處於唯讀或已滿，自動調整會顯示「Disabled by the system」狀態。

設定、主要查詢及強制執行計劃請參閱 [SQL Server Profiler、Extended Events 與 Query Store](/docs/sql-server/sql-profiler#query-store)。Query Store 提示可在不修改應用程式程式碼的情況下為查詢加入提示，語法請參閱 [Azure 容許修改的設定](/docs/sql-server/performance-tuning#what-azure-lets-you-change)。

## 自動調整 {#automatic-tuning}

| 選項 | 作用 | Azure SQL Database | Managed Instance |
| --- | --- | --- | --- |
| `FORCE_LAST_GOOD_PLAN` | 執行計劃變更導致效能倒退時，強制使用最後一個良好的執行計劃 | 是，預設開啟 | 是，只限 T-SQL |
| `CREATE_INDEX` | 建立工作負載會使用的索引 | 是，預設關閉 | 否 |
| `DROP_INDEX` | 刪除重複的索引，以及 90 天未使用的索引 | 是，預設關閉 | 否 |

每項動作執行後都會經過驗證，驗證需時 30 分鐘至 72 小時。如果動作令效能變差，服務會把它還原。調整歷史記錄保留 21 天。

索引建議有以下限制。

- 叢集索引或堆積大於 10 GB 的資料表不會產生索引建議。
- 如果建立索引會令空間用量超過最大大小的 90%，便不會建立。
- 在 Premium 及 Business Critical 中，`DROP_INDEX` 只會刪除重複的索引。
- 只在異地主要複本上設定自動調整。
- 自動調整設定不支援 ARM 範本。

以 T-SQL 設定選項。`INHERIT` 會採用伺服器設定，這是建議的預設值。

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

`sys.dm_db_tuning_recommendations` 列出執行計劃建議，以及套用建議的指令碼。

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

自動建立的索引會在 `sys.indexes` 中標示。索引維護的基礎，以及自動調整與維護如何配合，請參閱 [索引與統計資料維護](/docs/sql-server/index-statistics-maintenance#azure-sql-notes)。

## 擴展決策 {#scaling-decisions}

如果負載來自單一查詢或缺少的索引，請先調校。如果工作負載健康，但持續使用上限的大部分，便應擴展。

| 情況 | 選項 |
| --- | --- |
| CPU、IO 或記錄速率長時間接近上限 | 擴展至更多 vCore 或更高的服務層 |
| 報表帶來大量讀取負載 | 以 `ApplicationIntent=ReadOnly` 使用讀取擴展 |
| 多個需要彼此隔離的讀取工作負載 | 使用 Hyperscale 具名複本，最多 30 個，各自設定大小 |
| 多個小型資料庫，峰值出現在不同時間 | 使用彈性集區 |
| 長時間閒置，例如開發資料庫 | 使用具自動暫停的無伺服器，並接受冷啟動延遲 |
| General Purpose 的 IO 延遲過高 | 轉用 Business Critical 或 Hyperscale |

Premium、Business Critical 及 Hyperscale 預設開啟讀取擴展。Basic、Standard 及 General Purpose 不提供此功能。在 Premium 及 Business Critical 中，同一時間只能連接一個讀取複本。請在唯讀工作負載的連線字串中加入 `ApplicationIntent=ReadOnly`。

Hyperscale 支援 0 至 4 個高可用性複本及最多 30 個具名複本。單一資料庫的儲存空間可由 10 GB 增長至 128 TB。

以 Azure CLI 擴展。以下指令只使用預留位置。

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

無伺服器的自動暫停延遲在 General Purpose 中最少為 15 分鐘，在 Hyperscale 中最少為 60 分鐘，預設值為 60 分鐘。設為 `-1` 會關閉自動暫停。

## 記錄速率與 IO {#log-rate-and-io}

記錄速率是最常令人意外的上限。大量插入、`SELECT INTO`、重建索引及大型更新都會寫入記錄。治理以次秒層級運作，因此短暫的高峰同樣會觸及上限。

- **分批認可。** 大量單列交易代表大量細小的記錄排清。請把資料列分組，每批使用一個交易，或使用大量複製或資料表值參數。在 General Purpose 中這點更為重要，因為每次排清都要寫到遠端儲存。
- **把暫時資料放在 tempdb。** tempdb 中的操作採用最少記錄。可重新載入的 ETL 暫存資料很適合放在這裏。
- **減少記錄量。** 叢集資料行存放區索引及資料壓縮在處理相同資料時寫入較少記錄。
- **分拆大型工作。** 把重建索引及大型資料載入分成較小的部分執行，並避開繁忙時段。
- **在載入期間擴展。** 記錄速率隨 vCore 增加。大型載入時先擴展，完成後再縮減。

請勿假設 SQL Server 的最少記錄行為同樣適用於 Azure SQL Database 的使用者資料庫。規劃大量載入時，請以資源限制頁面中的記錄速率上限為準。

:::note
截至 2026 年 12 月，Hyperscale 的記錄速率上限在 premium-series 硬件上為每個資料庫 150 MiB/s 及每個彈性集區 150 MiB/s，在其他硬件上為每個資料庫 100 MiB/s 及每個集區 125 MiB/s。按此規劃容量前，請先查閱 [資源限制](https://learn.microsoft.com/en-us/azure/azure-sql/database/resource-limits-logical-server) 頁面。
:::

就 IO 延遲而言，General Purpose 使用遠端儲存，Business Critical 使用本機 SSD。如果檔案延遲偏高而 `io_stall_queued` 欄位偏低，延遲便來自儲存而非治理。此時應轉用 Business Critical 或 Hyperscale，而不是在同一服務層增加 vCore。

## tempdb 與記憶體 {#tempdb-and-memory}

### tempdb {#tempdb}

邏輯伺服器上的每個單一資料庫都有自己的 tempdb。在彈性集區中，集區內所有資料庫共用 tempdb，但一個資料庫的暫存物件不會被其他資料庫看見。tempdb 的最大大小取決於服務目標，並列於資源限制頁面。您無法自行新增 tempdb 檔案或變更其大小。

```sql
-- Run in the user database. tempdb is reachable by a cross-database reference.
SELECT SUM(unallocated_extent_page_count) * 8.0 / 1024 AS tempdb_free_data_space_mb,
       SUM(internal_object_reserved_page_count) * 8.0 / 1024 AS tempdb_internal_object_space_mb,
       SUM(user_object_reserved_page_count) * 8.0 / 1024 AS tempdb_user_object_space_mb
FROM tempdb.sys.dm_db_file_space_usage;
```

溢出的大型排序及雜湊聯結、大型暫存資料表及大型資料表變數都會使用 tempdb。請先修正查詢或記憶體授與。如果工作負載本身需要更多 tempdb，才進行擴展。

### 記憶體 {#memory}

記憶體用量接近 100% 屬正常，其中大部分是資料快取。請改為找出真正的記憶體壓力。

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

如要減輕記憶體壓力，請依照 Microsoft 的指引。

- 保持統計資料為最新，讓記憶體授與的大小合適。記憶體授與意見反應亦會隨時間修正授與量。批次模式由相容性層級 140 起適用，資料列模式由 150 起適用。
- 把查詢參數化，並開啟 `OPTIMIZE_FOR_AD_HOC_WORKLOADS` 以減少執行計劃快取膨脹。
- 避免非常大型的交易，因為這類交易會佔用大量鎖定記憶體。

## 應用程式端的做法 {#application-side-practices}

### 連線集區 {#connection-pooling}

在驅動程式中保持連線集區開啟。盡量延遲開啟連線，盡早關閉並把它歸還集區。使用相同的連線字串，讓連線得以重用。每個要求都開啟新的實體連線會增加延遲，並佔用工作階段。

### 重試暫時性錯誤 {#retry-transient-errors}

Azure SQL 在容錯移轉、擴展操作及維護期間會中斷連線。這類重新設定大多在 60 秒內完成。無伺服器資料庫在恢復期間亦會傳回錯誤。請在應用程式中重試這些錯誤。

| 錯誤 | 含義 |
| --- | --- |
| 40613 | 資料庫目前無法使用。常見於容錯移轉、擴展及無伺服器恢復期間 |
| 40501 | 服務繁忙。請在 10 秒後重試 |
| 40197 | 服務處理要求時發生錯誤。訊息內嵌另一個錯誤碼，指出原因 |
| 49918 | 資源不足，無法處理要求 |
| 49919 | 該訂用帳戶有太多建立或更新操作正在進行 |
| 49920 | 該訂用帳戶有太多操作正在進行 |
| 4060 | 無法開啟登入所要求的資料庫 |
| 4221 | 由於長時間等待 `HADR_DATABASE_WAIT_FOR_TRANSITION_TO_VERSIONING`，登入可讀取次要複本失敗 |
| 615 | 找不到資料庫識別碼。這是重新設定後殘留的過時快取項目 |
| 926 | 無法開啟 `replicatedmaster` 資料庫。可能在 Managed Instance 重新設定期間短暫出現 |

Microsoft 建議首次重試前至少等待 5 秒，然後以指數方式延長等待，最長 60 秒。只重試可安全執行兩次的操作，或先確認第一次嘗試是否已認可。錯誤 10928、10929 及 10936 屬資源治理錯誤，立即重試只會增加負載。請改為降低並行數量或進行擴展。

### 避免頻繁往返 {#avoid-chatty-round-trips}

每次與 Azure SQL 往返都要經過網絡。每個頁面執行大量細小查詢的應用程式稱為「頻繁往返」(chatty)。請以集合式查詢、分批處理、資料表值參數，以及在用戶端快取甚少變更的資料來減少往返次數。

### 連線原則 {#connection-policy}

邏輯伺服器的連線原則可設為 Redirect、Proxy 或 Default。使用 Redirect 時，用戶端在首次登入後會直接連接資料庫節點。使用 Proxy 時，每個封包都經過閘道。對於 Azure 內部且使用 TDS 7.4 或以上版本的用戶端，Default 代表 Redirect；對於 Azure 外部的用戶端，Default 代表 Proxy。由於延遲較低，Microsoft 建議盡可能使用 Redirect。經由公用端點時，Redirect 需要開放輸出 TCP 1433 及 11000 至 11999 至該區域的 Azure SQL 位址，該區域的 Sql 服務標記涵蓋這些位址。經由私人端點時，Redirect 需要開放輸出 1433 至 65535。完整規則請參閱[連線原則](https://learn.microsoft.com/en-us/azure/azure-sql/database/connectivity-connection-policy)。連接埠詳情請參閱 [Azure SQL](/docs/cloud/azure/azure-sql#firewall-rules-vs-private-endpoint)。

## 索引與統計資料維護 {#index-and-statistics-maintenance}

在 Azure 中，統計資料同樣決定執行計劃的品質。統計資料更新、重建指令碼、重建期間的記錄速率等待，以及以彈性作業排程，請參閱 [索引與統計資料維護](/docs/sql-server/index-statistics-maintenance#azure-sql-notes)。如要設定彈性作業代理程式本身，請參閱 [Azure SQL 彈性作業](/docs/cloud/azure/azure-sql-elastic-jobs)。

## 檢查清單 {#checklist}

| 檢查項目 | 方法 |
| --- | --- |
| 哪項資源接近上限 | `sys.dm_db_resource_stats`，或以 Max 彙總查看 Metrics 刀鋒視窗 |
| 問題是新出現還是長期存在 | `master` 中的 `sys.resource_stats`，涵蓋約 14 天 |
| 彈性集區上限 | `master` 中的 `sys.elastic_pool_resource_stats` |
| 此資料庫的實際上限 | `sys.dm_user_db_resource_governance` |
| Azure 治理等待 | `sys.dm_db_wait_stats` 中的 `LOG_RATE_GOVERNOR`、`POOL_LOG_RATE_GOVERNOR` 及 `RESMGR_THROTTLED` |
| IO 治理還是儲存緩慢 | `sys.dm_io_virtual_file_stats` 中的 `io_stall_queued` 欄位 |
| 主要查詢 | Query Performance Insight 或 Query Store |
| 執行計劃倒退 | 開啟 `FORCE_LAST_GOOD_PLAN` 的自動調整 |
| 已設定警示 | 建議清單中的 CPU、工作者執行緒、資料 IO 及 tempdb 記錄警示 |
| 擴展選擇 | 擴展、讀取擴展、Hyperscale 具名複本、彈性集區或無伺服器 |
| 應用程式韌性 | 連線集區、具退避的重試、減少往返、Redirect 原則 |

## 參考資料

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
