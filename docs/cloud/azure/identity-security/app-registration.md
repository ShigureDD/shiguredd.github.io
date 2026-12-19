---
sidebar_position: 2
description: How to design, secure, and automate a Microsoft Entra app registration, from account types and exposed APIs to credentials, consent, and token settings.
author: ShigureDD
tags:
  - Azure
  - Microsoft Entra ID
  - App Registration
  - Security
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

An **app registration** tells Microsoft Entra ID that an application exists, how it signs users in, which APIs it exposes, which APIs it calls, and how it proves its own identity. Every app that uses Entra for sign-in or calls a protected API through the Microsoft identity platform needs one, including web apps behind [App Service authentication](/docs/cloud/azure/identity-security/app-service-authentication), APIs behind [API Management](/docs/cloud/azure/api-management-service), daemons, and CI/CD pipelines.

This page focuses on decisions and settings that matter in production. Callback URLs have their own page: [Redirect URIs](/docs/cloud/azure/identity-security/redirect-uris). Roles for authorization are on [App roles](/docs/cloud/azure/identity-security/app-roles).

## Application object vs service principal

| Object | Where it lives | What it is |
| --- | --- | --- |
| Application object | Home tenant only (the tenant where you registered it) | The global definition: account types, redirect URIs, exposed scopes, app roles, credentials. One per app. |
| Service principal (enterprise application) | Every tenant that uses the app | The local instance: who is assigned, which permissions were consented, Conditional Access, sign-in logs. |

When you register an app in the portal, Entra creates the application object and a service principal in the home tenant. If you create the app with Microsoft Graph, the Azure CLI, or Terraform, creating the service principal is a separate step. Changes to the application object are reflected in the home tenant's service principal only. A multitenant app gets a service principal in a customer tenant when a user or admin there consents.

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

## When to create one, and when not to

Create an app registration when:

- A web app, SPA, mobile app, or API signs users in with Entra.
- An API must accept Entra access tokens and define its own scopes or roles.
- Software outside Azure (GitHub Actions, another cloud, on-premises) needs to call Azure or Microsoft Graph. Use a federated credential, not a secret.

Do not create one when:

- Code runs on Azure (App Service, Functions, Container Apps, AKS, VMs) and only calls Azure resources. Use a [managed identity](https://learn.microsoft.com/en-us/azure/app-service/overview-managed-identity) instead; there is no credential to manage.
- You only need to grant a person access to an Azure resource. Use Azure RBAC on the user or group.

## Supported account types

The `signInAudience` setting decides who can sign in. It also changes validation limits, so choose it before you add scopes and URIs.

| Portal option | `signInAudience` | Use for |
| --- | --- | --- |
| Accounts in this organizational directory only | `AzureADMyOrg` | Internal line-of-business apps. Most enterprise apps. |
| Accounts in any organizational directory | `AzureADMultipleOrgs` | SaaS sold to other organizations. |
| Any organizational directory and personal Microsoft accounts | `AzureADandPersonalMicrosoftAccount` | Consumer and business sign-in in one app. |
| Personal Microsoft accounts only | `PersonalMicrosoftAccount` | Consumer apps. |

Picking a multitenant option by accident is a common mistake: users from other tenants can then consent and sign in. A single-tenant app that sends users to `/common` fails with `AADSTS50194`; use the tenant-specific endpoint `https://login.microsoftonline.com/<tenant-id>/v2.0`.

## Expose an API

An API registration defines what clients can ask for.

1. Set the **Application ID URI**. The recommended format is `api://<application-client-id>`, for example `api://00000000-0000-0000-0000-000000000000`.
2. Add a scope (delegated permission), for example `Orders.Read`, and choose **Who can consent**: Admins and users, or Admins only.
3. Fill in the admin and user consent display names and descriptions. Users see this text on the consent prompt.
4. Optionally add **authorized client applications** so known clients skip the consent prompt for listed scopes.

Accepted Application ID URI formats include `api://<appId>`, `api://<tenantId>/<appId>`, `api://<tenantId>/<string>`, `api://<string>/<appId>`, `https://<tenantInitialDomain>.onmicrosoft.com/<string>`, `https://<verifiedCustomDomain>/<string>`, and `api://<string>.<verifiedDomain>/<string>`. The default tenant policy requires new URIs to contain a verified domain, the tenant ID, or the app ID. If not, the portal shows "Failed to add identifier URI ... All newly added URIs must contain a tenant verified domain, tenant ID, or app ID". Apps that set `requestedAccessTokenVersion` to 2 are exempt from that check by default.

Scope values and app role values share one namespace in the app, so do not reuse a name. Terraform's `azuread_application` does not create a default `user_impersonation` scope for you.

## Credentials

A confidential client (web app, API that calls other APIs, daemon) must prove its identity when it redeems a code or requests a token. Choose in this order:

| Credential | Secret stored by you | Rotation | Recommendation |
| --- | --- | --- | --- |
| Managed identity (no app registration) | None | Automatic | First choice for code running on Azure that calls Azure resources. |
| Federated identity credential (workload identity federation) | None | Not needed; external IdP tokens are short-lived | First choice for GitHub Actions, Kubernetes, other clouds, and Easy Auth with a managed identity. |
| Certificate | Private key, ideally in Key Vault or an HSM | You rotate before expiry | Recommended when federation is not possible. Upload `.cer`, `.pem`, or `.crt`. |
| Client secret | The secret string | You rotate; max 24 months | Last resort. Microsoft recommends a certificate instead before production, and an expiry of less than 12 months. |

### Federated identity credentials for GitHub Actions

A federated identity credential (FIC) says: "trust tokens from this issuer, for this subject, with this audience". For GitHub Actions:

| Field | Value |
| --- | --- |
| Issuer | `https://token.actions.githubusercontent.com` |
| Subject (environment) | `repo:<org>/<repo>:environment:<name>` |
| Subject (branch) | `repo:<org>/<repo>:ref:refs/heads/<branch>` |
| Subject (pull request) | `repo:<org>/<repo>:pull-request` |
| Audience | `api://AzureADTokenExchange` |

Matching is exact and case-sensitive; wildcards are not supported in the standard FIC (a flexible FIC with expressions is in preview). Prefer an environment subject with required reviewers over a branch subject for production deployments.

### App management policies

Tenant admins can enforce credential rules through app management policies in Microsoft Graph: block new client secrets (`passwordAddition`), cap secret or certificate lifetime (`passwordLifetime`, `asymmetricKeyLifetime`), and more. Policies only block create and update operations; existing credentials keep working until they expire. An app-level policy overrides the tenant default. These policies need premium licenses; check Microsoft Entra licensing before you plan on them.

## Permissions and consent

| Type | Also called | Signed-in user | Effective access | Who can consent |
| --- | --- | --- | --- | --- |
| Delegated | Scopes (`scp` claim) | Yes | Intersection of the app's permission and the user's own rights | User, unless the permission needs admin consent or tenant policy blocks user consent |
| Application | App roles (`roles` claim) | No | Everything the permission covers in the tenant | Admin (or owner of the API's service principal) |

Consent settings to know:

- By default users can consent to permissions that do not need admin consent. Microsoft recommends allowing user consent only for apps from verified publishers.
- Built-in user consent policies: `microsoft-user-default-low` (verified publishers and apps registered in your tenant, only for permissions you classify as low impact) and `microsoft-user-default-legacy` (any app, any permission that does not need admin consent).
- Turn on the **admin consent workflow** so users can request access instead of getting stuck.
- Grant admin consent for your own internal APIs during deployment, so users never see a prompt.

Request only what you use. For Microsoft Graph, prefer `User.Read` (delegated) over directory-wide scopes. See [Microsoft Graph API](/docs/cloud/azure/identity-security/microsoft-graph-api) for least-privilege choices.

## Token settings

### Access token version

`requestedAccessTokenVersion` on the **resource** (API) registration decides the access token format, regardless of which endpoint the client calls. `null` or `1` gives v1.0 tokens (issuer `https://sts.windows.net/<tenant-id>/`); `2` gives v2.0 tokens (issuer `https://login.microsoftonline.com/<tenant-id>/v2.0`). Set it to `2` for new APIs and make your token validation expect the v2.0 issuer.

### Optional claims and group claims

Add optional claims under **Token configuration**, for example `auth_time` in the ID token or `ipaddr` in the access token. Only request what your code reads.

Group claims are a common source of problems:

| Token | Max groups before overage |
| --- | --- |
| JWT (ID and access tokens) | 200 |
| SAML | 150 |
| Implicit flow | 6 (then `hasgroups`) |

When a user is in more groups, the token carries `_claim_names` and `_claim_sources` instead, and the app must call Microsoft Graph to read the groups. Avoid this with `groupMembershipClaims` set to `ApplicationGroup` ("Groups assigned to the application") or, better, with [app roles](/docs/cloud/azure/identity-security/app-roles).

## The manifest

The portal manifest editor shows the **Microsoft Graph app manifest** format, which replaced the older Azure AD Graph format. Property names follow the Microsoft Graph `application` resource, for example `api.requestedAccessTokenVersion` and `web.redirectUris`. Apps registered for personal Microsoft accounts still show the Azure AD Graph format until further notice. Uploading an old Azure AD Graph format manifest can fail; convert it first. Treat the manifest as a read-only view and keep the source of truth in Terraform or Bicep.

## Owners and app instance property lock

- Add at least two owners (a person and the automation identity), so the app is not orphaned. Owners can change credentials, so keep the list short.
- App instance property lock stops tenants from changing sensitive properties on the app's service principals: credentials used for `Sign` or `Verify`, and `TokenEncryptionKeyId`. Since June 2026 the lock is enabled by default for new applications. Leave it on unless you rely on per-tenant signing keys.
- Fill in **Service management reference** (`serviceManagementReference`) with your ticket or CMDB ID, so security teams can find the owner.

## Step-by-step in the portal

1. In the Microsoft Entra admin center, open **Entra ID > App registrations > New registration**.
2. Enter a name such as `contoso-api`, choose **Accounts in this organizational directory only**, and leave the redirect URI empty for an API.
3. Copy the **Application (client) ID** and **Directory (tenant) ID**. These are identifiers, not secrets.
4. In **Expose an API**, set the Application ID URI to `api://<client-id>` and add a scope.
5. In **Manifest**, set `api.requestedAccessTokenVersion` to `2`.
6. For a client app, open **API permissions**, add the API's scope or a Microsoft Graph permission, and grant admin consent if needed.
7. In **Certificates & secrets > Federated credentials**, add a GitHub Actions credential. Avoid **Client secrets** unless there is no other option.
8. In **Owners**, add a second owner. In **Authentication**, review the app instance property lock.
9. In **Enterprise applications**, open the service principal and set **Assignment required?** if only some users should get tokens.

## Step-by-step with Terraform

Illustrative only. It uses azuread `~> 3.10`, azurerm `~> 5.16`, and the `hashicorp/time` provider. The identity that runs Terraform needs `Application.ReadWrite.OwnedBy` (and must be an owner) or `Application.ReadWrite.All`. Do not apply it as is.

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

If a legacy client really needs a secret, rotate it with `time_rotating` and write it straight to Key Vault. The value is still stored in Terraform state, so protect the state backend.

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

## Step-by-step with the Azure CLI

Illustrative only. Do not run against a production tenant without review.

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

`credential.json`:

```json
{
  "name": "github-contoso-api-production",
  "issuer": "https://token.actions.githubusercontent.com",
  "subject": "repo:contoso/contoso-api:environment:production",
  "description": "GitHub Actions, production environment",
  "audiences": ["api://AzureADTokenExchange"]
}
```

The CLI has no flag for SPA redirect URIs; see [Redirect URIs](/docs/cloud/azure/identity-security/redirect-uris) for options.

## Using the registration in code

### GitHub Actions with OIDC

Illustrative workflow. `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, and `AZURE_SUBSCRIPTION_ID` are identifiers stored as GitHub secrets; there is no client secret.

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

The `environment: production` line is what makes the token subject `repo:contoso/contoso-api:environment:production`.

### Protecting the API (ASP.NET Core)

Illustrative, with Microsoft.Identity.Web. The API accepts v2.0 tokens for its own audience and requires the `Orders.Read` scope.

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

`appsettings.json` (identifiers only, no secret):

```json
{
  "AzureAd": {
    "Instance": "https://login.microsoftonline.com/",
    "TenantId": "11111111-1111-1111-1111-111111111111",
    "ClientId": "00000000-0000-0000-0000-000000000000"
  }
}
```

### Certificate credential (Node.js)

Illustrative, with `@azure/identity`. Load the certificate from Key Vault or a mounted file; never commit it.

```javascript
import { ClientCertificateCredential } from "@azure/identity";

const credential = new ClientCertificateCredential(
  process.env.AZURE_TENANT_ID,
  process.env.AZURE_CLIENT_ID,
  { certificatePath: "/mnt/secrets/contoso-api.pem" }
);

const token = await credential.getToken("api://00000000-0000-0000-0000-000000000000/.default");
```

## Limits

| Item | Limit | Source |
| --- | --- | --- |
| Entra resources a non-admin user can create | 250, soft-deleted objects included | Directory service limits |
| Owners per app | 100 | Directory service limits |
| App roles plus scopes per app | 700 permission definitions | Directory service limits |
| Manifest entries | 1,200 | Directory service limits |
| App role assignments per user, group, or service principal | 1,500 | Directory service limits |
| Client secret lifetime | 24 months maximum, less than 12 months recommended | Add credentials doc |
| Federated identity credentials per app or user-assigned managed identity | 20 | Workload identity federation doc |
| FIC audience | One value, up to 600 characters | Workload identity federation doc |
| FIC name | 3 to 120 characters, cannot be changed | Workload identity federation doc |
| `identifierUris` length | 255 characters (work or school apps), 120 characters and 50 URIs (with personal accounts) | Supported account type validation |
| API permissions requested | 400 permissions across 50 APIs (work or school apps), 200 (with personal accounts) | Supported account type validation |
| Client secrets (with personal accounts) | 2 | Supported account type validation |
| Redirect URIs | 256 (work or school apps) or 100 (with personal accounts) | Redirect URI restrictions |

## Cost notes

- No separate charge for app registrations, service principals, or federated credentials was found in the official docs; they come with every Entra tenant.
- Group-based assignment to an enterprise app needs Microsoft Entra ID P1 or P2.
- Conditional Access for workload identities (service principals) needs Microsoft Entra Workload ID Premium.
- App management policies (credential restrictions) need premium licenses.
- Certificates in Key Vault and Key Vault operations are billed by Key Vault. Check the Azure pricing page for current prices.

## Security best practices

- Prefer managed identities, then federated credentials, then certificates. Avoid client secrets.
- Keep secrets and certificates out of source control. Store them in Key Vault and reference them. In docs and tickets, write them as `<client-secret>`.
- Use single tenant (`AzureADMyOrg`) unless you build SaaS.
- Set `requestedAccessTokenVersion` to 2 and validate issuer, audience, and signature in the API.
- Request least-privilege permissions; review and remove unused ones.
- Allow user consent only for verified publishers, and turn on the admin consent workflow.
- Keep app instance property lock on.
- Have at least two owners, and record a service management reference.
- Turn on **Assignment required** on the service principal when only some users should sign in.
- Use separate registrations per environment so a test change cannot affect production.
- Review sign-in logs for service principals, and alert on credentials that expire soon.

## Troubleshooting

| Error | Meaning | Fix |
| --- | --- | --- |
| `AADSTS7000215` | Invalid client secret | Check that you sent the secret value, not the secret ID, and that the right app is used. |
| `AADSTS7000222` | Client secret expired | Create a new credential, update Key Vault, and plan a move to a certificate or FIC. |
| `AADSTS7000218` | The request needs `client_assertion` or `client_secret` | The app is confidential but the request had no credential. Configure one, or use a public client flow on purpose. |
| `AADSTS700027` | Client assertion failed signature validation | The certificate in the request does not match one uploaded to the app. Check the thumbprint and expiry. |
| `AADSTS700016` | App not found in the directory | Wrong client ID or wrong tenant, or the app has no service principal in that tenant. |
| `AADSTS500011` | Resource principal not found in the tenant | The API's service principal does not exist there, or the scope URI is wrong. Create the service principal or fix the URI. |
| `AADSTS65001` | User or admin has not consented | Grant consent (admin consent for internal APIs), or send an interactive request. |
| `AADSTS650056` | Misconfigured app | The client did not list the permission, or admin consent is missing, or the app identifier is wrong. |
| `AADSTS650057` | Invalid resource | The requested resource is not in the client's required permissions. Add it under **API permissions**. |
| `AADSTS50194` | App is not multitenant; `/common` not supported | Use `https://login.microsoftonline.com/<tenant-id>/v2.0`. |
| `AADSTS7000112` | Application is disabled | Re-enable sign-in on the service principal, or find out why it was disabled. |
| `AADSTS700025` | Public client sent a credential | Remove the secret or assertion, or turn off **Allow public client flows** if the app is confidential. |
| GitHub `azure/login` fails on token exchange | The FIC does not match the GitHub token | Compare issuer, subject, and audience exactly. Check that the job uses the expected `environment`. |
| Identifier URI rejected | Default identifier URI policy | Use `api://<client-id>` or include a verified domain or tenant ID. |

## Common pitfalls

| Pitfall | What happens | Avoid it |
| --- | --- | --- |
| Client secret committed to a repo | Anyone with the repo can act as the app | Use a FIC or managed identity. Scan repos for secrets. Rotate immediately if leaked. |
| Expired secret | Production outage with `AADSTS7000222` | Avoid secrets; otherwise rotate with `time_rotating` and alert on expiry. |
| Multitenant by accident | Users from any tenant can sign in and consent | Use `AzureADMyOrg` unless you need multitenancy. |
| Secret ID used instead of the value | `AADSTS7000215` | Copy the value when you create it; it is shown once. |
| v1 tokens with v2 validation | Issuer or audience mismatch in the API | Set `requestedAccessTokenVersion` to 2 on the API registration. |
| Too many groups in the token | Groups claim missing, overage claim present | Use `ApplicationGroup` or app roles. |
| One registration shared across environments | Consent or credential change breaks production | One registration per environment. |
| Only one owner | App is orphaned when the person leaves | Two or more owners, plus the automation identity. |

## Production checklist

- [ ] One registration per app and per environment, named consistently.
- [ ] `signInAudience` is `AzureADMyOrg` unless multitenancy is required.
- [ ] Application ID URI is `api://<client-id>` or uses a verified domain.
- [ ] `requestedAccessTokenVersion` is 2 for APIs.
- [ ] No client secrets; managed identity, FIC, or certificate in use.
- [ ] Any remaining secret is in Key Vault, expires in less than 12 months, and has an expiry alert.
- [ ] Permissions are least privilege, with admin consent granted where needed.
- [ ] Service principal has **Assignment required** set where appropriate.
- [ ] Group claims limited to assigned groups, or app roles used.
- [ ] Two or more owners, and a service management reference.
- [ ] App instance property lock enabled.
- [ ] Registration managed in Terraform or Bicep.

## Related pages

- [App Service authentication](/docs/cloud/azure/identity-security/app-service-authentication)
- [App roles](/docs/cloud/azure/identity-security/app-roles)
- [Redirect URIs](/docs/cloud/azure/identity-security/redirect-uris)
- [Microsoft Graph API](/docs/cloud/azure/identity-security/microsoft-graph-api)
- [Zero Trust](/docs/cloud/azure/identity-security/zero-trust)
- [Azure Web App](/docs/cloud/azure/app-service)

Checked against the official docs in December 2026.

## References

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
