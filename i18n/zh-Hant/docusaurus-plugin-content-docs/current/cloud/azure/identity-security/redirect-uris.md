---
sidebar_position: 4
description: 說明 Microsoft Entra ID 的 redirect URI 如何運作、應選擇哪種平台類型、比對規則和上限，以及如何以 Terraform 和 Azure CLI 按環境管理。
author: ShigureDD
tags:
  - Azure
  - Microsoft Entra ID
  - OAuth 2.0
  - 安全
  - Terraform
keywords:
  - redirect URI
  - reply URL
  - AADSTS50011
  - PKCE
  - single-page application
  - front-channel logout
  - post_logout_redirect_uri
  - X-Forwarded-Proto
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# Redirect URI

**Redirect URI**（又稱 reply URL）是使用者登入後，Microsoft identity platform 把使用者連同授權碼或權杖送回去的位址。Entra 只會把回應送到在 [app registration](/docs/cloud/azure/identity-security/app-registration) 上登記的 URI。如果要求中的 `redirect_uri` 與登記值不符，登入會以 `AADSTS50011` 中止，這是 Azure Web 應用程式最常見的錯誤之一。

本頁涵蓋 Web 應用程式、SPA 及原生用戶端的 redirect URI，包括位於 [App Service 驗證](/docs/cloud/azure/identity-security/app-service-authentication) 後面的應用程式。憑證、公開的 API 及權杖設定請參閱 app registration 頁面。

## 何時需要，何時不需要

| 流程 | 需要 redirect URI？ |
| --- | --- |
| Authorization code（不論有否 PKCE） | 需要 |
| OpenID Connect 登入 | 需要 |
| Implicit grant（舊式） | 需要 |
| SAML | 需要 |
| Client credentials（daemon、pipeline） | Reply URL 文件將其列為使用 redirect URI 的流程，但不會重新導向任何使用者；App Service 的 daemon 範例把它留空 |
| Device code | 不需要 |
| On-behalf-of（OBO） | 不需要 |
| Resource owner password credentials（ROPC） | 不需要 |
| Integrated Windows authentication（WIA） | 不需要 |
| Native authentication（external tenant） | 不需要 |

如果應用程式從不經瀏覽器帶使用者登入，例如使用 managed identity 或 federated credential 的背景工作，就完全不要加入 redirect URI。每個登記的 URI 都是 Entra 願意送出權杖的地方。

## 平台類型

加入 URI 時選擇的平台並不只是外觀上的分別。它決定該 URI 支援哪些流程、權杖端點是否啟用 CORS，以及能否使用 client secret。

| 平台 | 使用者 | 類型帶來的分別 |
| --- | --- | --- |
| Web | 伺服器端應用程式：ASP.NET Core、Node.js（Express）、Java、Python、App Service 驗證 | 機密用戶端。授權碼由伺服器以 secret、憑證或 federated credential 兌換。可設定 front-channel logout URL。Implicit 及 hybrid 設定在此。 |
| Single-page application（SPA） | 瀏覽器應用程式：使用 MSAL.js 的 React、Angular、Vue、Blazor WebAssembly | 啟用 authorization code flow 搭配 PKCE，以及 `/oauth2/v2.0/token` 上的 CORS。公用用戶端，不可使用 secret。Refresh token 有效期限為 24 小時。要求帶有 `Origin` 標頭。 |
| iOS / macOS | 使用 MSAL 的原生應用程式 | URI 由 bundle ID 產生。 |
| Android | 使用 MSAL 的原生應用程式 | URI 由 package name 及 signature hash 產生。 |
| Mobile and desktop applications | 不使用 MSAL 或 broker 的桌面或流動應用程式 | 選擇建議的 URI，例如 `https://login.microsoftonline.com/common/oauth2/nativeclient`，或加入自訂 URI。 |

Authorization code flow 文件中有兩條規則在實務上很重要：

- SPA redirect URI 不能用於非 SPA 流程，例如原生應用程式或 client credentials。如果 SPA URI 在沒有 `Origin` 標頭的情況下使用，Entra 會回傳錯誤。
- 只要要求帶有 `Origin` 標頭，Entra 就會在任何流程中封鎖 client credentials，因此不能在瀏覽器中使用 secret。

## Authorization code flow 如何使用 redirect URI

Redirect URI 會出現兩次：一次在 `/authorize` 要求，一次在 `/token` 要求。兩者都必須符合同一個登記值。

```mermaid
sequenceDiagram
    autonumber
    participant U as User browser
    participant A as App (contoso.com)
    participant E as Microsoft Entra ID
    U->>A: Open protected page
    A->>A: Create state, nonce, PKCE code_verifier
    A-->>U: 302 to /authorize with redirect_uri and code_challenge
    U->>E: GET /authorize
    E->>E: Compare redirect_uri with registered URIs
    E-->>U: Sign-in and consent
    E-->>U: Return code to redirect_uri (query or form_post)
    U->>A: Deliver code and state to redirect_uri
    A->>A: Check state
    A->>E: POST /token with code, redirect_uri, code_verifier
    E-->>A: ID token, access token, refresh token
    A-->>U: Set session cookie, redirect to original page
```

如果第 5 步失敗，使用者會在 Microsoft 登入頁看到 `AADSTS50011`。如果第 11 步失敗，錯誤會回到你的伺服器，通常是 `AADSTS50148`（PKCE 不符）或 `invalid_grant`。

### PKCE 與 implicit grant

- Microsoft 建議所有應用程式都使用 `S256` 方法的 PKCE，而 SPA 必須使用。
- 不建議使用 implicit grant。瀏覽器移除第三方 cookie 會令它的靜默續期失效，所以請把 SPA 改為搭配 PKCE 的 authorization code flow（MSAL.js 2.x 或以後版本會這樣做）。
- 只有在應用程式真正需要時，才在 *Implicit grant and hybrid flows* 下啟用 **ID tokens** 或 **Access tokens**。沒有 client secret 的 App Service 驗證就是其中一例：它會改用 implicit flow，需要啟用 ID tokens。

## 比對規則與限制

以下規則來自 reply URL 限制頁面，適用於所有平台。

| 規則 | 詳情 |
| --- | --- |
| Scheme | 必須以 `https` 開頭。只有 localhost 可以使用 `http`。 |
| 完全一致 | 要求中的 URI 必須符合登記值。路徑區分大小寫。 |
| 結尾斜線 | 沒有路徑區段的 URI（例如 `https://contoso.com`）在 response mode 為 query 或 fragment 時，回應會加上結尾 `/`。有路徑的 URI 不會加上結尾斜線。請登記應用程式實際傳送的值。 |
| 字元 | 不支援特殊字元 `! $ ' ( ) , ;`。不支援國際化網域名稱。 |
| 查詢參數 | 只限只讓公司或學校帳戶登入的應用程式。 |
| Localhost 連接埠 | 比對 localhost 時會忽略連接埠。不要登記多個只是連接埠不同的 localhost URI；請改用不同路徑。 |
| `127.0.0.1` | 比 `localhost` 更佳，可避免防火牆或網絡介面問題。`http://127.0.0.1` URI 必須透過編輯 manifest 中的 `replyUrlsWithType` 加入。 |
| IPv6 loopback | 不支援 `[::1]`。 |
| 萬用字元 | 避免使用。只限只支援公司或學校帳戶的應用程式，並只能透過 manifest 加入。請改用 state 參數。 |
| 加在哪裏 | 加在 application object（app registration）上。切勿把 redirect URI 加到 service principal。 |

### 以 state 取代大量 URI

當環境或租用戶數目超出上限時，請只登記一個回呼，並以 `state` 參數攜帶上下文。Reply URL 文件要求 `state` 具備 CSRF 防護：產生無法猜測的值、存放在工作階段，並在返回時比對。不要把 URL 或 HTML 放入 `state`；如果必須編碼返回位置，請加密或簽署，並以允許清單驗證，避免開放式重新導向。

## 登出 URI

| 設定 | 位置 | 規則 |
| --- | --- | --- |
| `post_logout_redirect_uri` | Entra `end_session_endpoint` 上的查詢參數 | 必須符合其中一個已登記的 redirect URI。沒有此參數時，Entra 會顯示一般的已登出頁面。 |
| Front-channel logout URL | App registration 上的 Web 或 SPA 平台 | 當使用者在同一工作階段登出另一個應用程式時，Entra 會向此 URL 發出 HTTP GET，讓應用程式清除自己的工作階段。例如：`https://example.com/frontchannel_logout`。 |
| Easy Auth `post_logout_redirect_uri` | `/.auth/logout` 上的查詢參數 | 可使用相對路徑。完整 URL 必須在相同網域，或列於 `--allowed-external-redirect-urls`。 |

Microsoft.Identity.Web 的教學以 `/signout-callback-oidc` 作為登出後回呼，並以 `/signout-oidc` 作為 front-channel logout 路徑。

## 各技術棧的 redirect URI

### App Service 驗證（Easy Auth）

Easy Auth 使用固定回呼：`https://<host>/.auth/login/aad/callback`，登記在 **Web** 平台。Express 選項會為預設主機名稱加入它。其他每個主機（自訂網域、slot、Front Door 主機）都需要自己的項目。

不要把它與 `/.auth/login/aad` 上的 `post_login_redirect_uri` 混淆，後者只決定登入後在應用程式內前往哪一頁，永遠不需要在 Entra 登記。

### 使用 Microsoft.Identity.Web 的 ASP.NET Core

預設回呼路徑是 `/signin-oidc`。教學為本機開發登記 `https://localhost:5001/signin-oidc`。

```json title="appsettings.json (illustrative)"
{
  "AzureAd": {
    "Instance": "https://login.microsoftonline.com/",
    "TenantId": "00000000-0000-0000-0000-000000000000",
    "ClientId": "11111111-1111-1111-1111-111111111111",
    "CallbackPath": "/signin-oidc",
    "SignedOutCallbackPath": "/signout-callback-oidc"
  }
}
```

在 Linux App Service 上，TLS 在前端終止，所以 Kestrel 看到的是 `http`。沒有 forwarded headers 時，應用程式會產生 `http://contoso-web.azurewebsites.net/signin-oidc`，與登記的 `https` URI 不符，而 `UseHttpsRedirection` 可能造成無限循環。ASP.NET Core 的 proxy 文件指出，在非 IIS 主機上可設定 `ASPNETCORE_FORWARDEDHEADERS_ENABLED=true` 啟用 forwarded headers。此開關不會限制信任哪些 proxy。`ForwardedHeadersOptions` 預設只信任 loopback 位址，所以若沒有加入相符的 `KnownProxies` 項目，單靠這組設定無法在 App Service 上修正 scheme。如果你自行設定 `ForwardedHeadersOptions`，請注意 App Service 沒有可加入 `KnownProxies` 的通用 proxy IP 範圍；請從 `HttpContext.Connection.RemoteIpAddress` 讀取對端位址，不要猜測。

```csharp title="Program.cs (illustrative)"
using Microsoft.AspNetCore.Authentication.OpenIdConnect;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.Identity.Web;

var builder = WebApplication.CreateBuilder(args);

builder.Services.AddAuthentication(OpenIdConnectDefaults.AuthenticationScheme)
    .AddMicrosoftIdentityWebApp(builder.Configuration.GetSection("AzureAd"));

builder.Services.Configure<ForwardedHeadersOptions>(options =>
{
    options.ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto;
    // By default only loopback is trusted (KnownNetworks 127.0.0.0/8, KnownProxies ::1),
    // so on App Service this block alone usually leaves the scheme as http.
    // Option 1 (simplest): drop this block and set the app setting
    //   ASPNETCORE_FORWARDEDHEADERS_ENABLED=true
    // Option 2: add the exact peer address you saw in HttpContext.Connection.RemoteIpAddress:
    // options.KnownProxies.Add(System.Net.IPAddress.Parse("<peer-ip>"));
    // Clearing KnownNetworks and KnownProxies trusts any caller's X-Forwarded-* headers;
    // do that only when network access already restricts who can reach the app.
});

var app = builder.Build();

// Must run before HSTS, HTTPS redirection, and authentication.
app.UseForwardedHeaders();
app.UseHsts();
app.UseHttpsRedirection();
app.UseAuthentication();
app.UseAuthorization();

app.MapGet("/", () => "Signed in");
app.Run();
```

### 使用 MSAL Node 的 Node.js（Web 平台）

MSAL Node 教學使用機密用戶端、PKCE 及 `form_post`。Microsoft 建議機密用戶端使用 `form_post`，因為授權碼不會留在 URL 中。

```javascript title="auth.js (illustrative)"
const msal = require('@azure/msal-node');

const msalConfig = {
  auth: {
    clientId: '11111111-1111-1111-1111-111111111111',
    authority: 'https://login.microsoftonline.com/00000000-0000-0000-0000-000000000000',
    clientSecret: process.env.CLIENT_SECRET, // <client-secret> from Key Vault, never in code
  },
};

const REDIRECT_URI = process.env.REDIRECT_URI; // https://app.contoso.com/auth/redirect
const cca = new msal.ConfidentialClientApplication(msalConfig);
const cryptoProvider = new msal.CryptoProvider();

async function startSignIn(req, res) {
  const { verifier, challenge } = await cryptoProvider.generatePkceCodes();
  req.session.pkceVerifier = verifier;
  req.session.state = cryptoProvider.createNewGuid();

  const url = await cca.getAuthCodeUrl({
    scopes: ['openid', 'profile', 'User.Read'],
    redirectUri: REDIRECT_URI,
    responseMode: msal.ResponseMode.FORM_POST,
    codeChallenge: challenge,
    codeChallengeMethod: 'S256',
    state: req.session.state,
  });
  res.redirect(url);
}

async function handleRedirect(req, res) {
  if (req.body.state !== req.session.state) {
    return res.status(400).send('Invalid state');
  }
  const result = await cca.acquireTokenByCode({
    code: req.body.code,
    scopes: ['openid', 'profile', 'User.Read'],
    redirectUri: REDIRECT_URI, // must equal the value sent to /authorize
    codeVerifier: req.session.pkceVerifier,
  });
  req.session.account = result.account;
  res.redirect('/');
}

module.exports = { startSignIn, handleRedirect };
```

由於 `form_post` 會以跨網站 POST 送到 `/auth/redirect`，請確認工作階段 cookie 的設定在該要求中仍會傳送 cookie（例如 `SameSite=None; Secure`），否則 state 檢查會失敗。

### 使用 MSAL.js 的瀏覽器 SPA（SPA 平台）

```javascript title="authConfig.js (illustrative)"
import { PublicClientApplication } from '@azure/msal-browser';

export const msalInstance = new PublicClientApplication({
  auth: {
    clientId: '11111111-1111-1111-1111-111111111111',
    authority: 'https://login.microsoftonline.com/00000000-0000-0000-0000-000000000000',
    redirectUri: 'https://app.contoso.com/redirect',
    postLogoutRedirectUri: 'https://app.contoso.com/',
  },
});

await msalInstance.initialize();
// Run on every page load when you use redirect flows.
await msalInstance.handleRedirectPromise();
```

把 `redirectUri` 指向一個本身不會再觸發登入的輕量頁面，並把該路徑完整登記在 **SPA** 平台，而不是 Web。

## 按環境規劃 URI

| 環境 | 範例 URI | 備註 |
| --- | --- | --- |
| 本機開發 | `http://localhost:5000/signin-oidc` 或 `http://127.0.0.1:5000/signin-oidc` | 比對時忽略連接埠。建議使用獨立的開發註冊，讓生產環境永不信任 localhost。 |
| Staging slot | `https://contoso-web-staging.azurewebsites.net/.auth/login/aad/callback` | Microsoft 建議 Easy Auth 每個 slot 使用獨立註冊。 |
| 生產環境預設主機 | `https://contoso-web.azurewebsites.net/signin-oidc` | 從入口網站複製實際的預設主機名稱；使用唯一預設主機名稱的應用程式格式較長。 |
| 自訂網域 | `https://app.contoso.com/signin-oidc` | 在切換 DNS 之前加入。 |
| 位於 Front Door 或 Application Gateway 後面 | `https://www.contoso.com/signin-oidc` | 登記公開主機，並確保應用程式看到的是公開主機和 `https` scheme。 |

在 East Asia（香港）和 Southeast Asia（新加坡）執行的工作負載，各區域的主機名稱不同，因此雙區域部署需要在註冊上加入兩個預設主機名稱（或在 Front Door 後使用一個共用自訂網域）。

## 在入口網站逐步設定

1. 登入 Microsoft Entra 系統管理中心，前往 **Entra ID** > **App registrations**，然後選擇應用程式。
2. 在 **Manage** 下選擇 **Authentication**。
3. 選擇 **Add Redirect URI**（或 **Add a platform**），然後選 **Web**、**Single-page application**、**iOS / macOS**、**Android** 或 **Mobile and desktop applications**。
4. 輸入完整 URI；如應用程式支援單一登出，Web 或 SPA 平台可同時輸入 front-channel logout URL。
5. 除非有文件記載的情況需要，否則不要勾選 **Implicit grant and hybrid flows**。
6. 選擇 **Configure** 或 **Save**，然後在每個已登記的主機測試登入。

## 以 Terraform 逐步設定

使用 `azuread_application` 資源時，redirect URI 放在 `web`、`single_page_application` 及 `public_client` 區塊內。azuread v3.10 文件描述的格式為：Web 必須是 `http` URL 或 URN，SPA 必須是 `https`，public client 必須是 `https` 或 `ms-appx-web`。請把 localhost 放在獨立的開發註冊。

```hcl title="redirect-uris.tf (illustrative)"
terraform {
  required_providers {
    azuread = {
      source  = "hashicorp/azuread"
      version = "~> 3.10"
    }
  }
}

locals {
  web_hosts = [
    "contoso-web.azurewebsites.net",
    "app.contoso.com",
  ]
}

resource "azuread_application" "web" {
  display_name     = "contoso-web-prod"
  sign_in_audience = "AzureADMyOrg"

  # Server-side app (ASP.NET Core or Easy Auth)
  web {
    redirect_uris = concat(
      [for h in local.web_hosts : "https://${h}/signin-oidc"],
      [for h in local.web_hosts : "https://${h}/signout-callback-oidc"],
    )
    logout_url = "https://app.contoso.com/signout-oidc"

    implicit_grant {
      access_token_issuance_enabled = false
      id_token_issuance_enabled     = false
    }
  }

  # Browser front end on the same registration (optional)
  single_page_application {
    redirect_uris = ["https://spa.contoso.com/redirect"]
  }
}
```

如果需要由不同團隊或 pipeline 擁有不同類型的 URI，請使用 `azuread_application_registration`，並為每種類型（`Web`、`SPA` 或 `PublicClient`）各建立一個 `azuread_application_redirect_uris` 資源。Provider 文件指出 `azuread_application_redirect_uris` 與 `azuread_application` 不相容，所以不要在同一應用程式混用。

```hcl title="split-ownership.tf (illustrative)"
resource "azuread_application_registration" "spa" {
  display_name     = "contoso-spa-prod"
  sign_in_audience = "AzureADMyOrg"
}

resource "azuread_application_redirect_uris" "spa" {
  application_id = azuread_application_registration.spa.id
  type           = "SPA"

  redirect_uris = [
    "https://spa.contoso.com/redirect",
  ]
}
```

## 以 Azure CLI 逐步設定

`az ad app create` 和 `az ad app update` 支援 `--web-redirect-uris` 及 `--public-client-redirect-uris`，但沒有 SPA URI 的旗標。SPA URI 請以 `az rest` 呼叫 Microsoft Graph 設定。

```bash title="Azure CLI (illustrative)"
# Web redirect URIs (replaces the existing list)
az ad app update \
  --id 11111111-1111-1111-1111-111111111111 \
  --web-redirect-uris "https://contoso-web.azurewebsites.net/signin-oidc" "https://app.contoso.com/signin-oidc"

# SPA redirect URIs through Microsoft Graph (object ID, not client ID)
az rest --method PATCH \
  --uri "https://graph.microsoft.com/v1.0/applications/00000000-0000-0000-0000-000000000000" \
  --headers "Content-Type=application/json" \
  --body '{"spa":{"redirectUris":["https://spa.contoso.com/redirect"]}}'

# Check what is registered
az ad app show --id 11111111-1111-1111-1111-111111111111 \
  --query "{web:web.redirectUris, spa:spa.redirectUris, public:publicClient.redirectUris}"
```

兩個指令都會取代該平台的整個清單。請先讀取現有值，或集中在一處（Terraform）管理清單，避免 CLI 呼叫移除了另一個環境的 URI。

## 限制

| 限制 | 值 | 來源 |
| --- | --- | --- |
| 每個應用程式的 redirect URI（只限公司或學校帳戶：`AzureADMyOrg`、`AzureADMultipleOrgs`） | 256 | Reply URL restrictions |
| 每個應用程式的 redirect URI（任何包含個人 Microsoft 帳戶的受眾） | 100 | Reply URL restrictions |
| URI 數目可否提高？ | 不可，基於安全理由 | Reply URL restrictions |
| 每個 redirect URI 的字元數 | 256 | Reply URL restrictions |
| SPA refresh token 有效期 | 24 小時 | Auth code flow |

## 費用注意事項

Redirect URI 本身不收費；它是 app registration 上的設定，官方文件中也找不到相關的獨立計量。費用風險是間接的：每個環境多建註冊並不收費，但使用 Conditional Access 或以群組指派等功能的應用程式，需要相應的 Entra 授權。依賴 premium 功能設計前，請向 Microsoft 查核最新授權資料。

## 安全最佳實踐

- 只登記你控制並使用中的 URI。移除舊 slot、預覽主機及已停用的網域，因為可被他人認領的懸空主機名稱可能會收到權杖。
- 除 localhost 外一律使用 `https`，並把 localhost 放在開發註冊。
- 優先使用搭配 PKCE 的 authorization code flow。保持 implicit grant 關閉。
- 機密 Web 應用程式使用 `form_post`，避免授權碼留在瀏覽器記錄或日誌中。
- 每次回呼都驗證 `state`，並以允許清單管理返回位置。
- 不要使用萬用字元；多租用戶或多子網域的路由請使用 state 參數。
- 保持平台類型正確：瀏覽器程式碼用 SPA，伺服器程式碼用 Web。切勿把 client secret 放進 SPA。
- 管理員可透過 app management policies 強制執行 redirect URI 限制；請參閱 [App registration](/docs/cloud/azure/identity-security/app-registration)。

## 疑難排解

請先解碼失敗要求中的 `redirect_uri`。開啟瀏覽器開發人員工具，找出送往 `login.microsoftonline.com` 的 `/authorize` 要求，把 `redirect_uri` 值作 URL 解碼，再逐個字元與 **Authentication** 下的清單比較。

| 症狀或代碼 | 可能原因 | 修正 |
| --- | --- | --- |
| `AADSTS50011` InvalidReplyTo | `redirect_uri` 缺少或不符：主機錯誤、用了 `http` 而非 `https`、結尾斜線、路徑大小寫，或新 slot 或網域未登記 | 登記完全一致的值，或修正應用程式令它傳送已登記的值。 |
| 只在 App Service Linux 出現 `AADSTS50011` | TLS 在前端終止，應用程式產生 `http://` | 啟用 forwarded headers（`ASPNETCORE_FORWARDEDHEADERS_ENABLED=true`）或設定 `ForwardedHeadersOptions`。 |
| `AADSTS90102` InvalidUriParameter | 值不是有效的絕對 URI，通常是相對路徑或未編碼的值 | 傳送完整的絕對 URI，並作 URL 編碼。 |
| `AADSTS700054` | 應用程式從 `/authorize` 要求 `id_token`，但 ID token implicit grant 已關閉 | 改用 authorization code flow，或只在必要時啟用 ID tokens（例如沒有 secret 的 Easy Auth）。 |
| `AADSTS50148` | `code_verifier` 與 `code_challenge` 不符 | 把 verifier 保存在開始登入的同一個工作階段；擴展後請檢查 sticky session 或共用工作階段儲存。 |
| `AADSTS700025` | 公用用戶端（SPA 或原生）傳送了 secret 或 client assertion | 從公用用戶端移除憑證，或配合伺服器端應用程式改用 Web 平台 URI。 |
| `AADSTS50194` | 單一租用戶應用程式使用了 `/common` 端點 | 使用租用戶專屬 authority `https://login.microsoftonline.com/<tenant-id>`。 |
| 瀏覽器主控台：`/oauth2/v2.0/token` 被 CORS policy 封鎖 | URI 登記為 Web 而不是 SPA | 把 URI 移到 SPA 平台。 |
| `invalid_request`：cross-origin token redemption is permitted only for the Single-Page Application client-type | 原因同上 | 把 URI 移到 SPA 平台。 |
| 登出後停在 Microsoft 一般頁面 | `post_logout_redirect_uri` 未登記或缺少 | 把它登記為 redirect URI，並以 URL 編碼傳送。 |
| 登入後重新導向循環 | Proxy 後面的 scheme 錯誤導致 HTTPS 重新導向，或重新導向頁面再次啟動登入 | 修正 forwarded headers；令重新導向頁面略過自動登入。 |

## 常見陷阱

| 陷阱 | 後果 | 避免方法 |
| --- | --- | --- |
| 結尾斜線不符 | 在某些流程中，`https://contoso.com` 與 `https://contoso.com/` 會導致 `AADSTS50011` | 登記應用程式實際傳送的值；優先使用帶路徑的 URI。 |
| Proxy 後面變成 `http` | 應用程式傳送 `http://`，被 Entra 拒絕 | 轉送 `X-Forwarded-Proto`，並先執行該 middleware。 |
| 平台類型錯誤 | SPA 出現 CORS 錯誤，或在不應使用的地方用了 secret | 瀏覽器程式碼用 SPA，伺服器程式碼用 Web。 |
| 多個只是連接埠不同的 localhost URI | 它們符合同一項目，令人混淆並掩蓋錯誤 | 以路徑區分。 |
| 萬用字元或查詢參數 | 包含個人帳戶的應用程式會被拒絕，而且擴大攻擊面 | 使用 state 參數。 |
| 把 URI 加到 service principal | 對登入沒有作用 | 編輯 application object。 |
| CLI 更新取代整個清單 | 另一個環境的 URI 消失 | 在一個 Terraform 資源中管理所有 URI。 |
| 新 slot 或自訂網域未登記 | 只在該主機登入失敗 | 在推出 slot 或網域時一併加入 URI。 |
| 生產註冊信任 localhost | 任何機器上的本機應用程式都可收到生產權杖 | 使用獨立的開發註冊。 |

## 生產環境檢查清單

- [ ] 每個生產主機（預設、自訂網域、Front Door）都有完全一致的 `https` redirect URI。
- [ ] Staging slot 使用自己的註冊，或至少有自己的 URI，舊的已移除。
- [ ] 生產註冊上沒有 localhost、萬用字元或測試 URI。
- [ ] 每個 URI 的平台類型正確（Web、SPA 或 public client）。
- [ ] 除非有文件記載的情況需要，implicit grant 已關閉。
- [ ] 位於 proxy 後面的應用程式看到公開主機和 `https` scheme。
- [ ] `state` 已驗證，返回 URL 在允許清單內。
- [ ] `post_logout_redirect_uri` 及 front-channel logout URL 已登記並測試。
- [ ] Redirect URI 以 Terraform 管理，並在 pull request 中審查。
- [ ] URI 數目遠低於 256（包含個人帳戶時為 100）。

## 相關頁面

- [App Service 驗證](/docs/cloud/azure/identity-security/app-service-authentication)
- [App registration](/docs/cloud/azure/identity-security/app-registration)
- [App roles](/docs/cloud/azure/identity-security/app-roles)
- [Microsoft Graph API](/docs/cloud/azure/identity-security/microsoft-graph-api)
- [Zero Trust](/docs/cloud/azure/identity-security/zero-trust)
- [Azure App Service](/docs/cloud/azure/app-service)

已於 2026 年 12 月對照官方文件核對。

## 參考資料

- [Redirect URI (reply URL) restrictions and limitations - Microsoft Learn](https://learn.microsoft.com/en-us/entra/identity-platform/reply-url)
- [How to add a redirect URI to your application - Microsoft Learn](https://learn.microsoft.com/en-us/entra/identity-platform/how-to-add-redirect-uri)
- [Microsoft identity platform and OAuth 2.0 authorization code flow - Microsoft Learn](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow)
- [Microsoft identity platform and implicit grant flow - Microsoft Learn](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-implicit-grant-flow)
- [OpenID Connect on the Microsoft identity platform - Microsoft Learn](https://learn.microsoft.com/en-us/entra/identity-platform/v2-protocols-oidc)
- [Single-page application: Code configuration - Microsoft Learn](https://learn.microsoft.com/en-us/entra/identity-platform/scenario-spa-app-configuration)
- [Microsoft Entra authentication and authorization error codes - Microsoft Learn](https://learn.microsoft.com/en-us/entra/identity-platform/reference-error-codes)
- [Configure Microsoft Entra authentication for App Service - Microsoft Learn](https://learn.microsoft.com/en-us/azure/app-service/configure-authentication-provider-aad)
- [Customize sign-in and sign-out in App Service authentication - Microsoft Learn](https://learn.microsoft.com/en-us/azure/app-service/configure-authentication-customize-sign-in-out)
- [Set up staging environments in Azure App Service - Microsoft Learn](https://learn.microsoft.com/en-us/azure/app-service/deploy-staging-slots)
- [Configure ASP.NET Core to work with proxy servers and load balancers - Microsoft Learn](https://learn.microsoft.com/en-us/aspnet/core/host-and-deploy/proxy-load-balancer?view=aspnetcore-11.0)
- [Tutorial: Set up an ASP.NET Core web app that authenticates users - Microsoft Learn](https://learn.microsoft.com/en-us/entra/identity-platform/tutorial-web-app-dotnet-prepare-app)
- [Tutorial: Sign in users in a Node.js and Express web app - Microsoft Learn](https://learn.microsoft.com/en-us/entra/identity-platform/tutorial-v2-nodejs-webapp-msal)
- [Initialize MSAL.js client apps - Microsoft Learn](https://learn.microsoft.com/en-us/entra/identity-platform/msal-js-initializing-client-applications)
- [az ad app - Azure CLI reference - Microsoft Learn](https://learn.microsoft.com/en-us/cli/azure/ad/app?view=azure-cli-latest)
- [Update application - Microsoft Graph v1.0 - Microsoft Learn](https://learn.microsoft.com/en-us/graph/api/application-update?view=graph-rest-1.0)
- [azuread_application - Terraform Registry](https://registry.terraform.io/providers/hashicorp/azuread/latest/docs/resources/application)
- [azuread_application_redirect_uris - Terraform Registry](https://registry.terraform.io/providers/hashicorp/azuread/latest/docs/resources/application_redirect_uris)
