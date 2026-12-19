---
sidebar_position: 2
description: 說明如何設計、保護及自動化 Microsoft Entra app registration，涵蓋帳戶類型、公開的 API、憑證、同意及權杖設定。
author: ShigureDD
tags:
  - Azure
  - Microsoft Entra ID
  - App Registration
  - 安全
  - Terraform
keywords:
  - app registration
  - service principal
  - federated identity credential
  - workload identity federation
  - Expose an API
  - admin consent
  - requestedAccessTokenVersion
  - azuread_application
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# App registration

**App registration** 告訴 Microsoft Entra ID 有一個應用程式存在、它如何讓使用者登入、公開哪些 API、呼叫哪些 API，以及如何證明自己的身分。凡是透過 Microsoft identity platform 使用 Entra 登入或呼叫受保護 API 的應用程式都需要一個，包括位於 [App Service 驗證](/docs/cloud/azure/identity-security/app-service-authentication) 後面的 Web 應用程式、位於 [API Management](/docs/cloud/azure/api-management-service) 後面的 API、背景常駐程式（daemon）及 CI/CD pipeline。

本頁集中講述對生產環境重要的決定和設定。回呼 URL 有獨立頁面：[Redirect URI](/docs/cloud/azure/identity-security/redirect-uris)。用於授權的角色請參閱 [App roles](/docs/cloud/azure/identity-security/app-roles)。

## Application object 與 service principal

| 物件 | 存放位置 | 是甚麼 |
| --- | --- | --- |
| Application object | 只在主租用戶（註冊應用程式的租用戶） | 全域定義：帳戶類型、redirect URI、公開的 scope、app role、憑證。每個應用程式一個。 |
| Service principal（enterprise application） | 每個使用該應用程式的租用戶 | 本地執行個體：指派了誰、同意了哪些權限、Conditional Access、登入記錄。 |

在入口網站註冊應用程式時，Entra 會在主租用戶建立 application object 和一個 service principal。如果以 Microsoft Graph、Azure CLI 或 Terraform 建立應用程式，建立 service principal 是另一個步驟。Application object 的變更只會反映到主租用戶的 service principal。多租用戶應用程式要在客戶租用戶的使用者或管理員同意後，才會在該租用戶取得 service principal。

```mermaid
flowchart LR
    subgraph Home["Home tenant (contoso.com)"]
        APP["Application object (one client ID)"]
        SP1["Service principal (home)"]
    end
    subgraph Customer["Customer tenant (example.com)"]
        SP2["Service principal (created on consent)"]
    end
    APP -->|"template for"| SP1
    APP -->|"template for (multitenant only)"| SP2
    U1["Users and groups"] -->|"assigned to"| SP1
    U2["Users and groups"] -->|"assigned to"| SP2
```

## 何時建立，何時不要建立

以下情況應建立 app registration：

- Web 應用程式、SPA、流動應用程式或 API 以 Entra 讓使用者登入。
- API 必須接受 Entra access token，並定義自己的 scope 或 role。
- Azure 以外的軟件（GitHub Actions、其他雲端、內部部署）需要呼叫 Azure 或 Microsoft Graph。請使用 federated credential，不要用 secret。

以下情況不要建立：

- 程式碼在 Azure 上執行（App Service、Functions、Container Apps、AKS、VM），而且只呼叫 Azure 資源。請改用 [managed identity](https://learn.microsoft.com/en-us/azure/app-service/overview-managed-identity)，不用管理任何憑證。
- 你只需要授權某人存取 Azure 資源。請在使用者或群組上使用 Azure RBAC。

## 支援的帳戶類型

`signInAudience` 設定決定誰可以登入，也會改變驗證上限，所以請在加入 scope 和 URI 之前先決定。

| 入口網站選項 | `signInAudience` | 適用於 |
| --- | --- | --- |
| Accounts in this organizational directory only | `AzureADMyOrg` | 內部業務應用程式，大部分企業應用程式。 |
| Accounts in any organizational directory | `AzureADMultipleOrgs` | 售予其他機構的 SaaS。 |
| Any organizational directory and personal Microsoft accounts | `AzureADandPersonalMicrosoftAccount` | 在同一應用程式同時支援消費者和企業登入。 |
| Personal Microsoft accounts only | `PersonalMicrosoftAccount` | 消費者應用程式。 |

意外選了多租用戶選項是常見錯誤：其他租用戶的使用者便可以同意並登入。單一租用戶應用程式若把使用者送到 `/common`，會出現 `AADSTS50194`；請使用租用戶專屬端點 `https://login.microsoftonline.com/<tenant-id>/v2.0`。

## Expose an API

API 的註冊定義用戶端可以要求甚麼。

1. 設定 **Application ID URI**。建議格式是 `api://<application-client-id>`，例如 `api://00000000-0000-0000-0000-000000000000`。
2. 加入 scope（delegated permission），例如 `Orders.Read`，並選擇 **Who can consent**：Admins and users，或 Admins only。
3. 填寫管理員及使用者同意的顯示名稱和描述。使用者會在同意提示中看到這些文字。
4. 可選擇加入 **authorized client applications**，讓已知的用戶端在列出的 scope 上略過同意提示。

接受的 Application ID URI 格式包括 `api://<appId>`、`api://<tenantId>/<appId>`、`api://<tenantId>/<string>`、`api://<string>/<appId>`、`https://<tenantInitialDomain>.onmicrosoft.com/<string>`、`https://<verifiedCustomDomain>/<string>` 及 `api://<string>.<verifiedDomain>/<string>`。預設租用戶原則要求新 URI 包含已驗證網域、租用戶 ID 或 app ID，否則入口網站會顯示「Failed to add identifier URI ... All newly added URIs must contain a tenant verified domain, tenant ID, or app ID」。把 `requestedAccessTokenVersion` 設為 2 的應用程式預設豁免此檢查。

同一應用程式內，scope 值和 app role 值共用一個命名空間，所以不要重用名稱。Terraform 的 `azuread_application` 不會替你建立預設的 `user_impersonation` scope。

## 憑證

機密用戶端（Web 應用程式、會呼叫其他 API 的 API、daemon）在兌換授權碼或要求權杖時，必須證明自己的身分。請按以下次序選擇：

| 憑證 | 你要保存的機密 | 輪替 | 建議 |
| --- | --- | --- | --- |
| Managed identity（不需 app registration） | 無 | 自動 | 在 Azure 上執行並呼叫 Azure 資源的程式碼的首選。 |
| Federated identity credential（workload identity federation） | 無 | 不需要；外部 IdP 權杖有效期短 | GitHub Actions、Kubernetes、其他雲端，以及搭配 managed identity 的 Easy Auth 的首選。 |
| 憑證（certificate） | 私密金鑰，最好存放在 Key Vault 或 HSM | 到期前由你輪替 | 無法使用 federation 時建議使用。上載 `.cer`、`.pem` 或 `.crt`。 |
| Client secret | Secret 字串 | 由你輪替；最長 24 個月 | 最後手段。Microsoft 建議在投入生產前改用憑證，並把有效期設為少於 12 個月。 |

### GitHub Actions 的 federated identity credential

Federated identity credential（FIC）的意思是：「信任來自此簽發者、此主體、此受眾的權杖」。GitHub Actions 的設定如下：

| 欄位 | 值 |
| --- | --- |
| Issuer | `https://token.actions.githubusercontent.com` |
| Subject（environment） | `repo:<org>/<repo>:environment:<name>` |
| Subject（branch） | `repo:<org>/<repo>:ref:refs/heads/<branch>` |
| Subject（pull request） | `repo:<org>/<repo>:pull-request` |
| Audience | `api://AzureADTokenExchange` |

比對是完全一致並區分大小寫的；標準 FIC 不支援萬用字元（支援表達式的 flexible FIC 仍在預覽階段）。生產部署請優先使用設有 required reviewers 的 environment subject，而不是 branch subject。

### App management policies

租用戶管理員可以透過 Microsoft Graph 的 app management policies 強制執行憑證規則：封鎖新的 client secret（`passwordAddition`）、限制 secret 或憑證的有效期（`passwordLifetime`、`asymmetricKeyLifetime`）等。原則只會封鎖建立和更新操作；現有憑證在到期前仍可使用。應用程式層級的原則會覆寫租用戶預設值。這些原則需要 premium 授權；規劃前請先查閱 Microsoft Entra 授權資料。

## 權限與同意

| 類型 | 又稱 | 有已登入使用者 | 實際存取範圍 | 誰可以同意 |
| --- | --- | --- | --- | --- |
| Delegated | Scope（`scp` claim） | 有 | 應用程式權限與使用者本身權限的交集 | 使用者，除非該權限需要管理員同意或租用戶原則封鎖使用者同意 |
| Application | App role（`roles` claim） | 沒有 | 該權限在租用戶內涵蓋的全部內容 | 管理員（或 API service principal 的擁有者） |

需要知道的同意設定：

- 預設情況下，使用者可以同意不需要管理員同意的權限。Microsoft 建議只允許使用者同意來自已驗證發行者的應用程式。
- 內建使用者同意原則：`microsoft-user-default-low`（已驗證發行者及在你租用戶註冊的應用程式，只限你分類為低影響的權限）和 `microsoft-user-default-legacy`（任何應用程式、任何不需要管理員同意的權限）。
- 開啟 **admin consent workflow**，讓使用者可以申請存取，而不是卡住。
- 部署時為你自己的內部 API 授予管理員同意，使用者便不會看到提示。

只要求你實際使用的權限。Microsoft Graph 方面，請優先使用 `User.Read`（delegated），而不是整個目錄範圍的 scope。最小權限的選擇請參閱 [Microsoft Graph API](/docs/cloud/azure/identity-security/microsoft-graph-api)。

## 權杖設定

### Access token 版本

**資源**（API）註冊上的 `requestedAccessTokenVersion` 決定 access token 的格式，與用戶端呼叫哪個端點無關。`null` 或 `1` 會得到 v1.0 權杖（簽發者 `https://sts.windows.net/<tenant-id>/`）；`2` 會得到 v2.0 權杖（簽發者 `https://login.microsoftonline.com/<tenant-id>/v2.0`）。新 API 請設為 `2`，並讓權杖驗證預期 v2.0 簽發者。

### Optional claims 與群組 claims

在 **Token configuration** 加入 optional claims，例如在 ID token 加入 `auth_time`，或在 access token 加入 `ipaddr`。只要求程式碼會讀取的 claims。

群組 claims 是常見的問題來源：

| 權杖 | 超額前的群組上限 |
| --- | --- |
| JWT（ID token 及 access token） | 200 |
| SAML | 150 |
| Implicit flow | 6（之後改用 `hasgroups`） |

當使用者所屬群組更多時，權杖會改為帶有 `_claim_names` 和 `_claim_sources`，應用程式必須呼叫 Microsoft Graph 讀取群組。要避免這情況，可把 `groupMembershipClaims` 設為 `ApplicationGroup`（「Groups assigned to the application」），或更好的做法是使用 [app roles](/docs/cloud/azure/identity-security/app-roles)。

## Manifest

入口網站的 manifest 編輯器顯示 **Microsoft Graph app manifest** 格式，取代了舊的 Azure AD Graph 格式。屬性名稱跟隨 Microsoft Graph 的 `application` 資源，例如 `api.requestedAccessTokenVersion` 和 `web.redirectUris`。為個人 Microsoft 帳戶註冊的應用程式在另行通知前仍顯示 Azure AD Graph 格式。上載舊 Azure AD Graph 格式的 manifest 可能會失敗，請先轉換。請把 manifest 視為唯讀檢視，並以 Terraform 或 Bicep 作為單一事實來源。

## 擁有者與 app instance property lock

- 至少加入兩位擁有者（一位人員及自動化身分），避免應用程式成為孤兒。擁有者可以更改憑證，所以名單要短。
- App instance property lock 阻止租用戶更改應用程式 service principal 上的敏感屬性：用於 `Sign` 或 `Verify` 的憑證，以及 `TokenEncryptionKeyId`。自 2026 年 6 月起，新應用程式預設啟用此鎖定。除非你依賴每個租用戶各自的簽署金鑰，否則請保持開啟。
- 在 **Service management reference**（`serviceManagementReference`）填寫工單或 CMDB ID，方便安全團隊找到擁有者。

## 在入口網站逐步設定

1. 在 Microsoft Entra 系統管理中心開啟 **Entra ID > App registrations > New registration**。
2. 輸入名稱，例如 `contoso-api`，選擇 **Accounts in this organizational directory only**，API 的 redirect URI 留空。
3. 複製 **Application (client) ID** 和 **Directory (tenant) ID**。這些是識別碼，不是機密。
4. 在 **Expose an API** 把 Application ID URI 設為 `api://<client-id>`，並加入 scope。
5. 在 **Manifest** 把 `api.requestedAccessTokenVersion` 設為 `2`。
6. 用戶端應用程式方面，開啟 **API permissions**，加入 API 的 scope 或 Microsoft Graph 權限，並在需要時授予管理員同意。
7. 在 **Certificates & secrets > Federated credentials** 加入 GitHub Actions 憑證。除非別無選擇，否則避免使用 **Client secrets**。
8. 在 **Owners** 加入第二位擁有者。在 **Authentication** 檢查 app instance property lock。
9. 在 **Enterprise applications** 開啟 service principal，如只應讓部分使用者取得權杖，請設定 **Assignment required?**。

## 以 Terraform 逐步設定

僅供說明。範例使用 azuread `~> 3.10`、azurerm `~> 5.16` 及 `hashicorp/time` provider。執行 Terraform 的身分需要 `Application.ReadWrite.OwnedBy`（並且必須是擁有者）或 `Application.ReadWrite.All`。請勿原樣套用。

```hcl
terraform {
  required_providers {
    azuread = {
      source  = "hashicorp/azuread"
      version = "~> 3.10"
    }
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "~> 5.16"
    }
    time = {
      source = "hashicorp/time"
    }
  }
}

provider "azurerm" {
  features {}
}

data "azuread_client_config" "current" {}

# The API: single tenant, v2.0 tokens, one delegated scope
resource "azuread_application" "api" {
  display_name     = "contoso-api"
  sign_in_audience = "AzureADMyOrg"
  owners           = [data.azuread_client_config.current.object_id]

  # Use only groups assigned to the app to avoid overage
  group_membership_claims = ["ApplicationGroup"]

  api {
    requested_access_token_version = 2

    oauth2_permission_scope {
      id                         = "11111111-1111-1111-1111-111111111111"
      value                      = "Orders.Read"
      type                       = "User"
      admin_consent_display_name = "Read orders"
      admin_consent_description  = "Allows the app to read orders on behalf of the signed-in user."
      user_consent_display_name  = "Read your orders"
      user_consent_description   = "Allows the app to read your orders."
      enabled                    = true
    }
  }

  optional_claims {
    access_token {
      name = "ipaddr"
    }
    id_token {
      name = "auth_time"
    }
  }

  # Microsoft Graph User.Read (delegated)
  required_resource_access {
    resource_app_id = "00000003-0000-0000-c000-000000000000"

    resource_access {
      id   = "e1fe6dd8-ba31-4d61-89e7-88639da4683d"
      type = "Scope"
    }
  }

  lifecycle {
    ignore_changes = [identifier_uris]
  }
}

# api://<client-id> needs the client ID, so set it in a separate resource
resource "azuread_application_identifier_uri" "api" {
  application_id = azuread_application.api.id
  identifier_uri = "api://${azuread_application.api.client_id}"
}

resource "azuread_service_principal" "api" {
  client_id                    = azuread_application.api.client_id
  app_role_assignment_required = true
  owners                       = [data.azuread_client_config.current.object_id]
}

# Deployment pipeline: GitHub Actions through OIDC, no secret
resource "azuread_application_federated_identity_credential" "github_prod" {
  application_id = azuread_application.api.id
  display_name   = "github-contoso-api-production"
  description    = "GitHub Actions, production environment"
  audiences      = ["api://AzureADTokenExchange"]
  issuer         = "https://token.actions.githubusercontent.com"
  subject        = "repo:contoso/contoso-api:environment:production"
}
```

如果舊有用戶端真的需要 secret，請以 `time_rotating` 輪替，並直接寫入 Key Vault。該值仍會存放在 Terraform state 中，所以要保護 state 後端。

```hcl
resource "time_rotating" "legacy" {
  rotation_days = 90
}

resource "azuread_application_password" "legacy" {
  application_id = azuread_application.api.id
  display_name   = "legacy-client"
  # end_date_relative is deprecated in azuread 3.x; derive end_date with timeadd()
  end_date = timeadd(time_rotating.legacy.id, "2880h") # 120 days, overlaps the 90-day rotation

  rotate_when_changed = {
    rotation = time_rotating.legacy.id
  }

  lifecycle {
    create_before_destroy = true
  }
}

resource "azurerm_key_vault_secret" "legacy" {
  name         = "contoso-api-client-secret"
  value        = azuread_application_password.legacy.value
  key_vault_id = var.key_vault_id
}
```

## 以 Azure CLI 逐步設定

僅供說明。未經審查，請勿在生產租用戶執行。

```bash
# Create the app registration (single tenant, v2.0 access tokens)
az ad app create \
  --display-name contoso-api \
  --sign-in-audience AzureADMyOrg \
  --requested-access-token-version 2 \
  --service-management-reference CHG-0001

# Set the Application ID URI to api://<client-id>
az ad app update \
  --id 00000000-0000-0000-0000-000000000000 \
  --identifier-uris api://00000000-0000-0000-0000-000000000000

# Create the service principal in the home tenant
az ad sp create --id 00000000-0000-0000-0000-000000000000

# Add a GitHub Actions federated credential
az ad app federated-credential create \
  --id 00000000-0000-0000-0000-000000000000 \
  --parameters credential.json
```

`credential.json`：

```json
{
  "name": "github-contoso-api-production",
  "issuer": "https://token.actions.githubusercontent.com",
  "subject": "repo:contoso/contoso-api:environment:production",
  "description": "GitHub Actions, production environment",
  "audiences": ["api://AzureADTokenExchange"]
}
```

CLI 沒有設定 SPA redirect URI 的旗標；可行做法請參閱 [Redirect URI](/docs/cloud/azure/identity-security/redirect-uris)。

## 在程式碼中使用註冊

### 以 OIDC 執行 GitHub Actions

說明用的 workflow。`AZURE_CLIENT_ID`、`AZURE_TENANT_ID` 和 `AZURE_SUBSCRIPTION_ID` 是存放為 GitHub secrets 的識別碼；當中沒有 client secret。

```yaml
name: deploy
on:
  push:
    branches: [main]

permissions:
  id-token: write
  contents: read

jobs:
  deploy:
    runs-on: ubuntu-latest
    environment: production
    steps:
      - uses: azure/login@v2
        with:
          client-id: ${{ secrets.AZURE_CLIENT_ID }}
          tenant-id: ${{ secrets.AZURE_TENANT_ID }}
          subscription-id: ${{ secrets.AZURE_SUBSCRIPTION_ID }}
      - run: az account show
```

`environment: production` 這一行令權杖主體成為 `repo:contoso/contoso-api:environment:production`。

### 保護 API（ASP.NET Core）

說明用，使用 Microsoft.Identity.Web。API 接受發給自己受眾的 v2.0 權杖，並要求 `Orders.Read` scope。

```csharp
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.Identity.Web;
using Microsoft.Identity.Web.Resource;

var builder = WebApplication.CreateBuilder(args);

builder.Services
    .AddAuthentication(JwtBearerDefaults.AuthenticationScheme)
    .AddMicrosoftIdentityWebApi(builder.Configuration.GetSection("AzureAd"));
builder.Services.AddAuthorization();

var app = builder.Build();
app.UseAuthentication();
app.UseAuthorization();

app.MapGet("/orders", (HttpContext context) =>
{
    context.VerifyUserHasAnyAcceptedScope("Orders.Read");
    return Results.Ok(new[] { "order-1", "order-2" });
}).RequireAuthorization();

app.Run();
```

`appsettings.json`（只有識別碼，沒有機密）：

```json
{
  "AzureAd": {
    "Instance": "https://login.microsoftonline.com/",
    "TenantId": "11111111-1111-1111-1111-111111111111",
    "ClientId": "00000000-0000-0000-0000-000000000000"
  }
}
```

### 憑證認證（Node.js）

說明用，使用 `@azure/identity`。從 Key Vault 或掛載的檔案載入憑證；切勿提交到版本控制。

```javascript
import { ClientCertificateCredential } from "@azure/identity";

const credential = new ClientCertificateCredential(
  process.env.AZURE_TENANT_ID,
  process.env.AZURE_CLIENT_ID,
  { certificatePath: "/mnt/secrets/contoso-api.pem" }
);

const token = await credential.getToken("api://00000000-0000-0000-0000-000000000000/.default");
```

## 限制

| 項目 | 上限 | 來源 |
| --- | --- | --- |
| 非管理員使用者可建立的 Entra 資源 | 250，包括已軟刪除的物件 | Directory service limits |
| 每個應用程式的擁有者 | 100 | Directory service limits |
| 每個應用程式的 app role 加 scope | 700 個權限定義 | Directory service limits |
| Manifest 項目 | 1,200 | Directory service limits |
| 每個使用者、群組或 service principal 的 app role 指派 | 1,500 | Directory service limits |
| Client secret 有效期 | 最長 24 個月，建議少於 12 個月 | Add credentials 文件 |
| 每個應用程式或 user-assigned managed identity 的 federated identity credential | 20 | Workload identity federation 文件 |
| FIC audience | 一個值，最多 600 個字元 | Workload identity federation 文件 |
| FIC 名稱 | 3 至 120 個字元，不可更改 | Workload identity federation 文件 |
| `identifierUris` 長度 | 255 個字元（公司或學校應用程式），120 個字元及 50 個 URI（包含個人帳戶） | Supported account type validation |
| 要求的 API 權限 | 跨 50 個 API 共 400 個權限（公司或學校應用程式），200 個（包含個人帳戶） | Supported account type validation |
| Client secret（包含個人帳戶） | 2 | Supported account type validation |
| Redirect URI | 256（公司或學校應用程式）或 100（包含個人帳戶） | Redirect URI restrictions |

## 費用注意事項

- 官方文件中找不到 app registration、service principal 或 federated credential 的獨立收費；它們隨每個 Entra 租用戶提供。
- 以群組指派到 enterprise app 需要 Microsoft Entra ID P1 或 P2。
- Workload identity（service principal）的 Conditional Access 需要 Microsoft Entra Workload ID Premium。
- App management policies（憑證限制）需要 premium 授權。
- Key Vault 中的憑證及 Key Vault 操作由 Key Vault 計費。最新價格請查閱 Azure 定價頁面。

## 安全最佳實踐

- 優先使用 managed identity，其次是 federated credential，再其次是憑證。避免使用 client secret。
- 不要把 secret 和憑證放進版本控制。把它們存放在 Key Vault 並以參照方式使用。在文件和工單中，以 `<client-secret>` 表示。
- 除非你在開發 SaaS，否則使用單一租用戶（`AzureADMyOrg`）。
- 把 `requestedAccessTokenVersion` 設為 2，並在 API 中驗證簽發者、受眾及簽章。
- 只要求最小權限；定期檢查並移除不用的權限。
- 只允許使用者同意已驗證發行者的應用程式，並開啟 admin consent workflow。
- 保持 app instance property lock 開啟。
- 至少有兩位擁有者，並記錄 service management reference。
- 如只應讓部分使用者登入，請在 service principal 開啟 **Assignment required**。
- 每個環境使用獨立註冊，避免測試變更影響生產環境。
- 檢視 service principal 的登入記錄，並為即將到期的憑證設定警示。

## 疑難排解

| 錯誤 | 意思 | 修正 |
| --- | --- | --- |
| `AADSTS7000215` | Client secret 無效 | 確認傳送的是 secret 值而不是 secret ID，並且使用了正確的應用程式。 |
| `AADSTS7000222` | Client secret 已過期 | 建立新憑證、更新 Key Vault，並計劃改用憑證或 FIC。 |
| `AADSTS7000218` | 要求需要 `client_assertion` 或 `client_secret` | 應用程式是機密用戶端，但要求中沒有憑證。請設定一個，或刻意改用公用用戶端流程。 |
| `AADSTS700027` | Client assertion 的簽章驗證失敗 | 要求中的憑證與應用程式上載的不符。檢查指紋和到期日。 |
| `AADSTS700016` | 目錄中找不到應用程式 | Client ID 或租用戶錯誤，或該應用程式在該租用戶沒有 service principal。 |
| `AADSTS500011` | 租用戶中找不到資源主體 | API 的 service principal 在該處不存在，或 scope URI 錯誤。建立 service principal 或修正 URI。 |
| `AADSTS65001` | 使用者或管理員尚未同意 | 授予同意（內部 API 用管理員同意），或發出互動式要求。 |
| `AADSTS650056` | 應用程式設定錯誤 | 用戶端沒有列出該權限、缺少管理員同意，或應用程式識別碼錯誤。 |
| `AADSTS650057` | 資源無效 | 要求的資源不在用戶端的必要權限中。在 **API permissions** 加入。 |
| `AADSTS50194` | 應用程式不是多租用戶；不支援 `/common` | 使用 `https://login.microsoftonline.com/<tenant-id>/v2.0`。 |
| `AADSTS7000112` | 應用程式已停用 | 在 service principal 重新啟用登入，或查明停用原因。 |
| `AADSTS700025` | 公用用戶端傳送了憑證 | 移除 secret 或 assertion；如應用程式是機密用戶端，請關閉 **Allow public client flows**。 |
| GitHub `azure/login` 在權杖交換時失敗 | FIC 與 GitHub 權杖不符 | 逐字比對 issuer、subject 及 audience。確認 job 使用預期的 `environment`。 |
| Identifier URI 被拒 | 預設 identifier URI 原則 | 使用 `api://<client-id>`，或包含已驗證網域或租用戶 ID。 |

## 常見陷阱

| 陷阱 | 後果 | 避免方法 |
| --- | --- | --- |
| Client secret 被提交到 repo | 任何能存取 repo 的人都可以冒充該應用程式 | 使用 FIC 或 managed identity。掃描 repo 中的機密。如已洩漏，立即輪替。 |
| Secret 過期 | 生產環境中斷，出現 `AADSTS7000222` | 避免使用 secret；否則以 `time_rotating` 輪替並設定到期警示。 |
| 意外設為多租用戶 | 任何租用戶的使用者都可以登入和同意 | 除非需要多租用戶，否則使用 `AzureADMyOrg`。 |
| 用了 secret ID 而不是值 | `AADSTS7000215` | 建立時複製值；它只會顯示一次。 |
| v1 權杖配 v2 驗證 | API 中簽發者或受眾不符 | 在 API 註冊把 `requestedAccessTokenVersion` 設為 2。 |
| 權杖中群組太多 | 缺少群組 claim，出現超額 claim | 使用 `ApplicationGroup` 或 app roles。 |
| 多個環境共用一個註冊 | 同意或憑證變更令生產環境出錯 | 每個環境一個註冊。 |
| 只有一位擁有者 | 該人離職後應用程式成為孤兒 | 兩位或以上擁有者，加上自動化身分。 |

## 生產環境檢查清單

- [ ] 每個應用程式、每個環境一個註冊，命名一致。
- [ ] 除非需要多租用戶，`signInAudience` 為 `AzureADMyOrg`。
- [ ] Application ID URI 為 `api://<client-id>` 或使用已驗證網域。
- [ ] API 的 `requestedAccessTokenVersion` 為 2。
- [ ] 沒有 client secret；使用 managed identity、FIC 或憑證。
- [ ] 任何剩餘的 secret 都存放在 Key Vault、有效期少於 12 個月，並設有到期警示。
- [ ] 權限符合最小權限原則，並在需要時已授予管理員同意。
- [ ] 在適當情況下，service principal 已設定 **Assignment required**。
- [ ] 群組 claims 只限已指派的群組，或改用 app roles。
- [ ] 兩位或以上擁有者，並有 service management reference。
- [ ] 已啟用 app instance property lock。
- [ ] 註冊以 Terraform 或 Bicep 管理。

## 相關頁面

- [App Service 驗證](/docs/cloud/azure/identity-security/app-service-authentication)
- [App roles](/docs/cloud/azure/identity-security/app-roles)
- [Redirect URI](/docs/cloud/azure/identity-security/redirect-uris)
- [Microsoft Graph API](/docs/cloud/azure/identity-security/microsoft-graph-api)
- [Zero Trust](/docs/cloud/azure/identity-security/zero-trust)
- [Azure Web App](/docs/cloud/azure/app-service)

已於 2026 年 12 月對照官方文件核對。

## 參考資料

- [Application and service principal objects in Microsoft Entra ID](https://learn.microsoft.com/en-us/entra/identity-platform/app-objects-and-service-principals)
- [Quickstart: Register an application in Microsoft Entra ID](https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-register-app)
- [Validation differences by supported account types](https://learn.microsoft.com/en-us/entra/identity-platform/supported-accounts-validation)
- [Configure an application to expose a web API](https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-configure-app-expose-web-apis)
- [Restrictions on identifier URIs of Microsoft Entra applications](https://learn.microsoft.com/en-us/entra/identity-platform/identifier-uri-restrictions)
- [Add and manage application credentials in Microsoft Entra ID](https://learn.microsoft.com/en-us/entra/identity-platform/how-to-add-credentials)
- [Workload identity federation](https://learn.microsoft.com/en-us/entra/workload-id/workload-identity-federation)
- [Configure an app to trust an external identity provider](https://learn.microsoft.com/en-us/entra/workload-id/workload-identity-federation-create-trust)
- [Overview of permissions and consent in the Microsoft identity platform](https://learn.microsoft.com/en-us/entra/identity-platform/permissions-consent-overview)
- [Configure how users consent to applications](https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/configure-user-consent)
- [Access tokens in the Microsoft identity platform](https://learn.microsoft.com/en-us/entra/identity-platform/access-tokens)
- [Configure and manage optional claims](https://learn.microsoft.com/en-us/entra/identity-platform/optional-claims)
- [Configure group claims and app roles in tokens](https://learn.microsoft.com/en-us/security/zero-trust/develop/configure-tokens-group-claims-app-roles)
- [Microsoft Entra app manifest (Microsoft Graph format)](https://learn.microsoft.com/en-us/entra/identity-platform/reference-microsoft-graph-app-manifest)
- [How to configure app instance property lock](https://learn.microsoft.com/en-us/entra/identity-platform/howto-configure-app-instance-property-locks)
- [Microsoft Entra service limits and restrictions](https://learn.microsoft.com/en-us/entra/identity/users/directory-service-limits-restrictions)
- [Security best practices for application properties](https://learn.microsoft.com/en-us/entra/identity-platform/security-best-practices-for-app-registration)
- [Migrate applications away from secrets](https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/migrate-applications-from-secrets)
- [Use the Azure Login action with OpenID Connect](https://learn.microsoft.com/en-us/azure/developer/github/connect-from-azure-openid-connect)
- [Microsoft Entra authentication error codes](https://learn.microsoft.com/en-us/entra/identity-platform/reference-error-codes)
- [az ad app (Azure CLI)](https://learn.microsoft.com/en-us/cli/azure/ad/app?view=azure-cli-latest)
- [Terraform azuread_application](https://registry.terraform.io/providers/hashicorp/azuread/latest/docs/resources/application)
- [Terraform azuread_application_federated_identity_credential](https://registry.terraform.io/providers/hashicorp/azuread/latest/docs/resources/application_federated_identity_credential)
- [Terraform azuread_application_password](https://registry.terraform.io/providers/hashicorp/azuread/latest/docs/resources/application_password)
