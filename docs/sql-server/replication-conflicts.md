---
sidebar_position: 4
description: "Where SQL Server replication conflicts come from and how to resolve them: merge replication tracking levels, resolvers and conflict tables, peer-to-peer conflict detection and last writer wins, and one-way transactional data errors 20598, 2627 and 2601, with worked examples."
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

A replication conflict happens when the same row is changed at more than one place before the changes meet, or when a replicated change cannot be applied because the target row is not what the change expects. Merge and peer-to-peer replication detect true conflicts and have rules for picking a winner. One-way transactional replication has no conflict detection at all, so the same problem shows up as a data error that stops the Distribution Agent.

This page builds on [SQL Server Replication](/docs/sql-server/replication). After you resolve a conflict, confirm that both sides match again with the techniques in [Data Reconciliation](/docs/sql-server/data-reconciliation).

:::note
The T-SQL on this page follows the Microsoft Learn syntax. Test every script in a lab before you use it.
:::

## Where Conflicts Occur

| Replication type | Can conflict? | What happens by default | Where to look |
| --- | --- | --- | --- |
| Merge | Yes, by design | A resolver picks a winner, the loser is logged and synchronization continues | Replication Conflict Viewer, `MSmerge_conflicts_info`, `MSmerge_conflict_<publication>_<article>` |
| Peer-to-peer | Yes, when writes are not partitioned | With conflict detection on, the Distribution Agent stops with error 22815 | SQL Server error log, Replication Conflict Viewer (only if the agent is allowed to continue) |
| Bidirectional transactional | Yes, no detection | Changes overwrite each other or fail with key errors | `MSrepl_errors`, agent history |
| Updatable subscriptions (deprecated) | Yes | Queued updating uses a conflict policy; avoid in new designs | Replication Conflict Viewer |
| One-way transactional or snapshot | Not a true conflict | A command fails (20598, 2627, 2601) and the Distribution Agent retries and stops | `MSrepl_errors`, `MSdistribution_history`, Replication Monitor |

Azure SQL Managed Instance and Azure SQL Database support neither merge nor peer-to-peer replication, so on those platforms you only meet the last row: data errors in one-way transactional replication, usually because someone wrote to the Subscriber.

## Merge Replication Conflicts

### How Detection Works

Merge replication adds a `rowguid` column to every published table (unless one exists) and tracks changes per row. Each article uses one tracking level:

- **Row-level tracking** (the default). Any change to the same row at two nodes is a conflict, even if different columns changed.
- **Column-level tracking**. A conflict only when the same column in the same row changed at two nodes. Two branches that edit different columns of a customer merge cleanly.
- **Logical record level**. Related rows joined by a join filter are treated as one unit. The conflict is detected and resolved for the whole logical record.

When the Merge Agent finds a conflict, the resolver picks a winner. The winning data is applied at all nodes and the losing data is written to a conflict table so you can review it and, if needed, overrule the resolver.

### The Default Priority-Based Resolver

Unless you choose another resolver, merge replication uses priority-based resolution:

- A change made at the **Publisher** wins over a change made at a Subscriber.
- **Client subscriptions** (`@subscriber_type = N'local'`) have no priority of their own. The first change synchronized to the Publisher wins.
- **Server subscriptions** (`@subscriber_type = N'global'`) carry a priority between 0 and below 100. The change with the higher priority wins. On a tie, the first change to reach the Publisher wins.

Most conflicts happen between two Subscribers, because the Publisher is often only a hub. The conflict detection article says client is the default for pull and server the default for push, while `sp_addmergesubscription` documents `local` as the parameter default. Set `@subscriber_type` explicitly so you do not depend on either.

### Built-In COM Resolvers

You can attach a different resolver per article with `@article_resolver` and pass its input through `@resolver_info`. Use these exact names.

| Resolver | `@resolver_info` | Handles |
| --- | --- | --- |
| Microsoft SQL Server Additive Conflict Resolver | Numeric column to sum | Update conflicts, column tracking only; winner by priority, column set to the sum |
| Microsoft SQL Server Averaging Conflict Resolver | Numeric column to average | Update conflicts, column tracking only; winner by priority, column set to the average |
| Microsoft SQL Server DATETIME (Earlier Wins) Conflict Resolver | `datetime` column | Update conflicts, row or column tracking |
| Microsoft SQL Server DATETIME (Later Wins) Conflict Resolver | `datetime` column | Update conflicts, row or column tracking; a NULL value loses |
| Microsoft SQL Server Maximum Conflict Resolver | Numeric column | Row or column tracking; larger value wins |
| Microsoft SQL Server Minimum Conflict Resolver | Numeric column | Update conflicts, row or column tracking; smaller value wins |
| Microsoft SQL Server Merge Text Conflict Resolver | Text column and delimiter, for example `[col1][===]` | Update conflicts, column tracking only |
| Microsoft SQL Server Priority Column Resolver | Numeric column | Update conflicts, row or column tracking; larger value wins |
| Microsoft SQL Server Subscriber Always Wins Conflict Resolver | None | All conflict types |
| Microsoft SQL Server Upload Only Conflict Resolver | None | All conflict types; changes uploaded to the Publisher are accepted, changes are not downloaded |
| Microsoft SQL Server Download Only Conflict Resolver | None | All conflict types; changes uploaded to the Publisher are rejected, changes are downloaded |
| Microsoft SQLServer Stored Procedure Resolver | Procedure name | Update conflicts; your procedure returns the winning row |

When a COM resolver does not handle a conflict type (for example a delete conflict with the Additive resolver), the default priority-based resolver decides instead. The DATETIME resolvers compare values as stored, with no time zone adjustment, so all nodes must write the column in the same time zone, ideally UTC. Run `sp_enumcustomresolvers` at the Distributor to list what is registered. For logic that a resolver cannot express, merge replication also supports business logic handlers written in managed code.

### Configure Conflict Handling

The example publishes `CrmDb.dbo.Customers` from `SQLPUB01` to two branch servers. Column tracking avoids false conflicts when branches edit different columns, and the DATETIME (Later Wins) resolver keeps the most recent edit of a column based on `ModifiedDate`.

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

The Snapshot Agent job (`sp_addpublication_snapshot`) and one Merge Agent job per push subscription (`sp_addmergepushsubscription_agent`) are not shown; they follow the same pattern as the transactional setup on the [replication page](/docs/sql-server/replication). Notes on the options:

- `@conflict_logging` is `publisher`, `subscriber` or `both`. It replaces the deprecated `@centralized_conflicts`. The Replication Conflict Viewer in SSMS cannot read conflicts logged only at the Subscriber.
- `@conflict_retention` is in days, default 14. After that, conflict rows are purged. Change it later with `sp_changemergepublication` and the property `conflict_retention`.
- `ModifiedDate` only works as a tie breaker if every write updates it. Set it in the application or with a trigger, and make it `NOT NULL`, because a NULL always loses with the Later Wins resolver.

### Conflict Tables and Codes

For each article, the losing rows go to `MSmerge_conflict_<publication>_<article>`, for example `MSmerge_conflict_CrmDb_Merge_Customers`. `MSmerge_conflicts_info` records one row per conflict with `origin_datasource`, `conflict_type`, `reason_code`, `reason_text` and `MSrepl_create_time`. Both live in the publication database and, with Subscriber logging, in the subscription database.

| `conflict_type` | Meaning |
| --- | --- |
| 1 | Update conflict detected at row level |
| 2 | Column update conflict detected at column level |
| 3 | Update and delete; the delete won |
| 4 | Update and delete; the update won and the deleted rowguid is logged |
| 5 | Upload insert failed (Subscriber insert could not be applied at the Publisher) |
| 6 | Download insert failed (Publisher insert could not be applied at the Subscriber) |
| 7 | Upload delete failed |
| 8 | Download delete failed |
| 9 | Upload update failed |
| 10 | Download update failed |
| 12 to 14 | Logical record conflicts |

For the failed types (5 to 10), `reason_code` holds the error that stopped the change. Learn gives the example of a download insert failing with `reason_code` 2627, a primary key violation.

### Reviewing Conflicts

In SSMS, right-click the merge publication under **Replication** > **Local Publications** and choose **View Conflicts**. Pick the table and the Replication Conflict Viewer shows the winner and the loser side by side. You can:

- **Submit Winner** to accept the resolver's choice and remove the conflict entry. **Remove** does the same.
- **Submit Loser** to overrule the resolver. The losing values are applied and replicated to all nodes.
- Edit column values before submitting, when neither version is right.

The viewer does not show logical record conflicts. Use the procedures below for those and for scripting.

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

If `sp_helpmergearticleconflicts` returns NULL in the `conflict_table` column for an article, only delete conflicts occurred, so step 3 is the one to run.

## Peer-to-Peer Conflicts

Peer-to-peer replication expects each row to be written at one node only. When that rule is broken, the possible conflicts are insert-insert (the same key inserted at two nodes), update-update, insert-update, insert-delete, update-delete and delete-delete.

### Conflict Detection

With conflict detection enabled, each node has an originator ID and every published table gets a hidden column, `$sys_p2p_cd_id`, that records which node and version last changed the row. You can only see it through the dedicated administrator connection. The procedures the Distribution Agent runs compare that value, and on a conflict they raise **error 22815** (severity 16).

What happens next:

- **Default.** The Distribution Agent stops and an alert fires. The conflict is written to the error log, but no conflict data is written to the conflict tables, so the Replication Conflict Viewer has nothing to show.
- **With continue on conflict** (`p2p_continue_onconflict` = true). The agent keeps going. The row from the node with the **highest originator ID** wins, and each node logs the conflict locally, where the Replication Conflict Viewer can show it.

Learn recommends enabling conflict detection even when you do not expect conflicts. SSMS enables it by default when you configure a topology. To enable it on an existing publication, run this at each node with a different, unused originator ID per node:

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

`MSpeer_originatorid_history` shows which originator IDs are already in use. All nodes must run SQL Server 2008 or later for conflict detection.

### Last Writer Wins

From SQL Server 2019 CU13, a peer-to-peer publication can use last writer wins instead of originator ID priority. The row with the latest change time wins. If a delete is involved, the delete wins. The policy can only be set when the publication is created with `sp_addpublication`; SSMS and `sp_configure_peerconflictdetection` cannot set it, so changing it means recreating the publication. Clocks on all nodes must be synchronized, because the decision is based on time.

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

Learn's recommended fix is to reinitialize the node that has bad data from a backup of a node that has good data. Peer-to-peer subscriptions cannot be reinitialized from a snapshot. If you cannot afford that, use this procedure:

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

The real fix is the write pattern. If conflicts keep coming back, the application is writing the same rows at more than one node.

## Transactional Data Errors

One-way transactional replication sends every change as a call to a stored procedure at the Subscriber, by default `sp_MSins_`, `sp_MSupd_` and `sp_MSdel_` followed by the table name. If the Subscriber row does not match, the call fails:

| Error | Meaning | Usual cause |
| --- | --- | --- |
| 20598 | The row was not found at the Subscriber when applying a replicated UPDATE or DELETE | The row was deleted at the Subscriber, never delivered, or the Subscriber was initialized without it |
| 2627 | Primary key or unique constraint violation | The row already exists at the Subscriber, often inserted there locally or delivered twice after a manual fix |
| 2601 | Duplicate key in a unique index | Same as 2627, but on a unique index instead of a constraint |

The exact wording of message 20598 was not confirmed on Learn while writing this page; the description above is a paraphrase. Learn shows the 2627 text as "Violation of %ls constraint '%.*ls'. Cannot insert duplicate key in object '%.*ls'."

The Distribution Agent retries and then fails. Nothing after the failed transaction is delivered, so latency grows and the distribution database grows with it.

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

`sp_browsereplcmds` returns the command text, for example a call to the update procedure with the key and new values, plus `article_id` and `command_id`. The key in that command tells you which row to check at the Publisher and the Subscriber. If the job history is not detailed enough, add `-OutputVerboseLevel 2` and `-Output` with a file path to the Distribution Agent job step.

### Options to Fix It

1. **Fix the Subscriber row.** Insert the missing row (20598) or remove the duplicate (2627, 2601) using the Publisher's current values, then restart the agent. This is the cleanest option when only a few rows are affected.
2. **Skip one transaction.** Run `sp_setsubscriptionxactseqno` at the Subscriber with the `xact_seqno` of the failed transaction. The agent then starts at the next transaction. The changes in the skipped transaction are lost at the Subscriber, so reconcile afterwards. It is not supported for peer-to-peer, and Learn warns that a wrong value can revert applied changes or skip all remaining ones.
3. **Skip errors with an agent profile.** The Distribution Agent parameter `-SkipErrors` takes a colon-separated list of error numbers. The built-in profile **Continue on data consistency errors** sets `-SkipErrors 2601:2627:20598`. The agent keeps going and your data silently drifts, so use it only as a short-term measure, and always reconcile afterwards. `-SkipErrors` is ignored while a snapshot is being applied.
4. **Reinitialize the subscription.** A new snapshot fixes everything but costs a full copy. With transactional replication you can reinitialize per article.
5. **Generate a fix script with tablediff.** Compare the table at both sides and apply the generated script at the Subscriber. See [Data Reconciliation](/docs/sql-server/data-reconciliation).

To use a profile, select it for the agent in Replication Monitor, or add `-ProfileName` to the agent job step. To list the profiles at the Distributor:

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

- **Partition writes.** Give each node ownership of a set of rows, for example by region or branch ID, and only write those rows there. This is a hard requirement for peer-to-peer and the best way to keep merge conflicts rare.
- **Unique key ranges.** Use separate identity ranges (merge automatic identity range management, or a different seed per node), `uniqueidentifier` keys, or a sequence per node, so two nodes never insert the same key.
- **Do not update primary keys.** Rows are matched by key at every node, so a key that changes at one node while another node still uses the old key leads to conflicts, 20598 or 2627 errors, and rows that are hard to reconcile. Treat keys as immutable.
- **Keep a reliable change timestamp.** A `ModifiedDate` set in UTC on every write, or a `rowversion` column, makes conflicts easier to resolve and to investigate.
- **Make one-way Subscribers read only for applications.** Grant applications only `SELECT` on the replicated tables at the Subscriber. Most 20598 and 2627 errors come from someone fixing data at the Subscriber.
- **Make the application idempotent.** Retried operations should check for the row first or use a natural key, so a retry does not create a duplicate that later conflicts.
- **Validate on a schedule.** Detect drift early with the methods in [Data Reconciliation](/docs/sql-server/data-reconciliation).

## Worked Example: A Merge Conflict

Setup: the `CrmDb_Merge` publication above, column tracking on `dbo.Customers`, DATETIME (Later Wins) resolver on `ModifiedDate`.

1. BRANCH01 updates customer 1001's `Phone` to `+852 2000 0001` at 10:00 UTC. BRANCH02, offline, updates the same customer's `Phone` to `+852 2000 0002` at 10:05 UTC. BRANCH02 also changes `Email`, which BRANCH01 did not touch.
2. BRANCH02 synchronizes first, then BRANCH01. Because of column tracking, only `Phone` is a conflict; the `Email` change merges cleanly.
3. The resolver compares `ModifiedDate`. BRANCH02's change is later, so `+852 2000 0002` wins everywhere. BRANCH01's value goes to `MSmerge_conflict_CrmDb_Merge_Customers` with `conflict_type` 2 (column update conflict).
4. Review the conflict at the Publisher:

```sql
USE CrmDb;
GO
EXEC sp_helpmergearticleconflicts @publication = N'CrmDb_Merge';
EXEC sp_helpmergeconflictrows
    @publication = N'CrmDb_Merge',
    @conflict_table = N'MSmerge_conflict_CrmDb_Merge_Customers';
GO
```

5. The business confirms that BRANCH01 had the correct number, because the customer called BRANCH01 and BRANCH02 had typed an old number. In the Replication Conflict Viewer, select the conflict and choose **Submit Loser**. Alternatively update the row at the Publisher so the correction replicates to every node:

```sql
USE CrmDb;
GO
UPDATE dbo.Customers
SET Phone = N'+852 2000 0001',
    ModifiedDate = SYSUTCDATETIME()
WHERE CustomerId = 1001;
GO
```

6. After the next synchronization of both branches, check that the row matches at all three servers. If this keeps happening, the fix is a process one: decide which branch owns a customer record.

## Worked Example: Error 20598

Setup: the `SalesDb_Orders_Tran` publication from the [replication page](/docs/sql-server/replication). Replication Monitor shows the Distribution Agent for `SQLSUB01` failing.

1. Find the error at the Distributor with the `MSrepl_errors` query above. The latest rows show `error_code` 20598 and an `xact_seqno`.
2. Decode it with `sp_browsereplcmds` using that `xact_seqno`. The command is an update call for `dbo.Orders` with key `OrderId = 50231`.
3. Compare the row at both sides:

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

4. The row exists at the Publisher but not at the Subscriber. Someone deleted it during a cleanup at the Subscriber. Insert it at the Subscriber with the Publisher's values. The update in the queue then applies on top:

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

5. Restart the Distribution Agent from Replication Monitor or its Agent job. Check `MSdistribution_history` for `runstatus` 2 or 3 and watch pending commands drop with `sp_replmonitorsubscriptionpendingcmds`.
6. If the row cannot be recovered (for example the transaction should never be applied), skip it instead:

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

7. Either way, run validation and a row comparison for `dbo.Orders` afterwards, and find out who wrote to the Subscriber so it does not happen again.

## Version Notes

- Last writer wins for peer-to-peer needs SQL Server 2019 CU13 or later on every node. It is available on SQL Server 2022 and 2025 too.
- Peer-to-peer replication needs Enterprise edition. Merge and peer-to-peer replication are not available on Azure SQL Managed Instance or Azure SQL Database.
- `sp_replmonitorsubscriptionpendingcmds` returns correct counts for peer-to-peer from SQL Server 2019 CU17.
- `@centralized_conflicts` is deprecated; use `@conflict_logging`.
- Updatable subscriptions are deprecated. Their conflict handling is not covered here.

## References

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
