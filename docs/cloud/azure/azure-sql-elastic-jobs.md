---
sidebar_position: 3.7
description: "Run scheduled T-SQL across many Azure SQL databases with elastic jobs. Job agent and job database, tiers, a user-assigned managed identity, portal steps, target groups, a statistics maintenance job, UTC schedules, monitoring, output tables, PowerShell, private endpoints and the limits to plan for."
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

# Azure SQL Elastic Jobs

Azure SQL Database has no SQL Server Agent. Elastic jobs fill that gap. An elastic job agent runs T-SQL on a schedule or on demand against many databases at once. The databases can sit on different logical servers, in elastic pools, in other subscriptions and in other regions.

This page sets up an agent from scratch, then uses it to run the statistics maintenance procedure from [Index and Statistics Maintenance](/docs/sql-server/index-statistics-maintenance). The maintenance script itself lives on that page. This page covers the agent, the security model and the operational details.

:::note
Many elastic jobs walkthroughs were written during the preview. Several details changed at general availability. The agent can now use a user-assigned managed identity instead of passwords. Private endpoints replace firewall rules. The job database cannot be Hyperscale. There are paid capacity tiers. Managed Instance still does not support elastic jobs. Check every older guide against the current Microsoft Learn pages.
:::

## What Elastic Jobs Are

An elastic job is a set of T-SQL steps that the agent runs against a target group. The agent resolves the members of the target group at run time. A server target means every database on that server when the job starts. A new database is picked up on the next run without any change to the job.

- All times in elastic jobs are UTC.
- Every execution is logged in the job database.
- Each step retries on failure with an exponential backoff.
- Jobs can be managed with T-SQL, PowerShell, the REST API, the Azure portal and ARM templates.

## When to Use Elastic Jobs

| Option | Runs on | Reach | Good fit |
| --- | --- | --- | --- |
| Elastic jobs | Azure SQL Database | Many databases across servers, pools, subscriptions and regions | The same T-SQL on a fleet of databases, such as maintenance, data collection or schema checks |
| SQL Server Agent | SQL Server and Azure SQL Managed Instance | Databases in the same instance | Jobs on one instance, with T-SQL, PowerShell, SSIS and replication steps |
| Azure Automation runbook | An Automation account | Anything a PowerShell or Python runbook can reach | Logic outside T-SQL, such as calling Azure APIs or scaling resources |
| Azure Functions timer trigger | A function app | Anything your code can reach | Scheduled work that belongs to an application and ships with its code |

Pick elastic jobs when the work is plain T-SQL and the target list is many Azure SQL databases. On Managed Instance, use SQL Server Agent instead, as described in [Azure SQL Managed Instance](/docs/cloud/azure/azure-sql-managed-instance#sql-agent-jobs). Elastic jobs cannot target Managed Instance databases. For a code-based scheduler, see [Function App Cron Job](/docs/cloud/azure/function-app-cron-job).

## Components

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

| Component | What it is |
| --- | --- |
| Elastic job agent | An Azure resource that runs the jobs. It has no data of its own. |
| Job database | An Azure SQL database that stores job definitions, schedules and history in the `jobs` schema |
| Target group | A named list of servers, elastic pools and databases, with optional exclusions |
| Job | A named unit of work with an optional schedule. A job has one or more steps. |
| Job step | One T-SQL script, a target group, a timeout, a retry policy and an optional output table |
| Identity or credentials | A user-assigned managed identity, or database scoped credentials, that the agent uses to connect to targets |

The agent itself cannot be created with T-SQL. Create it in the portal, with PowerShell or with the REST API. Everything after that, such as target groups, jobs and steps, can be done in T-SQL against the job database.

## Job Agent Tiers and Cost

The agent tier sets how many target databases the agent can connect to at the same time.

| Tier | Maximum concurrent targets |
| --- | --- |
| JA100 (default) | 100 |
| JA200 | 200 |
| JA400 | 400 |
| JA800 | 800 |

Targets above the limit queue. A job with 110 targets on JA100 starts 100 of them and the other 10 wait. Most environments fit in JA100. A tier change runs asynchronously.

You pay for two things. The job database is billed like any other database. The agent has its own price per tier, listed under elastic jobs on the Azure SQL Database pricing page. Prices change, so check the pricing page instead of copying a number from a blog post.

## Prerequisites

- A logical server that hosts the agent and the job database. This page uses `contoso-sql` in resource group `rg-contoso`, region `eastasia`.
- A new, empty database for the job database. Microsoft recommends a DTU S1 or higher service objective. It must be on the same server as the agent.
- The job database cannot be Hyperscale. It cannot be a serverless database with auto-pause. It cannot be exported to a BACPAC file.
- A user-assigned managed identity for the agent. Creating one needs the Managed Identity Contributor role.
- Microsoft Entra authentication enabled on every target server and on the output server.
- The `Microsoft.Network` resource provider registered on the subscription if you plan to use private endpoints.

Do not create your own objects in the job database. It belongs to the agent.

## Create the Job Database in the Portal

1. In the Azure portal, open **Create SQL Database**.
2. On the **Basics** tab, select the subscription, `rg-contoso` and the server `contoso-sql`.
3. Enter `contoso-jobs-db` as the database name.
4. Leave **Want to use SQL elastic pool** set to **No**.
5. Under **Compute + storage**, select **Configure database**.
6. In **Service tier**, choose the DTU-based Standard tier and select S1 or higher. The exact wording of the DTU option is unconfirmed on Microsoft Learn.
7. Select **Next: Networking**, keep the defaults, then select **Review + create** and **Create**.

## Create a User-Assigned Managed Identity in the Portal

1. Search for **Managed Identities** in the portal and select **Create**.
2. Choose the subscription, `rg-contoso` and the region `eastasia`.
3. Enter `contoso-jobs-umi` as the name. The name starts with a letter or a number and can contain letters, numbers, hyphens and underscores.
4. Select **Review + create**, then **Create**.

Microsoft recommends a user-assigned managed identity for elastic jobs. An agent can have one user-assigned identity. A system-assigned identity is not supported.

## Create the Elastic Job Agent in the Portal

1. Search for **Elastic Job agents** in the portal and select **Create**.
2. Enter `contoso-jobs-agent` as the **Elastic job agent name**.
3. Select the **Subscription** and the **Resource group** `rg-contoso`.
4. Select the server `contoso-sql`. As the **Job database**, select `contoso-jobs-db`.
5. In **Service tier**, keep **JA100** unless you already know you need more concurrent targets.
6. Select **Next: Identity**, then **Add User-Assigned Managed Identity**. Select `contoso-jobs-umi` and select **Add**.
7. Select **Next: Tags**, then **Review + create**, then **Create**.

To change the identity later, open the agent and select **Identity** under **Security**. To change the tier, open the agent, select **Scale Up/Down**, choose a new **Service tier**, review the cost and select **Update**.

## Create Users in the Target Databases

When the agent has a user-assigned managed identity, it connects to every target as that identity. SQL authentication is then not used for targets. Each target needs a database user for the identity.

First set a Microsoft Entra admin on each target server and on the output server, so that you can create Entra users.

1. Open the logical server in the portal.
2. Under **Settings**, select **Microsoft Entra ID**.
3. Select **Set admin**, pick a user or group, then select **Select**.
4. Select **Save**.

Then connect to each server as the Entra admin with SSMS or another client and run the scripts below.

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

`UPDATE STATISTICS` requires ALTER on the table. `SELECT` lets the procedure see the statistics metadata it reads. Run the procedure once with `@DryRun = 1` while connected as a user with the same grants. If it prints no commands, either a permission is missing or no statistics met the threshold. Run the same dry run as an admin to tell the two apart. Never grant `db_owner` just to make a job work. If the schema grants are not enough, `db_ddladmin` is a narrower fallback.

### Database Scoped Credentials Instead of an Identity

Use credentials only when a managed identity is not an option. The agent then authenticates with SQL logins whose passwords are stored in the job database.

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

The identity and secret must match a login and user on each target. Pass `@credential_name` to each step, `@refresh_credential_name` to each server or pool member and `@output_credential_name` to steps that write output. With a managed identity, leave all three out. Keep the refresh credential separate from the run credential, as Microsoft recommends.

## Create a Target Group

Run the following in the job database `contoso-jobs-db`. Server names must include `.database.windows.net`. The maintenance page creates the same `ContosoDatabases` group and `ContosoStatisticsMaintenance` job. Run only one of the two scripts against a job database, or rename the objects.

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

`@membership_type` defaults to `Include`. Server and pool members are expanded at run time. Single database members are fixed. Because membership is refreshed on every run, a database created or dropped between runs is picked up or skipped without editing the group.

## Create a Statistics Maintenance Job

The step below calls `dbo.usp_UpdateModifiedStatistics`. Create that procedure in every target database first. Its code and the reasoning behind it are on [Index and Statistics Maintenance](/docs/sql-server/index-statistics-maintenance). The same page has a dry run index maintenance script that you can wrap in a procedure and call the same way.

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

The defaults are worth knowing before you change them.

| Parameter | Default | Note |
| --- | --- | --- |
| `@retry_attempts` | 10 | 10 retries means up to 11 attempts per target |
| `@initial_retry_interval_seconds` | 1 | First wait before a retry |
| `@maximum_retry_interval_seconds` | 120 | Upper limit for the wait |
| `@retry_interval_backoff_multiplier` | 2.0 | Each wait doubles |
| `@step_timeout_seconds` | 43200 | 12 hours. A step that runs longer ends as TimedOut. |
| `@max_parallelism` | Not set | Maximum number of databases per elastic pool that run the step at the same time, including pools inside a targeted server |

A new job starts disabled. Adding or changing a step creates a new job version. An execution that is already running keeps the version it started with.

## Schedule the Job

Schedules are set on the job, not on a separate schedule object. All times are UTC. Hong Kong is UTC+8. A run at two in the morning Hong Kong time is six in the evening UTC on the previous day.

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

- `@schedule_interval_type` accepts `Once`, `Minutes`, `Hours`, `Days`, `Weeks` and `Months`.
- Use a start time in the future. If a job is enabled with a start time in the past, the agent treats the missed runs as due and starts one at once.
- Before you enable a job that was disabled for a while, update `@schedule_start_time` for the same reason.
- To pause a job, set `@enabled = 0` with `jobs.sp_update_job`.

## Start, Monitor and Cancel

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

The `lifecycle` column shows the state of each row.

| Lifecycle | Meaning |
| --- | --- |
| Created | The execution is created and has not started |
| InProgress | The execution is running |
| WaitingForRetry | The last attempt failed and the step waits for the next retry |
| Succeeded | The execution finished successfully |
| SucceededWithSkipped | The execution finished, but some children were skipped |
| Failed | The execution failed and used up its retries |
| TimedOut | The execution exceeded the step timeout |
| Canceled | The execution was canceled |
| Skipped | Another execution of the same step was already running on the same target |
| WaitingForChildJobExecutions | The parent waits for its child executions to finish |

In the portal, open the agent. The **Overview** page lists recent job executions. A system cleanup job purges history older than 45 days. To remove newer history, run `jobs.sp_purge_jobhistory` with `@job_name` and `@oldest_date`.

## Capture Output to a Table

A step can write its result set to a table in another database. This job collects the age of the oldest statistics object in each target database.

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

- The agent creates the output table on the first run if it does not exist.
- If you create the table yourself, add a column `internal_execution_id uniqueidentifier` and a nonclustered index named `IX_<TableName>_Internal_Execution_ID` on it.
- `@output_type` accepts only `SqlDatabase`.
- Catalog views such as `sys.stats` show only the objects the identity has permission to see. The `SELECT` grant from the earlier script covers this report.

## Alerts in the Portal

1. Open the agent and select **Monitoring**, then **Alerts**, then **Create alert rule**.
2. Choose a signal. Microsoft Learn lists **Elastic Jobs Executions Failed**, **Elastic Jobs Executions Successful** and **Elastic Jobs Executions Timed Out**.
3. Set **Threshold value** to 0, so any failed or timed out execution fires the alert.
4. Select **Next: Actions** and create or choose an action group.
5. Select **Next: Details** and enter an **Alert rule name**.
6. Select **Review + create**.

The overview page on Microsoft Learn calls the failure metric "Failed Elastic jobs". The tutorial uses the names above. Pick the signal whose description mentions failed executions.

## Create and Scale the Agent with PowerShell

The Az.Sql module has cmdlets for the agent, target groups, jobs and steps. There is no `az sql elastic-job` command group in the Azure CLI. Use PowerShell, the REST API or the portal.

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

The cmdlet reference uses `-UserAssignedIdentityId`. The PowerShell tutorial on Microsoft Learn shows `-IdentityID` instead. Follow the cmdlet reference for your installed module version. Jobs can also be created with `New-AzSqlElasticJobTargetGroup`, `Add-AzSqlElasticJobTarget`, `New-AzSqlElasticJob`, `Add-AzSqlElasticJobStep` and `Start-AzSqlElasticJob`. The T-SQL above does the same work and is easier to keep in source control.

## Private Endpoints

The agent can reach targets through service-managed private endpoints. This works even when public network access on the target server is denied. It replaces firewall rules and the option that allows Azure services to reach the server.

1. Open the agent. Under **Security**, select **Private endpoints**.
2. Select **Add a server and create private endpoint**.
3. Choose the subscription and the target server, enter a **Private endpoint name**, then select **Create private endpoint**. The **Connection status** shows Pending.
4. Open the target server. Under **Security**, select **Networking**, then the **Private access** tab, and approve the request. The status changes to Approved.
5. Repeat for every target server and for the output server.

You need one private endpoint per server, not per database. The agent connection to the job database does not use these endpoints.

## Security

- Use a user-assigned managed identity. No passwords are stored, and nothing needs rotation.
- Grant the identity only what each step needs. Start with the schema grants above, not `db_owner`.
- The identity needs a user in `master` only on servers added as server or pool targets.
- Limit who can create and change jobs. Anyone who can add a step can run T-SQL as the agent identity on every target. Members of the `jobs_reader` role in the job database can read job metadata without changing it.
- Remember that server and pool targets expand at run time. A new database on a targeted server receives the job on the next run. Exclude databases that must not be touched.
- Do not update the `jobs` catalog tables directly. Use the stored procedures.

## Limits and Gotchas

- **Make every step idempotent.** A step that fails halfway is retried from the start. Use `IF NOT EXISTS` checks and scripts that are safe to run twice.
- **Tune retries per step.** The default of 10 retries suits short transient errors. For a long maintenance step, fewer retries with a longer interval avoid hammering a database that is already busy.
- **Set a realistic timeout.** The default is 12 hours. A shorter timeout keeps a stuck run from overlapping the next scheduled run. An overlapping run on the same target is skipped.
- **Limit parallelism in elastic pools.** All databases in a pool share its resources. Use `@max_parallelism` so that maintenance does not saturate the pool.
- **Mind the agent tier.** Targets above the tier limit queue and the run takes longer.
- **Serverless targets wake up.** A job connection resumes an auto-paused serverless database, and you pay for the compute while it runs.
- **Hyperscale is fine as a target.** It is not supported as the job database.
- **Plan for regional moves.** After a failover or a move to another region, the agent must be recreated and started in the new region. The job definitions move with the job database.
- **Filter audit noise.** The agent polls the job database constantly. If auditing is on for that server, filter out the application name `Microsoft Azure SQL Database elastic jobs` with `Set-AzSqlServerAudit -PredicateExpression`.
- **Think in UTC.** Convert local maintenance windows to UTC before you set `@schedule_start_time`.
- **Watch the job database.** If job operations slow down, check `sys.dm_db_resource_stats` in the job database and scale it up if CPU, data IO or log write is near 100 percent. See [Azure SQL Performance Tuning](/docs/cloud/azure/azure-sql-performance-tuning) for how to read those numbers.

## Checklist

| Check | Done when |
| --- | --- |
| Job database | A new, empty S1 or higher database on the agent server, not Hyperscale and not auto-pause serverless |
| Agent | Created on JA100 with a user-assigned managed identity |
| Entra admin | Set on every target server and on the output server |
| Target users | The identity has a user in each target database, and in `master` for server and pool targets |
| Grants | Least privilege grants tested with a dry run, no `db_owner` |
| Target group | Servers, pools and databases added, with the job and output databases excluded |
| Steps | Idempotent, with retries, timeout and `@max_parallelism` set on purpose |
| Schedule | Enabled with a future start time in UTC |
| Monitoring | An alert on failed and timed out executions sends to an action group |
| Network | Private endpoints approved on every target and output server, if public access is off |

## References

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
