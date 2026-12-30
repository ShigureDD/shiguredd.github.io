---
sidebar_position: 4
description: A runnable Hangfire 1.8 example on ASP.NET Core and .NET 10 covering fire-and-forget, delayed, continuation and recurring jobs, retries, queues, DI scopes, dashboard security and the gotchas found while testing it.
author: ShigureDD
tags:
  - .net
  - ASP.NET Core
  - C#
  - Hangfire
keywords:
  - hangfire example
  - hangfire asp.net core
  - hangfire recurring job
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

# Hangfire Background Jobs in ASP.NET Core

[Hangfire](https://www.hangfire.io/) runs background jobs in a .NET app and stores them in a
database, so they survive restarts and retry on failure. You call a method, Hangfire serializes
the call (type, method and arguments) to storage, and a server inside your app picks it up and
runs it.

| Job type | API | Runs |
| --- | --- | --- |
| Fire-and-forget | `Enqueue` | once, as soon as a worker is free |
| Delayed | `Schedule` | once, after a delay or at a time |
| Continuation | `ContinueJobWith` | once, after a parent job succeeds |
| Recurring | `RecurringJob.AddOrUpdate` | on a CRON schedule |

This page builds one small app that uses all four, then lists the traps. Everything below was run
on 2026/12/30 with **Hangfire 1.8.25**, **Hangfire.InMemory 1.0.0** and the **.NET 10** SDK. The
log lines are copied from that run.

## How it works

```mermaid
flowchart LR
  API["ASP.NET Core endpoint"] -->|"Enqueue / Schedule"| Client["IBackgroundJobClient"]
  Client -->|"serialized job"| Storage[("Job storage: SQL Server, Redis, in-memory")]
  Server["Hangfire server (IHostedService)"] -->|"fetch + lock"| Storage
  Server --> Worker["Worker: new DI scope, call method"]
  Dashboard["/hangfire dashboard"] --> Storage
```

- The **client** only writes to storage. Any app with the same storage can create jobs.
- The **server** polls storage, takes a job and runs it on a worker thread. You can run the server
  in the web app (as here) or in a separate worker service.
- The **dashboard** reads the same storage to show, retry or delete jobs.

### When to pick Hangfire

| Need | Use |
| --- | --- |
| Jobs must survive restarts, retry, and be visible to ops | Hangfire |
| A simple loop or timer inside one process | `BackgroundService` |
| Cross-service messaging at high volume | A message broker (SQS, Service Bus, RabbitMQ) |

For time-only tasks, compare Hangfire with cron, Kubernetes CronJob and cloud schedulers in
[Hangfire or a Cron Job?](./hangfire-vs-cron.md).

## Create the project

```bash
dotnet new web -n HangfireDemo
cd HangfireDemo
dotnet add package Hangfire.AspNetCore --version 1.8.25
dotnet add package Hangfire.InMemory --version 1.0.0
dotnet add package Hangfire.SqlServer --version 1.8.25
dotnet add package Newtonsoft.Json --version 13.0.4
```

:::warning Pin Newtonsoft.Json
Hangfire.Core 1.8.25 depends on `Newtonsoft.Json` 11.0.1 or later, so NuGet resolves 11.0.1. On
.NET 10 the build then prints `warning NU1903` for
[GHSA-5crp-9r3c-p9vr](https://github.com/advisories/GHSA-5crp-9r3c-p9vr), a High severity issue
fixed in 13.0.1. Add a direct reference to a patched version, as above, and the warning goes away.
:::

## Program.cs

`Hangfire.InMemory` is used when there is no connection string, so the demo runs with no database.
Set `ConnectionStrings:Hangfire` to switch to SQL Server.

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

`SetDataCompatibilityLevel`, `UseSimpleAssemblyNameTypeSerializer` and
`UseRecommendedSerializerSettings` are the settings the Hangfire docs give for **new**
installations. If you upgrade an existing install, follow the upgrade guide instead, because they
change the stored job format.

## The job service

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

## Run it

```bash
dotnet run --urls http://localhost:5199 -- --trigger-recurring
```

In a second terminal:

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

Each call returns `202 Accepted` with the job IDs, for example `{"build":"2","mail":"3"}`. The app
log then shows the jobs running. The lines below are trimmed and combined from the test runs, so
the job IDs do not line up with the response above:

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

Open `http://localhost:5199/hangfire` to see the **Jobs**, **Retries**, **Recurring Jobs** and
**Servers** pages. The details page of the build job shows it ran on the `critical` queue, and the
Recurring Jobs page lists `nightly-cleanup` with its time zone.

## The job types, one by one

### Fire-and-forget

```csharp
var jobId = jobs.Enqueue<IReportService>(s => s.BuildAsync(42, CancellationToken.None));
```

Returns at once with a job ID. The job runs when a worker is free. Use it to move slow work (PDFs,
emails, third-party calls) out of the HTTP request.

### Delayed

```csharp
jobs.Schedule<IReportService>(s => s.RemindAsync("alice"), TimeSpan.FromMinutes(30));
jobs.Schedule<IReportService>(s => s.RemindAsync("alice"), DateTimeOffset.UtcNow.AddDays(1));
```

The server checks scheduled jobs every `SchedulePollingInterval` (15 seconds by default) and moves
due ones to their queue. The demo lowers it to 1 second only so the reminder shows up fast.

### Continuation

```csharp
var build = jobs.Enqueue<IReportService>(s => s.BuildAsync(42, CancellationToken.None));
jobs.ContinueJobWith<IReportService>(build, s => s.EmailAsync(42));
```

The email job waits in the **Awaiting** state until the build job succeeds. If the build job ends
up failed or deleted, the email job does not run by default.

### Recurring

```csharp
recurring.AddOrUpdate<IReportService>("nightly-cleanup", s => s.CleanupAsync(), Cron.Daily(2),
    new RecurringJobOptions { TimeZone = TimeZoneInfo.FindSystemTimeZoneById("Asia/Hong_Kong") });

recurring.Trigger("nightly-cleanup");          // run now, keep the schedule
recurring.RemoveIfExists("nightly-cleanup");   // stop it
```

- The ID is the key. Calling `AddOrUpdate` again with the same ID updates the job instead of adding
  a second one, so it is safe to call on every startup.
- Use a full CRON string for anything `Cron.*` cannot express, for example `"*/15 * * * *"`.
- Without `TimeZone` the schedule is UTC. `Cron.Daily(2)` then means 10:00 in Hong Kong.
- The static `RecurringJob.AddOrUpdate("id", ...)` does the same thing. The injected
  `IRecurringJobManager` is easier to test.

## Gotchas found while testing

### 1. Attributes on the implementation are ignored

The first run had `[AutomaticRetry(Attempts = 3, DelaysInSeconds = [1, 2, 3])]` on
`ReportService.FlakyAsync`. The log showed Hangfire's defaults instead:

```text
Retry attempt 1 of 10 will be performed in 00:00:25.
```

The job was created as `Enqueue<IReportService>(...)`, so Hangfire stored and inspected the
**interface** method. Moving the attribute to `IReportService.FlakyAsync` gave
`Retry attempt 1 of 3 ... in 00:00:01`. The same applies to `[Queue]` and
`[DisableConcurrentExecution]`. Put filter attributes on the type you pass to `Enqueue<T>`.

### 2. Retries are on by default, so jobs must be safe to repeat

`AutomaticRetry` is a global filter with **10 attempts** by default. A job can also be cut off
halfway by a deploy or crash and then run again. Write jobs so a second run does no harm: check
"already sent" before sending an email, or use an idempotency key. Set
`[AutomaticRetry(Attempts = 0)]` on jobs that must never repeat.

### 3. Arguments are serialized when you enqueue

Hangfire stores the method and the **values** of its arguments as JSON. So:

- Pass IDs, not entities. `BuildAsync(42)` is good. Passing a `Report` object stores a snapshot
  that may be stale when the job runs, and makes the job record large.
- Expressions are evaluated at enqueue time. `Enqueue(() => Send(DateTime.Now))` stores the current
  time, not the time the job runs.
- The method must be public, and the job type must still exist with the same signature when the
  job runs. Renaming a job method breaks jobs already in storage. Deploy the new method first and
  remove the old one after the queue drains.

### 4. Each job gets its own DI scope

With `Hangfire.AspNetCore`, the job activator creates a new DI scope for every job and disposes it
after. In the log the build and email jobs show different scope IDs (`039a77`, `932053`), so a
scoped `DbContext` is safe to inject into a job class. There is no `HttpContext` in a job.
Pass whatever you need from the request (user ID, tenant ID) as arguments. See
[.NET Service Lifetimes](./service-lifetimes.md) for why scoped services must not be captured by
singletons.

### 5. Pass `CancellationToken.None`

When a job method has a `CancellationToken` parameter, enqueue it with `CancellationToken.None`.
Hangfire replaces it at run time with a token that fires when the server shuts down or the job is
deleted. Pass that token on to `Task.Delay`, EF Core and `HttpClient` calls so shutdown is quick.

### 6. The dashboard is local-only until you add a filter

By default `/hangfire` answers only requests from localhost. On a server it denies everyone else,
with 401 for anonymous users and 403 for signed-in users. Do not "fix" that by returning `true`
from a filter: the dashboard shows job arguments and can delete or re-run jobs. Restrict it to an
admin role:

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

All filters in `Authorization` must return `true` for access. `IsReadOnlyFunc` hides the delete
and re-queue buttons for users who are not admins.

### 7. In-memory storage is for local runs only

`Hangfire.InMemory` keeps jobs in process memory. A restart loses every queued, scheduled and
recurring job, and two app instances do not share jobs. Use SQL Server, PostgreSQL or Redis in any
shared environment. With `UseSqlServerStorage`, Hangfire creates its tables in the `HangFire`
schema on first start, so the app's database login needs permission to create them (or run the
install script ahead of time). The SQL Server branch in this demo was compiled but not run against
a real database.

### 8. Recurring jobs need a running server

A recurring job only fires if some Hangfire server is running at that time. If the server lives in
an IIS-hosted web app, IIS can stop the app pool when it is idle, and the 02:00 job never runs.
Keep the app always running, or host the server in a separate worker service.

## Production checklist

- [ ] Durable storage (SQL Server, PostgreSQL or Redis), not in-memory.
- [ ] Dashboard behind authentication with an admin-only filter.
- [ ] Jobs are idempotent and take IDs, not objects.
- [ ] Filter attributes are on the interface used in `Enqueue<T>`.
- [ ] `Newtonsoft.Json` pinned to a patched version.
- [ ] Long jobs accept a `CancellationToken`.
- [ ] Recurring jobs have a time zone and a server that is always running.
- [ ] Logs and alerts on the **Failed** job count.
- [ ] Job spans join the request trace. See [APM with OpenTelemetry](./apm-opentelemetry.md).

## References

- [Hangfire: Integration with ASP.NET Core](https://docs.hangfire.io/en/latest/getting-started/aspnet-core-applications.html)
- [Hangfire: Using Dashboard (authorization, read-only view)](https://docs.hangfire.io/en/latest/configuration/using-dashboard.html)
- [Hangfire: Dealing with Exceptions (AutomaticRetry, 10 attempts)](https://docs.hangfire.io/en/latest/background-processing/dealing-with-exceptions.html)
- [Hangfire: Performing Recurrent Tasks](https://docs.hangfire.io/en/latest/background-methods/performing-recurrent-tasks.html)
- [Hangfire: Using Cancellation Tokens](https://docs.hangfire.io/en/latest/background-methods/using-cancellation-tokens.html)
- [Hangfire: Best Practices (small arguments, reentrant methods)](https://docs.hangfire.io/en/latest/best-practices.html)
- [Hangfire: Passing Dependencies](https://docs.hangfire.io/en/latest/background-methods/passing-dependencies.html)
- [NuGet: Hangfire.InMemory](https://www.nuget.org/packages/Hangfire.InMemory)
- [GitHub Advisory GHSA-5crp-9r3c-p9vr (Newtonsoft.Json before 13.0.1)](https://github.com/advisories/GHSA-5crp-9r3c-p9vr)
