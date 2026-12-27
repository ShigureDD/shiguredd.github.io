---
sidebar_position: 3.7
description: "使用彈性作業在多個 Azure SQL 資料庫上按排程執行 T-SQL。涵蓋作業代理程式與作業資料庫、服務層級、使用者指派的受控識別、入口網站步驟、目標群組、統計資料維護作業、UTC 排程、監控、輸出資料表、PowerShell、私人端點，以及需要預先規劃的限制。"
author: ShigureDD
tags:
  - Azure
  - SQL Server
  - Database
keywords:
  - azure sql elastic jobs
  - elastic job agent
  - jobs.sp_add_job
  - jobs.sp_add_jobstep
  - jobs.sp_add_target_group_member
  - jobs.job_executions
  - user-assigned managed identity
  - New-AzSqlElasticJobAgent
last_update:
  date: 2026/12/27 GMT+8
  author: ShigureDD
---

# Azure SQL 彈性作業

Azure SQL Database 沒有 SQL Server Agent，彈性作業正是用來填補這個空缺。彈性作業代理程式可以按排程或隨選方式，同時對多個資料庫執行 T-SQL。這些資料庫可以位於不同的邏輯伺服器、彈性集區、訂用帳戶及區域。

本頁從零開始建立代理程式，然後用它執行 [索引與統計資料維護](/docs/sql-server/index-statistics-maintenance) 中的統計資料維護程序。維護指令碼本身放在該頁，本頁只說明代理程式、安全性模型及營運細節。

:::note
不少彈性作業教學是在預覽期間撰寫的。正式推出後，有幾項細節已經改變。代理程式現在可以使用使用者指派的受控識別，不必再儲存密碼。私人端點取代了防火牆規則。作業資料庫不能使用 Hyperscale。代理程式有收費的容量層級。Managed Instance 仍然不支援彈性作業。參考任何舊教學前，請先對照目前的 Microsoft Learn 頁面。
:::

## 彈性作業是甚麼 {#what-elastic-jobs-are}

彈性作業是一組 T-SQL 步驟，由代理程式對目標群組執行。代理程式在執行時才解析目標群組的成員。以伺服器作為目標，代表作業開始時該伺服器上的所有資料庫。新建立的資料庫會在下一次執行時自動納入，無須修改作業。

- 彈性作業中的所有時間都是 UTC。
- 每次執行都會記錄在作業資料庫中。
- 每個步驟失敗時都會以指數退避方式重試。
- 作業可以透過 T-SQL、PowerShell、REST API、Azure 入口網站及 ARM 範本管理。

## 何時使用彈性作業 {#when-to-use-elastic-jobs}

| 選項 | 執行位置 | 涵蓋範圍 | 適用情況 |
| --- | --- | --- | --- |
| 彈性作業 | Azure SQL Database | 跨伺服器、集區、訂用帳戶及區域的多個資料庫 | 在大量資料庫上執行相同的 T-SQL，例如維護、資料收集或結構描述檢查 |
| SQL Server Agent | SQL Server 及 Azure SQL Managed Instance | 同一執行個體內的資料庫 | 單一執行個體上的作業，支援 T-SQL、PowerShell、SSIS 及複寫步驟 |
| Azure Automation Runbook | Automation 帳戶 | PowerShell 或 Python Runbook 能連線的任何資源 | T-SQL 以外的邏輯，例如呼叫 Azure API 或調整資源規模 |
| Azure Functions 計時器觸發程序 | 函式應用程式 | 程式碼能連線的任何資源 | 屬於應用程式的一部分、隨程式碼一併部署的排程工作 |

如果工作是純 T-SQL，而目標是大量 Azure SQL 資料庫，便應選用彈性作業。在 Managed Instance 上，請改用 SQL Server Agent，詳見 [Azure SQL Managed Instance](/docs/cloud/azure/azure-sql-managed-instance#sql-agent-jobs)。彈性作業不能以 Managed Instance 的資料庫作為目標。如需以程式碼實作的排程器，請參閱 [Function App Cron Job](/docs/cloud/azure/function-app-cron-job)。

## 元件 {#components}

```mermaid
flowchart LR
    A["Elastic job agent"] --> B["Job database (S1 or higher)"]
    A --> C["Target group ContosoDatabases"]
    C --> D["Server contoso-sql"]
    C --> E["Elastic pool contoso-pool"]
    C --> F["Database AppDb"]
    A --> G["Output database ContosoJobResults"]
    H["User-assigned managed identity"] -.-> A
```

| 元件 | 說明 |
| --- | --- |
| 彈性作業代理程式 | 負責執行作業的 Azure 資源，本身不保存資料。 |
| 作業資料庫 | 一個 Azure SQL 資料庫，在 `jobs` 結構描述中儲存作業定義、排程及歷程記錄 |
| 目標群組 | 由伺服器、彈性集區及資料庫組成的具名清單，可加入排除項目 |
| 作業 | 具名的工作單位，可設定排程。一個作業包含一個或多個步驟。 |
| 作業步驟 | 一段 T-SQL 指令碼、一個目標群組、逾時設定、重試原則，以及可選的輸出資料表 |
| 識別或認證 | 代理程式連線到目標時使用的使用者指派的受控識別或資料庫範圍認證 |

代理程式本身不能以 T-SQL 建立，只能透過入口網站、PowerShell 或 REST API 建立。之後的目標群組、作業及步驟等工作，都可以在作業資料庫中以 T-SQL 完成。

## 作業代理程式層級與成本 {#job-agent-tiers-and-cost}

代理程式層級決定代理程式可以同時連線多少個目標資料庫。

| 層級 | 最大並行目標數 |
| --- | --- |
| JA100（預設） | 100 |
| JA200 | 200 |
| JA400 | 400 |
| JA800 | 800 |

超出上限的目標會排隊等候。在 JA100 上執行一個有 110 個目標的作業時，會先啟動 100 個，其餘 10 個需要等候。大部分環境使用 JA100 已經足夠。變更層級是非同步進行的。

費用分為兩部分。作業資料庫按一般資料庫計費。代理程式按層級另有定價，列於 Azure SQL Database 定價頁的彈性作業部分。價格會變動，請查閱定價頁，不要照抄網誌文章中的數字。

## 先決條件 {#prerequisites}

- 一個用來存放代理程式及作業資料庫的邏輯伺服器。本頁使用資源群組 `rg-contoso` 中、位於 `eastasia` 區域的 `contoso-sql`。
- 一個全新的空白資料庫作為作業資料庫。Microsoft 建議使用 DTU S1 或更高的服務目標。它必須與代理程式位於同一部伺服器。
- 作業資料庫不能使用 Hyperscale，不能是啟用自動暫停的無伺服器資料庫，也不能匯出為 BACPAC 檔案。
- 一個供代理程式使用的使用者指派的受控識別。建立受控識別需要 Managed Identity Contributor 角色。
- 所有目標伺服器及輸出伺服器都已啟用 Microsoft Entra 驗證。
- 如計劃使用私人端點，訂用帳戶需已註冊 `Microsoft.Network` 資源提供者。

不要在作業資料庫中建立自己的物件。這個資料庫專屬於代理程式。

## 在入口網站建立作業資料庫 {#create-the-job-database-in-the-portal}

1. 在 Azure 入口網站開啟 **Create SQL Database**。
2. 在 **Basics** 索引標籤中，選擇訂用帳戶、`rg-contoso` 及伺服器 `contoso-sql`。
3. 輸入 `contoso-jobs-db` 作為資料庫名稱。
4. 將 **Want to use SQL elastic pool** 保持為 **No**。
5. 在 **Compute + storage** 下，選擇 **Configure database**。
6. 在 **Service tier** 中，選擇以 DTU 為基礎的 Standard 層級，並選擇 S1 或更高。DTU 選項的確切文字未能在 Microsoft Learn 上確認。
7. 選擇 **Next: Networking**，保留預設值，然後選擇 **Review + create** 及 **Create**。

## 在入口網站建立使用者指派的受控識別 {#create-a-user-assigned-managed-identity-in-the-portal}

1. 在入口網站搜尋 **Managed Identities**，然後選擇 **Create**。
2. 選擇訂用帳戶、`rg-contoso` 及區域 `eastasia`。
3. 輸入 `contoso-jobs-umi` 作為名稱。名稱須以字母或數字開頭，可包含字母、數字、連字號及底線。
4. 選擇 **Review + create**，然後選擇 **Create**。

Microsoft 建議彈性作業使用使用者指派的受控識別。每個代理程式可以有一個使用者指派的識別。系統指派的識別不受支援。

## 在入口網站建立彈性作業代理程式 {#create-the-elastic-job-agent-in-the-portal}

1. 在入口網站搜尋 **Elastic Job agents**，然後選擇 **Create**。
2. 輸入 `contoso-jobs-agent` 作為 **Elastic job agent name**。
3. 選擇 **Subscription** 及 **Resource group** `rg-contoso`。
4. 選擇伺服器 `contoso-sql`。在 **Job database** 中選擇 `contoso-jobs-db`。
5. 在 **Service tier** 中保留 **JA100**，除非你已確定需要更多並行目標。
6. 選擇 **Next: Identity**，然後選擇 **Add User-Assigned Managed Identity**。選擇 `contoso-jobs-umi`，再選擇 **Add**。
7. 選擇 **Next: Tags**，然後依次選擇 **Review + create** 及 **Create**。

日後如要更換識別，請開啟代理程式，在 **Security** 下選擇 **Identity**。如要變更層級，請開啟代理程式，選擇 **Scale Up/Down**，選擇新的 **Service tier**，檢查費用後選擇 **Update**。

## 在目標資料庫建立使用者 {#create-users-in-the-target-databases}

代理程式設有使用者指派的受控識別時，會以該識別連線到每個目標。此時目標不會使用 SQL 驗證。每個目標都需要為該識別建立資料庫使用者。

首先，在每部目標伺服器及輸出伺服器上設定 Microsoft Entra 管理員，以便建立 Entra 使用者。

1. 在入口網站開啟邏輯伺服器。
2. 在 **Settings** 下，選擇 **Microsoft Entra ID**。
3. 選擇 **Set admin**，選取使用者或群組，然後選擇 **Select**。
4. 選擇 **Save**。

然後以 Entra 管理員身分，使用 SSMS 或其他用戶端連線到各伺服器，並執行以下指令碼。

```sql
-- Run in master on each target server that is added as a SqlServer or SqlElasticPool target.
-- The agent reads master to list the databases on the server or in the pool.
CREATE USER [contoso-jobs-umi] FROM EXTERNAL PROVIDER;
```

```sql
-- Run in each target database.
CREATE USER [contoso-jobs-umi] FROM EXTERNAL PROVIDER;

-- Least privilege for dbo.usp_UpdateModifiedStatistics.
-- The procedure runs UPDATE STATISTICS through sp_executesql, so ownership chaining
-- does not cover it. The identity needs ALTER on the tables it updates.
GRANT EXECUTE ON OBJECT::dbo.usp_UpdateModifiedStatistics TO [contoso-jobs-umi];
GRANT ALTER, SELECT ON SCHEMA::dbo TO [contoso-jobs-umi];
```

```sql
-- Run in the output database ContosoJobResults on contoso-sql.
CREATE USER [contoso-jobs-umi] FROM EXTERNAL PROVIDER;
GRANT CREATE TABLE TO [contoso-jobs-umi];
GRANT ALTER, SELECT, INSERT, UPDATE, DELETE ON SCHEMA::dbo TO [contoso-jobs-umi];
```

`UPDATE STATISTICS` 需要資料表的 ALTER 權限。`SELECT` 權限讓程序能看到它所讀取的統計資料中繼資料。請以擁有相同授權的使用者身分連線，先以 `@DryRun = 1` 執行程序一次。如果沒有輸出任何命令，可能是缺少某項權限，也可能是沒有統計資料達到門檻。請以管理員身分執行相同的試執行，以區分兩者。切勿為了讓作業成功而授予 `db_owner`。如果結構描述層級的授權仍不足夠，`db_ddladmin` 是範圍較窄的後備選擇。

### 以資料庫範圍認證代替識別 {#database-scoped-credentials-instead-of-an-identity}

只有在無法使用受控識別時才使用認證。此時代理程式以 SQL 登入驗證，其密碼儲存在作業資料庫中。

```sql
-- Run in the job database contoso-jobs-db. Only for agents without a managed identity.
CREATE MASTER KEY ENCRYPTION BY PASSWORD = '<strong password>';

-- Used to run the job steps on each target database.
CREATE DATABASE SCOPED CREDENTIAL JobRunCredential
    WITH IDENTITY = 'contoso_job_runner', SECRET = '<strong password>';

-- Used only to list databases on servers and pools. Needs a login and user in master.
CREATE DATABASE SCOPED CREDENTIAL MasterRefreshCredential
    WITH IDENTITY = 'contoso_job_refresh', SECRET = '<strong password>';
```

認證的識別及密碼必須與每個目標上的登入及使用者相符。每個步驟需傳入 `@credential_name`，每個伺服器或集區成員需傳入 `@refresh_credential_name`，寫入輸出的步驟需傳入 `@output_credential_name`。使用受控識別時，三者都應省略。按照 Microsoft 的建議，重新整理用的認證應與執行用的認證分開。

## 建立目標群組 {#create-a-target-group}

在作業資料庫 `contoso-jobs-db` 中執行以下指令碼。伺服器名稱必須包含 `.database.windows.net`。維護頁面會建立相同的 `ContosoDatabases` 群組及 `ContosoStatisticsMaintenance` 作業。請只對同一個作業資料庫執行其中一份指令碼，或為物件改名。

```sql
EXEC jobs.sp_add_target_group @target_group_name = N'ContosoDatabases';

-- Every database on a server, resolved each time the job runs.
EXEC jobs.sp_add_target_group_member
    @target_group_name = N'ContosoDatabases',
    @target_type       = N'SqlServer',
    @server_name       = N'contoso-sql.database.windows.net';

-- Exclude the job database and the output database from that server.
EXEC jobs.sp_add_target_group_member
    @target_group_name = N'ContosoDatabases',
    @membership_type   = N'Exclude',
    @target_type       = N'SqlDatabase',
    @server_name       = N'contoso-sql.database.windows.net',
    @database_name     = N'contoso-jobs-db';

EXEC jobs.sp_add_target_group_member
    @target_group_name = N'ContosoDatabases',
    @membership_type   = N'Exclude',
    @target_type       = N'SqlDatabase',
    @server_name       = N'contoso-sql.database.windows.net',
    @database_name     = N'ContosoJobResults';

-- Every database in an elastic pool on another server.
EXEC jobs.sp_add_target_group_member
    @target_group_name = N'ContosoDatabases',
    @target_type       = N'SqlElasticPool',
    @server_name       = N'contoso-sql-02.database.windows.net',
    @elastic_pool_name = N'contoso-pool';

-- One single database on a third server.
EXEC jobs.sp_add_target_group_member
    @target_group_name = N'ContosoDatabases',
    @target_type       = N'SqlDatabase',
    @server_name       = N'contoso-sql-03.database.windows.net',
    @database_name     = N'AppDb';

-- Review the members.
SELECT target_group_name, membership_type, target_type,
       server_name, elastic_pool_name, database_name
FROM jobs.target_group_members
WHERE target_group_name = N'ContosoDatabases';
```

`@membership_type` 的預設值是 `Include`。伺服器及集區成員在執行時展開，單一資料庫成員則固定不變。由於每次執行都會重新整理成員，兩次執行之間新增或刪除的資料庫，會自動納入或略過，無須修改群組。

## 建立統計資料維護作業 {#create-a-statistics-maintenance-job}

以下步驟會呼叫 `dbo.usp_UpdateModifiedStatistics`。請先在每個目標資料庫中建立這個程序。程序的程式碼及設計理由見 [索引與統計資料維護](/docs/sql-server/index-statistics-maintenance)。該頁亦提供一個可試執行的索引維護指令碼，你可以把它包裝成程序，再以相同方式呼叫。

```sql
-- Run in the job database contoso-jobs-db.
EXEC jobs.sp_add_job
    @job_name    = N'ContosoStatisticsMaintenance',
    @description = N'Update modified statistics on every Contoso database';

EXEC jobs.sp_add_jobstep
    @job_name                       = N'ContosoStatisticsMaintenance',
    @step_name                      = N'UpdateModifiedStatistics',
    @command                        = N'EXEC dbo.usp_UpdateModifiedStatistics @DryRun = 0;',
    @target_group_name              = N'ContosoDatabases',
    @retry_attempts                 = 3,
    @initial_retry_interval_seconds = 60,
    @maximum_retry_interval_seconds = 600,
    @step_timeout_seconds           = 7200,
    @max_parallelism                = 4;

-- Review the current version of the job steps.
SELECT js.*
FROM jobs.jobsteps AS js
JOIN jobs.jobs AS j
  ON j.job_id = js.job_id AND j.job_version = js.job_version
WHERE js.job_name = N'ContosoStatisticsMaintenance';
```

修改預設值之前，應先了解它們。

| 參數 | 預設值 | 說明 |
| --- | --- | --- |
| `@retry_attempts` | 10 | 重試 10 次，即每個目標最多嘗試 11 次 |
| `@initial_retry_interval_seconds` | 1 | 第一次重試前的等候時間 |
| `@maximum_retry_interval_seconds` | 120 | 等候時間的上限 |
| `@retry_interval_backoff_multiplier` | 2.0 | 每次等候時間加倍 |
| `@step_timeout_seconds` | 43200 | 即 12 小時。執行超過此時間的步驟會以 TimedOut 結束。 |
| `@max_parallelism` | 未設定 | 每個彈性集區中同時執行此步驟的資料庫數目上限，包括目標伺服器內的集區 |

新建立的作業預設為停用。新增或修改步驟會產生新的作業版本。正在執行的作業會沿用開始時的版本。

## 為作業設定排程 {#schedule-the-job}

排程設定在作業本身，沒有獨立的排程物件。所有時間都是 UTC。香港時間是 UTC+8。香港時間凌晨兩點，即是前一天的 UTC 晚上六點。

```sql
-- Run in the job database contoso-jobs-db.
-- Daily at 18:00 UTC, which is 02:00 the next day in Hong Kong.
EXEC jobs.sp_update_job
    @job_name                = N'ContosoStatisticsMaintenance',
    @enabled                 = 1,
    @schedule_interval_type  = N'Days',
    @schedule_interval_count = 1,
    @schedule_start_time     = N'2027-01-04T18:00:00';
```

- `@schedule_interval_type` 接受 `Once`、`Minutes`、`Hours`、`Days`、`Weeks` 及 `Months`。
- 請使用未來的開始時間。如果啟用作業時開始時間已經過去，代理程式會把錯過的執行視為到期，並立即啟動一次。
- 基於同樣原因，重新啟用停用了一段時間的作業前，請先更新 `@schedule_start_time`。
- 如要暫停作業，請以 `jobs.sp_update_job` 設定 `@enabled = 0`。

## 啟動、監控及取消 {#start-monitor-and-cancel}

```sql
-- Run in the job database contoso-jobs-db.
-- Start a run now, outside the schedule.
DECLARE @je uniqueidentifier;
EXEC jobs.sp_start_job
    @job_name         = N'ContosoStatisticsMaintenance',
    @job_execution_id = @je OUTPUT;
SELECT @je AS job_execution_id;

-- One row per job run. step_id IS NULL marks the top-level row.
SELECT job_execution_id, lifecycle, create_time, start_time, end_time, last_message
FROM jobs.job_executions
WHERE job_name = N'ContosoStatisticsMaintenance'
  AND step_id IS NULL
ORDER BY create_time DESC;

-- Per target detail for the same job, newest first.
SELECT job_execution_id, step_id, target_server_name, target_database_name,
       lifecycle, current_attempts, start_time, end_time, last_message
FROM jobs.job_executions
WHERE job_name = N'ContosoStatisticsMaintenance'
  AND step_id IS NOT NULL
ORDER BY create_time DESC;

-- Everything still running.
SELECT job_name, job_execution_id, step_id, target_database_name, lifecycle
FROM jobs.job_executions
WHERE is_active = 1;
```

```sql
-- Cancel a run. Use the job_execution_id from the queries above.
EXEC jobs.sp_stop_job @job_execution_id = '00000000-0000-0000-0000-000000000000';
```

`lifecycle` 欄顯示每一列的狀態。

| Lifecycle | 意義 |
| --- | --- |
| Created | 執行已建立，尚未開始 |
| InProgress | 正在執行 |
| WaitingForRetry | 上一次嘗試失敗，步驟正在等候下一次重試 |
| Succeeded | 執行成功完成 |
| SucceededWithSkipped | 執行已完成，但部分子執行被略過 |
| Failed | 執行失敗，且已用盡重試次數 |
| TimedOut | 執行超過步驟逾時設定 |
| Canceled | 執行已被取消 |
| Skipped | 同一目標上已有相同步驟的另一個執行正在進行 |
| WaitingForChildJobExecutions | 父執行正在等候其子執行完成 |

在入口網站中開啟代理程式，**Overview** 頁面會列出最近的作業執行。系統清理作業會清除超過 45 天的歷程記錄。如要移除較新的記錄，請以 `@job_name` 及 `@oldest_date` 執行 `jobs.sp_purge_jobhistory`。

## 將輸出擷取到資料表 {#capture-output-to-a-table}

步驟可以把結果集寫入另一個資料庫的資料表。以下作業會收集每個目標資料庫中最舊統計資料物件的更新時間。

```sql
-- Run in the job database contoso-jobs-db.
EXEC jobs.sp_add_job
    @job_name    = N'ContosoStatisticsAgeReport',
    @description = N'Collect statistics age from every Contoso database';

EXEC jobs.sp_add_jobstep
    @job_name             = N'ContosoStatisticsAgeReport',
    @step_name            = N'CollectStatisticsAge',
    @command              = N'SELECT DB_NAME() AS database_name,
       COUNT(*) AS stats_count,
       MIN(STATS_DATE(s.object_id, s.stats_id)) AS oldest_stats_update
FROM sys.stats AS s
JOIN sys.objects AS o ON o.object_id = s.object_id
WHERE o.is_ms_shipped = 0;',
    @target_group_name    = N'ContosoDatabases',
    @output_type          = N'SqlDatabase',
    @output_server_name   = N'contoso-sql.database.windows.net',
    @output_database_name = N'ContosoJobResults',
    @output_schema_name   = N'dbo',
    @output_table_name    = N'StatisticsAge';

EXEC jobs.sp_start_job @job_name = N'ContosoStatisticsAgeReport';
```

- 如果輸出資料表不存在，代理程式會在第一次執行時建立。
- 如果自行建立資料表，請加入 `internal_execution_id uniqueidentifier` 欄，並在該欄上建立名為 `IX_<TableName>_Internal_Execution_ID` 的非叢集索引。
- `@output_type` 只接受 `SqlDatabase`。
- `sys.stats` 等目錄檢視只會顯示識別有權查看的物件。前面指令碼中的 `SELECT` 授權已足夠此報表使用。

## 在入口網站設定警示 {#alerts-in-the-portal}

1. 開啟代理程式，依次選擇 **Monitoring**、**Alerts** 及 **Create alert rule**。
2. 選擇訊號。Microsoft Learn 列出 **Elastic Jobs Executions Failed**、**Elastic Jobs Executions Successful** 及 **Elastic Jobs Executions Timed Out**。
3. 將 **Threshold value** 設為 0，讓任何失敗或逾時的執行都會觸發警示。
4. 選擇 **Next: Actions**，建立或選擇動作群組。
5. 選擇 **Next: Details**，輸入 **Alert rule name**。
6. 選擇 **Review + create**。

Microsoft Learn 的概觀頁把失敗指標稱為「Failed Elastic jobs」，教學頁則使用上述名稱。請選擇描述中提及失敗執行的訊號。

## 使用 PowerShell 建立及調整代理程式 {#create-and-scale-the-agent-with-powershell}

Az.Sql 模組提供代理程式、目標群組、作業及步驟的 Cmdlet。Azure CLI 沒有 `az sql elastic-job` 命令群組，請改用 PowerShell、REST API 或入口網站。

```powershell
# Placeholder names only. Requires the Az.Sql and Az.ManagedServiceIdentity modules.
Connect-AzAccount -Subscription '00000000-0000-0000-0000-000000000000'

# Job database, DTU S1, on the agent server.
New-AzSqlDatabase -ResourceGroupName 'rg-contoso' -ServerName 'contoso-sql' `
    -DatabaseName 'contoso-jobs-db' -RequestedServiceObjectiveName 'S1'

# User-assigned managed identity for the agent.
$umi = New-AzUserAssignedIdentity -ResourceGroupName 'rg-contoso' `
    -Name 'contoso-jobs-umi' -Location 'eastasia'

# Elastic job agent on the JA100 tier.
New-AzSqlElasticJobAgent -ResourceGroupName 'rg-contoso' -ServerName 'contoso-sql' `
    -DatabaseName 'contoso-jobs-db' -Name 'contoso-jobs-agent' `
    -IdentityType 'UserAssigned' -UserAssignedIdentityId $umi.Id `
    -SkuName 'JA100' -WorkerCount 100

# Scale to JA200 later. The change runs asynchronously.
Set-AzSqlElasticJobAgent -ResourceGroupName 'rg-contoso' -ServerName 'contoso-sql' `
    -Name 'contoso-jobs-agent' -SkuName 'JA200' -WorkerCount 200
```

Cmdlet 參考文件使用 `-UserAssignedIdentityId`，而 Microsoft Learn 的 PowerShell 教學則使用 `-IdentityID`。請以已安裝模組版本的 Cmdlet 參考文件為準。作業亦可以用 `New-AzSqlElasticJobTargetGroup`、`Add-AzSqlElasticJobTarget`、`New-AzSqlElasticJob`、`Add-AzSqlElasticJobStep` 及 `Start-AzSqlElasticJob` 建立。上面的 T-SQL 可以完成相同工作，而且較容易納入原始檔控制。

## 私人端點 {#private-endpoints}

代理程式可以透過服務管理的私人端點連線到目標。即使目標伺服器拒絕公用網絡存取，這種方式仍然有效。它取代了防火牆規則，以及允許 Azure 服務存取伺服器的選項。

1. 開啟代理程式，在 **Security** 下選擇 **Private endpoints**。
2. 選擇 **Add a server and create private endpoint**。
3. 選擇訂用帳戶及目標伺服器，輸入 **Private endpoint name**，然後選擇 **Create private endpoint**。**Connection status** 會顯示 Pending。
4. 開啟目標伺服器，在 **Security** 下選擇 **Networking**，再選擇 **Private access** 索引標籤，然後核准要求。狀態會變為 Approved。
5. 為每部目標伺服器及輸出伺服器重複以上步驟。

每部伺服器需要一個私人端點，而不是每個資料庫一個。代理程式連線到作業資料庫時不會使用這些端點。

## 安全性 {#security}

- 使用使用者指派的受控識別。不必儲存密碼，也不必輪替任何東西。
- 只授予識別每個步驟所需的權限。從上述結構描述層級的授權開始，不要使用 `db_owner`。
- 只有作為伺服器或集區目標的伺服器，才需要在 `master` 中為識別建立使用者。
- 限制可以建立及修改作業的人員。任何能新增步驟的人，都能以代理程式識別在所有目標上執行 T-SQL。作業資料庫中 `jobs_reader` 角色的成員可以讀取作業中繼資料，但不能修改。
- 伺服器及集區目標會在執行時展開。目標伺服器上新建立的資料庫，會在下一次執行時收到作業。不應受影響的資料庫須加以排除。
- 不要直接更新 `jobs` 目錄資料表，請使用預存程序。

## 限制與注意事項 {#limits-and-gotchas}

- **每個步驟都要具冪等性。** 中途失敗的步驟會從頭重試。請使用 `IF NOT EXISTS` 檢查，並確保指令碼重複執行也安全。
- **按步驟調整重試設定。** 預設的 10 次重試適合短暫的暫時性錯誤。對於長時間的維護步驟，減少重試次數並拉長間隔，可避免對已經繁忙的資料庫造成更大壓力。
- **設定合理的逾時。** 預設為 12 小時。較短的逾時可避免卡住的執行與下一次排程重疊。同一目標上重疊的執行會被略過。
- **限制彈性集區中的平行處理。** 集區內所有資料庫共用資源。請使用 `@max_parallelism`，避免維護工作耗盡集區資源。
- **留意代理程式層級。** 超出層級上限的目標會排隊，執行時間因而延長。
- **無伺服器目標會被喚醒。** 作業連線會讓已自動暫停的無伺服器資料庫恢復運作，執行期間需支付運算費用。
- **Hyperscale 可以作為目標。** 但不支援作為作業資料庫。
- **為區域遷移作好準備。** 容錯移轉或遷移到其他區域後，必須在新區域重新建立並啟動代理程式。作業定義會隨作業資料庫一同遷移。
- **過濾稽核雜訊。** 代理程式會持續輪詢作業資料庫。如果該伺服器啟用了稽核，請使用 `Set-AzSqlServerAudit -PredicateExpression` 過濾應用程式名稱 `Microsoft Azure SQL Database elastic jobs`。
- **以 UTC 思考。** 設定 `@schedule_start_time` 前，請先把本地維護時段換算為 UTC。
- **監察作業資料庫。** 如果作業操作變慢，請在作業資料庫中檢查 `sys.dm_db_resource_stats`。如果 CPU、資料 IO 或記錄寫入接近 100%，請調高其規模。解讀這些數字的方法見 [Azure SQL 效能調校](/docs/cloud/azure/azure-sql-performance-tuning)。

## 檢查清單 {#checklist}

| 檢查項目 | 完成條件 |
| --- | --- |
| 作業資料庫 | 位於代理程式伺服器上的全新空白資料庫，S1 或更高，不是 Hyperscale，也不是自動暫停的無伺服器資料庫 |
| 代理程式 | 以 JA100 建立，並設有使用者指派的受控識別 |
| Entra 管理員 | 已在每部目標伺服器及輸出伺服器上設定 |
| 目標使用者 | 識別在每個目標資料庫中都有使用者，伺服器及集區目標亦在 `master` 中有使用者 |
| 授權 | 最小權限授權已透過試執行測試，沒有使用 `db_owner` |
| 目標群組 | 已加入伺服器、集區及資料庫，並排除作業資料庫及輸出資料庫 |
| 步驟 | 具冪等性，並已刻意設定重試、逾時及 `@max_parallelism` |
| 排程 | 已啟用，開始時間為未來的 UTC 時間 |
| 監控 | 失敗及逾時執行的警示會傳送到動作群組 |
| 網絡 | 如已關閉公用存取，每部目標及輸出伺服器上的私人端點均已核准 |

## 參考資料

- [Elastic jobs in Azure SQL Database](https://learn.microsoft.com/en-us/azure/azure-sql/database/elastic-jobs-overview)
- [Tutorial: Create, configure, and manage elastic jobs](https://learn.microsoft.com/en-us/azure/azure-sql/database/elastic-jobs-tutorial)
- [Use Transact-SQL (T-SQL) to create and manage elastic database jobs](https://learn.microsoft.com/en-us/azure/azure-sql/database/elastic-jobs-tsql-create-manage)
- [Create and manage elastic jobs by using PowerShell](https://learn.microsoft.com/en-us/azure/azure-sql/database/elastic-jobs-powershell-create)
- [Automate management tasks in Azure SQL](https://learn.microsoft.com/en-us/azure/azure-sql/database/job-automation-overview)
- [Automate management tasks using SQL Agent jobs in Azure SQL Managed Instance](https://learn.microsoft.com/en-us/azure/azure-sql/managed-instance/job-automation-managed-instance)
- [jobs.sp_add_target_group_member (Azure Elastic Jobs)](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-add-target-group-member-elastic-jobs-transact-sql)
- [jobs.sp_add_job (Azure Elastic Jobs)](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-add-job-elastic-jobs-transact-sql)
- [jobs.sp_add_jobstep (Azure Elastic Jobs)](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-add-jobstep-elastic-jobs-transact-sql)
- [jobs.sp_start_job (Azure Elastic Jobs)](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-start-job-elastic-jobs-transact-sql)
- [jobs.sp_stop_job (Azure Elastic Jobs)](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-stop-job-elastic-jobs-transact-sql)
- [jobs.job_executions (Azure Elastic Jobs)](https://learn.microsoft.com/en-us/sql/relational-databases/system-catalog-views/jobs-job-executions-elastic-jobs-transact-sql)
- [New-AzSqlElasticJobAgent](https://learn.microsoft.com/en-us/powershell/module/az.sql/new-azsqlelasticjobagent)
- [Set-AzSqlElasticJobAgent](https://learn.microsoft.com/en-us/powershell/module/az.sql/set-azsqlelasticjobagent)
- [Managed identities in Microsoft Entra for Azure SQL](https://learn.microsoft.com/en-us/azure/azure-sql/database/authentication-azure-ad-user-assigned-managed-identity)
- [Manage user-assigned managed identities](https://learn.microsoft.com/en-us/entra/identity/managed-identities-azure-resources/how-manage-user-assigned-managed-identities)
- [Configure and manage Microsoft Entra authentication with Azure SQL](https://learn.microsoft.com/en-us/azure/azure-sql/database/authentication-aad-configure)
- [Azure Private Link for Azure SQL Database and Azure Synapse Analytics](https://learn.microsoft.com/en-us/azure/azure-sql/database/private-endpoint-overview)
- [UPDATE STATISTICS (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/statements/update-statistics-transact-sql)
- [Azure SQL Database pricing](https://azure.microsoft.com/en-us/pricing/details/azure-sql-database/single/)
