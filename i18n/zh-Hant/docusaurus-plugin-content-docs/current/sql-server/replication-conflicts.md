---
sidebar_position: 4
description: "SQL Server replication 衝突的來源及解決方法：merge replication 的追蹤層級、resolvers 及衝突資料表、peer-to-peer 衝突偵測及 last writer wins，以及單向 transactional replication 的資料錯誤 20598、2627 及 2601，並附實例。"
author: ShigureDD
tags:
  - SQL Server
  - Database
  - Replication
keywords:
  - sql server replication conflict
  - merge replication conflict resolver
  - replication conflict viewer
  - peer-to-peer conflict detection
  - last writer wins
  - error 20598
  - sp_browsereplcmds
  - skiperrors
last_update:
  date: 2026/12/24 GMT+8
  author: ShigureDD
---

# Replication Conflicts

當同一列在變更互相會合之前於多於一處被修改，或者某個 replication 變更因為目標列與預期不符而無法套用，就會出現 replication 衝突。Merge 及 peer-to-peer replication 會偵測真正的衝突，並有規則決定勝出者。單向 transactional replication 完全沒有衝突偵測，所以同一問題會以資料錯誤的形式出現，令 Distribution Agent 停止。

本頁建基於 [SQL Server Replication](/docs/sql-server/replication)。解決衝突之後，請用 [Data Reconciliation](/docs/sql-server/data-reconciliation) 的技巧確認兩邊資料再次一致。

:::note
本頁的 T-SQL 按 Microsoft Learn 的語法編寫。使用任何腳本之前，請先在實驗環境測試。
:::

## Where Conflicts Occur

| Replication 類型 | 會否衝突？ | 預設行為 | 查看位置 |
| --- | --- | --- | --- |
| Merge | 會，設計使然 | Resolver 選出勝出者，落敗者被記錄，同步繼續 | Replication Conflict Viewer、`MSmerge_conflicts_info`、`MSmerge_conflict_<publication>_<article>` |
| Peer-to-peer | 會，當寫入沒有分區時 | 啟用衝突偵測時，Distribution Agent 以 error 22815 停止 | SQL Server error log、Replication Conflict Viewer（只在允許 agent 繼續時） |
| Bidirectional transactional | 會，但沒有偵測 | 變更互相覆蓋，或以 key 錯誤失敗 | `MSrepl_errors`、agent 歷史 |
| Updatable subscriptions（已棄用） | 會 | Queued updating 使用衝突政策；新設計應避免 | Replication Conflict Viewer |
| 單向 transactional 或 snapshot | 不是真正的衝突 | 命令失敗（20598、2627、2601），Distribution Agent 重試然後停止 | `MSrepl_errors`、`MSdistribution_history`、Replication Monitor |

Azure SQL Managed Instance 及 Azure SQL Database 都不支援 merge 或 peer-to-peer replication，所以在這些平台上你只會遇到最後一行：單向 transactional replication 的資料錯誤，通常因為有人寫入了 Subscriber。

## Merge Replication Conflicts

### How Detection Works

Merge replication 會為每個已發佈資料表加入 `rowguid` 欄位（除非已經有一個），並按列追蹤變更。每個 article 使用一種追蹤層級：

- **Row-level tracking**（預設）。兩個節點對同一列的任何變更都算衝突，即使改動的是不同欄位。
- **Column-level tracking**。只有兩個節點改動同一列的同一欄位才算衝突。兩間分行修改同一客戶的不同欄位，可以順利合併。
- **Logical record level**。以 join filter 連結的相關資料列被視為一個單位。整個 logical record 一併偵測及解決衝突。

Merge Agent 發現衝突時，由 resolver 選出勝出者。勝出的資料套用到所有節點，落敗的資料寫入衝突資料表，讓你檢查，有需要時推翻 resolver 的決定。

### The Default Priority-Based Resolver

除非你選擇其他 resolver，merge replication 會使用以優先次序為基礎的解決方式：

- 在 **Publisher** 所作的變更勝過在 Subscriber 所作的變更。
- **Client subscriptions**（`@subscriber_type = N'local'`）沒有自己的優先次序。最先同步到 Publisher 的變更勝出。
- **Server subscriptions**（`@subscriber_type = N'global'`）帶有介乎 0 至低於 100 的優先次序。優先次序較高的變更勝出。若相同，則最先到達 Publisher 的變更勝出。

大部分衝突發生在兩個 Subscriber 之間，因為 Publisher 往往只是中樞。衝突偵測的文章指 pull 預設為 client、push 預設為 server，而 `sp_addmergesubscription` 則記載參數預設值為 `local`。請明確設定 `@subscriber_type`，不要依賴任何一方。

### Built-In COM Resolvers

你可以用 `@article_resolver` 為每個 article 指定不同的 resolver，並以 `@resolver_info` 傳入參數。請使用以下準確名稱。

| Resolver | `@resolver_info` | 處理範圍 |
| --- | --- | --- |
| Microsoft SQL Server Additive Conflict Resolver | 要加總的數值欄位 | 更新衝突，只限 column tracking；按優先次序決定勝出者，欄位設為總和 |
| Microsoft SQL Server Averaging Conflict Resolver | 要平均的數值欄位 | 更新衝突，只限 column tracking；按優先次序決定勝出者，欄位設為平均值 |
| Microsoft SQL Server DATETIME (Earlier Wins) Conflict Resolver | `datetime` 欄位 | 更新衝突，row 或 column tracking |
| Microsoft SQL Server DATETIME (Later Wins) Conflict Resolver | `datetime` 欄位 | 更新衝突，row 或 column tracking；NULL 值落敗 |
| Microsoft SQL Server Maximum Conflict Resolver | 數值欄位 | Row 或 column tracking；較大值勝出 |
| Microsoft SQL Server Minimum Conflict Resolver | 數值欄位 | 更新衝突，row 或 column tracking；較小值勝出 |
| Microsoft SQL Server Merge Text Conflict Resolver | 文字欄位及分隔符，例如 `[col1][===]` | 更新衝突，只限 column tracking |
| Microsoft SQL Server Priority Column Resolver | 數值欄位 | 更新衝突，row 或 column tracking；較大值勝出 |
| Microsoft SQL Server Subscriber Always Wins Conflict Resolver | 無 | 所有衝突類型 |
| Microsoft SQL Server Upload Only Conflict Resolver | 無 | 所有衝突類型；接受上載到 Publisher 的變更，不下載變更 |
| Microsoft SQL Server Download Only Conflict Resolver | 無 | 所有衝突類型；拒絕上載到 Publisher 的變更，下載變更 |
| Microsoft SQLServer Stored Procedure Resolver | Procedure 名稱 | 更新衝突；由你的 procedure 傳回勝出的資料列 |

當 COM resolver 不處理某種衝突類型（例如 Additive resolver 遇到刪除衝突），改由預設的優先次序 resolver 決定。DATETIME resolvers 按儲存值比較，不作時區調整，所以所有節點必須以相同時區寫入該欄位，最好是 UTC。在 Distributor 執行 `sp_enumcustomresolvers` 可列出已登記的 resolvers。Resolver 無法表達的邏輯，merge replication 亦支援以 managed code 編寫的 business logic handlers。

### Configure Conflict Handling

範例把 `CrmDb.dbo.Customers` 從 `SQLPUB01` 發佈到兩部分行伺服器。Column tracking 避免分行修改不同欄位時出現虛假衝突，而 DATETIME (Later Wins) resolver 根據 `ModifiedDate` 保留欄位最近一次的修改。

```sql
-- Run at the Publisher in the publication database.
USE CrmDb;
GO
EXEC sp_replicationdboption
    @dbname = N'CrmDb',
    @optname = N'merge publish',
    @value = N'true';
GO
EXEC sp_addmergepublication
    @publication = N'CrmDb_Merge',
    @conflict_logging = N'both',
    @conflict_retention = 14;
GO
EXEC sp_addmergearticle
    @publication = N'CrmDb_Merge',
    @article = N'Customers',
    @source_owner = N'dbo',
    @source_object = N'Customers',
    @column_tracking = N'true',
    @article_resolver = N'Microsoft SQL Server DATETIME (Later Wins) Conflict Resolver',
    @resolver_info = N'ModifiedDate';
GO
-- Server subscriptions with explicit priorities.
EXEC sp_addmergesubscription
    @publication = N'CrmDb_Merge',
    @subscriber = N'BRANCH01',
    @subscriber_db = N'CrmDb',
    @subscription_type = N'push',
    @subscriber_type = N'global',
    @subscription_priority = 75.0;
GO
EXEC sp_addmergesubscription
    @publication = N'CrmDb_Merge',
    @subscriber = N'BRANCH02',
    @subscriber_db = N'CrmDb',
    @subscription_type = N'push',
    @subscriber_type = N'global',
    @subscription_priority = 50.0;
GO
```

Snapshot Agent job（`sp_addpublication_snapshot`）及每個 push subscription 一個的 Merge Agent job（`sp_addmergepushsubscription_agent`）沒有列出；它們與 [replication page](/docs/sql-server/replication) 的 transactional 設定方式相同。選項說明：

- `@conflict_logging` 可設為 `publisher`、`subscriber` 或 `both`。它取代已棄用的 `@centralized_conflicts`。SSMS 的 Replication Conflict Viewer 無法讀取只記錄在 Subscriber 的衝突。
- `@conflict_retention` 以日為單位，預設 14。過期後衝突資料列會被清除。之後可用 `sp_changemergepublication` 及屬性 `conflict_retention` 修改。
- `ModifiedDate` 只有在每次寫入都會更新時才可用作決勝依據。請在應用程式或以 trigger 設定它，並設為 `NOT NULL`，因為使用 Later Wins resolver 時 NULL 一定落敗。

### Conflict Tables and Codes

每個 article 的落敗資料列會寫入 `MSmerge_conflict_<publication>_<article>`，例如 `MSmerge_conflict_CrmDb_Merge_Customers`。`MSmerge_conflicts_info` 每個衝突記錄一列，包括 `origin_datasource`、`conflict_type`、`reason_code`、`reason_text` 及 `MSrepl_create_time`。兩者都位於 publication 資料庫；使用 Subscriber 記錄時，亦位於 subscription 資料庫。

| `conflict_type` | 意思 |
| --- | --- |
| 1 | 在 row level 偵測到的更新衝突 |
| 2 | 在 column level 偵測到的欄位更新衝突 |
| 3 | 更新與刪除；刪除勝出 |
| 4 | 更新與刪除；更新勝出，並記錄被刪除的 rowguid |
| 5 | Upload insert 失敗（Subscriber 的插入無法套用到 Publisher） |
| 6 | Download insert 失敗（Publisher 的插入無法套用到 Subscriber） |
| 7 | Upload delete 失敗 |
| 8 | Download delete 失敗 |
| 9 | Upload update 失敗 |
| 10 | Download update 失敗 |
| 12 至 14 | Logical record 衝突 |

失敗類型（5 至 10）的 `reason_code` 記錄令變更失敗的錯誤。Learn 舉例的是 download insert 以 `reason_code` 2627（primary key 違規）失敗。

### Reviewing Conflicts

在 SSMS 中，於 **Replication** > **Local Publications** 下對 merge publication 按右鍵，選擇 **View Conflicts**。選擇資料表後，Replication Conflict Viewer 會並排顯示勝出者及落敗者。你可以：

- **Submit Winner**：接受 resolver 的選擇並移除衝突記錄。**Remove** 的效果相同。
- **Submit Loser**：推翻 resolver。落敗的值會被套用並複製到所有節點。
- 兩個版本都不正確時，先編輯欄位值再提交。

Viewer 不顯示 logical record 衝突。這類衝突及編寫腳本時，請使用以下 procedures。

```sql
-- Run at the Publisher in the publication database.
USE CrmDb;
GO
-- 1. Which articles have conflicts, and what is the conflict table name?
EXEC sp_helpmergearticleconflicts
    @publication = N'CrmDb_Merge';
GO
-- 2. Losing rows for update and insert conflicts.
EXEC sp_helpmergeconflictrows
    @publication = N'CrmDb_Merge',
    @conflict_table = N'MSmerge_conflict_CrmDb_Merge_Customers';
GO
-- 3. Losing rows for delete conflicts.
EXEC sp_helpmergedeleteconflictrows
    @publication = N'CrmDb_Merge',
    @source_object = N'Customers';
GO
```

如果 `sp_helpmergearticleconflicts` 某個 article 的 `conflict_table` 欄位傳回 NULL，代表只發生了刪除衝突，應執行步驟 3。

## Peer-to-Peer Conflicts

Peer-to-peer replication 預期每一列只在一個節點寫入。違反這條規則時，可能出現的衝突有 insert-insert（兩個節點插入相同的 key）、update-update、insert-update、insert-delete、update-delete 及 delete-delete。

### Conflict Detection

啟用衝突偵測後，每個節點都有一個 originator ID，每個已發佈資料表都會加入一個隱藏欄位 `$sys_p2p_cd_id`，記錄最後修改該列的節點及版本。你只能透過 dedicated administrator connection 看到它。Distribution Agent 執行的 procedures 會比較這個值，遇到衝突時引發 **error 22815**（severity 16）。

之後的行為：

- **預設。** Distribution Agent 停止並觸發警示。衝突會寫入 error log，但不會寫入衝突資料表，所以 Replication Conflict Viewer 沒有內容可顯示。
- **啟用 continue on conflict**（`p2p_continue_onconflict` = true）。Agent 繼續運行。來自 **originator ID 最高** 的節點的資料列勝出，每個節點在本機記錄衝突，Replication Conflict Viewer 可以顯示。

Learn 建議即使不預期出現衝突，亦應啟用衝突偵測。以 SSMS 設定拓撲時會預設啟用。要在現有 publication 上啟用，請在每個節點執行以下腳本，每個節點使用不同而且未被使用的 originator ID：

```sql
-- Run at each peer, in the publication database.
USE SalesDb;
GO
EXEC sp_configure_peerconflictdetection
    @publication = N'SalesDb_P2P',
    @action = N'enable',
    @originator_id = 100,              -- use a different, unused ID at each peer
    @continue_onconflict = N'false';
GO
EXEC sp_help_peerconflictdetection
    @publication = N'SalesDb_P2P';
GO
```

`MSpeer_originatorid_history` 顯示已被使用的 originator IDs。所有節點必須運行 SQL Server 2008 或以後版本才可使用衝突偵測。

### Last Writer Wins

由 SQL Server 2019 CU13 起，peer-to-peer publication 可以使用 last writer wins，取代以 originator ID 決定優先次序。變更時間最新的資料列勝出。如涉及刪除，刪除勝出。這個政策只能在以 `sp_addpublication` 建立 publication 時設定；SSMS 及 `sp_configure_peerconflictdetection` 都不能設定，所以要更改就必須重建 publication。由於決定以時間為依據，所有節點的時鐘必須同步。

```sql
-- SQL Server 2019 CU13 or later, Enterprise edition. Run at each peer.
USE SalesDb;
GO
EXEC sp_addpublication
    @publication = N'SalesDb_P2P',
    @status = N'active',
    @repl_freq = N'continuous',
    @independent_agent = N'true',
    @enabled_for_p2p = N'true',
    @allow_initialize_from_backup = N'true',
    @immediate_sync = N'true',
    @p2p_conflictdetection = N'true',
    @p2p_originator_id = 100,          -- use a different, unused ID at each peer
    @p2p_continue_onconflict = N'true',
    @p2p_conflictdetection_policy = N'lastwriter';
GO
```

### Resolving a Peer-to-Peer Conflict

Learn 建議的修正方法，是用資料正確節點的 backup 重新初始化資料有問題的節點。Peer-to-peer subscriptions 不能從 snapshot 重新初始化。如果無法承受這樣做，可使用以下程序：

```sql
-- 1. Let the Distribution Agent continue so conflicts are logged and resolved by originator ID.
EXEC sp_changepublication
    @publication = N'SalesDb_P2P',
    @property = N'p2p_continue_onconflict',
    @value = N'true';
GO
-- 2. Restart the Distribution Agent, then review conflicts in the Replication Conflict Viewer
--    on each node and validate the data (see the Data Reconciliation page).
-- 3. If rows still differ, update them on the node with the highest priority so the fix replicates.
-- 4. Return to the default behaviour.
EXEC sp_changepublication
    @publication = N'SalesDb_P2P',
    @property = N'p2p_continue_onconflict',
    @value = N'false';
GO
```

真正的修正在於寫入模式。如果衝突不斷重現，代表應用程式在多於一個節點寫入相同的資料列。

## Transactional Data Errors

單向 transactional replication 會把每個變更以呼叫 Subscriber 上 stored procedure 的方式傳送，預設是 `sp_MSins_`、`sp_MSupd_` 及 `sp_MSdel_` 加上資料表名稱。如果 Subscriber 的資料列不相符，呼叫便會失敗：

| 錯誤 | 意思 | 常見原因 |
| --- | --- | --- |
| 20598 | 套用 replication 的 UPDATE 或 DELETE 時，在 Subscriber 找不到該列 | 該列在 Subscriber 被刪除、從未送達，或 Subscriber 初始化時沒有它 |
| 2627 | Primary key 或 unique constraint 違規 | 該列已存在於 Subscriber，通常是在本機插入，或在手動修正後被送達兩次 |
| 2601 | Unique index 出現重複 key | 與 2627 相同，但發生在 unique index 而不是 constraint |

撰寫本頁時未能在 Learn 確認 message 20598 的準確字眼；以上描述是意譯。Learn 顯示 2627 的文字為 "Violation of %ls constraint '%.*ls'. Cannot insert duplicate key in object '%.*ls'."

Distribution Agent 會重試然後失敗。失敗交易之後的所有內容都不會送達，所以延遲增加，distribution 資料庫亦隨之增長。

### Find the Failing Command

```sql
-- Run at the Distributor.
USE distribution;
GO
SELECT TOP (50) e.[time], e.error_code, e.error_text, e.xact_seqno, e.command_id
FROM dbo.MSrepl_errors AS e
WHERE e.error_code IN (N'20598', N'2627', N'2601')
ORDER BY e.[time] DESC;
GO
-- Decode the commands of the failed transaction.
-- Paste the xact_seqno value from the query above into both parameters.
EXEC sp_browsereplcmds
    @xact_seqno_start = N'0x0000002A000001A80003',
    @xact_seqno_end = N'0x0000002A000001A80003';
GO
```

`sp_browsereplcmds` 傳回命令文字，例如以 key 及新值呼叫更新 procedure，另加 `article_id` 及 `command_id`。命令中的 key 告訴你要在 Publisher 及 Subscriber 檢查哪一列。如果 job 歷史不夠詳細，請在 Distribution Agent 的 job step 加入 `-OutputVerboseLevel 2` 及帶檔案路徑的 `-Output`。

### Options to Fix It

1. **修正 Subscriber 的資料列。** 以 Publisher 目前的值插入缺少的資料列（20598）或移除重複的資料列（2627、2601），然後重新啟動 agent。只影響少數資料列時，這是最乾淨的做法。
2. **略過一個交易。** 在 Subscriber 以失敗交易的 `xact_seqno` 執行 `sp_setsubscriptionxactseqno`。Agent 會由下一個交易開始。被略過交易中的變更在 Subscriber 會遺失，所以之後要進行對帳。Peer-to-peer 不支援此做法，而且 Learn 警告，錯誤的值可能還原已套用的變更，或略過所有餘下的變更。
3. **以 agent profile 略過錯誤。** Distribution Agent 參數 `-SkipErrors` 接受以冒號分隔的錯誤編號清單。內置 profile **Continue on data consistency errors** 設定 `-SkipErrors 2601:2627:20598`。Agent 會繼續運行，但資料會靜靜地偏離，所以只可作短期措施，事後一定要對帳。套用 snapshot 期間會忽略 `-SkipErrors`。
4. **重新初始化 subscription。** 新的 snapshot 可以修正所有問題，但代價是完整複製一次。Transactional replication 可以按 article 重新初始化。
5. **以 tablediff 產生修正腳本。** 比較兩邊的資料表，並在 Subscriber 套用產生的腳本。見 [Data Reconciliation](/docs/sql-server/data-reconciliation)。

要使用 profile，可在 Replication Monitor 為 agent 選擇它，或在 agent job step 加入 `-ProfileName`。在 Distributor 列出 profiles：

```sql
USE distribution;
GO
-- 3 = Distribution Agent.
EXEC sp_help_agent_profile @agent_type = 3;
GO
```

## Choosing a Resolution Path

```mermaid
flowchart TD
  A["Replication error or conflict reported"] --> B{"Which replication type?"}
  B -- "Merge" --> C["Open Replication Conflict Viewer or run sp_helpmergeconflictrows"]
  C --> D{"Is the resolver's winner correct?"}
  D -- "Yes" --> E["Submit Winner"]
  D -- "No" --> F["Submit Loser or edit and submit"]
  B -- "Peer-to-peer" --> G["Agent stopped with error 22815"]
  G --> H{"Can you restore a good node backup?"}
  H -- "Yes" --> I["Reinitialize the bad node from backup"]
  H -- "No" --> J["Set p2p_continue_onconflict true, review, fix rows, set back to false"]
  B -- "One-way transactional" --> K["Read MSrepl_errors and sp_browsereplcmds"]
  K --> L{"How many rows are affected?"}
  L -- "A few" --> M["Fix Subscriber rows and restart the agent"]
  L -- "One bad transaction" --> N["sp_setsubscriptionxactseqno, then reconcile"]
  L -- "Many" --> O["tablediff fix script or reinitialize"]
  E --> P["Validate and reconcile"]
  F --> P
  I --> P
  J --> P
  M --> P
  N --> P
  O --> P
```

## Prevention Patterns

- **把寫入分區。** 讓每個節點擁有一組資料列，例如按地區或分行 ID，並只在該節點寫入這些資料列。這是 peer-to-peer 的硬性要求，亦是令 merge 衝突保持罕見的最佳方法。
- **獨立的 key 範圍。** 使用不同的 identity 範圍（merge 的自動 identity range management，或每個節點不同的 seed）、`uniqueidentifier` keys，或每個節點一個 sequence，令兩個節點永遠不會插入相同的 key。
- **不要更新 primary keys。** 每個節點都以 key 配對資料列，所以若一個節點更改了 key 而另一個節點仍使用舊 key，便會引致衝突、20598 或 2627 錯誤，以及難以對帳的資料列。請把 key 視為不可變。
- **保留可靠的變更時間戳。** 每次寫入都以 UTC 設定的 `ModifiedDate`，或 `rowversion` 欄位，令衝突更容易解決及調查。
- **令單向 Subscriber 對應用程式唯讀。** 在 Subscriber 只授予應用程式對 replication 資料表的 `SELECT` 權限。大部分 20598 及 2627 錯誤都來自有人在 Subscriber 修改資料。
- **令應用程式具冪等性。** 重試的操作應先檢查資料列是否存在，或使用 natural key，避免重試產生日後會衝突的重複資料。
- **按排程驗證。** 用 [Data Reconciliation](/docs/sql-server/data-reconciliation) 的方法及早發現資料偏離。

## Worked Example: A Merge Conflict

設定：上述 `CrmDb_Merge` publication，`dbo.Customers` 使用 column tracking，並以 `ModifiedDate` 配合 DATETIME (Later Wins) resolver。

1. BRANCH01 在 10:00 UTC 把客戶 1001 的 `Phone` 更新為 `+852 2000 0001`。離線中的 BRANCH02 在 10:05 UTC 把同一客戶的 `Phone` 更新為 `+852 2000 0002`。BRANCH02 亦修改了 BRANCH01 沒有改動的 `Email`。
2. BRANCH02 先同步，然後是 BRANCH01。由於使用 column tracking，只有 `Phone` 屬於衝突；`Email` 的變更順利合併。
3. Resolver 比較 `ModifiedDate`。BRANCH02 的變更較遲，所以 `+852 2000 0002` 在所有地方勝出。BRANCH01 的值寫入 `MSmerge_conflict_CrmDb_Merge_Customers`，`conflict_type` 為 2（欄位更新衝突）。
4. 在 Publisher 檢查衝突：

```sql
USE CrmDb;
GO
EXEC sp_helpmergearticleconflicts @publication = N'CrmDb_Merge';
EXEC sp_helpmergeconflictrows
    @publication = N'CrmDb_Merge',
    @conflict_table = N'MSmerge_conflict_CrmDb_Merge_Customers';
GO
```

5. 業務部門確認 BRANCH01 的號碼才正確，因為客戶致電 BRANCH01，而 BRANCH02 輸入了舊號碼。在 Replication Conflict Viewer 選擇該衝突，然後選擇 **Submit Loser**。或者在 Publisher 更新該列，令修正複製到每個節點：

```sql
USE CrmDb;
GO
UPDATE dbo.Customers
SET Phone = N'+852 2000 0001',
    ModifiedDate = SYSUTCDATETIME()
WHERE CustomerId = 1001;
GO
```

6. 兩間分行下一次同步之後，檢查該列在三部伺服器上是否一致。如果這種情況持續發生，修正應在流程上：決定由哪間分行擁有客戶記錄。

## Worked Example: Error 20598

設定：[replication page](/docs/sql-server/replication) 的 `SalesDb_Orders_Tran` publication。Replication Monitor 顯示 `SQLSUB01` 的 Distribution Agent 失敗。

1. 在 Distributor 以上述 `MSrepl_errors` 查詢找出錯誤。最新的資料列顯示 `error_code` 20598 及一個 `xact_seqno`。
2. 以該 `xact_seqno` 用 `sp_browsereplcmds` 解讀。命令是對 `dbo.Orders` 的更新呼叫，key 為 `OrderId = 50231`。
3. 比較兩邊的資料列：

```sql
-- At the Publisher
SELECT OrderId, CustomerId, OrderDate, Status, Amount
FROM SalesDb.dbo.Orders
WHERE OrderId = 50231;

-- At the Subscriber
SELECT OrderId, CustomerId, OrderDate, Status, Amount
FROM SalesDb_Replica.dbo.Orders
WHERE OrderId = 50231;
```

4. 該列存在於 Publisher，但不在 Subscriber。有人在 Subscriber 清理資料時把它刪除了。以 Publisher 的值在 Subscriber 插入該列。之後佇列中的更新便會在其上套用：

```sql
USE SalesDb_Replica;
GO
-- Only needed if OrderId is an identity column at the Subscriber.
SET IDENTITY_INSERT dbo.Orders ON;
INSERT INTO dbo.Orders (OrderId, CustomerId, OrderDate, Status, Amount)
VALUES (50231, 1001, '2026-12-20T09:15:00', N'Open', 1250.00);
SET IDENTITY_INSERT dbo.Orders OFF;
GO
```

5. 從 Replication Monitor 或其 Agent job 重新啟動 Distribution Agent。檢查 `MSdistribution_history` 的 `runstatus` 是否為 2 或 3，並以 `sp_replmonitorsubscriptionpendingcmds` 觀察待處理命令減少。
6. 如果該列無法復原（例如該交易根本不應套用），改為略過它：

```sql
-- At the Subscriber, in the subscription database.
USE SalesDb_Replica;
GO
EXEC sp_setsubscriptionxactseqno
    @publisher = N'SQLPUB01',
    @publisher_db = N'SalesDb',
    @publication = N'SalesDb_Orders_Tran',
    @xact_seqno = 0x0000002A000001A80003;
GO
```

7. 無論用哪種方法，之後都要為 `dbo.Orders` 執行驗證及資料列比較，並找出誰寫入了 Subscriber，避免再次發生。

## Version Notes

- Peer-to-peer 的 last writer wins 需要每個節點都是 SQL Server 2019 CU13 或以後版本。SQL Server 2022 及 2025 亦提供。
- Peer-to-peer replication 需要 Enterprise edition。Azure SQL Managed Instance 及 Azure SQL Database 都沒有 merge 及 peer-to-peer replication。
- 由 SQL Server 2019 CU17 起，`sp_replmonitorsubscriptionpendingcmds` 對 peer-to-peer 傳回正確的數目。
- `@centralized_conflicts` 已棄用；請使用 `@conflict_logging`。
- Updatable subscriptions 已棄用。本頁不涵蓋其衝突處理。

## 參考資料

- [Advanced merge replication conflict detection and resolution](https://learn.microsoft.com/en-us/sql/relational-databases/replication/merge/advanced-merge-replication-conflict-detection-and-resolution)
- [Advanced merge replication conflict: COM-based resolvers](https://learn.microsoft.com/en-us/sql/relational-databases/replication/merge/advanced-merge-replication-conflict-com-based-resolvers)
- [Advanced merge replication conflict: resolving in logical records](https://learn.microsoft.com/en-us/sql/relational-databases/replication/merge/advanced-merge-replication-conflict-resolving-in-logical-record)
- [Execute business logic during merge synchronization](https://learn.microsoft.com/en-us/sql/relational-databases/replication/merge/execute-business-logic-during-merge-synchronization)
- [Merge replication](https://learn.microsoft.com/en-us/sql/relational-databases/replication/merge/merge-replication)
- [View and resolve data conflicts for merge publications](https://learn.microsoft.com/en-us/sql/relational-databases/replication/view-and-resolve-data-conflicts-for-merge-publications)
- [View conflict information for merge publications](https://learn.microsoft.com/en-us/sql/relational-databases/replication/view-conflict-information-for-merge-publications)
- [View data conflicts for transactional publications](https://learn.microsoft.com/en-us/sql/relational-databases/replication/view-data-conflicts-for-transactional-publications-sql-server-management-studio)
- [MSmerge_conflicts_info](https://learn.microsoft.com/en-us/sql/relational-databases/system-tables/msmerge-conflicts-info-transact-sql)
- [sp_addmergepublication](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-addmergepublication-transact-sql)
- [sp_addmergearticle](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-addmergearticle-transact-sql)
- [sp_addmergesubscription](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-addmergesubscription-transact-sql)
- [sp_enumcustomresolvers](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-enumcustomresolvers-transact-sql)
- [sp_helpmergearticleconflicts](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-helpmergearticleconflicts-transact-sql)
- [sp_helpmergeconflictrows](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-helpmergeconflictrows-transact-sql)
- [sp_helpmergedeleteconflictrows](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-helpmergedeleteconflictrows-transact-sql)
- [Peer-to-peer conflict detection in peer-to-peer replication](https://learn.microsoft.com/en-us/sql/relational-databases/replication/transactional/peer-to-peer-conflict-detection-in-peer-to-peer-replication)
- [Peer-to-peer transactional replication](https://learn.microsoft.com/en-us/sql/relational-databases/replication/transactional/peer-to-peer-transactional-replication)
- [sp_configure_peerconflictdetection](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-configure-peerconflictdetection-transact-sql)
- [sp_help_peerconflictdetection](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-help-peerconflictdetection-transact-sql)
- [sp_addpublication](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-addpublication-transact-sql)
- [sp_changepublication](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-changepublication-transact-sql)
- [Troubleshooter: Find errors with SQL Server transactional replication](https://learn.microsoft.com/en-us/sql/relational-databases/replication/troubleshoot-tran-repl-errors)
- [MSrepl_errors](https://learn.microsoft.com/en-us/sql/relational-databases/system-tables/msrepl-errors-transact-sql)
- [sp_browsereplcmds](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-browsereplcmds-transact-sql)
- [sp_setsubscriptionxactseqno](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-setsubscriptionxactseqno-transact-sql)
- [Replication Distribution Agent](https://learn.microsoft.com/en-us/sql/relational-databases/replication/agents/replication-distribution-agent)
- [Replication agent profiles](https://learn.microsoft.com/en-us/sql/relational-databases/replication/agents/replication-agent-profiles)
- [Work with replication agent profiles](https://learn.microsoft.com/en-us/sql/relational-databases/replication/agents/work-with-replication-agent-profiles)
- [Reinitialize subscriptions](https://learn.microsoft.com/en-us/sql/relational-databases/replication/reinitialize-subscriptions)
- [tablediff utility](https://learn.microsoft.com/en-us/sql/tools/tablediff-utility)
- [Replicate identity columns](https://learn.microsoft.com/en-us/sql/relational-databases/replication/publish/replicate-identity-columns)
