---
sidebar_position: 1
description: "給工程師的 SQL Server 基礎知識：版本、引擎架構、以 Docker 執行 SQL Server 2025、sqlcmd、連線字串、T-SQL 要點、索引、隔離等級、鎖定、備份及 HA/DR 選項。"
author: ShigureDD
tags:
  - SQL Server
  - Database
keywords:
  - sql server overview
  - mssql
  - sql server 2025
  - sql server docker
  - go-sqlcmd
  - t-sql
  - read committed snapshot
  - sql server backup
last_update:
  date: 2026/12/24 GMT+8
  author: ShigureDD
---

# SQL Server 概覽

SQL Server（常稱為 MSSQL）是 Microsoft 的關聯式資料庫引擎。它可以在 Windows 和 Linux、容器、
Azure VM 上執行，亦是 Azure SQL Database 和 Azure SQL Managed Instance 背後的引擎。這一頁整理了
我希望每位參與 SQL Server 項目的工程師在接觸正式環境前都要知道的基礎：你用的是哪個版本、引擎如何
組成、如何在本機執行，以及最常引發事故的 T-SQL、索引、並行及備份基礎。

相關筆記：

- [SQL Server Profiler 與 Extended Events](/docs/sql-server/sql-profiler)
- [SQL Server 複寫](/docs/sql-server/replication)
- [複寫衝突](/docs/sql-server/replication-conflicts)
- [資料核對](/docs/sql-server/data-reconciliation)
- [財務對帳](/docs/sql-server/financial-reconciliation)
- [效能調校](/docs/sql-server/performance-tuning)
- [索引與統計資料維護](/docs/sql-server/index-statistics-maintenance)

## 版本與版次

| 版本 | 內部版本 | 備註 |
| --- | --- | --- |
| SQL Server 2019 | 15.x | 正式環境仍然常見。 |
| SQL Server 2022 | 16.x | 新資料庫預設啟用 Query Store。 |
| SQL Server 2025 | 17.x | 目前版本。Microsoft Learn 預設使用 `view=sql-server-ver17`，並為它發佈累積更新。 |

計劃升級前，請在 Microsoft 生命週期頁面查看你所用版本的支援終止日期。本頁沒有核實 SQL Server
2025 的確實 GA 日期，所以沒有列出。

SQL Server 2025 版次：

| 版次 | 用途 | 主要限制（SQL Server 2025） |
| --- | --- | --- |
| Enterprise | 關鍵任務正式環境 | 運算及記憶體以作業系統上限為準 |
| Standard | 一般正式環境 | 4 個插槽或 32 個核心（取較小者），256 GB buffer pool |
| Enterprise Developer | 免費，只限開發及測試 | 功能與 Enterprise 相同，不可用於正式環境 |
| Standard Developer | 免費，只限開發及測試（2025 新增） | 功能與 Standard 相同，讓你測試的就是你交付的 |
| Express | 免費，小型應用程式 | 1 個插槽或 4 個核心（取較小者），1,410 MB buffer pool，每個資料庫 50 GB |
| Evaluation | 180 日試用 | Enterprise 功能 |

與 SQL Server 2022 相比的變化：

- Standard 由 24 個核心及 128 GB buffer pool 提升至 32 個核心及 256 GB。
- Express 的資料庫大小上限由 10 GB 提升至 50 GB，並包含舊有
  「Express with Advanced Services」的功能。
- 功能差異比限制更重要。例如 Express 沒有備份壓縮，完整的 Always On availability groups 只限
  Enterprise，而 Standard 只有 basic availability groups。

:::note
部分 SQL Server 2025 功能以預覽形式推出，需要 `PREVIEW_FEATURES` database scoped configuration。
在正式環境依賴 2025 功能前，請先查看「What's new」頁面。
:::

## 架構

```mermaid
flowchart LR
  App["Application (SqlClient, JDBC, mssql-python)"] -->|"TDS over TCP 1433"| Engine
  subgraph Instance["SQL Server instance"]
    Engine["Database Engine (relational engine + storage engine)"]
    Agent["SQL Server Agent (jobs, alerts)"]
    Engine --> BP["Buffer pool (data pages in memory)"]
    Engine --> Log["Transaction log (.ldf, write-ahead)"]
    Engine --> Data["Data files (.mdf / .ndf)"]
    Engine --> Tempdb["tempdb (temp tables, sorts, version store)"]
    Agent --> Engine
  end
  Engine --> Sys["System databases: master, model, msdb, tempdb"]
```

- **Database Engine。** 解析、最佳化及執行查詢（relational engine），並讀寫資料頁、處理鎖定及日誌
  （storage engine）。
- **Transaction log。** 每項變更都會先寫入日誌，資料頁才會被視為已持久化。日誌令 rollback、當機
  復原、日誌備份、availability groups 及交易式複寫成為可能。日誌無法截斷（完整復原模式下沒有日誌
  備份、長時間未結束的交易、落後的 replica）是磁碟被填滿最常見的原因之一。
- **tempdb。** 由執行個體上所有資料庫共用。它存放暫存資料表、資料表變數、排序及雜湊溢出，以及
  row version store。每次重新啟動都會重建，所以不要在那裏保存任何東西。Microsoft 的建議是每個
  邏輯處理器一個資料檔，最多 8 個，之後只有在配置競爭持續時才以 4 的倍數增加檔案。
- **SQL Server Agent。** 工作排程器（備份、維護、ETL、複寫代理程式）。SQL Server 和 Azure SQL
  Managed Instance 都有，但 Azure SQL Database 沒有，要改用 elastic jobs。
- **系統資料庫。** `master`（執行個體中繼資料、登入）、`model`（新資料庫的範本）、
  `msdb`（Agent 工作、備份記錄）及 `tempdb`。

## 以 Docker 在本機執行 SQL Server

Microsoft 在 `mcr.microsoft.com/mssql/server` 發佈 Linux 映像。標籤跟隨版本，例如
`2025-latest`、`2022-latest` 及 `2019-latest`。

```bash
# Keep the password out of shell history and scripts: export it from a secret store
export MSSQL_SA_PASSWORD='<YourStrong!Passw0rd>'

docker pull mcr.microsoft.com/mssql/server:2025-latest
docker volume create mssql-data

docker run -e "ACCEPT_EULA=Y" \
  -e "MSSQL_SA_PASSWORD=$MSSQL_SA_PASSWORD" \
  -p 1433:1433 --name sql1 --hostname sql1 \
  -v mssql-data:/var/opt/mssql \
  -d mcr.microsoft.com/mssql/server:2025-latest

docker logs -f sql1
```

同一個容器在 PowerShell 的寫法：

```powershell
# Prompt for the password instead of writing it in the script
$env:MSSQL_SA_PASSWORD = Read-Host -Prompt 'sa password'

docker run -e "ACCEPT_EULA=Y" `
  -e "MSSQL_SA_PASSWORD=$env:MSSQL_SA_PASSWORD" `
  -p 1433:1433 --name sql1 --hostname sql1 `
  -v mssql-data:/var/opt/mssql `
  -d mcr.microsoft.com/mssql/server:2025-latest
```

或使用 Docker Compose，從環境變數或不會提交的 `.env` 檔案讀取密碼：

```yaml
services:
  sql:
    image: mcr.microsoft.com/mssql/server:2025-latest
    container_name: sql1
    hostname: sql1
    environment:
      ACCEPT_EULA: "Y"
      MSSQL_SA_PASSWORD: ${MSSQL_SA_PASSWORD}
    ports:
      - "1433:1433"
    volumes:
      - mssql-data:/var/opt/mssql

volumes:
  mssql-data:
```

注意事項：

- `SA_PASSWORD` 已被棄用。請使用 `MSSQL_SA_PASSWORD`。
- 密碼必須符合預設原則（最少 8 個字元，並包含以下四類中的三類：大寫、小寫、數字、符號）。否則容器
  會啟動然後停止。請查看 `docker logs sql1`。
- `MSSQL_SA_PASSWORD` 的值在容器環境及處理程序清單中可見。首次啟動後請更改 `sa` 密碼，並為應用程式
  建立獨立的登入。
- 沒有 volume 的話，`docker rm` 會刪除你的資料庫。請掛載 `/var/opt/mssql`（或分開的資料、日誌及
  secrets 路徑）。
- `MSSQL_PID` 選擇版次（例如 `Developer`、`Express`）。不要在未取得授權的容器中使用正式環境版次。
- 較新的映像在 `/opt/mssql-tools18/bin/` 下包含 `sqlcmd`（SQL Server 2022 CU14 及之後、
  SQL Server 2019 CU28 及之後）。較舊的映像使用 `/opt/mssql-tools/bin/`。

## sqlcmd

`sqlcmd` 有兩個。新的是 **sqlcmd (Go)**，又稱 go-sqlcmd：建基於 go-mssqldb driver、適用於
Windows、macOS 及 Linux 的單一執行檔，不依賴 ODBC。傳統的 **sqlcmd (ODBC)** 仍隨 SQL Server
工具套件提供。

```powershell
# Windows
winget install sqlcmd
```

```bash
# macOS
brew install sqlcmd

# sqlcmd reads the password from SQLCMDPASSWORD, so it never appears on the command line
export SQLCMDPASSWORD="$MSSQL_SA_PASSWORD"

# -C trusts the self-signed certificate of a local container. Do not use it against real servers.
sqlcmd -S localhost,1433 -U sa -C -Q "SELECT @@VERSION;"

# go-sqlcmd can also create a throwaway container with a sample database
sqlcmd create mssql --accept-eula --using https://aka.ms/AdventureWorksLT.bak
sqlcmd query "SELECT @@VERSION"
sqlcmd delete
```

## 連線字串

新式 driver 預設加密。這對正式環境是好事，但對使用自簽憑證的本機容器，這往往是第一個出問題的地方。
只在本機開發時才信任憑證。

| Driver | 加密預設值 | 備註 |
| --- | --- | --- |
| Microsoft.Data.SqlClient (.NET) | 自 4.0 起 `Encrypt=true` | 5.0+ 支援 `Encrypt=Strict`（TDS 8.0） |
| Microsoft JDBC Driver | 自 10.2 起 `encrypt=true` | 由 9.4 或更早版本升級時屬破壞性變更 |
| mssql-python | 預設啟用 TLS 及憑證驗證 | `Encrypt=strict` 使用 TDS 8.0，毋須另外安裝 ODBC driver |

.NET 使用 Microsoft.Data.SqlClient：

```csharp
// Local container: self-signed certificate, so trust it explicitly (development only)
var local = "Server=localhost,1433;Database=AppDb;User ID=app_user;" +
            $"Password={Environment.GetEnvironmentVariable("APP_DB_PASSWORD")};" +
            "Encrypt=true;TrustServerCertificate=true";

// Azure SQL Database with Microsoft Entra ID: no password in the string
var azure = "Server=tcp:contoso-sql.database.windows.net,1433;Database=AppDb;" +
            "Authentication=Active Directory Default;Encrypt=Strict";
```

Python 使用 mssql-python（`pip install mssql-python`，Python 3.10 或之後）：

```python
import os

import mssql_python

conn_str = (
    "Server=localhost,1433;"
    "Database=AppDb;"
    "UID=app_user;"
    f"PWD={os.environ['APP_DB_PASSWORD']};"
    "Encrypt=yes;"
    "TrustServerCertificate=yes;"
)

conn = mssql_python.connect(conn_str)
cursor = conn.cursor()
cursor.execute("SELECT @@VERSION;")
print(cursor.fetchone()[0])
conn.close()
```

`pyodbc` 配合 Microsoft ODBC Driver for SQL Server 仍然被廣泛使用。Microsoft Learn 的 Python driver
頁面現在指向 mssql-python，所以新項目應先評估 mssql-python。

JDBC：

```java
// Local container (development only)
String url = "jdbc:sqlserver://localhost:1433;databaseName=AppDb;"
        + "encrypt=true;trustServerCertificate=true;";

// Windows integrated security against a real server
String prod = "jdbc:sqlserver://sql01.contoso.com:1433;databaseName=AppDb;"
        + "encrypt=true;integratedSecurity=true;";
```

## T-SQL 要點

### Schema、identity 與 sequence

使用 schema（`sales`、`billing`）把物件分組及授予權限，而不是把所有東西放進 `dbo`。

```sql
CREATE SCHEMA sales AUTHORIZATION dbo;
GO

CREATE SEQUENCE sales.OrderNumber AS bigint START WITH 1 INCREMENT BY 1 CACHE 50;
GO

CREATE TABLE sales.Orders
(
    OrderId     bigint IDENTITY(1, 1) NOT NULL CONSTRAINT PK_Orders PRIMARY KEY CLUSTERED,
    OrderNumber bigint NOT NULL CONSTRAINT DF_Orders_OrderNumber DEFAULT (NEXT VALUE FOR sales.OrderNumber),
    CustomerId  int NOT NULL,
    Status      varchar(20) NOT NULL,
    Amount      decimal(18, 2) NOT NULL,
    CreatedAt   datetime2(3) NOT NULL CONSTRAINT DF_Orders_CreatedAt DEFAULT (SYSUTCDATETIME())
);
GO
```

| | `IDENTITY` | `SEQUENCE` |
| --- | --- | --- |
| 範圍 | 一個資料表中一個欄位的屬性 | Schema 物件，可由多個資料表共用 |
| 插入前取得值 | 不可以（之後用 `SCOPE_IDENTITY()` 或 `OUTPUT` 讀取） | 可以，`NEXT VALUE FOR` |
| 間隙 | 有：rollback、重新啟動時遺失快取值 | 有：rollback、共用、意外關機時遺失 `CACHE` |
| 唯一性 | 本身不保證，需加上 `PRIMARY KEY` 或 `UNIQUE` 條件約束 | 相同 |

兩者都不會給你沒有間隙的編號。如果業務需要沒有間隙的發票編號，就要明確地為此設計（並接受序列化的
成本）。

### MERGE 注意事項

`MERGE` 用來做 upsert 很方便，但有不少陷阱：

- 必須以分號結尾（否則出現錯誤 10713）。
- 在並行情況下可能引發唯一索引鍵違規。當索引鍵可能被同時插入時，在目標使用 `WITH (HOLDLOCK)`
  （serializable）。
- 不要在 `ON` 子句中篩選目標。應篩選來源，或使用 CTE 作為目標。
- 避免以 columnstore 作為目標。
- 簡單情況下，分開的 `UPDATE` 和 `INSERT` 陳述式通常更快，也更容易理解。

```sql
DECLARE @CustomerId int = 42, @Name nvarchar(100) = N'Contoso Ltd';

MERGE sales.Customers WITH (HOLDLOCK) AS t
USING (VALUES (@CustomerId, @Name)) AS s (CustomerId, Name)
    ON t.CustomerId = s.CustomerId
WHEN MATCHED THEN
    UPDATE SET t.Name = s.Name
WHEN NOT MATCHED BY TARGET THEN
    INSERT (CustomerId, Name) VALUES (s.CustomerId, s.Name);
```

### 交易與 TRY...CATCH

- 預設為自動認可：除非你 `BEGIN TRANSACTION`，否則每個陳述式都是自己的交易。
- 預設情況下，執行階段錯誤只會 rollback 出錯的陳述式，交易仍然保持開啟。`SET XACT_ABORT ON` 會改為
  rollback 整個交易，這幾乎總是應用程式代碼想要的行為。
- `TRY...CATCH` 會捕捉嚴重性高於 10 且不會關閉連線的錯誤。在同一執行層級，它不會捕捉編譯錯誤（例如
  語法錯誤）或延遲名稱解析引發的物件名稱解析錯誤，亦無法捕捉嚴重性 20 或以上、會結束工作階段的錯誤。
- 在 `CATCH` 區塊中檢查 `XACT_STATE()`。值為 -1 代表交易無法認可：你只能讀取或 rollback。

```sql
SET XACT_ABORT ON;

BEGIN TRY
    BEGIN TRANSACTION;

    UPDATE sales.Orders
    SET Status = 'Paid'
    WHERE OrderId = 1001;

    INSERT INTO sales.Payments (OrderId, Amount, PaidAt)
    VALUES (1001, 250.00, SYSUTCDATETIME());

    COMMIT TRANSACTION;
END TRY
BEGIN CATCH
    IF XACT_STATE() <> 0
        ROLLBACK TRANSACTION;

    THROW;
END CATCH;
```

## 索引

| 索引類型 | 是甚麼 | 典型用途 |
| --- | --- | --- |
| Clustered | 資料表本身，按索引鍵排序儲存為 B-tree。每個資料表一個。 | 窄、唯一、持續遞增的索引鍵，例如 `bigint IDENTITY` |
| Nonclustered | 獨立的 B-tree，包含索引鍵欄位及指向資料列的指標 | 對其他欄位的查找及範圍掃描 |
| 帶 `INCLUDE` 的 Nonclustered | 在葉層級額外儲存非索引鍵欄位 | 不加寬索引鍵也能覆蓋熱門查詢 |
| Clustered columnstore | 整個資料表以欄為基礎儲存 | 大型事實資料表、分析，壓縮率可達約 10 倍 |
| Nonclustered columnstore | 在 rowstore 資料表上的 columnstore 副本 | 在 OLTP 資料表上做營運分析 |

經驗法則：

- 主索引鍵預設會建立唯一的 clustered index。若應由另一個欄位作為 clustered 索引鍵，請把它宣告為
  `NONCLUSTERED`。
- 索引鍵上限為 32 個欄位；clustered index 的索引鍵上限為 900 bytes，nonclustered index 為
  1,700 bytes（SQL Server 2016 或以後）。Included 欄位不計入索引鍵上限，所以 `INCLUDE` 是建立覆蓋
  索引的工具。
- 先放等式述詞，再放範圍述詞。把查詢回傳的欄位 include 進去。
- 每個索引都會拖慢寫入並佔用記憶體。新增索引前先查看 `sys.dm_db_index_usage_stats`，並移除沒有人讀取
  的索引。

```sql
-- Covering index for: SELECT Status, Amount FROM sales.Orders WHERE CustomerId = @c AND CreatedAt >= @from
CREATE NONCLUSTERED INDEX IX_Orders_CustomerId_CreatedAt
    ON sales.Orders (CustomerId, CreatedAt)
    INCLUDE (Status, Amount);

-- Analytics table
CREATE CLUSTERED COLUMNSTORE INDEX CCI_FactSales ON dbo.FactSales;
```

有關碎片、索引重建及統計資料更新，請參閱[索引與統計資料維護](/docs/sql-server/index-statistics-maintenance)。

## 隔離等級與資料列版本控制

| 等級 | 髒讀 | 不可重複讀取 | 幻影 | 方式 |
| --- | --- | --- | --- | --- |
| READ UNCOMMITTED (`NOLOCK`) | 有 | 有 | 有 | 不取得共用鎖定 |
| READ COMMITTED（預設） | 沒有 | 有 | 有 | 共用鎖定，或在 RCSI 啟用時使用資料列版本 |
| REPEATABLE READ | 沒有 | 沒有 | 有 | 共用鎖定保持至交易結束 |
| SERIALIZABLE | 沒有 | 沒有 | 沒有 | 範圍鎖定 |
| SNAPSHOT | 沒有 | 沒有 | 沒有 | 資料列版本，交易層級的一致檢視 |

有兩個資料庫選項會改變情況：

- `READ_COMMITTED_SNAPSHOT`（RCSI）：READ COMMITTED 讀取改用資料列版本而非共用鎖定，所以讀取者不會
  阻擋寫入者。它在 **Azure SQL Database 預設啟用**，在 **SQL Server 和 Azure SQL Managed Instance
  預設關閉**。在 Azure SQL Database 測試過的代碼，在本地部署環境中的行為可能不同。
- `ALLOW_SNAPSHOT_ISOLATION`：讓工作階段可以要求 `SET TRANSACTION ISOLATION LEVEL SNAPSHOT`。
  Snapshot 交易中的寫入者可能因更新衝突而失敗，必須重試。

資料列版本存放在 tempdb version store；啟用 accelerated database recovery（ADR）時則存放在資料庫的
persistent version store。長時間執行的交易會令版本一直保留，令該儲存區不斷增長。

```sql
-- Needs exclusive access; ROLLBACK IMMEDIATE kicks other sessions out, so schedule it
ALTER DATABASE AppDb SET READ_COMMITTED_SNAPSHOT ON WITH ROLLBACK IMMEDIATE;
ALTER DATABASE AppDb SET ALLOW_SNAPSHOT_ISOLATION ON;

SELECT name, is_read_committed_snapshot_on, snapshot_isolation_state_desc
FROM sys.databases
WHERE name = N'AppDb';
```

**Optimized locking**（SQL Server 2025、Azure SQL Database、Azure SQL Managed Instance）減少並行交易
的鎖定記憶體及鎖定阻擋。它需要 ADR，配合 RCSI 效益最大。它在 Azure SQL Database 一直啟用，在 SQL
Server 2025 可用但每個資料庫預設關閉，而 SQL Server 2022 或更早版本則沒有。

## 鎖定與死結

- **阻擋**是正常的：一個工作階段等待另一個工作階段持有的鎖定。當 head blocker 長時間持有鎖定時才會
  成為問題，通常是因為未結束的交易或緩慢的查詢。
- **鎖定擴大**：當單一陳述式在一個資料表或分割區上取得約 5,000 個鎖定時，引擎會嘗試以資料表（或
  分割區）鎖定取代它們。因此大批量更新可能阻擋整個資料表。請分批處理。
- **死結**：兩個工作階段各自等待對方持有的鎖定。鎖定監視器預設每 5 秒檢查一次（死結頻繁時可縮短至
  100 ms），選出犧牲者並以錯誤 **1205** rollback。犧牲者是 `DEADLOCK_PRIORITY` 較低的工作階段，
  否則是 rollback 成本最低的一方。應用程式必須在遇到 1205 時重試。
- 內建的 `system_health` Extended Events 工作階段預設會記錄 `xml_deadlock_report`，所以毋須任何設定
  就能讀取最近的死結圖。請參閱
  [SQL Server Profiler 與 Extended Events](/docs/sql-server/sql-profiler)。

找出目前誰在阻擋誰：

```sql
SELECT r.session_id,
       r.blocking_session_id,
       r.wait_type,
       r.wait_time,
       r.status,
       DB_NAME(r.database_id) AS database_name,
       t.text AS sql_text
FROM sys.dm_exec_requests AS r
CROSS APPLY sys.dm_exec_sql_text(r.sql_handle) AS t
WHERE r.blocking_session_id <> 0
ORDER BY r.wait_time DESC;
```

常見修正方法：保持交易簡短、以相同次序存取資料表、加上把 scan 變成 seek 的索引，以及啟用 RCSI 讓
讀取者不再取得共用鎖定。

## 備份與還原

| 復原模式 | 日誌備份 | 時間點還原 | 預設 |
| --- | --- | --- | --- |
| Simple | 沒有 | 不可以，只能還原到完整或差異備份的結尾 | Express |
| Full | 有 | 可以 | Enterprise 及 Standard |
| Bulk-logged | 有 | 當日誌備份包含大量記錄作業時受限 | 大量載入期間暫時使用 |

| 備份類型 | 內容 |
| --- | --- |
| Full | 整個資料庫，加上令其一致所需的日誌 |
| Differential | 自上次完整備份以來變更的 extent |
| Transaction log | 自上次日誌備份以來的日誌記錄。時間點還原需要它，在完整復原模式下亦要靠它讓日誌截斷 |

```bash
# Create a backup folder inside the container (the mssql user owns /var/opt/mssql)
docker exec sql1 mkdir -p /var/opt/mssql/backup
```

```sql
BACKUP DATABASE AppDb
    TO DISK = N'/var/opt/mssql/backup/AppDb_full.bak'
    WITH CHECKSUM, INIT;

BACKUP DATABASE AppDb
    TO DISK = N'/var/opt/mssql/backup/AppDb_diff.bak'
    WITH DIFFERENTIAL, CHECKSUM, INIT;

BACKUP LOG AppDb
    TO DISK = N'/var/opt/mssql/backup/AppDb_log_01.trn'
    WITH CHECKSUM, INIT;

-- Restore a copy: full, then differential, then log, and only the last step uses RECOVERY
RESTORE DATABASE AppDb_Copy
    FROM DISK = N'/var/opt/mssql/backup/AppDb_full.bak'
    WITH MOVE N'AppDb' TO N'/var/opt/mssql/data/AppDb_Copy.mdf',
         MOVE N'AppDb_log' TO N'/var/opt/mssql/data/AppDb_Copy_log.ldf',
         NORECOVERY;

RESTORE DATABASE AppDb_Copy
    FROM DISK = N'/var/opt/mssql/backup/AppDb_diff.bak'
    WITH NORECOVERY;

RESTORE LOG AppDb_Copy
    FROM DISK = N'/var/opt/mssql/backup/AppDb_log_01.trn'
    WITH RECOVERY;
```

備註：

- 邏輯檔案名稱（上面的 `AppDb`、`AppDb_log`）只是例子。請先用 `RESTORE FILELISTONLY` 讀取真正的
  名稱。
- `WITH COMPRESSION` 節省空間和時間，但 Express 沒有備份壓縮。
- 從未還原過的備份只是希望，不是備份。定期還原到臨時伺服器，並在副本上執行 `DBCC CHECKDB`。
- 在完整復原模式下沒有日誌備份，日誌會一直增長直至磁碟填滿。

## 高可用性與災難復原選項

| 選項 | 保護 | 範圍 | 版次（SQL Server 2025） | 備註 |
| --- | --- | --- | --- | --- |
| Always On availability groups | 伺服器及儲存故障、DR | 一組資料庫 | Enterprise（Standard：basic AG） | 可讀取的次要複本，同步認可時可自動容錯移轉 |
| Always On failover cluster instance (FCI) | 伺服器故障 | 整個執行個體 | Enterprise 及 Standard | 共用儲存，所以儲存仍是單點故障 |
| Log shipping | DR | 資料庫 | Enterprise 及 Standard | 按排程還原日誌備份，手動容錯移轉 |
| 複寫 | 資料分發 | 資料表及物件（articles） | 視乎類型 | 不是 HA 功能，請參閱 [SQL Server 複寫](/docs/sql-server/replication) |

複寫把選定的資料複製到其他伺服器，用於報表、整合或邊緣站點。它不會替你把應用程式容錯移轉。當多個
站點都可以寫入時，請閱讀[複寫衝突](/docs/sql-server/replication-conflicts)，並且一定要用
[資料核對](/docs/sql-server/data-reconciliation)檢查副本。

## Azure 的定位

| 選項 | 你要管理的部分 | 適合 |
| --- | --- | --- |
| SQL Server on Azure VMs | VM 內的一切 | 需要作業系統存取、不支援的功能、第三方代理程式的直接搬遷 |
| [Azure SQL Managed Instance](/docs/cloud/azure/azure-sql-managed-instance) | 資料庫及執行個體層級設定 | 接近完整的 SQL Server 相容性：SQL Server Agent、跨資料庫查詢、CLR |
| [Azure SQL Database](/docs/cloud/azure/azure-sql) | 只有資料庫 | 新的雲端應用程式、serverless、elastic pools、Hyperscale |

由 SQL Server 轉到 Azure SQL Database 時令人意外的差異：沒有 SQL Server Agent（改用 elastic jobs）、
沒有跨資料庫三段式名稱查詢（改用 elastic queries）、沒有 CLR、只有 database-scoped credentials，以及
RCSI 預設啟用。

## 參考資料

- [Editions and supported features of SQL Server 2025](https://learn.microsoft.com/en-us/sql/sql-server/editions-and-components-of-sql-server-2025)
- [Editions and supported features of SQL Server 2022](https://learn.microsoft.com/en-us/sql/sql-server/editions-and-components-of-sql-server-2022)
- [What's new in SQL Server 2025](https://learn.microsoft.com/en-us/sql/sql-server/what-s-new-in-sql-server-2025)
- [Quickstart: Run SQL Server Linux container images with Docker](https://learn.microsoft.com/en-us/sql/linux/quickstart-install-connect-docker)
- [Configure and customize SQL Server Linux containers](https://learn.microsoft.com/en-us/sql/linux/sql-server-linux-docker-container-configure)
- [Configure SQL Server settings with environment variables on Linux](https://learn.microsoft.com/en-us/sql/linux/sql-server-linux-configure-environment-variables)
- [Microsoft SQL Server container image (Microsoft Artifact Registry)](https://mcr.microsoft.com/en-us/artifact/mar/mssql/server/about)
- [sqlcmd utility](https://learn.microsoft.com/en-us/sql/tools/sqlcmd/go-sqlcmd-utility)
- [Download and install sqlcmd](https://learn.microsoft.com/en-us/sql/tools/sqlcmd/sqlcmd-download-install)
- [microsoft/go-sqlcmd on GitHub](https://github.com/microsoft/go-sqlcmd)
- [SqlConnection.ConnectionString (Microsoft.Data.SqlClient)](https://learn.microsoft.com/en-us/dotnet/api/microsoft.data.sqlclient.sqlconnection.connectionstring)
- [Python SQL driver: mssql-python](https://learn.microsoft.com/en-us/sql/connect/python/mssql-python/python-sql-driver-mssql-python)
- [Build the connection URL (JDBC)](https://learn.microsoft.com/en-us/sql/connect/jdbc/building-the-connection-url)
- [Set the connection properties (JDBC)](https://learn.microsoft.com/en-us/sql/connect/jdbc/setting-the-connection-properties)
- [tempdb database](https://learn.microsoft.com/en-us/sql/relational-databases/databases/tempdb-database)
- [SQL Server transaction log architecture and management guide](https://learn.microsoft.com/en-us/sql/relational-databases/sql-server-transaction-log-architecture-and-management-guide)
- [Sequence numbers](https://learn.microsoft.com/en-us/sql/relational-databases/sequence-numbers/sequence-numbers)
- [IDENTITY (Property)](https://learn.microsoft.com/en-us/sql/t-sql/statements/create-table-transact-sql-identity-property)
- [MERGE (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/statements/merge-transact-sql)
- [TRY...CATCH (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/language-elements/try-catch-transact-sql)
- [Create primary keys](https://learn.microsoft.com/en-us/sql/relational-databases/tables/create-primary-keys)
- [Index architecture and design guide](https://learn.microsoft.com/en-us/sql/relational-databases/sql-server-index-design-guide)
- [Columnstore indexes: Overview](https://learn.microsoft.com/en-us/sql/relational-databases/indexes/columnstore-indexes-overview)
- [Transaction locking and row versioning guide](https://learn.microsoft.com/en-us/sql/relational-databases/sql-server-transaction-locking-and-row-versioning-guide)
- [Optimized locking](https://learn.microsoft.com/en-us/sql/relational-databases/performance/optimized-locking)
- [Deadlocks guide](https://learn.microsoft.com/en-us/sql/relational-databases/sql-server-deadlocks-guide)
- [Recovery models](https://learn.microsoft.com/en-us/sql/relational-databases/backup-restore/recovery-models-sql-server)
- [Back up and restore of SQL Server databases](https://learn.microsoft.com/en-us/sql/relational-databases/backup-restore/back-up-and-restore-of-sql-server-databases)
- [Business continuity and database recovery](https://learn.microsoft.com/en-us/sql/sql-server/failover-clusters/high-availability-solutions-sql-server)
- [What is an Always On availability group?](https://learn.microsoft.com/en-us/sql/database-engine/availability-groups/windows/overview-of-always-on-availability-groups-sql-server)
- [Always On failover cluster instances](https://learn.microsoft.com/en-us/sql/sql-server/failover-clusters/windows/always-on-failover-cluster-instances-sql-server)
- [About log shipping](https://learn.microsoft.com/en-us/sql/database-engine/log-shipping/about-log-shipping-sql-server)
- [SQL Server Agent](https://learn.microsoft.com/en-us/ssms/agent/sql-server-agent)
- [Features comparison: Azure SQL Database and Azure SQL Managed Instance](https://learn.microsoft.com/en-us/azure/azure-sql/database/features-comparison)
- [Maximum capacity specifications for SQL Server](https://learn.microsoft.com/en-us/sql/sql-server/maximum-capacity-specifications-for-sql-server)
