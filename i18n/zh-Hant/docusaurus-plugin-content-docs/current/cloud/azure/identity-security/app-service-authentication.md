---
sidebar_position: 1
description: 說明 App Service 內建驗證（Easy Auth）如何以 Microsoft Entra ID 讓使用者登入、保護 API，並把身分資料傳給你的程式碼。
author: ShigureDD
tags:
  - Azure
  - App Service
  - Microsoft Entra ID
  - 驗證
  - 安全
keywords:
  - Easy Auth
  - App Service 驗證
  - authsettingsV2
  - X-MS-CLIENT-PRINCIPAL
  - Microsoft Entra ID
  - Terraform auth_settings_v2
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# App Service 驗證（Easy Auth）

App Service 驗證，一般稱為 **Easy Auth**，是 Azure App Service 和 Azure Functions 內建的登入層。它位於你的程式碼前面，與 Microsoft Entra ID（或其他身分識別提供者）溝通，再以 HTTP 標頭把已登入的使用者交給你的應用程式。你不用加入驗證程式庫，就可以保護網站或 API。

本頁只涵蓋 Microsoft Entra ID 提供者。app registration 本身請參閱 [App registration](/docs/cloud/azure/identity-security/app-registration)；回呼 URL 的規則請參閱 [Redirect URI](/docs/cloud/azure/identity-security/redirect-uris)。

## 它做甚麼

- 以已設定的提供者驗證使用者和用戶端。
- 驗證、儲存及重新整理權杖。
- 以 cookie 管理已驗證的工作階段。
- 把身分資料注入請求標頭，供你的程式碼使用。

預設情況下它**只做驗證，不做授權**。除非你加上限制，否則租用戶內任何使用者都可以為這個應用程式取得權杖（請參閱[限制誰可以登入](#restrict-who-can-sign-in)）。

### 運作方式：Windows 與 Linux

| 平台 | 中介軟體如何運作 |
| --- | --- |
| Windows（程式碼部署，非容器） | 與應用程式在同一沙箱內的原生 IIS 模組。失敗請求追蹤會顯示為 `EasyAuthModule_32/64`。 |
| Linux 和容器 | 同一部 VM 上獨立、隔離的容器（Ambassador 模式），它把請求連同身分標頭轉送給你的應用程式。 |

兩種情況下，中介軟體都在你的程式碼之前執行，並在應用程式以外設定（入口網站、ARM、CLI 或 Terraform），所以不需要修改程式碼。

## 何時使用，何時不用

以下情況適合使用 Easy Auth：

- 你想以極少或零程式碼為內部網站或管理工具加上登入。
- 你的應用程式所用的技術堆疊沒有合適的 Entra 程式庫。
- 你保護的 API 只需要「來自我租用戶的有效權杖」加上簡單檢查。

以下情況改用 [Microsoft.Identity.Web](https://learn.microsoft.com/en-us/entra/msidweb/) 或 MSAL：

- 你需要在程式碼中做細緻的授權（原則、每個端點不同的 scope、累加式同意）。
- 你要代表使用者呼叫下游 API，並需要比權杖存放區更多的控制。
- 應用程式必須在 App Service 以外以同樣方式運作（本機、AKS、使用不同驗證方式的 Container Apps）。
- 你需要多租用戶的租用戶驗證。在多租用戶模式下，Easy Auth 不會驗證請求來自哪個租用戶。

| 問題 | Easy Auth | Microsoft.Identity.Web |
| --- | --- | --- |
| 程式碼修改 | 無 | NuGet 套件和啟動程式碼 |
| 可在 App Service 以外運作 | 否 | 是 |
| 驗證 `roles` 和 `scp` | 否（你的程式碼必須檢查） | 是，透過原則和屬性 |
| 權杖快取 | 權杖存放區（每個工作階段） | 記憶體內或分散式快取 |
| 可一併使用 | Microsoft.Identity.Web 可讀取 App Service 驗證標頭 | |

## 流程如何運作

```mermaid
sequenceDiagram
    participant B as Browser
    participant E as Easy Auth middleware
    participant A as Your app code
    participant M as Microsoft Entra ID
    B->>E: GET /orders (no session)
    E-->>B: 302 to Entra sign-in
    B->>M: Sign in
    M-->>B: Redirect to /.auth/login/aad/callback
    B->>E: Callback with code and id_token
    E->>M: Redeem code (client secret or assertion)
    E-->>B: Set session cookie, 302 to /orders
    B->>E: GET /orders (cookie)
    E->>A: Request plus X-MS-CLIENT-PRINCIPAL headers
    A-->>B: 200 OK
```

設定了用戶端密碼（或受控識別判斷提示）後，Easy Auth 會使用混合流程（`code id_token`），並可取得存取權杖。沒有密碼時，它會退回隱含流程（`id_token`），Microsoft 不建議這種做法。

## 重要概念

### authsettingsV2

目前的設定 API 是 `Microsoft.Web/sites/config/authsettingsV2`。部分工具仍會顯示舊的 V1 `authsettings` 格式，不要混用兩者。Azure CLI 的 `az webapp auth` 指令透過 `authV2` 延伸模組使用 V2 格式。

### Express 與現有 app registration

| 選項 | 會發生甚麼 | 適用情況 |
| --- | --- | --- |
| Express（建立新的） | 入口網站建立 app registration、加入回呼 URL，並把用戶端密碼存放在固定於位置的應用程式設定 `MICROSOFT_PROVIDER_AUTHENTICATION_SECRET`。 | 快速開始、概念驗證。 |
| 選擇現有 registration | 你提供用戶端 ID、簽發者和密碼設定名稱。 | 生產環境、IaC、每個位置或環境使用獨立 registration。 |

Express 設定會把簽發者設為舊式的 `https://sts.windows.net/` 格式。如要使用 v2.0 權杖，請改為 `https://login.microsoftonline.com/<tenant-id>/v2.0`。

### 未驗證的請求

| 動作 | 常見用途 |
| --- | --- |
| `RedirectToLoginPage`（HTTP 302） | 有瀏覽器使用者的網站 |
| `Return401` | 以 bearer 權杖呼叫的 API |
| `Return403` 或 `Return404` | 對未驗證的呼叫者隱藏應用程式 |
| `AllowAnonymous` | 由你的程式碼決定；如有工作階段或權杖，Easy Auth 仍會填入標頭 |

啟用 Easy Auth 後，即使「僅限 HTTPS」設定是關閉的，所有 HTTP 請求都會重新導向到 HTTPS。你可以在 V2 設定中以 `requireHttps` 關閉這個行為，但不應這樣做。

### 端點

| 路徑 | 用途 |
| --- | --- |
| `/.auth/login/aad` | 開始登入。也接受帶有存取權杖的 POST（用戶端主導流程）。 |
| `/.auth/login/aad/callback` | 提供者回呼。這就是你要登記的 redirect URI。 |
| `/.auth/me` | 以 JSON 傳回工作階段的權杖和宣告。需要權杖存放區。 |
| `/.auth/refresh` | 重新整理提供者權杖。需要重新整理權杖（見下文）。 |
| `/.auth/logout` | 清除 cookie、刪除已儲存的權杖，並登出 Entra。除非你傳入 `post_logout_redirect_uri`，否則會重新導向到 `/.auth/logout/complete`。 |

`post_login_redirect_uri`（登入後要前往的位置）與提供者的 redirect URI 不同。登入後和登出後的目標必須在同一網域，或列在 **Allowed external redirect URLs** 中。

### 權杖存放區與身分標頭

權杖存放區會按工作階段快取權杖。如果你的程式碼需要 `/.auth/me`、權杖標頭或 `/.auth/refresh`，請開啟它。

| 標頭 | 內容 |
| --- | --- |
| `X-MS-CLIENT-PRINCIPAL` | Base64 JSON，包含 `auth_typ`、`name_typ`、`role_typ` 和 `claims`（`typ` 與 `val` 配對） |
| `X-MS-CLIENT-PRINCIPAL-ID` | 使用者物件 ID |
| `X-MS-CLIENT-PRINCIPAL-NAME` | 使用者名稱 |
| `X-MS-CLIENT-PRINCIPAL-IDP` | 提供者，Entra 為 `aad` |
| `X-MS-TOKEN-AAD-ID-TOKEN` | ID 權杖 |
| `X-MS-TOKEN-AAD-ACCESS-TOKEN` | 存取權杖（只在設定了用戶端密碼或判斷提示時提供） |
| `X-MS-TOKEN-AAD-EXPIRES-ON` | 存取權杖到期時間 |
| `X-MS-TOKEN-AAD-REFRESH-TOKEN` | 重新整理權杖（只在有 `offline_access` 時提供） |

App Service 會移除外部傳入請求中的這些標頭，所以在 Easy Auth 開啟時，用戶端無法自行注入。如果 Easy Auth 關閉，就沒有任何東西會移除它們；請參閱[常見陷阱](#common-pitfalls)。

如要取得重新整理權杖，請在登入參數加入 `offline_access`，例如在 `loginParameters` 中設定 `scope=openid profile email offline_access`。

### 允許的權杖對象與把應用程式當作 API 呼叫

用戶端可以用 `Authorization: Bearer <token>` 呼叫應用程式。Easy Auth 預設接受 `aud` 為應用程式用戶端 ID 的權杖。如果用戶端以 Application ID URI（例如 `api://00000000-0000-0000-0000-000000000000`）要求權杖，請把該 URI 加入 **Allowed token audiences**。

如要讓用戶端要求 scope，請打開 app registration，前往 **Expose an API**，設定 Application ID URI，再加入例如 `user_impersonation` 的 scope。詳情請參閱 [App registration](/docs/cloud/azure/identity-security/app-registration) 頁面。

你可以為 API 呼叫者加上的內建檢查（只能透過 ARM 或 REST，位於 `defaultAuthorizationPolicy` 之下）：

- `allowedApplications`：允許的用戶端 ID，對照 `appid` 或 `azp` 檢查。
- `allowedPrincipals.identities`：允許的物件 ID，對照 `oid` 檢查。
- 應用程式設定 `WEBSITE_AUTH_AAD_ALLOWED_TENANTS`：允許的租用戶 ID。
- 應用程式設定 `WEBSITE_AUTH_AAD_REQUIRE_CLIENT_SERVICE_PRINCIPAL`：要求存在 `oid` 宣告。

未通過這些檢查的請求會得到 HTTP 403。

對於 daemon 用戶端，請定義 app role，以應用程式權限授予，並給予管理員同意。權杖會帶有 `roles` 宣告，但 **Easy Auth 不會驗證 roles**，你的程式碼必須自行驗證。

### 排除路徑

排除路徑可用於健康探查或公開資源，例如 `/health` 或 `/public/*`。可在 V2 設定的 `globalValidation.excludedPaths`、檔案式設定、`az webapp auth update --excluded-paths`，或 Terraform 的 `excluded_paths` 中設定。

### 限制誰可以登入 {#restrict-who-can-sign-in}

1. 在 **Enterprise applications** 中打開 service principal，把 **Assignment required?** 設為 **Yes**。
2. 指派使用者或群組。以群組指派需要 Microsoft Entra ID P1 或 P2，而且不支援巢狀群組。
3. 可選擇定義 [app role](/docs/cloud/azure/identity-security/app-roles)，並在程式碼中檢查 `roles` 宣告。

未獲指派的使用者在登入時會得到 `AADSTS50105`。

### 以受控識別呼叫下游服務

Easy Auth 處理傳入的身分。對 Key Vault、Azure SQL、Storage 或 Microsoft Graph 的傳出呼叫，請為應用程式指派受控識別，並使用 `DefaultAzureCredential` 或 `ManagedIdentityCredential`。把密碼存為 [Key Vault 參考](https://learn.microsoft.com/en-us/azure/app-service/app-service-key-vault-references)，例如 `@Microsoft.KeyVault(SecretUri=https://kv-contoso.vault.azure.net/secrets/contoso-api)`。App Service 會快取參考的值，每 24 小時重新擷取一次，或在設定變更後立即重新擷取。Azure SQL 請參閱 [Azure SQL](/docs/cloud/azure/azure-sql)。

你也可以用受控識別取代 Easy Auth 的用戶端密碼（只限員工租用戶）：

1. 建立使用者指派的受控識別，並只指派給這個應用程式。
2. 在 app registration 上加入信任該識別的同盟身分識別憑證。
3. 加入固定於位置的應用程式設定 `OVERRIDE_USE_MI_FIC_ASSERTION_CLIENTID`，值為受控識別的**用戶端 ID**（不是 app registration 的）。
4. 把 **Client secret setting name** 設為 `OVERRIDE_USE_MI_FIC_ASSERTION_CLIENTID`。

### 部署位置與自訂網域

回呼 URL 是根據瀏覽器使用的主機名稱組成的。每個主機都需要在 app registration 上有自己的 redirect URI：

| 主機 | 要登記的 redirect URI |
| --- | --- |
| 生產環境預設主機 | `https://contoso-web.azurewebsites.net/.auth/login/aad/callback` |
| 預備（staging）位置 | `https://contoso-web-staging.azurewebsites.net/.auth/login/aad/callback` |
| 自訂網域 | `https://app.contoso.com/.auth/login/aad/callback` |

請從入口網站複製真正的預設主機名稱；以唯一預設主機名稱建立的應用程式使用不同的格式。Microsoft 建議每個位置使用獨立的 app registration，避免權限和同意在環境之間互相影響。交換時會套用目標位置的驗證設定；當其中一個位置啟用了驗證，便不能使用預覽交換。

在 Azure Front Door 或其他反向代理之後，請把轉送代理慣例設為 `Standard`，讓 Easy Auth 根據 `X-Forwarded-Host` 組成回呼 URL。可使用 `az webapp auth update --proxy-convention Standard`，或 Terraform 的 `forward_proxy_convention`。並為驗證路徑停用快取。

## 在入口網站逐步設定

1. 先建立 app registration（或讓 Express 建立）。請參閱 [App registration](/docs/cloud/azure/identity-security/app-registration)。
2. 在 Web 應用程式中打開 **Settings > Authentication > Add identity provider**，選擇 **Microsoft**。
3. 選擇 **Workforce configuration (current tenant)**，然後建立新的 registration 或選擇現有的。
4. 把 **Restrict access** 設為 **Require authentication**，網站選擇 **HTTP 302**，API 選擇 **HTTP 401**。
5. 如果你的程式碼會讀取權杖，請開啟權杖存放區。
6. 儲存；如果 Express 設定了舊式簽發者，請改為 v2.0 URL。
7. 為每個位置和自訂網域加入 redirect URI。
8. 在 **Enterprise applications** 中把 **Assignment required?** 設為 **Yes**，並指派使用者或群組。

## 以 Terraform 逐步設定

僅供說明。範例使用 azurerm `~> 5.16` 和 azuread `~> 3.10`，部署在東亞（香港），並以受控識別同盟憑證取代用戶端密碼。請勿直接套用。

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

data "azuread_client_config" "current" {}

resource "azurerm_resource_group" "web" {
  name     = "rg-contoso-web-eas"
  location = "East Asia"
}

resource "azurerm_service_plan" "web" {
  name                = "asp-contoso-web"
  resource_group_name = azurerm_resource_group.web.name
  location            = azurerm_resource_group.web.location
  os_type             = "Linux"
  sku_name            = "P0v3"
}

# 只用作 Easy Auth 用戶端判斷提示的識別
resource "azurerm_user_assigned_identity" "easyauth" {
  name                = "id-contoso-web-easyauth"
  resource_group_name = azurerm_resource_group.web.name
  location            = azurerm_resource_group.web.location
}

resource "azuread_application_registration" "web" {
  display_name                       = "contoso-web"
  sign_in_audience                   = "AzureADMyOrg"
  requested_access_token_version     = 2
  implicit_id_token_issuance_enabled = true # 混合流程會傳回 id_token
}

# 信任受控識別，而不是使用用戶端密碼
resource "azuread_application_federated_identity_credential" "easyauth" {
  application_id = azuread_application_registration.web.id
  display_name   = "easyauth-managed-identity"
  audiences      = ["api://AzureADTokenExchange"]
  issuer         = "https://login.microsoftonline.com/${data.azuread_client_config.current.tenant_id}/v2.0"
  subject        = azurerm_user_assigned_identity.easyauth.principal_id
}

resource "azurerm_linux_web_app" "web" {
  name                = "contoso-web"
  resource_group_name = azurerm_resource_group.web.name
  location            = azurerm_service_plan.web.location
  service_plan_id     = azurerm_service_plan.web.id
  https_only          = true

  identity {
    type         = "UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.easyauth.id]
  }

  site_config {}

  app_settings = {
    OVERRIDE_USE_MI_FIC_ASSERTION_CLIENTID = azurerm_user_assigned_identity.easyauth.client_id
  }

  sticky_settings {
    app_setting_names = ["OVERRIDE_USE_MI_FIC_ASSERTION_CLIENTID"]
  }

  auth_settings_v2 {
    auth_enabled           = true
    require_authentication = true
    unauthenticated_action = "RedirectToLoginPage"
    default_provider       = "azureactivedirectory"
    excluded_paths         = ["/health"]
    require_https          = true

    active_directory_v2 {
      client_id                  = azuread_application_registration.web.client_id
      tenant_auth_endpoint       = "https://login.microsoftonline.com/${data.azuread_client_config.current.tenant_id}/v2.0/"
      client_secret_setting_name = "OVERRIDE_USE_MI_FIC_ASSERTION_CLIENTID"
      allowed_audiences          = ["api://${azuread_application_registration.web.client_id}"]
      login_parameters = {
        scope = "openid profile email offline_access"
      }
    }

    login {
      token_store_enabled          = true
      token_refresh_extension_time = 72
    }
  }
}

# 獨立資源可避免應用程式與 registration 之間的相依循環
resource "azuread_application_redirect_uris" "web" {
  application_id = azuread_application_registration.web.id
  type           = "Web"
  redirect_uris = [
    "https://${azurerm_linux_web_app.web.default_hostname}/.auth/login/aad/callback",
    "https://app.contoso.com/.auth/login/aad/callback",
  ]
}

# 與上方 allowed_audiences 對應的 Application ID URI
resource "azuread_application_identifier_uri" "web" {
  application_id = azuread_application_registration.web.id
  identifier_uri = "api://${azuread_application_registration.web.client_id}"
}

resource "azuread_service_principal" "web" {
  client_id                    = azuread_application_registration.web.client_id
  app_role_assignment_required = true
}
```

注意事項：

- `azuread_application_redirect_uris` 配合 `azuread_application_registration` 使用，不能配合 `azuread_application`。
- `client_secret_setting_name` 必須指向 `app_settings` 中存在的設定。
- 在 azurerm 5.16 中，`active_directory_v2` 的 `allowed_audiences` 是選用參數。當用戶端以 Application ID URI 索取權杖時便應設定，並在 registration 上公開該 URI（此處使用 `azuread_application_identifier_uri`）。如果你在 Terraform 以外更改對象，例如使用 `az webapp auth microsoft update --allowed-token-audiences`，下一次 `terraform plan` 會顯示漂移。
- 部署位置需要重複設定同盟憑證和 redirect URI；更好的做法是為該位置建立獨立的 registration。

提供者設定的 CLI 對應做法（僅供說明，需要 `authV2` 延伸模組）：

```bash
az webapp auth microsoft update \
  --resource-group rg-contoso-web-eas \
  --name contoso-web \
  --client-id 00000000-0000-0000-0000-000000000000 \
  --issuer https://login.microsoftonline.com/11111111-1111-1111-1111-111111111111/v2.0 \
  --client-secret-setting-name OVERRIDE_USE_MI_FIC_ASSERTION_CLIENTID \
  --allowed-token-audiences api://00000000-0000-0000-0000-000000000000

az webapp auth update \
  --resource-group rg-contoso-web-eas \
  --name contoso-web \
  --enabled true \
  --action RedirectToLoginPage \
  --enable-token-store true \
  --excluded-paths /health
```

## 在程式碼中讀取主體

### ASP.NET Core

僅供說明的最小 API，用來解碼 `X-MS-CLIENT-PRINCIPAL`。只有在應用程式啟用了 Easy Auth 時才可信任這個標頭。

```csharp
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

var builder = WebApplication.CreateBuilder(args);
var app = builder.Build();

app.MapGet("/me", (HttpRequest request) =>
{
    var header = request.Headers["X-MS-CLIENT-PRINCIPAL"].ToString();
    if (string.IsNullOrEmpty(header))
    {
        return Results.Unauthorized();
    }

    var json = Encoding.UTF8.GetString(Convert.FromBase64String(header));
    var principal = JsonSerializer.Deserialize<ClientPrincipal>(json);
    if (principal is null)
    {
        return Results.Unauthorized();
    }

    var claims = principal.Claims ?? new List<ClientPrincipalClaim>();
    var name = claims.FirstOrDefault(c => c.Type == principal.NameType)?.Value;
    var roles = claims.Where(c => c.Type == principal.RoleType).Select(c => c.Value).ToArray();

    // Easy Auth 不會檢查 roles，要在這裏檢查。
    if (!roles.Contains("Orders.Read"))
    {
        return Results.Forbid();
    }

    return Results.Ok(new { name, roles });
});

app.Run();

public record ClientPrincipalClaim(
    [property: JsonPropertyName("typ")] string Type,
    [property: JsonPropertyName("val")] string Value);

public record ClientPrincipal(
    [property: JsonPropertyName("auth_typ")] string AuthType,
    [property: JsonPropertyName("name_typ")] string NameType,
    [property: JsonPropertyName("role_typ")] string RoleType,
    [property: JsonPropertyName("claims")] List<ClientPrincipalClaim>? Claims);
```

在真實應用程式中，`Results.Forbid()` 需要已登記的驗證配置；在純 Easy Auth 應用程式中，請改為傳回 `Results.StatusCode(403)`。如果你已經使用 Microsoft.Identity.Web，它可以替你讀取 App Service 驗證標頭。

### Node.js

僅供說明的 Express 處理常式：

```javascript
import express from "express";

const app = express();

app.get("/me", (req, res) => {
  const header = req.get("x-ms-client-principal");
  if (!header) {
    return res.status(401).end();
  }

  const principal = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
  const claims = principal.claims ?? [];
  const name = claims.find((c) => c.typ === principal.name_typ)?.val;
  const roles = claims.filter((c) => c.typ === principal.role_typ).map((c) => c.val);

  // Easy Auth 不會檢查 roles，要在這裏檢查。
  if (!roles.includes("Orders.Read")) {
    return res.status(403).end();
  }

  return res.json({ name, roles });
});

app.listen(process.env.PORT || 8080);
```

### 以受控識別呼叫 Key Vault（Node.js）

```javascript
import { DefaultAzureCredential } from "@azure/identity";
import { SecretClient } from "@azure/keyvault-secrets";

// 僅供說明。使用使用者指派的識別時，請傳入它的用戶端 ID。
const credential = new DefaultAzureCredential({
  managedIdentityClientId: process.env.AZURE_CLIENT_ID,
});
const client = new SecretClient("https://kv-contoso.vault.azure.net", credential);
const secret = await client.getSecret("contoso-api");
```

## 限制

| 項目 | 限制 | 來源 |
| --- | --- | --- |
| 工作階段 cookie 存留期（預設） | 8 小時（`cookie_expiration_time` 預設 `08:00:00`） | App Service OAuth 權杖文件、azurerm 文件 |
| 權杖重新整理寬限期（預設） | 72 小時 | App Service OAuth 權杖文件 |
| `allowedPrincipals.identities` | 合共 500 個字元 | Entra 提供者文件 |
| `WEBSITE_AUTH_AAD_ALLOWED_TENANTS` | 最多 10 個租用戶 ID | Entra 提供者文件 |
| 每個 app registration 的 redirect URI | 256 個（只限公司或學校帳戶）或 100 個（包含個人帳戶） | Redirect URI 限制文件 |
| 部署位置主機名稱 | 網站名稱最多 40 個字元，位置名稱最多 19 個字元 | 部署位置文件 |
| 預覽交換 | 其中一個位置啟用驗證時不可用 | 部署位置文件 |
| JWT 中的群組 | 200 個，超過後改用超額宣告 | 群組宣告文件 |

## 費用注意事項

- Easy Auth 是 App Service 和 Azure Functions 的一部分。我找不到它的獨立計費項目；你照常支付 App Service 方案費用。
- 以群組指派到企業應用程式需要 Microsoft Entra ID P1 或 P2。
- 針對使用者的 Conditional Access 需要 Entra ID P1 或以上。針對工作負載識別的 Conditional Access 需要 Microsoft Entra Workload ID Premium。
- Key Vault 參考和受控識別會產生 Key Vault 作業，按作業計費。請在 Azure 定價頁面查看目前價格。

## 安全最佳做法

- 以受控識別同盟憑證或憑證取代用戶端密碼。如果必須使用密碼，請存放在 Key Vault 並以參考方式使用。
- 把簽發者設為 v2.0 端點，並在 registration 上把 `requestedAccessTokenVersion` 設為 2。
- 開啟 **Assignment required** 並指派群組，或在程式碼中檢查 app role。
- API 傳回 401。不要讓 API 呼叫者依賴 cookie。
- 在程式碼中驗證 `roles` 或 `scp`，Easy Auth 不會驗證。
- 如果程式碼不需要權杖，請保持權杖存放區關閉。
- 每個位置或環境使用獨立的 app registration。
- 保持 `requireHttps` 開啟，並為應用程式開啟僅限 HTTPS。
- 只在必要時固定執行階段版本，並定期檢視；預設的 `~1` 會取得修正。

## 疑難排解

| 症狀 | 可能原因 | 修正方法 |
| --- | --- | --- |
| 登入後出現 `AADSTS50011` | 這個主機的回呼 URL 未登記 | 把 `https://<host>/.auth/login/aad/callback` 加為 Web redirect URI。請參閱 [Redirect URI](/docs/cloud/azure/identity-security/redirect-uris)。 |
| `AADSTS50105` | 已開啟 Assignment required，而使用者未獲指派 | 把使用者或群組指派到企業應用程式。 |
| `AADSTS700054`（未啟用 `id_token`） | registration 上關閉了 ID 權杖簽發 | 在 Web 平台啟用 ID 權杖，以支援混合流程。 |
| `AADSTS7000215` 或 `AADSTS7000222` | 用戶端密碼錯誤或已過期 | 在 Key Vault 輪替密碼，或改用受控識別憑證。 |
| 權杖有效但 API 傳回 401 | `aud` 是 App ID URI，但只允許用戶端 ID | 把 App ID URI 加入允許的權杖對象。 |
| API 傳回 403 | 未通過 `allowedApplications`、`allowedPrincipals` 或租用戶檢查 | 檢查呼叫者的 `appid`、`azp`、`oid` 和 `tid`。 |
| `/.auth/me` 沒有傳回內容 | 權杖存放區已關閉 | 開啟權杖存放區。 |
| 沒有存取權杖標頭 | 未設定用戶端密碼或判斷提示 | 設定密碼設定或受控識別設定。 |
| `/.auth/refresh` 失敗 | 沒有重新整理權杖 | 在登入 scope 加入 `offline_access`。 |
| Front Door 後出現重新導向迴圈 | 回呼 URL 以 App Service 主機組成 | 把轉送代理慣例設為 `Standard`，並為 `/.auth/*` 停用快取。 |

## 常見陷阱 {#common-pitfalls}

| 陷阱 | 會發生甚麼 | 如何避免 |
| --- | --- | --- |
| 自訂網域或位置缺少 redirect URI | 只在該主機出現 `AADSTS50011` | 每個主機登記一個回呼，或每個位置使用一個 registration。 |
| API 使用 cookie 驗證 | 用戶端得到指向 HTML 登入頁的 302 | API 使用 `Return401` 和 bearer 權杖。 |
| Easy Auth 關閉時仍信任 `X-MS-CLIENT-PRINCIPAL` | 任何人都可以傳送該標頭冒充使用者 | 只在 Easy Auth 開啟時讀取標頭，並限制網絡存取。 |
| 以為 Easy Auth 會檢查 roles | 租用戶內每個使用者都能進入 | 開啟 Assignment required，並在程式碼中檢查 roles。 |
| 保留 Express 的舊式簽發者 | 取得 v1 權杖，並出現令人困惑的對象錯誤 | 使用 `https://login.microsoftonline.com/<tenant-id>/v2.0`。 |
| 多個位置共用一個 registration | 測試時的變更會影響生產環境的同意 | 每個位置使用獨立 registration。 |
| 以為有多租用戶的租用戶檢查 | 任何租用戶的使用者都能登入 | 使用 `WEBSITE_AUTH_AAD_ALLOWED_TENANTS`，或在程式碼中驗證 `tid`。 |

## 生產環境檢查清單

- [ ] 簽發者是你租用戶的 v2.0 端點。
- [ ] 用戶端密碼已由受控識別憑證或憑證取代，或密碼是 Key Vault 參考。
- [ ] 每個主機（預設、位置、自訂網域）都已登記 redirect URI，全部使用 HTTPS。
- [ ] 未驗證動作在網站為 302，在 API 為 401。
- [ ] 已開啟 Assignment required，並已指派群組。
- [ ] 程式碼會檢查 roles 或 scope。
- [ ] 如果用戶端使用 App ID URI，允許的權杖對象已包含它。
- [ ] 只在需要時開啟權杖存放區。
- [ ] 排除路徑只涵蓋健康探查。
- [ ] 如果應用程式位於 Front Door 或 Application Gateway 之後，已設定轉送代理慣例。
- [ ] 下游呼叫使用受控識別。
- [ ] 設定存放在 Terraform 或 Bicep 中，而不是只在入口網站。

## 相關頁面

- [App registration](/docs/cloud/azure/identity-security/app-registration)
- [App role](/docs/cloud/azure/identity-security/app-roles)
- [Redirect URI](/docs/cloud/azure/identity-security/redirect-uris)
- [Microsoft Graph API](/docs/cloud/azure/identity-security/microsoft-graph-api)
- [Zero Trust](/docs/cloud/azure/identity-security/zero-trust)
- [Azure Web App](/docs/cloud/azure/app-service)
- [API Management](/docs/cloud/azure/api-management-service)

已於 2026 年 12 月對照官方文件檢查。

## 參考資料

- [Authentication and authorization in Azure App Service and Azure Functions](https://learn.microsoft.com/en-us/azure/app-service/overview-authentication-authorization)
- [Configure App Service or Azure Functions to use Microsoft Entra sign-in](https://learn.microsoft.com/en-us/azure/app-service/configure-authentication-provider-aad)
- [Work with user identities in App Service authentication](https://learn.microsoft.com/en-us/azure/app-service/configure-authentication-user-identities)
- [Work with OAuth tokens in App Service authentication](https://learn.microsoft.com/en-us/azure/app-service/configure-authentication-oauth-tokens)
- [Customize sign-in and sign-out in App Service authentication](https://learn.microsoft.com/en-us/azure/app-service/configure-authentication-customize-sign-in-out)
- [File-based configuration in App Service authentication](https://learn.microsoft.com/en-us/azure/app-service/configure-authentication-file-based)
- [Manage the API and runtime versions of App Service authentication](https://learn.microsoft.com/en-us/azure/app-service/configure-authentication-api-version)
- [Use Key Vault references in App Service](https://learn.microsoft.com/en-us/azure/app-service/app-service-key-vault-references)
- [Set up staging environments in App Service](https://learn.microsoft.com/en-us/azure/app-service/deploy-staging-slots)
- [Restrict a Microsoft Entra app to a set of users](https://learn.microsoft.com/en-us/entra/identity-platform/howto-restrict-your-app-to-a-set-of-users)
- [Assign users and groups to an application](https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/assign-user-or-group-access-portal)
- [az webapp auth (Azure CLI)](https://learn.microsoft.com/en-us/cli/azure/webapp/auth?view=azure-cli-latest)
- [az webapp auth microsoft (Azure CLI)](https://learn.microsoft.com/en-us/cli/azure/webapp/auth/microsoft?view=azure-cli-latest)
- [Microsoft Entra authentication error codes](https://learn.microsoft.com/en-us/entra/identity-platform/reference-error-codes)
- [Terraform azurerm_linux_web_app](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/linux_web_app)
- [Terraform azuread_application_redirect_uris](https://registry.terraform.io/providers/hashicorp/azuread/latest/docs/resources/application_redirect_uris)
