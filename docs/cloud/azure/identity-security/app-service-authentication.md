---
sidebar_position: 1
description: How App Service built-in authentication (Easy Auth) signs users in with Microsoft Entra ID, protects APIs, and passes identity to your code.
author: ShigureDD
tags:
  - Azure
  - App Service
  - Microsoft Entra ID
  - Authentication
  - Security
keywords:
  - Easy Auth
  - App Service authentication
  - authsettingsV2
  - X-MS-CLIENT-PRINCIPAL
  - Microsoft Entra ID
  - Terraform auth_settings_v2
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# App Service authentication (Easy Auth)

App Service authentication, often called **Easy Auth**, is a built-in sign-in layer for Azure App Service and Azure Functions. It sits in front of your code, talks to Microsoft Entra ID (or another identity provider), and hands your app the signed-in user as HTTP headers. You can protect a site or an API without adding an authentication library.

This page covers the Microsoft Entra ID provider only. For the app registration itself, see [App registration](/docs/cloud/azure/identity-security/app-registration). For the callback URL rules, see [Redirect URIs](/docs/cloud/azure/identity-security/redirect-uris).

## What it does

- Authenticates users and clients with the configured provider.
- Validates, stores, and refreshes tokens.
- Manages the authenticated session with a cookie.
- Injects identity information into request headers for your code.

By default it does **authentication only**, not authorization. Any user in the tenant can get a token for the app unless you add restrictions (see [Restrict who can sign in](#restrict-who-can-sign-in)).

### How it runs: Windows vs Linux

| Platform | How the middleware runs |
| --- | --- |
| Windows (code, not containers) | A native IIS module in the same sandbox as your app. Failed request tracing shows it as `EasyAuthModule_32/64`. |
| Linux and containers | A separate, isolated container on the same VM (Ambassador pattern). It forwards the request to your app with identity headers. |

In both cases the middleware runs before your code and is configured outside the app (portal, ARM, CLI, or Terraform), so it does not need a code change.

## When to use it and when not to

Use Easy Auth when:

- You want sign-in for an internal site or admin tool with little or no code.
- Your app runs on a stack without a good Entra library.
- You protect an API that only needs "valid token from my tenant" plus simple checks.

Use [Microsoft.Identity.Web](https://learn.microsoft.com/en-us/entra/msidweb/) or MSAL instead when:

- You need fine-grained authorization in code (policies, scopes per endpoint, incremental consent).
- You call downstream APIs on behalf of the user with more control than the token store gives.
- The app must run the same way outside App Service (local, AKS, Container Apps with different auth).
- You need multitenant tenant validation. Easy Auth does not validate which tenant a request comes from in multitenant mode.

| Question | Easy Auth | Microsoft.Identity.Web |
| --- | --- | --- |
| Code change | None | NuGet package and startup code |
| Runs outside App Service | No | Yes |
| Validates `roles` and `scp` | No (your code must check) | Yes, with policies and attributes |
| Token cache | Token store (per session) | In-memory or distributed cache |
| Works together | Microsoft.Identity.Web can read App Service auth headers | |

## How the flow works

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

With a client secret (or a managed identity assertion) configured, Easy Auth uses the hybrid flow (`code id_token`) and can get access tokens. Without a secret it falls back to the implicit flow (`id_token`), which Microsoft does not recommend.

## Key concepts

### authsettingsV2

The current configuration API is `Microsoft.Web/sites/config/authsettingsV2`. The older V1 `authsettings` format is still visible in some tools; do not mix them. The Azure CLI `az webapp auth` commands use the V2 format through the `authV2` extension.

### Express vs existing app registration

| Option | What happens | Use when |
| --- | --- | --- |
| Express (create new) | The portal creates an app registration, adds the callback URL, and stores a client secret in the slot-sticky app setting `MICROSOFT_PROVIDER_AUTHENTICATION_SECRET`. | Quick start, proof of concept. |
| Pick existing registration | You supply the client ID, issuer, and secret setting name. | Production, IaC, separate registration per slot or environment. |

Express setup sets the issuer to the legacy `https://sts.windows.net/` form. Change it to `https://login.microsoftonline.com/<tenant-id>/v2.0` for v2.0 tokens.

### Unauthenticated requests

| Action | Typical use |
| --- | --- |
| `RedirectToLoginPage` (HTTP 302) | Websites with a browser user |
| `Return401` | APIs called with a bearer token |
| `Return403` or `Return404` | Hide the app from unauthenticated callers |
| `AllowAnonymous` | Your code decides; Easy Auth still populates headers when a session or token is present |

Enabling Easy Auth redirects all HTTP requests to HTTPS, even if the HTTPS-only setting is off. You can turn this off with `requireHttps` in V2 config, but you should not.

### Endpoints

| Path | Purpose |
| --- | --- |
| `/.auth/login/aad` | Start sign-in. Also accepts a POST with an access token (client-directed flow). |
| `/.auth/login/aad/callback` | Provider callback. This is the redirect URI you register. |
| `/.auth/me` | Returns the session tokens and claims as JSON. Needs the token store. |
| `/.auth/refresh` | Refreshes provider tokens. Needs a refresh token (see below). |
| `/.auth/logout` | Clears the cookie, deletes stored tokens, and signs out of Entra. Redirects to `/.auth/logout/complete` unless you pass `post_logout_redirect_uri`. |

`post_login_redirect_uri` (where to land after sign-in) is not the same as the provider redirect URI. The post-login and post-logout targets must be on the same domain or listed in **Allowed external redirect URLs**.

### Token store and identity headers

The token store caches tokens per session. Turn it on if your code needs `/.auth/me`, the token headers, or `/.auth/refresh`.

| Header | Content |
| --- | --- |
| `X-MS-CLIENT-PRINCIPAL` | Base64 JSON with `auth_typ`, `name_typ`, `role_typ`, and `claims` (`typ` and `val` pairs) |
| `X-MS-CLIENT-PRINCIPAL-ID` | User object ID |
| `X-MS-CLIENT-PRINCIPAL-NAME` | User name |
| `X-MS-CLIENT-PRINCIPAL-IDP` | Provider, `aad` for Entra |
| `X-MS-TOKEN-AAD-ID-TOKEN` | ID token |
| `X-MS-TOKEN-AAD-ACCESS-TOKEN` | Access token (only when a client secret or assertion is configured) |
| `X-MS-TOKEN-AAD-EXPIRES-ON` | Access token expiry |
| `X-MS-TOKEN-AAD-REFRESH-TOKEN` | Refresh token (only with `offline_access`) |

App Service strips these headers from incoming external requests, so a client cannot inject them while Easy Auth is on. If Easy Auth is off, nothing strips them; see [Common pitfalls](#common-pitfalls).

To get a refresh token, add `offline_access` to the login parameters, for example `scope=openid profile email offline_access` in `loginParameters`.

### Allowed token audiences and calling the app as an API

A client can call the app with `Authorization: Bearer <token>`. Easy Auth accepts a token whose `aud` is the app's client ID by default. If clients request tokens with the Application ID URI (for example `api://00000000-0000-0000-0000-000000000000`), add that URI to **Allowed token audiences**.

To let clients request a scope, open the app registration, go to **Expose an API**, set the Application ID URI, and add a scope such as `user_impersonation`. Details are on the [App registration](/docs/cloud/azure/identity-security/app-registration) page.

Built-in checks you can add for API callers (ARM or REST only, under `defaultAuthorizationPolicy`):

- `allowedApplications`: allowed client IDs, checked against `appid` or `azp`.
- `allowedPrincipals.identities`: allowed object IDs, checked against `oid`.
- App setting `WEBSITE_AUTH_AAD_ALLOWED_TENANTS`: allowed tenant IDs.
- App setting `WEBSITE_AUTH_AAD_REQUIRE_CLIENT_SERVICE_PRINCIPAL`: require an `oid` claim.

Requests that fail these checks get HTTP 403.

For daemon clients, define an app role, grant it as an application permission, and give admin consent. The token gets a `roles` claim, but **Easy Auth does not validate roles**; your code must.

### Excluded paths

Use excluded paths for health probes or public assets, for example `/health` or `/public/*`. Configure them with `globalValidation.excludedPaths` in V2 config, a file-based config, `az webapp auth update --excluded-paths`, or `excluded_paths` in Terraform.

### Restrict who can sign in

1. In **Enterprise applications**, open the service principal and set **Assignment required?** to **Yes**.
2. Assign users or groups. Group-based assignment needs Microsoft Entra ID P1 or P2, and nested groups are not supported.
3. Optionally define [app roles](/docs/cloud/azure/identity-security/app-roles) and check the `roles` claim in your code.

Users without an assignment get `AADSTS50105` at sign-in.

### Managed identity for downstream calls

Easy Auth handles inbound identity. For outbound calls to Key Vault, Azure SQL, Storage, or Microsoft Graph, give the app a managed identity and use `DefaultAzureCredential` or `ManagedIdentityCredential`. Store secrets as [Key Vault references](https://learn.microsoft.com/en-us/azure/app-service/app-service-key-vault-references), for example `@Microsoft.KeyVault(SecretUri=https://kv-contoso.vault.azure.net/secrets/contoso-api)`. App Service caches the referenced values and refetches them every 24 hours, or immediately after a configuration change. For Azure SQL, see [Azure SQL](/docs/cloud/azure/azure-sql).

You can also replace the Easy Auth client secret with a managed identity (workforce tenants only):

1. Create a user-assigned managed identity and assign it only to this app.
2. On the app registration, add a federated identity credential that trusts that identity.
3. Add a slot-sticky app setting `OVERRIDE_USE_MI_FIC_ASSERTION_CLIENTID` with the managed identity's **client ID** (not the app registration's).
4. Set **Client secret setting name** to `OVERRIDE_USE_MI_FIC_ASSERTION_CLIENTID`.

### Slots and custom domains

The callback URL is built from the host name the browser uses. Every host needs its own redirect URI on the app registration:

| Host | Redirect URI to register |
| --- | --- |
| Production default host | `https://contoso-web.azurewebsites.net/.auth/login/aad/callback` |
| Staging slot | `https://contoso-web-staging.azurewebsites.net/.auth/login/aad/callback` |
| Custom domain | `https://app.contoso.com/.auth/login/aad/callback` |

Copy the real default host name from the portal; apps created with a unique default host name use a different pattern. Microsoft recommends a separate app registration per slot so permissions and consent do not leak between environments. Authentication settings are applied from the target slot during a swap, and swap with preview is not available when authentication is enabled in one of the slots.

Behind Azure Front Door or another reverse proxy, set the forward proxy convention to `Standard` so Easy Auth builds the callback from `X-Forwarded-Host`. Use `az webapp auth update --proxy-convention Standard` or `forward_proxy_convention` in Terraform. Disable caching for the auth paths.

## Step-by-step in the portal

1. Create the app registration first (or let Express create it). See [App registration](/docs/cloud/azure/identity-security/app-registration).
2. In the web app, open **Settings > Authentication > Add identity provider** and pick **Microsoft**.
3. Choose **Workforce configuration (current tenant)** and either create a new registration or pick the existing one.
4. Set **Restrict access** to **Require authentication** and pick **HTTP 302** for a site or **HTTP 401** for an API.
5. Turn on the token store if your code reads tokens.
6. Save, then change the issuer to the v2.0 URL if Express set the legacy one.
7. Add a redirect URI for every slot and custom domain.
8. In **Enterprise applications**, set **Assignment required?** to **Yes** and assign users or groups.

## Step-by-step with Terraform

Illustrative only. The example uses azurerm `~> 5.16` and azuread `~> 3.10`, deploys in East Asia (Hong Kong), and uses a managed identity federated credential instead of a client secret. Do not apply it as is.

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

# Identity used only as the Easy Auth client assertion
resource "azurerm_user_assigned_identity" "easyauth" {
  name                = "id-contoso-web-easyauth"
  resource_group_name = azurerm_resource_group.web.name
  location            = azurerm_resource_group.web.location
}

resource "azuread_application_registration" "web" {
  display_name                       = "contoso-web"
  sign_in_audience                   = "AzureADMyOrg"
  requested_access_token_version     = 2
  implicit_id_token_issuance_enabled = true # hybrid flow returns an id_token
}

# Trust the managed identity instead of using a client secret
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

# Separate resource avoids a dependency cycle between the app and the registration
resource "azuread_application_redirect_uris" "web" {
  application_id = azuread_application_registration.web.id
  type           = "Web"
  redirect_uris = [
    "https://${azurerm_linux_web_app.web.default_hostname}/.auth/login/aad/callback",
    "https://app.contoso.com/.auth/login/aad/callback",
  ]
}

# Application ID URI that matches allowed_audiences above
resource "azuread_application_identifier_uri" "web" {
  application_id = azuread_application_registration.web.id
  identifier_uri = "api://${azuread_application_registration.web.client_id}"
}

resource "azuread_service_principal" "web" {
  client_id                    = azuread_application_registration.web.client_id
  app_role_assignment_required = true
}
```

Notes:

- `azuread_application_redirect_uris` works with `azuread_application_registration`, not with `azuread_application`.
- `client_secret_setting_name` must name a setting that exists in `app_settings`.
- `allowed_audiences` in `active_directory_v2` is optional in azurerm 5.16. Set it when clients request tokens for the Application ID URI, and expose that URI on the registration (here with `azuread_application_identifier_uri`). If you change the audiences outside Terraform, for example with `az webapp auth microsoft update --allowed-token-audiences`, the next `terraform plan` shows drift.
- Repeat the federated credential and redirect URI for a slot, or better, give the slot its own registration.

The CLI equivalent for the provider settings (illustrative, needs the `authV2` extension):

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

## Reading the principal in code

### ASP.NET Core

Illustrative minimal API that decodes `X-MS-CLIENT-PRINCIPAL`. Only trust this header when Easy Auth is enabled on the app.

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

    // Easy Auth does not check roles. Do it here.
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

`Results.Forbid()` needs an authentication scheme registered in a real app; in a pure Easy Auth app, return `Results.StatusCode(403)` instead. If you already use Microsoft.Identity.Web, it can read the App Service authentication headers for you.

### Node.js

Illustrative Express handler:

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

  // Easy Auth does not check roles. Do it here.
  if (!roles.includes("Orders.Read")) {
    return res.status(403).end();
  }

  return res.json({ name, roles });
});

app.listen(process.env.PORT || 8080);
```

### Calling Key Vault with the managed identity (Node.js)

```javascript
import { DefaultAzureCredential } from "@azure/identity";
import { SecretClient } from "@azure/keyvault-secrets";

// Illustrative. With a user-assigned identity, pass its client ID.
const credential = new DefaultAzureCredential({
  managedIdentityClientId: process.env.AZURE_CLIENT_ID,
});
const client = new SecretClient("https://kv-contoso.vault.azure.net", credential);
const secret = await client.getSecret("contoso-api");
```

## Limits

| Item | Limit | Source |
| --- | --- | --- |
| Session cookie lifetime (default) | 8 hours (`cookie_expiration_time` default `08:00:00`) | App Service OAuth tokens doc, azurerm docs |
| Token refresh grace period (default) | 72 hours | App Service OAuth tokens doc |
| `allowedPrincipals.identities` | 500 characters in total | Entra provider doc |
| `WEBSITE_AUTH_AAD_ALLOWED_TENANTS` | Up to 10 tenant IDs | Entra provider doc |
| Redirect URIs per app registration | 256 (work or school accounts only) or 100 (with personal accounts) | Redirect URI restrictions doc |
| Slot host name | Site name up to 40 characters, slot name up to 19 characters | Deployment slots doc |
| Swap with preview | Not available when authentication is enabled in one of the slots | Deployment slots doc |
| Groups in a JWT | 200, then an overage claim | Group claims doc |

## Cost notes

- Easy Auth is part of App Service and Azure Functions. I did not find a separate meter for it; you pay for the App Service plan as usual.
- Group-based assignment to the enterprise app needs Microsoft Entra ID P1 or P2.
- Conditional Access for users needs Entra ID P1 or above. Conditional Access for workload identities needs Microsoft Entra Workload ID Premium.
- Key Vault references and managed identities add Key Vault operations, which are billed per operation. Check the current price on the Azure pricing page.

## Security best practices

- Use a managed identity federated credential or a certificate instead of a client secret. If you must use a secret, keep it in Key Vault and reference it.
- Set the issuer to the v2.0 endpoint and set `requestedAccessTokenVersion` to 2 on the registration.
- Turn on **Assignment required** and assign groups, or check app roles in code.
- Return 401 for APIs. Do not rely on cookies for API callers.
- Validate `roles` or `scp` in code. Easy Auth does not.
- Keep the token store off if your code does not need tokens.
- Use a separate app registration per slot or environment.
- Keep `requireHttps` on and turn on HTTPS only for the app.
- Pin the runtime version only if you must, and review it; the default `~1` gets fixes.

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `AADSTS50011` after sign-in | The callback URL for this host is not registered | Add `https://<host>/.auth/login/aad/callback` as a Web redirect URI. See [Redirect URIs](/docs/cloud/azure/identity-security/redirect-uris). |
| `AADSTS50105` | Assignment required is on and the user is not assigned | Assign the user or a group to the enterprise app. |
| `AADSTS700054` (`id_token` not enabled) | ID token issuance is off on the registration | Enable ID tokens on the Web platform for the hybrid flow. |
| `AADSTS7000215` or `AADSTS7000222` | Wrong or expired client secret | Rotate the secret in Key Vault, or switch to a managed identity credential. |
| API returns 401 with a valid token | `aud` is the App ID URI but only the client ID is allowed | Add the App ID URI to allowed token audiences. |
| API returns 403 | Failed `allowedApplications`, `allowedPrincipals`, or tenant check | Check the caller's `appid`, `azp`, `oid`, and `tid`. |
| `/.auth/me` returns nothing | Token store is off | Turn on the token store. |
| No access token header | No client secret or assertion configured | Configure a secret setting or the managed identity setting. |
| `/.auth/refresh` fails | No refresh token | Add `offline_access` to the login scope. |
| Redirect loop behind Front Door | Callback built from the App Service host | Set forward proxy convention to `Standard` and disable caching for `/.auth/*`. |

## Common pitfalls

| Pitfall | What happens | Avoid it |
| --- | --- | --- |
| Missing redirect URI for a custom domain or slot | `AADSTS50011` on that host only | Register one callback per host, or one registration per slot. |
| Cookie-based auth on an API | Clients get a 302 to an HTML sign-in page | Use `Return401` and bearer tokens for APIs. |
| Trusting `X-MS-CLIENT-PRINCIPAL` when Easy Auth is off | Anyone can send the header and impersonate a user | Only read the header when Easy Auth is on, and restrict network access. |
| Thinking Easy Auth checks roles | Every tenant user gets in | Turn on assignment required and check roles in code. |
| Leaving the Express legacy issuer | v1 tokens and confusing audience errors | Use `https://login.microsoftonline.com/<tenant-id>/v2.0`. |
| Sharing one registration across slots | A test change affects production consent | Separate registrations per slot. |
| Assuming multitenant tenant checks | Users from any tenant can sign in | Use `WEBSITE_AUTH_AAD_ALLOWED_TENANTS` or validate `tid` in code. |

## Production checklist

- [ ] Issuer is the v2.0 endpoint for your tenant.
- [ ] Client secret replaced by a managed identity credential or certificate, or the secret is a Key Vault reference.
- [ ] Redirect URIs registered for every host (default, slots, custom domains), all HTTPS.
- [ ] Unauthenticated action is 302 for sites and 401 for APIs.
- [ ] Assignment required is on, with groups assigned.
- [ ] Roles or scopes are checked in code.
- [ ] Allowed token audiences include the App ID URI if clients use it.
- [ ] Token store only on when needed.
- [ ] Excluded paths cover health probes only.
- [ ] Forward proxy convention set if the app is behind Front Door or Application Gateway.
- [ ] Downstream calls use a managed identity.
- [ ] Configuration is in Terraform or Bicep, not only in the portal.

## Related pages

- [App registration](/docs/cloud/azure/identity-security/app-registration)
- [App roles](/docs/cloud/azure/identity-security/app-roles)
- [Redirect URIs](/docs/cloud/azure/identity-security/redirect-uris)
- [Microsoft Graph API](/docs/cloud/azure/identity-security/microsoft-graph-api)
- [Zero Trust](/docs/cloud/azure/identity-security/zero-trust)
- [Azure Web App](/docs/cloud/azure/app-service)
- [API Management](/docs/cloud/azure/api-management-service)

Checked against the official docs in December 2026.

## References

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
