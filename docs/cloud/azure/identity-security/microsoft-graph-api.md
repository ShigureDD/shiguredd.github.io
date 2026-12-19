---
sidebar_position: 5
description: Call Microsoft Graph from Azure workloads with least privilege permissions, managed identity tokens, the .NET and Node.js SDKs, query parameters, batching, paging and throttling handled properly.
author: ShigureDD
tags:
  - Azure
  - Microsoft Graph
  - Microsoft Entra ID
  - Security
keywords:
  - Microsoft Graph
  - Graph API
  - GraphServiceClient
  - PageIterator
  - ConsistencyLevel eventual
  - JSON batching
  - throttling
  - managed identity Graph permissions
  - Microsoft Graph PowerShell
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# Microsoft Graph API

Microsoft Graph is the single REST API in front of Microsoft Entra ID and Microsoft 365 data:
users, groups, applications, service principals, mail, calendars, files, Teams and more. On Azure
I mostly use it from APIs and background jobs to look up users and groups, manage app role
assignments and react to directory changes. This page is about calling it safely: the right
permission type, the smallest permission, a token without secrets, and code that pages, batches
and backs off properly.

| Item | Value |
| --- | --- |
| Production endpoint | `https://graph.microsoft.com/v1.0` |
| Preview endpoint | `https://graph.microsoft.com/beta` (not for production apps) |
| Token scope for app-only calls | `https://graph.microsoft.com/.default` |
| .NET SDK | `Microsoft.Graph` 6.x (Kiota based) |
| JavaScript SDK | `@microsoft/microsoft-graph-client` 3.x (`@microsoft/msgraph-sdk` is still in preview) |
| PowerShell | Microsoft Graph PowerShell SDK (`Microsoft.Graph` module) |
| Terraform providers used below | hashicorp/azuread `~> 3.10`, hashicorp/azurerm `~> 5.16` |

Checked against the official docs in December 2026.

Related pages: [App registration](/docs/cloud/azure/identity-security/app-registration) covers API
permissions and consent, and [App roles](/docs/cloud/azure/identity-security/app-roles) explains the
same app role mechanism that Graph application permissions use.

## When to use Microsoft Graph (and when not to)

Use Graph when your app needs **directory or Microsoft 365 data**: resolve a user from an object ID,
list group members, read a user's manager, create app role assignments, send mail from a service
mailbox, or get notified when a group changes.

Do not use Graph for:

- **Authorization on every request.** Put roles in the token with
  [app roles](/docs/cloud/azure/identity-security/app-roles) instead of calling Graph per request
  to check group membership.
- **Azure resource management.** Subscriptions, resource groups and Azure resources are Azure
  Resource Manager (`management.azure.com`), not Graph.
- **Bulk reporting copies of the directory.** Use delta queries or change notifications, not a full
  scan every few minutes.

### v1.0 vs beta, and national clouds

| Endpoint | Use it for | Notes |
| --- | --- | --- |
| `/v1.0` | Production | Generally available APIs with a support commitment |
| `/beta` | Trying new features | Microsoft says not to use beta APIs in production apps; they can change or be removed |

National clouds have their own Graph hosts, for example `graph.microsoft.us` (US Government L4),
`dod-graph.microsoft.us` (US Government L5, DoD) and `microsoftgraph.chinacloudapi.cn` (Microsoft
Azure operated by 21Vianet). The token authority changes with the cloud too, so do not hard-code
`graph.microsoft.com` deep in your code if you might deploy to a sovereign cloud.

## How a Graph call works

```mermaid
sequenceDiagram
    participant App as "Job on App Service (East Asia)"
    participant MI as "Managed identity endpoint"
    participant Entra as "Microsoft Entra ID"
    participant Graph as "Microsoft Graph"
    App->>MI: Request token for https://graph.microsoft.com/.default
    MI->>Entra: Get token for the app's service principal
    Entra-->>MI: Access token with roles (application permissions)
    MI-->>App: Access token
    App->>Graph: GET /v1.0/users?$select=id,displayName
    Graph-->>App: 200 with value and @odata.nextLink
    App->>Graph: GET @odata.nextLink (next page)
    Graph-->>App: 429 with Retry-After
    App->>Graph: Retry after the delay
```

## 1. Pick the permission type

| | Delegated permissions | Application permissions |
| --- | --- | --- |
| Who is signed in | A user, the app acts on their behalf | No user, the app acts as itself |
| Token claim | `scp` | `roles` |
| Effective access | Intersection of the permission and what the user can do | Everything the permission allows in the tenant |
| Consent | User or admin, depending on the permission | Always admin consent |
| Typical caller | Web app, SPA, API using on-behalf-of | Daemon, background job, automation, managed identity |

Application permissions are powerful because there is no user to limit them. `User.Read.All` as an
application permission reads every user in the tenant. Treat every application permission as a
privileged credential.

### Least privilege

My order of preference when choosing a Graph permission:

1. **Delegated** if a user is present, so the user's own access limits the app.
2. The **narrowest named permission** for the call. The API reference page for each operation
   lists the least privileged permission first. For example, prefer `User.ReadBasic.All` or
   `User.Read.All` over `Directory.Read.All`, and `GroupMember.Read.All` over `Group.Read.All` when
   you only need members.
3. **Selected permissions** for SharePoint and OneDrive where they fit: `Sites.Selected`,
   `Lists.SelectedOperations.Selected`, `ListItems.SelectedOperations.Selected` and
   `Files.SelectedOperations.Selected`. The app gets no data until an admin grants it access to
   specific sites, lists, items or files.
4. Never `Directory.ReadWrite.All` or `*.ReadWrite.All` "just to make it work".

## 2. Get a token

| Scenario | How I get the token |
| --- | --- |
| ASP.NET Core web app calling Graph as the user | Microsoft.Identity.Web with `AddMicrosoftGraph` |
| API calling Graph as the user | Microsoft.Identity.Web on-behalf-of flow, same `AddMicrosoftGraph` setup |
| Background job on Azure | Managed identity through `DefaultAzureCredential` or `ManagedIdentityCredential` |
| Job outside Azure (GitHub Actions, another cloud) | Workload identity federation, no secret |
| Local development | `DefaultAzureCredential` picks up your Azure CLI or Visual Studio sign-in |

For app-only tokens the scope is always `https://graph.microsoft.com/.default`: it means "all
application permissions already granted to this app". You cannot request individual application
permissions at runtime. A client secret (`<client-secret>`) works but is my last choice; if you need
one, keep it in Key Vault and rotate it.

### ASP.NET Core with Microsoft.Identity.Web (delegated)

Add the `Microsoft.Identity.Web` and `Microsoft.Identity.Web.GraphServiceClient` packages.

```json
{
  "AzureAd": {
    "Instance": "https://login.microsoftonline.com/",
    "TenantId": "00000000-0000-0000-0000-000000000000",
    "ClientId": "11111111-1111-1111-1111-111111111111",
    "CallbackPath": "/signin-oidc"
  },
  "DownstreamApis": {
    "MicrosoftGraph": {
      "BaseUrl": "https://graph.microsoft.com/v1.0",
      "Scopes": [ "User.Read" ]
    }
  }
}
```

```csharp
// Program.cs (illustrative)
using Microsoft.AspNetCore.Authentication.OpenIdConnect;
using Microsoft.Identity.Web;

var builder = WebApplication.CreateBuilder(args);

builder.Services
    .AddAuthentication(OpenIdConnectDefaults.AuthenticationScheme)
    .AddMicrosoftIdentityWebApp(builder.Configuration.GetSection("AzureAd"))
    .EnableTokenAcquisitionToCallDownstreamApi()
    .AddMicrosoftGraph(builder.Configuration.GetSection("DownstreamApis:MicrosoftGraph"))
    .AddInMemoryTokenCaches();

builder.Services.AddControllersWithViews();

var app = builder.Build();
app.UseAuthentication();
app.UseAuthorization();
app.MapDefaultControllerRoute();
app.Run();
```

```csharp
// ProfileController.cs (illustrative)
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Graph;

[Authorize]
public class ProfileController(GraphServiceClient graph) : Controller
{
    public async Task<IActionResult> Index()
    {
        var me = await graph.Me.GetAsync(rc =>
        {
            rc.QueryParameters.Select = new[] { "displayName", "mail", "jobTitle" };
        });
        return View(me);
    }
}
```

The in-memory token cache is fine for one instance. With several App Service instances, use a
distributed token cache so users do not get re-prompted when they land on another instance.

## 3. .NET SDK examples (app-only with managed identity)

Many older guides still show Graph SDK v5; at the time of writing the current major version of
the `Microsoft.Graph` NuGet package is **v6**, with the same Kiota-style API shown here.

```csharp
// Illustrative: app-only Graph client using managed identity (or your CLI login locally)
using Azure.Identity;
using Microsoft.Graph;
using Microsoft.Graph.Models;

var credential = new DefaultAzureCredential();
var graph = new GraphServiceClient(credential, new[] { "https://graph.microsoft.com/.default" });

// Get one user, only the properties you need
var user = await graph.Users["alex@contoso.com"].GetAsync(rc =>
{
    rc.QueryParameters.Select = new[] { "id", "displayName", "userPrincipalName", "accountEnabled" };
});
Console.WriteLine($"{user?.DisplayName} ({user?.Id})");

// List users with $filter, $select and $top
var firstPage = await graph.Users.GetAsync(rc =>
{
    rc.QueryParameters.Filter = "accountEnabled eq true";
    rc.QueryParameters.Select = new[] { "id", "displayName", "userPrincipalName" };
    rc.QueryParameters.Top = 100;
});

// Follow @odata.nextLink for you
var users = new List<User>();
var iterator = PageIterator<User, UserCollectionResponse>.CreatePageIterator(
    graph,
    firstPage!,
    u =>
    {
        users.Add(u);
        return true; // return false to stop early
    });
await iterator.IterateAsync();
Console.WriteLine($"Enabled users: {users.Count}");

// Advanced query: endsWith and $orderby need ConsistencyLevel: eventual plus $count=true
var advanced = await graph.Users.GetAsync(rc =>
{
    rc.QueryParameters.Filter = "endsWith(mail,'@contoso.com')";
    rc.QueryParameters.Orderby = new[] { "userPrincipalName" };
    rc.QueryParameters.Count = true;
    rc.QueryParameters.Select = new[] { "id", "displayName", "mail" };
    rc.Headers.Add("ConsistencyLevel", "eventual");
});
Console.WriteLine($"Matching users: {advanced?.OdataCount}");
```

Batching with the SDK: the SDK splits a `BatchRequestContentCollection` into batches of 20 for you.

```csharp
// Illustrative
var userRequest = graph.Users["alex@contoso.com"].ToGetRequestInformation();
var groupsRequest = graph.Groups.ToGetRequestInformation(rc =>
{
    rc.QueryParameters.Select = new[] { "id", "displayName" };
    rc.QueryParameters.Top = 10;
});

var batch = new BatchRequestContentCollection(graph);
var userStepId = await batch.AddBatchRequestStepAsync(userRequest);
var groupsStepId = await batch.AddBatchRequestStepAsync(groupsRequest);

var batchResponse = await graph.Batch.PostAsync(batch);

// Each step has its own status: handle failures per step
var batchedUser = await batchResponse.GetResponseByIdAsync<User>(userStepId);
var batchedGroups = await batchResponse.GetResponseByIdAsync<GroupCollectionResponse>(groupsStepId);
```

## 4. Node.js example

`@microsoft/microsoft-graph-client` 3.x with `@azure/identity` is the stable choice. The newer
`@microsoft/msgraph-sdk` packages are still preview releases, so I do not use them in production
yet. Node.js 18 or later has the built-in `fetch` the client needs.

```bash
npm install @microsoft/microsoft-graph-client @azure/identity
```

```js
// graph.js (illustrative, CommonJS)
const { Client } = require("@microsoft/microsoft-graph-client");
const {
  TokenCredentialAuthenticationProvider,
} = require("@microsoft/microsoft-graph-client/authProviders/azureTokenCredentials");
const { DefaultAzureCredential } = require("@azure/identity");

const credential = new DefaultAzureCredential();
const authProvider = new TokenCredentialAuthenticationProvider(credential, {
  scopes: ["https://graph.microsoft.com/.default"],
});
const client = Client.initWithMiddleware({ authProvider });

async function listEnabledUsers() {
  const users = [];
  let page = await client
    .api("/users")
    .filter("accountEnabled eq true")
    .select("id,displayName,userPrincipalName")
    .top(100)
    .get();

  while (page) {
    users.push(...page.value);
    const next = page["@odata.nextLink"];
    page = next ? await client.api(next).get() : null;
  }
  return users;
}

async function countContosoUsers() {
  // Advanced query: header plus $count=true
  const result = await client
    .api("/users")
    .header("ConsistencyLevel", "eventual")
    .filter("endsWith(mail,'@contoso.com')")
    .count(true)
    .select("id")
    .get();
  return result["@odata.count"];
}

listEnabledUsers()
  .then((users) => console.log(`Enabled users: ${users.length}`))
  .then(countContosoUsers)
  .then((count) => console.log(`Contoso mail users: ${count}`))
  .catch((err) => {
    console.error(err.statusCode, err.code, err.message);
    process.exit(1);
  });
```

## 5. Raw HTTP and `az rest`

Every SDK call is a plain HTTPS request with a bearer token. `az rest` is handy for quick checks
because it gets the Graph token from your Azure CLI login.

```bash
# Illustrative (bash): single quotes stop the shell expanding $select
az rest --method get \
  --url 'https://graph.microsoft.com/v1.0/users?$select=id,displayName&$top=5'

# Advanced query: header plus $count=true
az rest --method get \
  --headers ConsistencyLevel=eventual \
  --url 'https://graph.microsoft.com/v1.0/users?$filter=endsWith(mail,%27@contoso.com%27)&$count=true&$select=id,mail'
```

### Query parameters

| Parameter | What it does | Note |
| --- | --- | --- |
| `$select` | Return only listed properties | Always use it; smaller payloads and fewer surprises |
| `$filter` | Filter results | Supported operators depend on the property; some need advanced queries |
| `$top` | Page size | Maximum differs per API; you still need to follow `@odata.nextLink` |
| `$expand` | Include related entities | Limited support on directory objects; check each API |
| `$orderby` | Sort | With `$filter` on directory objects it needs advanced queries |
| `$count` | Return a count | On directory objects it needs `ConsistencyLevel: eventual` |
| `$search` | Search tokens in properties | On directory objects only works as an advanced query |

Advanced queries on directory objects (users, groups, applications, service principals and
similar) need **both** the `ConsistencyLevel: eventual` header and `$count=true`. Without them the
request fails with `Request_UnsupportedQuery`. Results are eventually consistent, so a user created
seconds ago might not appear yet.

### JSON batching

Send up to **20** requests in one `POST /v1.0/$batch`:

```json
{
  "requests": [
    {
      "id": "1",
      "method": "GET",
      "url": "/users/alex@contoso.com?$select=id,displayName"
    },
    {
      "id": "2",
      "method": "GET",
      "url": "/groups?$select=id,displayName&$top=10"
    },
    {
      "id": "3",
      "dependsOn": [ "1" ],
      "method": "GET",
      "url": "/users/alex@contoso.com/memberOf?$select=id"
    }
  ]
}
```

Things that catch people out:

- The outer response is usually `200` even if individual requests failed. Check the `status` of each
  response in the `responses` array.
- Without `dependsOn`, requests can run in any order. If a request it depends on fails, the
  dependent request returns `424 Failed Dependency`.
- Each request inside the batch is evaluated against throttling limits on its own. A batch is not a
  way around throttling, and the SDKs do not retry throttled requests inside a batch for you.

## 6. Change notifications and delta query (briefly)

| Option | How it works | Use it when |
| --- | --- | --- |
| Change notifications | Create a `subscription`; Graph sends notifications to a webhook, Azure Event Hubs or Azure Event Grid | You need to react soon after a change |
| Delta query | Call `.../delta`, follow `@odata.nextLink`, store the `@odata.deltaLink`, call it later to get only changes | Sync jobs, catching up after downtime |

Subscriptions expire and must be renewed; the maximum lifetime differs per resource, so check the
table in the change notifications overview. For webhooks, your endpoint must answer Graph's
validation request when you create the subscription and must be reachable over HTTPS. I usually
combine both: notifications to trigger work, and a delta query to fetch what actually changed and
to recover from missed notifications. A timer-triggered job such as the one in
[Function App cron job](/docs/cloud/azure/function-app-cron-job) is a simple place to run delta
sync and subscription renewal.

## 7. Throttling

When you send too many requests, Graph returns **429 Too Many Requests**, usually with a
`Retry-After` header in seconds.

- Wait at least `Retry-After` seconds, then retry. If there is no header, use exponential backoff.
- The Graph SDKs already include retry handlers that honour `Retry-After` or fall back to
  exponential backoff; do not stack your own aggressive retry loop on top.
- Limits are per service (Exchange, SharePoint, identity and others have their own limits) and
  the global limit is **130,000 requests per 10 seconds per app across all tenants**. In practice
  you hit the service limit long before the global one.
- Reduce calls: `$select`, delta query instead of polling, cache lookups, and avoid N+1 patterns.

## 8. Graph Explorer

[Graph Explorer](https://developer.microsoft.com/en-us/graph/graph-explorer) runs Graph requests in
the browser with your own delegated permissions. I use it to check the response shape and find the
least privileged permission (the "Modify permissions" tab) before writing code. Remember that it
runs as **you**, so a call that works there can still fail app-only if the app lacks the
application permission.

## 9. Grant a managed identity Graph application permissions

There is no portal UI for adding Graph application permissions to a managed identity: the "API
permissions" blade belongs to app registrations, and a managed identity only has a service
principal. Create an **app role assignment** on the Microsoft Graph service principal instead, with
Graph PowerShell, `az rest` or Terraform. For Microsoft Graph app roles, the least privileged
directory role that can create the assignment is Privileged Role Administrator.

Microsoft Graph's application ID is the well-known `00000003-0000-0000-c000-000000000000`.

### az CLI (bash)

```bash
# Illustrative
graphSpId=$(az ad sp show --id 00000003-0000-0000-c000-000000000000 --query id -o tsv)
appRoleId=$(az ad sp show --id 00000003-0000-0000-c000-000000000000 \
  --query "appRoles[?value=='User.Read.All' && contains(allowedMemberTypes, 'Application')].id" -o tsv)
miSpId=$(az webapp identity show -g rg-contoso-eas -n app-contoso-api --query principalId -o tsv)

az rest --method post \
  --url "https://graph.microsoft.com/v1.0/servicePrincipals/$miSpId/appRoleAssignments" \
  --headers "Content-Type=application/json" \
  --body "{\"principalId\":\"$miSpId\",\"resourceId\":\"$graphSpId\",\"appRoleId\":\"$appRoleId\"}"
```

### Microsoft Graph PowerShell

```powershell
# Illustrative
Connect-MgGraph -TenantId "00000000-0000-0000-0000-000000000000" `
  -Scopes "Application.Read.All", "AppRoleAssignment.ReadWrite.All"

$mi    = Get-MgServicePrincipal -Filter "displayName eq 'app-contoso-api'"
$graph = Get-MgServicePrincipal -Filter "appId eq '00000003-0000-0000-c000-000000000000'"
$role  = $graph.AppRoles |
  Where-Object { $_.Value -eq "User.Read.All" -and $_.AllowedMemberTypes -contains "Application" }

New-MgServicePrincipalAppRoleAssignment -ServicePrincipalId $mi.Id `
  -PrincipalId $mi.Id -ResourceId $graph.Id -AppRoleId $role.Id
```

### Terraform step by step

```hcl
# Illustrative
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

resource "azurerm_resource_group" "jobs" {
  name     = "rg-contoso-jobs-eas"
  location = "eastasia"
}

# The identity the job runs as (attach it to App Service or Functions)
resource "azurerm_user_assigned_identity" "graph_job" {
  name                = "id-contoso-graph-job"
  location            = azurerm_resource_group.jobs.location
  resource_group_name = azurerm_resource_group.jobs.name
}

# Look up Microsoft Graph's service principal and its app role IDs
data "azuread_application_published_app_ids" "well_known" {}

data "azuread_service_principal" "msgraph" {
  client_id = data.azuread_application_published_app_ids.well_known.result["MicrosoftGraph"]
}

# Equivalent to "grant admin consent" for the application permission User.Read.All
resource "azuread_app_role_assignment" "graph_job_user_read_all" {
  app_role_id         = data.azuread_service_principal.msgraph.app_role_ids["User.Read.All"]
  principal_object_id = azurerm_user_assigned_identity.graph_job.principal_id
  resource_object_id  = data.azuread_service_principal.msgraph.object_id
}
```

The identity that runs Terraform needs permission to create app role assignments on the Graph
service principal, which is itself highly privileged: keep that pipeline identity locked down.

Tokens for managed identities are cached by the underlying infrastructure, so a new or removed
permission can take a long time to show up in the token. Do not assume a removal takes effect
immediately.

## 10. Microsoft Graph PowerShell vs AzureAD and MSOnline

| Module | Status | What I use it for |
| --- | --- | --- |
| Microsoft Graph PowerShell (`Microsoft.Graph`) | Current, the documented replacement | All new scripts (`Connect-MgGraph`, `Get-MgUser`, `New-MgServicePrincipalAppRoleAssignment`) |
| Microsoft Entra PowerShell (`Microsoft.Entra`) | Current, built on Microsoft Graph | Migrating old AzureAD scripts; it has an alias mode for AzureAD cmdlet names |
| AzureAD, AzureAD Preview | Deprecated, being retired | Nothing new; migrate |
| MSOnline | Deprecated, being retired | Nothing new; migrate |

Microsoft documents the AzureAD, AzureAD Preview and MSOnline modules as deprecated and points to
Microsoft Graph PowerShell. Retirement happened in stages, so check the current migration page for
the dates that apply; any script still on those modules should be treated as broken waiting to
happen.

```powershell
# Illustrative
Connect-MgGraph -Scopes "User.Read.All"
Get-MgUser -Filter "endsWith(mail,'@contoso.com')" -ConsistencyLevel eventual -CountVariable total `
  -Property "id,displayName,mail" -All
$total
```

## Limits

| Limit | Value | Source |
| --- | --- | --- |
| Requests per JSON batch | 20 | JSON batching docs |
| Global throttling limit | 130,000 requests per 10 seconds per app across all tenants | Throttling limits |
| Service-specific limits | Lower and different per service (identity, Exchange, SharePoint and others) | Throttling limits |
| Page size (`$top`) | Default and maximum differ per API | API reference for each resource |
| Advanced queries | Need `ConsistencyLevel: eventual` and `$count=true` | Advanced query docs |
| Subscription lifetime | Maximum differs per resource; renew before expiry | Change notifications overview |
| Beta endpoint | No production support | Versioning and support |
| Metered APIs | Need an app linked to an Azure subscription; managed identities not supported | Metered APIs overview |

## Cost and licensing

Most Microsoft Graph APIs are available at no additional cost with the user subscription licences
you already have. The data behind them is licensed: for example, some identity protection and
governance features need Microsoft Entra ID P1, P2 or Governance licences (see
[Microsoft Entra licensing](https://learn.microsoft.com/en-us/entra/fundamentals/licensing)), and
Microsoft 365 data needs the matching Microsoft 365 licences.

A set of high-capacity and advanced APIs is **metered**: the calling app must be associated with an
active Azure subscription and usage is billed. Two details from the docs worth knowing before you
design around one: managed identities are not supported for calling metered APIs, and metered APIs
are only available in the global environment, not in national clouds. Check the current metered API
list (it changes; for example, the Teams APIs stopped being metered in August 2025). Your own
hosting (App Service, Functions, Event Hubs for notifications) is billed as usual.

## Security best practices

- Prefer **managed identity** or **workload identity federation**. No client secrets in code,
  pipelines or app settings.
- Grant the **least privileged** permission and prefer delegated permissions when a user is present.
- Use **Selected** permissions for SharePoint and OneDrive data where possible.
- Review application permissions regularly. Any app with `*.ReadWrite.All` or
  `RoleManagement.ReadWrite.Directory` is effectively an admin.
- Do not call Graph from the browser with application permissions; keep app-only calls on the
  server.
- Log Graph request IDs (`request-id` and `client-request-id` headers) for support cases, but never
  log tokens.
- Validate change notification payloads (`clientState`, or validation tokens for rich
  notifications) before acting on them.

## Troubleshooting

| Symptom or error | Likely cause | Fix |
| --- | --- | --- |
| `403 Authorization_RequestDenied`, "Insufficient privileges to complete the operation" | Permission missing, consent not granted, or delegated user lacks the directory role | Check the API reference for the required permission; grant admin consent; decode the token and check `roles` or `scp` |
| `401 InvalidAuthenticationToken` | Token for the wrong audience (not Graph), expired, or a v1 vs v2 mix-up | Request `https://graph.microsoft.com/.default`; check `aud` in the token |
| `400 Request_UnsupportedQuery` | Advanced query without `ConsistencyLevel: eventual` and `$count=true` | Add both |
| `429 Too Many Requests` | Throttled | Honour `Retry-After`, reduce calls, use delta query |
| `AADSTS65001` | User or admin has not consented | Grant consent, or admin consent for the tenant |
| `AADSTS90094` | Admin consent required for the requested permission | Ask an admin to grant consent |
| `AADSTS7000215` | Invalid client secret | Use the secret value (not the secret ID); better, move to managed identity |
| `AADSTS7000222` | Client secret expired | Rotate it, or move to managed identity or federation |
| `AADSTS700016` | Application not found in the tenant | Wrong client ID or tenant, or the app is not provisioned in that tenant |
| New permission not in a managed identity token | Token cached by the platform | Wait, then restart the app to drop in-process caches; do not loop on retries |

## Common pitfalls

| Pitfall | Why it hurts | Better approach |
| --- | --- | --- |
| `Directory.ReadWrite.All` "to make it work" | One leaked identity can change your whole directory | Use the least privileged permission from the API reference |
| Beta in production | Breaking changes without notice | Use `/v1.0`; isolate any beta call behind a feature flag |
| Ignoring paging | You silently process only the first page | Follow `@odata.nextLink` or use `PageIterator` |
| No `$select` | Large payloads, slower calls, more throttling | Select only the properties you use |
| No `Retry-After` handling | Retry storms make throttling worse | Use the SDK retry handler and back off |
| Polling the whole directory | Throttling and cost on your side | Delta query and change notifications |
| Treating the batch `200` as success | Inner failures go unnoticed | Check each inner `status` |
| AzureAD or MSOnline cmdlets in scripts | Deprecated and retired modules | Migrate to Microsoft Graph PowerShell |

## Production checklist

- [ ] Each caller uses managed identity or workload identity federation; no secrets in config.
- [ ] Permissions reviewed against the API reference; nothing broader than needed.
- [ ] Application permissions granted through IaC or a reviewed script, not ad hoc.
- [ ] Only `/v1.0` endpoints in production code.
- [ ] Every list call uses `$select` and handles paging.
- [ ] Advanced queries send `ConsistencyLevel: eventual` and `$count=true`.
- [ ] Throttling handled with `Retry-After` and backoff; batch inner statuses checked.
- [ ] Change notification subscriptions renewed automatically and validated.
- [ ] Graph request IDs logged; tokens never logged.
- [ ] Scripts migrated to Microsoft Graph PowerShell.

## References

- [Overview of Microsoft Graph](https://learn.microsoft.com/en-us/graph/overview)
- [Use the Microsoft Graph API](https://learn.microsoft.com/en-us/graph/use-the-api)
- [Microsoft Graph permissions reference](https://learn.microsoft.com/en-us/graph/permissions-reference)
- [Overview of Selected permissions in OneDrive and SharePoint](https://learn.microsoft.com/en-us/graph/permissions-selected-overview)
- [Versioning, support, and breaking change policies for Microsoft Graph](https://learn.microsoft.com/en-us/graph/versioning-and-support)
- [National cloud deployments](https://learn.microsoft.com/en-us/graph/deployments)
- [Create a Microsoft Graph client](https://learn.microsoft.com/en-us/graph/sdks/create-client)
- [Choose a Microsoft Graph authentication provider](https://learn.microsoft.com/en-us/graph/sdks/choose-authentication-providers)
- [Page through a collection using the Microsoft Graph SDKs](https://learn.microsoft.com/en-us/graph/sdks/paging)
- [Use the Microsoft Graph SDKs to batch requests](https://learn.microsoft.com/en-us/graph/sdks/batch-requests)
- [Use query parameters to customize responses](https://learn.microsoft.com/en-us/graph/query-parameters)
- [Advanced query capabilities on Microsoft Entra ID objects](https://learn.microsoft.com/en-us/graph/aad-advanced-queries)
- [Combine multiple HTTP requests using JSON batching](https://learn.microsoft.com/en-us/graph/json-batching)
- [Microsoft Graph throttling guidance](https://learn.microsoft.com/en-us/graph/throttling)
- [Microsoft Graph service-specific throttling limits](https://learn.microsoft.com/en-us/graph/throttling-limits)
- [Set up notifications for changes in resource data](https://learn.microsoft.com/en-us/graph/change-notifications-overview)
- [Use delta query to track changes in Microsoft Graph data](https://learn.microsoft.com/en-us/graph/delta-query-overview)
- [Assign a managed identity access to an application role using Azure CLI](https://learn.microsoft.com/en-us/entra/identity/managed-identities-azure-resources/assign-app-role-managed-identity-azure-cli)
- [Assign a managed identity access to an application role using PowerShell](https://learn.microsoft.com/en-us/entra/identity/managed-identities-azure-resources/assign-app-role-managed-identity-powershell)
- [Microsoft Graph PowerShell overview](https://learn.microsoft.com/en-us/powershell/microsoftgraph/overview?view=graph-powershell-1.0)
- [Microsoft Entra PowerShell overview](https://learn.microsoft.com/en-us/powershell/entra-powershell/overview?view=entra-powershell)
- [Terraform azuread_app_role_assignment](https://registry.terraform.io/providers/hashicorp/azuread/latest/docs/resources/app_role_assignment)
- [Terraform azuread_application_published_app_ids](https://registry.terraform.io/providers/hashicorp/azuread/latest/docs/data-sources/application_published_app_ids)
- [Overview of metered APIs and services in Microsoft Graph](https://learn.microsoft.com/en-us/graph/metered-api-overview)
- [Graph Explorer](https://developer.microsoft.com/en-us/graph/graph-explorer)
- [Microsoft Graph JavaScript client library (GitHub)](https://github.com/microsoftgraph/msgraph-sdk-javascript)
