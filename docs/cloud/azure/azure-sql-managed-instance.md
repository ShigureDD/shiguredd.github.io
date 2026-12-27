---
sidebar_position: 3.5
description: "Azure SQL Managed Instance in practice. Compatibility, comparison with Azure SQL Database and SQL Server on Azure VMs, networking, service tiers, provisioning with Azure CLI, Bicep and Terraform, Microsoft Entra authentication, migration, HA and DR, and cost tips."
author: ShigureDD
tags:
  - Azure
  - sql
  - database
  - Terraform
keywords:
  - azure sql managed instance
  - sql managed instance networking
  - managed instance link
  - log replay service
  - failover group
  - azurerm_mssql_managed_instance
last_update:
  date: 2026/12/24 GMT+8
  author: ShigureDD
---

# Azure SQL Managed Instance

Azure SQL Managed Instance (MI) is a PaaS deployment of the SQL Server database engine. Microsoft describes it as having near 100% compatibility with the latest SQL Server Enterprise Edition engine, while Azure handles patching, backups and high availability. It sits between [Azure SQL Database](/docs/cloud/azure/azure-sql) (database-scoped PaaS) and SQL Server on Azure Virtual Machines (IaaS, you manage the OS).

Choose MI when an existing application depends on instance-scoped features such as SQL Server Agent, cross-database queries, linked servers, CLR, Service Broker or Database Mail, and you do not want to run Windows VMs yourself. For SQL Server basics see [SQL Server overview](/docs/sql-server/overview).

You can confirm you are connected to MI with `SERVERPROPERTY('EngineEdition')`, which returns `8`:

```sql
SELECT SERVERPROPERTY('EngineEdition')  AS engine_edition,   -- 8 = Azure SQL Managed Instance
       SERVERPROPERTY('ProductVersion') AS product_version,
       @@VERSION                        AS version_text;
```

:::note
Nothing on this page was executed against Azure or a SQL Server instance. The commands and templates were checked against Microsoft Learn and the Terraform registry, and syntax checked locally where a parser was available.
:::

## Update policy and version compatibility

MI has an update policy that controls which engine features you get and where backups can go:

| Update policy | What it means |
| --- | --- |
| `SQLServer2022` | Engine features aligned with SQL Server 2022. Database backups can be restored to SQL Server 2022. |
| `SQLServer2025` | Engine features aligned with SQL Server 2025. Database backups can be restored to SQL Server 2025. |
| `AlwaysUpToDate` | Gets new engine features as soon as they ship. Backups can only be restored to another MI with the same policy. |

A backup taken on MI can never be restored to Azure SQL Database. Plan the policy before you rely on the Managed Instance link for failback to SQL Server.

## Managed Instance vs Azure SQL Database vs SQL Server on Azure VM

| Feature | Azure SQL Managed Instance | Azure SQL Database | SQL Server on Azure VM |
| --- | --- | --- | --- |
| Service model | PaaS, instance scope | PaaS, database scope | IaaS, full OS and instance control |
| SQL Server Agent | Yes, always running, settings read only | No, use elastic jobs | Yes |
| Cross-database queries (three-part names) | Yes, within the instance | No, use elastic query | Yes |
| Cross-database transactions | Yes, within the instance | No | Yes |
| Linked servers | Yes, to SQL Server, MI, SQL Database and Synapse SQL only | No | Yes, any OLE DB provider |
| CLR | Yes, `CREATE ASSEMBLY` from binary, no file system access | No | Yes |
| Service Broker | Yes | No | Yes |
| Database Mail | Yes | No | Yes |
| FILESTREAM and FileTable | No | No | Yes |
| Transactional replication roles | Publisher, distributor, push and pull subscriber | Push subscriber only | All roles |
| Merge and peer-to-peer replication | No | No | Yes |
| Restore native `.bak` | Yes, `FROM URL` only | No, automated backups only | Yes |
| Instance-scoped features (logins, server roles, server audit, collation, time zone) | Yes, time zone fixed at creation | Partly, logical server only | Yes |
| Max storage | Up to 16 TB (General Purpose), 32 TB (Next-gen General Purpose), 16 TB (Business Critical, premium-series in select regions) | Up to 4 TB (General Purpose, Business Critical), 128 TB (Hyperscale) | Depends on VM size and attached disks |

Sources: [Features comparison](https://learn.microsoft.com/en-us/azure/azure-sql/database/features-comparison), [T-SQL differences between SQL Server and Azure SQL Managed Instance](https://learn.microsoft.com/en-us/azure/azure-sql/managed-instance/transact-sql-tsql-differences-sql-server), [Resource limits](https://learn.microsoft.com/en-us/azure/azure-sql/managed-instance/resource-limits) and [SQL Server on Azure VMs overview](https://learn.microsoft.com/en-us/azure/azure-sql/virtual-machines/windows/sql-server-on-azure-vm-iaas-what-is-overview).

## Networking

MI always lives inside your virtual network. This is the part that takes the most planning, because the subnet range cannot be changed while resources are deployed in it.

```mermaid
flowchart LR
    app["App in same or peered VNet"] -->|"1433 redirect or proxy"| local["VNet-local endpoint"]
    pe["Private endpoint in another VNet"] -->|"1433 proxy"| mi["SQL Managed Instance"]
    internet["Client on the internet"] -->|"3342 proxy"| pub["Public endpoint (optional)"]
    local --> mi
    pub --> mi
    subgraph subnet["Dedicated subnet delegated to Microsoft.Sql/managedInstances"]
        mi
    end
    nsg["NSG"] -.-> subnet
    rt["Route table"] -.-> subnet
```

### Subnet requirements

- A dedicated subnet delegated to `Microsoft.Sql/managedInstances`. Other resources cannot share it.
- A network security group (NSG) and a route table must be associated with the subnet. Service-aided subnet configuration adds the rules and routes it needs, with names prefixed `Microsoft.Sql-managedInstances_UseOnly_mi-`. Do not delete them.
- Minimum size is `/27`. Microsoft gives the formula `5 + (GP instances * 4) + (BC instances * 10) + (zone-redundant BC instances * 2) + (virtual machine groups * 8)` addresses, then round up to the next CIDR size. Example: 3 General Purpose instances, 2 Business Critical instances and 1 virtual machine group need 45 addresses, so use `/26`. Leave headroom for scaling, because scaling temporarily needs extra addresses.
- Not supported on the subnet: NAT gateway, IPv6, virtual network encryption, and ExpressRoute Microsoft peering to reach MI.

### Endpoints and ports

| Endpoint | Host name format | Port | Connection type |
| --- | --- | --- | --- |
| VNet-local | `<mi-name>.<dns-zone>.database.windows.net` | 1433 | Redirect (default) or proxy |
| Public (optional, off by default) | `<mi-name>.public.<dns-zone>.database.windows.net` | 3342 | Always proxy |
| Private endpoint | Private DNS name for the instance | 1433 | Always proxy |

- Redirect became the default connection type in October 2025. The client is redirected to the node that hosts the database, which gives better latency and throughput. Allow inbound and outbound TCP 1433 for the whole MI subnet range, and use a driver that supports TDS 7.4 or later. `proxyOverride=Default` is deprecated and now acts as an alias for redirect. Instances created before October 2025 with `Default` were converted to proxy, so check the setting on existing instances.
- The public endpoint is for client data traffic only. Open 3342 in the NSG only from known source ranges.
- Private endpoints let clients in another VNet or tenant reach MI without peering the whole network. The target sub-resource type is `managedInstance`.
- Older quickstarts still open ports 11000-11999 for MI. Current Microsoft Learn guidance does not list that range for MI client redirect. It is required between the subnets of the two instances in a failover group, together with port 5022, inbound and outbound. (Azure SQL Database redirect, by contrast, does use 11000-11999 from inside Azure.)

## Service tiers and hardware

| Tier | Storage model | Max storage | Notes |
| --- | --- | --- | --- |
| General Purpose | Remote storage (Azure Blob) | 16 TB | Storage latency about 5-10 ms. Up to 100 databases per instance. |
| Next-gen General Purpose | Remote storage on Elastic SAN | 32 TB | Up to 500 databases. 3 free IOPS per GB of reserved storage, extra IOPS can be bought. Enable with `--gpv2 true` or `general_purpose_v2_enabled`. |
| Business Critical | Local SSD, Always On availability group with 3 secondary replicas | 16 TB on premium-series in select regions, otherwise 5.5 TB (4 TB on standard-series) | One secondary is available as a free read-only replica. Roughly 2.7 times the price of General Purpose. |

Hardware options:

| Hardware | Memory per vCore | vCores |
| --- | --- | --- |
| Standard-series (Gen5) | 5.1 GB | 4 to 80 |
| Premium-series | 7 GB (up to 80 vCores, max 560 GB) | 4 to 128 |
| Premium-series memory optimized | 13.6 GB (up to 64 vCores, max 870.4 GB) | 4 to 128 |

Storage is reserved in 32 GB increments. Check the [resource limits](https://learn.microsoft.com/en-us/azure/azure-sql/managed-instance/resource-limits) page before sizing, because limits differ by tier, hardware and region.

## Licensing

- **License included** (`LicenseIncluded`): the SQL Server license is in the vCore price.
- **Azure Hybrid Benefit** (`BasePrice`): bring SQL Server licenses with Software Assurance or a subscription and pay only the base compute price. Microsoft quotes savings of up to about 30% or more on MI.
- **License-free DR replica**: a passive secondary in a failover group used only for DR does not need a SQL Server license. In Terraform this is `hybrid_secondary_usage = "Passive"`.

## Instance pools

An instance pool is pre-provisioned compute that you split into several smaller instances. Instances inside a pool deploy in minutes, and 2-vCore instances are only available inside a pool. Pools support General Purpose only (standard-series or premium-series). Next-gen General Purpose and Business Critical are not available in pools.

## Stop and start

You can stop a General Purpose instance when it is idle, for example in dev and test. A stopped instance is billed only for data and backup storage, not for vCores or license. Billing is per started hour. Stop and start is not available for instances in a pool, and it is not a restart for troubleshooting.

```bash
az sql mi stop --mi "$MI_NAME" -g "$RG"
az sql mi start --mi "$MI_NAME" -g "$RG"
```

A weekly schedule can be set with Azure PowerShell. The time zone below is the Windows ID used for Hong Kong.

```powershell
$RgName    = "rg-sqlmi-demo"
$SqlMIName = "sqlmi-contoso-demo"

$schedule = [System.Collections.ArrayList]::new()
foreach ($day in "Monday", "Tuesday", "Wednesday", "Thursday", "Friday") {
    $item = New-AzSqlInstanceScheduleItem -StartDay $day -StopDay $day -StartTime "08:00" -StopTime "20:00"
    [void]$schedule.Add($item)
}

New-AzSqlInstanceStartStopSchedule -InstanceName $SqlMIName -ResourceGroupName $RgName `
    -TimeZone "China Standard Time" -ScheduleList $schedule
```

## Provisioning time

Management operations run asynchronously and take much longer than for Azure SQL Database. Microsoft's published durations for General Purpose:

| Operation | Typical duration |
| --- | --- |
| New instance | 95% finish within 30 minutes |
| New zone-redundant instance | About 4 hours |
| New instance pool | 30 minutes |
| New instance inside an existing pool | Under 10 minutes |
| Scale storage | 99% finish within 5 minutes |
| Scale vCores | About 60 minutes |
| Change to Business Critical | About 60 minutes plus database seeding |
| Change hardware or maintenance window | About 60 minutes |
| License type or Entra admin change | Up to 1 minute |

Other operations in the same subnet can delay a deployment, so avoid running many changes in parallel. Set Terraform timeouts high; the provider defaults to 24 hours for create, update and delete.

## Provision with Azure CLI

The subnet must already exist with the delegation, NSG and route table. The admin password is read from an environment variable that you load from a secret store.

```bash
# Placeholders only. Review before running against your own subscription.
export SUBSCRIPTION_ID="00000000-0000-0000-0000-000000000000"
export RG="rg-sqlmi-demo"
export LOCATION="southeastasia"
export MI_NAME="sqlmi-contoso-demo"
export SUBNET_ID="/subscriptions/${SUBSCRIPTION_ID}/resourceGroups/${RG}/providers/Microsoft.Network/virtualNetworks/vnet-sqlmi/subnets/snet-sqlmi"
: "${SQLMI_ADMIN_PASSWORD:?Load SQLMI_ADMIN_PASSWORD from your secret store first}"

az account set --subscription "$SUBSCRIPTION_ID"

az sql mi create \
  --resource-group "$RG" \
  --name "$MI_NAME" \
  --location "$LOCATION" \
  --subnet "$SUBNET_ID" \
  --admin-user "sqlmiadmin" \
  --admin-password "$SQLMI_ADMIN_PASSWORD" \
  --edition GeneralPurpose \
  --family Gen5 \
  --capacity 4 \
  --storage 256GB \
  --license-type BasePrice \
  --database-format SQLServer2022 \
  --proxy-override Redirect \
  --minimal-tls-version 1.2 \
  --timezone-id "China Standard Time" \
  --assign-identity
```

The time zone can only be set at creation. Changing it later means a new instance and a restore.

## Provision with Bicep

This follows the Microsoft Bicep quickstart. The quickstart template also creates the VNet, NSG and route table; here the subnet ID is passed in. Deploying needs the SQL Managed Instance Contributor role at subscription scope, or only `Microsoft.Sql/managedInstances/write` at subscription scope if the subnet is already delegated.

```bicep
@description('Name of the SQL Managed Instance')
param managedInstanceName string = 'sqlmi-contoso-demo'

@description('Region, for example southeastasia or eastasia')
param location string = 'southeastasia'

@description('Resource ID of the subnet delegated to Microsoft.Sql/managedInstances')
param subnetId string

param administratorLogin string = 'sqlmiadmin'

@secure()
param administratorLoginPassword string

@allowed([
  'GP_Gen5'
  'BC_Gen5'
])
param skuName string = 'GP_Gen5'

param vCores int = 4

@description('Multiple of 32')
param storageSizeInGB int = 256

@allowed([
  'BasePrice'
  'LicenseIncluded'
])
param licenseType string = 'BasePrice'

resource managedInstance 'Microsoft.Sql/managedInstances@2021-11-01-preview' = {
  name: managedInstanceName
  location: location
  sku: {
    name: skuName
  }
  properties: {
    administratorLogin: administratorLogin
    administratorLoginPassword: administratorLoginPassword
    subnetId: subnetId
    storageSizeInGB: storageSizeInGB
    vCores: vCores
    licenseType: licenseType
  }
}
```

The quickstart pins API version `2021-11-01-preview`. Check the [Microsoft.Sql/managedInstances template reference](https://learn.microsoft.com/en-us/azure/templates/microsoft.sql/managedinstances) for newer versions and properties such as `zoneRedundant` and `proxyOverride` before you pin one.

## Provision with Terraform

`azurerm_mssql_managed_instance` needs the subnet delegation, NSG association and route table association to exist first, hence the `depends_on`. Pass the password through `TF_VAR_sqlmi_admin_password`. It is still stored in plain text in the Terraform state, so protect the state backend.

```hcl
variable "sqlmi_admin_password" {
  type      = string
  sensitive = true
}

resource "azurerm_resource_group" "example" {
  name     = "rg-sqlmi-demo"
  location = "southeastasia"
}

resource "azurerm_virtual_network" "example" {
  name                = "vnet-sqlmi"
  resource_group_name = azurerm_resource_group.example.name
  location            = azurerm_resource_group.example.location
  address_space       = ["10.0.0.0/16"]
}

resource "azurerm_subnet" "sqlmi" {
  name                 = "snet-sqlmi"
  resource_group_name  = azurerm_resource_group.example.name
  virtual_network_name = azurerm_virtual_network.example.name
  address_prefixes     = ["10.0.0.0/26"]

  delegation {
    name = "managedinstancedelegation"

    service_delegation {
      name = "Microsoft.Sql/managedInstances"
      actions = [
        "Microsoft.Network/virtualNetworks/subnets/join/action",
        "Microsoft.Network/virtualNetworks/subnets/prepareNetworkPolicies/action",
        "Microsoft.Network/virtualNetworks/subnets/unprepareNetworkPolicies/action",
      ]
    }
  }
}

resource "azurerm_network_security_group" "sqlmi" {
  name                = "nsg-sqlmi"
  location            = azurerm_resource_group.example.location
  resource_group_name = azurerm_resource_group.example.name
}

resource "azurerm_subnet_network_security_group_association" "sqlmi" {
  subnet_id                 = azurerm_subnet.sqlmi.id
  network_security_group_id = azurerm_network_security_group.sqlmi.id
}

resource "azurerm_route_table" "sqlmi" {
  name                          = "rt-sqlmi"
  location                      = azurerm_resource_group.example.location
  resource_group_name           = azurerm_resource_group.example.name
  bgp_route_propagation_enabled = true
}

resource "azurerm_subnet_route_table_association" "sqlmi" {
  subnet_id      = azurerm_subnet.sqlmi.id
  route_table_id = azurerm_route_table.sqlmi.id
}

resource "azurerm_mssql_managed_instance" "example" {
  name                = "sqlmi-contoso-demo"
  resource_group_name = azurerm_resource_group.example.name
  location            = azurerm_resource_group.example.location

  license_type       = "BasePrice"
  sku_name           = "GP_Gen5"
  storage_size_in_gb = 256
  subnet_id          = azurerm_subnet.sqlmi.id
  vcores             = 4

  administrator_login            = "sqlmiadmin"
  administrator_login_password   = var.sqlmi_admin_password
  database_format                = "SQLServer2022"
  proxy_override                 = "Redirect"
  minimum_tls_version            = "1.2"
  public_data_endpoint_enabled   = false
  maintenance_configuration_name = "SQL_Default"
  timezone_id                    = "China Standard Time"

  azure_active_directory_administrator {
    login_username                      = "sqlmi-admins"
    object_id                           = "00000000-0000-0000-0000-000000000000"
    principal_type                      = "Group"
    azuread_authentication_only_enabled = false
  }

  identity {
    type = "SystemAssigned"
  }

  depends_on = [
    azurerm_subnet_network_security_group_association.sqlmi,
    azurerm_subnet_route_table_association.sqlmi,
  ]
}
```

Other useful arguments: `general_purpose_v2_enabled` (Next-gen General Purpose), `storage_iops` (Next-gen only), `zone_redundant_enabled`, `storage_account_type` for backup redundancy (default `GRS`), `dns_zone_partner_id` (needed before creating a failover group) and `hybrid_secondary_usage`.

:::note
The azurerm provider documentation says `zone_redundant_enabled` cannot be combined with `general_purpose_v2_enabled`, while Microsoft Learn says zone redundancy for Next-gen General Purpose is generally available. The provider may lag behind the service. Test in a sandbox subscription before relying on it (unverified with a real deployment).
:::

## Microsoft Entra authentication

- Set a Microsoft Entra admin on the instance (a group is easier to manage than a single user).
- The instance identity needs the Directory Readers role or the equivalent Microsoft Graph permissions to resolve Entra principals.
- **Microsoft Entra-only authentication** disables SQL authentication for the whole instance. Enable it at creation with `--enable-ad-only-auth`, or with `azuread_authentication_only_enabled = true` in Terraform.
- The T-SQL differences page says some cross-instance features, for example replication, do not support Entra logins. Test the feature before going Entra-only.

```bash
# Set or change the Microsoft Entra admin on an existing instance
az sql mi ad-admin create \
  --resource-group "$RG" \
  --mi "$MI_NAME" \
  --display-name "sqlmi-admins" \
  --object-id "00000000-0000-0000-0000-000000000000"
```

MI supports server-level Entra logins, which Azure SQL Database does not:

```sql
-- Run in master while connected as the Microsoft Entra admin
CREATE LOGIN [sqlmi-dba@contoso.com] FROM EXTERNAL PROVIDER;
ALTER SERVER ROLE sysadmin ADD MEMBER [sqlmi-dba@contoso.com];

-- Application identity, for example a managed identity named app-orders-api
CREATE LOGIN [app-orders-api] FROM EXTERNAL PROVIDER;
GO

USE [SalesDb];
GO
CREATE USER [app-orders-api] FROM LOGIN [app-orders-api];
ALTER ROLE db_datareader ADD MEMBER [app-orders-api];
ALTER ROLE db_datawriter ADD MEMBER [app-orders-api];
```

## Migration paths

| Method | Online or offline | When to use |
| --- | --- | --- |
| Managed Instance link | Online | Distributed availability group from SQL Server 2016 or later. The only true online path to Business Critical. Two-way DR and failback need SQL Server 2022 or 2025 with a matching update policy. |
| Log Replay Service (LRS) | Online (log shipping style) | You copy full, differential and log backups to Azure Blob Storage, LRS restores them. Autocomplete or continuous mode. |
| Azure Database Migration Service | Online or offline | Managed migration with Azure portal or CLI tooling. |
| Native backup and restore from URL | Offline | Simplest path. Backups from SQL Server 2005 or later can be restored. |
| Transactional replication | Online | MI as subscriber of SQL Server 2017 or later. |

Native restore from Azure Blob Storage:

```sql
-- Credential name is the container URL, SECRET is a SAS token for that container
CREATE CREDENTIAL [https://contosobackups.blob.core.windows.net/sqlbackups]
WITH IDENTITY = 'SHARED ACCESS SIGNATURE',
     SECRET = '<sas-token>';

RESTORE FILELISTONLY
FROM URL = 'https://contosobackups.blob.core.windows.net/sqlbackups/SalesDb_full.bak';

-- No WITH MOVE: SQL Managed Instance places the data and log files itself
RESTORE DATABASE [SalesDb]
FROM URL = 'https://contosobackups.blob.core.windows.net/sqlbackups/SalesDb_full.bak';
```

Gotchas:

- `RESTORE ... FROM DISK` is not supported. Only `FROM URL`.
- Take backups `WITH CHECKSUM`; LRS recommends it.
- Business Critical has extra LRS limitations. Read the LRS page first.
- After migration, compare row counts and checksums between source and target. See [Data reconciliation](/docs/sql-server/data-reconciliation).

## High availability and disaster recovery

- **Built-in HA**: General Purpose uses the remote storage model (compute fails over to a new node, data stays in remote storage). Business Critical uses the local storage model with an Always On availability group. Failover unavailability is up to about 2 minutes for General Purpose and up to about 20 seconds for Business Critical.
- **Zone redundancy**: available for General Purpose, Next-gen General Purpose and Business Critical in supported regions. Next-gen needs Elastic SAN zone-redundant storage in the region.
- **Backups**: full weekly, differential every 12 to 24 hours, log about every 10 minutes. Point-in-time restore up to 35 days, long-term retention up to 10 years.
- **Failover groups**: one per instance, covering all user databases. The secondary must be in a different region and created with `dns_zone_partner_id` so both share a DNS zone. Clients use listeners `<fog-name>.<zone_id>.database.windows.net` (read-write) and `<fog-name>.secondary.<zone_id>.database.windows.net` (read-only). Open ports 5022 and 11000-11999 between the two subnets, and prefer global VNet peering. `master` and `msdb` are not replicated, so script logins, Agent jobs and Database Mail on both sides. Microsoft recommends the customer-managed failover policy.

## Maintenance window

By default Azure blocks the most impactful updates from 8 AM to 5 PM local time of the region. You can choose a weekday window (Monday to Thursday, 10 PM to 6 AM) or a weekend window (Friday to Sunday, 10 PM to 6 AM). It is free. Changing the window is itself a long-running operation (about 60 minutes for General Purpose). In Terraform set `maintenance_configuration_name` to a region-specific value that follows the `SQL_{Location}_MI_{Size}` pattern from the provider docs (for example `SQL_EastAsia_MI_1`), or keep `SQL_Default`.

## Monitoring

- Azure Monitor platform metrics (CPU, storage used, IOPS) and resource logs sent to Log Analytics.
- Query Store and DMVs work as on SQL Server.
- Extended Events are supported on MI, with some differences from SQL Server. See [SQL Server Profiler, Extended Events and Query Store](/docs/sql-server/sql-profiler).
- Database watcher (preview) gives in-depth current and historical monitoring across your Azure SQL estate.
- For resource limits, Azure-specific waits and automatic tuning, see [Azure SQL Performance Tuning](/docs/cloud/azure/azure-sql-performance-tuning).

## SQL Agent jobs

SQL Server Agent is always on in MI. You cannot stop it, its properties are read only, and `sp_set_agent_properties` is not supported. Supported job step types are T-SQL, replication (log reader, snapshot, distribution) and SSIS. Command shell, merge and queue reader steps are not supported.

Job email notifications need a Database Mail profile named exactly `AzureManagedInstance_dbmail_profile`:

```sql
EXEC sp_configure 'show advanced options', 1;
RECONFIGURE;
EXEC sp_configure 'Database Mail XPs', 1;
RECONFIGURE;
GO

EXEC msdb.dbo.sysmail_add_profile_sp
    @profile_name = N'AzureManagedInstance_dbmail_profile',
    @description  = N'Profile used by SQL Agent notifications';

-- Prefer port 587. Load the SMTP password from a secret store when scripting.
EXEC msdb.dbo.sysmail_add_account_sp
    @account_name    = N'sqlmi-alerts',
    @email_address   = N'sqlmi-alerts@contoso.com',
    @mailserver_name = N'smtp.contoso.com',
    @port            = 587,
    @enable_ssl      = 1,
    @username        = N'sqlmi-alerts@contoso.com',
    @password        = N'<smtp-password>';

EXEC msdb.dbo.sysmail_add_profileaccount_sp
    @profile_name    = N'AzureManagedInstance_dbmail_profile',
    @account_name    = N'sqlmi-alerts',
    @sequence_number = 1;
GO

USE msdb;
GO
EXEC dbo.sp_add_job @job_name = N'Nightly index maintenance';
EXEC dbo.sp_add_jobstep
    @job_name      = N'Nightly index maintenance',
    @step_name     = N'Reorganize Orders indexes',
    @subsystem     = N'TSQL',
    @database_name = N'SalesDb',
    @command       = N'ALTER INDEX ALL ON dbo.Orders REORGANIZE;';
EXEC dbo.sp_add_schedule
    @schedule_name     = N'Daily 0200',
    @freq_type         = 4,
    @freq_interval     = 1,
    @active_start_time = 20000;
EXEC dbo.sp_attach_schedule
    @job_name      = N'Nightly index maintenance',
    @schedule_name = N'Daily 0200';
EXEC dbo.sp_add_jobserver @job_name = N'Nightly index maintenance';
```

Schedules run in the instance time zone chosen at creation. Agent jobs live in `msdb`, which a failover group does not replicate.

## Replication

MI can be a publisher, distributor, and push or pull subscriber for transactional and snapshot replication. Merge and peer-to-peer replication are not supported. A pull subscription is not supported when the distributor is MI and the subscriber is not. Microsoft Learn is inconsistent on Microsoft Entra support for replication. The T-SQL differences page says replication does not support Entra logins across instances, while the transactional replication page recommends Entra managed identity authentication between Azure SQL participants. Test before going Entra-only. See [SQL Server replication](/docs/sql-server/replication) for the replication types and [Replication conflicts](/docs/sql-server/replication-conflicts) for conflict handling.

## Cost tips

- Use Azure Hybrid Benefit (`BasePrice`) if you own SQL Server licenses with Software Assurance.
- Mark DR secondaries as passive (`hybrid_secondary_usage = "Passive"`) so you do not pay the license on them.
- Stop General Purpose dev and test instances outside working hours.
- Use instance pools for many small instances; 2-vCore instances exist only in pools.
- Consider Azure reservations for steady production workloads.
- Start on General Purpose. Move to Business Critical only for latency, In-Memory OLTP or the free read replica, since it costs about 2.7 times as much.
- Try the free offer for evaluation: 720 vCore hours every month for the first 12 months, 64 GB of storage, and up to 100 databases on General Purpose or 500 on Next-gen General Purpose (`--pricing-model Freemium`). By default the free instance is on from 9 AM to 5 PM, Monday to Friday, in its configured time zone.

## Unverified notes

- Whether stop and start supports Next-gen General Purpose. Microsoft Learn only says "General Purpose service tier".
- Combining `zone_redundant_enabled` with `general_purpose_v2_enabled` in Terraform (provider docs and Microsoft Learn disagree).
- Maximum storage for SQL Server on Azure VMs depends on VM size and disk count; no single number is given here.
- The Bicep template was not compiled (no Bicep CLI available), and no command on this page was run against Azure.

## References

- [What is Azure SQL Managed Instance?](https://learn.microsoft.com/en-us/azure/azure-sql/managed-instance/sql-managed-instance-paas-overview)
- [Features comparison: Azure SQL Database and Azure SQL Managed Instance](https://learn.microsoft.com/en-us/azure/azure-sql/database/features-comparison)
- [T-SQL differences between SQL Server and Azure SQL Managed Instance](https://learn.microsoft.com/en-us/azure/azure-sql/managed-instance/transact-sql-tsql-differences-sql-server)
- [Connectivity architecture for Azure SQL Managed Instance](https://learn.microsoft.com/en-us/azure/azure-sql/managed-instance/connectivity-architecture-overview)
- [Determine required subnet size and range for Azure SQL Managed Instance](https://learn.microsoft.com/en-us/azure/azure-sql/managed-instance/vnet-subnet-determine-size)
- [Connection types for Azure SQL Managed Instance](https://learn.microsoft.com/en-us/azure/azure-sql/managed-instance/connection-types-overview)
- [Public endpoint in Azure SQL Managed Instance](https://learn.microsoft.com/en-us/azure/azure-sql/managed-instance/public-endpoint-overview)
- [Azure Private Link for Azure SQL Managed Instance](https://learn.microsoft.com/en-us/azure/azure-sql/managed-instance/private-endpoint-overview)
- [vCore purchasing model for Azure SQL Managed Instance](https://learn.microsoft.com/en-us/azure/azure-sql/managed-instance/service-tiers-managed-instance-vcore)
- [Resource limits for Azure SQL Managed Instance](https://learn.microsoft.com/en-us/azure/azure-sql/managed-instance/resource-limits)
- [What is an Azure SQL Managed Instance pool?](https://learn.microsoft.com/en-us/azure/azure-sql/managed-instance/instance-pools-overview)
- [Stop and start an instance of Azure SQL Managed Instance](https://learn.microsoft.com/en-us/azure/azure-sql/managed-instance/instance-stop-start-how-to)
- [Duration of management operations for Azure SQL Managed Instance](https://learn.microsoft.com/en-us/azure/azure-sql/managed-instance/management-operations-duration)
- [Azure Hybrid Benefit for Azure SQL](https://learn.microsoft.com/en-us/azure/azure-sql/azure-hybrid-benefit)
- [az sql mi (Azure CLI)](https://learn.microsoft.com/en-us/cli/azure/sql/mi)
- [Quickstart: Create Azure SQL Managed Instance by using Bicep](https://learn.microsoft.com/en-us/azure/azure-sql/managed-instance/create-bicep-quickstart)
- [Microsoft.Sql managedInstances template reference](https://learn.microsoft.com/en-us/azure/templates/microsoft.sql/managedinstances)
- [azurerm_mssql_managed_instance (Terraform Registry)](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/mssql_managed_instance)
- [Microsoft Entra-only authentication with Azure SQL](https://learn.microsoft.com/en-us/azure/azure-sql/database/authentication-azure-ad-only-authentication)
- [Configure and manage Microsoft Entra authentication with Azure SQL](https://learn.microsoft.com/en-us/azure/azure-sql/database/authentication-aad-configure)
- [Overview of the Managed Instance link feature](https://learn.microsoft.com/en-us/azure/azure-sql/managed-instance/managed-instance-link-feature-overview)
- [Migrate databases from SQL Server by using Log Replay Service](https://learn.microsoft.com/en-us/azure/azure-sql/managed-instance/log-replay-service-overview)
- [What is Azure Database Migration Service?](https://learn.microsoft.com/en-us/azure/dms/dms-overview)
- [Free Azure SQL Managed Instance offer](https://learn.microsoft.com/en-us/azure/azure-sql/managed-instance/free-offer)
- [High availability and Azure SQL Managed Instance](https://learn.microsoft.com/en-us/azure/azure-sql/managed-instance/high-availability-sla-local-zone-redundancy)
- [Automated backups in Azure SQL Managed Instance](https://learn.microsoft.com/en-us/azure/azure-sql/managed-instance/automated-backups-overview)
- [Failover groups overview for Azure SQL Managed Instance](https://learn.microsoft.com/en-us/azure/azure-sql/managed-instance/failover-group-sql-mi)
- [Configure a failover group for Azure SQL Managed Instance](https://learn.microsoft.com/en-us/azure/azure-sql/managed-instance/auto-failover-group-configure-sql-mi)
- [Maintenance window in Azure SQL](https://learn.microsoft.com/en-us/azure/azure-sql/database/maintenance-window)
- [Monitor Azure SQL Managed Instance with Azure Monitor](https://learn.microsoft.com/en-us/azure/azure-sql/managed-instance/monitoring-sql-managed-instance-azure-monitor)
- [Automate management tasks in Azure SQL Managed Instance by using SQL Agent jobs](https://learn.microsoft.com/en-us/azure/azure-sql/managed-instance/job-automation-managed-instance)
- [Transactional replication with Azure SQL Managed Instance](https://learn.microsoft.com/en-us/azure/azure-sql/managed-instance/replication-transactional-overview)
- [Azure SQL Managed Instance frequently asked questions](https://learn.microsoft.com/en-us/azure/azure-sql/managed-instance/frequently-asked-questions-faq)
