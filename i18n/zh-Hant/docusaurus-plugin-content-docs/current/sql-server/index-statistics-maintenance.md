---
sidebar_position: 8
description: "實用的 SQL Server 統計資料與索引維護。說明統計資料及自動更新的運作方式、UPDATE STATISTICS 與 sp_updatestats、量度碎片與頁面密度、REORGANIZE 與 REBUILD 的分別、線上及可繼續的重建、試行腳本、以 SQL Server Agent 或彈性作業排程，以及 Azure SQL 注意事項。"
author: ShigureDD
tags:
  - SQL Server
  - Database
  - Performance
keywords:
  - sql server update statistics
  - sp_updatestats
  - sys.dm_db_stats_properties
  - index fragmentation
  - page density
  - sys.dm_db_index_physical_stats
  - alter index rebuild
  - alter index reorganize
  - resumable online index rebuild
  - elastic jobs
  - create statistics
  - filtered statistics
  - azure sql index maintenance
last_update:
  date: 2026/12/27 GMT+8
  author: ShigureDD
---

# SQL Server 索引與統計資料維護

幾乎每個 SQL Server 系統最後都會有兩項維護作業。一項更新統計資料，另一項重新組織或重建有碎片的索引。兩者通常一同排程，
並被視為同樣重要。事實並非如此。Microsoft 現行指引指出，許多歸功於索引重建的改善，其實來自重建時順帶執行的統計資料更新。

本文涵蓋 SQL Server 2019、2022 及 2025 的這兩項工作，並附上 Azure SQL Database 及 Azure SQL Managed Instance
的注意事項。每個腳本都會先列印指令，讓你在執行前審閱。範例使用名為 `contoso` 的佔位資料庫及名為 `sales.Orders` 的資料表。

相關筆記：

- [SQL Server 概覽](/docs/sql-server/overview)，介紹引擎基礎、索引及隔離等級。
- [SQL Server 效能調校](/docs/sql-server/performance-tuning)，說明如何找出真正需要處理的查詢。
- [Azure SQL Managed Instance](/docs/cloud/azure/azure-sql-managed-instance)，記錄該環境使用的 SQL Server Agent 作業。

## 統計資料如何運作 {#how-statistics-work}

查詢最佳化工具以統計資料估計執行計劃中每個運算子會傳回多少資料列。這些估計決定聯結類型、聯結次序、搜尋或掃描、記憶體授與及平行處理。
一個統計資料物件描述資料表或索引檢視表中一個或多個資料行的值分佈。

### 長條圖與密度 {#histogram-and-density}

統計資料物件由三部分組成。

- **標頭。** 統計資料上次更新的時間、資料表當時的資料列數，以及取樣的資料列數。
- **長條圖。** 只建立在第一個索引鍵資料行上，最多 200 個步驟。每個步驟儲存一個上限值、等於該值的資料列數，以及該步驟與上一步驟之間的資料列數和相異值數目。
- **密度向量。** 密度等於 1 除以相異值數目。SQL Server 為索引鍵資料行的每個前置組合各保存一個密度。`(CustomerID, OrderDate)`
  上的統計資料會保存 `CustomerID` 的密度，以及 `CustomerID, OrderDate` 的密度。

SQL Server 會自動為每個索引建立統計資料。啟用 `AUTO_CREATE_STATISTICS` 後，它亦會為述詞中使用的資料行建立單一資料行統計資料，
名稱以 `_WA` 開頭。自動建立的統計資料一定是單一資料行，亦不會有篩選條件。查詢需要多資料行或篩選統計資料時，請自行以
`CREATE STATISTICS` 建立。

### 過時統計資料的影響 {#why-stale-statistics-hurt}

統計資料是一個快照。經過足夠的插入、更新及刪除後，長條圖便不再符合實際資料。典型例子是 `OrderDate` 這類遞增索引鍵。
新資料列落在長條圖最後一個步驟之後，最佳化工具可能嚴重低估近期日期的資料列數。結果它為實際讀取數以千計資料列的查詢選擇巢狀迴圈聯結及較小的記憶體授與。
徵狀包括溢出至 tempdb、大量索引鍵查閱，以及查詢在統計資料更新後立即回復正常。

## 自動統計資料選項 {#automatic-statistics-options}

三個資料庫選項控制自動統計資料。

| 選項 | 預設值 | 作用 |
| --- | --- | --- |
| `AUTO_CREATE_STATISTICS` | ON | 為缺少統計資料的述詞資料行建立單一資料行統計資料。 |
| `AUTO_UPDATE_STATISTICS` | ON | 查詢使用過時的統計資料時加以更新。 |
| `AUTO_UPDATE_STATISTICS_ASYNC` | OFF | 查詢以現有統計資料編譯，同時由背景要求更新統計資料。 |

逐個資料庫檢查及變更這些選項。

```sql
SELECT name,
       is_auto_create_stats_on,
       is_auto_update_stats_on,
       is_auto_update_stats_async_on
FROM sys.databases
WHERE name = N'contoso';

ALTER DATABASE CURRENT SET AUTO_CREATE_STATISTICS ON;
ALTER DATABASE CURRENT SET AUTO_UPDATE_STATISTICS ON;
```

請保持 `AUTO_CREATE_STATISTICS` 及 `AUTO_UPDATE_STATISTICS` 啟用。Microsoft 文件指出，關閉自動更新可能導致次佳的執行計劃。
排程的統計資料作業是自動更新的補充，而非取代。

### 自動更新何時觸發 {#when-auto-update-fires}

引擎會計算每個統計資料物件前導資料行的修改次數，並與一個門檻比較。門檻以統計資料上次評估時的資料表基數 `n` 計算。
即使 `AUTO_UPDATE_STATISTICS` 已關閉，統計資料仍會被標記為過時，只是永遠不會刷新。

| 資料表類型及基數 | 相容性層級低於 130 | 相容性層級 130 或以上 |
| --- | --- | --- |
| 暫存資料表，`n < 6` | 6 | 6 |
| 暫存資料表，`6 <= n <= 500` | 500 | 500 |
| 永久資料表，`n <= 500` | 500 | 500 |
| 任何資料表，`n > 500` | `500 + (0.20 * n)` | `MIN(500 + (0.20 * n), SQRT(1000 * n))` |

動態門檻隨 SQL Server 2016 及相容性層級 130 推出。在 SQL Server 2019、2022 或 2025 上仍以相容性層級 120 或以下運作的資料庫，
會沿用舊有的百分之二十規則。追蹤旗標 2371 可為這些較舊的相容性層級啟用動態門檻。

在大型資料表上，兩者差距很大。

| 資料列數 | 舊規則 | 動態門檻 |
| --- | --- | --- |
| 20,000 | 4,500 | 4,472 |
| 2,000,000 | 400,500 | 44,721 |
| 100,000,000 | 20,000,500 | 316,228 |

最佳化工具會在編譯查詢之前，以及執行快取的執行計劃之前，檢查統計資料是否過時。

### 同步或非同步更新 {#synchronous-or-asynchronous-updates}

- 預設為同步更新。發現統計資料過時的查詢會等待更新完成，然後以新的統計資料編譯。
- 啟用 `AUTO_UPDATE_STATISTICS_ASYNC` 後，查詢以現有統計資料編譯。背景要求負責更新，之後的編譯才使用新結果。
- 背景要求需要結構描述修改（Sch-M）鎖定才能儲存新的統計資料，因此可能封鎖其他工作階段，或被其他工作階段封鎖。在 Azure SQL Database、
  Azure SQL Managed Instance 及 SQL Server 2022 或以後版本，資料庫範圍設定 `ASYNC_STATS_UPDATE_WAIT_AT_LOW_PRIORITY`
  可讓該鎖定要求以低優先順序等待。
- 本機暫存資料表上的統計資料一律同步更新。

```sql
ALTER DATABASE CURRENT SET AUTO_UPDATE_STATISTICS_ASYNC ON;

-- SQL Server 2022 and later, Azure SQL Database, Azure SQL Managed Instance
ALTER DATABASE SCOPED CONFIGURATION SET ASYNC_STATS_UPDATE_WAIT_AT_LOW_PRIORITY = ON;
```

非同步更新令 OLTP 系統的編譯時間更可預測。同步更新則讓大量資料變更後的第一個查詢得到最佳估計。

## 檢查統計資料 {#inspecting-statistics}

`sys.stats` 列出統計資料物件。`sys.dm_db_stats_properties` 傳回它們的更新時間、取樣大小及修改次數。

```sql
-- Statistics on one table, with age, sample rate and modifications since the last update
SELECT
    OBJECT_SCHEMA_NAME(s.object_id) AS schema_name,
    OBJECT_NAME(s.object_id)        AS table_name,
    s.name                          AS stats_name,
    s.auto_created,
    s.user_created,
    s.no_recompute,
    s.has_filter,
    s.is_incremental,
    sp.last_updated,
    sp.rows,
    sp.rows_sampled,
    CAST(100.0 * sp.rows_sampled / NULLIF(sp.rows, 0) AS decimal(5, 1)) AS sample_pct,
    sp.steps,
    sp.modification_counter,
    sp.persisted_sample_percent
FROM sys.stats AS s
CROSS APPLY sys.dm_db_stats_properties(s.object_id, s.stats_id) AS sp
WHERE s.object_id = OBJECT_ID(N'sales.Orders')
ORDER BY sp.modification_counter DESC;
```

如何解讀結果。

- `modification_counter` 計算上次更新後前導資料行的變更次數。請與 `rows` 比較。數值接近自動門檻，表示自動更新即將觸發。
- `rows_sampled` 小於 `rows` 表示上次更新是取樣更新。在分佈偏斜的資料行上，小樣本可能遺漏重要的值。
- `no_recompute = 1` 表示該統計資料物件已關閉自動更新。
- `persisted_sample_percent` 顯示以 `PERSIST_SAMPLE_PERCENT` 保存的取樣率。零表示沒有保存。
- 資料表為空時 `last_updated` 可能為 NULL。`STATS_DATE(object_id, stats_id)` 傳回相同日期。

對於使用累加統計資料的分割資料表，請以 `sys.dm_db_incremental_stats_properties` 查看每個分割區。

如要查看長條圖及密度向量，請使用 `DBCC SHOW_STATISTICS`。由 SQL Server 2016 SP1 CU2 起，長條圖亦可透過 DMV 取得，查詢起來更方便。

```sql
DBCC SHOW_STATISTICS ('sales.Orders', IX_Orders_OrderDate) WITH STAT_HEADER;
DBCC SHOW_STATISTICS ('sales.Orders', IX_Orders_OrderDate) WITH DENSITY_VECTOR;
DBCC SHOW_STATISTICS ('sales.Orders', IX_Orders_OrderDate) WITH HISTOGRAM;

SELECT h.step_number,
       h.range_high_key,
       h.equal_rows,
       h.range_rows,
       h.distinct_range_rows,
       h.average_range_rows
FROM sys.stats AS s
CROSS APPLY sys.dm_db_stats_histogram(s.object_id, s.stats_id) AS h
WHERE s.object_id = OBJECT_ID(N'sales.Orders')
  AND s.name = N'IX_Orders_OrderDate'
ORDER BY h.step_number;
```

## 手動更新統計資料 {#updating-statistics-manually}

### UPDATE STATISTICS 選項 {#update-statistics-options}

`UPDATE STATISTICS` 需要資料表的 `ALTER` 權限。

```sql
-- All statistics on one table, default sampling
UPDATE STATISTICS sales.Orders;

-- One statistics object
UPDATE STATISTICS sales.Orders IX_Orders_OrderDate;

-- Read every row
UPDATE STATISTICS sales.Orders IX_Orders_OrderDate WITH FULLSCAN;

-- Sample 25 percent and keep that rate for later automatic updates
UPDATE STATISTICS sales.Orders IX_Orders_CustomerID
WITH SAMPLE 25 PERCENT, PERSIST_SAMPLE_PERCENT = ON;

-- Reuse the most recent sample rate of each statistics object
UPDATE STATISTICS sales.Orders WITH RESAMPLE;

-- Only index statistics, or only column statistics
UPDATE STATISTICS sales.Orders WITH INDEX;
UPDATE STATISTICS sales.Orders WITH COLUMNS;

-- Incremental statistics, refresh two partitions only
UPDATE STATISTICS sales.Orders (ST_Orders_OrderDate)
WITH RESAMPLE ON PARTITIONS (11, 12);
```

| 選項 | 作用 |
| --- | --- |
| `FULLSCAN` | 讀取每一個資料列，等同 `SAMPLE 100 PERCENT`。不可與 `SAMPLE` 同時使用。 |
| `SAMPLE n PERCENT` 或 `SAMPLE n ROWS` | 讀取樣本。預設樣本足以應付大部分工作負載。不要使用 0 百分比。 |
| `RESAMPLE` | 沿用每個統計資料物件最近一次的取樣率。對於上次由重建產生的索引統計資料，這可能代表完整掃描。 |
| `PERSIST_SAMPLE_PERCENT = ON` | 保存取樣率，之後沒有指定樣本的更新會沿用。適用於 SQL Server 2016 SP1 CU4、2017 CU1 及以後版本、Azure SQL Database 及 Azure SQL Managed Instance。 |
| `NORECOMPUTE` | 關閉該統計資料物件的自動更新。 |
| `INCREMENTAL = ON` | 按分割區保存統計資料。適用於 SQL Server 2014 及以後版本。 |
| `ON PARTITIONS (...)` | 只更新累加統計資料中列出的分割區。必須配合 `RESAMPLE`。 |
| `MAXDOP = n` | 限制平行處理。適用於 SQL Server 2016 SP2、2017 CU3 及以後版本。 |

較不明顯的選項說明。

- `PERSIST_SAMPLE_PERCENT` 預設為 OFF。`TRUNCATE TABLE` 會重設保存的取樣率。由 SQL Server 2016 SP2 CU17、2017 CU26 及 2019 CU10 起，
  索引重建會保留該取樣率。
- Microsoft 對 `NORECOMPUTE` 附有警告。沒有自動更新時，統計資料物件只會在你的作業執行時變更，期間執行計劃可能變差。
  只有在作業按已知排程刷新該物件時才使用。如要重新啟用自動更新，可執行不帶 `NORECOMPUTE` 的 `UPDATE STATISTICS`，或使用 `sp_autostats`。
- 累加統計資料不支援未與分割對齊的索引、篩選索引、檢視表、空間或 XML 索引、唯讀資料庫及可讀取的次要複本。

### sp_updatestats {#sp_updatestats}

`sp_updatestats` 對目前資料庫中每個使用者資料表及內部資料表執行 `UPDATE STATISTICS`。

```sql
-- Default sampling
EXEC sys.sp_updatestats;

-- Reuse each statistics object's most recent sample rate
EXEC sys.sp_updatestats @resample = 'resample';
```

- 對於磁碟型資料表，它只更新 `modification_counter` 顯示至少一個資料列被修改的統計資料。記憶體最佳化資料表一律更新。
- 不帶 `@resample = 'resample'` 時使用預設取樣。除非已設定保存的取樣率，否則這可能取代上次以 `FULLSCAN` 或索引重建產生的較高取樣率。
- 只要一個資料列被修改便符合條件，因此在繁忙的資料庫上它幾乎會更新所有統計資料。
- 在 Azure SQL Database 需要 `db_owner` 成員資格，在 SQL Server 需要資料庫擁有權（dbo）或 `sysadmin`。
- Microsoft 建議在把較舊版本的資料庫還原至 SQL Server 2022 後執行它。
- 參考頁面列出 SQL Server 及 Azure SQL Database，並未列出 Azure SQL Managed Instance，因此在該環境依賴它之前請先測試。

### 統計資料更新會引起重新編譯 {#statistics-updates-cause-recompiles}

更新統計資料會令依賴它們的快取執行計劃失效，每個受影響查詢的下一次執行會重新編譯。這通常正是目的，
也是 Microsoft 建議不要過於頻繁更新統計資料的原因。每小時刷新所有統計資料物件的作業會增加編譯 CPU，
亦可能以另一個執行計劃取代原本良好的計劃。請以 Query Store 找出統計資料作業後的執行計劃變更。
[效能調校筆記](/docs/sql-server/performance-tuning)涵蓋執行計劃退化。

## 只更新已修改的統計資料 {#updating-only-modified-statistics}

`sp_updatestats` 在統計資料物件出現一次變更後便將其納入。以下預存程序更有選擇性。它為每個統計資料物件計算自動更新門檻，
只更新已用掉該門檻指定比例的物件。設定 `@DryRun = 1` 時，它只列印指令，不執行任何操作。

```sql
CREATE OR ALTER PROCEDURE dbo.usp_UpdateModifiedStatistics
    @DryRun          bit           = 1,     -- 1 prints commands, 0 runs them
    @MinRows         bigint        = 1000,  -- skip small tables
    @ThresholdFactor decimal(4, 2) = 0.50,  -- fraction of the automatic threshold
    @WithClause      nvarchar(200) = N''    -- trusted input only, for example N' WITH FULLSCAN'
AS
BEGIN
    SET NOCOUNT ON;

    DECLARE @sql nvarchar(max);

    DECLARE stats_cursor CURSOR LOCAL FAST_FORWARD FOR
        SELECT N'UPDATE STATISTICS '
             + QUOTENAME(OBJECT_SCHEMA_NAME(s.object_id)) + N'.'
             + QUOTENAME(OBJECT_NAME(s.object_id)) + N' '
             + QUOTENAME(s.name) + @WithClause + N';'
        FROM sys.stats AS s
        JOIN sys.objects AS o
          ON o.object_id = s.object_id
        CROSS APPLY sys.dm_db_stats_properties(s.object_id, s.stats_id) AS sp
        CROSS APPLY (
            -- Dynamic threshold used at compatibility level 130 and higher
            SELECT CASE
                       WHEN 500 + 0.20 * sp.rows < SQRT(1000.0 * sp.rows)
                           THEN 500 + 0.20 * sp.rows
                       ELSE SQRT(1000.0 * sp.rows)
                   END AS auto_threshold
        ) AS t
        WHERE o.type = 'U'
          AND o.is_ms_shipped = 0
          AND sp.rows >= @MinRows
          AND sp.modification_counter >= t.auto_threshold * @ThresholdFactor
        ORDER BY sp.modification_counter DESC;

    OPEN stats_cursor;
    FETCH NEXT FROM stats_cursor INTO @sql;

    WHILE @@FETCH_STATUS = 0
    BEGIN
        PRINT @sql;

        IF @DryRun = 0
            EXEC sys.sp_executesql @sql;

        FETCH NEXT FROM stats_cursor INTO @sql;
    END;

    CLOSE stats_cursor;
    DEALLOCATE stats_cursor;
END;
GO
```

```sql
-- Review first
EXEC dbo.usp_UpdateModifiedStatistics;

-- Then run it
EXEC dbo.usp_UpdateModifiedStatistics @DryRun = 0;

-- Larger sample for the same set of statistics
EXEC dbo.usp_UpdateModifiedStatistics @DryRun = 0, @WithClause = N' WITH SAMPLE 25 PERCENT';
```

`@ThresholdFactor` 設為 0.50 表示統計資料達到自動門檻的一半時便會刷新，因此這些資料表在辦公時間內甚少觸發自動更新。這個比例及 1,000 個資料列的下限只是此腳本的起始值，
並非 Microsoft 的數值。請按你自己的工作負載調整。

## 使用者建立及篩選的統計資料 {#user-created-and-filtered-statistics}

自動統計資料每次只涵蓋整個資料表的一個資料行。有些估計需要更多資訊。你可以用 `CREATE STATISTICS` 自行建立統計資料。
Microsoft 指出，維護統計資料物件的成本低於索引，而且它不會改變資料的儲存方式。

### 何時手動建立統計資料 {#when-to-create-statistics-manually}

Microsoft 的統計資料頁面列出以下情況。

- Database Engine Tuning Advisor 建議建立統計資料物件。
- 查詢述詞使用多個彼此相關的資料行，而這些資料行並非同一索引的索引鍵。
- 查詢從一個具有獨特資料分佈的資料列子集選取資料。
- 查詢使用的某個資料行缺少統計資料。

請保持 `AUTO_CREATE_STATISTICS` 啟用。它只會為整個資料表建立單一資料行統計資料，永不建立多資料行或篩選統計資料，
因此這兩種統計資料一定要由你處理。

- **相關資料行。** `ShipCountry` 與 `ShipRegion` 並非互相獨立，地區已隱含所屬國家。只有單一資料行統計資料時，
  最佳化工具只能猜測兩個述詞如何結合。多資料行統計資料物件會為每個資料行前置詞儲存密度，以描述這個組合。
  只有第一個資料行有長條圖。只有當述詞資料行符合統計資料資料行的前置詞時，密度才有幫助，因此請按查詢篩選的次序排列資料行。
- **偏斜的子集。** 假設百分之九十八的訂單已結束，而未結訂單全部是近期的。整個資料表只有一個最多 200 個步驟的長條圖，
  大部分步驟都用在已結束的訂單上。為未結訂單建立篩選統計資料，可讓該子集擁有自己的長條圖。

篩選索引會自動取得篩選統計資料。當查詢的查閱次數不多，額外的索引又不值得維護時，不帶索引的篩選統計資料是較輕量的選擇。

### 建立篩選統計資料 {#creating-filtered-statistics}

以下腳本在測試資料庫中建立示範資料表。大部分資料列是橫跨十年的已結束訂單。未結及已出貨訂單佔資料列的百分之二，
全部落在最近 30 天內。

```sql
-- Demo table for a test database
DROP TABLE IF EXISTS dbo.StatsDemoOrders;

CREATE TABLE dbo.StatsDemoOrders
(
    OrderID     int IDENTITY(1, 1) NOT NULL PRIMARY KEY,
    Status      tinyint        NOT NULL,  -- 1 open, 2 shipped, 3 closed
    OrderDate   date           NOT NULL,
    ShipCountry nvarchar(40)   NOT NULL,
    ShipRegion  nvarchar(40)   NOT NULL,
    TotalDue    decimal(12, 2) NOT NULL
);

INSERT INTO dbo.StatsDemoOrders (Status, OrderDate, ShipCountry, ShipRegion, TotalDue)
SELECT v.Status,
       DATEADD(DAY,
               -(CASE WHEN v.Status = 3 THEN n.rn % 3650 ELSE (n.rn / 100) % 30 END),
               CAST('20261226' AS date)),
       c.ShipCountry,
       c.ShipRegion,
       CAST(n.rn % 1000 AS decimal(12, 2)) + 0.99
FROM (
    SELECT TOP (200000)
           CAST(ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) AS int) AS rn
    FROM sys.all_objects AS a
    CROSS JOIN sys.all_objects AS b
) AS n
CROSS APPLY (
    SELECT CAST(CASE n.rn % 100 WHEN 0 THEN 1 WHEN 1 THEN 2 ELSE 3 END AS tinyint) AS Status
) AS v
CROSS APPLY (
    SELECT CASE n.rn % 4 WHEN 0 THEN N'Japan' WHEN 1 THEN N'Japan'
                         WHEN 2 THEN N'Canada' ELSE N'Germany' END AS ShipCountry,
           CASE n.rn % 4 WHEN 0 THEN N'Kanto' WHEN 1 THEN N'Kansai'
                         WHEN 2 THEN N'Ontario' ELSE N'Bavaria' END AS ShipRegion
) AS c;
```

接著建立一個多資料行統計資料物件及一個篩選統計資料物件。

```sql
-- Multi-column statistics for a correlated predicate.
-- ShipCountry gets the histogram. The density covers (ShipCountry, ShipRegion).
CREATE STATISTICS ST_StatsDemoOrders_Country_Region
ON dbo.StatsDemoOrders (ShipCountry, ShipRegion)
WITH FULLSCAN;

-- Filtered statistics on the small set of open and shipped orders
CREATE STATISTICS ST_StatsDemoOrders_Open_OrderDate
ON dbo.StatsDemoOrders (OrderDate)
WHERE Status IN (1, 2)
WITH FULLSCAN;

-- Header of the filtered statistics. Rows is the subset, Unfiltered Rows is the table.
DBCC SHOW_STATISTICS ('dbo.StatsDemoOrders', ST_StatsDemoOrders_Open_OrderDate) WITH STAT_HEADER;

-- The predicate is a subset of the filter, so these statistics are candidates
SELECT COUNT(*)
FROM dbo.StatsDemoOrders
WHERE Status = 1
  AND OrderDate >= DATEADD(DAY, -7, CAST('20261226' AS date));
```

以下是 `CREATE STATISTICS` 參考頁面的要點。

- 請按優先次序列出資料行。只有第一個資料行會建立長條圖，所有資料行都會用於密度。一個統計資料物件最多可有 64 個資料行。
- 建立統計資料需要資料表的 `ALTER` 權限、資料表擁有權，或 `db_ddladmin` 成員資格。

未經驗證，本文引用的 Microsoft Learn 頁面並無此說明。據廣泛報告，使用 `WITH SAMPLE n PERCENT` 時，引擎會先對資料表取樣，再保留符合篩選條件的資料列。在小型子集上，這樣只會剩下很少資料列，所以我在這裡使用 `FULLSCAN`。

要查看最佳化工具實際載入了哪些統計資料，請開啟實際執行計劃的 XML，尋找 `OptimizerStatsUsage` 元素。
每個 `StatisticsInfo` 子元素都會列出一個統計資料物件的名稱，以及其在編譯時的修改計數。

### 篩選統計資料如何更新 {#how-filtered-statistics-are-updated}

`AUTO_UPDATE_STATISTICS` 同樣適用於篩選統計資料。問題在於計算的是甚麼。

- 統計資料頁面指出，自動更新門檻以資料表基數為基礎。
- `sys.dm_db_stats_properties` 把 `modification_counter` 描述為自上次更新以來，前導統計資料行的修改次數。
- 兩個頁面都沒有說明只計算篩選範圍內的修改，也沒有說明門檻採用篩選後的資料列數。社群測試指出，修改是按整個資料表計算，
  並與以整個資料表為基礎的門檻比較。我未能在 Microsoft Learn 上確認這一點，因此請視之為未經證實。

無論哪一種情況，實際結果都相同。小型子集上的篩選統計資料，可能在該子集已大幅變更後仍長時間過時。
請在大量載入後或按排程自行刷新重要的篩選統計資料。

```sql
UPDATE STATISTICS dbo.StatsDemoOrders ST_StatsDemoOrders_Open_OrderDate WITH FULLSCAN;
```

`sys.dm_db_stats_properties` 會傳回 `unfiltered_rows` 及 `rows`。前者是套用篩選前的資料表資料列數，後者是套用篩選後的資料列數。
上文的 `dbo.usp_UpdateModifiedStatistics` 預存程序以 `rows` 計算門檻。對篩選統計資料而言，這是子集的資料列數，
因此腳本會比以整個資料表為基礎的門檻更早選中它們。

如果篩選條件不符合任何資料列，統計資料物件便不會包含資料，其更新日期為 NULL。

### 限制 {#limitations}

篩選述詞使用簡單的比較邏輯。

- 每個條件是 `column operator constant` 或 `column IN (constant, ...)`，條件之間以 `AND` 連接。文件記載的語法沒有 `OR`、`LIKE`
  或 `BETWEEN`，因此範圍請寫成以 `AND` 連接的兩個比較。
- 運算子為 `IS`、`IS NOT`、`=`、`<>`、`!=`、`>`、`>=`、`!>`、`<`、`<=` 及 `!<`。
- 不可與 NULL 常值比較。請使用 `IS NULL` 或 `IS NOT NULL`。
- 篩選條件不可參照計算資料行、UDT 資料行、空間資料行或 `hierarchyid` 資料行。
- 所有篩選資料行必須與統計資料位於同一資料表。
- 統計資料不可包含 `xml`、全文檢索或 FILESTREAM 資料行。
- 你不能刪除、重新命名或修改篩選統計資料述詞所參照的資料行。`sys.sql_expression_dependencies` 會追蹤這些資料行。

由 SQL Server 2022 起，新建及移轉的資料庫預設啟用 `AUTO_DROP` 選項。Azure SQL Database 及 Azure SQL Managed Instance
亦提供此選項。啟用 `AUTO_DROP` 的手動統計資料，行為與自動建立的統計資料相同，會在結構描述變更時被刪除，而不會阻擋變更。
參考頁面沒有說明這與上述篩選統計資料的資料行規則如何互相影響。我未曾測試，因此在變更結構描述前請先檢查 `sys.stats.auto_drop`。

### 參數化查詢 {#parameterized-queries}

只有當查詢述詞落在篩選範圍內，篩選統計資料才有幫助。對於篩選索引，Microsoft 指出查詢的 `WHERE` 子句應是索引篩選條件的子集。
像 `Status = 1` 這樣的常值，在編譯時便清楚表明這一點，區域變數則不然。統計資料頁面指出，最佳化工具在建立執行計劃時並不知道區域變數的值。

預存程序及 `sp_executesql` 中的參數會在首次編譯時被探查，但執行計劃會被快取並重用於其他值。社群資料指出，
篩選統計資料及篩選索引因此經常在參數化述詞上被忽略。在我查閱的頁面中，Microsoft Learn 並未就篩選統計資料說明這一點，
因此請視之為未經證實，並以 `OptimizerStatsUsage` 在你自己的執行計劃中確認。

```sql
DECLARE @Status tinyint = 1;

-- The value of @Status is unknown when this plan is compiled
SELECT COUNT(*)
FROM dbo.StatsDemoOrders
WHERE Status = @Status
  AND OrderDate >= DATEADD(DAY, -7, CAST('20261226' AS date));

-- OPTION (RECOMPILE) compiles with the current value of @Status
SELECT COUNT(*)
FROM dbo.StatsDemoOrders
WHERE Status = @Status
  AND OrderDate >= DATEADD(DAY, -7, CAST('20261226' AS date))
OPTION (RECOMPILE);

-- The literal filter is always true for the statistics, whatever @Status holds
SELECT COUNT(*)
FROM dbo.StatsDemoOrders
WHERE Status IN (1, 2)
  AND Status = @Status
  AND OrderDate >= DATEADD(DAY, -7, CAST('20261226' AS date));
```

- Query hints 參考頁面指出，`RECOMPILE` 會以區域變數及參數的目前值建立暫時的執行計劃，並在查詢執行後捨棄。
  代價是每次執行都要編譯。Microsoft 指出，對某些應用程式而言這可能耗時過長。
- 以常值重複篩選條件是篩選索引的常見做法，適用於程式碼路徑只會讀取該子集的情況。我未在 Microsoft Learn 找到相關說明。

### 列出及刪除統計資料 {#listing-and-dropping-statistics}

以下查詢列出篩選及使用者建立的統計資料，連同其篩選條件、大小及新舊程度。
屬於篩選索引的篩選統計資料會顯示 `has_filter = 1` 及 `user_created = 0`。

```sql
SELECT
    OBJECT_SCHEMA_NAME(s.object_id) AS schema_name,
    OBJECT_NAME(s.object_id)        AS table_name,
    s.name                          AS stats_name,
    s.user_created,
    s.has_filter,
    s.filter_definition,
    s.auto_drop,                    -- remove this line on SQL Server 2019
    sp.last_updated,
    sp.rows,
    sp.unfiltered_rows,
    sp.rows_sampled,
    sp.modification_counter
FROM sys.stats AS s
JOIN sys.objects AS o
  ON o.object_id = s.object_id
OUTER APPLY sys.dm_db_stats_properties(s.object_id, s.stats_id) AS sp
WHERE o.is_ms_shipped = 0
  AND (s.has_filter = 1 OR s.user_created = 1)
ORDER BY schema_name, table_name, stats_name;
```

`auto_drop` 資料行由 SQL Server 2022 起提供，Azure SQL 亦有此資料行。沒有篩選條件的統計資料，其 `filter_definition` 為 NULL。

請以 `DROP STATISTICS` 刪除不再需要的統計資料，這需要資料表的 `ALTER` 權限。它不能刪除索引的統計資料，
這些統計資料會在索引存在期間一直保留。Microsoft 提醒，刪除統計資料可能改變最佳化工具選擇的執行計劃。

```sql
DROP STATISTICS dbo.StatsDemoOrders.ST_StatsDemoOrders_Open_OrderDate,
                dbo.StatsDemoOrders.ST_StatsDemoOrders_Country_Region;

-- Remove the demo table
DROP TABLE IF EXISTS dbo.StatsDemoOrders;
```

## 碎片與頁面密度 {#fragmentation-and-page-density}

兩種不同的狀況都被稱為碎片。

- **邏輯碎片。** 葉層頁面依索引鍵排列的邏輯次序，不再與實體次序一致。完整掃描及範圍掃描因而需要許多細小的 IO 要求，而非少數大型要求。
  只有在儲存裝置的循序 IO 效能優於隨機 IO，而且頁面需要從儲存裝置讀取時，這才會增加成本。已在緩衝集區中的頁面不受影響。
- **頁面密度偏低。** 頁面分割或刪除後，頁面只有部分填滿。同樣的資料列需要更多頁面，即是更多 IO、更多緩衝集區記憶體，有時還會增加
  B-tree 層數。最佳化工具亦以頁面數估算執行計劃成本，因此密度下降可能改變執行計劃的選擇。

Microsoft 指出，在許多工作負載中，提高頁面密度比減少碎片帶來更大的正面影響。填滿因數會刻意降低頁面密度。除非索引出現大量頁面分割，
例如前導資料行儲存隨機 GUID 值且經常修改的索引，否則 Microsoft 不建議使用 100 或 0 以外的填滿因數。

### Microsoft 指引的轉變 {#what-changed-in-microsoft-guidance}

較舊的線上叢書頁面及許多維護腳本使用兩個固定門檻。碎片介乎百分之五至三十時重新組織，高於百分之三十時重建。這些數字至今仍是一些流行腳本的預設值。

現行的 Microsoft 頁面〈Optimize index maintenance to improve query performance and reduce resource consumption〉已不再提供固定門檻。
它指出維護決策不應只依據固定的碎片或頁面密度門檻。它建議的策略如下。

- 不要假設索引維護一定能改善你的工作負載，請實際量度。
- 比較維護前後的查詢效能，例如使用 Query Store。
- 先嘗試更新統計資料。許多歸功於重建的改善，其實來自重建時執行的統計資料更新。統計資料更新往往只需數分鐘，重建則可能需要數小時。
- 長期追蹤碎片、頁面密度及查詢效能。只維護效能退化的查詢所依賴的索引，而非所有索引。
- 在使用量低的時段執行維護，並定期檢討策略。

## 量度碎片 {#measuring-fragmentation}

`sys.dm_db_index_physical_stats` 量度資料列存放區索引。掃描模式決定成本及詳細程度。

| 模式 | 讀取的頁面 | `avg_page_space_used_in_percent` |
| --- | --- | --- |
| `LIMITED`（預設） | 頁面最少。索引只讀取葉層以上的層級。最快。 | NULL |
| `SAMPLED` | 索引少於 10,000 個頁面時讀取全部頁面，否則讀取約百分之一。 | 估計值 |
| `DETAILED` | 每一層的每一個頁面。最慢。 | 精確值 |

`LIMITED` 會傳回邏輯碎片，但不包括頁面密度，因此例行檢查請使用 `SAMPLED`。

```sql
-- Leaf level fragmentation and page density for rowstore indexes in the current database
SELECT
    OBJECT_SCHEMA_NAME(ips.object_id)  AS schema_name,
    OBJECT_NAME(ips.object_id)         AS table_name,
    i.name                             AS index_name,
    ips.index_type_desc,
    ips.partition_number,
    ips.page_count,
    CAST(ips.avg_fragmentation_in_percent   AS decimal(5, 1)) AS fragmentation_pct,
    CAST(ips.avg_page_space_used_in_percent AS decimal(5, 1)) AS page_density_pct,
    i.fill_factor
FROM sys.dm_db_index_physical_stats(DB_ID(), NULL, NULL, NULL, 'SAMPLED') AS ips
JOIN sys.indexes AS i
  ON i.object_id = ips.object_id
 AND i.index_id  = ips.index_id
WHERE i.type IN (1, 2)                          -- rowstore clustered and nonclustered
  AND ips.index_level = 0                       -- leaf level
  AND ips.alloc_unit_type_desc = N'IN_ROW_DATA'
  AND ips.page_count >= 1000                    -- small indexes rarely matter
ORDER BY ips.page_count DESC;
```

在正式環境執行前需要知道的事項。

- 此函數會取得意圖共用（IS）鎖定。在可讀取的次要複本上，它可能封鎖重做。
- 資料庫、物件、索引或分割區參數為 NULL 時代表全部。拼錯的名稱經 `OBJECT_ID()` 傳回 NULL，會在不知不覺間變成掃描所有物件。
- Azure SQL Database 不支援跨資料庫呼叫。請以 `DB_ID()` 指定目前資料庫。
- 需要 `VIEW DATABASE STATE` 權限，在 SQL Server 2022 及以後版本則為 `VIEW DATABASE PERFORMANCE STATE`，或物件的 `CONTROL` 權限。
- 小型索引經常顯示維護無法消除的高碎片，而掃描它們的成本幾乎可以忽略。1,000 個頁面的篩選是常見慣例，並非文件記載的限制。

### 量度資料行存放區索引 {#measuring-columnstore-indexes}

對於資料行存放區索引，碎片指已壓縮資料列群組中已刪除資料列所佔的比例。

```sql
-- Deleted rows as a share of compressed rows, per columnstore partition
SELECT
    OBJECT_SCHEMA_NAME(rg.object_id) AS schema_name,
    OBJECT_NAME(rg.object_id)        AS table_name,
    i.name                           AS index_name,
    rg.partition_number,
    SUM(rg.total_rows)               AS total_rows,
    SUM(rg.deleted_rows)             AS deleted_rows,
    CAST(100.0 * SUM(rg.deleted_rows) / NULLIF(SUM(rg.total_rows), 0) AS decimal(5, 1)) AS deleted_pct
FROM sys.dm_db_column_store_row_group_physical_stats AS rg
JOIN sys.indexes AS i
  ON i.object_id = rg.object_id
 AND i.index_id  = rg.index_id
WHERE rg.state_desc = N'COMPRESSED'
GROUP BY rg.object_id, i.name, rg.partition_number
ORDER BY deleted_pct DESC;
```

對於非叢集資料行存放區索引，Microsoft 的範例亦會加上 `sys.internal_partitions` 中刪除緩衝區的資料列。

## REORGANIZE 與 REBUILD 的比較 {#reorganize-versus-rebuild}

| 方面 | REORGANIZE | REBUILD |
| --- | --- | --- |
| 可用性 | 一律線上 | 預設為離線。`ONLINE = ON` 需要 Enterprise 版本或 Azure SQL。 |
| 工作 | 就地重新排序及壓縮葉層頁面 | 建立索引的新副本 |
| 統計資料 | 不會更新 | 更新索引統計資料，詳見下表 |
| 取消時 | 保留已完成的工作 | 回復，除非使用 `RESUMABLE = ON` |
| 空間 | 額外空間很少，但需要同一資料檔案內的可用空間 | 需要容納索引第二份副本的空間 |
| 交易記錄 | 在碎片嚴重的索引上可能多於重建 | 在簡單或大量記錄復原模式下可採用最低限度記錄 |

### REORGANIZE {#reorganize}

- 一律線上執行。Microsoft 建議以它作為成本較低的選項。
- 整理葉層碎片，並按填滿因數壓縮頁面。它不處理 B-tree 的上層。
- `LOB_COMPACTION = ON` 是預設值，亦會壓縮大型物件資料行。
- 索引必須設定 `ALLOW_PAGE_LOCKS = ON`。
- 需要存放索引的資料檔案內有可用空間，否則作業會以錯誤 1105 失敗。
- 取消時保留已完成的工作。
- 請在明確交易以外執行。在明確交易內，它會持有限制更多的鎖定。
- 它不會更新統計資料。請隨後對同一索引執行 `UPDATE STATISTICS`。

```sql
ALTER INDEX IX_Orders_OrderDate ON sales.Orders REORGANIZE;
UPDATE STATISTICS sales.Orders IX_Orders_OrderDate;

-- One partition of a partitioned index
ALTER INDEX IX_Orders_OrderDate ON sales.Orders REORGANIZE PARTITION = 12;
```

### REBUILD {#rebuild}

- 建立索引的新副本。它消除每一層的碎片，並按填滿因數壓縮頁面。
- 離線重建在整個作業期間持有結構描述修改鎖定，會封鎖資料表上的查詢。線上重建只在開始及結束時需要短暫鎖定。
- 較高的 `MAXDOP` 可縮短重建時間，但使用更多 CPU。
- 不可繼續的重建是單一交易。在完整復原模式下，交易認可之前，記錄無法截斷至其起點之後，可用性群組複本亦必須接收全部記錄。
  請按最大的索引規劃記錄大小及記錄備份。
- 你不能同時以線上方式重建同一資料表上的兩個索引。不過可以同時重新組織同一資料表上的不同索引。

重建對索引統計資料的影響。

| 重建類型 | 索引統計資料 |
| --- | --- |
| 非分割，不可繼續 | 以完整掃描更新 |
| 可繼續 | 以預設取樣或保存的取樣率更新 |
| 分割，全部分割區，不可繼續 | 以預設取樣更新 |
| 單一分割區，不可繼續 | 不會更新 |
| 單一分割區，可繼續 | 以取樣方式更新整個索引 |

重建永遠不會更新不屬於索引的資料行統計資料。

```sql
-- Offline rebuild. Use a fill factor below 100 only for indexes with frequent page splits.
ALTER INDEX IX_Orders_CustomerID ON sales.Orders
REBUILD WITH (FILLFACTOR = 90, SORT_IN_TEMPDB = ON, MAXDOP = 4);

-- Online rebuild that waits at low priority and cancels itself after 5 minutes of blocking
ALTER INDEX IX_Orders_OrderDate ON sales.Orders
REBUILD WITH (
    ONLINE = ON (WAIT_AT_LOW_PRIORITY (MAX_DURATION = 5 MINUTES, ABORT_AFTER_WAIT = SELF)),
    MAXDOP = 4
);

-- Rebuild one partition online
ALTER INDEX IX_Orders_OrderDate ON sales.Orders
REBUILD PARTITION = 12 WITH (ONLINE = ON);
```

選項說明。

- `SORT_IN_TEMPDB = ON` 把中間排序結果放在 tempdb，而非使用者資料庫。預設為 OFF。在 Azure SQL Database Hyperscale 中，
  除非重建是可繼續的，否則它一律啟用。
- `WAIT_AT_LOW_PRIORITY` 控制線上重建需要等待短暫鎖定時的行為。`ABORT_AFTER_WAIT = NONE` 以一般優先順序繼續等待，`SELF` 取消重建，
  `BLOCKERS` 終止造成封鎖的工作階段。`SELF` 不可與 `MAX_DURATION = 0` 同時使用。
- `STATISTICS_NORECOMPUTE = ON` 在重建後關閉該索引的自動統計資料更新。重建本身仍會更新統計資料。

### 線上及可繼續的重建 {#online-and-resumable-rebuilds}

在 SQL Server 中，線上及可繼續的索引作業屬於版本功能。

| 平台 | `ONLINE = ON` | `RESUMABLE = ON` |
| --- | --- | --- |
| SQL Server 2019、2022 及 2025 Enterprise | 是 | 是 |
| Developer 及 Evaluation（2025 為 Enterprise Developer） | 是 | 是 |
| Standard 及 Express，以及 2019 和 2022 的 Web | 否 | 否 |
| Standard Developer（2025） | 否 | 否 |
| Azure SQL Database | 是 | 是 |
| Azure SQL Managed Instance | 是 | 是 |

部分索引在任何版本都無法線上重建，包括 XML 及空間索引、本機暫存資料表上的索引、檢視表上最初的唯一叢集索引、已停用的叢集索引，
以及含有 `image`、`ntext` 或 `text` 資料行的資料表上的叢集索引。

可繼續的重建可以暫停及繼續，並能在容錯移轉後存續。它必須配合 `ONLINE = ON`，不可與 `ALTER INDEX ALL`、`SORT_IN_TEMPDB = ON`
或明確交易同時使用。它整體使用的記錄比一般線上重建少，並允許在執行期間截斷記錄。暫停的作業會保留部分已建立索引所佔的空間。

```sql
-- Resumable online rebuild that pauses itself after 60 minutes
ALTER INDEX IX_Orders_CustomerID ON sales.Orders
REBUILD WITH (ONLINE = ON, RESUMABLE = ON, MAX_DURATION = 60 MINUTES, MAXDOP = 2);

-- Progress of resumable operations in the current database
SELECT OBJECT_NAME(object_id) AS table_name,
       name                   AS index_name,
       state_desc,
       percent_complete,
       start_time,
       last_pause_time
FROM sys.index_resumable_operations;

-- Pause, resume with a different MAXDOP, or give up
ALTER INDEX IX_Orders_CustomerID ON sales.Orders PAUSE;
ALTER INDEX IX_Orders_CustomerID ON sales.Orders RESUME WITH (MAXDOP = 4);
ALTER INDEX IX_Orders_CustomerID ON sales.Orders ABORT;
```

由 SQL Server 2019 起，資料庫範圍設定 `ELEVATE_ONLINE` 及 `ELEVATE_RESUMABLE` 可在陳述式沒有指定時，令符合資格的索引作業以線上或可繼續方式執行。

### 資料行存放區維護 {#columnstore-maintenance}

- 由 SQL Server 2019 起，以及在 Azure SQL Database 及 Azure SQL Managed Instance 中，背景合併工作會壓縮差異資料列群組，並合併或清理資料列群組。
  Microsoft 指出這令 `REORGANIZE` 在大部分情況下變得不必要。
- `REORGANIZE` 會從已刪除資料列佔百分之十或以上的資料列群組中移除已刪除資料列，並把細小的資料列群組合併為最多 1,048,576 個資料列的資料列群組。
- `COMPRESS_ALL_ROW_GROUPS = ON` 強制把開啟及已關閉的差異資料列群組轉為已壓縮資料列群組，在大量載入後很有用。
- 自 SQL Server 2016 起，甚少需要重建資料行存放區索引。叢集資料行存放區索引的線上重建由 SQL Server 2019 開始提供。在 2017 及更早版本，
  資料行存放區重建是離線作業。

```sql
ALTER INDEX CCI_OrderLines ON sales.OrderLines REORGANIZE;

ALTER INDEX CCI_OrderLines ON sales.OrderLines
REORGANIZE WITH (COMPRESS_ALL_ROW_GROUPS = ON);
```

## 試行維護腳本 {#a-dry-run-maintenance-script}

以下腳本量度目前資料庫中每個資料列存放區索引，為每個索引或分割區選擇 `REORGANIZE`、`REBUILD` 或不處理，並列印指令。
在你設定 `@DryRun = 0` 之前，它不會執行任何操作。版本支援時它會使用線上重建，並在所選作業不會更新索引統計資料時加上 `UPDATE STATISTICS`。

這些門檻只是此腳本的範例起始值，並非 Microsoft 的建議。請以你自己在維護前後量度所得的數值取代。

```sql
SET NOCOUNT ON;

-- Example starting values for this script. They are not Microsoft recommendations.
DECLARE @DryRun            bit    = 1;     -- 1 prints, 0 executes
DECLARE @MinPageCount      bigint = 1000;
DECLARE @ReorgFragPct      float  = 10;
DECLARE @RebuildFragPct    float  = 50;
DECLARE @ReorgDensityPct   float  = 85;
DECLARE @RebuildDensityPct float  = 70;
DECLARE @MaxDop            int    = 4;

-- EngineEdition 3 = Enterprise, Enterprise Developer, Developer, Evaluation
-- EngineEdition 5 = Azure SQL Database, 8 = Azure SQL Managed Instance
DECLARE @Online nvarchar(3) =
    CASE WHEN CAST(SERVERPROPERTY('EngineEdition') AS int) IN (3, 5, 8)
         THEN N'ON' ELSE N'OFF' END;

DROP TABLE IF EXISTS #plan;
DROP TABLE IF EXISTS #commands;

-- 1. Measure leaf level fragmentation and page density
SELECT
    QUOTENAME(OBJECT_SCHEMA_NAME(ips.object_id)) + N'.'
        + QUOTENAME(OBJECT_NAME(ips.object_id)) AS table_name,
    QUOTENAME(i.name)                           AS index_name,
    ips.partition_number,
    pc.partition_count,
    ips.page_count,
    ips.avg_fragmentation_in_percent            AS frag_pct,
    ips.avg_page_space_used_in_percent          AS density_pct,
    i.allow_page_locks,
    CAST(N'NONE' AS nvarchar(10))               AS action
INTO #plan
FROM sys.dm_db_index_physical_stats(DB_ID(), NULL, NULL, NULL, 'SAMPLED') AS ips
JOIN sys.indexes AS i
  ON i.object_id = ips.object_id
 AND i.index_id  = ips.index_id
CROSS APPLY (
    SELECT COUNT(*) AS partition_count
    FROM sys.partitions AS p
    WHERE p.object_id = i.object_id
      AND p.index_id  = i.index_id
) AS pc
WHERE i.type IN (1, 2)                          -- rowstore clustered and nonclustered
  AND i.is_disabled = 0
  AND ips.index_level = 0
  AND ips.alloc_unit_type_desc = N'IN_ROW_DATA'
  AND ips.page_count >= @MinPageCount
  AND OBJECTPROPERTY(ips.object_id, 'IsMsShipped') = 0;

-- 2. Choose an action per index or partition
UPDATE #plan
SET action = CASE
        WHEN frag_pct >= @RebuildFragPct OR density_pct < @RebuildDensityPct THEN N'REBUILD'
        WHEN frag_pct >= @ReorgFragPct  OR density_pct < @ReorgDensityPct  THEN N'REORGANIZE'
        ELSE N'NONE'
    END;

-- REORGANIZE needs page locks. Leave those indexes for a manual decision.
UPDATE #plan
SET action = N'SKIP'
WHERE action = N'REORGANIZE'
  AND allow_page_locks = 0;

-- 3. Build the commands, largest indexes first
CREATE TABLE #commands
(
    id      int IDENTITY(1, 1) PRIMARY KEY,
    command nvarchar(max) NOT NULL
);

INSERT INTO #commands (command)
SELECT N'ALTER INDEX ' + index_name + N' ON ' + table_name + N' ' + action
     + CASE WHEN partition_count > 1
            THEN N' PARTITION = ' + CAST(partition_number AS nvarchar(10))
            ELSE N'' END
     + CASE WHEN action = N'REBUILD'
            THEN N' WITH (ONLINE = ' + @Online
               + N', MAXDOP = ' + CAST(@MaxDop AS nvarchar(10)) + N')'
            ELSE N'' END
     + N';'
FROM #plan
WHERE action IN (N'REBUILD', N'REORGANIZE')
ORDER BY page_count DESC;

-- REORGANIZE and single partition rebuilds leave index statistics untouched
INSERT INTO #commands (command)
SELECT DISTINCT N'UPDATE STATISTICS ' + table_name + N' ' + index_name + N';'
FROM #plan
WHERE action = N'REORGANIZE'
   OR (action = N'REBUILD' AND partition_count > 1);

INSERT INTO #commands (command)
SELECT N'-- Skipped ' + table_name + N' ' + index_name + N' because ALLOW_PAGE_LOCKS is OFF'
FROM #plan
WHERE action = N'SKIP';

-- 4. Print every command and execute only when @DryRun = 0
DECLARE @id  int = 1,
        @max int = (SELECT MAX(id) FROM #commands),
        @sql nvarchar(max);

WHILE @id <= @max
BEGIN
    SELECT @sql = command FROM #commands WHERE id = @id;
    PRINT @sql;

    IF @DryRun = 0 AND LEFT(@sql, 2) <> N'--'
        EXEC sys.sp_executesql @sql;

    SET @id += 1;
END;
```

切換至 `@DryRun = 0` 之前，請檢查以下各點。

- 在 Standard 版本上，腳本會列印 `ONLINE = OFF`。這些重建會封鎖資料表，因此只應在維護時段執行。
- 對於上一節列出的索引類型，線上重建會失敗。請把它們從清單移除，或以離線方式重建。
- 分割索引按分割區處理。分割區層級的重建不會更新統計資料，因此腳本會為這些索引加上 `UPDATE STATISTICS`。
- 在此腳本之後執行前面章節的統計資料預存程序，讓資料行統計資料亦得到刷新。

## 排程維護 {#scheduling-maintenance}

適用於任何排程工具的一般規則。

- 在使用量最低的時段執行維護。它會與工作負載爭用 CPU、IO 及交易記錄。
- 在重新組織索引之後更新統計資料，因為 `REORGANIZE` 不會改動統計資料。不要再次刷新剛由完整重建以完整掃描更新的索引統計資料。
- 保留列印的指令及作業輸出。它們記錄了執行過甚麼及所需時間。
- 錯開大型資料庫及共用彈性集區的資料庫的維護時間。

### SQL Server Agent 與 Managed Instance {#sql-server-agent-and-managed-instance}

在 SQL Server 及 Azure SQL Managed Instance 上，由 SQL Server Agent 執行維護作業。在 Managed Instance 上，Agent 服務一律在執行中。
以下作業每晚執行本文的統計資料預存程序。

```sql
USE msdb;
GO

EXEC dbo.sp_add_job
    @job_name    = N'contoso statistics maintenance',
    @description = N'Updates statistics that passed half of the automatic threshold';

EXEC dbo.sp_add_jobstep
    @job_name      = N'contoso statistics maintenance',
    @step_name     = N'Update modified statistics',
    @subsystem     = N'TSQL',
    @database_name = N'contoso',
    @command       = N'EXEC dbo.usp_UpdateModifiedStatistics @DryRun = 0;';

EXEC dbo.sp_add_schedule
    @schedule_name     = N'Daily 02:30',
    @freq_type         = 4,       -- daily
    @freq_interval     = 1,       -- every day
    @active_start_time = 023000;  -- HHMMSS

EXEC dbo.sp_attach_schedule
    @job_name      = N'contoso statistics maintenance',
    @schedule_name = N'Daily 02:30';

EXEC dbo.sp_add_jobserver
    @job_name = N'contoso statistics maintenance';
GO
```

請在多次試行，並以 Query Store 比較維護前後的效能後，才把索引腳本加入為第二個步驟。

### Azure SQL Database {#azure-sql-database}

Azure SQL Database 沒有 SQL Server Agent，請改用彈性作業。我的 [Azure SQL 彈性作業](/docs/cloud/azure/azure-sql-elastic-jobs)筆記更詳細地介紹代理程式、目標群組、驗證及作業記錄。

- 彈性作業代理程式是一項 Azure 資源。它把作業、排程及記錄儲存在作業資料庫中，作業資料庫是 Azure SQL Database 中一個現有的資料庫。
- 作業對目標群組執行 T-SQL。目標群組可包含個別資料庫、某伺服器上的所有資料庫或某彈性集區中的所有資料庫，成員在執行時才解析。
- 代理程式以 Microsoft Entra 受控識別或資料庫範圍認證向目標驗證。
- 彈性作業中的所有時間均為 UTC。
- 彈性作業代理程式另有費用。

```sql
-- Run in the elastic job database. The agent uses a Microsoft Entra managed identity,
-- so no @credential_name is passed to sp_add_jobstep.
EXEC jobs.sp_add_target_group @target_group_name = N'ContosoDatabases';

EXEC jobs.sp_add_target_group_member
    @target_group_name = N'ContosoDatabases',
    @target_type       = N'SqlDatabase',
    @server_name       = N'contoso-sql.database.windows.net',
    @database_name     = N'contoso';

EXEC jobs.sp_add_job
    @job_name                = N'ContosoStatisticsMaintenance',
    @description             = N'Update modified statistics',
    @enabled                 = 1,
    @schedule_interval_type  = N'Days',
    @schedule_interval_count = 1;

EXEC jobs.sp_add_jobstep
    @job_name          = N'ContosoStatisticsMaintenance',
    @command           = N'EXEC dbo.usp_UpdateModifiedStatistics @DryRun = 0;',
    @target_group_name = N'ContosoDatabases';
```

當作業需要 T-SQL 以外的邏輯時，執行 PowerShell 的 Azure Automation Runbook 是另一個選擇。

### Ola Hallengren 維護方案 {#ola-hallengren-maintenance-solution}

許多團隊不會自行編寫這些腳本。Ola Hallengren 的 [SQL Server Maintenance Solution](https://ola.hallengren.com/)
是一個免費且廣泛使用的社群專案。其 `IndexOptimize` 預存程序處理 SQL Server 及 Azure SQL Managed Instance 上的索引及統計資料維護，
另有獨立腳本支援 Azure SQL Database。它是社群工具，並非 Microsoft 產品。

排程之前請先檢查它的預設值。

- `@FragmentationLevel1 = 5` 及 `@FragmentationLevel2 = 30` 是舊有的線上叢書門檻。
- `@UpdateStatistics` 預設為 NULL，即不維護統計資料。請明確設定。
- `@Execute = 'N'` 只列印指令而不執行，可作試行之用。

```sql
-- Statistics only, modified statistics only, print without running
EXECUTE dbo.IndexOptimize
    @Databases              = 'USER_DATABASES',
    @FragmentationLow       = NULL,
    @FragmentationMedium    = NULL,
    @FragmentationHigh      = NULL,
    @UpdateStatistics       = 'ALL',
    @OnlyModifiedStatistics = 'Y',
    @Execute                = 'N';
```

## Azure SQL 注意事項 {#azure-sql-notes}

- **自動調整不會維護索引。** 在 Azure SQL Database 中，自動調整選項為 `CREATE_INDEX`、`DROP_INDEX` 及 `FORCE_LAST_GOOD_PLAN`。
  Azure 預設只啟用 `FORCE_LAST_GOOD_PLAN`。Azure SQL Managed Instance 只支援 `FORCE_LAST_GOOD_PLAN`。這些選項都不會重新組織或重建索引，
  因此統計資料及索引維護仍是你的責任。
- **資源管理。** 維護與工作負載爭用相同的 CPU、IO 及記錄限制。大型重建可令交易記錄 IO 達到限制的百分之一百。在彈性集區中，
  它亦會影響集區內的其他資料庫。
- **記錄速率限制。** Azure SQL Database 會限制索引建立等作業的記錄產生速率。重建觸及限制時，工作階段會等待 `LOG_RATE_GOVERNOR`
  或 `POOL_LOG_RATE_GOVERNOR`。Azure SQL Managed Instance 有執行個體層級的記錄寫入輸送量限制，並隨 vCore 數目增加。
- **複本。** 大型重建會令異地複寫複本及高可用性複本落後，亦可能取消可讀取複本上的長時間查詢。
- **優先選擇重新組織、線上及可繼續。** Microsoft 建議重新組織，或以 `RESUMABLE = ON` 進行線上重建，讓容錯移轉或暫停不會令已完成的工作白費。
- **自動索引壓縮。** Microsoft 的索引維護頁面提出自動索引壓縮，作為傳統重新組織及重建以外的低負擔選擇。依賴它之前，請先閱讀該頁面了解其目前的可用情況。
- **儲存裝置。** 大部分 Azure SQL 儲存裝置的循序 IO 與隨機 IO 差異很小，因此消除邏輯碎片的效益亦較低。

在 Azure SQL Database 執行重建期間，請監察記錄壓力。

```sql
-- Recent resource use, one row per 15 seconds
SELECT TOP (40)
       end_time,
       avg_cpu_percent,
       avg_data_io_percent,
       avg_log_write_percent
FROM sys.dm_db_resource_stats
ORDER BY end_time DESC;

-- Sessions currently throttled by log rate governance
SELECT session_id, command, wait_type, wait_time, percent_complete
FROM sys.dm_exec_requests
WHERE wait_type IN (N'LOG_RATE_GOVERNOR', N'POOL_LOG_RATE_GOVERNOR');
```

## 檢查清單 {#checklist}

| 應該 | 不應該 |
| --- | --- |
| 保持 `AUTO_CREATE_STATISTICS` 及 `AUTO_UPDATE_STATISTICS` 啟用。 | 在沒有替代作業的情況下關閉自動更新或使用 `NORECOMPUTE`。 |
| 在重建索引之前先嘗試更新統計資料。 | 在其實是統計資料更新發揮作用時，以為是重建修正了查詢。 |
| 只更新有實質修改的統計資料。 | 每小時對每個資料表執行 `UPDATE STATISTICS ... WITH FULLSCAN`。 |
| 以 `SAMPLED` 模式量度，以便看到頁面密度。 | 只依賴 `LIMITED` 模式及邏輯碎片。 |
| 以 `page_count` 篩走小型索引。 | 把維護時間花在只有數十個頁面的索引上。 |
| 以 Query Store 比較維護前後的查詢效能。 | 未檢查效益便照搬百分之五及三十的固定門檻。 |
| 除非索引經常出現頁面分割，否則保持填滿因數為 100 或 0。 | 對整個資料庫降低填滿因數。 |
| 在 `REORGANIZE` 之後執行 `UPDATE STATISTICS`。 | 以為 `REORGANIZE` 會刷新統計資料。 |
| 在版本或平台支援時使用線上及可繼續的重建。 | 在辦公時間對繁忙的資料表執行離線重建。 |
| 先以試行方式列印指令。 | 在正式環境排程一個你未曾閱讀的腳本。 |
| 按最大的重建規劃交易記錄大小。 | 在維護期間忽略記錄增長、記錄備份及複本延遲。 |
| 當資料行組合或子集的估計有誤時，建立多資料行或篩選統計資料，並以 `FULLSCAN` 刷新。 | 對小型子集上的篩選統計資料只依賴自動更新。 |
| 在 Azure SQL Database 使用彈性作業。 | 在 Azure SQL Database 尋找 SQL Server Agent。 |

## 參考資料

- [Optimize index maintenance to improve query performance and reduce resource consumption](https://learn.microsoft.com/en-us/sql/relational-databases/indexes/reorganize-and-rebuild-indexes)
- [Statistics](https://learn.microsoft.com/en-us/sql/relational-databases/statistics/statistics)
- [UPDATE STATISTICS (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/statements/update-statistics-transact-sql)
- [sp_updatestats (Transact-SQL)](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-updatestats-transact-sql)
- [sys.dm_db_stats_properties (Transact-SQL)](https://learn.microsoft.com/en-us/sql/relational-databases/system-dynamic-management-objects/sys-dm-db-stats-properties-transact-sql)
- [sys.stats (Transact-SQL)](https://learn.microsoft.com/en-us/sql/relational-databases/system-catalog-views/sys-stats-transact-sql)
- [DBCC SHOW_STATISTICS (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/database-console-commands/dbcc-show-statistics-transact-sql)
- [CREATE STATISTICS (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/statements/create-statistics-transact-sql)
- [DROP STATISTICS (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/statements/drop-statistics-transact-sql)
- [Create filtered indexes](https://learn.microsoft.com/en-us/sql/relational-databases/indexes/create-filtered-indexes)
- [Query hints (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/queries/hints-transact-sql-query)
- [ALTER DATABASE SET options (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/statements/alter-database-transact-sql-set-options)
- [ALTER INDEX (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/statements/alter-index-transact-sql)
- [sys.dm_db_index_physical_stats (Transact-SQL)](https://learn.microsoft.com/en-us/sql/relational-databases/system-dynamic-management-objects/sys-dm-db-index-physical-stats-transact-sql)
- [Perform index operations online](https://learn.microsoft.com/en-us/sql/relational-databases/indexes/perform-index-operations-online)
- [Guidelines for online index operations](https://learn.microsoft.com/en-us/sql/relational-databases/indexes/guidelines-for-online-index-operations)
- [Editions and supported features of SQL Server 2025](https://learn.microsoft.com/en-us/sql/sql-server/editions-and-components-of-sql-server-2025)
- [Editions and supported features of SQL Server 2022](https://learn.microsoft.com/en-us/sql/sql-server/editions-and-components-of-sql-server-2022)
- [SERVERPROPERTY (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/functions/serverproperty-transact-sql)
- [Elastic jobs in Azure SQL Database](https://learn.microsoft.com/en-us/azure/azure-sql/database/elastic-jobs-overview)
- [Create and manage elastic jobs by using T-SQL](https://learn.microsoft.com/en-us/azure/azure-sql/database/elastic-jobs-tsql-create-manage)
- [Automate management tasks in Azure SQL Managed Instance with SQL Agent jobs](https://learn.microsoft.com/en-us/azure/azure-sql/managed-instance/job-automation-managed-instance)
- [Automatic tuning in Azure SQL Database and Azure SQL Managed Instance](https://learn.microsoft.com/en-us/azure/azure-sql/database/automatic-tuning-overview)
- [Resource management in Azure SQL Database](https://learn.microsoft.com/en-us/azure/azure-sql/database/resource-limits-logical-server)
- [Resource limits for Azure SQL Managed Instance](https://learn.microsoft.com/en-us/azure/azure-sql/managed-instance/resource-limits)
- [SQL Server Index and Statistics Maintenance (Ola Hallengren, community)](https://ola.hallengren.com/sql-server-index-and-statistics-maintenance.html)
- [How to create user defined filtered statistics in SQL Server (dbrnd, community)](https://www.dbrnd.com/2016/12/sql-server-how-to-create-user-defined-filtered-statistics/)
