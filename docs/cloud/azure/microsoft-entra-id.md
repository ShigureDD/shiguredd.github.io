---
sidebar_position: 5
description: A practical guide to Microsoft Entra ID (formerly Azure Active Directory) for Azure developers, covering tenants, app registrations, managed identities, RBAC, workload identity federation, Conditional Access, PIM, External ID, retirements and IaC examples.
author: ShigureDD
tags: [Azure, Entra ID, Identity, Security, RBAC]
keywords:
  - Microsoft Entra ID
  - Azure Active Directory
  - Azure AD
  - managed identity
  - app registration
  - service principal
  - DefaultAzureCredential
  - workload identity federation
  - Conditional Access
  - Privileged Identity Management
  - External ID
last_update:
  date: 2026/12/18 GMT+8
  author: ShigureDD
---

# Microsoft Entra ID

Microsoft Entra ID is Microsoft's cloud identity and access management service. It is the directory behind every Azure subscription, Microsoft 365 tenant and the apps you register for sign-in. If you deploy anything on Azure, you are already using it, whether you think about it or not.

This page focuses on what a developer or cloud engineer needs day to day: how tenants and apps are modelled, how your code should authenticate (preferably with no secrets at all), how Azure RBAC differs from Entra roles, and which legacy tools have been retired. Facts and dates are stated as of December 2026; see the [References](#references) for the official sources.

## From Azure AD to Microsoft Entra ID

- Microsoft publicly announced the rename of Azure Active Directory (Azure AD) to **Microsoft Entra ID** on July 11, 2023. The new name started appearing in Microsoft experiences from August 15, 2023, and license and service plan display names changed on October 1, 2023 (for example, Azure AD Premium P1 became Microsoft Entra ID P1).
- Nothing technical changed with the rename: login URLs, APIs, PowerShell cmdlet names and the Microsoft Authentication Library (MSAL) all kept working as before. You will still see "Azure AD" or `AzureAD` in older docs, SDK names and Terraform providers.
- Microsoft Entra is now a **product family**. Entra ID is the core directory; related products include Microsoft Entra ID Governance, ID Protection, External ID, Verified ID, Workload ID, Private Access, Internet Access, Domain Services and Agent ID. Several of them are bundled in the Microsoft Entra Suite license.

## Core concepts

| Concept | What it is | Developer takeaway |
| --- | --- | --- |
| **Tenant** | A dedicated instance of Entra ID for one organization, identified by a tenant ID (a GUID such as `00000000-0000-0000-0000-000000000000`) and a default domain such as `contoso.onmicrosoft.com`. | Tokens are issued by a tenant. Most SDK and CLI calls need the tenant ID. |
| **Subscription** | A billing and resource container for Azure resources. Each subscription trusts exactly one tenant for identity. | One tenant can own many subscriptions; a subscription cannot trust many tenants at once. |
| **Management group** | A container above subscriptions used to apply Azure Policy and RBAC at scale. | Assign roles at the highest scope that is still least privilege. |
| **User (member)** | An account that belongs to your organization. | Use for humans, never as a "service account" for automation. |
| **User (guest)** | An external user invited through B2B collaboration; authenticates with their home identity provider. | Guests appear in your directory with `UserType = Guest`. |
| **Security group** | A group used to grant access to resources and apps. | Assign roles to groups, not individual users. |
| **Microsoft 365 group** | A group with a shared mailbox, calendar, SharePoint site and so on. | Can also be used for access, but carries collaboration resources. |
| **Dynamic membership group** | Membership calculated from rules on user or device attributes. | Requires Microsoft Entra ID P1 for each unique user that is a member. |
| **Device** | Registered, joined or hybrid-joined devices. | Device state can be used in Conditional Access policies. |

```mermaid
flowchart TD
    T["Entra ID tenant (contoso.onmicrosoft.com)"] --> MG["Management group"]
    MG --> S1["Subscription A"]
    MG --> S2["Subscription B"]
    S1 --> RG["Resource group"]
    RG --> R["Resources (App Service, Storage, SQL ...)"]
    T --> U["Users, groups, devices"]
    T --> A["App registrations and service principals"]
```

## App registrations vs enterprise applications

This is the part that confuses most people, because the portal shows the same app in two places.

- **App registration = application object.** It is the global definition of your app and lives in its **home tenant**. It holds the client ID (app ID), redirect URIs, credentials, the API permissions it requests and the scopes or app roles it exposes.
- **Enterprise application = service principal.** It is the local representation of an app inside a specific tenant. Role assignments, consent grants, user assignment and sign-in logs attach to the service principal. When you register an app in the portal, Entra ID creates both the application object and a service principal in your home tenant; when you create an app through Microsoft Graph, creating the service principal is a separate step.
- A **multitenant** app has one application object (home tenant) and one service principal in **every** tenant that consents to it. A **single-tenant** app (sign-in audience `AzureADMyOrg`) only accepts accounts from its home tenant.

```mermaid
flowchart LR
    subgraph Home["Home tenant (contoso)"]
        AO["Application object (app registration, client ID)"]
        SP1["Service principal (enterprise app)"]
    end
    subgraph Fabrikam["Customer tenant (fabrikam)"]
        SP2["Service principal (enterprise app)"]
    end
    AO -- "instantiated as" --> SP1
    AO -- "admin consent creates" --> SP2
```

### Credentials for an app

| Credential | How it works | Recommendation |
| --- | --- | --- |
| Client secret | A shared string, like a password, with an expiry date. | Avoid in production. Easy to leak, and forgotten expiry dates cause outages. |
| Certificate | The app proves possession of a private key. | Better than secrets; store the key in Azure Key Vault. |
| Federated identity credential | The app trusts tokens issued by an external OpenID Connect (OIDC) issuer such as GitHub Actions or Kubernetes. | Preferred for workloads outside Azure. No secret to rotate. |
| Managed identity | Azure manages the credential for a resource running in Azure. | Preferred for workloads running in Azure. |

### Permissions and consent

- **Delegated permissions** (scopes): the app acts **on behalf of a signed-in user**. Effective access is the intersection of the app's permissions and the user's own rights.
- **Application permissions** (app roles): the app acts **as itself**, with no user present, for example a daemon or background job. These always require **admin consent**.
- **Admin consent** grants a permission for the whole tenant. Some delegated permissions also require admin consent; organizations often restrict user consent altogether.
- **Redirect URIs** must exactly match what your app sends during sign-in. Register them per platform (web, single-page application, mobile and desktop).

## Managed identities

A managed identity is an identity in Entra ID that Azure manages for an Azure resource. Your code gets tokens from a local endpoint on the platform, so there is **no secret in your code or configuration**, and managed identities have no extra cost.

| | System-assigned | User-assigned |
| --- | --- | --- |
| Created by | Enabling it on the resource (App Service, Function App, VM ...) | Creating a standalone `Microsoft.ManagedIdentity/userAssignedIdentities` resource |
| Lifecycle | Tied to the resource; deleted automatically when the resource is deleted | Independent; survives resource deletion |
| Sharing | Used only by that one resource | Can be attached to many resources |
| Good for | Simple, single-resource workloads | Pre-provisioning access before deployment, many instances sharing one identity, blue/green deployments |

A typical pattern for an [App Service](/docs/cloud/azure/app-service) web app or a [Function App](/docs/cloud/azure/function-app-cron-job) that reads blobs and secrets:

1. Enable a system-assigned identity on the app, or attach a user-assigned identity.
2. Grant the identity a **data-plane** role at the narrowest scope, for example **Storage Blob Data Reader** on the storage account or container, and **Key Vault Secrets User** on the key vault (when the vault uses the Azure RBAC permission model).
3. In code, use `DefaultAzureCredential` locally and a managed identity credential in Azure (see the next sections).

```bash
# Enable a system-assigned identity on an App Service app and grant blob read access
az webapp identity assign --name my-app --resource-group my-app-rg

PRINCIPAL_ID=$(az webapp identity show --name my-app --resource-group my-app-rg --query principalId -o tsv)

az role assignment create \
  --assignee-object-id "$PRINCIPAL_ID" \
  --assignee-principal-type ServicePrincipal \
  --role "Storage Blob Data Reader" \
  --scope "/subscriptions/11111111-1111-1111-1111-111111111111/resourceGroups/my-app-rg/providers/Microsoft.Storage/storageAccounts/myappstorage"
```

:::tip
The Contributor and Owner roles do **not** grant access to blob data or Key Vault secrets. Data access needs data-plane roles such as Storage Blob Data Reader or Key Vault Secrets User. Role assignments can take a few minutes to take effect.
:::

Managed identities also work with [Azure SQL](/docs/cloud/azure/azure-sql) (Entra authentication) and [API Management](/docs/cloud/azure/api-management-service) (calling back-end services with the gateway's identity). For choosing where to run your code in the first place, see [Choose an Azure compute service](/docs/cloud/azure/choose-an-azure-compute-service).

## Azure RBAC vs Microsoft Entra roles

Two separate role systems exist, and by default they do not overlap.

| | Azure RBAC roles | Microsoft Entra roles |
| --- | --- | --- |
| Controls | Azure resources (VMs, storage, databases, subscriptions) | Directory objects (users, groups, apps, licenses, domains) |
| Examples | Owner, Contributor, Reader, User Access Administrator, Storage Blob Data Reader | Global Administrator, User Administrator, Application Administrator, Conditional Access Administrator |
| Scope | Management group, subscription, resource group, resource | Tenant, or an administrative unit or single app |
| Managed in | Azure portal, `az role assignment`, ARM, Bicep, Terraform | Microsoft Entra admin center, Microsoft Graph |

- A Global Administrator has no access to Azure resources by default. They can **elevate access**, which grants them User Access Administrator at the root scope (`/`) of all subscriptions in the tenant. Use this only for recovery, and remove it afterwards.
- Owner and User Access Administrator can assign Azure roles, including Owner. Treat both as privileged.

## Authenticating from code with DefaultAzureCredential

The Azure Identity library (`Azure.Identity` for .NET, `azure-identity` for Python, and equivalents for Java, JavaScript and Go) provides `DefaultAzureCredential`, a **credential chain** that tries several credential types in order and uses the first one that works. The same code then runs on a developer laptop (using your Azure CLI or IDE sign-in) and in Azure (using a managed identity).

### C# example

```csharp
// dotnet add package Azure.Identity
// dotnet add package Azure.Storage.Blobs
using Azure.Identity;
using Azure.Storage.Blobs;

var credential = new DefaultAzureCredential();

var blobService = new BlobServiceClient(
    new Uri("https://myappstorage.blob.core.windows.net"),
    credential);

var container = blobService.GetBlobContainerClient("reports");

await foreach (var blob in container.GetBlobsAsync())
{
    Console.WriteLine(blob.Name);
}
```

### Python example

```python
# pip install azure-identity azure-storage-blob
from azure.identity import DefaultAzureCredential
from azure.storage.blob import BlobServiceClient

credential = DefaultAzureCredential()

blob_service = BlobServiceClient(
    account_url="https://myappstorage.blob.core.windows.net",
    credential=credential,
)

container = blob_service.get_container_client("reports")
for blob in container.list_blobs():
    print(blob.name)
```

### What the chain tries

For .NET, the documented order is:

1. Environment credential (service principal details in environment variables)
2. Workload identity credential (for example AKS workload identity)
3. Managed identity credential
4. Visual Studio
5. Visual Studio Code (requires the `Azure.Identity.Broker` package)
6. Azure CLI
7. Azure PowerShell
8. Azure Developer CLI
9. Interactive browser (excluded by default)
10. Broker (requires the `Azure.Identity.Broker` package)

Python is almost identical, but step 4 is the shared token cache (Windows), and the Visual Studio Code and broker credentials need the `azure-identity-broker` package. Check the official credential chain pages for your language and library version.

### Production guidance

- `DefaultAzureCredential` is convenient for development, but in production its fallback behavior can make failures slow or confusing (for example, a missing managed identity silently falling through to another credential). Microsoft's best-practice guidance is to **use a deterministic credential in production**, such as `ManagedIdentityCredential`.
- For a user-assigned identity, pass its client ID explicitly:

```csharp
using Azure.Identity;

// Client ID of the user-assigned managed identity (placeholder)
var credential = new ManagedIdentityCredential(
    ManagedIdentityId.FromUserAssignedClientId("22222222-2222-2222-2222-222222222222"));
```

- You can also narrow the chain with the `AZURE_TOKEN_CREDENTIALS` environment variable: `prod` keeps only the production credentials (environment, workload identity, managed identity), `dev` keeps only the developer tool credentials, or you can name one specific credential. Selecting an individual credential by name needs Azure.Identity 1.15 or later for .NET; the variable is supported from azure-identity 1.23.0 for Python.
- Create the credential **once** and reuse it; the libraries cache tokens per credential instance.

### When to use MSAL instead

`DefaultAzureCredential` is for calling Azure services from your own workload. If you are building an app that **signs users in** (a web app, SPA, mobile or desktop app) or calls Microsoft Graph on behalf of a user, use the **Microsoft Authentication Library (MSAL)** or a framework wrapper such as Microsoft.Identity.Web. MSAL replaced the retired ADAL library.

## Workload identity federation

Workload identity federation lets software running **outside Azure** exchange a token from a trusted OIDC issuer for an Entra ID access token. You configure a **federated identity credential** (issuer + subject + audience) on an app registration or a user-assigned managed identity. No client secret is stored anywhere. Each app registration or user-assigned managed identity can have at most 20 federated identity credentials.

### GitHub Actions

```mermaid
sequenceDiagram
    participant GH as GitHub Actions job
    participant GHO as GitHub OIDC provider
    participant Entra as Microsoft Entra ID
    participant Azure as Azure Resource Manager
    GH->>GHO: Request OIDC token (permissions id-token write)
    GHO-->>GH: JWT (iss token.actions.githubusercontent.com, sub repo:...)
    GH->>Entra: Exchange JWT for access token (audience api://AzureADTokenExchange)
    Entra->>Entra: Match issuer, subject, audience against federated credential
    Entra-->>GH: Entra ID access token
    GH->>Azure: Deploy with access token
```

Federated credential values for GitHub:

- **Issuer**: `https://token.actions.githubusercontent.com`
- **Audience**: `api://AzureADTokenExchange` (the default)
- **Subject**, depending on what you want to trust, for example:
  - `repo:my-org/my-app:environment:production`
  - `repo:my-org/my-app:ref:refs/heads/main`
  - `repo:my-org/my-app:pull_request`

:::warning
GitHub changed the default subject format for repositories created after July 15, 2026: new repositories use an immutable format that includes owner and repository IDs, such as `repo:OWNER@OWNER-ID/REPO@REPO-ID:ref:refs/heads/main`. Older repositories keep the previous format unless the organization or repository opts in, and renamed or transferred repositories move to the new format. Check the subject in an actual token (or the GitHub docs) before creating the federated credential, otherwise the token exchange fails with a subject mismatch.
:::

Example workflow:

```yaml
name: deploy

on:
  push:
    branches: [main]

permissions:
  id-token: write   # required to request the OIDC token
  contents: read

jobs:
  deploy:
    runs-on: ubuntu-latest
    environment: production
    steps:
      - uses: actions/checkout@v4

      - name: Azure login (OIDC, no secret)
        uses: azure/login@v3
        with:
          client-id: ${{ vars.AZURE_CLIENT_ID }}
          tenant-id: 00000000-0000-0000-0000-000000000000
          subscription-id: 11111111-1111-1111-1111-111111111111

      - name: Deploy
        run: az webapp deploy --name my-app --resource-group my-app-rg --src-path ./app.zip
```

The client ID, tenant ID and subscription ID are identifiers, not secrets, but many teams still store them as repository variables or secrets for convenience. Grant the federated identity only the Azure roles that the pipeline needs, at the narrowest scope.

### AKS workload identity

On Azure Kubernetes Service, **Microsoft Entra Workload ID** uses the same mechanism: the cluster's OIDC issuer signs Kubernetes service account tokens, and a federated identity credential on a user-assigned managed identity (or app registration) trusts a subject such as `system:serviceaccount:my-namespace:my-service-account`. Pods then use the workload identity credential, which is part of `DefaultAzureCredential`. Clusters that still use the older Microsoft Entra pod-managed identity have a documented migration path to Workload ID.

## Conditional Access, MFA and passkeys

- **Conditional Access** is Entra ID's policy engine: "if a user or workload, from this location or device, signs in to this app, then require MFA, a compliant device, or block". It requires Microsoft Entra ID P1 (also included in Microsoft 365 Business Premium). Risk-based policies (sign-in risk, user risk) require Microsoft Entra ID P2 (ID Protection).
- **Security defaults** give tenants without Conditional Access a free baseline (MFA registration, blocking legacy authentication and more). They are enabled by default for tenants created on or after October 22, 2019. If you move to Conditional Access, you disable security defaults and recreate the protections as policies.

### Mandatory MFA for Azure

Microsoft is enforcing MFA for Azure management in phases:

| Phase | Start | What requires MFA |
| --- | --- | --- |
| Phase 1 | October 2024 (Microsoft 365 admin center from February 2025) | Create, read, update and delete operations in the Azure portal, Microsoft Entra admin center and Microsoft Intune admin center |
| Phase 2 | Gradual rollout from October 1, 2025 | Create, update and delete operations through Azure CLI, Azure PowerShell, the Azure mobile app, IaC tools, REST API (control plane) and Azure SDKs; read operations are not affected |

- Tenants could request a postponement for Phase 2 enforcement until July 1, 2026, so as of December 2026 you should assume enforcement is in effect.
- **Workload identities (managed identities and service principals) are not affected.** User accounts used as "service accounts" in scripts or pipelines must perform MFA, so migrate them to managed identities or workload identity federation.
- Emergency access (break-glass) accounts must also satisfy MFA. Microsoft recommends phishing-resistant methods such as passkeys (FIDO2) or certificate-based authentication for them.
- The resource owner password credentials (ROPC) flow cannot satisfy MFA, so scripts that sign in with username and password will break.

### Passkeys and phishing-resistant MFA

Passkeys (FIDO2), Windows Hello for Business and certificate-based authentication are **phishing-resistant** methods. Conditional Access **authentication strengths** let you require them for sensitive apps or for administrators, rather than accepting any MFA method such as SMS.

## Privileged Identity Management (PIM)

PIM (part of Microsoft Entra ID Governance) removes standing admin access:

- **Just-in-time** activation: users are *eligible* for a role and activate it only when needed.
- **Time-bound** assignments with start and end dates.
- **Approval** and **justification** requirements, plus MFA on activation.
- Notifications, audit history and **access reviews** to remove assignments that are no longer needed.

PIM covers both Microsoft Entra roles and Azure resource roles (and group membership). It requires Microsoft Entra ID P2, Microsoft Entra ID Governance or a bundle that includes them, such as Microsoft Entra Suite.

## External ID: B2B, customers and Azure AD B2C

Microsoft Entra External ID is the umbrella for external identities, and it comes in two tenant configurations:

- **Workforce tenant (B2B collaboration)**: invite partners and vendors as guests into your normal tenant so they can access your apps and resources with their own identities.
- **External tenant (CIAM)**: a separate tenant configuration for consumer and business customer sign-up and sign-in to your apps, with self-service registration, branding and social identity providers.

**Azure AD B2C status:** effective May 1, 2025, Azure AD B2C is no longer available to purchase for new customers. Existing customers can continue to use it, and Microsoft states support until at least May 2030. The B2C P2 tier was discontinued on March 15, 2026. New CIAM projects should start on Microsoft Entra External ID.

## Licensing at a glance

This is a simplified summary, not a pricing guide. Check the official Microsoft Entra plans and pricing page and licensing documentation for current details.

| Edition | Key capabilities (summary) |
| --- | --- |
| Microsoft Entra ID Free | Users, groups, app registrations, SSO, managed identities, Azure RBAC, security defaults |
| Microsoft Entra ID P1 | Adds Conditional Access, dynamic membership groups, hybrid identity features and more |
| Microsoft Entra ID P2 | Adds ID Protection (risk-based Conditional Access), PIM and access reviews |
| Microsoft Entra ID Governance | Advanced governance on top of P1 or P2: lifecycle workflows, entitlement management, PIM, access reviews |
| Microsoft Entra Suite | Private Access, Internet Access, ID Governance, ID Protection and Verified ID premium in one license |

External ID for customers uses its own usage-based billing model. Workload identity premium features are licensed separately through Microsoft Entra Workload ID.

## Retired and deprecated tools

| Legacy item | Status (as of December 2026) | Replacement |
| --- | --- | --- |
| Azure AD Graph API (`graph.windows.net`) | New apps blocked from August 31, 2024; extended access ended August 31, 2025 and the API is retired | Microsoft Graph (`graph.microsoft.com`) |
| MSOnline PowerShell module | Deprecated March 30, 2024; end of support March 30, 2025; retired between April and late May 2025 | Microsoft Graph PowerShell SDK or Microsoft Entra PowerShell |
| AzureAD and AzureAD-Preview PowerShell modules | Deprecated March 30, 2024; end of support March 30, 2025; retirement started mid-October 2025 | Microsoft Graph PowerShell SDK or Microsoft Entra PowerShell |
| ADAL (Azure AD Authentication Library) | No new features since June 30, 2020; all support including security fixes ended June 30, 2023 | MSAL |

If you have old scripts, the cmdlet map in Microsoft's documentation shows the replacement for each MSOnline and AzureAD cmdlet. For example, listing users:

```powershell
# Before (MSOnline, retired)
# Connect-MsolService
# Get-MsolUser -All

# After (Microsoft Graph PowerShell SDK)
Install-Module Microsoft.Graph -Scope CurrentUser
Connect-MgGraph -Scopes "User.Read.All" -TenantId "00000000-0000-0000-0000-000000000000"
Get-MgUser -All -Property "displayName,userPrincipalName,accountEnabled" |
    Select-Object DisplayName, UserPrincipalName, AccountEnabled
```

Microsoft Entra PowerShell also offers a compatibility mode for older AzureAD scripts (`Enable-EntraAzureADAlias`), which can help during migration. Always request the least privileged Graph permission that works; for basic user listing, `User.ReadBasic.All` is lower than `User.Read.All`.

## Infrastructure as code example (Terraform)

The following Terraform is **illustrative** and has not been validated with `terraform plan` against a live subscription. It assumes the azurerm provider v5.x and the azuread provider v3.x; check the provider documentation for your versions, because argument names change between major versions (for example, `azurerm_federated_identity_credential` in v5 takes `user_assigned_identity_id`).

It creates:

- a user-assigned managed identity for the app, with Storage Blob Data Reader on a storage account, and
- a federated identity credential so GitHub Actions can deploy using that identity without a secret, and
- an alternative app registration and service principal with a federated credential (useful if you prefer an app registration over a managed identity).

```hcl
terraform {
  required_providers {
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "~> 5.0"
    }
    azuread = {
      source  = "hashicorp/azuread"
      version = "~> 3.0"
    }
  }
}

provider "azurerm" {
  features {}
  subscription_id = "11111111-1111-1111-1111-111111111111"
}

provider "azuread" {
  tenant_id = "00000000-0000-0000-0000-000000000000"
}

data "azurerm_resource_group" "app" {
  name = "my-app-rg"
}

data "azurerm_storage_account" "app" {
  name                = "myappstorage"
  resource_group_name = data.azurerm_resource_group.app.name
}

# Option A: user-assigned managed identity
resource "azurerm_user_assigned_identity" "app" {
  name                = "my-app-identity"
  resource_group_name = data.azurerm_resource_group.app.name
  location            = data.azurerm_resource_group.app.location
}

resource "azurerm_role_assignment" "app_blob_reader" {
  scope                = data.azurerm_storage_account.app.id
  role_definition_name = "Storage Blob Data Reader"
  principal_id         = azurerm_user_assigned_identity.app.principal_id
  principal_type       = "ServicePrincipal"
}

resource "azurerm_federated_identity_credential" "github_main" {
  name                      = "github-main"
  user_assigned_identity_id = azurerm_user_assigned_identity.app.id
  audience                  = ["api://AzureADTokenExchange"]
  issuer                    = "https://token.actions.githubusercontent.com"
  subject                   = "repo:my-org/my-app:ref:refs/heads/main"
}

# Option B: app registration and service principal
data "azuread_client_config" "current" {}

resource "azuread_application" "deploy" {
  display_name     = "my-app-deploy"
  owners           = [data.azuread_client_config.current.object_id]
  sign_in_audience = "AzureADMyOrg"
}

resource "azuread_service_principal" "deploy" {
  client_id = azuread_application.deploy.client_id
  owners    = [data.azuread_client_config.current.object_id]
}

resource "azuread_application_federated_identity_credential" "github_production" {
  application_id = azuread_application.deploy.id
  display_name   = "github-production"
  description    = "GitHub Actions production environment"
  audiences      = ["api://AzureADTokenExchange"]
  issuer         = "https://token.actions.githubusercontent.com"
  subject        = "repo:my-org/my-app:environment:production"
}

output "app_identity_client_id" {
  value = azurerm_user_assigned_identity.app.client_id
}

output "deploy_app_client_id" {
  value = azuread_application.deploy.client_id
}
```

The identity running Terraform needs permission to create role assignments (for example, Role Based Access Control Administrator or User Access Administrator on the scope) and, for Option B, permission in Entra ID to create applications.

## Common pitfalls

- **Confusing the application object and the service principal.** Assign Azure roles to the service principal (enterprise app) object ID, not the application object ID. With the Azure CLI, `--assignee-object-id` plus `--assignee-principal-type ServicePrincipal` avoids lookups and ambiguity.
- **Expecting Contributor to read data.** Control-plane roles do not grant blob, queue, table or Key Vault data access. Add the specific data-plane role.
- **Client secrets that expire.** An expired secret is a classic production outage. Prefer managed identities or federated credentials; if you must use secrets, monitor expiry dates.
- **Human accounts as service accounts.** With mandatory MFA, scripts and pipelines that sign in as users break. Move them to workload identities.
- **Subject mismatch in federated credentials.** The subject must match the token exactly (branch vs environment vs pull request, and the new GitHub immutable format for newer repositories).
- **Relying on `DefaultAzureCredential` fallbacks in production.** Use a deterministic credential or `AZURE_TOKEN_CREDENTIALS` so failures are fast and clear.
- **Using the wrong user-assigned identity.** When a resource has several identities, pass the client ID explicitly; otherwise the SDK may pick the system-assigned identity or fail.
- **Over-broad scopes.** Assigning Owner at subscription scope "to make it work" is the most common escalation path. Scope roles to resource groups or resources.
- **Calling retired APIs.** Code or scripts still using `graph.windows.net`, MSOnline, AzureAD modules or ADAL need migration.
- **Ignoring role assignment propagation.** New role assignments can take several minutes to apply, so retry rather than assuming the configuration is wrong.

## Checklist

- [ ] Every Azure-hosted workload uses a managed identity; no connection strings or client secrets in app settings where Entra authentication is supported.
- [ ] Pipelines (GitHub Actions, Azure DevOps, other CI) use workload identity federation instead of stored secrets.
- [ ] Role assignments use groups for humans, data-plane roles for data access, and the narrowest scope.
- [ ] Production code uses `ManagedIdentityCredential` (or `AZURE_TOKEN_CREDENTIALS=prod`) instead of relying on the full `DefaultAzureCredential` chain.
- [ ] Conditional Access (or security defaults on Free) enforces MFA; administrators use phishing-resistant methods.
- [ ] Two emergency access accounts exist, excluded appropriately, protected with passkeys or certificates, and monitored.
- [ ] Privileged roles are eligible through PIM instead of permanently assigned, with regular access reviews.
- [ ] No scripts use MSOnline, AzureAD PowerShell, Azure AD Graph or ADAL.
- [ ] App registrations have owners, no unused credentials, and only the permissions they actually need.
- [ ] New customer-facing identity projects use Microsoft Entra External ID rather than Azure AD B2C.

## References

- [New name for Azure Active Directory](https://learn.microsoft.com/en-us/entra/fundamentals/new-name)
- [What is Microsoft Entra?](https://learn.microsoft.com/en-us/entra/fundamentals/what-is-entra)
- [Microsoft Entra licensing](https://learn.microsoft.com/en-us/entra/fundamentals/licensing)
- [Microsoft Entra plans and pricing](https://www.microsoft.com/en-us/security/business/microsoft-entra-pricing)
- [Application and service principal objects in Microsoft Entra ID](https://learn.microsoft.com/en-us/entra/identity-platform/app-objects-and-service-principals)
- [What are managed identities for Azure resources?](https://learn.microsoft.com/en-us/entra/identity/managed-identities-azure-resources/overview)
- [Azure roles, Microsoft Entra roles, and classic subscription administrator roles](https://learn.microsoft.com/en-us/azure/role-based-access-control/rbac-and-directory-admin-roles)
- [Rules for dynamic membership groups](https://learn.microsoft.com/en-us/entra/identity/users/groups-dynamic-membership)
- [Credential chains in the Azure Identity library for .NET](https://learn.microsoft.com/en-us/dotnet/azure/sdk/authentication/credential-chains)
- [Credential chains in the Azure Identity library for Python](https://learn.microsoft.com/en-us/azure/developer/python/sdk/authentication/credential-chains)
- [Authentication best practices with the Azure Identity library for .NET](https://learn.microsoft.com/en-us/dotnet/azure/sdk/authentication/best-practices)
- [Configure an app to trust an external identity provider](https://learn.microsoft.com/en-us/entra/workload-id/workload-identity-federation-create-trust)
- [Use GitHub Actions to connect to Azure with OpenID Connect](https://learn.microsoft.com/en-us/azure/developer/github/connect-from-azure-openid-connect)
- [GitHub Docs: OpenID Connect reference](https://docs.github.com/en/actions/reference/security/oidc)
- [GitHub Docs: Configuring OpenID Connect in Azure](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-azure)
- [azure/login GitHub Action](https://github.com/Azure/login)
- [Use Microsoft Entra Workload ID with Azure Kubernetes Service](https://learn.microsoft.com/en-us/azure/aks/workload-identity-overview)
- [What is Conditional Access?](https://learn.microsoft.com/en-us/entra/identity/conditional-access/overview)
- [Security defaults in Microsoft Entra ID](https://learn.microsoft.com/en-us/entra/fundamentals/security-defaults)
- [Mandatory Microsoft Entra multifactor authentication](https://learn.microsoft.com/en-us/entra/identity/authentication/concept-mandatory-multifactor-authentication)
- [Manage emergency access accounts in Microsoft Entra ID](https://learn.microsoft.com/en-us/entra/identity/role-based-access-control/security-emergency-access)
- [What is Privileged Identity Management?](https://learn.microsoft.com/en-us/entra/id-governance/privileged-identity-management/pim-configure)
- [Microsoft Entra ID Governance licensing fundamentals](https://learn.microsoft.com/en-us/entra/id-governance/licensing-fundamentals)
- [External ID overview](https://learn.microsoft.com/en-us/entra/external-id/external-identities-overview)
- [What is Azure Active Directory B2C?](https://learn.microsoft.com/en-us/azure/active-directory-b2c/overview)
- [Azure AD B2C FAQ](https://learn.microsoft.com/en-us/azure/active-directory-b2c/faq)
- [Migrate your apps from Azure AD Graph to Microsoft Graph](https://learn.microsoft.com/en-us/graph/migrate-azure-ad-graph-overview)
- [Action required: MSOnline and AzureAD PowerShell retirement, 2025 info and resources](https://techcommunity.microsoft.com/blog/microsoft-entra-blog/action-required-msonline-and-azuread-powershell-retirement---2025-info-and-resou/4364991)
- [Important update: AzureAD PowerShell retirement](https://techcommunity.microsoft.com/blog/microsoft-entra-blog/important-update-azuread-powershell-retirement/4364989)
- [Find Azure AD and MSOnline cmdlets in Microsoft Graph PowerShell](https://learn.microsoft.com/en-us/powershell/microsoftgraph/azuread-msoline-cmdlet-map)
- [Microsoft Entra PowerShell overview](https://learn.microsoft.com/en-us/powershell/entra-powershell/overview)
- [List users (Microsoft Graph API)](https://learn.microsoft.com/en-us/graph/api/user-list)
- [Migrate applications to MSAL](https://learn.microsoft.com/en-us/entra/identity-platform/msal-migration)
- [Terraform azurerm provider: azurerm_federated_identity_credential](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/federated_identity_credential)
- [Terraform azuread provider: azuread_application_federated_identity_credential](https://registry.terraform.io/providers/hashicorp/azuread/latest/docs/resources/application_federated_identity_credential)
