---
sidebar_position: 8
description: "Practical SQL Server statistics and index maintenance. How statistics and automatic updates work, UPDATE STATISTICS and sp_updatestats, measuring fragmentation and page density, REORGANIZE versus REBUILD, online and resumable rebuilds, dry run scripts, scheduling with SQL Server Agent or elastic jobs, and Azure SQL notes."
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

# SQL Server Index and Statistics Maintenance

Almost every SQL Server system ends up with two maintenance jobs. One updates statistics. The other
reorganizes or rebuilds fragmented indexes. They are usually scheduled together and treated as equally
important. They are not. Current Microsoft guidance says that many gains credited to index rebuilds
actually come from the statistics update that a rebuild performs as a side effect.

This page covers both tasks for SQL Server 2019, 2022 and 2025, with notes for Azure SQL Database and
Azure SQL Managed Instance. Every script prints its commands first, so you can review them before
anything runs. The examples use a placeholder database named `contoso` and a table named
`sales.Orders`.

Related notes:

- [SQL Server Overview](/docs/sql-server/overview) for engine basics, indexing and isolation levels.
- [SQL Server Performance Tuning](/docs/sql-server/performance-tuning) for finding the queries that
  actually need help.
- [Azure SQL Managed Instance](/docs/cloud/azure/azure-sql-managed-instance) for the SQL Server Agent
  job used there.

## How Statistics Work

The query optimizer uses statistics to estimate how many rows each operator in a plan returns. Those
estimates drive the join type, the join order, seek or scan, the memory grant and parallelism. A
statistics object describes the distribution of values in one or more columns of a table or indexed
view.

### Histogram and Density

A statistics object has three parts.

- **Header.** When the statistics were last updated, how many rows the table had and how many rows
  were sampled.
- **Histogram.** Built on the first key column only. It has at most 200 steps. Each step stores an
  upper bound value, the number of rows equal to it, and the number of rows and distinct values
  between it and the previous step.
- **Density vector.** Density is 1 divided by the number of distinct values. SQL Server keeps one
  density per prefix of the key columns. Statistics on `(CustomerID, OrderDate)` hold one density for
  `CustomerID` and one for `CustomerID, OrderDate`.

SQL Server creates statistics for every index automatically. With `AUTO_CREATE_STATISTICS` on, it also
creates single column statistics on columns used in predicates. Their names start with `_WA`.
Automatically created statistics are never multicolumn and never filtered. Create those yourself with
`CREATE STATISTICS` when a query needs them.

### Why Stale Statistics Hurt

Statistics are a snapshot. After enough inserts, updates and deletes the histogram no longer matches
the data. The classic case is an ascending key such as `OrderDate`. New rows land after the last
histogram step, so the optimizer can badly underestimate the rows for recent dates. It then picks a
nested loop join and a small memory grant for a query that really reads many thousands of rows. The
symptoms are spills to tempdb, heavy key lookups and a slow query that recovers right after a
statistics update.

## Automatic Statistics Options

Three database options control automatic statistics.

| Option | Default | Effect |
| --- | --- | --- |
| `AUTO_CREATE_STATISTICS` | ON | Creates single column statistics on predicate columns that lack them. |
| `AUTO_UPDATE_STATISTICS` | ON | Updates statistics that are out of date when a query uses them. |
| `AUTO_UPDATE_STATISTICS_ASYNC` | OFF | Queries compile with the existing statistics while a background request updates them. |

Check and change them per database.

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

Keep `AUTO_CREATE_STATISTICS` and `AUTO_UPDATE_STATISTICS` on. Microsoft documents that turning
automatic updates off can cause suboptimal plans. A scheduled statistics job adds to automatic
updates. It does not replace them.

### When Auto Update Fires

The engine counts modifications to the leading column of each statistics object and compares the
count with a threshold based on the table cardinality `n` at the time the statistics were last
evaluated. Statistics are marked out of date even when `AUTO_UPDATE_STATISTICS` is off. They are just
never refreshed.

| Table type and cardinality | Compatibility level below 130 | Compatibility level 130 or higher |
| --- | --- | --- |
| Temporary table, `n < 6` | 6 | 6 |
| Temporary table, `6 <= n <= 500` | 500 | 500 |
| Permanent table, `n <= 500` | 500 | 500 |
| Any table, `n > 500` | `500 + (0.20 * n)` | `MIN(500 + (0.20 * n), SQRT(1000 * n))` |

The dynamic threshold arrived in SQL Server 2016 with compatibility level 130. Databases on SQL Server
2019, 2022 or 2025 that still run at compatibility level 120 or lower use the old 20 percent rule.
Trace flag 2371 enables the dynamic threshold for those older compatibility levels.

The difference is large on big tables.

| Rows | Old rule | Dynamic threshold |
| --- | --- | --- |
| 20,000 | 4,500 | 4,472 |
| 2,000,000 | 400,500 | 44,721 |
| 100,000,000 | 20,000,500 | 316,228 |

The optimizer checks for out of date statistics before it compiles a query and before it runs a
cached plan.

### Synchronous or Asynchronous Updates

- By default the update is synchronous. The query that found out of date statistics waits for the
  update and then compiles with the new statistics.
- With `AUTO_UPDATE_STATISTICS_ASYNC` on, the query compiles with the existing statistics. A
  background request updates them and later compilations use the result.
- The background request needs a schema modification (Sch-M) lock to save the new statistics, so it
  can block other sessions or be blocked by them. In Azure SQL Database, Azure SQL Managed Instance and
  SQL Server 2022 and later, the database scoped configuration
  `ASYNC_STATS_UPDATE_WAIT_AT_LOW_PRIORITY` makes that lock request wait at low priority.
- Statistics on local temporary tables are always updated synchronously.

```sql
ALTER DATABASE CURRENT SET AUTO_UPDATE_STATISTICS_ASYNC ON;

-- SQL Server 2022 and later, Azure SQL Database, Azure SQL Managed Instance
ALTER DATABASE SCOPED CONFIGURATION SET ASYNC_STATS_UPDATE_WAIT_AT_LOW_PRIORITY = ON;
```

Asynchronous updates give more predictable compile times on OLTP systems. Synchronous updates give the
first query after a large data change the best estimates.

## Inspecting Statistics

`sys.stats` lists the statistics objects. `sys.dm_db_stats_properties` returns their age, sample size
and modification count.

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

How to read the result.

- `modification_counter` counts changes to the leading column since the last update. Compare it with
  `rows`. A value close to the automatic threshold means an automatic update is about to fire.
- `rows_sampled` below `rows` means the last update was sampled. A small sample on a skewed column can
  miss important values.
- `no_recompute = 1` means automatic updates are off for that statistics object.
- `persisted_sample_percent` shows a sample rate saved with `PERSIST_SAMPLE_PERCENT`. Zero means none
  is saved.
- `last_updated` can be NULL when the table was empty. `STATS_DATE(object_id, stats_id)` returns the
  same date.

For partitioned tables with incremental statistics, use `sys.dm_db_incremental_stats_properties` to
see each partition.

To see the histogram and density vector, use `DBCC SHOW_STATISTICS`. From SQL Server 2016 SP1 CU2 the
histogram is also available as a DMV, which is easier to query.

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

## Updating Statistics Manually

### UPDATE STATISTICS Options

`UPDATE STATISTICS` needs `ALTER` permission on the table.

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

| Option | What it does |
| --- | --- |
| `FULLSCAN` | Reads every row. Same as `SAMPLE 100 PERCENT`. Cannot be combined with `SAMPLE`. |
| `SAMPLE n PERCENT` or `SAMPLE n ROWS` | Reads a sample. The default sample is adequate for most workloads. Do not use 0 percent. |
| `RESAMPLE` | Uses the most recent sample rate of each statistics object. For index statistics last built by a rebuild this can mean a full scan. |
| `PERSIST_SAMPLE_PERCENT = ON` | Saves the sample rate so that later updates without an explicit sample use it. SQL Server 2016 SP1 CU4, 2017 CU1 and later, Azure SQL Database and Azure SQL Managed Instance. |
| `NORECOMPUTE` | Turns off automatic updates for that statistics object. |
| `INCREMENTAL = ON` | Keeps statistics per partition. SQL Server 2014 and later. |
| `ON PARTITIONS (...)` | Updates only the listed partitions of incremental statistics. Requires `RESAMPLE`. |
| `MAXDOP = n` | Limits parallelism. SQL Server 2016 SP2, 2017 CU3 and later. |

Notes on the less obvious options.

- `PERSIST_SAMPLE_PERCENT` is OFF by default. `TRUNCATE TABLE` resets the persisted rate. Index
  rebuilds keep it from SQL Server 2016 SP2 CU17, 2017 CU26 and 2019 CU10.
- `NORECOMPUTE` comes with a Microsoft warning. Without automatic updates a statistics object only
  changes when your job runs, and plans can degrade in between. Use it only when a job refreshes that
  object on a known schedule. Turn automatic updates back on by running `UPDATE STATISTICS` without
  `NORECOMPUTE`, or with `sp_autostats`.
- Incremental statistics are not supported on indexes that are not partition aligned, filtered
  indexes, views, spatial or XML indexes, read only databases or readable secondaries.

### sp_updatestats

`sp_updatestats` runs `UPDATE STATISTICS` against every user and internal table in the current
database.

```sql
-- Default sampling
EXEC sys.sp_updatestats;

-- Reuse each statistics object's most recent sample rate
EXEC sys.sp_updatestats @resample = 'resample';
```

- For disk based tables it updates only statistics whose `modification_counter` shows at least one
  modified row. Memory optimized tables are always updated.
- Without `@resample = 'resample'` it uses default sampling. That can replace the higher sample rate
  of statistics last built with `FULLSCAN` or by an index rebuild, unless a persisted sample rate is
  set.
- One modified row is enough to qualify, so on a busy database it updates almost everything.
- It requires membership in `db_owner` in Azure SQL Database, and ownership of the database (dbo) or
  `sysadmin` in SQL Server.
- Microsoft recommends running it after restoring a database from an earlier version to SQL Server
  2022.
- The reference page lists SQL Server and Azure SQL Database. It does not list Azure SQL Managed
  Instance, so test it there before you depend on it.

### Statistics Updates Cause Recompiles

Updating statistics invalidates the cached plans that depend on them. The next execution of each
affected query compiles again. That is usually the point. It is also the reason Microsoft advises
against updating statistics too often. A job that refreshes every statistics object every hour adds
compile CPU and can replace a good plan with a different one. Use Query Store to spot plan changes
after a statistics job. The [performance tuning note](/docs/sql-server/performance-tuning) covers
plan regressions.

## Updating Only Modified Statistics

`sp_updatestats` qualifies a statistics object after a single change. The procedure below is more
selective. It computes the automatic update threshold for each statistics object and updates only
those that have used up a chosen fraction of it. With `@DryRun = 1` it prints the commands and runs
nothing.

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

A factor of 0.50 refreshes statistics when they reach half of the automatic threshold, so automatic
updates rarely fire on those tables during business hours. The factor and the 1,000 row floor are
starting points for this script. They are not Microsoft values. Tune them against your own workload.

## User-Created and Filtered Statistics

Automatic statistics cover one column at a time across the whole table. Some estimates need more
than that. You can create statistics yourself with `CREATE STATISTICS`. Microsoft notes that a
statistics object costs less to maintain than an index, and it does not change how data is stored.

### When to Create Statistics Manually

The Microsoft Statistics page lists these cases.

- Database Engine Tuning Advisor suggests a statistics object.
- A query predicate uses several correlated columns that are not already keys of the same index.
- A query selects from a subset of rows that has its own data distribution.
- Statistics are missing for a column the query uses.

Keep `AUTO_CREATE_STATISTICS` on. It creates only single column statistics for the full table. It
never creates multi-column or filtered statistics, so those two are always your job.

- **Correlated columns.** `ShipCountry` and `ShipRegion` are not independent. A region already
  implies its country. With single column statistics the optimizer has to guess how the two
  predicates combine. A multi-column statistics object stores a density for each column prefix,
  which describes the combination. Only the first column gets a histogram. The density helps only
  when the predicate columns match a prefix of the statistics columns, so put the columns in the
  order your queries filter on them.
- **Skewed subsets.** Suppose 98 percent of orders are closed and the open ones are all recent. One
  histogram of at most 200 steps over the whole table spends most steps on closed orders. Filtered
  statistics on the open orders give that subset its own histogram.

A filtered index gets filtered statistics automatically. Filtered statistics without an index are
the lighter choice when the query does few lookups and an extra index is not worth its upkeep.

### Creating Filtered Statistics

The script below builds a demo table in a test database. Most rows are closed orders over ten
years. Open and shipped orders are 2 percent of the rows and all fall in the last 30 days.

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

Now create one multi-column and one filtered statistics object.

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

Points from the `CREATE STATISTICS` reference.

- List the columns in priority order. Only the first column builds the histogram. All columns feed
  the density. One statistics object can have up to 64 columns.
- Creating statistics needs `ALTER` permission on the table, table ownership, or membership in
  `db_ddladmin`.

Unverified, and not on the Microsoft Learn pages cited here. With `WITH SAMPLE n PERCENT` the engine is
widely reported to sample the table first and then keep the rows that match the filter. On a small
subset that leaves very few rows, which is why I use `FULLSCAN` here.

To see which statistics the optimizer actually loaded, open the actual execution plan XML and look
for the `OptimizerStatsUsage` element. Each `StatisticsInfo` child names a statistics object and
shows its modification count at compile time.

### How Filtered Statistics Are Updated

`AUTO_UPDATE_STATISTICS` applies to filtered statistics too. The catch is in what gets counted.

- The Statistics page says the automatic update threshold is based on the table cardinality.
- `sys.dm_db_stats_properties` describes `modification_counter` as the number of modifications to
  the leading statistics column since the last update.
- Neither page says that only modifications inside the filter are counted, or that the threshold
  uses the filtered row count. Community testing reports that changes are counted across the whole
  table and compared with a threshold based on the whole table. I could not confirm this on
  Microsoft Learn, so treat it as unverified.

The practical result is the same either way. Filtered statistics on a small subset can stay stale
long after that subset has changed a lot. Refresh the important ones yourself after large loads or
on a schedule.

```sql
UPDATE STATISTICS dbo.StatsDemoOrders ST_StatsDemoOrders_Open_OrderDate WITH FULLSCAN;
```

`sys.dm_db_stats_properties` returns `unfiltered_rows`, the table row count before the filter, next
to `rows`, the count after it. The `dbo.usp_UpdateModifiedStatistics` procedure above computes its
threshold from `rows`. For filtered statistics that is the subset, so the script selects them
sooner than a threshold based on the whole table would.

If the filter matches no rows, the statistics object holds no data and its updated date is NULL.

### Limitations

The filter predicate uses simple comparison logic.

- Each condition is either `column operator constant` or `column IN (constant, ...)`. Conditions are
  joined with `AND`. The documented grammar has no `OR`, `LIKE` or `BETWEEN`, so write a range as two
  comparisons joined with `AND`.
- The operators are `IS`, `IS NOT`, `=`, `<>`, `!=`, `>`, `>=`, `!>`, `<`, `<=` and `!<`.
- Comparisons with a NULL literal are not allowed. Use `IS NULL` or `IS NOT NULL`.
- The filter cannot reference a computed column, a UDT column, a spatial column or a `hierarchyid`
  column.
- All filter columns must be in the same table as the statistics.
- Statistics cannot include `xml`, full-text or FILESTREAM columns.
- You cannot drop, rename or alter a column that a filtered statistics predicate references.
  `sys.sql_expression_dependencies` tracks those columns.

From SQL Server 2022 the `AUTO_DROP` option is on by default for new and migrated databases. It is
also available in Azure SQL Database and Azure SQL Managed Instance. Manually created statistics with
`AUTO_DROP` behave like automatically created ones and are dropped instead of blocking a schema
change. The reference does not say how this interacts with the column rule above for filtered
statistics. I have not tested it, so check `sys.stats.auto_drop` before a schema change.

### Parameterized Queries

Filtered statistics help only when the query predicate falls inside the filter. For filtered
indexes, Microsoft says the query `WHERE` clause should be a subset of the index filter. A literal
such as `Status = 1` makes that clear at compile time. A local variable does not. The Statistics page states that the optimizer does not know the value of a local variable
when it builds the plan.

Parameters in stored procedures and in `sp_executesql` are sniffed at the first compile, but the
plan is cached and reused for other values. Community sources report that filtered statistics and
filtered indexes are therefore often ignored for parameterized predicates. Microsoft Learn does not
state this for filtered statistics in the pages I checked, so treat it as unverified and confirm
it in your own plans with `OptimizerStatsUsage`.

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

- The Query hints reference says `RECOMPILE` builds a temporary plan with the current values of local
  variables and parameters, and discards it after the query runs. The cost is a compile on every
  execution. Microsoft notes that this can take too long for some applications.
- Repeating the filter as a literal is common practice for filtered indexes. It works when the code
  path only ever reads that subset. I did not find it stated on Microsoft Learn.

### Listing and Dropping Statistics

This query lists filtered and user-created statistics with their filter, size and freshness.
Filtered statistics that belong to filtered indexes show `has_filter = 1` and `user_created = 0`.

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

The `auto_drop` column exists from SQL Server 2022 and in Azure SQL. `filter_definition` is NULL for
statistics without a filter.

Drop statistics you no longer need with `DROP STATISTICS`. It needs `ALTER` permission on the table.
It cannot drop the statistics of an index, which stay as long as the index exists. Microsoft warns
that dropping statistics can change the plans the optimizer chooses.

```sql
DROP STATISTICS dbo.StatsDemoOrders.ST_StatsDemoOrders_Open_OrderDate,
                dbo.StatsDemoOrders.ST_StatsDemoOrders_Country_Region;

-- Remove the demo table
DROP TABLE IF EXISTS dbo.StatsDemoOrders;
```

## Fragmentation and Page Density

Two different conditions are both called fragmentation.

- **Logical fragmentation.** The logical order of leaf pages, based on the index key, no longer
  matches their physical order. Full and range scans then need many small IO requests instead of a few
  large ones. This costs more only when the storage gives better sequential than random IO
  performance, and only for pages that are read from storage. Pages already in the buffer pool are
  not affected.
- **Low page density.** Pages are partly empty after page splits or deletes. The same rows need more
  pages, which means more IO, more buffer pool memory and sometimes extra B-tree levels. The optimizer
  also costs plans by pages, so falling density can change plan choice.

Microsoft states that in many workloads increasing page density has a greater positive impact than
reducing fragmentation. Fill factor lowers page density on purpose. Microsoft does not recommend a
fill factor other than 100 or 0 except for indexes with many page splits, such as a frequently
modified index whose leading column holds random GUID values.

### What Changed in Microsoft Guidance

Older Books Online pages and many maintenance scripts used two fixed thresholds. Reorganize when
fragmentation is between 5 and 30 percent. Rebuild when it is above 30 percent. Those numbers still
appear as defaults in popular scripts.

The current Microsoft page, "Optimize index maintenance to improve query performance and reduce
resource consumption", no longer gives fixed thresholds. It says that maintenance decisions should not
be based on fixed fragmentation or page density thresholds alone. Its recommended strategy is this.

- Do not assume that index maintenance always improves your workload. Measure it.
- Compare query performance before and after maintenance, for example with Query Store.
- Try updating statistics first. Many improvements attributed to rebuilds come from the statistics
  update that a rebuild performs. A statistics update often takes minutes where a rebuild can take
  hours.
- Track fragmentation and page density over time together with query performance. Maintain the
  indexes behind degraded queries rather than every index.
- Run maintenance in low usage periods and revisit the strategy periodically.

## Measuring Fragmentation

`sys.dm_db_index_physical_stats` measures rowstore indexes. The scan mode decides cost and detail.

| Mode | Pages read | `avg_page_space_used_in_percent` |
| --- | --- | --- |
| `LIMITED` (default) | Fewest pages. For an index, only the levels above the leaf. Fastest. | NULL |
| `SAMPLED` | All pages if the index has fewer than 10,000 pages, otherwise about 1 percent. | Estimated |
| `DETAILED` | Every page at every level. Slowest. | Exact |

`LIMITED` returns logical fragmentation but no page density, so use `SAMPLED` for routine checks.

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

Things to know before running it on production.

- The function takes an intent shared (IS) lock. On a readable secondary replica it can block redo.
- NULL for the database, object, index or partition argument means all of them. A misspelled name
  passed through `OBJECT_ID()` returns NULL and silently turns into a scan of every object.
- Azure SQL Database does not support cross database calls. Use `DB_ID()` for the current database.
- It requires `VIEW DATABASE STATE`, or `VIEW DATABASE PERFORMANCE STATE` in SQL Server 2022 and later,
  or `CONTROL` on the object.
- Small indexes often show high fragmentation that maintenance cannot remove, and they cost almost
  nothing to scan. The 1,000 page filter is a common convention, not a documented limit.

### Measuring Columnstore Indexes

For columnstore indexes, fragmentation means the share of deleted rows in compressed rowgroups.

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

For nonclustered columnstore indexes, the Microsoft sample also adds rows in the delete buffer from
`sys.internal_partitions`.

## REORGANIZE Versus REBUILD

| Aspect | REORGANIZE | REBUILD |
| --- | --- | --- |
| Availability | Always online | Offline by default. `ONLINE = ON` needs Enterprise edition or Azure SQL. |
| Work | Reorders and compacts leaf pages in place | Builds a new copy of the index |
| Statistics | Not updated | Index statistics updated, see the table below |
| If cancelled | Work done so far is kept | Rolled back, unless `RESUMABLE = ON` |
| Space | Little extra, but free space in the same data file | Room for a second copy of the index |
| Transaction log | Can exceed a rebuild on a heavily fragmented index | Can be minimally logged in the simple or bulk logged recovery model |

### REORGANIZE

- Always online. Microsoft recommends it as the lower cost option.
- Defragments the leaf level and compacts pages toward the fill factor. It does not touch the upper
  levels of the B-tree.
- `LOB_COMPACTION = ON` is the default and also compacts large object columns.
- Requires `ALLOW_PAGE_LOCKS = ON` on the index.
- Needs free space in the data file that holds the index. Without it the operation fails with error
  1105.
- Cancelling keeps the work done so far.
- Run it outside an explicit transaction. Inside one it holds more restrictive locks.
- It does not update statistics. Follow it with `UPDATE STATISTICS` for the same index.

```sql
ALTER INDEX IX_Orders_OrderDate ON sales.Orders REORGANIZE;
UPDATE STATISTICS sales.Orders IX_Orders_OrderDate;

-- One partition of a partitioned index
ALTER INDEX IX_Orders_OrderDate ON sales.Orders REORGANIZE PARTITION = 12;
```

### REBUILD

- Builds a new copy of the index. It removes fragmentation at every level and compacts pages to the
  fill factor.
- An offline rebuild holds a schema modification lock for the whole operation, which blocks queries
  on the table. An online rebuild needs only short locks at the start and the end.
- A higher `MAXDOP` shortens the rebuild and uses more CPU.
- A non resumable rebuild is a single transaction. In the full recovery model the log cannot be
  truncated past its start until it commits, and availability group replicas must receive all of it.
  Size the log and log backups for your largest index.
- You cannot rebuild two indexes on the same table online at the same time. You can reorganize
  different indexes on the same table concurrently.

What a rebuild does to the index statistics.

| Rebuild type | Index statistics |
| --- | --- |
| Nonpartitioned, not resumable | Updated with a full scan |
| Resumable | Updated with default sampling, or the persisted sample rate |
| Partitioned, all partitions, not resumable | Updated with default sampling |
| Single partition, not resumable | Not updated |
| Single partition, resumable | Updated for the whole index with sampling |

A rebuild never updates column statistics that do not belong to an index.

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

Option notes.

- `SORT_IN_TEMPDB = ON` puts the intermediate sort results in tempdb instead of the user database. The
  default is OFF. In Azure SQL Database Hyperscale it is always on unless the rebuild is resumable.
- `WAIT_AT_LOW_PRIORITY` controls what happens when the online rebuild has to wait for its short
  locks. `ABORT_AFTER_WAIT = NONE` keeps waiting at normal priority, `SELF` cancels the rebuild and
  `BLOCKERS` kills the blocking sessions. `SELF` cannot be used with `MAX_DURATION = 0`.
- `STATISTICS_NORECOMPUTE = ON` turns off automatic statistics updates for the index after the
  rebuild. The rebuild itself still updates them.

### Online and Resumable Rebuilds

Online and resumable index operations are edition features in SQL Server.

| Platform | `ONLINE = ON` | `RESUMABLE = ON` |
| --- | --- | --- |
| SQL Server 2019, 2022 and 2025 Enterprise | Yes | Yes |
| Developer and Evaluation (Enterprise Developer in 2025) | Yes | Yes |
| Standard and Express, plus Web in 2019 and 2022 | No | No |
| Standard Developer (2025) | No | No |
| Azure SQL Database | Yes | Yes |
| Azure SQL Managed Instance | Yes | Yes |

Some indexes cannot be rebuilt online on any edition. These include XML and spatial indexes, indexes
on local temporary tables, the initial unique clustered index on a view, disabled clustered indexes,
and clustered indexes on tables with `image`, `ntext` or `text` columns.

A resumable rebuild can be paused and resumed, and it survives a failover. It requires `ONLINE = ON`.
It cannot be combined with `ALTER INDEX ALL`, with `SORT_IN_TEMPDB = ON` or with an explicit
transaction. It uses less log overall than a regular online rebuild and allows log truncation while it
runs. A paused operation keeps the space of the partly built index.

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

From SQL Server 2019 the database scoped configurations `ELEVATE_ONLINE` and `ELEVATE_RESUMABLE` can
make eligible index operations online or resumable when the statement does not say so.

### Columnstore Maintenance

- From SQL Server 2019, and in Azure SQL Database and Azure SQL Managed Instance, a background merge
  task compresses delta rowgroups and merges or cleans up rowgroups. Microsoft states that this makes
  `REORGANIZE` unnecessary in most cases.
- `REORGANIZE` removes deleted rows from rowgroups where 10 percent or more of the rows are deleted
  and merges small rowgroups into rowgroups of up to 1,048,576 rows.
- `COMPRESS_ALL_ROW_GROUPS = ON` forces open and closed delta rowgroups into compressed rowgroups,
  which helps after a large load.
- A columnstore rebuild is rarely needed since SQL Server 2016. Online rebuild of a clustered
  columnstore index is available from SQL Server 2019. In 2017 and earlier a columnstore rebuild is
  offline.

```sql
ALTER INDEX CCI_OrderLines ON sales.OrderLines REORGANIZE;

ALTER INDEX CCI_OrderLines ON sales.OrderLines
REORGANIZE WITH (COMPRESS_ALL_ROW_GROUPS = ON);
```

## A Dry Run Maintenance Script

The script below measures every rowstore index in the current database, picks `REORGANIZE`,
`REBUILD` or nothing for each index or partition, and prints the commands. It executes nothing until
you set `@DryRun = 0`. It uses an online rebuild where the edition supports it and adds
`UPDATE STATISTICS` where the chosen operation leaves index statistics untouched.

The thresholds are example starting values for this script. They are not Microsoft recommendations.
Replace them with values based on your own before and after measurements.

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

Before you switch to `@DryRun = 0`, check these points.

- On Standard edition the script prints `ONLINE = OFF`. Those rebuilds block the table, so run them
  only in a maintenance window.
- An online rebuild fails for the index types listed in the previous section. Remove them from the
  list or rebuild them offline.
- Partitioned indexes are handled per partition. A partition level rebuild does not update statistics,
  which is why the script adds `UPDATE STATISTICS` for those indexes.
- Run the statistics procedure from the earlier section after this script, so column statistics are
  refreshed too.

## Scheduling Maintenance

General rules for any scheduler.

- Run maintenance in the lowest usage window. It competes with the workload for CPU, IO and
  transaction log.
- Run statistics updates after index reorganization, because `REORGANIZE` leaves statistics as they
  were. Do not refresh index statistics that a full rebuild has just updated with a full scan.
- Keep the printed commands and the job output. They show what ran and how long it took.
- Stagger large databases and databases that share an elastic pool.

### SQL Server Agent and Managed Instance

On SQL Server and Azure SQL Managed Instance, SQL Server Agent runs maintenance jobs. On Managed
Instance the Agent service is always running. The job below runs the statistics procedure from this
page every night.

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

Add the index script as a second step only after several dry runs and a before and after comparison
in Query Store.

### Azure SQL Database

Azure SQL Database has no SQL Server Agent. Use elastic jobs instead. My
[Azure SQL elastic jobs](/docs/cloud/azure/azure-sql-elastic-jobs) note walks through the agent,
target groups, authentication and job history in more detail.

- An elastic job agent is an Azure resource. It stores jobs, schedules and history in a job database,
  which is an existing database in Azure SQL Database.
- Jobs run T-SQL against target groups. A target group can contain single databases, all databases on
  a server or all databases in an elastic pool, and the members are resolved at run time.
- The agent authenticates to targets with a Microsoft Entra managed identity or with database scoped
  credentials.
- All times in elastic jobs are in UTC.
- The elastic job agent has its own cost.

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

Azure Automation runbooks that run PowerShell are another option when the job needs logic outside
T-SQL.

### Ola Hallengren Maintenance Solution

Many teams do not write these scripts themselves. The
[SQL Server Maintenance Solution](https://ola.hallengren.com/) by Ola Hallengren is a free and widely
used community project. Its `IndexOptimize` procedure handles index and statistics maintenance on SQL
Server and Azure SQL Managed Instance, and a separate script covers Azure SQL Database. It is a
community tool, not a Microsoft product.

Review its defaults before you schedule it.

- `@FragmentationLevel1 = 5` and `@FragmentationLevel2 = 30` are the old Books Online thresholds.
- `@UpdateStatistics` defaults to NULL, which means no statistics maintenance. Set it explicitly.
- `@Execute = 'N'` prints the commands without running them, which gives you a dry run.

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

## Azure SQL Notes

- **Automatic tuning does not maintain indexes.** In Azure SQL Database the automatic tuning options
  are `CREATE_INDEX`, `DROP_INDEX` and `FORCE_LAST_GOOD_PLAN`. The Azure defaults enable only
  `FORCE_LAST_GOOD_PLAN`. Azure SQL Managed Instance supports only `FORCE_LAST_GOOD_PLAN`. None of these
  options reorganize or rebuild indexes, so statistics and index maintenance remain your job.
- **Resource governance.** Maintenance competes with the workload for the same CPU, IO and log
  limits. A large rebuild can drive transaction log IO to 100 percent of the limit. In an elastic pool
  it also affects the other databases in the pool.
- **Log rate limits.** Azure SQL Database limits the rate of log generation for operations such as
  index builds. When a rebuild hits the limit, sessions wait on `LOG_RATE_GOVERNOR` or
  `POOL_LOG_RATE_GOVERNOR`. Azure SQL Managed Instance has an instance level log write throughput limit
  that grows with the number of vCores.
- **Replicas.** Large rebuilds make geo replicas and high availability replicas fall behind. A rebuild
  can also cancel long queries on readable replicas.
- **Prefer reorganize, online and resumable.** Microsoft recommends reorganizing, or rebuilding online
  with `RESUMABLE = ON`, so a failover or a pause does not lose the work done so far.
- **Automatic index compaction.** The Microsoft index maintenance page offers automatic index
  compaction as a low overhead alternative to traditional reorganize and rebuild. Read that page for
  its current availability before you rely on it.
- **Storage.** Most Azure SQL storage shows little difference between sequential and random IO, which
  reduces the benefit of removing logical fragmentation.

Watch log pressure while a rebuild runs in Azure SQL Database.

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

## Checklist

| Do | Do not |
| --- | --- |
| Keep `AUTO_CREATE_STATISTICS` and `AUTO_UPDATE_STATISTICS` on. | Turn off automatic updates or use `NORECOMPUTE` without a job that replaces them. |
| Try a statistics update before an index rebuild. | Assume that a rebuild fixed a query when the statistics update did the work. |
| Update only statistics with meaningful modifications. | Run `UPDATE STATISTICS ... WITH FULLSCAN` on every table every hour. |
| Measure with `SAMPLED` mode so page density is visible. | Rely on `LIMITED` mode and logical fragmentation alone. |
| Filter out small indexes by `page_count`. | Spend maintenance time on indexes of a few dozen pages. |
| Compare query performance before and after maintenance with Query Store. | Copy fixed 5 and 30 percent thresholds without checking their benefit. |
| Keep fill factor at 100 or 0 unless an index has frequent page splits. | Lower fill factor across the whole database. |
| Follow `REORGANIZE` with `UPDATE STATISTICS`. | Expect `REORGANIZE` to refresh statistics. |
| Use online and resumable rebuilds where the edition or platform supports them. | Run offline rebuilds on busy tables during business hours. |
| Print commands with a dry run first. | Schedule a script you have not read on production. |
| Size the transaction log for the largest rebuild. | Ignore log growth, log backups and replica lag during maintenance. |
| Create multi-column or filtered statistics where estimates are wrong for a column combination or a subset, and refresh them with `FULLSCAN`. | Rely on automatic updates alone for filtered statistics on a small subset. |
| Use elastic jobs for Azure SQL Database. | Look for SQL Server Agent in Azure SQL Database. |

## References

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
