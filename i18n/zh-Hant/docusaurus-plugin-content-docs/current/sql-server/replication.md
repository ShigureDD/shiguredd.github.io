---
sidebar_position: 3
description: "SQL Server replication 的運作方式：發佈模型、replication agents、snapshot、transactional、merge 及 peer-to-peer 類型、以 T-SQL 逐步設定 transactional replication、Azure SQL Database 與 Managed Instance 的限制、監控及營運注意事項。"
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

SQL Server replication 會把資料及資料庫物件由一個資料庫複製到另一個資料庫，並保持同步。它以資料表（article）為單位運作，所以你可以只把部分資料表、資料列或欄位傳送到多個目標。這是它與 Always On availability groups 及 log shipping 的主要分別，後兩者複製的是整個資料庫。

本頁涵蓋模型、agents、replication 類型、以 T-SQL 完成的完整 transactional replication 設定、Azure 的限制，以及監控方法。衝突處理見 [Replication Conflicts](/docs/sql-server/replication-conflicts)，檢查來源與目標資料是否仍然一致見 [Data Reconciliation](/docs/sql-server/data-reconciliation)。如需引擎基礎及本機實驗環境，請先閱讀 [SQL Server Overview](/docs/sql-server/overview)。

:::note
本頁的 T-SQL 按 Microsoft Learn 的語法編寫。使用任何腳本之前，請先在實驗環境測試。
:::

## The Publishing Model

Replication 借用了出版業的比喻。

| 術語 | 意思 |
| --- | --- |
| Publisher | 擁有來源資料庫並提供資料的 instance。 |
| Distributor | 在 `distribution` 資料庫中儲存 replication metadata、歷史記錄，以及（transactional replication 的）排隊命令的 instance。它可以是 Publisher 本身（local Distributor），也可以是另一個 instance（remote Distributor）。 |
| Subscriber | 接收 replication 資料的 instance。 |
| Publication | 來自同一資料庫、具名稱的一組 articles。Subscriber 訂閱的是 publication，而不是個別 article。 |
| Article | 一個已發佈的物件：資料表、資料表的篩選子集、view、stored procedure 或 function。 |
| Subscription | 索取一份 publication 副本的要求。它定義 Subscriber 資料庫、排程及 agent 在哪裏運行。 |

**Push** subscription 在 Distributor 上運行 Distribution Agent（或 Merge Agent）。適合需要集中管理，或 Subscriber 一直保持連線的情況。**Pull** subscription 在 Subscriber 上運行 agent。適合 Subscriber 數量很多，或由 Subscriber 決定何時同步的情況。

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

每個 agent 都是獨立程式，以 SQL Server Agent job 形式運行。SQL Server Agent 停止的話，replication 亦會停止。新安裝的 SQL Server 預設停用 Agent 服務，所以設定 replication 之前，請把它設為自動啟動。Azure SQL Database 沒有 SQL Server Agent，這亦是它只能作為 push Subscriber 的原因之一。

| Agent | 使用者 | 運行位置 | 作用 |
| --- | --- | --- | --- |
| Snapshot Agent | 所有類型 | Distributor | 把初始 snapshot 的 schema 及 bulk copy 檔案寫入 snapshot 資料夾，並在 distribution 資料庫記錄同步工作。 |
| Log Reader Agent | Transactional | Distributor | 從 Publisher 的 log 讀取已 commit 並標記為 replication 的交易，複製到 distribution 資料庫。每個已發佈資料庫一個。 |
| Distribution Agent | Snapshot、transactional | Distributor（push）或 Subscriber（pull） | 先把 snapshot 套用到 Subscriber，然後套用排隊中的交易。 |
| Merge Agent | Merge | Distributor（push）或 Subscriber（pull） | 套用 snapshot，然後雙向交換增量變更並解決衝突。每個 merge subscription 一個。 |
| Queue Reader Agent | 使用 queued updating subscriptions 的 transactional | Distributor | 把 Subscriber 上的變更送回 Publisher。每個 distribution 資料庫一個。 |

## Replication Types

| 類型 | 方向 | 典型用途 | SQL Server | Azure SQL Managed Instance | Azure SQL Database |
| --- | --- | --- | --- | --- | --- |
| Snapshot | 單向，每次完整複製 | 細小或甚少變更的資料，或其他類型的初始副本 | 支援 | 支援 | 只可作 push Subscriber |
| Transactional | 單向，接近即時 | 報表副本、分流讀取、供應其他系統、遷移 | 支援 | 支援 | 只可作 push Subscriber |
| Merge | 雙向，間歇連線 | 離線時會變更的流動裝置或分行資料庫 | 支援 | 不支援 | 不支援 |
| Peer-to-peer | 建基於 transactional 的多主節點 | 在寫入已分區的節點之間擴展讀寫 | 支援（Enterprise） | 不支援 | 不支援 |
| Bidirectional transactional | 兩部伺服器之間雙向 | 兩部伺服器互相發佈給對方 | 支援 | 支援 | 不支援 |
| Updatable subscriptions | Subscriber 的變更回傳 | 只限舊有設計 | 已棄用 | 不支援 | 不支援 |

較少見類型的說明：

- **Peer-to-peer** 建基於 transactional replication，只在 Enterprise edition 提供。每個節點都向其他所有節點發佈及訂閱。所有節點需要相同的 schema 及資料，Learn 要求應用程式把寫入分區，令每一列只在一個節點寫入。衝突偵測見 [Replication Conflicts](/docs/sql-server/replication-conflicts)。
- **Bidirectional transactional** 在 `sp_addsubscription` 使用 `@loopback_detection = N'true'`，避免變更被送回來源。Learn 警告，如果 `@@SERVERNAME` 沒有傳回完整名稱，可能出現 primary key 違規。
- **Updatable subscriptions**（immediate 及 queued updating）在 Learn 上記載為 SQL Server 2012 至 2016 支援並計劃移除，並建議新開發避免使用。這些選項在 SQL Server 2019、2022 及 2025 是否仍可運作，本頁未經驗證。不要以它們設計新系統；請改用 peer-to-peer 或 bidirectional transactional replication。

## Choosing Replication or an Alternative

Replication 不是複製資料的唯一方法。按你要複製甚麼及原因選擇工具。

| 選項 | 範圍 | 目標可讀 | 主要用途 | 備註 |
| --- | --- | --- | --- | --- |
| Transactional replication | 選定的資料表、資料列、欄位 | 可以，而且完全可寫（變更不會回傳） | 分發資料到其他系統、報表 | 目標可以有不同的索引。每個資料表需要 primary key。 |
| Always On availability groups | 整個資料庫 | 可選擇使用可讀 secondary | 高可用性及災難復原 | 自動 failover，schema 及資料相同。不適用於部分資料表。 |
| Log shipping | 整個資料庫 | 只在 standby 模式、兩次還原之間 | 暖備援、簡單災難復原 | Backup、copy 及 restore jobs。手動 failover。 |
| Change Data Capture (CDC) | 選定的資料表 | 可查詢的 change tables | 以完整變更歷史供應 ETL 或串流管道 | 非同步讀取 log 並寫入 change tables。使用 SQL Server Agent 的 capture 及 cleanup jobs。 |
| Change Tracking | 選定的資料表 | 可查詢的變更 metadata | 告訴應用程式或同步程序哪些列已變更 | 同步而且輕量。只記錄某列已變更，不記錄舊值。 |

經驗法則：

- 需要整個資料庫 failover：availability groups（Azure 上用 failover groups）。
- 需要有自己索引的報表副本，或只需部分資料表：transactional replication。
- 需要自建管道把變更拉入 data lake 或 data warehouse：CDC。
- 需要流動或離線用戶端同步淨變更：Change Tracking。
- 同一資料庫可同時啟用 CDC 及 transactional replication。這時只由 transactional 的 Log Reader 為兩者收集變更，而且部分效能選項不受支援（見下文注意事項）。

## Step by Step Transactional Replication

範例在 Publisher `SQLPUB01` 上使用 local Distributor，資料庫為 `SalesDb`，資料表為 `dbo.Orders`，並以 push subscription 複製到 `SQLSUB01` 上的 `SalesDb_Replica`。所有腳本都使用 sqlcmd scripting variables，與 Learn 的做法相同，所以登入名稱及密碼在執行時傳入，從不儲存在腳本檔案中。

先決條件：

1. Publisher 及 Subscriber 上的 SQL Server Agent 正在運行，並設為自動啟動。
2. 供 agents 使用的 Windows 帳戶（此處為 `CONTOSO\svc-repl`），擁有 replication agent security model 所述的權限。
3. 一個 snapshot 共用資料夾，例如 `\\SQLPUB01\repldata`，Snapshot Agent 帳戶可寫入，Distribution Agent 帳戶可讀取。
4. 已在 Subscriber 建立空白資料庫 `SalesDb_Replica`。
5. 每個已發佈資料表都有 primary key。

以 sqlcmd 執行腳本。密碼來自由你的 secret store 或 pipeline 設定的環境變數。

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
以 `-v` 傳入的值在 sqlcmd 運行期間可能在程序清單中被看見。在共用機器上，最好在 SSMS 以 SQLCMD 模式互動執行腳本，或在其他人無法登入的 pipeline agent 上執行。
:::

### Step 1 Configure the Distributor

`sp_adddistributor` 登記 Distributor。使用 local Distributor 時，`@password` 可以留空，系統會設為隨機值。`sp_adddistributiondb` 建立 `distribution` 資料庫。以下的保留值都是預設值：命令最少保留 0 小時、最多 72 小時，agent 歷史保留 48 小時。`sp_adddistpublisher` 把 Publisher 登記到這個 Distributor，並設定預設 snapshot 資料夾。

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

SQL Server 2025 改變了連接 remote Distributor 的方式：`sp_adddistributor` 新增 `@encrypt_distributor_connection`（預設為 mandatory）及 `@trust_distributor_certificate`，所以 Distributor 需要一張 Publisher 信任的憑證。SQL Server 2025 CU8 新增 `@multi_subnet_failover`。升級使用 remote Distributor 的拓撲之前，請檢查這些參數。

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

`@optname = N'publish'` 啟用 transactional 及 snapshot 發佈。Merge 發佈使用 `N'merge publish'`。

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

Snapshot Agent 的預設 `@frequency_type` 是 4（每日）。Transactional replication 甚少需要每日產生新 snapshot，所以範例使用 1（一次），並在步驟 5 手動啟動 agent。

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

`@identityrangemanagementoption = N'manual'` 會在 Subscriber 上把 identity 欄位標記為 `NOT FOR REPLICATION`，令 replication 插入的資料保留 Publisher 的值。資料列篩選使用 `@filter_clause`，欄位篩選使用 `sp_articlecolumn`。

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

`@frequency_type = 64`（預設值）令 Distribution Agent 持續運行。`@sync_type = N'automatic'` 會先套用 snapshot。大型資料庫可用 `N'initialize with backup'`，改為從 backup 初始化 Subscriber，避免漫長的 bulk copy。這需要以 `@allow_initialize_from_backup = N'true'`（並配合 `@immediate_sync = N'true'`）建立 publication，而 `sp_addsubscription` 必須提供 `@backupdevicetype` 及 `@backupdevicename`。

### Step 6 Verify

```sql
-- At the Publisher
USE SalesDb;
GO
EXEC sp_helppublication @publication = N'SalesDb_Orders_Tran';
EXEC sp_helpsubscription @publication = N'SalesDb_Orders_Tran';
GO
```

然後開啟 Replication Monitor，確認 snapshot 已送達，在 Publisher 插入一列測試資料，並確認它到達 Subscriber。發佈一個 tracer token（見監控一節）以量度端到端延遲。

## Replication with Azure SQL

### Azure SQL Database as a Subscriber

Azure SQL Database 只可以作為單向 transactional 或 snapshot replication 的 **push Subscriber**，不可以作為 Publisher 或 Distributor。Learn 的重點規則：

- Publisher 及 Distributor 必須是 SQL Server 2016 或以後版本（本地或 Azure VM 上），或 Azure SQL Managed Instance。不受支援的版本會出現 MSSQL_REPL20084 及 MSSQL_REPL40532 等錯誤。
- 在 Publisher 上以 T-SQL 或 SSMS 設定，而不是在 Azure portal。由 SQL Server 一方監控及排解問題。
- 連接 Azure SQL Database 時使用 SQL authentication，或以 service principal 使用 Microsoft Entra ID。Azure Arc enabled SQL Servers 可以使用 Microsoft Entra ID。
- `sp_addsubscription` 只支援 `@subscriber_type = 0`。
- 每個被複製的資料表都需要 primary key。
- 不支援 bidirectional、immediate updating、queued updating 及 peer-to-peer replication。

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

Distributor 需要可向外連接 logical server 的 TCP 1433，以及允許它的伺服器防火牆規則或 private endpoint。網絡選項見 [Azure SQL](/docs/cloud/azure/azure-sql)。

### Azure SQL Managed Instance

Managed Instance 支援 transactional 及 snapshot replication，可以作為 Publisher、Distributor、push Subscriber 及 pull Subscriber。不支援 merge、peer-to-peer 及 updatable subscriptions。支援 bidirectional transactional replication。服務本身的詳情見 [Azure SQL Managed Instance](/docs/cloud/azure/azure-sql-managed-instance)。

設計之前值得知道的限制：

- Managed Instance Subscriber 需要 SQL Server 2017 或以後版本的 Publisher。
- Distributor 版本必須等於或新於 Publisher 版本。
- Publisher 及 Distributor 必須同在雲端或同在本地。Managed Instance 上的 remote Distributor 必須與 Publisher 位於相同的 virtual network 及地點。
- 當 Distributor 是 Managed Instance 而 Subscriber 不是時，不支援 pull subscriptions。
- Snapshot 工作目錄是一個 Azure Files 共用。`sp_adddistpublisher` 接受 `@storage_connection_string`。Instance 需要可向外連接 storage account 的 TCP 445（否則出現 error 53），而當 Subscriber 不是 Managed Instance 時，亦需要向外的 1433。位於不同 virtual network 的 instances 需要 VNet peering。
- Agent 連線建議使用 Microsoft Entra managed identity authentication。
- 限制：每個 instance 最多 30 個 Distribution Agents，而 Azure Files 共用中的 snapshot 檔案不會自動刪除。
- 如果 Publisher 或 Distributor instance 位於 failover group，failover 之後必須在新的 primary 上刪除並重新設定 publications。

## Monitoring

### Replication Monitor

Replication Monitor（在 SSMS 對 **Replication** 按右鍵，選擇 **Launch Replication Monitor**）顯示每個 Publisher、publication 及 subscription 的狀態、延遲及 agent 歷史。你亦可在這裏發佈 tracer tokens，並查看延遲及即將到期 subscriptions 等閾值的警告。

### Tracer Tokens

Tracer token 是寫入 Publisher log 的細小標記。它到達 Distributor 及每個 Subscriber 所需的時間就是真正的延遲。在 Publisher 的 publication 資料庫執行以下腳本。延遲欄位的單位是秒，NULL 代表 token 尚未到達。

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

這些查詢在 Distributor 上執行。`MSdistribution_history.runstatus` 的值：1 start、2 succeed、3 in progress、4 idle、5 retry、6 fail。這個資料表中的延遲欄位單位是毫秒。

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

在 SQL Server 2019 CU17 之前，`sp_replmonitorsubscriptionpendingcmds` 對 peer-to-peer publications 傳回錯誤的數目。

### Distribution Cleanup

Distribution 資料庫會保留命令，直至每個 Subscriber 都已收到而且已過最短保留期，但不會超過 `@max_distretention`（預設 72 小時）。一個 cleanup Agent job 會分批刪除過期資料列（預設 `@deletebatchsize_xact` 為 5000、`@deletebatchsize_cmd` 為 2000）。在最長保留期內沒有同步的 subscription 會被標記為 inactive，必須重新初始化。Distribution 資料庫很大或持續增長，通常代表有 Subscriber 落後或離線，所以先檢查待處理命令。

## Operational Gotchas

- **Primary keys。** Transactional publication 中的資料表必須有 primary key。你不能發佈 heap。Azure SQL Database Subscriber 亦需要。
- **Schema 變更。** 使用 `@replicate_ddl = 1`（SQL Server Publisher 的預設值）時，以 T-SQL 執行的 `ALTER TABLE ... ADD` 欄位會被複製。修改或刪除欄位一定會被複製，即使 `@replicate_ddl = 0` 亦然。你不能刪除屬於 primary key 的欄位。請以 T-SQL 或 SMO 進行變更；SSMS 資料表設計工具會刪除並重建資料表，對已發佈的資料表會失敗。不支援為已發佈的資料表加入 identity 欄位。
- **Identity 範圍。** 單向 transactional replication 而且 Subscriber 沒有寫入時，手動 identity 管理已經足夠。如果 Subscriber 亦會插入（bidirectional、peer-to-peer），請給每個節點自己的範圍，例如用 seed 及 increment，並確保欄位是 `NOT FOR REPLICATION`。
- **大型交易。** 一個刪除一千萬列的 `DELETE` 會變成一千萬個命令。請分批進行大量資料變更。Log Reader 的 `-MaxCmdsInTran` 參數可以拆分大型交易，但 Learn 指出它不應長期啟用，而且在資料庫同時啟用 CDC 時不受支援。Distribution Agent 的 `-SubscriptionStreams` 可以加快套用速度，但如果某個 stream 失敗，agent 會退回使用單一連線。
- **Transaction log 增長。** Publisher 的 log 不會截斷 Log Reader Agent 尚未處理的交易，所以 Log Reader Agent 停止即代表 log 持續增長。Managed Instance 對 log 已滿的指引是：停止 Log Reader Agent，以 `@reset = 1` 執行 `sp_repldone`，然後重新初始化 subscriptions。
- **重新初始化。** Transactional 及 snapshot replication 可以只重新初始化單一 article；merge replication 會重新初始化所有 articles。重新初始化大型資料表代表新的 snapshot 及 bulk copy，所以要安排時間。Peer-to-peer 節點不能重新初始化；請改為從 backup 還原。
- **Subscriber 寫入。** 在單向 transactional replication 中，Subscriber 並非唯讀。任何本機寫入都可能在之後引致 error 20598 或 2627。見 [Replication Conflicts](/docs/sql-server/replication-conflicts)。
- **定期驗證。** 按排程及在事故之後執行 publication validation。見 [Data Reconciliation](/docs/sql-server/data-reconciliation)。
- **追蹤緩慢的套用。** 在 Subscriber 使用 Extended Events 找出緩慢的 replication 命令或阻塞。見 [SQL Server Profiler and Extended Events](/docs/sql-server/sql-profiler)。

## 參考資料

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
