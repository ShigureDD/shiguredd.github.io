---
sidebar_position: 6
description: 在 Azure 上實踐 Zero Trust：把明確驗證、最小權限與假設已遭入侵對應到具體控制措施，並附參考架構、分階段路線圖及 Terraform 範例。
author: ShigureDD
tags:
  - Azure
  - Zero Trust
  - Microsoft Entra ID
  - Security
  - Terraform
keywords:
  - Zero Trust
  - Conditional Access
  - phishing-resistant MFA
  - break-glass accounts
  - Private Endpoint
  - Azure Policy
  - PIM
  - managed identity
  - azuread_conditional_access_policy
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# Zero Trust on Azure

Zero Trust 是一種安全策略，不是一個產品。它以「每個存取請求都要根據身分、裝置、位置、工作負載和資料作出決定」，
取代「在網絡內就代表可信」。本頁是我如何為一個典型 Web 應用程式把這些原則轉化為具體的 Azure 控制措施：
誰可以登入、服務之間如何在沒有密碼的情況下通訊、資料如何遠離公共互聯網，以及護欄如何防止偏離基準。

| 項目 | 值 |
| --- | --- |
| 原則 | 明確驗證（verify explicitly）、使用最小權限存取（use least privilege access）、假設已遭入侵（assume compromise） |
| 身分控制平面 | Microsoft Entra ID（Conditional Access、MFA、PIM） |
| 網絡控制 | Private Endpoint、停用公用存取、NSG、Azure Firewall、Azure Bastion |
| 護欄與可見性 | Azure Policy、Defender for Cloud、Microsoft Sentinel |
| 範例使用的區域 | East Asia（香港）、Southeast Asia（新加坡） |
| 下文使用的 Terraform provider | hashicorp/azurerm `~> 5.16`、hashicorp/azuread `~> 3.10` |

已於 2026 年 12 月對照官方文件核實。

相關頁面：[App Service authentication](/docs/cloud/azure/identity-security/app-service-authentication)、
[App roles](/docs/cloud/azure/identity-security/app-roles) 和
[Microsoft Graph API](/docs/cloud/azure/identity-security/microsoft-graph-api) 更深入介紹本頁用到的
身分元件。

## 三大原則

| 原則 | 實際上的意思 |
| --- | --- |
| **明確驗證** | 使用所有可用訊號為每個請求做驗證和授權：使用者、裝置、位置、應用程式、風險和資料敏感度 |
| **使用最小權限存取** | Just-in-time 和 just-enough 存取、以風險為基礎的原則，以及資料保護，讓被入侵的身分能做的事盡量少 |
| **假設已遭入侵** | 以攻擊者已在內部為前提設計：分段、端到端加密、監控，並限制爆炸半徑。Microsoft 以前稱之為 "assume breach" |

Microsoft 目前的指引把工作組織成多個技術支柱：**身分、端點、應用程式、資料、基礎架構、網絡和 AI**。
這些是 Microsoft Security Adoption Framework 中的技術範疇，也是 Zero Trust Workshop 的支柱。
較舊的資料還會把可見性、自動化與協調列為一個支柱；這部分工作現在歸入橫跨所有支柱的安全範疇
（安全營運、治理），所以你仍然需要做。

## 何時使用這種做法（以及何時不用）

每個生產環境工作負載都應使用；Zero Trust 是預設姿態，不是額外功能。改變的只是你做到**多深入**：

- 小型內部工具：security defaults 或幾條 Conditional Access 原則、managed identity、Key Vault，
  以及在資料服務上停用公用網絡存取。
- 處理敏感資料、面向客戶的系統：以上全部，再加上全面使用 Private Endpoint、PIM、Defender 方案、
  Sentinel，以及 deny 模式的 Azure Policy。

不要把 Zero Trust 當成一次性專案，也不要買一個工具就當作完成。更不要在第一天就為整個租用戶開啟封鎖原則：
管理員就是這樣把自己鎖在門外的。

## 原則與 Azure 控制措施對照

| 控制措施 | 原則 | 我的做法 | 授權說明 |
| --- | --- | --- | --- |
| 防網絡釣魚 MFA | 明確驗證 | 先為管理員使用 Passkey（FIDO2）、Windows Hello for Business 或憑證式驗證，再推廣到所有人；以 Conditional Access 驗證強度強制執行 | 驗證強度需要 Conditional Access（P1） |
| Conditional Access | 明確驗證 | 要求 MFA、封鎖舊版驗證、要求管理員使用合規裝置，先用僅限報告模式 | Microsoft Entra ID P1；以風險為基礎的原則需要 P2 |
| Security defaults | 明確驗證 | 只適用於沒有 P1 的租用戶；改用 Conditional Access 時關閉 | 免費 |
| Managed identity 與 workload identity federation | 最小權限 | Azure 託管的程式碼或 CI/CD 不使用用戶端密碼；GitHub Actions 使用同盟憑證 | 免費 |
| Privileged Identity Management（PIM） | 最小權限 | 沒有常設的 Global Administrator；角色設為合格，需核准並有時限 | 需要 Entra ID P2 或 Entra ID Governance 授權；請查閱授權基本概念 |
| Azure RBAC 與管理群組 | 最小權限 | 在最窄的範圍使用內建角色；以管理群組共用原則和存取權；避免在訂用帳戶層級授予 Owner | 免費 |
| Private Endpoint 與 Private Link | 假設已遭入侵 | 資料服務只能在 VNet 內透過私人 IP 存取 | 按端點及處理的資料量計費 |
| 停用公用網絡存取 | 假設已遭入侵 | 在 SQL、Storage、Key Vault 等服務上停用 `publicNetworkAccess` | 免費 |
| 網絡分段與 NSG | 假設已遭入侵 | 每一層使用獨立子網絡，層與層之間預設拒絕 | 免費 |
| Azure Firewall | 假設已遭入侵 | 為 spoke VNet 集中控制和篩選輸出流量 | 按部署及處理的資料量計費 |
| Azure Bastion | 假設已遭入侵 | VM 不開放公用 RDP 或 SSH；透過 Bastion 連線 | 按小時及資料量計費 |
| 使用 Azure RBAC 的 Key Vault | 最小權限 | RBAC 權限模型（自 API 版本 2026-02-01 起為新保存庫的預設）、private endpoint、清除保護 | 按操作計價 |
| Defender for Cloud 與安全分數 | 假設已遭入侵 | 以 Foundational CSPM（免費）管理安全態勢和安全分數；以 Defender 方案保護工作負載 | Foundational CSPM 免費；方案收費 |
| Microsoft Sentinel | 假設已遭入侵 | 對 Entra、Azure 和 Defender 記錄做 SIEM 與 SOAR；Microsoft 建議在 Defender 入口網站中使用 | 按資料擷取和保留計費 |
| Azure Policy | 最小權限、假設已遭入侵 | 先稽核再拒絕：公用網絡存取、允許的區域、必要標籤、診斷設定 | Azure 資源免費 |
| 加密與資料分類（Microsoft Purview） | 假設已遭入侵 | 靜態加密預設開啟；傳輸中使用 TLS 1.2 或以上；需要時使用客戶管理的金鑰；以 Purview 探索和標記敏感資料 | Purview 功能視授權而定 |

確實價格會變動；承諾使用前請查閱 Azure 價格頁面。

## 參考架構

位於 East Asia 的 App Service Web 應用程式和 API，Azure SQL 位於 Private Endpoint 之後，使用者以 Entra ID 登入，
服務之間的呼叫使用 managed identity。位於 Southeast Asia 的異地複本負責災難復原。

```mermaid
flowchart LR
    U["使用 Passkey 的使用者"] -->|"登入、Conditional Access、MFA"| E["Microsoft Entra ID"]
    U -->|"HTTPS"| W["Web 應用程式 (App Service, East Asia)"]
    W -->|"含 app roles 的存取 token"| A["API (App Service, East Asia)"]
    subgraph V["VNet (East Asia)"]
        PE1["Private Endpoint: API"]
        PE2["Private Endpoint: Azure SQL"]
        PE3["Private Endpoint: Key Vault"]
    end
    W -->|"VNet 整合"| PE1
    PE1 --> A
    A -->|"VNet 整合、managed identity"| PE2
    A -->|"Managed identity"| PE3
    PE2 --> S["Azure SQL (已停用公用存取)"]
    PE3 --> K["Key Vault (RBAC)"]
    S -.->|"異地複寫"| S2["Azure SQL 異地複本 (Southeast Asia)"]
```

各元件如何對應原則：

- **明確驗證：** 使用者透過套用 Conditional Access 的 Entra ID 登入；Web 應用程式使用
  [App Service authentication](/docs/cloud/azure/identity-security/app-service-authentication) 或
  Microsoft.Identity.Web；API 驗證 token 並檢查
  [app roles](/docs/cloud/azure/identity-security/app-roles)。
- **最小權限：** 每個應用程式都有自己的 managed identity，只擁有所需的角色（SQL 資料庫角色、
  Key Vault Secrets User）；沒有共用密碼。
- **假設已遭入侵：** API 和 SQL 沒有公用端點；進入 API 的流量經由 private endpoint（或前置的
  [API Management](/docs/cloud/azure/api-management-service)）；SQL 只使用 Entra 驗證。服務細節請參閱
  [Azure SQL](/docs/cloud/azure/azure-sql) 和 [App Service](/docs/cloud/azure/app-service)。

## 分階段採用路線圖

| 階段 | 重點 | 具體步驟 | 完成標準 |
| --- | --- | --- | --- |
| 0. 準備 | 不要把自己鎖在門外 | 建立兩個或以上僅限雲端、使用防網絡釣魚憑證的緊急存取（break-glass）帳戶；在使用時發出警示；盤點管理員和應用程式 | 緊急存取帳戶已測試並受監控 |
| 1. 身分基礎 | 明確驗證 | Conditional Access 先用僅限報告模式：管理員 MFA、所有使用者 MFA、封鎖舊版驗證；然後啟用 | 原則已啟用，登入記錄沒有意外失敗 |
| 2. 特權存取 | 最小權限 | 為目錄和 Azure 角色啟用 PIM；管理員使用防網絡釣魚 MFA；移除常設的 Owner 和 Global Administrator | 除緊急存取帳戶外，沒有永久特權指派 |
| 3. 工作負載身分 | 最小權限 | 應用程式使用 managed identity；CI/CD 使用 workload identity federation；Key Vault 使用 RBAC；移除用戶端密碼 | 應用程式設定或管線中沒有密碼 |
| 4. 網絡與資料 | 假設已遭入侵 | 為 SQL、Storage 和 Key Vault 建立 Private Endpoint；停用公用網絡存取；各層之間設 NSG；以 Bastion 取代公用 RDP 或 SSH | 資料服務無法從互聯網存取 |
| 5. 護欄 | 假設已遭入侵 | Azure Policy 先稽核再拒絕；管理群組結構；Defender for Cloud 建議 | 新資源無法偏離基準 |
| 6. 偵測與回應 | 假設已遭入侵 | 為關鍵工作負載啟用 Defender 方案；Sentinel 接入 Entra 和 Azure 活動資料；事件處理手冊 | 警示會送到會採取行動的人手上 |

注意：Azure 現在對 Azure 登入強制執行**強制性 MFA**。第 1 階段（自 2024 年 10 月起）涵蓋
Azure 入口網站、Microsoft Entra 系統管理中心和 Intune 系統管理中心。第 2 階段（自 2025 年 10 月 1 日起逐步執行）
涵蓋 Azure CLI、Azure PowerShell、Azure 行動應用程式、基礎架構即程式碼工具，以及用於建立、更新和刪除操作的
REST API 端點。用於自動化的使用者帳戶必須改用 managed identity 或 workload identity。

## 以 Terraform 逐步設定

所有範例僅供示意。請從一個嚴格鎖定的管線身分執行 Conditional Access 變更，該身分具有
`Policy.ReadWrite.ConditionalAccess` 和 `Policy.Read.All`（應用程式權限），並保護好狀態檔：
它描述了你的安全控制措施。

### Provider 與共用資源

```hcl
terraform {
  required_providers {
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "~> 5.16"
    }
    azuread = {
      source  = "hashicorp/azuread"
      version = "~> 3.10"
    }
  }
}

provider "azurerm" {
  features {}
}

provider "azuread" {}

variable "break_glass_object_ids" {
  description = "Object IDs of the emergency access accounts, excluded from blocking policies"
  type        = list(string)
  default = [
    "00000000-0000-0000-0000-000000000000",
    "11111111-1111-1111-1111-111111111111",
  ]
}

variable "sql_admin_group_object_id" {
  description = "Object ID of the Entra group that administers Azure SQL"
  type        = string
  default     = "11111111-1111-1111-1111-111111111111"
}

resource "azurerm_resource_group" "app" {
  name     = "rg-contoso-app-eas"
  location = "eastasia"
}
```

### 1. Conditional Access：管理員角色必須使用 MFA（先用僅限報告模式）

```hcl
resource "azuread_conditional_access_policy" "admins_require_mfa" {
  display_name = "CA001 Require MFA for admin roles"
  # 先用僅限報告模式，檢閱登入記錄後再改為 "enabled"
  state = "enabledForReportingButNotEnforced"

  conditions {
    client_app_types = ["all"]

    applications {
      included_applications = ["All"]
    }

    users {
      included_roles = [
        "62e90394-69f5-4237-9190-012177145e10", # Global Administrator
        "e8611ab8-c189-46e8-94e1-60213ab1f814", # Privileged Role Administrator
        "194ae4cb-b126-40b2-bd5b-6091b380977d", # Security Administrator
        "9b895d92-2cd3-44c7-9d02-a6ac2d5ea5c3", # Application Administrator
      ]
      excluded_users = var.break_glass_object_ids
    }
  }

  grant_controls {
    operator          = "OR"
    built_in_controls = ["mfa"]
  }
}
```

管理員 MFA 穩定後，我會把管理員改為使用**防網絡釣魚驗證強度**，而非一般 MFA。在 Terraform 中，
這表示以指向該驗證強度的 `authentication_strength_policy_id` 取代 `built_in_controls`
（ID 以 `/policies/authenticationStrengthPolicies/` 開頭）；請在你的租用戶中查詢 ID，不要照抄別人的。
azuread provider 刻意以較慢的速度套用 Conditional Access 變更（大約每秒一個請求），所以大量原則需要一段時間。

### 2. 只使用 Entra 驗證且沒有公用存取的 Azure SQL

```hcl
resource "azurerm_mssql_server" "sql" {
  name                          = "sql-contoso-eas"
  resource_group_name           = azurerm_resource_group.app.name
  location                      = azurerm_resource_group.app.location
  version                       = "12.0"
  minimum_tls_version           = "1.2"
  public_network_access_enabled = false

  azuread_administrator {
    login_username              = "sg-contoso-sql-admins"
    object_id                   = var.sql_admin_group_object_id
    azuread_authentication_only = true
  }
}
```

沒有 `administrator_login` 或密碼：只使用 Entra 驗證時，就沒有可外洩的 SQL 登入。

### 3. Azure SQL 的 Private Endpoint 與私人 DNS

```hcl
resource "azurerm_virtual_network" "app" {
  name                = "vnet-contoso-eas"
  location            = azurerm_resource_group.app.location
  resource_group_name = azurerm_resource_group.app.name
  address_space       = ["10.20.0.0/16"]
}

resource "azurerm_subnet" "private_endpoints" {
  name                            = "snet-private-endpoints"
  resource_group_name             = azurerm_resource_group.app.name
  virtual_network_name            = azurerm_virtual_network.app.name
  address_prefixes                = ["10.20.1.0/24"]
  default_outbound_access_enabled = false
}

resource "azurerm_private_dns_zone" "sql" {
  name                = "privatelink.database.windows.net"
  resource_group_name = azurerm_resource_group.app.name
}

resource "azurerm_private_dns_zone_virtual_network_link" "sql" {
  name                 = "link-sql-vnet-contoso-eas"
  private_dns_zone_id  = azurerm_private_dns_zone.sql.id
  virtual_network_id   = azurerm_virtual_network.app.id
  registration_enabled = false
}

resource "azurerm_private_endpoint" "sql" {
  name                = "pe-sql-contoso-eas"
  location            = azurerm_resource_group.app.location
  resource_group_name = azurerm_resource_group.app.name
  subnet_id           = azurerm_subnet.private_endpoints.id

  private_service_connection {
    name                           = "psc-sql-contoso-eas"
    private_connection_resource_id = azurerm_mssql_server.sql.id
    subresource_names              = ["sqlServer"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "default"
    private_dns_zone_ids = [azurerm_private_dns_zone.sql.id]
  }
}
```

App Service 應用程式需要以 VNet 整合接入此 VNet（或對等互連的 VNet），
`sql-contoso-eas.database.windows.net` 才會解析為私人 IP。

### 4. Azure Policy：拒絕 Azure SQL 的公用網絡存取

這裏使用內建原則 "Public network access on Azure SQL Database should be disabled"
（定義 ID `1b8ca024-1d5c-4dec-8995-b1a932b41780`，effect 參數可為 `Audit`、`Deny` 或
`Disabled`，預設 `Audit`）。我會先以 `Audit` 執行，修正找到的問題，再改為 `Deny`。

```hcl
resource "azurerm_resource_group_policy_assignment" "deny_sql_public_access" {
  name                 = "deny-sql-public-network-access"
  resource_group_id    = azurerm_resource_group.app.id
  policy_definition_id = "/providers/Microsoft.Authorization/policyDefinitions/1b8ca024-1d5c-4dec-8995-b1a932b41780"

  parameters = jsonencode({
    effect = {
      value = "Deny"
    }
  })
}
```

在真實環境中，我會在管理群組層級指派原則，而不是逐個資源群組指派，讓每個新訂用帳戶都會繼承。

## 入口網站操作摘要

1. **先處理緊急存取帳戶：** 建立緊急存取帳戶、註冊 Passkey、離線保存憑證，並為其登入設定警示。
2. **Conditional Access：** Entra 系統管理中心 > Conditional Access，以範本建立**僅限報告**（Report-only）原則；
   使用 What If 工具和登入記錄檢查影響；然後啟用。
3. **PIM：** 把特權目錄角色和 Azure 角色設為合格，而非作用中。
4. **工作負載：** 啟用 managed identity，在資源範圍授予 Azure RBAC 角色，把密碼移到 Key Vault（RBAC 模型）。
5. **網絡：** 加入 Private Endpoint，把公用網絡存取設為停用，並把 App Service 整合到 VNet。
6. **護欄與偵測：** 指派 Azure Policy，檢閱 Defender for Cloud 建議和安全分數，並把資料接入 Sentinel。

## 限制與授權

| 項目 | 值或要求 | 來源 |
| --- | --- | --- |
| Security defaults | 適用於免費方案的租用戶；不與 Conditional Access 同時使用 | Security defaults |
| Conditional Access | Microsoft Entra ID P1（也包含在 Microsoft 365 Business Premium 等套裝中） | Conditional Access overview |
| 以風險為基礎的 Conditional Access | Microsoft Entra ID P2（ID Protection） | Conditional Access overview |
| PIM | 受惠的使用者需要 Entra ID P2 或 Entra ID Governance 授權 | Entra ID Governance licensing fundamentals |
| 僅限報告模式 | 評估並記錄結果，但不強制執行 | Report-only mode 文件 |
| 強制性 Azure MFA | 第 1 階段自 2024 年 10 月起（入口網站），第 2 階段自 2025 年 10 月 1 日起（CLI、PowerShell、IaC，以及用於建立、更新、刪除的 REST） | Mandatory MFA 文件 |
| Key Vault 權限模型 | 自 API 版本 2026-02-01 起，Azure RBAC 為新保存庫的預設 | Key Vault RBAC guide |
| Defender for Cloud | Foundational CSPM 免費；Defender CSPM 和工作負載方案收費 | Defender for Cloud overview |

## 費用注意事項

- 身分控制取決於授權：Conditional Access 需要 P1，以風險為基礎的原則和 ID Protection 需要 P2，
  推出 PIM 前請先查閱其授權要求。
- Private Endpoint、Azure Firewall、Azure Bastion、Defender 方案和 Sentinel 擷取都有持續成本。
  Sentinel 通常最令人意外：請控制你傳送哪些記錄。
- 停用公用存取、Azure Policy、managed identity 和 RBAC 都不收費。
- 目前方案請參閱 [Microsoft Entra licensing](https://learn.microsoft.com/en-us/entra/fundamentals/licensing)
  和 [Defender for Cloud pricing page](https://azure.microsoft.com/en-us/pricing/details/defender-for-cloud/)。

## 安全最佳實務

- 保留**兩個或以上緊急存取帳戶**：僅限雲端（`*.onmicrosoft.com`）、使用防網絡釣魚憑證、
  排除於封鎖性 Conditional Access 原則之外、受監控，並定期測試。
- 每條新的 Conditional Access 原則都先放在**僅限報告**模式，然後按計劃啟用。
  僅限報告是一個步驟，不是終點。
- 管理員優先使用**防網絡釣魚 MFA**；SMS 和語音是最弱的方法。
- 沒有常設特權存取：Global Administrator 和 Owner 使用需要核准的 **PIM**。
- Azure 託管的工作負載**不使用密碼**：使用 managed identity，外部 CI/CD 則使用 workload identity federation。
- 在資料服務上停用公用網絡存取，並確認 DNS 解析為私人 IP。
- 對絕不容許違反的規則使用 **Azure Policy deny**，其餘使用稽核。
- 把 Entra 登入和稽核記錄，以及 Azure 活動記錄，傳送到你有監控的工作區。

## 疑難排解

| 症狀或錯誤 | 意思 | 修正方法 |
| --- | --- | --- |
| `AADSTS53003` | 被 Conditional Access 封鎖 | 查看登入記錄項目的 Conditional Access 分頁，找出是哪條原則封鎖；調整原則或使用 What If |
| `AADSTS53000` | 原則要求合規裝置，而裝置不合規 | 在 Intune（或你的 MDM）中註冊裝置並修正合規問題 |
| `AADSTS53001` | 原則要求已加入網域的裝置 | 使用已加入的裝置，或修改原則 |
| `AADSTS50076` | 需要 MFA（原則、個別使用者強制執行或位置變更） | 完成 MFA；指令碼請使用 managed identity 或 workload identity，而非使用者 |
| `AADSTS50079` | 使用者必須註冊 MFA | 註冊驗證方法；無密碼上線可使用 Temporary Access Pass |
| `AADSTS50131` | 各種 Conditional Access 失敗（裝置狀態、可疑活動、原則決定） | 閱讀登入記錄詳細資料了解具體原因 |
| Azure CLI 或 Terraform 因 MFA claims challenge 失敗 | 使用者帳戶受強制性 MFA 第 2 階段影響 | 以 MFA 登入，或以 managed identity 或使用同盟的 service principal 執行自動化 |
| 停用公用存取後應用程式無法連到 SQL | DNS 仍解析為公用端點，或沒有 VNet 整合 | 檢查私人 DNS 區域連結和 App Service VNet 整合；從應用程式主控台執行 `nslookup` |
| 原則指派封鎖了部署 | Deny effect 正按設計運作 | 修正範本（`public_network_access_enabled = false`）或申請豁免 |

## 常見陷阱

| 陷阱 | 後果 | 較佳做法 |
| --- | --- | --- |
| 未經測試就為所有使用者啟用封鎖原則 | 管理員和服務帳戶被鎖在門外 | 先用僅限報告、What If 工具，分階段推出 |
| 沒有緊急存取帳戶，或緊急存取帳戶未被排除 | 原則或 MFA 提供者出問題時無法重新進入 | 兩個或以上已排除並受監控的緊急帳戶 |
| 從未測試緊急存取帳戶 | 需要時才發現憑證遺失或過期 | 按計劃測試並記錄 |
| 原則永遠停留在僅限報告 | 你以為受保護，其實甚麼都沒有強制執行 | 為每條原則訂下啟用日期 |
| 有 Private Endpoint 卻沒有私人 DNS | 用戶端仍解析到公用 IP 並失敗 | 私人 DNS 區域加 VNet 連結（或你自己的 DNS 轉送） |
| 私人路徑還未打通就停用公用存取 | 服務中斷 | 先建立並測試私人路徑，再停用公用存取 |
| 管線在訂用帳戶範圍擁有 Owner | 一條被入侵的管線就能控制一切 | 縮窄範圍和角色；每個環境使用獨立身分 |
| 密碼「暫時」保留 | 它們會外洩，而且從不輪替 | 從一開始就使用 managed identity 和 federation |
| 把所有記錄都傳送到 Sentinel | 帳單龐大、警示嘈雜 | 從身分和控制平面記錄開始，有目的地加入其他來源 |

## 生產環境檢查清單

- [ ] 兩個或以上緊急存取帳戶，已排除於封鎖原則之外、受監控並經測試。
- [ ] Conditional Access 已強制執行（不是僅限報告）MFA、封鎖舊版驗證及管理員保護。
- [ ] 管理員使用防網絡釣魚 MFA；特權角色透過 PIM 設為合格。
- [ ] 自動化以 managed identity 或同盟工作負載身分執行，已為強制性 MFA 做好準備。
- [ ] 應用程式設定或管線中沒有用戶端密碼或含密碼的連接字串。
- [ ] Azure SQL、Storage 和 Key Vault 經由 Private Endpoint 存取，並已停用公用存取。
- [ ] Azure SQL 只使用 Entra 驗證。
- [ ] Key Vault 使用 Azure RBAC 權限模型並啟用清除保護。
- [ ] Azure Policy 在管理群組範圍指派；公用網絡存取設為 deny。
- [ ] 已檢閱 Defender for Cloud 建議；持續追蹤安全分數。
- [ ] 已收集 Entra 和 Azure 記錄，警示會送到值班人員。
- [ ] 沒有公用 RDP 或 SSH；以 Azure Bastion 存取 VM。

## 參考資料

- [What is Zero Trust?](https://learn.microsoft.com/en-us/security/zero-trust/zero-trust-overview)
- [Zero Trust deployment overview](https://learn.microsoft.com/en-us/security/zero-trust/deploy/overview)
- [Apply Zero Trust principles to Azure infrastructure](https://learn.microsoft.com/en-us/security/zero-trust/azure-infrastructure-overview)
- [Security defaults in Microsoft Entra ID](https://learn.microsoft.com/en-us/entra/fundamentals/security-defaults)
- [What is Conditional Access?](https://learn.microsoft.com/en-us/entra/identity/conditional-access/overview)
- [Conditional Access report-only mode](https://learn.microsoft.com/en-us/entra/identity/conditional-access/concept-conditional-access-report-only)
- [Conditional Access What If tool](https://learn.microsoft.com/en-us/entra/identity/conditional-access/what-if-tool)
- [Require phishing-resistant MFA for administrators](https://learn.microsoft.com/en-us/entra/identity/conditional-access/policy-admin-phish-resistant-mfa)
- [Conditional Access authentication strengths](https://learn.microsoft.com/en-us/entra/identity/authentication/concept-authentication-strengths)
- [Mandatory Microsoft Entra multifactor authentication](https://learn.microsoft.com/en-us/entra/identity/authentication/concept-mandatory-multifactor-authentication)
- [Manage emergency access accounts](https://learn.microsoft.com/en-us/entra/identity/role-based-access-control/security-emergency-access)
- [What is Privileged Identity Management?](https://learn.microsoft.com/en-us/entra/id-governance/privileged-identity-management/pim-configure)
- [Microsoft Entra ID Governance licensing fundamentals](https://learn.microsoft.com/en-us/entra/id-governance/licensing-fundamentals)
- [Microsoft Entra licensing](https://learn.microsoft.com/en-us/entra/fundamentals/licensing)
- [Microsoft Entra built-in roles](https://learn.microsoft.com/en-us/entra/identity/role-based-access-control/permissions-reference)
- [Workload identity federation](https://learn.microsoft.com/en-us/entra/workload-id/workload-identity-federation)
- [Managed identities for Azure resources](https://learn.microsoft.com/en-us/entra/identity/managed-identities-azure-resources/overview)
- [Azure RBAC best practices](https://learn.microsoft.com/en-us/azure/role-based-access-control/best-practices)
- [Management groups overview](https://learn.microsoft.com/en-us/azure/governance/management-groups/overview)
- [Key Vault: Azure RBAC guide](https://learn.microsoft.com/en-us/azure/key-vault/general/rbac-guide)
- [What is a private endpoint?](https://learn.microsoft.com/en-us/azure/private-link/private-endpoint-overview)
- [Private endpoint DNS configuration](https://learn.microsoft.com/en-us/azure/private-link/private-endpoint-dns)
- [Azure Private Link for Azure SQL Database](https://learn.microsoft.com/en-us/azure/azure-sql/database/private-endpoint-overview?view=azuresql)
- [Network security groups](https://learn.microsoft.com/en-us/azure/virtual-network/network-security-groups-overview)
- [What is Azure Firewall?](https://learn.microsoft.com/en-us/azure/firewall/overview)
- [What is Azure Bastion?](https://learn.microsoft.com/en-us/azure/bastion/bastion-overview)
- [What is Microsoft Defender for Cloud?](https://learn.microsoft.com/en-us/azure/defender-for-cloud/defender-for-cloud-introduction)
- [Secure score in Defender for Cloud](https://learn.microsoft.com/en-us/azure/defender-for-cloud/secure-score-security-controls)
- [What is Microsoft Sentinel?](https://learn.microsoft.com/en-us/azure/sentinel/overview)
- [What is Azure Policy?](https://learn.microsoft.com/en-us/azure/governance/policy/overview)
- [Microsoft Purview overview](https://learn.microsoft.com/en-us/purview/purview)
- [Microsoft Entra authentication and authorization error codes](https://learn.microsoft.com/en-us/entra/identity-platform/reference-error-codes)
- [Terraform azuread_conditional_access_policy](https://registry.terraform.io/providers/hashicorp/azuread/latest/docs/resources/conditional_access_policy)
- [Terraform azurerm_private_endpoint](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/private_endpoint)
- [Terraform azurerm_mssql_server](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/mssql_server)
- [Terraform azurerm_resource_group_policy_assignment](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/resource_group_policy_assignment)
- [Defender for Cloud pricing](https://azure.microsoft.com/en-us/pricing/details/defender-for-cloud/)
