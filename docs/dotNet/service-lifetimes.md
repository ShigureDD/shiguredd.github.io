---
sidebar_position: 3
description: Dependency injection service lifetimes in .NET (Transient, Scoped, Singleton) with a runnable ASP.NET Core example on .NET 10, plus disposal rules, captive dependencies, background services and how to test your container.
author: ShigureDD
tags:
  - .net
  - dependency injection
  - ASP.NET Core
  - C#
keywords:
  - .net service lifetimes
  - AddTransient vs AddScoped vs AddSingleton
  - asp.net core dependency injection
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

# .NET Service Lifetimes

When you register a service with the built-in container (`Microsoft.Extensions.DependencyInjection`),
you also choose its **lifetime**: how long one instance lives and who gets to share it. There are
three lifetimes, each with its own register method:

| Lifetime | Register with | One instance per |
| --- | --- | --- |
| Transient | `AddTransient` | every time it is resolved |
| Scoped | `AddScoped` | scope (in ASP.NET Core, one HTTP request) |
| Singleton | `AddSingleton` | root container (the whole app) |

Getting this wrong rarely fails loudly. It shows up later as data leaking between users, a
`DbContext` used from two threads, or memory that never goes down. This page shows the three
lifetimes side by side in a small app you can run, then covers the traps.

The examples target **.NET 10**, the current LTS release (November 2025, supported until
November 2028). .NET 11 shipped in November 2026 as an STS release, and .NET 8 and 9 reached end of
support on November 10, 2026. Everything here works on .NET 8 and later unless a section says
otherwise.

## Summary

| | Transient | Scoped | Singleton |
| --- | --- | --- | --- |
| Instance created | Every time it is requested | Once per scope | The first time it is requested (or by you, if you pass an instance) |
| Shared within one request? | No | Yes | Yes |
| Shared across requests? | No | No | Yes |
| Disposed by the container | At the end of the scope it was resolved from | At the end of the scope | When the root provider is disposed (app shutdown) |
| Typical uses | Lightweight, stateless services | EF Core `DbContext` (`AddDbContext` registers it as scoped by default), unit of work, current-user or tenant context | Options and configuration, in-memory caches (`AddMemoryCache` registers `IMemoryCache` as a singleton), `IHttpClientFactory`, `TimeProvider.System` |

The official guidelines lean towards transient for stateless services: use a singleton only when
the service has its own state that is expensive to create or genuinely shared by the whole app.

:::note Scope in other app types
In ASP.NET Core the framework creates a scope per request. In Blazor Server a scoped service lives
for the user's circuit. In a console app or a worker nothing creates scopes
for you, so you create them yourself with `IServiceScopeFactory` (see
[Background services](#background-services)).
:::

## Runnable example

The app below registers the **same class** three times, once per lifetime, and then reads the
instance IDs from three places in the same request: a middleware, a scoped service, and the endpoint.

Create the project (needs the .NET 10 SDK):

```bash
dotnet new web -n LifetimesDemo -f net10.0
cd LifetimesDemo
```

Add `Operations.cs`:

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

Replace `Program.cs`:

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

Run it and call the endpoint twice from a second terminal:

```bash
dotnet run --urls http://localhost:5080

# second terminal (curl.exe on Windows PowerShell, where curl is an alias)
curl http://localhost:5080/lifetimes
curl http://localhost:5080/lifetimes

# or, in PowerShell
Invoke-RestMethod http://localhost:5080/lifetimes | ConvertTo-Json
```

Real output from one run (formatted; your IDs will differ):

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

What it shows:

- **Transient**: six different IDs. Every resolution (middleware, reporter, endpoint) got a new instance.
- **Scoped**: one ID per request (`7f5e`, then `ab4c`), shared by everything in that request.
- **Singleton**: `96c7` everywhere, in both requests.

The console log shows disposal at the end of each request. After request 1 the container disposes
the three transients and the one scoped instance it created for that request:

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

The singleton `96c7` is not disposed after a request. It is disposed when the root provider is
disposed, which happens on a graceful shutdown (Ctrl+C).

```mermaid
flowchart TB
  root["Root provider (lives as long as the app)"]
  single["Singleton 96c7"]
  root --> single

  subgraph req1["Request 1 scope"]
    s1["Scoped 7f5e"]
    t1["Transients 7d7f, 9276, 5703"]
  end

  subgraph req2["Request 2 scope"]
    s2["Scoped ab4c"]
    t2["Transients 86c7, 99f3, 0b91"]
  end

  root -->|creates| req1
  root -->|creates| req2
  req1 -.->|shares| single
  req2 -.->|shares| single
```

## Disposal

The container disposes what it creates, calling `Dispose` on `IDisposable` and `DisposeAsync` on
`IAsyncDisposable`:

- **Transient and scoped** services are disposed when the scope they were resolved from is
  disposed. In ASP.NET Core that is the end of the request.
- **Singletons** created by the container are disposed when the root provider is disposed, usually
  at shutdown.
- **Instances you create yourself** and register with `AddSingleton(new Foo())` or
  `AddSingleton<IFoo>(new Foo())` are **not** disposed by the container. You own them.
- Never dispose a service you resolved from the container yourself; let the container do it.

:::warning Disposable transients resolved from the root
The container keeps a reference to every disposable transient it creates so it can dispose it later.
If you resolve one from the **root** provider (for example `app.Services.GetRequiredService<T>()`,
or from inside a singleton), that reference is held until the app shuts down. Do it in a loop and
you have a memory leak. Resolve disposable transients from a scope, or use a factory and dispose
the object yourself.
:::

## Factory and instance registrations

Every `Add{Lifetime}` method has a type form and a factory form, and `AddSingleton` also takes an
instance. They differ in who builds the object and who disposes it:

| Form | Example | Disposed by the container | Constructor arguments |
| --- | --- | --- | --- |
| Type | `AddSingleton<IClock, SystemClock>()` | Yes | Resolved from the container |
| Factory | `AddSingleton<IClock>(sp => new FixedClock(start))` | Yes | Anything you pass |
| Instance | `AddSingleton<IClock>(new FixedClock(start))` | No | Anything you pass |

There is no instance form for scoped or transient services.

The factory runs once per instance the lifetime creates: once for a singleton, once per scope for a
scoped service, and on every resolution for a transient. The container calls a singleton factory
only once, on one thread, so it does not need to be thread-safe. Transient factories can run
concurrently, so they must be.

Keep factories fast and synchronous. Calling `.Result` on an async method inside a factory can
deadlock. Resolve the service synchronously and do the async work in a method afterwards.

### One instance behind several interfaces

Each registration gets its own instance. Registering one class under two interfaces therefore gives
you **two singletons**:

```csharp
builder.Services.AddSingleton<IPriceReader, PriceCache>();
builder.Services.AddSingleton<IPriceWriter, PriceCache>();
// IPriceReader and IPriceWriter resolve two different PriceCache objects.
// A price written through IPriceWriter is never seen through IPriceReader.
```

Register the class once and forward each interface to it with a factory:

```csharp
builder.Services.AddSingleton<PriceCache>();
builder.Services.AddSingleton<IPriceReader>(sp => sp.GetRequiredService<PriceCache>());
builder.Services.AddSingleton<IPriceWriter>(sp => sp.GetRequiredService<PriceCache>());
```

The same pattern works for scoped services and gives one shared instance per scope. Keep every
forwarding registration on the same lifetime as the class it forwards to. A singleton forwarding to a
scoped registration is a captive dependency (next section).

Measured on .NET 10.0.14 in a console app that prints each instance ID, then disposes the provider:

```text
two registrations: reader=ctor-a697 writer=ctor-956d
forwarded: reader=ctor-d85a writer=ctor-d85a concrete=ctor-d85a
  Disposed ctor-d85a
  Disposed ctor-d85a
  Disposed ctor-d85a
```

:::warning Dispose runs once per registration
The container tracks the object each registration returns. With forwarding, one object comes back
from three registrations, and the run above shows `Dispose` called on it three times. Make `Dispose`
idempotent, as the .NET dispose guidance recommends.
:::

## Captive dependencies

A *captive dependency* is a longer-lived service holding on to a shorter-lived one. The classic
case is a singleton that takes a scoped `DbContext` in its constructor:

```csharp
builder.Services.AddDbContext<AppDbContext>(o => o.UseSqlServer(connectionString)); // scoped
builder.Services.AddSingleton<ProductCache>();                                       // singleton

// Bad: the singleton is built once, so it keeps the first DbContext forever.
public sealed class ProductCache(AppDbContext db)
{
    public Task<List<Product>> GetAllAsync() => db.Products.ToListAsync();
}
```

That single `DbContext` is now shared by every request on every thread. `DbContext` is not
thread-safe, its change tracker keeps growing, and it is never disposed until the app stops.

**Scope validation catches it.** When the app runs in the `Development` environment, the host
builder (`WebApplication.CreateBuilder` and `Host.CreateApplicationBuilder`) turns on both
`ValidateScopes` and `ValidateOnBuild`. With `ValidateOnBuild` the error appears at
`builder.Build()`, before the app takes any traffic. The message looks like this:

```text
System.AggregateException: Some services are not able to be constructed
(Error while validating the service descriptor 'ServiceType: ProductCache Lifetime: Singleton
ImplementationType: ProductCache': Cannot consume scoped service 'AppDbContext' from singleton
'ProductCache'.)
```

With only `ValidateScopes`, you get `InvalidOperationException: Cannot consume scoped service ...
from singleton ...` the first time the singleton is resolved instead.

:::danger Production does not check
Both checks are off outside `Development`. The same code starts without errors in `Production`
and silently shares one `DbContext`. Run the app (or the [test below](#test-your-container)) in
`Development` before you ship.
:::

Two ways to fix it:

1. **Make the consumer scoped** (simplest, and usually right): `builder.Services.AddScoped<ProductCache>();`
2. **Keep it a singleton and create a scope per unit of work** with `IServiceScopeFactory`:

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

Depending the other way round is fine: a scoped or transient service may take a singleton, and a
scoped service may take another scoped or transient service.

## Background services

Hosted services (`AddHostedService<T>()`, including every `BackgroundService`) are registered as
**singletons**, and no scope is created for them. So they cannot take a `DbContext` in the
constructor. Inject `IServiceScopeFactory` and create a scope for each piece of work:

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

Use `CreateAsyncScope()` with `await using` so services that implement only `IAsyncDisposable`
are disposed correctly.

## Other gotchas

**Resolving scoped services from the root provider.** A scoped service resolved from the root is
never disposed until shutdown, so it effectively becomes a singleton. A common place this happens is
startup code:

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

**Middleware.** Convention-based middleware is constructed once per app. Put scoped services in
`InvokeAsync` parameters, not the constructor, as `OperationMiddleware` does above.

**`HttpClient`.** `AddHttpClient` registers `IHttpClientFactory` as a singleton, but **typed
clients are registered as transient**. Injecting a typed client into a singleton captures one
`HttpClient` and its handler, so it stops picking up DNS changes. In a singleton, inject
`IHttpClientFactory` and create clients as needed, or configure `SocketsHttpHandler` with
`PooledConnectionLifetime`. The factory's default handler lifetime is two minutes.

**`DbContext` is not thread-safe.** EF Core does not support parallel operations on one
`DbContext` instance. A scoped context is safe in a normal request because each request has its own.
If you run work in parallel (`Task.WhenAll`, `Parallel.ForEachAsync`), give each task its own
context through its own scope or `IDbContextFactory<T>` (`AddDbContextFactory`).

**Request state in singletons.** A singleton is shared by every request at the same time. Never
keep the current user, tenant or a request-specific value in a singleton field. Put it in a scoped
service, and make any shared mutable state in a singleton thread-safe.

**Keyed services (.NET 8 and later).** `AddKeyedTransient`, `AddKeyedScoped` and
`AddKeyedSingleton` register several implementations of one interface under different keys. The
key only picks the registration; the lifetime rules on this page still apply.

```csharp
builder.Services.AddKeyedSingleton<IPriceCache, MemoryPriceCache>("memory");
builder.Services.AddKeyedScoped<IPaymentGateway, CardGateway>("card");

app.MapPost("/pay", ([FromKeyedServices("card")] IPaymentGateway gateway) => gateway.ChargeAsync());
```

Starting in .NET 10, calling `GetKeyedService` (singular) with `KeyedService.AnyKey` throws an
`InvalidOperationException`; use `GetKeyedServices` to list keyed registrations.

**`TryAdd*`.** `AddSingleton` called twice for the same interface keeps both registrations; the
last one wins when you inject a single `IFoo`, and both come back from `IEnumerable<IFoo>`.
`TryAddSingleton` (and `TryAddScoped`, `TryAddTransient`) only registers if the service type has no
registration yet, which is why libraries use it to set defaults you can override.
`TryAddEnumerable` skips a registration only if the same implementation type is already registered
for that service.

## Choosing a lifetime

```mermaid
flowchart TD
  start["New service"] --> q1{"Holds state shared app-wide, or is expensive to create?"}
  q1 -->|Yes| q2{"Thread-safe and free of per-request state?"}
  q2 -->|Yes| singleton["Singleton"]
  q2 -->|No| fix["Make it thread-safe, or move the per-request part into a scoped service"]
  q1 -->|No| q3{"Holds per-request state, or wraps a per-request resource such as DbContext?"}
  q3 -->|Yes| scoped["Scoped"]
  q3 -->|No| transient["Transient"]
```

Then check the dependencies. A singleton must never depend on a scoped service. A transient
injected into a singleton is created once and lives as long as the singleton, so it must be
thread-safe too.

## Test your container

Scope validation only runs in `Development`, so add a unit test that builds the real container with
both checks on. The test fails as soon as anyone adds a captive dependency. With xUnit:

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

This works best if your registrations live in extension methods (`AddShopServices`) that both
`Program.cs` and the test call. For services that need configuration, register test values first.

## Checklist

- [ ] Each service has a lifetime chosen on purpose, not copied from another registration.
- [ ] No singleton takes a scoped service (or a `DbContext`) in its constructor.
- [ ] Singletons are thread-safe and hold no per-request state.
- [ ] Background services and startup code create a scope (`CreateAsyncScope` / `CreateScope`) for scoped services.
- [ ] Middleware takes scoped services in `InvokeAsync`, not the constructor.
- [ ] Typed `HttpClient`s are not injected into singletons.
- [ ] Disposable transients are not resolved from the root provider.
- [ ] A class shared by several interfaces is registered once and forwarded, and its `Dispose` is idempotent.
- [ ] A unit test builds the container with `ValidateScopes` and `ValidateOnBuild`.

Related: [Data Access Layer](/docs/dotNet/dal) and [CQRS](/docs/dotNet/cqrs).

## References

- [Dependency injection in .NET (Microsoft Learn)](https://learn.microsoft.com/dotnet/core/extensions/dependency-injection/overview)
- [Service lifetimes (Microsoft Learn)](https://learn.microsoft.com/dotnet/core/extensions/dependency-injection/service-lifetimes)
- [Service registration (Microsoft Learn)](https://learn.microsoft.com/dotnet/core/extensions/dependency-injection/service-registration)
- [Dependency injection guidelines (Microsoft Learn)](https://learn.microsoft.com/dotnet/core/extensions/dependency-injection/guidelines)
- [Dependency injection in ASP.NET Core (Microsoft Learn)](https://learn.microsoft.com/aspnet/core/fundamentals/dependency-injection)
- [Write custom ASP.NET Core middleware (Microsoft Learn)](https://learn.microsoft.com/aspnet/core/fundamentals/middleware/write)
- [Background tasks with hosted services in ASP.NET Core (Microsoft Learn)](https://learn.microsoft.com/aspnet/core/fundamentals/host/hosted-services)
- [IHttpClientFactory with .NET (Microsoft Learn)](https://learn.microsoft.com/dotnet/core/extensions/httpclient-factory)
- [DbContext lifetime, configuration, and initialization (EF Core docs)](https://learn.microsoft.com/ef/core/dbcontext-configuration/)
- [What's new in the .NET 8 runtime: keyed DI services (Microsoft Learn)](https://learn.microsoft.com/dotnet/core/whats-new/dotnet-8/runtime)
- [HostingHostBuilderExtensions.cs: ValidateScopes and ValidateOnBuild in Development (dotnet/runtime)](https://github.com/dotnet/runtime/blob/main/src/libraries/Microsoft.Extensions.Hosting/src/HostingHostBuilderExtensions.cs)
- [.NET support policy (dotnet.microsoft.com)](https://dotnet.microsoft.com/platform/support/policy/dotnet-core)
- [Implement a Dispose method (Microsoft Learn)](https://learn.microsoft.com/dotnet/standard/garbage-collection/implementing-dispose)
- [AddTransient, AddScoped and AddSingleton services differences (Stack Overflow)](https://stackoverflow.com/questions/38138100/addtransient-addscoped-and-addsingleton-services-differences)
