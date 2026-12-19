---
sidebar_position: 3
description: 在 Microsoft Entra 應用程式註冊中定義應用程式角色，將其指派給使用者、群組及用戶端應用程式，並在 ASP.NET Core 與 Node.js 中強制檢查 roles 宣告。
author: ShigureDD
tags:
  - Azure
  - Microsoft Entra ID
  - Authorization
  - Security
keywords:
  - app roles
  - roles claim
  - appRoleAssignment
  - assignment required
  - Microsoft.Identity.Web
  - jose
  - azuread_app_role_assignment
  - client credentials
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# App roles

App roles（應用程式角色）是我在 Azure 上為自己的 API 做粗粒度授權的方式。你只需在應用程式註冊上定義一次角色，
再指派給使用者、群組或用戶端應用程式，Microsoft Entra ID 就會把已指派的角色值放進 token 的 `roles` 宣告。
API 只需在已驗證的 token 中檢查一個字串：不用查資料庫，也不用對應群組 ID。

| 項目 | 值 |
| --- | --- |
| 角色定義位置 | 應用程式物件（app registration）上的 `appRoles` |
| 角色指派位置 | 定義角色的應用程式所屬的 service principal（Enterprise applications） |
| Token 宣告 | `roles`（字串陣列） |
| 可指派對象 | 使用者、群組（安全性群組）、service principal（用戶端應用程式、managed identity） |
| 下文使用的 Terraform provider | hashicorp/azuread `~> 3.10` |

已於 2026 年 12 月對照官方文件核實。

相關頁面：[App registration](/docs/cloud/azure/identity-security/app-registration) 介紹應用程式物件本身，
[App Service authentication](/docs/cloud/azure/identity-security/app-service-authentication)
則示範 Easy Auth 如何在應用程式前強制「需要指派」（assignment required）。

## 何時使用 app roles（以及何時不用）

| 機制 | 回答的問題 | 所在位置 | 適合 | 不適合 |
| --- | --- | --- | --- | --- |
| **App roles** | 「這個使用者或應用程式在*我的*應用程式內可以做甚麼？」 | 你的應用程式註冊 | `Orders.Read`、`Admin` 等角色，以及 daemon 的僅限應用程式權限 | 逐筆記錄的權限、全租用戶的分組 |
| **Scopes**（委派權限） | 「使用者允許這個用戶端代表他做甚麼？」 | API 上的 `oauth2PermissionScopes` | Web 應用程式或 SPA 的委派呼叫 | 決定使用者本身可以做甚麼（scope 是同意，不是角色） |
| **Groups 宣告** | 「這個使用者屬於哪些目錄群組？」 | 目錄群組 | 在多個應用程式之間重用現有群組 | 大型租用戶（overage）、可讀性（程式碼中出現 GUID） |
| **Azure RBAC** | 「這個主體可以對 Azure *資源*做甚麼？」 | Azure Resource Manager | 存取訂用帳戶、Key Vault、Storage、SQL 資料平面 | 你自己應用程式程式碼內的授權 |

我的經驗法則：scope 描述**用戶端**可以做甚麼，app role 描述**呼叫者**可以做甚麼。受保護的 API 通常兩者都檢查：
委派呼叫檢查 `scp`，僅限應用程式呼叫檢查 `roles`。不要用 app roles 做細粒度、逐物件的權限；
這些應留在你自己的資料存放區。

```mermaid
sequenceDiagram
    participant U as 使用者
    participant W as 位於 East Asia 的 Web 應用程式
    participant E as Microsoft Entra ID
    participant A as contoso-api
    U->>W: 登入
    W->>E: 授權碼請求，scope api://11111111-1111-1111-1111-111111111111/Orders.Access
    E->>E: 檢查指派與同意
    E-->>W: 含 scp 與 roles 的存取 token
    W->>A: GET /orders (Bearer token)
    A->>A: 驗證簽章、iss、aud，再檢查 roles
    A-->>W: 200 或 403
```

本頁範例中，`11111111-1111-1111-1111-111111111111` 代表 API 的應用程式（用戶端）ID。Application ID URI
採用建議的 `api://<client-id>` 格式，與 [應用程式註冊](/docs/cloud/azure/identity-security/app-registration)
一頁一致；`Orders.Access` 則是 API 公開的委派 scope（在第 8 節的 Terraform 中定義）。Web 應用程式請求
這個 scope；無論請求哪個 scope，`roles` claim 都來自使用者的 app role 指派。

## 1. 在應用程式註冊上定義角色

在入口網站：**App registrations** > 你的 API > **App roles** > **Create app role**。每個角色包含：

| 屬性 | 說明 |
| --- | --- |
| `displayName` | 顯示於指派及同意畫面。 |
| `allowedMemberTypes` | `User`（使用者與群組）、`Application`（用戶端應用程式，顯示為應用程式權限），或兩者皆可。 |
| `value` | 出現在 `roles` 宣告中的字串。不可含空格。請視為 API 契約。 |
| `id` | 必須保持不變的 GUID。只產生一次。 |
| `description` | 在指派及同意時顯示給管理員。 |
| `isEnabled` | 刪除角色前必須先設為 `false`（並儲存）。 |

應用程式資訊清單（`appRoles`）中的相同定義，僅供示意：

```json
"appRoles": [
  {
    "allowedMemberTypes": ["User"],
    "description": "Read orders in the back office",
    "displayName": "Orders reader",
    "id": "22222222-2222-2222-2222-222222222222",
    "isEnabled": true,
    "value": "Orders.Read"
  },
  {
    "allowedMemberTypes": ["Application"],
    "description": "Daemon apps that sync orders",
    "displayName": "Orders sync (app-only)",
    "id": "33333333-3333-3333-3333-333333333333",
    "isEnabled": true,
    "value": "Orders.Sync.All"
  }
]
```

Microsoft 建議為使用者和應用程式分別建立角色，避免把僅限應用程式的角色與已登入使用者可做的事混淆。
我也是這樣做：使用者角色像 `Orders.Read`，僅限應用程式的角色以 `.All` 結尾。

:::warning 刪除角色
已啟用的角色無法刪除。先把 `isEnabled` 設為 `false`、儲存，然後才移除。停用的角色不能再被指派，
但現有指派會保留，而且在移除這些指派之前，角色仍會繼續出現在 token 中。請先移除指派。
:::

## 2. 將角色指派給使用者與群組

在入口網站：**Enterprise applications** > 你的 API > **Users and groups** > **Add user/group**，
選擇主體和角色。

- 指派**群組**需要 Microsoft Entra ID P1 或 P2。免費方案只能直接指派使用者。
- **不支援巢狀群組**：只有被指派群組的直接成員才會取得角色。
- 如果應用程式沒有定義任何角色，指派會使用內建的「Default Access」角色，它只授予登入，
  不會產生 `roles` 宣告。

### Assignment required

預設情況下，租用戶中任何使用者都可以取得你應用程式的 token；未被指派的使用者只是沒有角色而已。
開啟 **Assignment required?**（Enterprise applications > Properties），Entra ID 就會拒絕向沒有指派的使用者
簽發 token。他們會收到 `AADSTS50105`，而不是一個沒有角色的 token。在 Graph PowerShell 中，這是
`appRoleAssignmentRequired` 屬性：

```powershell
# 僅供示意
Connect-MgGraph -Scopes "Application.ReadWrite.All"
Update-MgServicePrincipal -ServicePrincipalId 00000000-0000-0000-0000-000000000000 -AppRoleAssignmentRequired:$true
```

我會為每個內部業務應用程式開啟它。這樣「誰可以登入」就從程式碼移到目錄中，稽核人員可以直接看到。

## 3. 將角色指派給用戶端應用程式（僅限應用程式）

對於 `allowedMemberTypes` 包含 `Application` 的角色，用戶端應用程式會以**應用程式權限**請求：

1. 用戶端應用程式註冊 > **API permissions** > **Add a permission** > **My APIs** > 你的 API >
   **Application permissions** > 選擇 `Orders.Sync.All`。
2. 由管理員授予**管理員同意**（admin consent）。背後會建立一個從用戶端 service principal 指向你 API 的
   service principal 的 app role assignment。

透過 Microsoft Graph 以 `az rest` 做相同的指派（僅供示意；`resourceId` 是 API 的 service principal 物件 ID，
`principalId` 是用戶端 service principal 或 managed identity 的物件 ID）：

```bash
az rest --method POST \
  --uri "https://graph.microsoft.com/v1.0/servicePrincipals/00000000-0000-0000-0000-000000000000/appRoleAssignedTo" \
  --headers "Content-Type=application/json" \
  --body '{
    "principalId": "77777777-7777-7777-7777-777777777777",
    "resourceId": "00000000-0000-0000-0000-000000000000",
    "appRoleId": "33333333-3333-3333-3333-333333333333"
  }'
```

這也是為 **managed identity** 授予你 API 角色的方法：入口網站沒有對應畫面，請使用 Graph（如上）、
Graph PowerShell 或 Terraform。

## 4. Token 中的 roles 宣告

- 發給你 API 的**存取 token** 會同時包含使用者指派和僅限應用程式指派的 `roles`。
- 使用者登入定義角色的應用程式時，**ID token** 會包含 `roles`，這對本身就是資源的 Web 應用程式很方便。
- 僅限應用程式的 token（client credentials）有 `roles`，**沒有** `scp` 宣告。委派 token 有 `scp`，
  若使用者已被指派，也會有 `roles`。
- 角色在簽發 token 時評估。新的指派只會在用戶端取得**新** token 後才出現，所以快取中的 token
  （在其有效期內）仍帶有舊角色。

Daemon 存取 token 解碼後的示意：

```json
{
  "aud": "11111111-1111-1111-1111-111111111111",
  "iss": "https://login.microsoftonline.com/00000000-0000-0000-0000-000000000000/v2.0",
  "azp": "44444444-4444-4444-4444-444444444444",
  "roles": ["Orders.Sync.All"],
  "ver": "2.0"
}
```

## 5. 在 ASP.NET Core 中強制檢查角色

使用 Microsoft.Identity.Web（僅供示意，.NET 8 或以上）：

```csharp
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Authorization;
using Microsoft.Identity.Web;

var builder = WebApplication.CreateBuilder(args);

builder.Services
    .AddAuthentication(JwtBearerDefaults.AuthenticationScheme)
    .AddMicrosoftIdentityWebApi(builder.Configuration.GetSection("AzureAd"));

builder.Services.AddAuthorization(options =>
{
    // 列出的角色中任何一個即可。
    options.AddPolicy("OrdersReader", p => p.RequireRole("Orders.Read", "Orders.Admin"));
    // 只限僅限應用程式的呼叫者（daemon）。
    options.AddPolicy("OrdersSync", p => p.RequireRole("Orders.Sync.All"));
});

var app = builder.Build();
app.UseAuthentication();
app.UseAuthorization();

app.MapGet("/orders", () => Results.Ok(new[] { "order-1" }))
   .RequireAuthorization("OrdersReader");

app.MapPost("/orders/sync", () => Results.Accepted())
   .RequireAuthorization("OrdersSync");

app.Run();

// Controller 寫法也一樣：
[Authorize(Roles = "Orders.Admin")]
public class AdminController : Microsoft.AspNetCore.Mvc.ControllerBase { }
```

`appsettings.json`（驗證 token 不需要密碼）：

```json
{
  "AzureAd": {
    "Instance": "https://login.microsoftonline.com/",
    "TenantId": "00000000-0000-0000-0000-000000000000",
    "ClientId": "11111111-1111-1111-1111-111111111111"
  }
}
```

Microsoft.Identity.Web 也提供 `HttpContext.ValidateAppRole("Orders.Sync.All")`，以及用於檢查 scope 的
`[RequiredScope]` 屬性。如果 token 既沒有 `scp` 也沒有 `roles`，函式庫會以 `IDW10201`
（"Neither scope or roles claim was found in the bearer token"）拒絕。
如果 token 明明包含該角色但 `User.IsInRole` 回傳 false，請檢查角色宣告類型是否對應到 `roles`
（使用 Microsoft.Identity.Web 預設值時就是如此）。

## 6. 在 Node.js 中強制檢查角色

用 [jose](https://github.com/panva/jose)（v6，`createRemoteJWKSet` 與 `jwtVerify`）自行驗證 JWT，
再檢查 `roles`。Express 中介軟體示意：

```js
import express from "express";
import { createRemoteJWKSet, jwtVerify } from "jose";

const tenantId = "00000000-0000-0000-0000-000000000000";
const apiClientId = "11111111-1111-1111-1111-111111111111"; // v2 token 的 aud

const jwks = createRemoteJWKSet(
  new URL(`https://login.microsoftonline.com/${tenantId}/discovery/v2.0/keys`)
);

function requireRole(...allowed) {
  return async (req, res, next) => {
    const auth = req.headers.authorization ?? "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7) : null;
    if (!token) return res.status(401).json({ error: "missing_token" });
    try {
      const { payload } = await jwtVerify(token, jwks, {
        issuer: `https://login.microsoftonline.com/${tenantId}/v2.0`,
        audience: apiClientId,
      });
      const roles = Array.isArray(payload.roles) ? payload.roles : [];
      if (!allowed.some((r) => roles.includes(r))) {
        return res.status(403).json({ error: "insufficient_role" });
      }
      req.user = payload;
      return next();
    } catch {
      return res.status(401).json({ error: "invalid_token" });
    }
  };
}

const app = express();
app.get("/orders", requireRole("Orders.Read", "Orders.Admin"), (req, res) => res.json(["order-1"]));
app.post("/orders/sync", requireRole("Orders.Sync.All"), (req, res) => res.sendStatus(202));
app.listen(3000);
```

有兩個細節常常令人中招：v2.0 token 以 API 的 **client ID** 作為 `aud`，並使用 `.../v2.0` issuer；
v1.0 token 以 app ID URI 作為 `aud`，issuer 是 `https://sts.windows.net/` 加上租用戶 ID。
在 API 註冊上把 `requestedAccessTokenVersion` 設為 `2`，就只需處理一種格式
（見 [App registration](/docs/cloud/azure/identity-security/app-registration)）。

## 7. Daemon 範例：client credentials 與 `.default`

背景工作程式（例如 [以計時器觸發的 Azure Function](/docs/cloud/azure/function-app-cron-job)）
以 `.default` scope 為 API 請求 token，意思是「已授予我的所有應用程式權限」。優先使用 managed identity；
這個 MSAL Node 範例使用密碼只是為了示範結構（僅供示意）：

```js
import { ConfidentialClientApplication } from "@azure/msal-node";

const cca = new ConfidentialClientApplication({
  auth: {
    clientId: "44444444-4444-4444-4444-444444444444",
    authority: "https://login.microsoftonline.com/00000000-0000-0000-0000-000000000000",
    clientSecret: process.env.CLIENT_SECRET, // <client-secret> 來自 Key Vault，絕不寫在程式碼中
  },
});

const result = await cca.acquireTokenByClientCredential({
  scopes: ["api://11111111-1111-1111-1111-111111111111/.default"],
});
// result.accessToken 帶有 roles: ["Orders.Sync.All"]
```

使用 managed identity 與 `@azure/identity` 時，相同的呼叫是
`new DefaultAzureCredential().getToken("api://11111111-1111-1111-1111-111111111111/.default")`。

## 8. 以 Terraform 逐步設定

僅供示意，hashicorp/azuread `~> 3.10`。角色與 scope 的 ID 是預留值：真正的 ID 只產生一次
（`[guid]::NewGuid()`），之後永不更改。Application ID URI 以獨立的 `azuread_application_identifier_uri`
資源設為 `api://<client-id>`，因為用戶端 ID 要在應用程式建立後才存在。

像 `api://contoso-api` 這類易記的 URI 不含已驗證網域、租用戶 ID 或應用程式 ID，預設的 identifier URI
原則通常會拒絕。它之所以被接受，只是因為設定了 `requested_access_token_version = 2` 的應用程式預設豁免
這項檢查。建議使用 `api://<client-id>`（或已驗證網域），URI 就不必依賴這項豁免。

```hcl
terraform {
  required_providers {
    azuread = {
      source  = "hashicorp/azuread"
      version = "~> 3.10"
    }
  }
}

resource "azuread_application" "api" {
  display_name     = "contoso-api"
  sign_in_audience = "AzureADMyOrg"

  api {
    requested_access_token_version = 2

    oauth2_permission_scope {
      id                         = "66666666-6666-6666-6666-666666666666"
      value                      = "Orders.Access"
      type                       = "User"
      admin_consent_display_name = "Access orders"
      admin_consent_description  = "Allows the app to call contoso-api on behalf of the signed-in user."
      user_consent_display_name  = "Access your orders"
      user_consent_description   = "Allows the app to call contoso-api for you."
      enabled                    = true
    }
  }

  app_role {
    allowed_member_types = ["User"]
    description          = "Read orders in the back office"
    display_name         = "Orders reader"
    enabled              = true
    id                   = "22222222-2222-2222-2222-222222222222"
    value                = "Orders.Read"
  }

  app_role {
    allowed_member_types = ["Application"]
    description          = "Daemon apps that sync orders"
    display_name         = "Orders sync (app-only)"
    enabled              = true
    id                   = "33333333-3333-3333-3333-333333333333"
    value                = "Orders.Sync.All"
  }

  lifecycle {
    ignore_changes = [identifier_uris]
  }
}

# api://<client-id> 需要用戶端 ID，所以用獨立資源設定
resource "azuread_application_identifier_uri" "api" {
  application_id = azuread_application.api.id
  identifier_uri = "api://${azuread_application.api.client_id}"
}

resource "azuread_service_principal" "api" {
  client_id                    = azuread_application.api.client_id
  app_role_assignment_required = true
}

# 一個使用者
data "azuread_user" "alice" {
  user_principal_name = "alice@contoso.com"
}

resource "azuread_app_role_assignment" "alice_reader" {
  app_role_id         = azuread_service_principal.api.app_role_ids["Orders.Read"]
  principal_object_id = data.azuread_user.alice.object_id
  resource_object_id  = azuread_service_principal.api.object_id
}

# 一個群組（需要 Entra ID P1 或 P2；只限直接成員）
data "azuread_group" "backoffice" {
  display_name     = "sg-backoffice"
  security_enabled = true
}

resource "azuread_app_role_assignment" "backoffice_reader" {
  app_role_id         = azuread_service_principal.api.app_role_ids["Orders.Read"]
  principal_object_id = data.azuread_group.backoffice.object_id
  resource_object_id  = azuread_service_principal.api.object_id
}

# 用戶端應用程式或 managed identity（這就是應用程式權限的管理員同意）
data "azuread_service_principal" "sync_worker" {
  object_id = "77777777-7777-7777-7777-777777777777"
}

resource "azuread_app_role_assignment" "sync_worker" {
  app_role_id         = azuread_service_principal.api.app_role_ids["Orders.Sync.All"]
  principal_object_id = data.azuread_service_principal.sync_worker.object_id
  resource_object_id  = azuread_service_principal.api.object_id
}
```

執行 Terraform 的身分若是 service principal，需要 `AppRoleAssignment.ReadWrite.All` 加上 `Application.Read.All`
（或 `Application.ReadWrite.All` 等更廣的權限）；若是使用者，則需要 Application Administrator 角色。

## 限制

| 限制 | 值 | 說明 |
| --- | --- | --- |
| 每個應用程式或 service principal 的權限定義數量 | 預設 700 | 由 `appRoles` 與 `oauth2PermissionScopes` 共用；停用的角色也計算在內。超出會失敗並顯示 "exceeds the set maxValuesCount limit: 700 for property: Entitlement"。 |
| 應用程式資訊清單中的項目 | 1,200 | 另一項資訊清單限制。 |
| 角色 `value` | 不可含空格 | 使用點號，例如 `Orders.Read`。 |
| Groups 宣告出現 overage 前的上限（JWT） | 200 個群組 | 超過後，`groups` 會被 overage 指示取代，必須呼叫 Graph。App roles 沒有這個問題。 |
| Groups 宣告出現 overage 前的上限（SAML） | 150 個群組 | |
| 以群組為基礎的指派 | Entra ID P1 或 P2 | 不會套用巢狀群組成員資格。 |

## 費用注意事項

App roles 本身免費。將角色指派給**群組**，受惠的使用者需要 Microsoft Entra ID P1 或 P2；
直接指派使用者和 service principal 在免費方案即可使用。
哪些功能需要哪個方案，請參閱 [Microsoft Entra licensing](https://learn.microsoft.com/en-us/entra/fundamentals/licensing)，
目前價格請參閱該頁連結的 Microsoft Entra 價格頁面。

## 安全最佳實務

- 內部應用程式開啟 **Assignment required**。
- 使用者角色與僅限應用程式角色分開，並為僅限應用程式角色加上清楚的後綴。
- 讀取 `roles` 之前，一定要先驗證簽章、issuer、audience 和到期時間。
- 授權時優先使用 app roles 而非 `groups` 宣告：值可讀，也沒有 overage。
- 將角色指派給群組（需 P1）而非個人，並以存取權檢閱（access reviews）定期檢視指派。
- 將僅限應用程式角色授予 **managed identity**，而非使用用戶端密碼的應用程式。
- 把角色值當作公開契約：先新增角色、遷移呼叫者，再移除舊角色。

## 疑難排解

| 症狀 | 可能原因 | 修正方法 |
| --- | --- | --- |
| 登入時出現 `AADSTS50105` | 已開啟 Assignment required，而使用者沒有指派（直接或透過直接所屬群組） | 指派該使用者，或指派其直接所屬的群組。 |
| `AADSTS65001` | 使用者或管理員尚未同意所請求的權限 | 授予同意，或為租用戶授予管理員同意。 |
| `AADSTS90094` | 該權限需要管理員同意 | 由管理員在用戶端的 API permissions 頁面授予同意。 |
| `AADSTS500011` | 找不到資源主體：API 在此租用戶中沒有 service principal，或 scope URI 錯誤 | 檢查 scope 中的 app ID URI，並確認 API 的 service principal 存在。 |
| Token 沒有 `roles` | 沒有指派、只有 Default Access，或 token 在指派前已被快取 | 指派角色並取得**新** token。 |
| 群組中的 service principal 沒有 `roles` | 指派給群組的角色不會傳遞給群組中的 service principal | 直接將角色指派給 service principal。 |
| ASP.NET Core 出現 `IDW10201` | Token 既沒有 `scp` 也沒有 `roles`（通常是把發給 Microsoft Graph 的 token 送到你的 API） | 以你 API 的 scope 或 `.default` 請求 token。 |
| 401 並顯示 "invalid audience" | v1 與 v2 token 不一致 | 將 `requestedAccessTokenVersion` 設為 2，並以 client ID 作為 audience 驗證。 |

## 常見陷阱

| 陷阱 | 為何有害 | 我的做法 |
| --- | --- | --- |
| 重新命名角色 `value` | 每個 `[Authorize(Roles)]` 檢查都會無聲失敗 | 新增角色、遷移，再停用舊角色。 |
| 期望新角色立即生效 | Token 會被快取直至過期 | 登出再登入，或等待 token 更新；並為支援人員記錄這點。 |
| 用 `groups` 宣告做授權 | 超過 200 個群組會 overage，程式碼中出現 GUID | 改為將 app roles 指派給群組。 |
| 指派巢狀群組 | 內層群組的成員甚麼都拿不到 | 指派其直接成員需要存取權的群組。 |
| 使用者與 daemon 共用一個角色 | 難以稽核，容易過度授權 | 使用者角色與僅限應用程式角色分開。 |
| 不開啟 Assignment required | 租用戶中每個使用者都能取得 token | 內部應用程式要開啟。 |

## 生產環境檢查清單

- [ ] 角色以固定 GUID 和不含空格的值定義，並分為使用者角色與僅限應用程式角色。
- [ ] API 的 service principal 已啟用 Assignment required。
- [ ] 盡可能將角色指派給群組（P1）或 managed identity，而非個人。
- [ ] API 驗證 issuer、audience（v2 token 為 client ID）、有效期和簽章。
- [ ] 授權原則使用角色；委派呼叫另做 scope 檢查。
- [ ] 角色與指派以 Terraform 管理，而非手動操作。
- [ ] 已記錄角色移除程序（停用、移除指派，然後刪除）。
- [ ] 已為特權角色排定存取權檢閱。

## 參考資料

- [Add app roles to your application and receive them in the token](https://learn.microsoft.com/en-us/entra/identity-platform/howto-add-app-roles-in-apps)
- [Restrict your Microsoft Entra app to a set of users](https://learn.microsoft.com/en-us/entra/identity-platform/howto-restrict-your-app-to-a-set-of-users)
- [Assign users and groups to an application](https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/assign-user-or-group-access-portal)
- [Protected web API: verify scopes and app roles](https://learn.microsoft.com/en-us/entra/identity-platform/scenario-protected-web-api-verification-scope-app-roles)
- [Access token claims reference](https://learn.microsoft.com/en-us/entra/identity-platform/access-token-claims-reference)
- [OAuth 2.0 client credentials flow](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-client-creds-grant-flow)
- [Grant an app role to a service principal (Microsoft Graph)](https://learn.microsoft.com/en-us/graph/api/serviceprincipal-post-approleassignedto?view=graph-rest-1.0)
- [Assign a managed identity access to an application role using Azure CLI](https://learn.microsoft.com/en-us/entra/identity/managed-identities-azure-resources/assign-app-role-managed-identity-azure-cli)
- [Role-based authorization in ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/security/authorization/roles?view=aspnetcore-11.0)
- [Microsoft Entra authentication and authorization error codes](https://learn.microsoft.com/en-us/entra/identity-platform/reference-error-codes)
- [Microsoft Entra service limits and restrictions](https://learn.microsoft.com/en-us/entra/identity/users/directory-service-limits-restrictions)
- [Terraform: azuread_app_role_assignment](https://registry.terraform.io/providers/hashicorp/azuread/latest/docs/resources/app_role_assignment)
- [Terraform: azuread_application](https://registry.terraform.io/providers/hashicorp/azuread/latest/docs/resources/application)
- [Terraform: azuread_application_identifier_uri](https://registry.terraform.io/providers/hashicorp/azuread/latest/docs/resources/application_identifier_uri)
- [Restrictions on identifier URIs of Microsoft Entra applications](https://learn.microsoft.com/en-us/entra/identity-platform/identifier-uri-restrictions)
- [jose (GitHub)](https://github.com/panva/jose)
