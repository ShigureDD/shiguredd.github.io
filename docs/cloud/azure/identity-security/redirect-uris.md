---
sidebar_position: 4
description: How redirect URIs work in Microsoft Entra ID, which platform type to pick, the matching rules and limits, and how to manage them per environment with Terraform and the Azure CLI.
author: ShigureDD
tags:
  - Azure
  - Microsoft Entra ID
  - OAuth 2.0
  - Security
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

# Redirect URIs

A **redirect URI** (also called a reply URL) is the address where the Microsoft identity platform sends the user back, together with an authorization code or tokens, after sign-in. Entra only sends responses to URIs registered on the [app registration](/docs/cloud/azure/identity-security/app-registration). If the `redirect_uri` in the request does not match a registered value, sign-in stops with `AADSTS50011`, which is one of the most common errors on Azure web apps.

This page covers redirect URIs for web apps, SPAs, and native clients, including apps behind [App Service authentication](/docs/cloud/azure/identity-security/app-service-authentication). Credentials, exposed APIs, and token settings are on the app registration page.

## When you need one, and when you do not

| Flow | Redirect URI needed? |
| --- | --- |
| Authorization code (with or without PKCE) | Yes |
| OpenID Connect sign-in | Yes |
| Implicit grant (legacy) | Yes |
| SAML | Yes |
| Client credentials (daemon, pipeline) | Listed as a flow that uses redirect URIs in the reply URL doc, but no user is redirected; App Service daemons leave it empty |
| Device code | No |
| On-behalf-of (OBO) | No |
| Resource owner password credentials (ROPC) | No |
| Integrated Windows authentication (WIA) | No |
| Native authentication (external tenants) | No |

If an app never sends a user through a browser, for example a background job that uses a managed identity or a federated credential, do not add a redirect URI at all. Every registered URI is a place where Entra is willing to send tokens.

## Platform types

The platform you choose when you add a URI is not cosmetic. It decides which flows the URI supports, whether CORS is enabled on the token endpoint, and whether a client secret can be used.

| Platform | Used by | What the type changes |
| --- | --- | --- |
| Web | Server-side apps: ASP.NET Core, Node.js (Express), Java, Python, App Service authentication | Confidential client. Code is redeemed by the server with a secret, certificate, or federated credential. Optional front-channel logout URL. Implicit and hybrid settings live here. |
| Single-page application (SPA) | Browser apps: React, Angular, Vue, Blazor WebAssembly with MSAL.js | Enables auth code flow with PKCE and CORS on `/oauth2/v2.0/token`. Public client, no secrets. Refresh tokens are limited to 24 hours. Requires an `Origin` header. |
| iOS / macOS | Native apps with MSAL | URI is generated from the bundle ID. |
| Android | Native apps with MSAL | URI is generated from the package name and signature hash. |
| Mobile and desktop applications | Desktop or mobile apps not using MSAL or a broker | Choose a suggested URI such as `https://login.microsoftonline.com/common/oauth2/nativeclient` or add a custom one. |

Two rules from the auth code flow doc matter in practice:

- A SPA redirect URI cannot be used with non-SPA flows such as native apps or client credentials. Entra returns an error if a SPA URI is used without an `Origin` header.
- Entra blocks client credentials in any flow that carries an `Origin` header, so a secret cannot be used from a browser.

## How the auth code flow uses the redirect URI

The redirect URI appears twice: once on the `/authorize` request and once on the `/token` request. Both must match the same registered value.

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

If step 5 fails, the user sees `AADSTS50011` on the Microsoft sign-in page. If step 11 fails, the error comes back to your server, usually as `AADSTS50148` (PKCE mismatch) or an `invalid_grant`.

### PKCE and the implicit grant

- Microsoft recommends PKCE with the `S256` method for all apps, and it is required for SPAs.
- The implicit grant is not recommended. Removal of third-party cookies in browsers breaks its silent renewal, so move SPAs to auth code flow with PKCE (MSAL.js 2.x or later does this).
- Only enable **ID tokens** or **Access tokens** under *Implicit grant and hybrid flows* if an app really needs it. App Service authentication without a client secret is one such case: it falls back to the implicit flow and needs ID tokens enabled.

## Matching rules and restrictions

These rules come from the reply URL restrictions page and apply to every platform.

| Rule | Detail |
| --- | --- |
| Scheme | Must start with `https`. `http` is allowed only for localhost. |
| Exact match | The URI in the request must match a registered value. The path is case-sensitive. |
| Trailing slash | A URI without a path segment (for example `https://contoso.com`) is returned with a trailing `/` when the response mode is query or fragment. A URI with a path is not given a trailing slash. Register exactly what your app sends. |
| Characters | Special characters `! $ ' ( ) , ;` are not supported. Internationalized domain names are not supported. |
| Query parameters | Allowed only for apps that sign in work or school accounts only. |
| Localhost port | The port is ignored when matching localhost. Do not register several localhost URIs that differ only by port; use different paths instead. |
| `127.0.0.1` | Preferred over `localhost` to avoid firewall or interface issues. An `http://127.0.0.1` URI must be added by editing `replyUrlsWithType` in the manifest. |
| IPv6 loopback | `[::1]` is not supported. |
| Wildcards | Avoid. Allowed only for work or school only apps and only through the manifest. Use the state parameter instead. |
| Where to add | On the application object (app registration). Never add redirect URIs to the service principal. |

### Use state instead of many URIs

When you have more environments or tenants than the limit allows, register one callback and carry the context in the `state` parameter. The reply URL doc requires CSRF protection on `state`: generate an unguessable value, store it in the session, and compare it on return. Do not put URLs or HTML in `state`; if you must encode a return location, encrypt or sign it and validate it against an allow list to avoid an open redirect.

## Sign-out URIs

| Setting | Where | Rule |
| --- | --- | --- |
| `post_logout_redirect_uri` | Query parameter on the Entra `end_session_endpoint` | Must match one of the registered redirect URIs. Without it, Entra shows a generic signed-out page. |
| Front-channel logout URL | Web or SPA platform on the app registration | Entra sends an HTTP GET to this URL when the user signs out of another app in the same session, so the app can clear its own session. Example: `https://example.com/frontchannel_logout`. |
| Easy Auth `post_logout_redirect_uri` | Query parameter on `/.auth/logout` | Relative paths work. A fully qualified URL must be on the same domain or listed in `--allowed-external-redirect-urls`. |

Microsoft.Identity.Web uses `/signout-callback-oidc` as the signed-out callback and `/signout-oidc` as the front-channel logout path in its tutorials.

## Redirect URIs per stack

### App Service authentication (Easy Auth)

Easy Auth uses a fixed callback: `https://<host>/.auth/login/aad/callback`, registered on the **Web** platform. The Express option adds it for the default host name. Every other host (custom domain, slot, Front Door host) needs its own entry.

Do not confuse this with `post_login_redirect_uri` on `/.auth/login/aad`, which only chooses the page inside your app after sign-in and is never registered in Entra.

### ASP.NET Core with Microsoft.Identity.Web

The default callback path is `/signin-oidc`. The tutorial registers `https://localhost:5001/signin-oidc` for local development.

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

On Linux App Service, TLS ends at the front end, so Kestrel sees `http`. Without forwarded headers, the app builds `http://contoso-web.azurewebsites.net/signin-oidc`, which does not match the registered `https` URI, and `UseHttpsRedirection` can loop. The ASP.NET Core proxy doc says to enable forwarded headers by setting `ASPNETCORE_FORWARDEDHEADERS_ENABLED=true` in non-IIS hosts. That switch does not restrict which proxies are trusted. By default `ForwardedHeadersOptions` trusts only loopback addresses, so configuring it without a matching `KnownProxies` entry does not fix the scheme on App Service. If you configure `ForwardedHeadersOptions` yourself, note that App Service has no universal proxy IP range for `KnownProxies`; read the peer address from `HttpContext.Connection.RemoteIpAddress` instead of guessing.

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

### Node.js with MSAL Node (Web platform)

The MSAL Node tutorial uses a confidential client, PKCE, and `form_post`, which Microsoft recommends for confidential clients because the code is not left in the URL.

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

Because `form_post` arrives as a cross-site POST to `/auth/redirect`, check that your session cookie settings still send the cookie on that request (for example `SameSite=None; Secure`); otherwise the state check fails.

### Browser SPA with MSAL.js (SPA platform)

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

Point `redirectUri` at a light page that does not itself trigger another sign-in, and register that exact path on the **SPA** platform, not Web.

## Plan URIs per environment

| Environment | Example URI | Notes |
| --- | --- | --- |
| Local development | `http://localhost:5000/signin-oidc` or `http://127.0.0.1:5000/signin-oidc` | Port is ignored when matching. Prefer a separate dev registration so production never trusts localhost. |
| Staging slot | `https://contoso-web-staging.azurewebsites.net/.auth/login/aad/callback` | Microsoft recommends a separate registration per slot for Easy Auth. |
| Production default host | `https://contoso-web.azurewebsites.net/signin-oidc` | Copy the real default host name from the portal; apps with a unique default host name use a longer pattern. |
| Custom domain | `https://app.contoso.com/signin-oidc` | Add before you switch DNS. |
| Behind Front Door or Application Gateway | `https://www.contoso.com/signin-oidc` | Register the public host, and make sure the app sees the public host and `https` scheme. |

For workloads in East Asia (Hong Kong) and Southeast Asia (Singapore), the host names differ per region, so a two-region deployment needs both default host names (or one shared custom domain behind Front Door) on the registration.

## Step-by-step in the portal

1. Sign in to the Microsoft Entra admin center and go to **Entra ID** > **App registrations**, then select the app.
2. Under **Manage**, select **Authentication**.
3. Select **Add Redirect URI** (or **Add a platform**), then pick **Web**, **Single-page application**, **iOS / macOS**, **Android**, or **Mobile and desktop applications**.
4. Enter the exact URI, and for Web or SPA, the front-channel logout URL if the app supports single sign-out.
5. Leave **Implicit grant and hybrid flows** unchecked unless a documented case needs it.
6. Select **Configure** or **Save**, then test sign-in on every host you registered.

## Step-by-step with Terraform

With the `azuread_application` resource, redirect URIs live inside the `web`, `single_page_application`, and `public_client` blocks. The azuread v3.10 docs describe the formats as: Web must be an `http` URL or URN, SPA must be `https`, and public client must be `https` or `ms-appx-web`. Keep localhost on a separate dev registration.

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

If you need different teams or pipelines to own different URI types, use `azuread_application_registration` with one `azuread_application_redirect_uris` resource per type (`Web`, `SPA`, or `PublicClient`). The provider docs state that `azuread_application_redirect_uris` is incompatible with `azuread_application`, so do not mix them on the same app.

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

## Step-by-step with the Azure CLI

`az ad app create` and `az ad app update` support `--web-redirect-uris` and `--public-client-redirect-uris`, but there is no flag for SPA URIs. Use `az rest` against Microsoft Graph for those.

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

Both commands replace the whole list for that platform. Read the current value first, or manage the list in one place (Terraform) so a CLI call does not remove another environment's URI.

## Limits

| Limit | Value | Source |
| --- | --- | --- |
| Redirect URIs per app (work or school accounts only: `AzureADMyOrg`, `AzureADMultipleOrgs`) | 256 | Reply URL restrictions |
| Redirect URIs per app (any audience that includes personal Microsoft accounts) | 100 | Reply URL restrictions |
| Can the URI count be raised? | No, for security reasons | Reply URL restrictions |
| Characters per redirect URI | 256 | Reply URL restrictions |
| SPA refresh token lifetime | 24 hours | Auth code flow |

## Cost notes

Redirect URIs have no charge of their own; they are a setting on the app registration, and no separate meter for them was found in the official docs. The cost risk is indirect: extra registrations per environment are free, but every app that uses features such as Conditional Access or group-based assignment needs the matching Entra licenses. Check current licensing with Microsoft before you design around a premium feature.

## Security best practices

- Register only URIs you control and use. Remove old slots, preview hosts, and decommissioned domains, because a dangling host name that someone else can claim could receive tokens.
- Use `https` everywhere except localhost, and keep localhost on a dev registration.
- Prefer auth code flow with PKCE. Leave implicit grant off.
- Use `form_post` for confidential web apps so codes do not sit in browser history or logs.
- Validate `state` on every callback and keep return locations on an allow list.
- Do not use wildcards; use the state parameter for multi-tenant or multi-subdomain routing.
- Keep the platform type correct: SPA for browser code, Web for server code. Never put a client secret in a SPA.
- Admins can enforce redirect URI restrictions through app management policies; see [App registration](/docs/cloud/azure/identity-security/app-registration).

## Troubleshooting

Always decode the `redirect_uri` in the failing request first. Open the browser developer tools, find the `/authorize` request to `login.microsoftonline.com`, URL-decode the `redirect_uri` value, and compare it character by character with the list under **Authentication**.

| Symptom or code | Likely cause | Fix |
| --- | --- | --- |
| `AADSTS50011` InvalidReplyTo | The `redirect_uri` is missing or does not match: wrong host, `http` instead of `https`, trailing slash, path case, or a new slot or domain not registered | Register the exact value, or fix the app so it sends the registered one. |
| `AADSTS50011` only on App Service Linux | App builds `http://` because TLS ends at the front end | Enable forwarded headers (`ASPNETCORE_FORWARDEDHEADERS_ENABLED=true`) or configure `ForwardedHeadersOptions`. |
| `AADSTS90102` InvalidUriParameter | The value is not a valid absolute URI, often a relative path or an unencoded value | Send a full absolute URI and URL-encode it. |
| `AADSTS700054` | The app asked for `id_token` from `/authorize` but ID token implicit grant is off | Switch to auth code flow, or enable ID tokens only if required (for example Easy Auth without a secret). |
| `AADSTS50148` | `code_verifier` does not match the `code_challenge` | Keep the verifier in the same session that started sign-in; check sticky sessions or a shared session store when scaled out. |
| `AADSTS700025` | A public client (SPA or native) sent a secret or client assertion | Remove the credential from the public client, or use a Web platform URI with a server-side app. |
| `AADSTS50194` | A single-tenant app used the `/common` endpoint | Use the tenant-specific authority `https://login.microsoftonline.com/<tenant-id>`. |
| Browser console: blocked by CORS policy on `/oauth2/v2.0/token` | The URI is registered as Web, not SPA | Move the URI to the SPA platform. |
| `invalid_request`: cross-origin token redemption is permitted only for the Single-Page Application client-type | Same cause as above | Move the URI to the SPA platform. |
| Sign-out ends on the generic Microsoft page | `post_logout_redirect_uri` is not registered or is missing | Register it as a redirect URI and send it URL-encoded. |
| Redirect loop after sign-in | HTTPS redirection with a wrong scheme behind a proxy, or a redirect page that starts sign-in again | Fix forwarded headers; make the redirect page skip auto sign-in. |

## Common pitfalls

| Pitfall | What happens | Avoid it by |
| --- | --- | --- |
| Trailing slash mismatch | `AADSTS50011` for `https://contoso.com` vs `https://contoso.com/` in some flows | Register exactly what the app sends; prefer URIs with a path. |
| `http` behind a proxy | App sends `http://` and Entra rejects it | Forward `X-Forwarded-Proto` and run the middleware first. |
| Wrong platform type | CORS error in SPAs, or secrets used where they should not be | SPA for browser code, Web for server code. |
| Several localhost URIs that differ only by port | They match the same entry, which is confusing and hides bugs | Differentiate by path. |
| Wildcards or query parameters | Rejected for personal account apps, and they widen the attack surface | Use the state parameter. |
| Adding URIs on the service principal | No effect on sign-in | Edit the application object. |
| CLI update replaces the list | Another environment's URI disappears | Manage all URIs in one Terraform resource. |
| New slot or custom domain not registered | Sign-in breaks only on that host | Add URIs as part of the slot or domain rollout. |
| Production registration trusts localhost | A local app on any machine can receive production tokens | Separate dev registration. |

## Production checklist

- [ ] Every production host (default, custom domain, Front Door) has an exact `https` redirect URI.
- [ ] Staging slots use their own registration, or at least their own URIs, and old ones are removed.
- [ ] No localhost, wildcard, or test URIs on the production registration.
- [ ] Platform type is correct for each URI (Web vs SPA vs public client).
- [ ] Implicit grant is off unless a documented case requires it.
- [ ] Apps behind a proxy see the public host and `https` scheme.
- [ ] `state` is validated and return URLs are on an allow list.
- [ ] `post_logout_redirect_uri` and the front-channel logout URL are registered and tested.
- [ ] Redirect URIs are managed in Terraform and reviewed in pull requests.
- [ ] The URI count stays well under 256 (or 100 for personal accounts).

## Related pages

- [App Service authentication](/docs/cloud/azure/identity-security/app-service-authentication)
- [App registration](/docs/cloud/azure/identity-security/app-registration)
- [App roles](/docs/cloud/azure/identity-security/app-roles)
- [Microsoft Graph API](/docs/cloud/azure/identity-security/microsoft-graph-api)
- [Zero Trust](/docs/cloud/azure/identity-security/zero-trust)
- [Azure App Service](/docs/cloud/azure/app-service)

Checked against the official docs in December 2026.

## References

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
