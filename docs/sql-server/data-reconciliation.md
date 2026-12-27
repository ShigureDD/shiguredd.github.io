---
sidebar_position: 5
description: "How to prove that two SQL Server tables still hold the same data: replication validation procedures, the tablediff utility, row counts, checksums and SHA2_256 row hashes, chunked comparison, EXCEPT in both directions, cross-server checks with linked servers or Python, a reconciliation report table and scheduling."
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

Data reconciliation means proving that a target holds the same data as its source, and listing exactly what differs when it does not. The target can be a replication Subscriber, a migration target in Azure, or a table loaded by an ETL job into a warehouse. The method is the same in each case: compare cheap aggregates first, narrow down to the ranges that differ, then compare rows only where you have to.

This page continues from [SQL Server Replication](/docs/sql-server/replication) and [Replication Conflicts](/docs/sql-server/replication-conflicts). The examples compare `SalesDb.dbo.Orders` on `SQLPUB01` with `SalesDb_Replica.dbo.Orders` on `SQLSUB01`.

:::note
The T-SQL on this page follows the Microsoft Learn syntax. Test every script in a lab before you use it, and watch the load it puts on production.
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

Every level is cheaper than the next. Most runs stop at the first two levels, and you only pay for a row-level diff where something is actually wrong.

## Built-In Replication Validation

If the target is a replication Subscriber, start with the validation that replication already has. It calculates a row count, or a row count and a checksum, at the Publisher and at the Subscriber and compares them the next time the Distribution Agent or Merge Agent runs.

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

| Parameter | Values |
| --- | --- |
| `@rowcount_only` | 1 row count only (default), 2 row count and binary checksum, 0 a SQL Server 7.0 compatible checksum |
| `@full_or_fast` | 0 full `COUNT(*)`, 1 fast count from `sysindexes` (can be stale), 2 conditional: fast first, full if they differ (default) |
| `@shutdown_agent` | 1 stops the Distribution Agent after the last article is validated |
| `@level` (merge) | 1 row count only, 2 row count and checksum, 3 recommended |

What to know before you rely on it:

- Results go to the agent history. Read them in Replication Monitor (Distributor to Subscriber History for transactional, Synchronization History for merge) or in **View Synchronization Status** in SSMS. Configure the alert **Replication: Subscriber has failed data validation** to be told about failures.
- Stop all updates at the Subscriber while validating. Updates at the Publisher can continue.
- Validation says pass or fail per article. It does not tell you which rows differ. Use tablediff or the T-SQL below for that.
- `text`, `ntext` and `image` columns are not included in the calculation. Schema-only articles such as stored procedures are not validated.
- Different data types at the Subscriber (mapped types, manual initialization with other types) cause false failures with checksum validation.
- Checksums use a lot of CPU on large tables. Schedule validation for quiet hours.
- Validation is not supported for non-SQL Server Subscribers.

## The tablediff Utility

`tablediff.exe` compares one table at two servers, reports the differences, and can write a T-SQL script that makes the destination match the source. It ships with the replication components of SQL Server, for example in `C:\Program Files\Microsoft SQL Server\160\COM` for SQL Server 2022. Despite the location, it works on any two SQL Server tables, not only replicated ones.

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

Useful options and limits:

- `-c` reports column-level differences, `-q` compares only row counts and schema, `-strict` disables the default type mappings such as `int` to `bigint`.
- `-et` writes differences to a table at the destination, `-dt` drops that table first if it exists.
- `-sourcelocked` and `-destinationlocked` take `TABLOCK` and `HOLDLOCK` for a consistent comparison, at the cost of blocking writers.
- The source table needs a primary key, identity or ROWGUID column. Tables with `sql_variant` columns are not supported.
- The fix script skips `varchar(max)`, `nvarchar(max)`, `varbinary(max)`, `timestamp`, `xml`, `text`, `ntext` and `image` columns. Fix those by hand.
- It only works between SQL Server instances. Use `-sourceuser` and `-destinationuser` for SQL authentication, and supply passwords at runtime rather than in a script file.
- It compares row by row, so it is slow on very large tables. Use the chunked T-SQL approach to find the ranges first, then run tablediff or a row diff only on those.

## Row Counts per Partition

A total row count hides offsetting errors and tells you nothing about where to look. Count per business partition, such as month or region, on both sides and compare.

```sql
-- Run on both servers and compare the output.
SELECT DATEFROMPARTS(YEAR(OrderDate), MONTH(OrderDate), 1) AS OrderMonth,
       COUNT_BIG(*) AS RowCnt,
       SUM(Amount) AS TotalAmount
FROM dbo.Orders
GROUP BY DATEFROMPARTS(YEAR(OrderDate), MONTH(OrderDate), 1)
ORDER BY OrderMonth;
```

A sum of an amount column next to the count is a cheap extra check and is often what the business cares about.

## Checksums and Their Caveats

`CHECKSUM_AGG(BINARY_CHECKSUM(*))` gives one integer per group and is fast:

```sql
SELECT OrderId / 10000 AS Bucket,
       COUNT_BIG(*) AS RowCnt,
       CHECKSUM_AGG(BINARY_CHECKSUM(*)) AS BucketChecksum
FROM dbo.Orders
GROUP BY OrderId / 10000
ORDER BY Bucket;
```

Use it as a quick screen only:

- It is a 32-bit value. Different data can produce the same checksum, and Learn says a change in the values is not guaranteed to change the checksum.
- `BINARY_CHECKSUM` ignores columns of noncomparable types such as `text`, `ntext`, `image`, `xml` and `cursor`, and reads at most 255 characters of `nvarchar(n)` and `nvarchar(max)`. A change after character 255 is invisible.
- `CHECKSUM_AGG` ignores NULL values.
- `BINARY_CHECKSUM(*)` depends on column order and data types, so it only works when both tables have exactly the same definition.

For anything you need to trust, use a cryptographic hash.

## Row Hashes with HASHBYTES

`HASHBYTES('SHA2_256', ...)` returns a 32-byte hash. SHA2_256 and SHA2_512 are the only algorithms that are not deprecated since SQL Server 2016, and the old 8000-byte input limit only applied to SQL Server 2014 and earlier. Build the input with `CONCAT_WS` (SQL Server 2017 and later, Azure SQL Database and Managed Instance).

`CONCAT_WS` skips NULL arguments, so `('A', NULL, 'B')` and `('A', 'B', NULL)` would both become `A|B`. Wrap every nullable column in `ISNULL` with a sentinel value, and convert dates and decimals with an explicit style so the text is the same on both servers.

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

Points that cause false differences:

- `nvarchar` and `varchar` hash to different bytes. Convert everything to the same type.
- `datetime` and `datetime2` print differently. Style 126 (ISO 8601) is stable, but only if both columns have the same type and precision.
- `float` and `real` values can differ in the last digits after a copy. Round them explicitly or compare them with a tolerance.
- Collation: a case-insensitive comparison treats `abc` and `ABC` as equal, but their hashes differ. Decide which behaviour you want.
- If a value can contain the separator `|`, two different rows could produce the same input string. Pick a separator that cannot appear in the data, or hash each column separately.

## Chunked Comparison by Key Range

Compare one hash per key range first. Only ranges whose count or hash differ need a row-level diff. `STRING_AGG` with `WITHIN GROUP` (SQL Server 2017 and later) makes the order deterministic.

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

Keep chunks small enough that a row-level diff of one chunk is quick, and read the source with a snapshot isolation level or at a quiet time so that ongoing writes do not show up as differences. For replication targets, rows changed in the last few seconds can still be in flight, so recheck a failing chunk once before you treat it as a real difference.

## Missing, Extra and Changed Rows

Inside a chunk that differs, `EXCEPT` in both directions finds the keys that exist on one side only, and a join on the key finds the rows whose hash differs. `EXCEPT` treats two NULLs as equal, which is what you want for a data comparison.

The example pulls the target chunk over a linked server named `SQLSUB01` into a temporary table once, then compares locally.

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

The view must exist on both servers (the target view is created in `SalesDb_Replica`). A filter on a remote view may or may not be pushed to the remote server, so check the plan, and keep the range small.

## Comparing Across Servers

### Linked Server

A linked server lets one instance query another with four-part names. Create it with the current login's security context rather than stored credentials:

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

Linked servers are fine for small ranges. For whole large tables, the data travels across the network row by row, so compare aggregates on each server and only pull ranges that differ. Linked servers are supported on SQL Server and Azure SQL Managed Instance but not on Azure SQL Database. SQL Server 2025 uses Microsoft OLE DB Driver 19 for linked servers. Its secure encryption defaults can make existing linked server definitions fail after an upgrade unless the remote server presents a trusted certificate, so set the Encrypt option in the linked server provider string explicitly.

### Python with pyodbc and pandas

When the two sides are on different networks or platforms, or when you want to keep a history of differences as files, pull the key and row hash from each side and compare in Python. Connection strings come from environment variables, so no credentials live in the script.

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

Set the variables in your job runner or secret store, for example `RECON_SOURCE_CONN` with a value such as `Driver={ODBC Driver 18 for SQL Server};Server=SQLPUB01;Database=SalesDb;Trusted_Connection=yes;Encrypt=yes;`. For millions of rows, loop over key ranges instead of loading everything at once.

## A Reconciliation Report Table

Store every run so you can show when the data last matched and spot trends. One row per table and chunk per run is enough.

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

Keep the list of differing keys in a separate detail table, or in the CSV file from the Python script, rather than in `Details`. A pass rate per table per day on a dashboard is often all that the people downstream need.

## Scheduling

On SQL Server and Azure SQL Managed Instance, wrap the checks in a stored procedure and run it from a SQL Server Agent job:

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

`dbo.usp_ReconcileOrders` is your own procedure that runs the chunk comparison above and inserts rows into `dbo.ReconciliationResult`. Add a job step or an alert that fails the job when a run records `FAIL`, so the normal Agent notifications fire.

Azure SQL Database has no SQL Server Agent. Use elastic jobs, which run T-SQL on a schedule against one or many databases and keep execution history in `jobs.job_executions` for 45 days. Setup and options are covered in [Azure SQL](/docs/cloud/azure/azure-sql). For the Python version, any scheduler that can hold secrets works, such as a pipeline or a container job.

## Migration Validation

When you migrate to Azure SQL Database or Managed Instance, plan reconciliation as a cutover step, not an afterthought:

1. Before cutover, take row counts and chunk hashes at the source with writes stopped.
2. After the final sync, run the same queries at the target and compare. Store both in the report table.
3. Run a row-level diff on any chunk that differs, and on a random sample of chunks even if they match.
4. Keep the results as evidence for sign-off.

Azure Database Migration Service runs migrations from the Azure portal, PowerShell or Azure CLI. Its documentation that was checked for this page does not describe built-in row-level data validation, so whether it offers one for your path is unverified here; do not depend on it without checking the current docs. Remember that data type changes during migration (for example `datetime` to `datetime2`) change the row hash text, so compare with expressions that normalize both sides.

## Business Reconciliation Uses the Same Pattern

Finance teams also say reconciliation when they match a general ledger to a subledger, or bank statements to payments. It is the same funnel applied to business keys:

1. Compare totals per account and period (the equivalent of counts per partition).
2. Drill down to the periods or accounts that differ.
3. Match individual records by a business key such as invoice number or payment reference, and list missing, extra and changed items.
4. Record every run and its result for audit.

The difference is that business reconciliation often expects some differences, such as payments in transit, and classifies them instead of fixing them. Technical reconciliation between a source and its copy should end with zero differences.

For bank and other accounting reconciliations built on SQL Server, see [Financial Reconciliation](/docs/sql-server/financial-reconciliation).

## References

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
