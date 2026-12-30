---
sidebar_position: 4
description: 可在 ASP.NET Core 及 .NET 10 執行的 Hangfire 1.8 範例，涵蓋即發即忘、延遲、接續及週期性工作，以及重試、佇列、DI 範圍、控制台保安，和測試期間發現的陷阱。
author: ShigureDD
tags:
  - .net
  - ASP.NET Core
  - C#
  - Hangfire
keywords:
  - hangfire example
  - hangfire 範例
  - 背景工作
  - 排程工作
  - hangfire asp.net core
  - hangfire recurring job
  - 週期性工作
  - BackgroundJob.Enqueue
  - RecurringJob.AddOrUpdate
  - hangfire dashboard authorization
  - AutomaticRetry attribute not working
  - hangfire dependency injection
  - Hangfire.InMemory
last_update:
  date: 2026/12/30 GMT+8
  author: ShigureDD
---

# 在 ASP.NET Core 使用 Hangfire 執行背景工作

[Hangfire](https://www.hangfire.io/) 在 .NET 應用程式內執行背景工作，並將工作存放於資料庫，因此工作在
重新啟動後仍然存在，失敗時亦會自動重試。你呼叫一個方法，Hangfire 便將該呼叫（型別、方法及引數）序列化並
寫入儲存體，再由應用程式內的伺服器取出執行。

| 工作類型 | API | 執行方式 |
| --- | --- | --- |
| 即發即忘（Fire-and-forget） | `Enqueue` | 執行一次，有空閒 worker 便立即執行 |
| 延遲（Delayed） | `Schedule` | 執行一次，於一段延遲後或指定時間執行 |
| 接續（Continuation） | `ContinueJobWith` | 執行一次，於父工作成功後執行 |
| 週期性（Recurring） | `RecurringJob.AddOrUpdate` | 按 CRON 排程執行 |

本頁建立一個同時使用上述四種工作的小型應用程式，然後列出各個陷阱。以下內容均於 2026/12/30 以
**Hangfire 1.8.25**、**Hangfire.InMemory 1.0.0** 及 **.NET 10** SDK 實際執行，日誌內容直接取自該次執行。

## 運作原理

```mermaid
flowchart LR
  API["ASP.NET Core endpoint"] -->|"Enqueue / Schedule"| Client["IBackgroundJobClient"]
  Client -->|"serialized job"| Storage[("Job storage: SQL Server, Redis, in-memory")]
  Server["Hangfire server (IHostedService)"] -->|"fetch + lock"| Storage
  Server --> Worker["Worker: new DI scope, call method"]
  Dashboard["/hangfire dashboard"] --> Storage
```

- **用戶端（client）** 只負責寫入儲存體。任何使用相同儲存體的應用程式都可以建立工作。
- **伺服器（server）** 輪詢儲存體，取出工作並在 worker 執行緒上執行。伺服器可以在 Web 應用程式內執行（如本例），
  亦可放在獨立的 worker 服務。
- **控制台（dashboard）** 讀取同一個儲存體，用於檢視、重試或刪除工作。

### 何時選用 Hangfire

| 需要 | 選用 |
| --- | --- |
| 工作須在重新啟動後保留、可重試，並讓營運人員看得見 | Hangfire |
| 單一程序內的簡單迴圈或計時器 | `BackgroundService` |
| 大量的跨服務訊息傳遞 | 訊息代理（SQS、Service Bus、RabbitMQ） |

只按時間觸發的工作，可參閱 [Hangfire 還是 Cron 工作？](./hangfire-vs-cron.md)，比較 Hangfire 與 cron、Kubernetes CronJob 及雲端排程器。

## 建立專案

```bash
dotnet new web -n HangfireDemo
cd HangfireDemo
dotnet add package Hangfire.AspNetCore --version 1.8.25
dotnet add package Hangfire.InMemory --version 1.0.0
dotnet add package Hangfire.SqlServer --version 1.8.25
dotnet add package Newtonsoft.Json --version 13.0.4
```

:::warning 固定 Newtonsoft.Json 版本
Hangfire.Core 1.8.25 依賴 `Newtonsoft.Json` 11.0.1 或以上，因此 NuGet 會解析為 11.0.1。在 .NET 10 上建置時，
會因 [GHSA-5crp-9r3c-p9vr](https://github.com/advisories/GHSA-5crp-9r3c-p9vr) 顯示 `warning NU1903`。
這是一個高嚴重性漏洞，已於 13.0.1 修正。如上所示直接參照已修補的版本，警告便會消失。
:::

## Program.cs

沒有連接字串時會使用 `Hangfire.InMemory`，因此本範例無須資料庫即可執行。設定 `ConnectionStrings:Hangfire`
即可改用 SQL Server。

```csharp title="Program.cs"
using Hangfire;
using Hangfire.InMemory;

var builder = WebApplication.CreateBuilder(args);

// App services. Jobs resolve these from a new DI scope per job.
builder.Services.AddScoped<RequestTag>();
builder.Services.AddScoped<IReportService, ReportService>();

// 1. Hangfire client + storage.
var sql = builder.Configuration.GetConnectionString("Hangfire");
builder.Services.AddHangfire(cfg =>
{
    cfg.SetDataCompatibilityLevel(CompatibilityLevel.Version_180)
       .UseSimpleAssemblyNameTypeSerializer()
       .UseRecommendedSerializerSettings();

    if (string.IsNullOrEmpty(sql))
        cfg.UseInMemoryStorage();          // local demo, lost on restart
    else
        cfg.UseSqlServerStorage(sql);      // production: durable
});

// 2. Hangfire server (runs as an IHostedService inside this app).
builder.Services.AddHangfireServer(o =>
{
    o.WorkerCount = 2;
    o.Queues = ["critical", "default"];
    o.SchedulePollingInterval = TimeSpan.FromSeconds(1); // demo only
});

var app = builder.Build();

// 3. Dashboard. Local requests only unless you add an authorization filter.
app.MapHangfireDashboard("/hangfire");

// Fire-and-forget, then a continuation that runs only after it succeeds.
app.MapPost("/reports/{id:int}", (int id, IBackgroundJobClient jobs) =>
{
    var build = jobs.Enqueue<IReportService>(s => s.BuildAsync(id, CancellationToken.None));
    var mail = jobs.ContinueJobWith<IReportService>(build, s => s.EmailAsync(id));
    return Results.Accepted(value: new { build, mail });
});

// Delayed job.
app.MapPost("/reminders/{user}", (string user, IBackgroundJobClient jobs) =>
{
    var id = jobs.Schedule<IReportService>(s => s.RemindAsync(user), TimeSpan.FromSeconds(3));
    return Results.Accepted(value: new { id });
});

// Job that fails twice, then succeeds on the third attempt.
app.MapPost("/flaky", (IBackgroundJobClient jobs) =>
    Results.Accepted(value: new { id = jobs.Enqueue<IReportService>(s => s.FlakyAsync()) }));

// Recurring job, registered once at startup. AddOrUpdate is idempotent.
var recurring = app.Services.GetRequiredService<IRecurringJobManager>();
recurring.AddOrUpdate<IReportService>(
    "nightly-cleanup",
    s => s.CleanupAsync(),
    Cron.Daily(2),
    new RecurringJobOptions { TimeZone = TimeZoneInfo.FindSystemTimeZoneById("Asia/Hong_Kong") });

if (args.Contains("--trigger-recurring"))
    recurring.Trigger("nightly-cleanup");

app.Run();
```

`SetDataCompatibilityLevel`、`UseSimpleAssemblyNameTypeSerializer` 及 `UseRecommendedSerializerSettings`
是 Hangfire 文件為**全新**安裝提供的設定。如果是升級現有安裝，請改為按照升級指南操作，因為這些設定會改變
已儲存工作的格式。

## 工作服務

```csharp title="ReportService.cs"
using Hangfire;

public sealed class RequestTag
{
    public string Id { get; } = Guid.NewGuid().ToString("N")[..6];
}

// Filter attributes go on the interface: Hangfire reads them from the type
// in the job expression (IReportService), not from the implementation.
public interface IReportService
{
    [Queue("critical")]
    Task BuildAsync(int reportId, CancellationToken ct);
    Task EmailAsync(int reportId);
    Task RemindAsync(string user);

    [AutomaticRetry(Attempts = 3, DelaysInSeconds = [1, 2, 3])]
    Task FlakyAsync();

    [DisableConcurrentExecution(timeoutInSeconds: 60)]
    Task CleanupAsync();
}

public sealed class ReportService(RequestTag tag, ILogger<ReportService> log) : IReportService
{
    private static int _flakyCalls;

    public async Task BuildAsync(int reportId, CancellationToken ct)
    {
        log.LogInformation("Build report {Id} (scope {Tag})", reportId, tag.Id);
        await Task.Delay(500, ct); // ct is Hangfire's shutdown/delete token
    }

    public Task EmailAsync(int reportId)
    {
        log.LogInformation("Email report {Id} (scope {Tag})", reportId, tag.Id);
        return Task.CompletedTask;
    }

    public Task RemindAsync(string user)
    {
        log.LogInformation("Remind {User} at {Time:HH:mm:ss}", user, DateTime.Now);
        return Task.CompletedTask;
    }

    public Task FlakyAsync()
    {
        var call = Interlocked.Increment(ref _flakyCalls);
        log.LogInformation("Flaky attempt {Call}", call);
        if (call < 3) throw new InvalidOperationException($"Transient failure {call}");
        return Task.CompletedTask;
    }

    public Task CleanupAsync()
    {
        log.LogInformation("Cleanup ran (scope {Tag})", tag.Id);
        return Task.CompletedTask;
    }
}
```

## 執行

```bash
dotnet run --urls http://localhost:5199 -- --trigger-recurring
```

在另一個終端機執行：

```bash
curl -X POST http://localhost:5199/reports/42
curl -X POST http://localhost:5199/reminders/alice
curl -X POST http://localhost:5199/flaky
```

```powershell
# Windows PowerShell
Invoke-RestMethod -Method Post http://localhost:5199/reports/42
Invoke-RestMethod -Method Post http://localhost:5199/reminders/alice
Invoke-RestMethod -Method Post http://localhost:5199/flaky
```

每個呼叫都會傳回 `202 Accepted` 及工作 ID，例如 `{"build":"2","mail":"3"}`。應用程式日誌隨後會顯示工作執行情況。
以下內容經節錄，並合併自多次測試執行，因此工作 ID 與上述回應並不對應：

```text
Starting Hangfire Server using job storage: 'In-Memory Storage'
    Worker count: 2
    Listening queues: 'critical', 'default'
Cleanup ran (scope 4a5538)
Build report 42 (scope 039a77)
Email report 42 (scope 932053)
Remind alice at 10:02:30
Flaky attempt 1
Failed to process the job '3': an exception occurred. Retry attempt 1 of 3 will be performed in 00:00:01.
Flaky attempt 2
Failed to process the job '3': an exception occurred. Retry attempt 2 of 3 will be performed in 00:00:02.
Flaky attempt 3
```

開啟 `http://localhost:5199/hangfire`，可以看到 **Jobs**、**Retries**、**Recurring Jobs** 及 **Servers** 頁面。
建置工作的詳細資料頁顯示它在 `critical` 佇列執行，而 Recurring Jobs 頁面則列出 `nightly-cleanup` 及其時區。

## 逐一說明各類工作

### 即發即忘

```csharp
var jobId = jobs.Enqueue<IReportService>(s => s.BuildAsync(42, CancellationToken.None));
```

呼叫會立即傳回工作 ID，工作則在有空閒 worker 時執行。適合把耗時的工作（產生 PDF、發送電郵、呼叫第三方服務）
移出 HTTP 請求。

### 延遲

```csharp
jobs.Schedule<IReportService>(s => s.RemindAsync("alice"), TimeSpan.FromMinutes(30));
jobs.Schedule<IReportService>(s => s.RemindAsync("alice"), DateTimeOffset.UtcNow.AddDays(1));
```

伺服器每隔 `SchedulePollingInterval`（預設 15 秒）檢查一次已排程的工作，並把到期的工作移到所屬佇列。
本範例把它調低至 1 秒，只是為了讓提醒盡快出現。

### 接續

```csharp
var build = jobs.Enqueue<IReportService>(s => s.BuildAsync(42, CancellationToken.None));
jobs.ContinueJobWith<IReportService>(build, s => s.EmailAsync(42));
```

電郵工作會停留在 **Awaiting** 狀態，直至建置工作成功為止。如果建置工作最終失敗或被刪除，電郵工作預設不會執行。

### 週期性

```csharp
recurring.AddOrUpdate<IReportService>("nightly-cleanup", s => s.CleanupAsync(), Cron.Daily(2),
    new RecurringJobOptions { TimeZone = TimeZoneInfo.FindSystemTimeZoneById("Asia/Hong_Kong") });

recurring.Trigger("nightly-cleanup");          // run now, keep the schedule
recurring.RemoveIfExists("nightly-cleanup");   // stop it
```

- ID 就是鍵值。以相同 ID 再次呼叫 `AddOrUpdate` 會更新該工作，而不會新增第二個，因此每次啟動時呼叫亦是安全的。
- `Cron.*` 無法表達的排程，可使用完整的 CRON 字串，例如 `"*/15 * * * *"`。
- 沒有設定 `TimeZone` 時，排程以 UTC 計算。此時 `Cron.Daily(2)` 即香港時間 10:00。
- 靜態的 `RecurringJob.AddOrUpdate("id", ...)` 作用相同。注入的 `IRecurringJobManager` 則較易測試。

## 測試期間發現的陷阱

### 1. 實作類別上的屬性會被忽略

首次執行時，`[AutomaticRetry(Attempts = 3, DelaysInSeconds = [1, 2, 3])]` 放在 `ReportService.FlakyAsync` 上。
日誌顯示的卻是 Hangfire 的預設值：

```text
Retry attempt 1 of 10 will be performed in 00:00:25.
```

工作是以 `Enqueue<IReportService>(...)` 建立的，所以 Hangfire 儲存及檢查的是**介面**方法。把屬性移到
`IReportService.FlakyAsync` 後，日誌變為 `Retry attempt 1 of 3 ... in 00:00:01`。`[Queue]` 及
`[DisableConcurrentExecution]` 亦是如此。請把篩選器屬性放在傳給 `Enqueue<T>` 的型別上。

### 2. 重試預設開啟，因此工作必須可以安全重複執行

`AutomaticRetry` 是全域篩選器，預設嘗試 **10 次**。工作亦可能因部署或當機而中途中斷，之後再次執行。
撰寫工作時，要確保第二次執行不會造成損害，例如發送電郵前先檢查是否「已發送」，或使用冪等鍵（idempotency key）。
絕不能重複執行的工作，請設定 `[AutomaticRetry(Attempts = 0)]`。

### 3. 引數在加入佇列時序列化

Hangfire 以 JSON 儲存方法及其引數的**值**。因此：

- 傳入 ID，而非實體。`BuildAsync(42)` 是正確做法。傳入 `Report` 物件會儲存一份快照，工作執行時資料可能已經過時，
  而且工作記錄會變得很大。
- 運算式在加入佇列時求值。`Enqueue(() => Send(DateTime.Now))` 儲存的是當下的時間，而非工作執行的時間。
- 方法必須是 public，而且工作執行時，工作型別必須仍然存在且簽章不變。重新命名工作方法會令儲存體內現有的工作失效。
  請先部署新方法，待佇列清空後才移除舊方法。

### 4. 每個工作都有獨立的 DI 範圍

使用 `Hangfire.AspNetCore` 時，工作啟動器（job activator）會為每個工作建立新的 DI 範圍，並在工作完成後釋放。
日誌中建置工作及電郵工作的 scope ID 不同（`039a77`、`932053`），因此可以安全地把 scoped 的 `DbContext`
注入工作類別。工作內沒有 `HttpContext`，請求中需要的資料（使用者 ID、租戶 ID）應以引數傳入。關於 scoped 服務
為何不能被 singleton 捕獲，請參閱 [.NET 服務生命週期](./service-lifetimes.md)。

### 5. 傳入 `CancellationToken.None`

當工作方法有 `CancellationToken` 參數時，加入佇列時請傳入 `CancellationToken.None`。Hangfire 會在執行時把它
替換為一個在伺服器關閉或工作被刪除時觸發的權杖。請把該權杖繼續傳給 `Task.Delay`、EF Core 及 `HttpClient`
呼叫，令關閉過程更快完成。

### 6. 加入篩選器前，控制台只限本機存取

`/hangfire` 預設只回應來自 localhost 的請求。在伺服器上，其他人一律會被拒絕：匿名使用者收到 401，已登入使用者
收到 403。不要以篩選器直接傳回 `true` 來「修正」這個問題，因為控制台會顯示工作引數，亦可以刪除或重新執行工作。
請只限管理員角色存取：

```csharp title="AdminOnlyDashboardFilter.cs"
using Hangfire.Dashboard;

public sealed class AdminOnlyDashboardFilter : IDashboardAuthorizationFilter
{
    public bool Authorize(DashboardContext context)
    {
        var http = context.GetHttpContext();
        return http.User.Identity?.IsAuthenticated == true && http.User.IsInRole("Admin");
    }
}
```

```csharp title="Program.cs (excerpt)"
// Needs builder.Services.AddAuthentication(...) with your scheme and AddAuthorization().
app.UseAuthentication();
app.UseAuthorization();
app.MapHangfireDashboard("/hangfire", new DashboardOptions
{
    Authorization = [new AdminOnlyDashboardFilter()],
    IsReadOnlyFunc = ctx => !ctx.GetHttpContext().User.IsInRole("Admin"),
});
```

`Authorization` 內所有篩選器都必須傳回 `true` 才可存取。`IsReadOnlyFunc` 會為非管理員使用者隱藏刪除及重新排入佇列的按鈕。

### 7. 記憶體儲存體只適用於本機執行

`Hangfire.InMemory` 把工作存放在程序記憶體內。重新啟動會遺失所有已排入佇列、已排程及週期性的工作，而且兩個
應用程式執行個體之間不會共用工作。任何共用環境都應使用 SQL Server、PostgreSQL 或 Redis。使用
`UseSqlServerStorage` 時，Hangfire 會在首次啟動時於 `HangFire` 結構描述（schema）內建立資料表，因此應用程式的
資料庫登入帳戶需要建立資料表的權限（或預先執行安裝指令碼）。本範例的 SQL Server 分支已通過編譯，但未曾連接真實
資料庫執行。

### 8. 週期性工作需要伺服器持續運作

週期性工作只會在當時有 Hangfire 伺服器運作時觸發。如果伺服器位於由 IIS 託管的 Web 應用程式內，IIS 可能在閒置時
停止應用程式集區，凌晨 02:00 的工作便永遠不會執行。請讓應用程式保持運作，或把伺服器放在獨立的 worker 服務。

## 正式環境檢查清單

- [ ] 使用持久儲存體（SQL Server、PostgreSQL 或 Redis），而非記憶體儲存體。
- [ ] 控制台需經驗證，並設有只限管理員的篩選器。
- [ ] 工作具冪等性，並以 ID 而非物件作為引數。
- [ ] 篩選器屬性放在 `Enqueue<T>` 所用的介面上。
- [ ] `Newtonsoft.Json` 固定為已修補的版本。
- [ ] 長時間執行的工作接受 `CancellationToken`。
- [ ] 週期性工作已設定時區，並有持續運作的伺服器。
- [ ] 為 **Failed** 工作數量設定日誌及警示。
- [ ] 工作的 span 加入請求的追蹤，詳見 [以 OpenTelemetry 實現 APM](./apm-opentelemetry.md)。

## 參考資料

- [Hangfire: Integration with ASP.NET Core](https://docs.hangfire.io/en/latest/getting-started/aspnet-core-applications.html)
- [Hangfire: Using Dashboard (authorization, read-only view)](https://docs.hangfire.io/en/latest/configuration/using-dashboard.html)
- [Hangfire: Dealing with Exceptions (AutomaticRetry, 10 attempts)](https://docs.hangfire.io/en/latest/background-processing/dealing-with-exceptions.html)
- [Hangfire: Performing Recurrent Tasks](https://docs.hangfire.io/en/latest/background-methods/performing-recurrent-tasks.html)
- [Hangfire: Using Cancellation Tokens](https://docs.hangfire.io/en/latest/background-methods/using-cancellation-tokens.html)
- [Hangfire: Best Practices (small arguments, reentrant methods)](https://docs.hangfire.io/en/latest/best-practices.html)
- [Hangfire: Passing Dependencies](https://docs.hangfire.io/en/latest/background-methods/passing-dependencies.html)
- [NuGet: Hangfire.InMemory](https://www.nuget.org/packages/Hangfire.InMemory)
- [GitHub Advisory GHSA-5crp-9r3c-p9vr (Newtonsoft.Json before 13.0.1)](https://github.com/advisories/GHSA-5crp-9r3c-p9vr)
