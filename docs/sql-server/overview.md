---
sidebar_position: 1
description: "SQL Server fundamentals for engineers: editions, engine architecture, running SQL Server 2025 in Docker, sqlcmd, connection strings, T-SQL essentials, indexing, isolation levels, locking, backup and HA/DR options."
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

# SQL Server Overview

SQL Server (often called MSSQL) is Microsoft's relational database engine. It runs on Windows and
Linux, in containers, on Azure VMs, and as the engine behind Azure SQL Database and Azure SQL Managed
Instance. This page is the set of fundamentals I want every engineer on a SQL Server project to know
before they touch production: which edition you are on, how the engine is put together, how to run it
locally, and the T-SQL, indexing, concurrency and backup basics that cause most incidents.

Related notes:

- [SQL Server Profiler and Extended Events](/docs/sql-server/sql-profiler)
- [SQL Server replication](/docs/sql-server/replication)
- [Replication conflicts](/docs/sql-server/replication-conflicts)
- [Data reconciliation](/docs/sql-server/data-reconciliation)
- [Financial reconciliation](/docs/sql-server/financial-reconciliation)
- [Performance tuning](/docs/sql-server/performance-tuning)
- [Index and statistics maintenance](/docs/sql-server/index-statistics-maintenance)

## Versions and editions

| Version | Internal version | Note |
| --- | --- | --- |
| SQL Server 2019 | 15.x | Still common in production. |
| SQL Server 2022 | 16.x | Query Store on by default for new databases. |
| SQL Server 2025 | 17.x | Current release. Microsoft Learn defaults to `view=sql-server-ver17` and ships cumulative updates for it. |

Check the end of support dates for your version on the Microsoft lifecycle pages before you plan an
upgrade. I did not verify the exact SQL Server 2025 GA date for this page, so it is left out.

SQL Server 2025 editions:

| Edition | Use | Key limits (SQL Server 2025) |
| --- | --- | --- |
| Enterprise | Mission-critical production | Operating system maximum for compute and memory |
| Standard | General production | Lesser of 4 sockets or 32 cores, 256 GB buffer pool |
| Enterprise Developer | Free, dev and test only | Same features as Enterprise, not licensed for production |
| Standard Developer | Free, dev and test only (new in 2025) | Same features as Standard, so you test against what you ship |
| Express | Free, small apps | Lesser of 1 socket or 4 cores, 1,410 MB buffer pool, 50 GB per database |
| Evaluation | 180-day trial | Enterprise features |

Things that changed compared with SQL Server 2022:

- Standard went from 24 cores and 128 GB buffer pool to 32 cores and 256 GB.
- Express went from 10 GB to 50 GB maximum database size, and now includes the features of the old
  "Express with Advanced Services".
- Feature gaps matter more than limits. For example, backup compression is not in Express, full Always
  On availability groups are Enterprise only, and Standard gets basic availability groups.

:::note
Some SQL Server 2025 features ship as preview and need the `PREVIEW_FEATURES` database scoped
configuration. Check the "What's new" page before you depend on a 2025 feature in production.
:::

## Architecture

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

- **Database Engine.** Parses, optimizes and runs queries (relational engine), and reads and writes
  pages, locks and logs (storage engine).
- **Transaction log.** Every change is written to the log before the data page is considered durable.
  The log is what makes rollback, crash recovery, log backups, availability groups and transactional
  replication possible. A log that cannot be truncated (no log backups in full recovery, a long open
  transaction, a lagging replica) is one of the most common reasons a disk fills up.
- **tempdb.** Shared by every database on the instance. It holds temp tables, table variables, sort
  and hash spills and the row version store. It is re-created on every restart, so never keep anything
  there. Microsoft's guidance is one data file per logical processor up to 8, then add files in
  multiples of 4 only if allocation contention continues.
- **SQL Server Agent.** The job scheduler (backups, maintenance, ETL, replication agents). It exists in
  SQL Server and Azure SQL Managed Instance, but not in Azure SQL Database, where you use elastic jobs
  instead.
- **System databases.** `master` (instance metadata, logins), `model` (template for new databases),
  `msdb` (Agent jobs, backup history) and `tempdb`.

## Run SQL Server locally with Docker

Microsoft publishes Linux images at `mcr.microsoft.com/mssql/server`. Tags follow the version, for
example `2025-latest`, `2022-latest` and `2019-latest`.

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

The same container in PowerShell:

```powershell
# Prompt for the password instead of writing it in the script
$env:MSSQL_SA_PASSWORD = Read-Host -Prompt 'sa password'

docker run -e "ACCEPT_EULA=Y" `
  -e "MSSQL_SA_PASSWORD=$env:MSSQL_SA_PASSWORD" `
  -p 1433:1433 --name sql1 --hostname sql1 `
  -v mssql-data:/var/opt/mssql `
  -d mcr.microsoft.com/mssql/server:2025-latest
```

Or with Docker Compose, reading the password from the environment or an `.env` file that is not
committed:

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

Gotchas:

- `SA_PASSWORD` is deprecated. Use `MSSQL_SA_PASSWORD`.
- The password must meet the default policy (at least 8 characters, characters from three of the four
  sets: uppercase, lowercase, digits, symbols). If it does not, the container starts and then stops.
  Check `docker logs sql1`.
- The `MSSQL_SA_PASSWORD` value is visible in the container environment and process list. Change the
  `sa` password after first start, and create a separate login for your application.
- Without a volume, `docker rm` deletes your databases. Mount `/var/opt/mssql` (or separate data, log
  and secrets paths).
- `MSSQL_PID` selects the edition (for example `Developer`, `Express`). Never use a production edition
  in a container you have not licensed.
- Images include `sqlcmd` under `/opt/mssql-tools18/bin/` in recent builds (SQL Server 2022 CU14 and
  later, SQL Server 2019 CU28 and later). Older images used `/opt/mssql-tools/bin/`.

## sqlcmd

There are two `sqlcmd` tools. The modern one is **sqlcmd (Go)**, also called go-sqlcmd: a single
binary for Windows, macOS and Linux built on the go-mssqldb driver, with no ODBC dependency. The
classic **sqlcmd (ODBC)** still ships with the SQL Server tools packages.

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

## Connection strings

Modern drivers encrypt by default. That is good for production and the first thing that breaks against
a local container with a self-signed certificate. Trust the certificate only for local development.

| Driver | Encryption default | Note |
| --- | --- | --- |
| Microsoft.Data.SqlClient (.NET) | `Encrypt=true` since 4.0 | 5.0+ supports `Encrypt=Strict` (TDS 8.0) |
| Microsoft JDBC Driver | `encrypt=true` since 10.2 | Breaking change when upgrading from 9.4 or earlier |
| mssql-python | TLS and certificate validation on | `Encrypt=strict` for TDS 8.0, no separate ODBC driver install |

.NET with Microsoft.Data.SqlClient:

```csharp
// Local container: self-signed certificate, so trust it explicitly (development only)
var local = "Server=localhost,1433;Database=AppDb;User ID=app_user;" +
            $"Password={Environment.GetEnvironmentVariable("APP_DB_PASSWORD")};" +
            "Encrypt=true;TrustServerCertificate=true";

// Azure SQL Database with Microsoft Entra ID: no password in the string
var azure = "Server=tcp:contoso-sql.database.windows.net,1433;Database=AppDb;" +
            "Authentication=Active Directory Default;Encrypt=Strict";
```

Python with mssql-python (`pip install mssql-python`, Python 3.10 or later):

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

`pyodbc` is still widely used with the Microsoft ODBC Driver for SQL Server. Microsoft Learn now
points its Python driver page to mssql-python, so new projects should evaluate mssql-python first.

JDBC:

```java
// Local container (development only)
String url = "jdbc:sqlserver://localhost:1433;databaseName=AppDb;"
        + "encrypt=true;trustServerCertificate=true;";

// Windows integrated security against a real server
String prod = "jdbc:sqlserver://sql01.contoso.com:1433;databaseName=AppDb;"
        + "encrypt=true;integratedSecurity=true;";
```

## T-SQL essentials

### Schemas, identity and sequences

Use schemas (`sales`, `billing`) to group objects and grant permissions, instead of putting everything
in `dbo`.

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
| Scope | Property of one column in one table | Schema object, can be shared by many tables |
| Get the value before insert | No (read it after with `SCOPE_IDENTITY()` or `OUTPUT`) | Yes, `NEXT VALUE FOR` |
| Gaps | Yes: rollbacks, restarts with cached values | Yes: rollbacks, sharing, `CACHE` lost on unexpected shutdown |
| Uniqueness | Not guaranteed on its own, add a `PRIMARY KEY` or `UNIQUE` constraint | Same |

Neither gives you gap-free numbers. If the business needs gap-free invoice numbers, design for it
explicitly (and accept the serialization cost).

### MERGE caveats

`MERGE` is convenient for upserts, but it has sharp edges:

- It must end with a semicolon (error 10713 otherwise).
- Under concurrency it can raise unique key violations. Use `WITH (HOLDLOCK)` (serializable) on the
  target when keys can be inserted concurrently.
- Do not filter the target in the `ON` clause. Filter the source, or use a CTE as the target.
- Avoid columnstore targets.
- For simple cases, separate `UPDATE` and `INSERT` statements are often faster and easier to reason
  about.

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

### Transactions and TRY...CATCH

- Autocommit is the default: each statement is its own transaction unless you `BEGIN TRANSACTION`.
- By default a runtime error rolls back only the failing statement, and the transaction stays open.
  `SET XACT_ABORT ON` rolls back the whole transaction instead, which is almost always what
  application code wants.
- `TRY...CATCH` catches errors with severity above 10 that do not close the connection. At the same
  level of execution it does not catch compile errors (such as syntax errors) or object name resolution
  errors raised by deferred name resolution, and it cannot catch errors with severity 20 or higher that
  end the session.
- In the `CATCH` block, check `XACT_STATE()`. A value of -1 means the transaction is uncommittable:
  you can only read or roll back.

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

## Indexing

| Index type | What it is | Typical use |
| --- | --- | --- |
| Clustered | The table itself, stored as a B-tree ordered by the key. One per table. | Narrow, unique, ever-increasing key such as `bigint IDENTITY` |
| Nonclustered | Separate B-tree with key columns and a pointer to the row | Lookups and range scans on other columns |
| Nonclustered with `INCLUDE` | Extra non-key columns stored at the leaf level | Cover a hot query without widening the key |
| Clustered columnstore | Column-based storage for the whole table | Large fact tables, analytics, up to about 10x compression |
| Nonclustered columnstore | Columnstore copy on a rowstore table | Operational analytics on an OLTP table |

Rules of thumb:

- A primary key creates a unique clustered index by default. Declare it `NONCLUSTERED` when a
  different column should be the clustered key.
- Index keys are limited to 32 columns, and to 900 bytes for a clustered index or 1,700 bytes for a
  nonclustered index (SQL Server 2016 and later). Included columns do not count towards the key
  limit, which is why `INCLUDE` is the tool for covering indexes.
- Put equality predicates first, then range predicates. Include the columns the query returns.
- Every index slows down writes and uses memory. Check `sys.dm_db_index_usage_stats` before adding
  another one, and remove the ones nobody reads.

```sql
-- Covering index for: SELECT Status, Amount FROM sales.Orders WHERE CustomerId = @c AND CreatedAt >= @from
CREATE NONCLUSTERED INDEX IX_Orders_CustomerId_CreatedAt
    ON sales.Orders (CustomerId, CreatedAt)
    INCLUDE (Status, Amount);

-- Analytics table
CREATE CLUSTERED COLUMNSTORE INDEX CCI_FactSales ON dbo.FactSales;
```

For fragmentation, index rebuilds and statistics updates, see
[Index and statistics maintenance](/docs/sql-server/index-statistics-maintenance).

## Isolation levels and row versioning

| Level | Dirty reads | Non-repeatable reads | Phantoms | How |
| --- | --- | --- | --- | --- |
| READ UNCOMMITTED (`NOLOCK`) | Yes | Yes | Yes | No shared locks |
| READ COMMITTED (default) | No | Yes | Yes | Shared locks, or row versions when RCSI is on |
| REPEATABLE READ | No | No | Yes | Shared locks held to end of transaction |
| SERIALIZABLE | No | No | No | Range locks |
| SNAPSHOT | No | No | No | Row versions, transaction-level consistent view |

Two database options change the picture:

- `READ_COMMITTED_SNAPSHOT` (RCSI): READ COMMITTED reads use row versions instead of shared locks, so
  readers do not block writers. It is **on by default in Azure SQL Database** and **off by default in
  SQL Server and Azure SQL Managed Instance**. Code that was tested on Azure SQL Database can behave
  differently on-premises.
- `ALLOW_SNAPSHOT_ISOLATION`: lets sessions ask for `SET TRANSACTION ISOLATION LEVEL SNAPSHOT`.
  Writers in snapshot transactions can fail with update conflicts and must retry.

Row versions live in the tempdb version store, or in the database's persistent version store when
accelerated database recovery (ADR) is enabled. Long-running transactions keep versions alive and grow
that store.

```sql
-- Needs exclusive access; ROLLBACK IMMEDIATE kicks other sessions out, so schedule it
ALTER DATABASE AppDb SET READ_COMMITTED_SNAPSHOT ON WITH ROLLBACK IMMEDIATE;
ALTER DATABASE AppDb SET ALLOW_SNAPSHOT_ISOLATION ON;

SELECT name, is_read_committed_snapshot_on, snapshot_isolation_state_desc
FROM sys.databases
WHERE name = N'AppDb';
```

**Optimized locking** (SQL Server 2025, Azure SQL Database, Azure SQL Managed Instance) reduces lock
memory and lock blocking for concurrent transactions. It requires ADR and gives the most benefit with
RCSI. It is always enabled in Azure SQL Database, available but off by default per database in SQL
Server 2025, and not available in SQL Server 2022 or earlier.

## Locking and deadlocks

- **Blocking** is normal: one session waits for a lock another session holds. It becomes a problem when
  a head blocker holds locks for a long time, usually because of an open transaction or a slow query.
- **Lock escalation**: when a single statement takes about 5,000 locks on one table or partition, the
  engine tries to replace them with a table (or partition) lock. Large batch updates can therefore block
  the whole table. Batch them.
- **Deadlocks**: two sessions each wait for a lock the other holds. The lock monitor checks every 5
  seconds by default (down to 100 ms when deadlocks are frequent), picks a victim and rolls it back with
  error **1205**. The victim is the session with the lower `DEADLOCK_PRIORITY`, otherwise the one that
  is cheapest to roll back. Applications must retry on 1205.
- The built-in `system_health` Extended Events session records `xml_deadlock_report` by default, so you
  can read recent deadlock graphs without setting anything up. See
  [SQL Server Profiler and Extended Events](/docs/sql-server/sql-profiler).

Find who is blocking whom right now:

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

Common fixes: keep transactions short, access tables in the same order, add the index that turns a
scan into a seek, and turn on RCSI so readers stop taking shared locks.

## Backup and restore

| Recovery model | Log backups | Point-in-time restore | Default |
| --- | --- | --- | --- |
| Simple | No | No, only to the end of a full or differential backup | Express |
| Full | Yes | Yes | Enterprise and Standard |
| Bulk-logged | Yes | Limited when a log backup contains bulk-logged operations | Temporary use during bulk loads |

| Backup type | Contains |
| --- | --- |
| Full | The whole database plus enough log to make it consistent |
| Differential | Extents changed since the last full backup |
| Transaction log | Log records since the last log backup. Needed for point-in-time restore and to let the log truncate in full recovery |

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

Notes:

- Logical file names (`AppDb`, `AppDb_log` above) are examples. Read the real ones with
  `RESTORE FILELISTONLY` first.
- `WITH COMPRESSION` saves space and time, but backup compression is not available in Express.
- A backup you have never restored is a hope, not a backup. Restore to a scratch server on a schedule
  and run `DBCC CHECKDB` on the copy.
- In full recovery without log backups, the log grows until the disk is full.

## High availability and disaster recovery options

| Option | Protects | Scope | Edition (SQL Server 2025) | Note |
| --- | --- | --- | --- | --- |
| Always On availability groups | Server and storage failure, DR | Group of databases | Enterprise (Standard: basic AG) | Readable secondaries, automatic failover with synchronous commit |
| Always On failover cluster instance (FCI) | Server failure | Whole instance | Enterprise and Standard | Shared storage, so storage is still a single point of failure |
| Log shipping | DR | Database | Enterprise and Standard | Log backups restored on a schedule, manual failover |
| Replication | Data distribution | Tables and objects (articles) | Varies by type | Not an HA feature, see [SQL Server replication](/docs/sql-server/replication) |

Replication copies selected data to other servers for reporting, integration or edge sites. It does not
fail over applications for you. When sites can both write, read
[Replication conflicts](/docs/sql-server/replication-conflicts), and always check copies with
[Data reconciliation](/docs/sql-server/data-reconciliation).

## Where Azure fits

| Option | What you manage | Good fit |
| --- | --- | --- |
| SQL Server on Azure VMs | Everything inside the VM | Lift and shift with OS access, unsupported features, third-party agents |
| [Azure SQL Managed Instance](/docs/cloud/azure/azure-sql-managed-instance) | Databases and instance-level settings | Near full SQL Server compatibility: SQL Server Agent, cross-database queries, CLR |
| [Azure SQL Database](/docs/cloud/azure/azure-sql) | Databases only | New cloud apps, serverless, elastic pools, Hyperscale |

Differences that surprise people moving from SQL Server to Azure SQL Database: no SQL Server Agent (use
elastic jobs), no cross-database three-part-name queries (use elastic queries), no CLR, only
database-scoped credentials, and RCSI on by default.

## References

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
