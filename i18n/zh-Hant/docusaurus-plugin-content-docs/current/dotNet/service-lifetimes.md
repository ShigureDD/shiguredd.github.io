---
sidebar_position: 3
description: .NET 相依性注入的服務生命週期（Transient、Scoped、Singleton），附可在 .NET 10 執行的 ASP.NET Core 範例，並說明釋放規則、captive dependency、背景服務，以及如何測試你的容器。
author: ShigureDD
tags:
  - .net
  - dependency injection
  - ASP.NET Core
  - C#
keywords:
  - .net service lifetimes
  - 服務生命週期
  - AddTransient vs AddScoped vs AddSingleton
  - asp.net core dependency injection
  - 相依性注入
  - captive dependency
  - cannot consume scoped service from singleton
  - ValidateScopes ValidateOnBuild
  - IServiceScopeFactory BackgroundService
  - keyed services
  - AddSingleton factory
  - register one service with multiple interfaces
last_update:
  date: 2026/12/27 GMT+8
  author: ShigureDD
---

# .NET 服務生命週期

當你在內建容器（`Microsoft.Extensions.DependencyInjection`）註冊一個服務時，同時也選擇了它的
**生命週期（lifetime）**：一個實例存活多久、由誰共用。生命週期共有三種，各自有對應的註冊方法：

| 生命週期 | 註冊方法 | 每個實例對應 |
| --- | --- | --- |
| Transient（暫時性） | `AddTransient` | 每次解析（resolve）都建立一個 |
| Scoped（範圍） | `AddScoped` | 每個 scope 一個（在 ASP.NET Core 即每個 HTTP 請求） |
| Singleton（單一實例） | `AddSingleton` | 根容器一個（整個應用程式共用） |

選錯生命週期很少會即時報錯。問題通常稍後才出現：資料在使用者之間外洩、同一個 `DbContext`
被兩條執行緒同時使用，或者記憶體只升不降。本頁先用一個可以直接執行的小程式並排展示三種生命週期，
然後逐一講解常見陷阱。

範例以 **.NET 10** 為目標，這是目前的 LTS 版本（2025 年 11 月發佈，支援至 2028 年 11 月）。
.NET 11 已於 2026 年 11 月以 STS 版本推出，而 .NET 8 和 9 已於 2026 年 11 月 10 日終止支援。
除非個別章節另有說明，本頁內容適用於 .NET 8 及之後的版本。

## 摘要

| | Transient | Scoped | Singleton |
| --- | --- | --- | --- |
| 何時建立實例 | 每次被要求時 | 每個 scope 一次 | 第一次被要求時（或由你自行傳入實例） |
| 同一請求內共用？ | 否 | 是 | 是 |
| 跨請求共用？ | 否 | 否 | 是 |
| 由容器釋放（dispose） | 在解析它的 scope 結束時 | 在 scope 結束時 | 根 provider 被釋放時（應用程式關閉） |
| 常見用途 | 輕量、無狀態的服務 | EF Core `DbContext`（`AddDbContext` 預設註冊為 scoped）、unit of work、目前使用者或租戶（tenant）的上下文 | Options 與設定、記憶體快取（`AddMemoryCache` 把 `IMemoryCache` 註冊為 singleton）、`IHttpClientFactory`、`TimeProvider.System` |

官方指引傾向為無狀態服務使用 transient：只有當服務本身持有建立成本高昂、或真正需要全應用程式
共用的狀態時，才使用 singleton。

:::note 其他類型應用程式中的 scope
在 ASP.NET Core 中，框架會為每個請求建立一個 scope。在 Blazor Server 中，scoped 服務的存活期間
等同使用者的 circuit。在主控台應用程式或 worker 中，沒有任何東西會替你建立 scope，你需要自行透過
`IServiceScopeFactory` 建立（參見[背景服務](#background-services)）。
:::

## 可執行的範例

以下程式把**同一個類別**註冊三次，每種生命週期一次，然後在同一個請求中從三個地方讀取實例 ID：
一個 middleware、一個 scoped 服務，以及 endpoint 本身。

建立專案（需要 .NET 10 SDK）：

```bash
dotnet new web -n LifetimesDemo -f net10.0
cd LifetimesDemo
```

加入 `Operations.cs`：

```csharp title="Operations.cs"
namespace LifetimesDemo;

public interface IOperation
{
    string OperationId { get; }
}

// One marker interface per lifetime, so the same class can be registered three times.
public interface IOperationTransient : IOperation;
public interface IOperationScoped : IOperation;
public interface IOperationSingleton : IOperation;

public sealed class Operation(ILogger<Operation> logger)
    : IOperationTransient, IOperationScoped, IOperationSingleton, IDisposable
{
    // A short random ID is enough to tell instances apart.
    public string OperationId { get; } = Guid.NewGuid().ToString("N")[..4];

    public void Dispose() => logger.LogInformation("Disposed operation {Id}", OperationId);
}

public sealed record OperationIds(string Transient, string Scoped, string Singleton);

// A scoped service that depends on all three lifetimes.
public sealed class OperationReporter(
    IOperationTransient transient,
    IOperationScoped scoped,
    IOperationSingleton singleton)
{
    public OperationIds Ids => new(transient.OperationId, scoped.OperationId, singleton.OperationId);
}

// Convention-based middleware is created once for the whole app, so per-request
// (scoped and transient) services go in InvokeAsync, not in the constructor.
public sealed class OperationMiddleware(RequestDelegate next)
{
    public async Task InvokeAsync(
        HttpContext context,
        IOperationTransient transient,
        IOperationScoped scoped,
        IOperationSingleton singleton)
    {
        context.Items[nameof(OperationMiddleware)] =
            new OperationIds(transient.OperationId, scoped.OperationId, singleton.OperationId);

        await next(context);
    }
}
```

取代 `Program.cs`：

```csharp title="Program.cs"
using LifetimesDemo;

var builder = WebApplication.CreateBuilder(args);

builder.Services.AddTransient<IOperationTransient, Operation>();
builder.Services.AddScoped<IOperationScoped, Operation>();
builder.Services.AddSingleton<IOperationSingleton, Operation>();
builder.Services.AddScoped<OperationReporter>();

var app = builder.Build();

app.UseMiddleware<OperationMiddleware>();

app.MapGet("/lifetimes", (
    HttpContext context,
    OperationReporter reporter,
    IOperationTransient transient,
    IOperationScoped scoped,
    IOperationSingleton singleton) => new
{
    Middleware = context.Items[nameof(OperationMiddleware)] as OperationIds,
    Reporter = reporter.Ids,
    Endpoint = new OperationIds(transient.OperationId, scoped.OperationId, singleton.OperationId),
});

app.Run();
```

執行程式，再從第二個終端機呼叫 endpoint 兩次：

```bash
dotnet run --urls http://localhost:5080

# second terminal (curl.exe on Windows PowerShell, where curl is an alias)
curl http://localhost:5080/lifetimes
curl http://localhost:5080/lifetimes

# or, in PowerShell
Invoke-RestMethod http://localhost:5080/lifetimes | ConvertTo-Json
```

某次實際執行的輸出（已排版；你的 ID 會不同）：

```json
// Request 1
{
  "middleware": { "transient": "7d7f", "scoped": "7f5e", "singleton": "96c7" },
  "reporter":   { "transient": "9276", "scoped": "7f5e", "singleton": "96c7" },
  "endpoint":   { "transient": "5703", "scoped": "7f5e", "singleton": "96c7" }
}
// Request 2
{
  "middleware": { "transient": "86c7", "scoped": "ab4c", "singleton": "96c7" },
  "reporter":   { "transient": "99f3", "scoped": "ab4c", "singleton": "96c7" },
  "endpoint":   { "transient": "0b91", "scoped": "ab4c", "singleton": "96c7" }
}
```

從結果可以看到：

- **Transient**：六個不同的 ID。每次解析（middleware、reporter、endpoint）都得到一個新實例。
- **Scoped**：每個請求一個 ID（先是 `7f5e`，然後是 `ab4c`），由該請求內的所有東西共用。
- **Singleton**：兩個請求中到處都是 `96c7`。

主控台日誌顯示每個請求結束時的釋放情況。請求 1 結束後，容器釋放了它為該請求建立的三個 transient
實例和一個 scoped 實例：

```text
info: LifetimesDemo.Operation[0]
      Disposed operation 5703
info: LifetimesDemo.Operation[0]
      Disposed operation 9276
info: LifetimesDemo.Operation[0]
      Disposed operation 7f5e
info: LifetimesDemo.Operation[0]
      Disposed operation 7d7f
```

Singleton `96c7` 不會在請求結束後被釋放。它會在根 provider 被釋放時才釋放，也就是正常關閉應用程式
（Ctrl+C）的時候。

```mermaid
flowchart TB
  root["根 provider（與應用程式同壽）"]
  single["Singleton 96c7"]
  root --> single

  subgraph req1["請求 1 的 scope"]
    s1["Scoped 7f5e"]
    t1["Transient 7d7f, 9276, 5703"]
  end

  subgraph req2["請求 2 的 scope"]
    s2["Scoped ab4c"]
    t2["Transient 86c7, 99f3, 0b91"]
  end

  root -->|建立| req1
  root -->|建立| req2
  req1 -.->|共用| single
  req2 -.->|共用| single
```

## 釋放（Disposal）

容器會釋放它自己建立的物件：對 `IDisposable` 呼叫 `Dispose`，對 `IAsyncDisposable` 呼叫
`DisposeAsync`：

- **Transient 和 scoped** 服務會在解析它們的 scope 被釋放時一併釋放。在 ASP.NET Core 中就是請求結束時。
- 由容器建立的 **singleton** 會在根 provider 被釋放時釋放，通常是應用程式關閉時。
- **你自行建立**並以 `AddSingleton(new Foo())` 或 `AddSingleton<IFoo>(new Foo())` 註冊的實例，
  容器**不會**釋放。它們由你負責。
- 不要自行釋放從容器解析出來的服務，交給容器處理。

:::warning 從根 provider 解析可釋放的 transient
容器會保留它建立的每一個可釋放（disposable）transient 的參考，以便稍後釋放。如果你從**根** provider
解析這類服務（例如 `app.Services.GetRequiredService<T>()`，或在 singleton 內部解析），這個參考會一直
保留到應用程式關閉。在迴圈中這樣做就會造成記憶體洩漏。請從 scope 解析可釋放的 transient，或改用
factory 並自行釋放物件。
:::

## Factory 與實例註冊 {#factory-and-instance-registrations}

每個 `Add{Lifetime}` 方法都有型別形式與 factory 形式，而 `AddSingleton` 另外可以接收一個實例。
三者的差別在於由誰建立物件、由誰釋放物件：

| 形式 | 範例 | 由容器釋放 | 建構函式引數 |
| --- | --- | --- | --- |
| 型別 | `AddSingleton<IClock, SystemClock>()` | 是 | 由容器解析 |
| Factory | `AddSingleton<IClock>(sp => new FixedClock(start))` | 是 | 可傳入任何值 |
| 實例 | `AddSingleton<IClock>(new FixedClock(start))` | 否 | 可傳入任何值 |

Scoped 與 transient 服務沒有實例形式。

Factory 的執行次數等於該生命週期建立實例的次數：singleton 執行一次，scoped 服務每個 scope 執行
一次，transient 則每次解析都執行。容器只會在單一執行緒上呼叫 singleton 的 factory 一次，因此它不必
是執行緒安全的。Transient 的 factory 可能同時執行，因此必須是執行緒安全的。

Factory 應保持快速且同步。在 factory 內對非同步方法呼叫 `.Result` 可能導致死結（deadlock）。
請先同步解析服務，之後再於方法中執行非同步工作。

### 多個介面共用同一個實例 {#one-instance-behind-several-interfaces}

每一筆註冊都有各自的實例。因此，以兩個介面註冊同一個類別，會得到**兩個 singleton**：

```csharp
builder.Services.AddSingleton<IPriceReader, PriceCache>();
builder.Services.AddSingleton<IPriceWriter, PriceCache>();
// IPriceReader and IPriceWriter resolve two different PriceCache objects.
// A price written through IPriceWriter is never seen through IPriceReader.
```

正確做法是只註冊該類別一次，再以 factory 將每個介面轉交（forward）給它：

```csharp
builder.Services.AddSingleton<PriceCache>();
builder.Services.AddSingleton<IPriceReader>(sp => sp.GetRequiredService<PriceCache>());
builder.Services.AddSingleton<IPriceWriter>(sp => sp.GetRequiredService<PriceCache>());
```

同樣的模式也適用於 scoped 服務，每個 scope 會共用一個實例。每一筆轉交註冊的生命週期都應與被轉交的
類別相同。Singleton 轉交至 scoped 註冊即屬 captive dependency（見下一節）。

以下為在 .NET 10.0.14 主控台應用程式中的實測結果。程式印出各實例的 ID，然後釋放 provider：

```text
two registrations: reader=ctor-a697 writer=ctor-956d
forwarded: reader=ctor-d85a writer=ctor-d85a concrete=ctor-d85a
  Disposed ctor-d85a
  Disposed ctor-d85a
  Disposed ctor-d85a
```

:::warning 每一筆註冊各呼叫一次 Dispose
容器會追蹤每一筆註冊所傳回的物件。使用轉交時，同一個物件由三筆註冊傳回，上面的執行結果顯示
`Dispose` 被呼叫了三次。請依照 .NET 釋放指引的建議，讓 `Dispose` 具備冪等性（idempotent）。
:::

## Captive dependency（被俘的相依性）

*Captive dependency* 指存活期較長的服務持有存活期較短的服務。典型例子是一個 singleton 在建構函式中
接收 scoped 的 `DbContext`：

```csharp
builder.Services.AddDbContext<AppDbContext>(o => o.UseSqlServer(connectionString)); // scoped
builder.Services.AddSingleton<ProductCache>();                                       // singleton

// Bad: the singleton is built once, so it keeps the first DbContext forever.
public sealed class ProductCache(AppDbContext db)
{
    public Task<List<Product>> GetAllAsync() => db.Products.ToListAsync();
}
```

這個唯一的 `DbContext` 現在被所有執行緒上的所有請求共用。`DbContext` 並非執行緒安全，它的 change
tracker 會不斷增長，而且直到應用程式停止前都不會被釋放。

**Scope 驗證可以抓到這個問題。** 當應用程式在 `Development` 環境執行時，host builder
（`WebApplication.CreateBuilder` 與 `Host.CreateApplicationBuilder`）會同時啟用 `ValidateScopes` 和
`ValidateOnBuild`。有了 `ValidateOnBuild`，錯誤會在 `builder.Build()` 時出現，也就是在應用程式接收任何
流量之前。錯誤訊息大致如下：

```text
System.AggregateException: Some services are not able to be constructed
(Error while validating the service descriptor 'ServiceType: ProductCache Lifetime: Singleton
ImplementationType: ProductCache': Cannot consume scoped service 'AppDbContext' from singleton
'ProductCache'.)
```

如果只啟用 `ValidateScopes`，則會改為在第一次解析該 singleton 時拋出
`InvalidOperationException: Cannot consume scoped service ... from singleton ...`。

:::danger Production 環境不會檢查
在 `Development` 以外的環境，兩項檢查都是關閉的。同一段程式碼在 `Production` 中會毫無錯誤地啟動，
然後默默地共用同一個 `DbContext`。上線前請先在 `Development` 環境執行應用程式（或執行[下方的測試](#test-your-container)）。
:::

兩種修正方法：

1. **把使用者改為 scoped**（最簡單，通常也是正確做法）：`builder.Services.AddScoped<ProductCache>();`
2. **保留 singleton，並以 `IServiceScopeFactory` 為每個工作單位建立 scope**：

```csharp
public sealed class ProductCache(IServiceScopeFactory scopeFactory)
{
    public async Task<List<Product>> GetAllAsync()
    {
        await using var scope = scopeFactory.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        return await db.Products.AsNoTracking().ToListAsync();
    } // the scope, and the DbContext with it, is disposed here
}
```

反方向的相依則沒有問題：scoped 或 transient 服務可以接收 singleton，scoped 服務也可以接收其他
scoped 或 transient 服務。

## 背景服務 {#background-services}

Hosted service（`AddHostedService<T>()`，包括所有 `BackgroundService`）會註冊為 **singleton**，而且不會
為它們建立 scope。所以它們不能在建構函式中接收 `DbContext`。請注入 `IServiceScopeFactory`，並為每一件
工作建立一個 scope：

```csharp
public sealed class OutboxWorker(
    IServiceScopeFactory scopeFactory,
    ILogger<OutboxWorker> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(30));

        while (await timer.WaitForNextTickAsync(stoppingToken))
        {
            // A new scope per iteration: a fresh DbContext, disposed at the end of the loop body.
            await using var scope = scopeFactory.CreateAsyncScope();
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();

            var pending = await db.OutboxMessages
                .Where(m => m.SentAt == null)
                .Take(100)
                .ToListAsync(stoppingToken);

            // ... publish the messages and set SentAt ...

            await db.SaveChangesAsync(stoppingToken);
            logger.LogInformation("Published {Count} outbox messages", pending.Count);
        }
    }
}

// Program.cs
builder.Services.AddDbContext<AppDbContext>(o => o.UseSqlServer(connectionString));
builder.Services.AddHostedService<OutboxWorker>();
```

請搭配 `await using` 使用 `CreateAsyncScope()`，這樣只實作 `IAsyncDisposable` 的服務也能被正確釋放。

## 其他陷阱

**從根 provider 解析 scoped 服務。** 從根解析出來的 scoped 服務直到關閉前都不會被釋放，實際上等於變成
singleton。常見的發生位置是啟動程式碼：

```csharp
var app = builder.Build();

// Bad: resolves a scoped DbContext from the root provider.
// In Development: "Cannot resolve scoped service 'AppDbContext' from root provider."
// app.Services.GetRequiredService<AppDbContext>().Database.Migrate();

// Good: create a scope for startup work.
using (var scope = app.Services.CreateScope())
{
    scope.ServiceProvider.GetRequiredService<AppDbContext>().Database.Migrate();
}
```

**Middleware。** 以慣例（convention-based）撰寫的 middleware 在整個應用程式中只會建構一次。請把 scoped
服務放在 `InvokeAsync` 的參數，而不是建構函式，就像上面的 `OperationMiddleware` 一樣。

**`HttpClient`。** `AddHttpClient` 把 `IHttpClientFactory` 註冊為 singleton，但 **typed client 是註冊為
transient**。把 typed client 注入 singleton 會綁住一個 `HttpClient` 及其 handler，導致它無法感知 DNS
變更。在 singleton 中，請注入 `IHttpClientFactory` 並在需要時建立 client，或者為 `SocketsHttpHandler`
設定 `PooledConnectionLifetime`。Factory 預設的 handler 生命週期是兩分鐘。

**`DbContext` 並非執行緒安全。** EF Core 不支援在同一個 `DbContext` 實例上執行平行操作。在一般請求中，
scoped context 是安全的，因為每個請求都有自己的 context。如果你平行執行工作（`Task.WhenAll`、
`Parallel.ForEachAsync`），請透過各自的 scope 或 `IDbContextFactory<T>`（`AddDbContextFactory`）
讓每個工作擁有自己的 context。

**在 singleton 中保存請求狀態。** Singleton 會同時被所有請求共用。切勿把目前使用者、租戶或任何請求專屬
的值存放在 singleton 的欄位中。請把它放進 scoped 服務，並確保 singleton 中任何共用的可變狀態都是執行緒
安全的。

**Keyed service（.NET 8 及之後）。** `AddKeyedTransient`、`AddKeyedScoped` 和 `AddKeyedSingleton`
可以用不同的 key 為同一個介面註冊多個實作。Key 只負責挑選註冊項目，本頁的生命週期規則仍然適用。

```csharp
builder.Services.AddKeyedSingleton<IPriceCache, MemoryPriceCache>("memory");
builder.Services.AddKeyedScoped<IPaymentGateway, CardGateway>("card");

app.MapPost("/pay", ([FromKeyedServices("card")] IPaymentGateway gateway) => gateway.ChargeAsync());
```

從 .NET 10 開始，以 `KeyedService.AnyKey` 呼叫 `GetKeyedService`（單數）會拋出
`InvalidOperationException`；如要列出 keyed 註冊項目，請使用 `GetKeyedServices`。

**`TryAdd*`。** 對同一個介面呼叫兩次 `AddSingleton` 會保留兩筆註冊；注入單一 `IFoo` 時以最後一筆為準，
而 `IEnumerable<IFoo>` 會取回兩者。`TryAddSingleton`（以及 `TryAddScoped`、`TryAddTransient`）只會在該
服務型別尚未有任何註冊時才註冊，這就是函式庫用它來設定可被覆寫的預設值的原因。`TryAddEnumerable`
只有在同一個實作型別已經為該服務註冊過時，才會略過該筆註冊。

## 如何選擇生命週期

```mermaid
flowchart TD
  start["新服務"] --> q1{"持有全應用程式共用的狀態，或建立成本高昂？"}
  q1 -->|是| q2{"執行緒安全，且不含請求專屬狀態？"}
  q2 -->|是| singleton["Singleton"]
  q2 -->|否| fix["改為執行緒安全，或把請求專屬的部分移到 scoped 服務"]
  q1 -->|否| q3{"持有請求專屬狀態，或包裝請求層級的資源（例如 DbContext）？"}
  q3 -->|是| scoped["Scoped"]
  q3 -->|否| transient["Transient"]
```

然後檢查相依關係。Singleton 絕不能相依於 scoped 服務。注入到 singleton 的 transient 只會建立一次，並與
該 singleton 同壽，所以它也必須是執行緒安全的。

## 測試你的容器 {#test-your-container}

Scope 驗證只在 `Development` 環境執行，所以請加入一個單元測試，在兩項檢查都開啟的情況下建立真正的容器。
只要有人加入 captive dependency，測試就會立即失敗。使用 xUnit：

```csharp
[Fact]
public void Container_has_no_captive_dependencies()
{
    var services = new ServiceCollection();
    services.AddShopServices(); // the same extension method Program.cs calls

    // Throws AggregateException if a registration cannot be built
    // or a singleton captures a scoped service.
    using var provider = services.BuildServiceProvider(new ServiceProviderOptions
    {
        ValidateScopes = true,
        ValidateOnBuild = true,
    });
}
```

如果你的註冊都放在 `Program.cs` 與測試共同呼叫的擴充方法（`AddShopServices`）中，效果最好。對於需要
設定值的服務，請先註冊測試用的值。

## 檢查清單

- [ ] 每個服務的生命週期都是刻意選擇的，而不是從其他註冊複製過來。
- [ ] 沒有任何 singleton 在建構函式中接收 scoped 服務（或 `DbContext`）。
- [ ] Singleton 是執行緒安全的，且不持有請求專屬狀態。
- [ ] 背景服務與啟動程式碼會為 scoped 服務建立 scope（`CreateAsyncScope` / `CreateScope`）。
- [ ] Middleware 在 `InvokeAsync` 而非建構函式中接收 scoped 服務。
- [ ] Typed `HttpClient` 沒有被注入到 singleton。
- [ ] 沒有從根 provider 解析可釋放的 transient。
- [ ] 由多個介面共用的類別只註冊一次並以轉交方式提供，且其 `Dispose` 具備冪等性。
- [ ] 有一個單元測試以 `ValidateScopes` 和 `ValidateOnBuild` 建立容器。

相關頁面：[Data Access Layer](/docs/dotNet/dal) 與 [CQRS](/docs/dotNet/cqrs)。

## 參考資料

- [Dependency injection in .NET（Microsoft Learn）](https://learn.microsoft.com/dotnet/core/extensions/dependency-injection/overview)
- [Service lifetimes（Microsoft Learn）](https://learn.microsoft.com/dotnet/core/extensions/dependency-injection/service-lifetimes)
- [Service registration（Microsoft Learn）](https://learn.microsoft.com/dotnet/core/extensions/dependency-injection/service-registration)
- [Dependency injection guidelines（Microsoft Learn）](https://learn.microsoft.com/dotnet/core/extensions/dependency-injection/guidelines)
- [Dependency injection in ASP.NET Core（Microsoft Learn）](https://learn.microsoft.com/aspnet/core/fundamentals/dependency-injection)
- [Write custom ASP.NET Core middleware（Microsoft Learn）](https://learn.microsoft.com/aspnet/core/fundamentals/middleware/write)
- [Background tasks with hosted services in ASP.NET Core（Microsoft Learn）](https://learn.microsoft.com/aspnet/core/fundamentals/host/hosted-services)
- [IHttpClientFactory with .NET（Microsoft Learn）](https://learn.microsoft.com/dotnet/core/extensions/httpclient-factory)
- [DbContext lifetime, configuration, and initialization（EF Core 文件）](https://learn.microsoft.com/ef/core/dbcontext-configuration/)
- [What's new in the .NET 8 runtime：keyed DI services（Microsoft Learn）](https://learn.microsoft.com/dotnet/core/whats-new/dotnet-8/runtime)
- [HostingHostBuilderExtensions.cs：Development 環境下的 ValidateScopes 與 ValidateOnBuild（dotnet/runtime）](https://github.com/dotnet/runtime/blob/main/src/libraries/Microsoft.Extensions.Hosting/src/HostingHostBuilderExtensions.cs)
- [.NET 支援政策（dotnet.microsoft.com）](https://dotnet.microsoft.com/platform/support/policy/dotnet-core)
- [Implement a Dispose method（Microsoft Learn）](https://learn.microsoft.com/dotnet/standard/garbage-collection/implementing-dispose)
- [AddTransient, AddScoped and AddSingleton services differences（Stack Overflow）](https://stackoverflow.com/questions/38138100/addtransient-addscoped-and-addsingleton-services-differences)
