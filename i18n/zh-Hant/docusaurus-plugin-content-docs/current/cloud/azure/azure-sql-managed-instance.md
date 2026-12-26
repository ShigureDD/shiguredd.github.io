---
sidebar_position: 3.5
description: "Azure SQL Managed Instance 實戰筆記。涵蓋相容性、與 Azure SQL Database 及 Azure VM 上 SQL Server 的比較、網絡、服務層、以 Azure CLI、Bicep 及 Terraform 佈建、Microsoft Entra 驗證、遷移、HA 與 DR，以及成本建議。"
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

Azure SQL Managed Instance（MI）是以 PaaS 形式提供的 SQL Server 資料庫引擎。Microsoft 形容它與最新版 SQL Server Enterprise Edition 引擎有接近 100% 的相容性，而修補、備份及高可用性則由 Azure 負責。它介乎 [Azure SQL Database](/docs/cloud/azure/azure-sql)（資料庫範圍的 PaaS）與 Azure Virtual Machines 上的 SQL Server（IaaS，作業系統由你自行管理）之間。

當現有應用程式依賴執行個體範圍的功能，例如 SQL Server Agent、跨資料庫查詢、linked servers、CLR、Service Broker 或 Database Mail，而你又不想自行管理 Windows VM，就應選擇 MI。SQL Server 基礎知識請參閱 [SQL Server overview](/docs/sql-server/overview)。

可用 `SERVERPROPERTY('EngineEdition')` 確認目前連線的是 MI，傳回值為 `8`：

```sql
SELECT SERVERPROPERTY('EngineEdition')  AS engine_edition,   -- 8 = Azure SQL Managed Instance
       SERVERPROPERTY('ProductVersion') AS product_version,
       @@VERSION                        AS version_text;
```

:::note
本頁所有內容均未曾在 Azure 或 SQL Server 執行個體上實際執行。指令及範本已對照 Microsoft Learn 與 Terraform registry 核對，並在有可用解析器時於本機做過語法檢查。
:::

## 更新原則與版本相容性

MI 的更新原則（update policy）決定可用的引擎功能，以及備份可以還原到哪裏：

| 更新原則 | 意思 |
| --- | --- |
| `SQLServer2022` | 引擎功能與 SQL Server 2022 對齊。資料庫備份可還原至 SQL Server 2022。 |
| `SQLServer2025` | 引擎功能與 SQL Server 2025 對齊。資料庫備份可還原至 SQL Server 2025。 |
| `AlwaysUpToDate` | 新引擎功能推出後即可使用。備份只能還原至採用相同原則的另一個 MI。 |

MI 的備份永遠無法還原至 Azure SQL Database。如打算依賴 Managed Instance link 容錯回復（failback）至 SQL Server，請先規劃好更新原則。

## Managed Instance、Azure SQL Database 與 Azure VM 上 SQL Server 的比較

| 功能 | Azure SQL Managed Instance | Azure SQL Database | Azure VM 上的 SQL Server |
| --- | --- | --- | --- |
| 服務模式 | PaaS，執行個體範圍 | PaaS，資料庫範圍 | IaaS，完整控制作業系統及執行個體 |
| SQL Server Agent | 有，永遠運行，設定為唯讀 | 沒有，改用 elastic jobs | 有 |
| 跨資料庫查詢（三段式名稱） | 有，限同一執行個體內 | 沒有，改用 elastic query | 有 |
| 跨資料庫交易 | 有，限同一執行個體內 | 沒有 | 有 |
| Linked servers | 有，只限 SQL Server、MI、SQL Database 及 Synapse SQL | 沒有 | 有，任何 OLE DB provider |
| CLR | 有，以二進位 `CREATE ASSEMBLY`，不可存取檔案系統 | 沒有 | 有 |
| Service Broker | 有 | 沒有 | 有 |
| Database Mail | 有 | 沒有 | 有 |
| FILESTREAM 及 FileTable | 沒有 | 沒有 | 有 |
| Transactional replication 角色 | Publisher、distributor、push 及 pull subscriber | 只可作 push subscriber | 所有角色 |
| Merge 及 peer-to-peer replication | 沒有 | 沒有 | 有 |
| 還原原生 `.bak` | 可以，只限 `FROM URL` | 不可以，只能用自動備份 | 可以 |
| 執行個體範圍功能（logins、server roles、server audit、collation、時區） | 有，時區於建立時固定 | 部分，只有邏輯伺服器層級 | 有 |
| 最大儲存空間 | 最多 16 TB（General Purpose）、32 TB（Next-gen General Purpose）、16 TB（Business Critical，指定區域的 premium-series） | 最多 4 TB（General Purpose、Business Critical）、128 TB（Hyperscale） | 視乎 VM 大小及掛載的磁碟 |

資料來源：[Features comparison](https://learn.microsoft.com/en-us/azure/azure-sql/database/features-comparison)、[T-SQL differences between SQL Server and Azure SQL Managed Instance](https://learn.microsoft.com/en-us/azure/azure-sql/managed-instance/transact-sql-tsql-differences-sql-server)、[Resource limits](https://learn.microsoft.com/en-us/azure/azure-sql/managed-instance/resource-limits) 及 [SQL Server on Azure VMs overview](https://learn.microsoft.com/en-us/azure/azure-sql/virtual-machines/windows/sql-server-on-azure-vm-iaas-what-is-overview)。

## 網絡

MI 一定部署在你的虛擬網絡內。這是最需要規劃的部分，因為子網絡內仍有資源時，子網絡的位址範圍無法更改。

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

### 子網絡要求

- 一個委派（delegation）給 `Microsoft.Sql/managedInstances` 的專用子網絡，不可與其他資源共用。
- 子網絡必須關聯一個網絡安全性群組（NSG）及一個路由表。Service-aided subnet configuration 會加入所需的規則及路由，名稱以 `Microsoft.Sql-managedInstances_UseOnly_mi-` 開頭，切勿刪除。
- 最小為 `/27`。Microsoft 提供的公式是 `5 + (GP instances * 4) + (BC instances * 10) + (zone-redundant BC instances * 2) + (virtual machine groups * 8)` 個位址，再向上取整至下一個 CIDR 大小。例如 3 個 General Purpose 執行個體、2 個 Business Critical 執行個體及 1 個虛擬機器群組需要 45 個位址，所以用 `/26`。請預留空間，因為擴展時會暫時需要額外位址。
- 子網絡不支援：NAT gateway、IPv6、虛擬網絡加密，以及經 ExpressRoute Microsoft peering 連接 MI。

### 端點與連接埠

| 端點 | 主機名稱格式 | 連接埠 | 連線類型 |
| --- | --- | --- | --- |
| VNet-local | `<mi-name>.<dns-zone>.database.windows.net` | 1433 | Redirect（預設）或 proxy |
| 公用（選用，預設關閉） | `<mi-name>.public.<dns-zone>.database.windows.net` | 3342 | 永遠是 proxy |
| Private endpoint | 執行個體的私人 DNS 名稱 | 1433 | 永遠是 proxy |

- 由 2025 年 10 月起，redirect 成為預設連線類型。用戶端會被重新導向至承載資料庫的節點，延遲及輸送量都較好。請為整個 MI 子網絡範圍允許輸入及輸出 TCP 1433，並使用支援 TDS 7.4 或以上的驅動程式。`proxyOverride=Default` 已被棄用，現時等同 redirect。2025 年 10 月前建立並設為 `Default` 的執行個體已被轉為 proxy，請檢查現有執行個體的設定。
- 公用端點只用於用戶端資料流量。NSG 只應向已知來源範圍開放 3342。
- Private endpoint 讓其他 VNet 或租用戶的用戶端毋須對等連接整個網絡即可連接 MI。目標子資源類型為 `managedInstance`。
- 較舊的快速入門仍會為 MI 開放 11000-11999 連接埠。現行 Microsoft Learn 指引並未把此範圍列為 MI 用戶端 redirect 的要求。但在 failover group 內兩個執行個體的子網絡之間，需要連同 5022 一併開放此範圍的輸入及輸出。（相比之下，Azure SQL Database 由 Azure 內部使用 redirect 時，的確會用到 11000-11999。）

## 服務層與硬件

| 服務層 | 儲存模式 | 最大儲存空間 | 備註 |
| --- | --- | --- | --- |
| General Purpose | 遠端儲存（Azure Blob） | 16 TB | 儲存延遲約 5-10 ms。每個執行個體最多 100 個資料庫。 |
| Next-gen General Purpose | Elastic SAN 上的遠端儲存 | 32 TB | 最多 500 個資料庫。每 GB 預留儲存空間附送 3 IOPS，可另購額外 IOPS。以 `--gpv2 true` 或 `general_purpose_v2_enabled` 啟用。 |
| Business Critical | 本機 SSD，Always On availability group 搭配 3 個次要複本 | 指定區域的 premium-series 為 16 TB，其他為 5.5 TB（standard-series 為 4 TB） | 其中一個次要複本可作免費唯讀複本。價格約為 General Purpose 的 2.7 倍。 |

硬件選項：

| 硬件 | 每 vCore 記憶體 | vCores |
| --- | --- | --- |
| Standard-series (Gen5) | 5.1 GB | 4 至 80 |
| Premium-series | 7 GB（最多 80 vCores，上限 560 GB） | 4 至 128 |
| Premium-series memory optimized | 13.6 GB（最多 64 vCores，上限 870.4 GB） | 4 至 128 |

儲存空間以 32 GB 為單位預留。決定規格前請先查看 [resource limits](https://learn.microsoft.com/en-us/azure/azure-sql/managed-instance/resource-limits) 頁面，因為上限會因服務層、硬件及區域而異。

## 授權

- **License included**（`LicenseIncluded`）：SQL Server 授權已包含在 vCore 價格內。
- **Azure Hybrid Benefit**（`BasePrice`）：自備附有 Software Assurance 或訂閱的 SQL Server 授權，只需支付基本運算價格。Microsoft 表示 MI 可節省約 30% 或以上。
- **免授權 DR 複本**：failover group 中只用作 DR 的被動次要執行個體毋須 SQL Server 授權。在 Terraform 中設定為 `hybrid_secondary_usage = "Passive"`。

## Instance pools

Instance pool 是預先佈建的運算資源，可再分拆成多個較小的執行個體。Pool 內的執行個體只需數分鐘即可部署，而 2-vCore 執行個體只可在 pool 內使用。Pool 只支援 General Purpose（standard-series 或 premium-series），不提供 Next-gen General Purpose 及 Business Critical。

## 停止與啟動

General Purpose 執行個體閒置時可以停止，例如開發及測試環境。停止後只會收取資料及備份儲存費用，不收 vCore 及授權費用。計費以每個已開始的小時計算。Pool 內的執行個體不支援停止與啟動，此功能亦不應當作疑難排解用的重新啟動。

```bash
az sql mi stop --mi "$MI_NAME" -g "$RG"
az sql mi start --mi "$MI_NAME" -g "$RG"
```

可用 Azure PowerShell 設定每週排程。以下時區為香港所用的 Windows ID。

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

## 佈建所需時間

管理作業以非同步方式執行，所需時間遠比 Azure SQL Database 長。Microsoft 公布的 General Purpose 時間如下：

| 作業 | 一般所需時間 |
| --- | --- |
| 新執行個體 | 95% 於 30 分鐘內完成 |
| 新的區域備援執行個體 | 約 4 小時 |
| 新 instance pool | 30 分鐘 |
| 在現有 pool 內建立新執行個體 | 少於 10 分鐘 |
| 擴展儲存空間 | 99% 於 5 分鐘內完成 |
| 擴展 vCores | 約 60 分鐘 |
| 轉為 Business Critical | 約 60 分鐘，另加資料庫植入（seeding）時間 |
| 更改硬件或維護時段 | 約 60 分鐘 |
| 更改授權類型或 Entra 管理員 | 最多 1 分鐘 |

同一子網絡內的其他作業可能延遲部署，所以避免同時進行大量變更。Terraform timeouts 要設得夠長；provider 的 create、update 及 delete 預設為 24 小時。

## 以 Azure CLI 佈建

子網絡必須已設定好委派、NSG 及路由表。管理員密碼從環境變數讀取，而該變數應由秘密存放區載入。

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

時區只可在建立時設定。日後要更改，就只能建立新執行個體再還原。

## 以 Bicep 佈建

以下參照 Microsoft 的 Bicep 快速入門。快速入門範本亦會建立 VNet、NSG 及路由表；這裏則直接傳入子網絡 ID。部署者一般需要在訂用帳戶範圍具備 SQL Managed Instance Contributor 角色；如子網絡已委派予 SQL Managed Instance，只需在訂用帳戶範圍具備 `Microsoft.Sql/managedInstances/write` 權限。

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

快速入門固定使用 API 版本 `2021-11-01-preview`。固定版本前，請查看 [Microsoft.Sql/managedInstances template reference](https://learn.microsoft.com/en-us/azure/templates/microsoft.sql/managedinstances)，了解較新版本及 `zoneRedundant`、`proxyOverride` 等屬性。

## 以 Terraform 佈建

`azurerm_mssql_managed_instance` 需要子網絡委派、NSG 關聯及路由表關聯先行存在，所以要加上 `depends_on`。密碼經 `TF_VAR_sqlmi_admin_password` 傳入，但仍會以純文字儲存在 Terraform state 內，請保護好 state backend。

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

其他常用參數：`general_purpose_v2_enabled`（Next-gen General Purpose）、`storage_iops`（只限 Next-gen）、`zone_redundant_enabled`、用作備份備援的 `storage_account_type`（預設 `GRS`）、`dns_zone_partner_id`（建立 failover group 前必須設定）及 `hybrid_secondary_usage`。

:::note
azurerm provider 文件指出 `zone_redundant_enabled` 不可與 `general_purpose_v2_enabled` 同時使用，但 Microsoft Learn 表示 Next-gen General Purpose 的區域備援已正式推出（GA）。Provider 可能落後於服務本身。依賴此組合前，請先在沙盒訂用帳戶測試（未經實際部署驗證）。
:::

## Microsoft Entra 驗證

- 為執行個體設定 Microsoft Entra 管理員（用群組會比單一使用者容易管理）。
- 執行個體的身分識別需要 Directory Readers 角色或同等的 Microsoft Graph 權限，才能解析 Entra 主體。
- **Microsoft Entra-only authentication** 會停用整個執行個體的 SQL 驗證。可在建立時以 `--enable-ad-only-auth` 啟用，或在 Terraform 中設定 `azuread_authentication_only_enabled = true`。
- T-SQL 差異頁面指部分跨執行個體功能（例如 replication）不支援 Entra logins。改為 Entra-only 前請先測試相關功能。

```bash
# Set or change the Microsoft Entra admin on an existing instance
az sql mi ad-admin create \
  --resource-group "$RG" \
  --mi "$MI_NAME" \
  --display-name "sqlmi-admins" \
  --object-id "00000000-0000-0000-0000-000000000000"
```

MI 支援伺服器層級的 Entra logins，Azure SQL Database 則不支援：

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

## 遷移方式

| 方法 | 線上或離線 | 適用情況 |
| --- | --- | --- |
| Managed Instance link | 線上 | 由 SQL Server 2016 或以上建立 distributed availability group。唯一真正線上遷移至 Business Critical 的方法。雙向 DR 及容錯回復需要 SQL Server 2022 或 2025，並配合相應的更新原則。 |
| Log Replay Service（LRS） | 線上（類似 log shipping） | 你把完整、差異及記錄備份複製到 Azure Blob Storage，由 LRS 還原。分 autocomplete 及 continuous 模式。 |
| Azure Database Migration Service | 線上或離線 | 以 Azure 入口網站或 CLI 工具進行的受控遷移。 |
| 由 URL 原生備份及還原 | 離線 | 最簡單的方法。可還原 SQL Server 2005 或以上的備份。 |
| Transactional replication | 線上 | MI 作為 SQL Server 2017 或以上的 subscriber。 |

由 Azure Blob Storage 原生還原：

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

注意事項：

- 不支援 `RESTORE ... FROM DISK`，只可用 `FROM URL`。
- 備份時使用 `WITH CHECKSUM`；LRS 建議這樣做。
- Business Critical 使用 LRS 有額外限制，請先閱讀 LRS 頁面。
- 遷移後，比較來源與目標的資料列數目及校驗和。請參閱 [Data reconciliation](/docs/sql-server/data-reconciliation)。

## 高可用性與災難復原

- **內建 HA**：General Purpose 採用遠端儲存模式（運算容錯移轉至新節點，資料留在遠端儲存）。Business Critical 採用本機儲存模式，搭配 Always On availability group。容錯移轉期間無法使用的時間，General Purpose 最多約 2 分鐘，Business Critical 最多約 20 秒。
- **區域備援**：在支援的區域內，General Purpose、Next-gen General Purpose 及 Business Critical 均可使用。Next-gen 需要該區域提供 Elastic SAN 區域備援儲存。
- **備份**：每週完整備份，每 12 至 24 小時差異備份，約每 10 分鐘記錄備份。時間點還原最多 35 天，長期保留最多 10 年。
- **Failover groups**：每個執行個體一個，涵蓋所有使用者資料庫。次要執行個體必須位於另一個區域，並以 `dns_zone_partner_id` 建立，令兩者共用 DNS zone。用戶端使用 listener `<fog-name>.<zone_id>.database.windows.net`（讀寫）及 `<fog-name>.secondary.<zone_id>.database.windows.net`（唯讀）。兩個子網絡之間要開放 5022 及 11000-11999 連接埠，並建議使用全域 VNet peering。`master` 及 `msdb` 不會被複寫，所以 logins、Agent jobs 及 Database Mail 要在兩邊以腳本建立。Microsoft 建議使用由客戶管理的容錯移轉原則。

## 維護時段

Azure 預設會在區域當地時間上午 8 時至下午 5 時避開影響最大的更新。你可選擇平日時段（星期一至星期四，晚上 10 時至早上 6 時）或週末時段（星期五至星期日，晚上 10 時至早上 6 時），不另收費。更改時段本身亦是長時間作業（General Purpose 約 60 分鐘）。在 Terraform 中，可把 `maintenance_configuration_name` 設為符合 provider 文件中 `SQL_{Location}_MI_{Size}` 格式的區域專用值（例如 `SQL_EastAsia_MI_1`），或保留 `SQL_Default`。

## 監控

- Azure Monitor 平台計量（CPU、已用儲存空間、IOPS）及傳送至 Log Analytics 的資源記錄。
- Query Store 及 DMVs 的用法與 SQL Server 相同。
- MI 支援 Extended Events，但與 SQL Server 有些差異。請參閱 [SQL Server Profiler, Extended Events and Query Store](/docs/sql-server/sql-profiler)。
- Database watcher（預覽）為整個 Azure SQL 環境提供深入的即時及歷史監控。
- 資源限制、Azure 特有的等待類型及自動調整，請參閱 [Azure SQL 效能調校](/docs/cloud/azure/azure-sql-performance-tuning)。

## SQL Agent jobs

MI 的 SQL Server Agent 永遠開啟。你無法停止它，其屬性為唯讀，亦不支援 `sp_set_agent_properties`。支援的 job step 類型有 T-SQL、replication（log reader、snapshot、distribution）及 SSIS；不支援 command shell、merge 及 queue reader steps。

Job 電郵通知需要一個名稱必須為 `AzureManagedInstance_dbmail_profile` 的 Database Mail profile：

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

排程按建立執行個體時選定的時區執行。Agent jobs 儲存在 `msdb`，而 failover group 不會複寫 `msdb`。

## Replication

MI 可在 transactional 及 snapshot replication 中擔任 publisher、distributor，以及 push 或 pull subscriber。不支援 merge 及 peer-to-peer replication。當 distributor 是 MI 而 subscriber 不是 MI 時，不支援 pull subscription。Microsoft Learn 對 replication 是否支援 Microsoft Entra 說法不一致。T-SQL 差異頁面指跨執行個體的 replication 不支援 Entra logins，但 transactional replication 頁面則建議 Azure SQL 參與者之間使用 Entra managed identity 驗證。改為 Entra-only 前請先測試。各種 replication 類型請參閱 [SQL Server replication](/docs/sql-server/replication)，衝突處理請參閱 [Replication conflicts](/docs/sql-server/replication-conflicts)。

## 成本建議

- 如擁有附 Software Assurance 的 SQL Server 授權，使用 Azure Hybrid Benefit（`BasePrice`）。
- 把 DR 次要執行個體標記為被動（`hybrid_secondary_usage = "Passive"`），免付其授權費用。
- 在辦公時間以外停止 General Purpose 開發及測試執行個體。
- 需要大量小型執行個體時使用 instance pools；2-vCore 執行個體只存在於 pool 內。
- 穩定的正式環境工作負載可考慮 Azure reservations。
- 先用 General Purpose。只有在需要低延遲、In-Memory OLTP 或免費唯讀複本時才轉用 Business Critical，因為其價格約為 2.7 倍。
- 評估時可試用免費方案：首 12 個月每月 720 vCore 小時、64 GB 儲存空間，General Purpose 最多 100 個資料庫或 Next-gen General Purpose 最多 500 個（`--pricing-model Freemium`）。免費執行個體預設在其設定時區的星期一至五上午 9 時至下午 5 時開啟。

## 未經驗證的事項

- 停止與啟動是否支援 Next-gen General Purpose。Microsoft Learn 只寫明「General Purpose service tier」。
- 在 Terraform 中同時使用 `zone_redundant_enabled` 與 `general_purpose_v2_enabled`（provider 文件與 Microsoft Learn 說法不一）。
- Azure VM 上 SQL Server 的最大儲存空間視乎 VM 大小及磁碟數目，本頁不提供單一數字。
- Bicep 範本未經編譯（沒有可用的 Bicep CLI），本頁亦沒有任何指令曾在 Azure 上執行。

## 參考資料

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
