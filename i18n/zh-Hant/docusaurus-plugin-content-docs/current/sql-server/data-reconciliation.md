---
sidebar_position: 5
description: "如何證明兩個 SQL Server 資料表仍然持有相同的資料：replication validation procedures、tablediff 工具、資料列計數、checksum 及 SHA2_256 row hash、分段比較、雙向 EXCEPT、以 linked server 或 Python 跨伺服器檢查、對帳報告資料表及排程。"
author: ShigureDD
tags:
  - SQL Server
  - Database
  - Replication
keywords:
  - sql server data reconciliation
  - sp_publication_validation
  - tablediff
  - hashbytes sha2_256
  - checksum_agg
  - except
  - compare tables sql server
  - pyodbc pandas compare
last_update:
  date: 2026/12/24 GMT+8
  author: ShigureDD
---

# Data Reconciliation

資料對帳（data reconciliation）是要證明目標持有與來源相同的資料，並在不一致時準確列出差異。目標可以是 replication Subscriber、Azure 上的遷移目標，或由 ETL job 載入 data warehouse 的資料表。每種情況的方法都一樣：先比較成本低的彙總值，收窄到有差異的範圍，然後只在必要時逐列比較。

本頁延續 [SQL Server Replication](/docs/sql-server/replication) 及 [Replication Conflicts](/docs/sql-server/replication-conflicts)。範例比較 `SQLPUB01` 上的 `SalesDb.dbo.Orders` 與 `SQLSUB01` 上的 `SalesDb_Replica.dbo.Orders`。

:::note
本頁的 T-SQL 按 Microsoft Learn 的語法編寫。使用任何腳本之前，請先在實驗環境測試，並留意它對正式環境造成的負載。
:::

## The Reconciliation Funnel

```mermaid
flowchart TD
  A["Row counts per table and per partition"] --> B{"Counts match?"}
  B -- "Yes" --> C["Aggregate hash per key range"]
  B -- "No" --> D["Find ranges with different counts"]
  C --> E{"Hashes match?"}
  E -- "Yes" --> F["Record a pass in the report table"]
  E -- "No" --> D
  D --> G["Row level diff in those ranges: missing, extra, changed"]
  G --> H["Fix: replay, fix script, tablediff, or reinitialize"]
  H --> A
```

每一層都比下一層便宜。大部分執行在頭兩層就會結束，只有在確實有問題的地方，才需要付出逐列比較的成本。

## Built-In Replication Validation

如果目標是 replication Subscriber，先使用 replication 本身已有的驗證功能。它會在 Publisher 及 Subscriber 計算資料列數目，或資料列數目加 checksum，並在 Distribution Agent 或 Merge Agent 下一次運行時比較。

```sql
-- Run at the Publisher in the publication database.
USE SalesDb;
GO
-- Transactional: all articles, row count and binary checksum.
EXEC sp_publication_validation
    @publication = N'SalesDb_Orders_Tran',
    @rowcount_only = 2,
    @full_or_fast = 2;
GO
-- Transactional: one article only.
EXEC sp_article_validation
    @publication = N'SalesDb_Orders_Tran',
    @article = N'Orders',
    @rowcount_only = 2,
    @full_or_fast = 0;
GO
-- Merge: level 3 is the value Learn recommends.
USE CrmDb;
GO
EXEC sp_validatemergepublication
    @publication = N'CrmDb_Merge',
    @level = 3;
GO
```

| 參數 | 值 |
| --- | --- |
| `@rowcount_only` | 1 只計資料列數目（預設），2 資料列數目及 binary checksum，0 與 SQL Server 7.0 相容的 checksum |
| `@full_or_fast` | 0 完整 `COUNT(*)`，1 從 `sysindexes` 快速計數（可能過時），2 有條件：先快速計數，不同時再完整計數（預設） |
| `@shutdown_agent` | 1 在最後一個 article 驗證完成後停止 Distribution Agent |
| `@level`（merge） | 1 只計資料列數目，2 資料列數目及 checksum，3 建議值 |

依賴它之前要知道的事：

- 結果寫入 agent 歷史。可在 Replication Monitor 查看（transactional 為 Distributor to Subscriber History，merge 為 Synchronization History），或在 SSMS 的 **View Synchronization Status** 查看。設定警示 **Replication: Subscriber has failed data validation** 以接收失敗通知。
- 驗證期間停止 Subscriber 上的所有更新。Publisher 上的更新可以繼續。
- 驗證只按 article 顯示通過或失敗，不會告訴你哪些資料列不同。要知道這些，請使用 tablediff 或下文的 T-SQL。
- `text`、`ntext` 及 `image` 欄位不包括在計算之內。Stored procedures 等只有 schema 的 articles 不會被驗證。
- Subscriber 上不同的資料類型（類型對應、以其他類型手動初始化）會令 checksum 驗證出現虛假失敗。
- 大型資料表的 checksum 會耗用大量 CPU。請把驗證安排在閒時進行。
- 非 SQL Server 的 Subscriber 不支援驗證。

## The tablediff Utility

`tablediff.exe` 比較兩部伺服器上的同一個資料表，報告差異，並可產生令目標與來源一致的 T-SQL 腳本。它隨 SQL Server 的 replication 元件提供，例如 SQL Server 2022 位於 `C:\Program Files\Microsoft SQL Server\160\COM`。雖然位置如此，它可用於任何兩個 SQL Server 資料表，不限於被複製的資料表。

```powershell
# Compare dbo.Orders and write a fix script. Windows authentication on both sides.
$tablediff = 'C:\Program Files\Microsoft SQL Server\160\COM\tablediff.exe'
& $tablediff `
    -sourceserver SQLPUB01 -sourcedatabase SalesDb -sourceschema dbo -sourcetable Orders `
    -destinationserver SQLSUB01 -destinationdatabase SalesDb_Replica -destinationschema dbo -destinationtable Orders `
    -c -f .\fix-orders.sql -o .\diff-orders.txt
switch ($LASTEXITCODE) {
    0 { 'Tables match' }
    1 { 'Critical error, see diff-orders.txt' }
    2 { 'Differences found, review fix-orders.sql before running it at the Subscriber' }
}
```

實用選項及限制：

- `-c` 報告欄位層級的差異，`-q` 只比較資料列數目及 schema，`-strict` 停用預設的類型對應，例如 `int` 對 `bigint`。
- `-et` 把差異寫入目標上的資料表，`-dt` 先刪除已存在的同名資料表。
- `-sourcelocked` 及 `-destinationlocked` 使用 `TABLOCK` 及 `HOLDLOCK` 以取得一致的比較，代價是阻塞寫入者。
- 來源資料表需要 primary key、identity 或 ROWGUID 欄位。不支援含 `sql_variant` 欄位的資料表。
- 修正腳本會略過 `varchar(max)`、`nvarchar(max)`、`varbinary(max)`、`timestamp`、`xml`、`text`、`ntext` 及 `image` 欄位。這些欄位要手動修正。
- 它只能在 SQL Server instances 之間使用。SQL authentication 使用 `-sourceuser` 及 `-destinationuser`，並在執行時提供密碼，而不是寫在腳本檔案中。
- 它逐列比較，所以在非常大的資料表上很慢。先用分段 T-SQL 方法找出範圍，再只對那些範圍執行 tablediff 或逐列比較。

## Row Counts per Partition

總資料列數目會掩蓋互相抵銷的錯誤，亦不會告訴你從哪裏找起。請在兩邊按業務分區（例如月份或地區）計數並比較。

```sql
-- Run on both servers and compare the output.
SELECT DATEFROMPARTS(YEAR(OrderDate), MONTH(OrderDate), 1) AS OrderMonth,
       COUNT_BIG(*) AS RowCnt,
       SUM(Amount) AS TotalAmount
FROM dbo.Orders
GROUP BY DATEFROMPARTS(YEAR(OrderDate), MONTH(OrderDate), 1)
ORDER BY OrderMonth;
```

在計數旁邊加上金額欄位的總和，是成本低的額外檢查，而且往往正是業務部門關心的數字。

## Checksums and Their Caveats

`CHECKSUM_AGG(BINARY_CHECKSUM(*))` 每組產生一個整數，速度很快：

```sql
SELECT OrderId / 10000 AS Bucket,
       COUNT_BIG(*) AS RowCnt,
       CHECKSUM_AGG(BINARY_CHECKSUM(*)) AS BucketChecksum
FROM dbo.Orders
GROUP BY OrderId / 10000
ORDER BY Bucket;
```

只把它當作快速篩選：

- 它是 32-bit 值。不同的資料可以產生相同的 checksum，而 Learn 指出值的變更不保證會改變 checksum。
- `BINARY_CHECKSUM` 會忽略 `text`、`ntext`、`image`、`xml` 及 `cursor` 等不可比較類型的欄位，而且 `nvarchar(n)` 及 `nvarchar(max)` 最多只讀取 255 個字元。第 255 個字元之後的變更不會被察覺。
- `CHECKSUM_AGG` 會忽略 NULL 值。
- `BINARY_CHECKSUM(*)` 取決於欄位次序及資料類型，所以只在兩個資料表定義完全相同時才適用。

凡是需要信賴的結果，請使用加密雜湊。

## Row Hashes with HASHBYTES

`HASHBYTES('SHA2_256', ...)` 傳回 32 bytes 的雜湊值。自 SQL Server 2016 起，只有 SHA2_256 及 SHA2_512 沒有被棄用，而舊有的 8000 bytes 輸入上限只適用於 SQL Server 2014 及以前版本。請以 `CONCAT_WS`（SQL Server 2017 及以後、Azure SQL Database 及 Managed Instance）組合輸入。

`CONCAT_WS` 會略過 NULL 參數，所以 `('A', NULL, 'B')` 及 `('A', 'B', NULL)` 都會變成 `A|B`。請以 `ISNULL` 配合哨兵值包裹每個可為 NULL 的欄位，並以明確的 style 轉換日期及小數，令兩部伺服器上的文字相同。

```sql
-- Same expression on both servers. Data types and collations must match on both sides.
CREATE OR ALTER VIEW dbo.vOrdersRowHash
AS
SELECT o.OrderId,
       HASHBYTES('SHA2_256', CONCAT_WS(N'|',
           ISNULL(CONVERT(nvarchar(20), o.CustomerId), N'~NULL~'),
           ISNULL(CONVERT(nvarchar(33), o.OrderDate, 126), N'~NULL~'),
           ISNULL(CONVERT(nvarchar(50), o.Status), N'~NULL~'),
           ISNULL(CONVERT(nvarchar(40), o.Amount), N'~NULL~')
       )) AS RowHash
FROM dbo.Orders AS o;
GO
```

會引致虛假差異的地方：

- `nvarchar` 及 `varchar` 雜湊出不同的 bytes。請把所有值轉換為相同類型。
- `datetime` 及 `datetime2` 的輸出格式不同。Style 126（ISO 8601）穩定，但前提是兩個欄位的類型及精度相同。
- `float` 及 `real` 值在複製後最後幾位數字可能不同。請明確四捨五入，或以容差比較。
- Collation：不分大小寫的比較會視 `abc` 及 `ABC` 為相等，但它們的雜湊值不同。請決定你需要哪種行為。
- 如果值可能包含分隔符 `|`，兩個不同的資料列可能產生相同的輸入字串。請選擇資料中不可能出現的分隔符，或逐欄分別雜湊。

## Chunked Comparison by Key Range

先按 key 範圍比較每段一個雜湊值。只有數目或雜湊值不同的範圍才需要逐列比較。`STRING_AGG` 配合 `WITHIN GROUP`（SQL Server 2017 及以後）令次序固定。

```sql
-- Run on both servers. Each row is one chunk of 10,000 keys.
SELECT h.OrderId / 10000 AS Chunk,
       MIN(h.OrderId) AS MinKey,
       MAX(h.OrderId) AS MaxKey,
       COUNT_BIG(*) AS RowCnt,
       HASHBYTES('SHA2_256',
           STRING_AGG(CONVERT(varchar(max), CONVERT(char(64), h.RowHash, 2)), '')
               WITHIN GROUP (ORDER BY h.OrderId)) AS ChunkHash
FROM dbo.vOrdersRowHash AS h
GROUP BY h.OrderId / 10000
ORDER BY Chunk;
```

每段要細小到逐列比較一段很快便完成，並以 snapshot isolation level 或在閒時讀取來源，避免進行中的寫入顯示為差異。Replication 目標在最近數秒內變更的資料列可能仍在傳送中，所以把失敗的分段當作真正差異之前，請重新檢查一次。

## Missing, Extra and Changed Rows

在有差異的分段內，雙向 `EXCEPT` 可找出只存在於其中一邊的 keys，而以 key join 可找出雜湊值不同的資料列。`EXCEPT` 視兩個 NULL 為相等，這正是資料比較所需要的。

範例透過名為 `SQLSUB01` 的 linked server，一次過把目標分段拉入暫存資料表，然後在本機比較。

```sql
-- Run at the source (SQLPUB01).
USE SalesDb;
GO
DECLARE @MinKey int = 500000, @MaxKey int = 509999;

SELECT OrderId, RowHash
INTO #src
FROM dbo.vOrdersRowHash
WHERE OrderId BETWEEN @MinKey AND @MaxKey;

SELECT OrderId, RowHash
INTO #tgt
FROM SQLSUB01.SalesDb_Replica.dbo.vOrdersRowHash
WHERE OrderId BETWEEN @MinKey AND @MaxKey;

-- Missing at the target.
SELECT OrderId FROM #src
EXCEPT
SELECT OrderId FROM #tgt;

-- Extra at the target.
SELECT OrderId FROM #tgt
EXCEPT
SELECT OrderId FROM #src;

-- Present on both sides but different.
SELECT s.OrderId
FROM #src AS s
JOIN #tgt AS t ON t.OrderId = s.OrderId
WHERE s.RowHash <> t.RowHash;
```

兩部伺服器上都必須有這個 view（目標的 view 建立在 `SalesDb_Replica`）。對遠端 view 的篩選不一定會推送到遠端伺服器執行，所以請檢查執行計劃，並保持範圍細小。

## Comparing Across Servers

### Linked Server

Linked server 讓一個 instance 以四部分名稱查詢另一個 instance。請以目前登入的安全性內容建立，而不是儲存憑證：

```sql
-- Run at the source (SQLPUB01) as sysadmin.
EXEC sp_addlinkedserver
    @server = N'SQLSUB01',
    @srvproduct = N'SQL Server';
EXEC sp_addlinkedsrvlogin
    @rmtsrvname = N'SQLSUB01',
    @useself = N'True';
GO
```

Linked server 適合細小的範圍。對於整個大型資料表，資料會逐列經網絡傳送，所以請在每部伺服器上比較彙總值，只拉取有差異的範圍。SQL Server 及 Azure SQL Managed Instance 支援 linked server，Azure SQL Database 則不支援。SQL Server 2025 的 linked server 使用 Microsoft OLE DB Driver 19。它較安全的加密預設值可能令升級後現有的 linked server 定義失效，除非遠端伺服器提供受信任的憑證，所以請在 linked server 的 provider string 中明確設定 Encrypt 選項。

### Python with pyodbc and pandas

當兩邊位於不同網絡或平台，或你想把差異歷史保存為檔案時，可從每一邊拉取 key 及 row hash，然後在 Python 中比較。連線字串來自環境變數，所以腳本中沒有任何憑證。

```python
"""Compare dbo.Orders between a source and a target by key and row hash."""
import os

import pandas as pd
import pyodbc

QUERY = """
SELECT OrderId, CONVERT(char(64), RowHash, 2) AS RowHash
FROM dbo.vOrdersRowHash
WHERE OrderId BETWEEN ? AND ?
"""


def load(conn_str: str, min_key: int, max_key: int) -> pd.DataFrame:
    # pyodbc's context manager commits but does not close, so close explicitly.
    conn = pyodbc.connect(conn_str)
    try:
        cur = conn.cursor()
        cur.execute(QUERY, min_key, max_key)
        rows = [tuple(r) for r in cur.fetchall()]
    finally:
        conn.close()
    return pd.DataFrame(rows, columns=["OrderId", "RowHash"])


def main() -> None:
    src = load(os.environ["RECON_SOURCE_CONN"], 0, 999999)
    tgt = load(os.environ["RECON_TARGET_CONN"], 0, 999999)

    merged = src.merge(tgt, on="OrderId", how="outer",
                       suffixes=("_src", "_tgt"), indicator=True)
    missing = merged[merged["_merge"] == "left_only"]
    extra = merged[merged["_merge"] == "right_only"]
    changed = merged[(merged["_merge"] == "both")
                     & (merged["RowHash_src"] != merged["RowHash_tgt"])]

    print(f"source={len(src)} target={len(tgt)} "
          f"missing={len(missing)} extra={len(extra)} changed={len(changed)}")
    pd.concat([missing.assign(diff="missing"),
               extra.assign(diff="extra"),
               changed.assign(diff="changed")]).to_csv("orders-diff.csv", index=False)


if __name__ == "__main__":
    main()
```

在你的 job runner 或 secret store 中設定這些變數，例如 `RECON_SOURCE_CONN` 的值可以是 `Driver={ODBC Driver 18 for SQL Server};Server=SQLPUB01;Database=SalesDb;Trusted_Connection=yes;Encrypt=yes;`。數以百萬計的資料列時，請按 key 範圍循環處理，而不是一次過載入全部資料。

## A Reconciliation Report Table

儲存每次執行的結果，便可顯示資料最後一次一致的時間，並發現趨勢。每次執行每個資料表及分段一列已經足夠。

```sql
CREATE TABLE dbo.ReconciliationResult
(
    ResultId      bigint IDENTITY(1, 1) NOT NULL CONSTRAINT PK_ReconciliationResult PRIMARY KEY,
    RunId         uniqueidentifier NOT NULL,
    RunAtUtc      datetime2(0) NOT NULL CONSTRAINT DF_ReconciliationResult_RunAtUtc DEFAULT (SYSUTCDATETIME()),
    SourceName    nvarchar(256) NOT NULL,
    TargetName    nvarchar(256) NOT NULL,
    TableName     sysname NOT NULL,
    ChunkMinKey   bigint NULL,
    ChunkMaxKey   bigint NULL,
    SourceRows    bigint NOT NULL,
    TargetRows    bigint NOT NULL,
    MissingRows   bigint NOT NULL CONSTRAINT DF_ReconciliationResult_Missing DEFAULT (0),
    ExtraRows     bigint NOT NULL CONSTRAINT DF_ReconciliationResult_Extra DEFAULT (0),
    ChangedRows   bigint NOT NULL CONSTRAINT DF_ReconciliationResult_Changed DEFAULT (0),
    Status        varchar(10) NOT NULL CONSTRAINT CK_ReconciliationResult_Status CHECK (Status IN ('PASS', 'FAIL', 'ERROR')),
    Details       nvarchar(4000) NULL
);
GO
CREATE INDEX IX_ReconciliationResult_Table_Run
    ON dbo.ReconciliationResult (TableName, RunAtUtc DESC)
    INCLUDE (Status);
GO
```

把有差異的 keys 清單存放在另一個明細資料表，或 Python 腳本產生的 CSV 檔案，而不是存放在 `Details`。在儀表板上顯示每個資料表每日的通過率，往往已是下游使用者所需的全部資訊。

## Scheduling

在 SQL Server 及 Azure SQL Managed Instance 上，把檢查包裝成 stored procedure，並由 SQL Server Agent job 執行：

```sql
USE msdb;
GO
EXEC dbo.sp_add_job
    @job_name = N'Reconcile SalesDb Orders';
EXEC dbo.sp_add_jobstep
    @job_name = N'Reconcile SalesDb Orders',
    @step_name = N'Run reconciliation',
    @subsystem = N'TSQL',
    @database_name = N'SalesDb',
    @command = N'EXEC dbo.usp_ReconcileOrders;';
EXEC dbo.sp_add_schedule
    @schedule_name = N'Daily 0200',
    @freq_type = 4,
    @freq_interval = 1,
    @active_start_time = 020000;
EXEC dbo.sp_attach_schedule
    @job_name = N'Reconcile SalesDb Orders',
    @schedule_name = N'Daily 0200';
EXEC dbo.sp_add_jobserver
    @job_name = N'Reconcile SalesDb Orders',
    @server_name = N'(LOCAL)';
GO
```

`dbo.usp_ReconcileOrders` 是你自己的 procedure，執行上述分段比較並把結果插入 `dbo.ReconciliationResult`。加入一個 job step 或警示，在某次執行記錄 `FAIL` 時令 job 失敗，以觸發一般的 Agent 通知。

Azure SQL Database 沒有 SQL Server Agent。請使用 elastic jobs，它可按排程對一個或多個資料庫執行 T-SQL，並在 `jobs.job_executions` 保留執行歷史 45 日。設定及選項見 [Azure SQL](/docs/cloud/azure/azure-sql)。Python 版本可使用任何能保存 secrets 的排程器，例如 pipeline 或 container job。

## Migration Validation

遷移到 Azure SQL Database 或 Managed Instance 時，請把對帳計劃為切換步驟之一，而不是事後補救：

1. 切換之前，在停止寫入的情況下，於來源取得資料列數目及分段雜湊值。
2. 最後一次同步之後，在目標執行相同的查詢並比較。把兩者都儲存在報告資料表。
3. 對任何有差異的分段，以及隨機抽樣的分段（即使一致），執行逐列比較。
4. 保留結果作為簽核的證據。

Azure Database Migration Service 可從 Azure portal、PowerShell 或 Azure CLI 執行遷移。為本頁查閱的文件沒有描述內置的逐列資料驗證，所以它是否為你的遷移路徑提供此功能，本頁未經驗證；未查閱最新文件之前不要依賴它。請記住，遷移期間的資料類型變更（例如 `datetime` 改為 `datetime2`）會改變 row hash 的文字，所以比較時要使用能把兩邊正規化的表達式。

## Business Reconciliation Uses the Same Pattern

財務團隊把總帳與明細分類帳配對，或把銀行月結單與付款配對時，亦稱之為對帳。這是把同一個漏斗應用於業務 keys：

1. 按帳戶及期間比較總額（相當於按分區計數）。
2. 深入檢查有差異的期間或帳戶。
3. 以業務 key（例如發票號碼或付款參考編號）配對個別記錄，並列出缺少、多出及已變更的項目。
4. 記錄每次執行及其結果以供審計。

分別在於業務對帳往往預期會有一些差異，例如在途付款，並會把它們分類而不是修正。來源與其副本之間的技術對帳，最終應該沒有任何差異。

以 SQL Server 實作銀行對帳等財務對帳的做法，見[財務對帳](/docs/sql-server/financial-reconciliation)。

## 參考資料

- [Validate replicated data](https://learn.microsoft.com/en-us/sql/relational-databases/replication/validate-replicated-data)
- [sp_publication_validation](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-publication-validation-transact-sql)
- [sp_article_validation](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-article-validation-transact-sql)
- [sp_validatemergepublication](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-validatemergepublication-transact-sql)
- [tablediff utility](https://learn.microsoft.com/en-us/sql/tools/tablediff-utility)
- [Compare replicated tables for differences (replication programming)](https://learn.microsoft.com/en-us/sql/relational-databases/replication/administration/compare-replicated-tables-for-differences-replication-programming)
- [CHECKSUM_AGG](https://learn.microsoft.com/en-us/sql/t-sql/functions/checksum-agg-transact-sql)
- [BINARY_CHECKSUM](https://learn.microsoft.com/en-us/sql/t-sql/functions/binary-checksum-transact-sql)
- [HASHBYTES](https://learn.microsoft.com/en-us/sql/t-sql/functions/hashbytes-transact-sql)
- [CONCAT_WS](https://learn.microsoft.com/en-us/sql/t-sql/functions/concat-ws-transact-sql)
- [STRING_AGG](https://learn.microsoft.com/en-us/sql/t-sql/functions/string-agg-transact-sql)
- [Set operators: EXCEPT and INTERSECT](https://learn.microsoft.com/en-us/sql/t-sql/language-elements/set-operators-except-and-intersect-transact-sql)
- [Linked servers (Database Engine)](https://learn.microsoft.com/en-us/sql/relational-databases/linked-servers/linked-servers-database-engine)
- [Python SQL driver: pyodbc](https://learn.microsoft.com/en-us/sql/connect/python/pyodbc/python-sql-driver-pyodbc)
- [SQL Server Agent](https://learn.microsoft.com/en-us/ssms/agent/sql-server-agent)
- [sp_add_jobstep](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-add-jobstep-transact-sql)
- [sp_add_schedule](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-add-schedule-transact-sql)
- [Elastic jobs in Azure SQL Database](https://learn.microsoft.com/en-us/azure/azure-sql/database/elastic-jobs-overview)
- [What is Azure Database Migration Service?](https://learn.microsoft.com/en-us/azure/dms/dms-overview)
- [Migration overview: SQL Server to Azure SQL Database](https://learn.microsoft.com/en-us/azure/azure-sql/migration-guides/database/sql-server-to-sql-database-overview)
- [Migration overview: SQL Server to Azure SQL Managed Instance](https://learn.microsoft.com/en-us/azure/azure-sql/migration-guides/managed-instance/sql-server-to-managed-instance-overview)
- [Breaking changes to Database Engine features in SQL Server 2025](https://learn.microsoft.com/en-us/sql/database-engine/breaking-changes-to-database-engine-features-in-sql-server-2025)
