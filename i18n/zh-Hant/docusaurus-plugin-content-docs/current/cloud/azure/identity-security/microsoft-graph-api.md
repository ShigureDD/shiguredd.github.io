---
sidebar_position: 5
description: 從 Azure 工作負載呼叫 Microsoft Graph：最小權限、managed identity token、.NET 與 Node.js SDK、查詢參數、批次處理、分頁，以及正確處理節流。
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

Microsoft Graph 是位於 Microsoft Entra ID 與 Microsoft 365 資料前面的單一 REST API：
使用者、群組、應用程式、service principal、郵件、行事曆、檔案、Teams 等等。在 Azure 上，
我主要從 API 和背景工作呼叫它，用來查詢使用者和群組、管理 app role assignment，以及回應目錄變更。
本頁講的是如何安全地呼叫它：正確的權限類型、最小的權限、不需要密碼的 token，以及能正確分頁、
批次處理和退避重試的程式碼。

| 項目 | 值 |
| --- | --- |
| 生產環境端點 | `https://graph.microsoft.com/v1.0` |
| 預覽端點 | `https://graph.microsoft.com/beta`（不適用於生產環境應用程式） |
| 僅限應用程式呼叫的 token scope | `https://graph.microsoft.com/.default` |
| .NET SDK | `Microsoft.Graph` 6.x（以 Kiota 為基礎） |
| JavaScript SDK | `@microsoft/microsoft-graph-client` 3.x（`@microsoft/msgraph-sdk` 仍在預覽階段） |
| PowerShell | Microsoft Graph PowerShell SDK（`Microsoft.Graph` 模組） |
| 下文使用的 Terraform provider | hashicorp/azuread `~> 3.10`、hashicorp/azurerm `~> 5.16` |

已於 2026 年 12 月對照官方文件核實。

相關頁面：[App registration](/docs/cloud/azure/identity-security/app-registration) 介紹 API 權限與同意，
[App roles](/docs/cloud/azure/identity-security/app-roles) 說明 Graph 應用程式權限所使用的同一套
app role 機制。

## 何時使用 Microsoft Graph（以及何時不用）

當你的應用程式需要**目錄或 Microsoft 365 資料**時使用 Graph：從物件 ID 找出使用者、列出群組成員、
讀取使用者的主管、建立 app role assignment、從服務信箱寄送郵件，或在群組變更時收到通知。

以下情況不要用 Graph：

- **每個請求都做授權。** 用 [app roles](/docs/cloud/azure/identity-security/app-roles) 把角色放進 token，
  而不是每個請求都呼叫 Graph 檢查群組成員資格。
- **Azure 資源管理。** 訂用帳戶、資源群組和 Azure 資源屬於 Azure Resource Manager
  （`management.azure.com`），不是 Graph。
- **大量複製目錄做報表。** 使用 delta query 或變更通知，而不是每隔幾分鐘全面掃描一次。

### v1.0 與 beta，以及國家雲端

| 端點 | 用途 | 說明 |
| --- | --- | --- |
| `/v1.0` | 生產環境 | 正式推出、有支援承諾的 API |
| `/beta` | 試用新功能 | Microsoft 表示不要在生產環境應用程式中使用 beta API；它們可能變更或被移除 |

國家雲端有各自的 Graph 主機，例如 `graph.microsoft.us`（US Government L4）、
`dod-graph.microsoft.us`（US Government L5，DoD）以及 `microsoftgraph.chinacloudapi.cn`（Microsoft
Azure operated by 21Vianet）。Token authority 也會隨雲端而改變，所以如果你可能部署到主權雲端，
就不要把 `graph.microsoft.com` 深埋在程式碼中寫死。

## Graph 呼叫如何運作

```mermaid
sequenceDiagram
    participant App as "App Service 上的工作 (East Asia)"
    participant MI as "Managed identity 端點"
    participant Entra as "Microsoft Entra ID"
    participant Graph as "Microsoft Graph"
    App->>MI: 為 https://graph.microsoft.com/.default 請求 token
    MI->>Entra: 為應用程式的 service principal 取得 token
    Entra-->>MI: 含 roles（應用程式權限）的存取 token
    MI-->>App: 存取 token
    App->>Graph: GET /v1.0/users?$select=id,displayName
    Graph-->>App: 200，含 value 與 @odata.nextLink
    App->>Graph: GET @odata.nextLink（下一頁）
    Graph-->>App: 429，含 Retry-After
    App->>Graph: 延遲後重試
```

## 1. 選擇權限類型

| | 委派權限 | 應用程式權限 |
| --- | --- | --- |
| 誰已登入 | 一個使用者，應用程式代表他行事 | 沒有使用者，應用程式以自身身分行事 |
| Token 宣告 | `scp` | `roles` |
| 實際存取範圍 | 權限與使用者本身可做之事的交集 | 權限在租用戶內允許的一切 |
| 同意 | 視權限而定，由使用者或管理員同意 | 一律需要管理員同意 |
| 典型呼叫者 | Web 應用程式、SPA、使用 on-behalf-of 的 API | Daemon、背景工作、自動化、managed identity |

應用程式權限很強大，因為沒有使用者去限制它。作為應用程式權限的 `User.Read.All` 可以讀取租用戶中
每一個使用者。請把每個應用程式權限都當作特權憑證看待。

### 最小權限

我選擇 Graph 權限時的優先次序：

1. 有使用者在場時用**委派**權限，讓使用者本身的存取權限制應用程式。
2. 該呼叫所需的**最窄的具名權限**。每個操作的 API 參考頁面都會先列出最低權限。例如，
   優先使用 `User.ReadBasic.All` 或 `User.Read.All` 而非 `Directory.Read.All`；只需要成員時，
   優先使用 `GroupMember.Read.All` 而非 `Group.Read.All`。
3. 適用時，SharePoint 和 OneDrive 使用 **Selected 權限**：`Sites.Selected`、
   `Lists.SelectedOperations.Selected`、`ListItems.SelectedOperations.Selected` 和
   `Files.SelectedOperations.Selected`。在管理員授予特定網站、清單、項目或檔案的存取權之前，
   應用程式取不到任何資料。
4. 絕不為了「先讓它能用」而用 `Directory.ReadWrite.All` 或 `*.ReadWrite.All`。

## 2. 取得 token

| 情境 | 我如何取得 token |
| --- | --- |
| ASP.NET Core Web 應用程式以使用者身分呼叫 Graph | Microsoft.Identity.Web 搭配 `AddMicrosoftGraph` |
| API 以使用者身分呼叫 Graph | Microsoft.Identity.Web on-behalf-of 流程，同樣的 `AddMicrosoftGraph` 設定 |
| Azure 上的背景工作 | 透過 `DefaultAzureCredential` 或 `ManagedIdentityCredential` 使用 managed identity |
| Azure 以外的工作（GitHub Actions、其他雲端） | Workload identity federation，不需要密碼 |
| 本機開發 | `DefaultAzureCredential` 會使用你的 Azure CLI 或 Visual Studio 登入 |

僅限應用程式的 token，scope 一律是 `https://graph.microsoft.com/.default`：意思是「已授予此應用程式的
所有應用程式權限」。你無法在執行階段請求個別的應用程式權限。用戶端密碼（`<client-secret>`）可以用，
但是我最後的選擇；如果真的需要，請放在 Key Vault 並定期輪替。

### ASP.NET Core 搭配 Microsoft.Identity.Web（委派）

加入 `Microsoft.Identity.Web` 與 `Microsoft.Identity.Web.GraphServiceClient` 套件。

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
// Program.cs（僅供示意）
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
// ProfileController.cs（僅供示意）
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

記憶體內 token 快取適用於單一執行個體。若有多個 App Service 執行個體，請使用分散式 token 快取，
避免使用者被分派到另一個執行個體時又要重新登入。

## 3. .NET SDK 範例（以 managed identity 做僅限應用程式呼叫）

不少舊指南仍以 Graph SDK v5 示範；撰寫本文時，`Microsoft.Graph` NuGet 套件目前的主要版本是 **v6**，
API 風格與這裏示範的 Kiota 風格相同。

```csharp
// 僅供示意：使用 managed identity（本機則用你的 CLI 登入）的僅限應用程式 Graph 用戶端
using Azure.Identity;
using Microsoft.Graph;
using Microsoft.Graph.Models;

var credential = new DefaultAzureCredential();
var graph = new GraphServiceClient(credential, new[] { "https://graph.microsoft.com/.default" });

// 取得一個使用者，只取需要的屬性
var user = await graph.Users["alex@contoso.com"].GetAsync(rc =>
{
    rc.QueryParameters.Select = new[] { "id", "displayName", "userPrincipalName", "accountEnabled" };
});
Console.WriteLine($"{user?.DisplayName} ({user?.Id})");

// 以 $filter、$select 和 $top 列出使用者
var firstPage = await graph.Users.GetAsync(rc =>
{
    rc.QueryParameters.Filter = "accountEnabled eq true";
    rc.QueryParameters.Select = new[] { "id", "displayName", "userPrincipalName" };
    rc.QueryParameters.Top = 100;
});

// 自動跟隨 @odata.nextLink
var users = new List<User>();
var iterator = PageIterator<User, UserCollectionResponse>.CreatePageIterator(
    graph,
    firstPage!,
    u =>
    {
        users.Add(u);
        return true; // 回傳 false 可提早停止
    });
await iterator.IterateAsync();
Console.WriteLine($"Enabled users: {users.Count}");

// 進階查詢：endsWith 與 $orderby 需要 ConsistencyLevel: eventual 加上 $count=true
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

以 SDK 做批次處理：SDK 會自動把 `BatchRequestContentCollection` 拆分成每批 20 個。

```csharp
// 僅供示意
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

// 每個步驟都有自己的狀態：逐一處理失敗
var batchedUser = await batchResponse.GetResponseByIdAsync<User>(userStepId);
var batchedGroups = await batchResponse.GetResponseByIdAsync<GroupCollectionResponse>(groupsStepId);
```

## 4. Node.js 範例

`@microsoft/microsoft-graph-client` 3.x 搭配 `@azure/identity` 是穩定的選擇。較新的
`@microsoft/msgraph-sdk` 套件仍是預覽版本，所以我暫時不在生產環境使用。Node.js 18 或以上內建
用戶端所需的 `fetch`。

```bash
npm install @microsoft/microsoft-graph-client @azure/identity
```

```js
// graph.js（僅供示意，CommonJS）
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
  // 進階查詢：標頭加上 $count=true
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

## 5. 原始 HTTP 與 `az rest`

每個 SDK 呼叫都只是一個帶 bearer token 的普通 HTTPS 請求。`az rest` 很適合快速檢查，
因為它會從你的 Azure CLI 登入取得 Graph token。

```bash
# 僅供示意（bash）：單引號可防止 shell 展開 $select
az rest --method get \
  --url 'https://graph.microsoft.com/v1.0/users?$select=id,displayName&$top=5'

# 進階查詢：標頭加上 $count=true
az rest --method get \
  --headers ConsistencyLevel=eventual \
  --url 'https://graph.microsoft.com/v1.0/users?$filter=endsWith(mail,%27@contoso.com%27)&$count=true&$select=id,mail'
```

### 查詢參數

| 參數 | 作用 | 說明 |
| --- | --- | --- |
| `$select` | 只回傳列出的屬性 | 一定要用；回應較小，意外較少 |
| `$filter` | 篩選結果 | 支援的運算子視屬性而定；部分需要進階查詢 |
| `$top` | 每頁大小 | 上限因 API 而異；仍然需要跟隨 `@odata.nextLink` |
| `$expand` | 包含相關實體 | 目錄物件上支援有限；請逐個 API 檢查 |
| `$orderby` | 排序 | 在目錄物件上與 `$filter` 一起使用時需要進階查詢 |
| `$count` | 回傳數量 | 在目錄物件上需要 `ConsistencyLevel: eventual` |
| `$search` | 在屬性中搜尋 token | 在目錄物件上只能作為進階查詢使用 |

目錄物件（使用者、群組、應用程式、service principal 等）的進階查詢**同時**需要
`ConsistencyLevel: eventual` 標頭和 `$count=true`。缺少它們，請求會以 `Request_UnsupportedQuery` 失敗。
結果是最終一致的，所以幾秒前剛建立的使用者可能還未出現。

### JSON 批次處理

在一個 `POST /v1.0/$batch` 中最多傳送 **20** 個請求：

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

容易令人中招的地方：

- 即使個別請求失敗，外層回應通常仍是 `200`。請檢查 `responses` 陣列中每個回應的 `status`。
- 沒有 `dependsOn` 時，請求可能以任何順序執行。如果被依賴的請求失敗，依賴它的請求會回傳
  `424 Failed Dependency`。
- 批次中的每個請求都會各自按節流限制評估。批次不是繞過節流的方法，而且 SDK 不會自動重試
  批次內被節流的請求。

## 6. 變更通知與 delta query（簡介）

| 選項 | 運作方式 | 適用時機 |
| --- | --- | --- |
| 變更通知 | 建立 `subscription`；Graph 把通知傳送到 webhook、Azure Event Hubs 或 Azure Event Grid | 需要在變更後盡快回應 |
| Delta query | 呼叫 `.../delta`，跟隨 `@odata.nextLink`，儲存 `@odata.deltaLink`，之後再呼叫它只取得變更 | 同步工作、停機後追趕進度 |

訂閱會過期，必須續期；最長有效期因資源而異，請查閱變更通知概觀中的表格。使用 webhook 時，
你的端點必須在建立訂閱時回應 Graph 的驗證請求，並且必須可透過 HTTPS 存取。我通常兩者並用：
以通知觸發工作，再以 delta query 取得實際變更的內容，並從遺漏的通知中復原。像
[Function App cron job](/docs/cloud/azure/function-app-cron-job) 那樣以計時器觸發的工作，
是執行 delta 同步和訂閱續期的簡單地方。

## 7. 節流

請求太多時，Graph 會回傳 **429 Too Many Requests**，通常附帶以秒為單位的 `Retry-After` 標頭。

- 至少等待 `Retry-After` 秒數後再重試。如果沒有該標頭，使用指數退避。
- Graph SDK 已內建重試處理常式，會遵守 `Retry-After` 或退而使用指數退避；不要再在上面疊加
  你自己的激進重試迴圈。
- 限制按服務計算（Exchange、SharePoint、身分識別等各有限制），全域限制是**每個應用程式在所有
  租用戶合計每 10 秒 130,000 個請求**。實際上，你會遠早於全域限制就碰到服務限制。
- 減少呼叫：使用 `$select`、以 delta query 取代輪詢、快取查詢結果，並避免 N+1 模式。

## 8. Graph Explorer

[Graph Explorer](https://developer.microsoft.com/en-us/graph/graph-explorer) 以你自己的委派權限在瀏覽器中
執行 Graph 請求。我會在寫程式碼前用它檢查回應結構，並找出最低權限（"Modify permissions" 分頁）。
記住它是以**你**的身分執行，所以在那裏能成功的呼叫，若應用程式缺少應用程式權限，以僅限應用程式方式
呼叫仍然可能失敗。

## 9. 授予 managed identity Graph 應用程式權限

入口網站沒有為 managed identity 加入 Graph 應用程式權限的介面："API permissions" 頁面屬於應用程式註冊，
而 managed identity 只有 service principal。請改為在 Microsoft Graph 的 service principal 上建立
**app role assignment**，使用 Graph PowerShell、`az rest` 或 Terraform。對於 Microsoft Graph app roles，
能建立該指派的最低權限目錄角色是 Privileged Role Administrator。

Microsoft Graph 的應用程式 ID 是眾所周知的 `00000003-0000-0000-c000-000000000000`。

### az CLI（bash）

```bash
# 僅供示意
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
# 僅供示意
Connect-MgGraph -TenantId "00000000-0000-0000-0000-000000000000" `
  -Scopes "Application.Read.All", "AppRoleAssignment.ReadWrite.All"

$mi    = Get-MgServicePrincipal -Filter "displayName eq 'app-contoso-api'"
$graph = Get-MgServicePrincipal -Filter "appId eq '00000003-0000-0000-c000-000000000000'"
$role  = $graph.AppRoles |
  Where-Object { $_.Value -eq "User.Read.All" -and $_.AllowedMemberTypes -contains "Application" }

New-MgServicePrincipalAppRoleAssignment -ServicePrincipalId $mi.Id `
  -PrincipalId $mi.Id -ResourceId $graph.Id -AppRoleId $role.Id
```

### 以 Terraform 逐步設定

```hcl
# 僅供示意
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

# 工作執行時使用的身分（附加到 App Service 或 Functions）
resource "azurerm_user_assigned_identity" "graph_job" {
  name                = "id-contoso-graph-job"
  location            = azurerm_resource_group.jobs.location
  resource_group_name = azurerm_resource_group.jobs.name
}

# 查詢 Microsoft Graph 的 service principal 及其 app role ID
data "azuread_application_published_app_ids" "well_known" {}

data "azuread_service_principal" "msgraph" {
  client_id = data.azuread_application_published_app_ids.well_known.result["MicrosoftGraph"]
}

# 相當於為應用程式權限 User.Read.All「授予管理員同意」
resource "azuread_app_role_assignment" "graph_job_user_read_all" {
  app_role_id         = data.azuread_service_principal.msgraph.app_role_ids["User.Read.All"]
  principal_object_id = azurerm_user_assigned_identity.graph_job.principal_id
  resource_object_id  = data.azuread_service_principal.msgraph.object_id
}
```

執行 Terraform 的身分需要權限在 Graph service principal 上建立 app role assignment，這本身就是高度特權：
請嚴格鎖定該管線身分。

Managed identity 的 token 由底層基礎架構快取，所以新增或移除的權限可能需要很長時間才會反映在 token 中。
不要假設移除權限會立即生效。

## 10. Microsoft Graph PowerShell 與 AzureAD、MSOnline 比較

| 模組 | 狀態 | 我用它來做甚麼 |
| --- | --- | --- |
| Microsoft Graph PowerShell（`Microsoft.Graph`） | 現行，官方文件指定的替代方案 | 所有新指令碼（`Connect-MgGraph`、`Get-MgUser`、`New-MgServicePrincipalAppRoleAssignment`） |
| Microsoft Entra PowerShell（`Microsoft.Entra`） | 現行，建基於 Microsoft Graph | 遷移舊的 AzureAD 指令碼；它有 AzureAD cmdlet 名稱的別名模式 |
| AzureAD、AzureAD Preview | 已淘汰，正在停用 | 不做新開發；請遷移 |
| MSOnline | 已淘汰，正在停用 | 不做新開發；請遷移 |

Microsoft 在文件中把 AzureAD、AzureAD Preview 和 MSOnline 模組列為已淘汰，並指向 Microsoft Graph PowerShell。
停用是分階段進行的，請查閱目前的遷移頁面了解適用日期；任何仍使用這些模組的指令碼都應視為
隨時會壞掉。

```powershell
# 僅供示意
Connect-MgGraph -Scopes "User.Read.All"
Get-MgUser -Filter "endsWith(mail,'@contoso.com')" -ConsistencyLevel eventual -CountVariable total `
  -Property "id,displayName,mail" -All
$total
```

## 限制

| 限制 | 值 | 來源 |
| --- | --- | --- |
| 每個 JSON 批次的請求數 | 20 | JSON batching 文件 |
| 全域節流限制 | 每個應用程式在所有租用戶合計每 10 秒 130,000 個請求 | Throttling limits |
| 服務專屬限制 | 較低，且因服務而異（身分識別、Exchange、SharePoint 等） | Throttling limits |
| 每頁大小（`$top`） | 預設值和上限因 API 而異 | 各資源的 API 參考 |
| 進階查詢 | 需要 `ConsistencyLevel: eventual` 和 `$count=true` | 進階查詢文件 |
| 訂閱有效期 | 上限因資源而異；請在到期前續期 | 變更通知概觀 |
| Beta 端點 | 沒有生產環境支援 | Versioning and support |
| Metered API | 需要連結到 Azure 訂用帳戶的應用程式；不支援 managed identity | Metered APIs overview |

## 費用注意事項

大部分 Microsoft Graph API 在你已有的使用者訂閱授權下即可使用，無需額外費用。但背後的資料需要授權：
例如部分身分保護和治理功能需要 Microsoft Entra ID P1、P2 或 Governance 授權（見
[Microsoft Entra licensing](https://learn.microsoft.com/en-us/entra/fundamentals/licensing)），
Microsoft 365 資料則需要相應的 Microsoft 365 授權。

有一組高容量和進階 API 是**計量收費**的：呼叫的應用程式必須與有效的 Azure 訂用帳戶關聯，並按用量計費。
在圍繞這些 API 設計之前，文件中有兩個值得留意的細節：呼叫 metered API 不支援 managed identity，
而且 metered API 只在全球環境提供，國家雲端不提供。請查閱最新的 metered API 清單（它會變動；例如
Teams API 已於 2025 年 8 月起不再計量收費）。你自己的託管服務（App Service、Functions、用於通知的
Event Hubs）照常計費。

## 安全最佳實務

- 優先使用 **managed identity** 或 **workload identity federation**。程式碼、管線或應用程式設定中
  不要有用戶端密碼。
- 授予**最低權限**，有使用者在場時優先使用委派權限。
- 盡可能為 SharePoint 和 OneDrive 資料使用 **Selected** 權限。
- 定期檢閱應用程式權限。任何擁有 `*.ReadWrite.All` 或 `RoleManagement.ReadWrite.Directory` 的
  應用程式實際上就是管理員。
- 不要在瀏覽器中以應用程式權限呼叫 Graph；僅限應用程式的呼叫要留在伺服器端。
- 為支援個案記錄 Graph 請求 ID（`request-id` 和 `client-request-id` 標頭），但絕不記錄 token。
- 在處理變更通知內容之前先驗證（`clientState`，或 rich notification 的驗證 token）。

## 疑難排解

| 症狀或錯誤 | 可能原因 | 修正方法 |
| --- | --- | --- |
| `403 Authorization_RequestDenied`，"Insufficient privileges to complete the operation" | 缺少權限、未授予同意，或委派使用者缺少目錄角色 | 查閱 API 參考了解所需權限；授予管理員同意；解碼 token 檢查 `roles` 或 `scp` |
| `401 InvalidAuthenticationToken` | Token 的 audience 錯誤（不是 Graph）、已過期，或混淆了 v1 與 v2 | 請求 `https://graph.microsoft.com/.default`；檢查 token 中的 `aud` |
| `400 Request_UnsupportedQuery` | 進階查詢缺少 `ConsistencyLevel: eventual` 和 `$count=true` | 兩者都加上 |
| `429 Too Many Requests` | 被節流 | 遵守 `Retry-After`、減少呼叫、使用 delta query |
| `AADSTS65001` | 使用者或管理員尚未同意 | 授予同意，或為租用戶授予管理員同意 |
| `AADSTS90094` | 所請求的權限需要管理員同意 | 請管理員授予同意 |
| `AADSTS7000215` | 用戶端密碼無效 | 使用密碼的值（不是密碼 ID）；更好的做法是改用 managed identity |
| `AADSTS7000222` | 用戶端密碼已過期 | 輪替密碼，或改用 managed identity 或 federation |
| `AADSTS700016` | 在租用戶中找不到應用程式 | Client ID 或租用戶錯誤，或應用程式未在該租用戶中佈建 |
| Managed identity token 中沒有新權限 | Token 被平台快取 | 等待，然後重新啟動應用程式以清除程序內快取；不要不停重試 |

## 常見陷阱

| 陷阱 | 為何有害 | 較佳做法 |
| --- | --- | --- |
| 為了「先讓它能用」而用 `Directory.ReadWrite.All` | 一個外洩的身分就能改動整個目錄 | 使用 API 參考中的最低權限 |
| 在生產環境使用 beta | 會在沒有通知下出現破壞性變更 | 使用 `/v1.0`；任何 beta 呼叫都以功能旗標隔離 |
| 忽略分頁 | 你只會無聲地處理第一頁 | 跟隨 `@odata.nextLink` 或使用 `PageIterator` |
| 不用 `$select` | 回應大、呼叫慢、節流更多 | 只選取你會用到的屬性 |
| 不處理 `Retry-After` | 重試風暴令節流更嚴重 | 使用 SDK 重試處理常式並退避 |
| 輪詢整個目錄 | 節流，以及你這邊的成本 | Delta query 和變更通知 |
| 把批次的 `200` 當作成功 | 內部失敗被忽略 | 檢查每個內部 `status` |
| 指令碼中使用 AzureAD 或 MSOnline cmdlet | 已淘汰並停用的模組 | 遷移到 Microsoft Graph PowerShell |

## 生產環境檢查清單

- [ ] 每個呼叫者都使用 managed identity 或 workload identity federation；設定中沒有密碼。
- [ ] 已對照 API 參考檢閱權限；沒有超出所需的權限。
- [ ] 應用程式權限透過 IaC 或經檢閱的指令碼授予，而非臨時手動操作。
- [ ] 生產環境程式碼只使用 `/v1.0` 端點。
- [ ] 每個列表呼叫都使用 `$select` 並處理分頁。
- [ ] 進階查詢會傳送 `ConsistencyLevel: eventual` 和 `$count=true`。
- [ ] 以 `Retry-After` 和退避處理節流；已檢查批次內部狀態。
- [ ] 變更通知訂閱會自動續期並經過驗證。
- [ ] 已記錄 Graph 請求 ID；從不記錄 token。
- [ ] 指令碼已遷移到 Microsoft Graph PowerShell。

## 參考資料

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
