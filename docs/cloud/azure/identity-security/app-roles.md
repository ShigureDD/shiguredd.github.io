---
sidebar_position: 3
description: Define app roles in a Microsoft Entra app registration, assign them to users, groups and client apps, and enforce the roles claim in ASP.NET Core and Node.js.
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

App roles are the way I do coarse-grained authorization for my own APIs on Azure. You define the
roles once on the app registration, assign them to users, groups or client applications, and
Microsoft Entra ID puts the assigned role values in the `roles` claim of the token. The API only
has to check a string in a validated token: no database lookup, no group ID mapping.

| Item | Value |
| --- | --- |
| Where roles are defined | `appRoles` on the application object (app registration) |
| Where roles are assigned | The service principal (Enterprise applications) of the app that defines them |
| Token claim | `roles` (string array) |
| Assignable to | Users, groups (security groups), service principals (client apps, managed identities) |
| Terraform providers used below | hashicorp/azuread `~> 3.10` |

Checked against the official docs in December 2026.

Related pages: [App registration](/docs/cloud/azure/identity-security/app-registration) covers the
application object itself, and [App Service authentication](/docs/cloud/azure/identity-security/app-service-authentication)
shows how Easy Auth can enforce "assignment required" in front of an app.

## When to use app roles (and when not to)

| Mechanism | What it answers | Lives in | Good for | Not good for |
| --- | --- | --- | --- | --- |
| **App roles** | "What may this user or app do in *my* app?" | Your app registration | Roles like `Orders.Read`, `Admin`, app-only permissions for daemons | Per-record permissions, tenant-wide grouping |
| **Scopes** (delegated permissions) | "What has the user allowed this client to do on their behalf?" | `oauth2PermissionScopes` on the API | Delegated calls from a web app or SPA | Deciding what the user is allowed to do (a scope is consent, not a role) |
| **Groups claim** | "Which directory groups is this user in?" | Directory groups | Reusing existing groups across many apps | Large tenants (overage), readability (GUIDs in code) |
| **Azure RBAC** | "What may this principal do on Azure *resources*?" | Azure Resource Manager | Access to subscriptions, Key Vault, Storage, SQL data plane | Authorization inside your own application code |

My rule of thumb: scopes describe what the **client** may do, app roles describe what the
**caller** may do. A protected API usually checks both: `scp` for delegated calls and `roles` for
app-only calls. Do not use app roles for fine-grained, per-object permissions; keep those in your
own data store.

```mermaid
sequenceDiagram
    participant U as User
    participant W as Web app in East Asia
    participant E as Microsoft Entra ID
    participant A as contoso-api
    U->>W: Sign in
    W->>E: Authorization code request, scope api://11111111-1111-1111-1111-111111111111/Orders.Access
    E->>E: Check assignment and consent
    E-->>W: Access token with scp and roles
    W->>A: GET /orders (Bearer token)
    A->>A: Validate signature, iss, aud, then check roles
    A-->>W: 200 or 403
```

In the examples on this page, `11111111-1111-1111-1111-111111111111` stands for the API's
application (client) ID. The Application ID URI uses the recommended `api://<client-id>` form, as on
the [App registration](/docs/cloud/azure/identity-security/app-registration) page, and
`Orders.Access` is the delegated scope the API exposes (it is defined in the Terraform in section
8). The web app requests that scope; the `roles` claim comes from the user's app role assignments,
whatever scope was requested.

## 1. Define the roles on the app registration

In the portal: **App registrations** > your API > **App roles** > **Create app role**. Each role has:

| Property | Notes |
| --- | --- |
| `displayName` | Shown in the assignment and consent screens. |
| `allowedMemberTypes` | `User` (users and groups), `Application` (client apps, shown as an application permission), or both. |
| `value` | The string that appears in the `roles` claim. No spaces allowed. Treat it as an API contract. |
| `id` | A GUID that must stay stable. Generate it once. |
| `description` | Shown to admins during assignment and consent. |
| `isEnabled` | Must be set to `false` (and saved) before a role can be deleted. |

The same definition in the app manifest (`appRoles`), illustrative:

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

Microsoft recommends separate roles for users and for applications, so that an app-only role
cannot be confused with what a signed-in user may do. I follow that: user roles look like
`Orders.Read`, app-only roles end in `.All`.

:::warning Deleting a role
You cannot delete an enabled role. Set `isEnabled` to `false`, save, then remove it. A disabled
role can no longer be assigned, but existing assignments stay and the role keeps appearing in
tokens until those assignments are removed. Remove the assignments first.
:::

## 2. Assign roles to users and groups

In the portal: **Enterprise applications** > your API > **Users and groups** > **Add user/group**,
pick the principal and the role.

- Assigning a **group** requires Microsoft Entra ID P1 or P2. On the free tier you can only assign
  users directly.
- **Nested groups are not supported**: only direct members of the assigned group get the role.
- If the app defines no roles, assignments use the built-in "Default Access" role, which only
  grants sign-in and produces no `roles` claim.

### Assignment required

By default, any user in the tenant can get a token for your app; roles are simply absent for
unassigned users. Turn on **Assignment required?** (Enterprise applications > Properties) so that
Entra ID refuses to issue a token to users who have no assignment. They get `AADSTS50105`
instead of a token without roles. In Graph PowerShell this is the `appRoleAssignmentRequired`
property:

```powershell
# Illustrative
Connect-MgGraph -Scopes "Application.ReadWrite.All"
Update-MgServicePrincipal -ServicePrincipalId 00000000-0000-0000-0000-000000000000 -AppRoleAssignmentRequired:$true
```

I turn it on for every internal line-of-business app. It moves "who can sign in" from code into
the directory, where auditors can see it.

## 3. Assign roles to client applications (app-only)

For roles with `allowedMemberTypes` containing `Application`, the client app requests them as
**application permissions**:

1. Client app registration > **API permissions** > **Add a permission** > **My APIs** > your API >
   **Application permissions** > select `Orders.Sync.All`.
2. An admin grants **admin consent**. Behind the scenes this creates an app role assignment from
   the client's service principal to your API's service principal.

The same assignment through Microsoft Graph with `az rest` (illustrative; `resourceId` is the API's
service principal object ID, `principalId` the client's service principal or managed identity
object ID):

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

This is also how you give a **managed identity** a role on your API: there is no portal screen for
it, so use Graph (as above), Graph PowerShell or Terraform.

## 4. The roles claim in tokens

- **Access tokens** for your API carry `roles` for both user assignments and app-only
  assignments.
- **ID tokens** carry `roles` when the user signs in to the app that defines the roles, which is
  handy for a web app that is its own resource.
- App-only tokens (client credentials) have `roles` and **no** `scp` claim. Delegated tokens have
  `scp` and, if the user is assigned, `roles`.
- Roles are evaluated at token issuance. A new assignment shows up only after the client gets a
  **new** token, so a cached token (up to its lifetime) still has the old roles.

An illustrative decoded access token for the daemon:

```json
{
  "aud": "11111111-1111-1111-1111-111111111111",
  "iss": "https://login.microsoftonline.com/00000000-0000-0000-0000-000000000000/v2.0",
  "azp": "44444444-4444-4444-4444-444444444444",
  "roles": ["Orders.Sync.All"],
  "ver": "2.0"
}
```

## 5. Enforce roles in ASP.NET Core

With Microsoft.Identity.Web (illustrative, .NET 8 or later):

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
    // Any one of the listed roles is enough.
    options.AddPolicy("OrdersReader", p => p.RequireRole("Orders.Read", "Orders.Admin"));
    // App-only callers (daemons) only.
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

// Controller style works the same way:
[Authorize(Roles = "Orders.Admin")]
public class AdminController : Microsoft.AspNetCore.Mvc.ControllerBase { }
```

`appsettings.json` (no secret is needed to validate tokens):

```json
{
  "AzureAd": {
    "Instance": "https://login.microsoftonline.com/",
    "TenantId": "00000000-0000-0000-0000-000000000000",
    "ClientId": "11111111-1111-1111-1111-111111111111"
  }
}
```

Microsoft.Identity.Web also offers `HttpContext.ValidateAppRole("Orders.Sync.All")` and the
`[RequiredScope]` attribute for scope checks. If a token has neither `scp` nor `roles`, the
library rejects it with `IDW10201` ("Neither scope or roles claim was found in the bearer token").
If `User.IsInRole` returns false while the token clearly contains the role, check that the role
claim type is mapped to `roles` (it is when you use Microsoft.Identity.Web defaults).

## 6. Enforce roles in Node.js

Validate the JWT yourself with [jose](https://github.com/panva/jose) (v6, `createRemoteJWKSet` and
`jwtVerify`), then check `roles`. Illustrative Express middleware:

```js
import express from "express";
import { createRemoteJWKSet, jwtVerify } from "jose";

const tenantId = "00000000-0000-0000-0000-000000000000";
const apiClientId = "11111111-1111-1111-1111-111111111111"; // aud for v2 tokens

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

Two details that bite people: v2.0 tokens use the API's **client ID** as `aud` and the
`.../v2.0` issuer; v1.0 tokens use the app ID URI as `aud` and `https://sts.windows.net/`
plus the tenant ID as issuer. Set `requestedAccessTokenVersion` to `2` on the API registration so
you only have to handle one format (see [App registration](/docs/cloud/azure/identity-security/app-registration)).

## 7. Daemon example: client credentials and `.default`

A background worker (for example an [Azure Function on a timer](/docs/cloud/azure/function-app-cron-job))
requests a token for the API with the `.default` scope, which means "all application permissions
already granted to me". Prefer a managed identity; this MSAL Node sample uses a secret only to
show the shape (illustrative):

```js
import { ConfidentialClientApplication } from "@azure/msal-node";

const cca = new ConfidentialClientApplication({
  auth: {
    clientId: "44444444-4444-4444-4444-444444444444",
    authority: "https://login.microsoftonline.com/00000000-0000-0000-0000-000000000000",
    clientSecret: process.env.CLIENT_SECRET, // <client-secret> from Key Vault, never in code
  },
});

const result = await cca.acquireTokenByClientCredential({
  scopes: ["api://11111111-1111-1111-1111-111111111111/.default"],
});
// result.accessToken carries roles: ["Orders.Sync.All"]
```

With a managed identity and `@azure/identity`, the same call is
`new DefaultAzureCredential().getToken("api://11111111-1111-1111-1111-111111111111/.default")`.

## 8. Terraform step by step

Illustrative, hashicorp/azuread `~> 3.10`. The role and scope IDs are placeholders: generate real
ones once (`[guid]::NewGuid()`) and never change them. The Application ID URI is set to
`api://<client-id>` in a separate `azuread_application_identifier_uri` resource, because the client ID
only exists after the application is created.

A friendly URI such as `api://contoso-api` contains no verified domain, tenant ID, or app ID, so the
default identifier URI policy would normally reject it. It is accepted only because apps with
`requested_access_token_version = 2` are exempt from that check by default. Prefer
`api://<client-id>` (or a verified domain) so the URI does not depend on that exemption.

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

# api://<client-id> needs the client ID, so set it in a separate resource
resource "azuread_application_identifier_uri" "api" {
  application_id = azuread_application.api.id
  identifier_uri = "api://${azuread_application.api.client_id}"
}

resource "azuread_service_principal" "api" {
  client_id                    = azuread_application.api.client_id
  app_role_assignment_required = true
}

# A user
data "azuread_user" "alice" {
  user_principal_name = "alice@contoso.com"
}

resource "azuread_app_role_assignment" "alice_reader" {
  app_role_id         = azuread_service_principal.api.app_role_ids["Orders.Read"]
  principal_object_id = data.azuread_user.alice.object_id
  resource_object_id  = azuread_service_principal.api.object_id
}

# A group (needs Entra ID P1 or P2; direct members only)
data "azuread_group" "backoffice" {
  display_name     = "sg-backoffice"
  security_enabled = true
}

resource "azuread_app_role_assignment" "backoffice_reader" {
  app_role_id         = azuread_service_principal.api.app_role_ids["Orders.Read"]
  principal_object_id = data.azuread_group.backoffice.object_id
  resource_object_id  = azuread_service_principal.api.object_id
}

# A client app or managed identity (this is the admin consent for an application permission)
data "azuread_service_principal" "sync_worker" {
  object_id = "77777777-7777-7777-7777-777777777777"
}

resource "azuread_app_role_assignment" "sync_worker" {
  app_role_id         = azuread_service_principal.api.app_role_ids["Orders.Sync.All"]
  principal_object_id = data.azuread_service_principal.sync_worker.object_id
  resource_object_id  = azuread_service_principal.api.object_id
}
```

The identity running Terraform needs `AppRoleAssignment.ReadWrite.All` plus `Application.Read.All`
(or a broader permission such as `Application.ReadWrite.All`) when it is a service principal, or
the Application Administrator role when it is a user.

## Limits

| Limit | Value | Notes |
| --- | --- | --- |
| Permission definitions per app or service principal | 700 by default | Shared by `appRoles` and `oauth2PermissionScopes`; disabled roles count. Exceeding it fails with "exceeds the set maxValuesCount limit: 700 for property: Entitlement". |
| Entries in the application manifest | 1,200 | Separate manifest limit. |
| Role `value` | No spaces | Use dots, for example `Orders.Read`. |
| Groups claim before overage (JWT) | 200 groups | Above this, `groups` is replaced by an overage indicator and you must call Graph. App roles do not have this problem. |
| Groups claim before overage (SAML) | 150 groups | |
| Group-based assignment | Entra ID P1 or P2 | Nested group membership is not honoured. |

## Cost and licensing

App roles themselves are free. Assigning roles to **groups** needs Microsoft Entra ID P1 or P2
for the users who benefit; direct user and service principal assignments work on the free tier.
See [Microsoft Entra licensing](https://learn.microsoft.com/en-us/entra/fundamentals/licensing)
for which features need which plan, and the Microsoft Entra pricing page linked from there for
current prices.

## Security best practices

- Turn on **Assignment required** for internal apps.
- Keep user roles and app-only roles separate, and give app-only roles a clear suffix.
- Always validate signature, issuer, audience and expiry before reading `roles`.
- Prefer app roles over the `groups` claim for authorization: readable values, no overage.
- Assign roles to groups (with P1) rather than individuals, and review assignments with access
  reviews.
- Grant app-only roles to **managed identities** instead of apps with client secrets.
- Treat role values as a public contract: add new roles, migrate callers, then remove old ones.

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `AADSTS50105` at sign-in | Assignment required is on and the user has no assignment (directly or through a direct group) | Assign the user or a group they are a direct member of. |
| `AADSTS65001` | The user or admin has not consented to the requested permission | Grant consent, or admin consent for the tenant. |
| `AADSTS90094` | The permission requires admin consent | An admin grants consent on the client's API permissions page. |
| `AADSTS500011` | Resource principal not found: the API has no service principal in this tenant, or the scope URI is wrong | Check the app ID URI in the scope and that the API's service principal exists. |
| Token has no `roles` | No assignment, Default Access only, or the token was cached before the assignment | Assign a role and get a **new** token. |
| Service principal in a group gets no `roles` | Roles assigned to a group do not flow to service principals in that group | Assign the role to the service principal directly. |
| `IDW10201` in ASP.NET Core | Token has neither `scp` nor `roles` (often a token for Microsoft Graph sent to your API) | Request a token with your API's scope or `.default`. |
| 401 with "invalid audience" | v1 vs v2 token mismatch | Set `requestedAccessTokenVersion` to 2 and validate the client ID as audience. |

## Common pitfalls

| Pitfall | Why it hurts | What I do instead |
| --- | --- | --- |
| Renaming a role `value` | Every `[Authorize(Roles)]` check silently fails | Add a new role, migrate, then disable the old one. |
| Expecting new roles immediately | Tokens are cached until they expire | Sign out and in, or wait for token refresh; document it for support staff. |
| Using the `groups` claim for authorization | Overage above 200 groups, GUIDs in code | Assign app roles to groups instead. |
| Assigning a nested group | Members of the inner group get nothing | Assign the group whose direct members need access. |
| One role for both users and daemons | Hard to audit, easy to over-grant | Separate user roles and app-only roles. |
| Leaving Assignment required off | Every user in the tenant can get a token | Turn it on for internal apps. |

## Production checklist

- [ ] Roles defined with stable GUIDs and space-free values, split into user and app-only roles.
- [ ] Assignment required enabled on the API's service principal.
- [ ] Roles assigned to groups (P1) or managed identities, not to individuals where possible.
- [ ] API validates issuer, audience (client ID for v2 tokens), lifetime and signature.
- [ ] Authorization policies use roles; scope checks for delegated calls.
- [ ] Roles and assignments managed in Terraform, not by hand.
- [ ] Role removal procedure documented (disable, remove assignments, then delete).
- [ ] Access reviews scheduled for privileged roles.

## References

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
