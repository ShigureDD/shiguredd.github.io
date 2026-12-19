---
sidebar_position: 3
description: Practical async and await in modern C# covering Task and ValueTask, cancellation, timeouts, ConfigureAwait, Task.WhenAll and Task.WhenEach, async streams, Parallel.ForEachAsync, channels, throttling and TimeProvider.
author: ShigureDD
tags:
  - C#
  - .NET
keywords:
  - c# async await
  - task vs valuetask
  - cancellationtoken
  - configureawait false
  - task.wheneach
  - iasyncenumerable
  - parallel.foreachasync
  - system.threading.channels
  - timeprovider
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# Async and await

`async` and `await` let a method wait for I/O (HTTP, database, files, timers) without holding a thread. While the operation is in flight, the thread goes back to the pool or the UI loop and can do other work. The payoff is scalability, not raw speed: a web server that never blocks can handle far more concurrent requests with the same number of threads.

This page assumes you know the basics from the [C# overview](/docs/programming-langauge/c-sharp/overview) and [Modern C#](/docs/programming-langauge/c-sharp/modern-csharp). Every snippet below compiles on the .NET 10 SDK (10.0.403) with `<Nullable>enable</Nullable>`, `<TreatWarningsAsErrors>true</TreatWarningsAsErrors>` and `<AnalysisLevel>latest-recommended</AnalysisLevel>`, unless it is labelled otherwise.

Checked against the official docs in December 2026.

## The mental model

- An `async` method runs synchronously until its first `await` on an operation that has not finished yet.
- At that point it returns an incomplete `Task` to its caller and registers the rest of the method as a continuation.
- When the awaited operation completes, the continuation runs, either on the captured `SynchronizationContext` (UI apps) or on a thread-pool thread (console apps, ASP.NET Core).
- Exceptions thrown inside the method are stored in the returned task and rethrown when someone awaits it.

```mermaid
sequenceDiagram
    participant Caller
    participant Method as async method
    participant IO as I/O operation
    Caller->>Method: call GetAsync()
    Method->>IO: start request
    Method-->>Caller: incomplete Task (thread is free)
    IO-->>Method: completes later
    Method-->>Caller: Task completes with result
```

## Task vs ValueTask

| Return type | Use it when | Cost |
| --- | --- | --- |
| `Task` / `Task<T>` | The default for almost every async method | One heap allocation when the method completes asynchronously (cached for some common results) |
| `ValueTask` / `ValueTask<T>` | A hot path that usually completes synchronously, such as a cache hit or a buffered read, and profiling shows the allocations matter | No allocation on the synchronous path, but strict usage rules |
| `void` | Event handlers only (see [async void](#async-void)) | Callers cannot await it or observe its exceptions |

A typical `ValueTask` case is a cache in front of a slow call:

```csharp
public sealed record Price(string Sku, decimal Amount);

/// <summary>ValueTask fits a hot path that usually completes synchronously.</summary>
public sealed class PriceCache(HttpClient http)
{
    private readonly ConcurrentDictionary<string, Price> _cache = new();

    /// <summary>Returns a cached price, or fetches it on a cache miss.</summary>
    public ValueTask<Price> GetAsync(string sku, CancellationToken ct = default)
    {
        if (_cache.TryGetValue(sku, out Price? hit))
        {
            return ValueTask.FromResult(hit); // no Task allocation on a hit
        }
        return new ValueTask<Price>(FetchAsync(sku, ct));
    }

    private async Task<Price> FetchAsync(string sku, CancellationToken ct)
    {
        Price price = await http.GetFromJsonAsync<Price>($"prices/{sku}", ct)
            ?? throw new InvalidOperationException($"No price for {sku}");
        _cache[sku] = price;
        return price;
    }
}
```

The rules for consuming a `ValueTask` come from the API documentation. A `ValueTask` may be backed by a pooled object that is reused after you consume it, so:

- Await it **once**. Never await the same instance twice.
- Never await it **concurrently** from two places.
- Do not read `.Result` or call `.GetAwaiter().GetResult()` before it has completed.
- If you need any of the above (store it, await it twice, pass it to `Task.WhenAll`), call `.AsTask()` once and use the resulting `Task`.

The easy rule: `var price = await cache.GetAsync(sku, ct);` is always safe. Anything fancier needs `.AsTask()`.

## Async all the way

Once a call chain is asynchronous, keep it asynchronous up to the entry point (`Main`, a controller action, a minimal API handler, an event handler). Blocking on a task with `.Result`, `.Wait()` or `.GetAwaiter().GetResult()` causes two different problems.

**Deadlock with a `SynchronizationContext`.** WPF, WinForms, MAUI and classic ASP.NET (System.Web) have a context that runs continuations on one specific thread. If that thread blocks on `.Result`, the continuation that would complete the task is queued to the same blocked thread, and neither side can make progress.

```csharp
// UI event handler on the UI thread: deadlocks.
string text = client.GetStringAsync(url).Result; // the UI thread waits here...
// ...but GetStringAsync's continuation needs the UI thread to finish. Nothing moves.
```

**Thread-pool starvation.** ASP.NET Core and console apps have no `SynchronizationContext`, so the classic deadlock does not happen. Blocking still holds a pool thread for the whole I/O wait. Under load, every request blocks a thread, the pool runs dry, and the runtime only adds threads gradually. Latency climbs sharply even though CPU usage is low. `dotnet-counters` shows this as a growing thread-pool queue length while CPU stays low (see [Performance and memory](/docs/programming-langauge/c-sharp/performance)).

| Prefer | Avoid |
| --- | --- |
| `await task` | `task.Result`, `task.Wait()` |
| `await Task.WhenAll(a, b)` | `Task.WaitAll(a, b)` |
| `await Task.Delay(ms, ct)` | `Thread.Sleep(ms)` in async code |
| `async Task Main` or top-level `await` | `.GetAwaiter().GetResult()` in `Main` |
| An async overload (`ReadAllTextAsync`) | Wrapping sync I/O in `Task.Run` inside a library |

## Cancellation

Accept a `CancellationToken` as the last parameter of every public async method and pass it to every call that accepts one. ASP.NET Core gives you one bound to the request (`HttpContext.RequestAborted`, or a `CancellationToken` parameter in a minimal API handler), so a client disconnect stops the database query too.

```csharp
public static async Task<int> CountLinesAsync(string path, CancellationToken ct = default)
{
    string text = await File.ReadAllTextAsync(path, ct).ConfigureAwait(false);
    return text.Split('\n', StringSplitOptions.RemoveEmptyEntries).Length;
}
```

Cancellation is cooperative. A cancelled operation throws `OperationCanceledException` (or the derived `TaskCanceledException`). Let it propagate, or catch it at the top level where cancellation is expected. Do not swallow it in the middle of the call chain.

### Timeouts

There are two tools, and they do different things.

```csharp
// WaitAsync: stop waiting for this one await; the operation itself keeps running.
try
{
    await FakeHttp.GetAsync(9, TimeSpan.FromSeconds(3), ct).WaitAsync(TimeSpan.FromMilliseconds(250), ct);
}
catch (TimeoutException)
{
    Console.WriteLine("3a. WaitAsync gave up after 250 ms (the underlying call keeps running)");
}

// CancelAfter on a linked source: cancel the operation itself after a deadline.
using (var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct))
{
    timeout.CancelAfter(TimeSpan.FromMilliseconds(250));
    try
    {
        await FakeHttp.GetAsync(9, TimeSpan.FromSeconds(3), timeout.Token);
    }
    catch (OperationCanceledException) when (!ct.IsCancellationRequested)
    {
        Console.WriteLine("3b. CancelAfter cancelled the call itself after 250 ms");
    }
}
```

| Technique | Exception | Stops the work? | Use for |
| --- | --- | --- | --- |
| `task.WaitAsync(timeout, ct)` (.NET 6+) | `TimeoutException` | No, only the wait | Operations that do not accept a token |
| Linked `CancellationTokenSource` + `CancelAfter` | `OperationCanceledException` | Yes, if the callee honours the token | Everything that accepts a token (preferred) |

The exception filter `when (!ct.IsCancellationRequested)` tells "our timeout fired" apart from "the caller cancelled us". On .NET 8 and later, prefer `await cts.CancelAsync()` over `cts.Cancel()` inside async code, so the registered callbacks do not run synchronously on your thread.

## ConfigureAwait(false)

`await` captures the current `SynchronizationContext` (or `TaskScheduler`) and resumes on it. `ConfigureAwait(false)` says "resume on any thread-pool thread".

| Code | Recommendation | Why |
| --- | --- | --- |
| Reusable library (NuGet package, shared class library) | Use `.ConfigureAwait(false)` on every await | The library cannot know whether a UI context exists; this avoids needless context hops and protects callers who block |
| UI app code (WPF, WinForms, MAUI) | Do not use it when the code after the await touches UI controls | You need to be back on the UI thread |
| ASP.NET Core app code | Optional; most teams omit it | ASP.NET Core has no `SynchronizationContext`, so it makes no practical difference |
| Test code (xUnit v3) | Omit it | The xUnit1030 analyzer flags `ConfigureAwait(false)` in test methods |

`ConfigureAwait(false)` is not a fix for blocking. Code that calls `.Result` is still wrong; it just deadlocks less often.

## Running work concurrently

### Task.WhenAll and its exceptions

`Task.WhenAll` waits for every task. If several fail, `await` rethrows only the **first** exception. The full list lives in the combined task's `Exception` property (an `AggregateException`), so keep a reference to the task when you need every error:

```csharp
Task all = Task.WhenAll(
    FakeHttp.FailAsync("A", TimeSpan.FromMilliseconds(50)),
    FakeHttp.FailAsync("B", TimeSpan.FromMilliseconds(100)));
try
{
    await all;
}
catch (InvalidOperationException first)
{
    Console.WriteLine($"4. await threw: {first.Message}; all errors: " +
        string.Join(", ", all.Exception!.InnerExceptions.Select(e => e.Message)));
}
```

Output: `4. await threw: A failed; all errors: A failed, B failed`.

### Task.WhenEach (.NET 9+)

`Task.WhenEach` returns an `IAsyncEnumerable<Task<T>>` that yields each task as it completes. It replaces the old `while (tasks.Count > 0) { var t = await Task.WhenAny(tasks); tasks.Remove(t); }` loop, which is quadratic.

```csharp
Task<string>[] tasks =
[
    FakeHttp.GetAsync(1, TimeSpan.FromMilliseconds(300), ct),
    FakeHttp.GetAsync(2, TimeSpan.FromMilliseconds(100), ct),
    FakeHttp.GetAsync(3, TimeSpan.FromMilliseconds(200), ct),
];
var order = new List<string>();
await foreach (Task<string> done in Task.WhenEach(tasks))
{
    order.Add(await done);
}
Console.WriteLine($"2. completion order: {string.Join(", ", order)}");
```

Output: `2. completion order: item-2, item-3, item-1`. Each yielded task is already complete, so `await done` returns immediately (or throws that task's exception).

### Parallel.ForEachAsync

`Parallel.ForEachAsync` (.NET 6+) runs an async body over a collection with a cap on concurrency. If you do not set `MaxDegreeOfParallelism`, it defaults to `Environment.ProcessorCount`, which is usually wrong for I/O. Pick a number that the downstream service can handle.

```csharp
await Parallel.ForEachAsync(
    Enumerable.Range(1, 6),
    new ParallelOptions { MaxDegreeOfParallelism = 3, CancellationToken = ct },
    async (id, token) =>
    {
        int now = Interlocked.Increment(ref inFlight);
        InterlockedMax(ref maxInFlight, now);
        await FakeHttp.GetAsync(id, TimeSpan.FromMilliseconds(200), token);
        Interlocked.Decrement(ref inFlight);
    });
```

Six 200 ms calls with three in flight finish in about 400 ms. Output: `1. fetched 6 items, max in flight = 3, elapsed ~400 ms`.

### Throttling with SemaphoreSlim

When calls arrive from many places (for example, many requests sharing one client), a `SemaphoreSlim` caps how many run at once. Always release in `finally`.

```csharp
/// <summary>Throttles calls to a shared dependency with SemaphoreSlim.</summary>
public sealed class Throttled(HttpClient http) : IDisposable
{
    private readonly SemaphoreSlim _gate = new(initialCount: 4);

    /// <summary>Fetches a URL while allowing at most four concurrent requests.</summary>
    public async Task<string> GetAsync(string url, CancellationToken ct)
    {
        await _gate.WaitAsync(ct);
        try
        {
            return await http.GetStringAsync(url, ct);
        }
        finally
        {
            _gate.Release();
        }
    }

    /// <inheritdoc />
    public void Dispose() => _gate.Dispose();
}
```

| Need | Tool |
| --- | --- |
| Wait for a fixed set of tasks | `Task.WhenAll` |
| Process results as they finish | `Task.WhenEach` |
| Run an async body over a collection with a limit | `Parallel.ForEachAsync` |
| Limit concurrent access to a shared resource | `SemaphoreSlim` |
| Decouple producers from consumers, with backpressure | `Channel<T>` |
| CPU-bound work off the UI thread | `Task.Run` (not needed in ASP.NET Core) |

## Async streams

`IAsyncEnumerable<T>` is a sequence whose items arrive asynchronously, such as pages from an API, rows from a database or messages from a queue. Produce it with `async` plus `yield return`, and consume it with `await foreach`.

```csharp
/// <summary>An infinite async stream that honours cancellation.</summary>
internal static class Ticker
{
    public static async IAsyncEnumerable<int> TicksAsync(
        TimeSpan interval,
        [System.Runtime.CompilerServices.EnumeratorCancellation] CancellationToken ct = default)
    {
        for (int i = 1; ; i++)
        {
            await Task.Delay(interval, ct);
            yield return i;
        }
    }
}
```

The `[EnumeratorCancellation]` attribute connects the token parameter to the token passed through `WithCancellation`. The consumer does not need to know the parameter exists:

```csharp
using var streamCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
var ticks = new List<int>();
try
{
    await foreach (int tick in Ticker.TicksAsync(TimeSpan.FromMilliseconds(50)).WithCancellation(streamCts.Token))
    {
        ticks.Add(tick);
        if (tick == 3)
        {
            await streamCts.CancelAsync();
        }
    }
}
catch (OperationCanceledException) when (!ct.IsCancellationRequested)
{
    Console.WriteLine($"6. stream stopped after ticks {string.Join(", ", ticks)}");
}
```

Output: `6. stream stopped after ticks 1, 2, 3`. Without the attribute, the compiler warns (CS8425), and the token from `WithCancellation` never reaches the iterator.

## Channels: producer and consumer

`System.Threading.Channels` is an in-process, thread-safe queue designed for async code. A **bounded** channel gives you backpressure: when it is full, `WriteAsync` waits instead of letting memory grow without limit.

```mermaid
flowchart LR
    P["Producer: WriteAsync"] -->|"waits when full"| C[("Bounded channel, capacity 2")]
    C -->|"ReadAllAsync"| R["Consumer: await foreach"]
    P -.->|"Writer.Complete()"| C
```

```csharp
var channel = Channel.CreateBounded<int>(new BoundedChannelOptions(capacity: 2)
{
    SingleReader = true,
    FullMode = BoundedChannelFullMode.Wait,
});

Task producer = Task.Run(async () =>
{
    for (int i = 1; i <= 5; i++)
    {
        await channel.Writer.WriteAsync(i, ct); // waits while the channel is full
    }
    channel.Writer.Complete();
}, ct);

int sum = 0;
await foreach (int item in channel.Reader.ReadAllAsync(ct))
{
    sum += item;
}
await producer;
Console.WriteLine($"5. consumer summed {sum}");
```

Output: `5. consumer summed 15`. Key points:

- Call `Writer.Complete()` when production ends, otherwise `ReadAllAsync` waits forever.
- `await producer` surfaces any exception the producer threw. To pass a failure to the consumer, call `Writer.Complete(exception)`.
- `FullMode` can also drop the newest, the oldest or the item being written, which suits telemetry where losing a sample beats blocking.
- In ASP.NET Core, a common pattern is a singleton channel that request handlers write to, and a `BackgroundService` that reads from it.

## TimeProvider for testable delays

`TimeProvider` (.NET 8+) abstracts the clock and timers. Inject it instead of calling `DateTime.UtcNow` or the plain `Task.Delay(TimeSpan)`, and tests can move time forward instantly with `FakeTimeProvider` (see [Testing C#](/docs/programming-langauge/c-sharp/testing)).

```csharp
/// <summary>Retries with a delay that tests can fast-forward through TimeProvider.</summary>
public sealed class RetryPolicy(TimeProvider time)
{
    /// <summary>Runs <paramref name="action"/> up to three times, waiting between attempts.</summary>
    public async Task<T> RunAsync<T>(Func<CancellationToken, Task<T>> action, CancellationToken ct = default)
    {
        for (int attempt = 1; ; attempt++)
        {
            try
            {
                return await action(ct);
            }
            catch (HttpRequestException) when (attempt < 3)
            {
                await Task.Delay(TimeSpan.FromSeconds(attempt * 2), time, ct);
            }
        }
    }
}
```

Register `TimeProvider.System` as a singleton in production (`builder.Services.AddSingleton(TimeProvider.System);`). For real retry policies in HTTP clients, prefer `Microsoft.Extensions.Http.Resilience`, which is built on Polly and also uses `TimeProvider`.

## async void

`async void` methods cannot be awaited, so callers cannot know when they finish. An exception that escapes one is raised on the `SynchronizationContext`, or on the thread pool when there is none, which crashes the process.

Rules:

- Use `async void` only for event handlers, where the signature is fixed.
- Wrap the whole body in `try`/`catch`.
- Never pass an async lambda to a parameter of type `Action`; that lambda becomes `async void`. Look for an overload that takes `Func<Task>`.

```csharp
/// <summary>async void is acceptable only for event handlers; catch everything inside.</summary>
public sealed class SaveButton
{
    public event EventHandler? Clicked;

    public void Raise() => Clicked?.Invoke(this, EventArgs.Empty);

    public SaveButton() => Clicked += OnClicked;

    private async void OnClicked(object? sender, EventArgs e)
    {
        try
        {
            await Task.Delay(10);
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine(ex);
        }
    }
}
```

## Runtime async in .NET 11

.NET 11 (November 2026) adds **runtime async**. Normally the C# compiler rewrites every `async` method into a state machine class. With runtime async, the runtime handles suspension and resumption itself, which produces smaller code and cleaner stack traces. Your source code does not change. In .NET 11 the runtime libraries are already compiled this way. For your own code it is an opt-in project setting (requires .NET 11 SDK, not compiled for this page):

```xml
<PropertyGroup>
  <TargetFramework>net11.0</TargetFramework>
  <Features>runtime-async=on</Features>
</PropertyGroup>
```

Measure before and after (see [Performance and memory](/docs/programming-langauge/c-sharp/performance)). The guidance on this page does not change with runtime async.

## Common pitfalls

| Pitfall | Symptom | Fix |
| --- | --- | --- |
| `.Result` / `.Wait()` on an incomplete task | Deadlock in UI apps; thread-pool starvation in servers | `await` all the way up |
| `async void` method (not an event handler) | Process crash on exception; caller cannot wait | Return `Task` |
| Async lambda passed to an `Action` parameter | Same as `async void` | Use an overload that takes `Func<Task>` |
| Token accepted but not passed on | Cancelled requests keep using the database | Pass `ct` to every call |
| Awaiting a `ValueTask` twice | Wrong results or exceptions, sometimes only under load | Await once, or call `.AsTask()` |
| Fire-and-forget `_ = DoAsync();` | Exceptions vanish; work dies on shutdown | Use a channel plus `BackgroundService`, or await it |
| Catching only the first `Task.WhenAll` exception | Other failures go unnoticed | Inspect `task.Exception.InnerExceptions` |
| `Task.Run` around I/O in ASP.NET Core | Extra thread hop, no benefit | Call the async API directly |
| Unbounded `Task.WhenAll` over thousands of items | Overloads the downstream service; socket exhaustion | `Parallel.ForEachAsync` with a limit, or `SemaphoreSlim` |
| `Writer.Complete()` never called | Consumer hangs forever | Complete in `finally`, or with the exception |
| `DateTime.UtcNow` and `Task.Delay(TimeSpan)` in logic | Slow, flaky tests | Inject `TimeProvider` |

## Putting it together

The complete program below produced the outputs quoted above. It targets `net10.0` with nullable reference types, warnings as errors and the `latest-recommended` analyzers, and builds with no warnings.

```csharp title="Program.cs"
using System.Diagnostics;
using System.Threading.Channels;

// Ctrl+C cancels everything; a hard 5-second budget caps the whole run.
using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(5));
Console.CancelKeyPress += (_, e) => { e.Cancel = true; cts.Cancel(); };
CancellationToken ct = cts.Token;

// 1. Bounded parallel fetch: 6 items, at most 3 in flight.
int inFlight = 0, maxInFlight = 0;
var sw = Stopwatch.StartNew();
await Parallel.ForEachAsync(
    Enumerable.Range(1, 6),
    new ParallelOptions { MaxDegreeOfParallelism = 3, CancellationToken = ct },
    async (id, token) =>
    {
        int now = Interlocked.Increment(ref inFlight);
        InterlockedMax(ref maxInFlight, now);
        await FakeHttp.GetAsync(id, TimeSpan.FromMilliseconds(200), token);
        Interlocked.Decrement(ref inFlight);
    });
Console.WriteLine($"1. fetched 6 items, max in flight = {maxInFlight}, elapsed ~{Round100(sw.Elapsed)} ms");

// 2. Task.WhenEach (.NET 9+): handle results in completion order.
Task<string>[] tasks =
[
    FakeHttp.GetAsync(1, TimeSpan.FromMilliseconds(300), ct),
    FakeHttp.GetAsync(2, TimeSpan.FromMilliseconds(100), ct),
    FakeHttp.GetAsync(3, TimeSpan.FromMilliseconds(200), ct),
];
var order = new List<string>();
await foreach (Task<string> done in Task.WhenEach(tasks))
{
    order.Add(await done);
}
Console.WriteLine($"2. completion order: {string.Join(", ", order)}");

// 3. Timeouts: WaitAsync for a single await, CancelAfter for a whole operation.
try
{
    await FakeHttp.GetAsync(9, TimeSpan.FromSeconds(3), ct).WaitAsync(TimeSpan.FromMilliseconds(250), ct);
}
catch (TimeoutException)
{
    Console.WriteLine("3a. WaitAsync gave up after 250 ms (the underlying call keeps running)");
}

using (var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct))
{
    timeout.CancelAfter(TimeSpan.FromMilliseconds(250));
    try
    {
        await FakeHttp.GetAsync(9, TimeSpan.FromSeconds(3), timeout.Token);
    }
    catch (OperationCanceledException) when (!ct.IsCancellationRequested)
    {
        Console.WriteLine("3b. CancelAfter cancelled the call itself after 250 ms");
    }
}

// 4. Task.WhenAll: await rethrows the first exception, Task.Exception holds all of them.
Task all = Task.WhenAll(
    FakeHttp.FailAsync("A", TimeSpan.FromMilliseconds(50)),
    FakeHttp.FailAsync("B", TimeSpan.FromMilliseconds(100)));
try
{
    await all;
}
catch (InvalidOperationException first)
{
    Console.WriteLine($"4. await threw: {first.Message}; all errors: " +
        string.Join(", ", all.Exception!.InnerExceptions.Select(e => e.Message)));
}

// 5. Channels: bounded producer/consumer with backpressure.
var channel = Channel.CreateBounded<int>(new BoundedChannelOptions(capacity: 2)
{
    SingleReader = true,
    FullMode = BoundedChannelFullMode.Wait,
});

Task producer = Task.Run(async () =>
{
    for (int i = 1; i <= 5; i++)
    {
        await channel.Writer.WriteAsync(i, ct); // waits while the channel is full
    }
    channel.Writer.Complete();
}, ct);

int sum = 0;
await foreach (int item in channel.Reader.ReadAllAsync(ct))
{
    sum += item;
}
await producer;
Console.WriteLine($"5. consumer summed {sum}");

// 6. Async streams with cancellation.
using var streamCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
var ticks = new List<int>();
try
{
    await foreach (int tick in Ticker.TicksAsync(TimeSpan.FromMilliseconds(50)).WithCancellation(streamCts.Token))
    {
        ticks.Add(tick);
        if (tick == 3)
        {
            await streamCts.CancelAsync();
        }
    }
}
catch (OperationCanceledException) when (!ct.IsCancellationRequested)
{
    Console.WriteLine($"6. stream stopped after ticks {string.Join(", ", ticks)}");
}

static void InterlockedMax(ref int target, int value)
{
    int current;
    while (value > (current = Volatile.Read(ref target)) &&
           Interlocked.CompareExchange(ref target, value, current) != current)
    {
    }
}

static long Round100(TimeSpan elapsed) => (long)Math.Round(elapsed.TotalMilliseconds / 100) * 100;

/// <summary>Simulated HTTP calls so the sample needs no network.</summary>
internal static class FakeHttp
{
    /// <summary>Returns a payload for <paramref name="id"/> after <paramref name="latency"/>.</summary>
    public static async Task<string> GetAsync(int id, TimeSpan latency, CancellationToken ct)
    {
        await Task.Delay(latency, ct);
        return $"item-{id}";
    }

    /// <summary>Fails asynchronously with a message naming the caller.</summary>
    public static async Task FailAsync(string name, TimeSpan after)
    {
        await Task.Delay(after);
        throw new InvalidOperationException($"{name} failed");
    }
}

/// <summary>An infinite async stream that honours cancellation.</summary>
internal static class Ticker
{
    public static async IAsyncEnumerable<int> TicksAsync(
        TimeSpan interval,
        [System.Runtime.CompilerServices.EnumeratorCancellation] CancellationToken ct = default)
    {
        for (int i = 1; ; i++)
        {
            await Task.Delay(interval, ct);
            yield return i;
        }
    }
}
```

```powershell
dotnet run -c Release
```

```text
1. fetched 6 items, max in flight = 3, elapsed ~400 ms
2. completion order: item-2, item-3, item-1
3a. WaitAsync gave up after 250 ms (the underlying call keeps running)
3b. CancelAfter cancelled the call itself after 250 ms
4. await threw: A failed; all errors: A failed, B failed
5. consumer summed 15
6. stream stopped after ticks 1, 2, 3
```

The output was identical across three runs on .NET 10.0.14. The timings in line 1 are rounded to the nearest 100 ms.

## References

- [Asynchronous programming with async and await](https://learn.microsoft.com/en-us/dotnet/csharp/asynchronous-programming/)
- [Task asynchronous programming model](https://learn.microsoft.com/en-us/dotnet/csharp/asynchronous-programming/task-asynchronous-programming-model)
- [`ValueTask<TResult>` API reference](https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.valuetask-1)
- [`Task.WhenEach` API reference](https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.task.wheneach)
- [`Task.WaitAsync` API reference](https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.task.waitasync)
- [`Parallel.ForEachAsync` API reference](https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.parallel.foreachasync)
- [Cancellation in managed threads](https://learn.microsoft.com/en-us/dotnet/standard/threading/cancellation-in-managed-threads)
- [Generate and consume async streams](https://learn.microsoft.com/en-us/dotnet/csharp/asynchronous-programming/generate-consume-asynchronous-stream)
- [System.Threading.Channels library](https://learn.microsoft.com/en-us/dotnet/core/extensions/channels)
- [What is TimeProvider?](https://learn.microsoft.com/en-us/dotnet/standard/datetime/timeprovider-overview)
- [What's new in the .NET 11 runtime](https://learn.microsoft.com/en-us/dotnet/core/whats-new/dotnet-11/runtime)
- [ConfigureAwait FAQ (.NET Blog)](https://devblogs.microsoft.com/dotnet/configureawait-faq/)
- [Understanding the whys, whats, and whens of ValueTask (.NET Blog)](https://devblogs.microsoft.com/dotnet/understanding-the-whys-whats-and-whens-of-valuetask/)
