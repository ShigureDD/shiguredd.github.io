---
sidebar_position: 4
description: Measure-first performance work in modern C# covering BenchmarkDotNet, allocations, Span and Memory, stackalloc, ArrayPool, value types, FrozenDictionary, SearchValues, JSON source generation, GC modes, diagnostics tools and Native AOT.
author: ShigureDD
tags:
  - C#
  - .NET
keywords:
  - c# performance
  - benchmarkdotnet
  - span memory
  - arraypool stackalloc
  - frozendictionary searchvalues
  - system.text.json source generation
  - .net garbage collection datas
  - dotnet-counters dotnet-trace
  - native aot
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# Performance and memory

Modern .NET is fast by default. Each release makes the JIT, the GC and the base libraries faster, so upgrading the runtime is often the cheapest optimization available. When you do need more, the workflow is always the same: **measure, find the hot path, reduce work and allocations there, measure again.** Optimizing code that is not on a hot path only makes it harder to read.

This page builds on the [C# overview](/docs/programming-langauge/c-sharp/overview) and [Modern C#](/docs/programming-langauge/c-sharp/modern-csharp). For non-blocking I/O, which matters more than micro-optimizations in most services, see [Async and await](/docs/programming-langauge/c-sharp/async-await). The snippets below compile on the .NET 10 SDK (10.0.403) with nullable reference types and warnings as errors, unless they are labelled otherwise.

Checked against the official docs in December 2026.

## Measure first with BenchmarkDotNet

`Stopwatch` around a loop gives misleading numbers: no warmup, JIT tiering, GC noise and dead-code elimination all get in the way. [BenchmarkDotNet](https://benchmarkdotnet.org/) handles these for you. It runs each method in a separate process, warms it up, runs many iterations and reports statistics. With `[MemoryDiagnoser]` it also reports allocations.

```powershell
dotnet new console -n PerfBench
cd PerfBench
dotnet add package BenchmarkDotNet --version 0.15.8
```

The benchmark below sums a line of 100 comma-separated integers in three ways:

```csharp title="Program.cs"
using BenchmarkDotNet.Attributes;
using BenchmarkDotNet.Running;

BenchmarkSwitcher.FromAssembly(typeof(CsvSum).Assembly).Run(args);

/// <summary>Sums a line of comma-separated integers three different ways.</summary>
[MemoryDiagnoser]
[ShortRunJob]
public class CsvSum
{
    private string _line = "";

    [Params(100)]
    public int Count { get; set; }

    [GlobalSetup]
    public void Setup() => _line = string.Join(',', Enumerable.Range(1, Count));

    [Benchmark(Baseline = true)]
    public int SplitAndParse()
    {
        int sum = 0;
        foreach (string part in _line.Split(','))
        {
            sum += int.Parse(part);
        }
        return sum;
    }

    [Benchmark]
    public int Linq() => _line.Split(',').Select(int.Parse).Sum();

    [Benchmark]
    public int Span()
    {
        ReadOnlySpan<char> line = _line;
        int sum = 0;
        foreach (Range range in line.Split(','))
        {
            sum += int.Parse(line[range]);
        }
        return sum;
    }
}
```

Always benchmark a Release build:

```powershell
dotnet run -c Release -- --filter "*CsvSum*"
```

Real output from the machine used for this page:

```text
BenchmarkDotNet v0.15.8, Windows 11 (10.0.26300.9974)
Intel Core Ultra X7 368H 2.00GHz, 1 CPU, 16 logical and 16 physical cores
.NET SDK 10.0.403
  [Host]   : .NET 10.0.14 (10.0.14, 10.0.1426.52326), X64 RyuJIT x86-64-v3
  ShortRun : .NET 10.0.14 (10.0.14, 10.0.1426.52326), X64 RyuJIT x86-64-v3

Job=ShortRun  IterationCount=3  LaunchCount=1  
WarmupCount=3  

| Method        | Count | Mean     | Error     | StdDev    | Ratio | RatioSD | Gen0   | Gen1   | Allocated | Alloc Ratio |
|-------------- |------ |---------:|----------:|----------:|------:|--------:|-------:|-------:|----------:|------------:|
| SplitAndParse | 100   | 1.351 us | 0.1218 us | 0.0067 us |  1.00 |    0.01 | 0.4196 | 0.0057 |    3952 B |        1.00 |
| Linq          | 100   | 1.554 us | 0.8265 us | 0.0453 us |  1.15 |    0.03 | 0.4244 | 0.0057 |    4000 B |        1.01 |
| Span          | 100   | 1.120 us | 0.5032 us | 0.0276 us |  0.83 |    0.02 |      - |      - |         - |        0.00 |
```

How to read it:

- `Span` is about 17% faster than the baseline and allocates **nothing**. `string.Split` allocates an array plus 100 substrings (3,952 bytes per call). The span version slices the original string with `Range` values instead (`ReadOnlySpan<char>.Split` is .NET 9+).
- `Linq` adds an enumerator and a delegate on top of the same array, so it is 15% slower. That is irrelevant once per request and noticeable inside a tight loop.
- `Gen0` is the number of gen0 collections per 1,000 operations. Fewer allocations mean fewer collections, which matters more under load than the raw nanoseconds suggest.
- `[ShortRunJob]` uses only 3 iterations to keep the run short (about 34 seconds here), which is why the `Error` column is wide. Remove it to get the default, more precise job before you make a decision based on small differences.

## Allocation awareness

Allocating on the heap is cheap. Collecting is what costs, and every allocation brings the next gen0 collection closer. Common hidden sources in hot paths:

| Source | Example | Cheaper alternative |
| --- | --- | --- |
| Boxing | Passing an `int` or a struct as `object`, or calling an interface method through an interface-typed variable that holds a struct | Generic methods (`T` constrained to an interface), or overloads that take the value type |
| Closures | A lambda that captures a local or `this` allocates a closure object and a delegate | `static` lambdas (the compiler rejects captures), or pass state explicitly |
| LINQ in hot loops | `items.Where(...).Select(...).ToList()` per call | A plain `foreach`, or keep LINQ for code that is not hot |
| String concatenation in a loop | `s += part;` creates a new string each time (quadratic) | `StringBuilder`, `string.Join`, `string.Create` |
| Substrings | `Substring`, `Split` | `ReadOnlySpan<char>` slicing |
| `params` arrays | `Log("x", a, b)` allocates an array | C# 13 `params ReadOnlySpan<T>` overloads (already used by many base library APIs) |
| Logging with interpolation | `logger.LogInformation($"User {id}")` formats even when the level is disabled | `[LoggerMessage]` source-generated methods |

Strings deserve a note. An **interpolated string** such as `$"{name} has {count} items"` (C# 10+) compiles to `DefaultInterpolatedStringHandler`, which formats directly into a pooled buffer without boxing `count`. That is good enough for one-off strings. When you build a string in a loop, use `StringBuilder`:

```csharp
/// <summary>Builds a CSV line; StringBuilder avoids a new string per iteration.</summary>
public static string JoinCsv(IReadOnlyList<int> values)
{
    var sb = new StringBuilder(values.Count * 4);
    for (int i = 0; i < values.Count; i++)
    {
        if (i > 0)
        {
            sb.Append(',');
        }
        sb.Append(values[i]);
    }
    return sb.ToString();
}
```

`StringBuilder.Append` also has an interpolated string handler overload, so `sb.Append($"{key}={value};")` appends directly without creating a temporary string.

## Span, ReadOnlySpan and Memory

`Span<T>` is a view over contiguous memory: part of an array, a string (as `ReadOnlySpan<char>`), stack memory or native memory. Slicing a span creates no copy and no allocation.

```csharp
/// <summary>Counts the words in a line without allocating substrings.</summary>
public static int CountWords(ReadOnlySpan<char> line)
{
    int count = 0;
    foreach (Range r in line.Split(' '))
    {
        if (!line[r].IsWhiteSpace())
        {
            count++;
        }
    }
    return count;
}
```

`Span<T>` is a `ref struct`, so it can only live on the stack. The limits:

| A `ref struct` (such as `Span<T>`) cannot | Use instead |
| --- | --- |
| Be a field of a class or of a normal struct | `Memory<T>` / `ReadOnlyMemory<T>` |
| Be boxed, or be stored in `object` or a collection | `Memory<T>`, or an array segment |
| Be captured by a lambda or a local function that is converted to a delegate | Pass it as a parameter |
| Be used across an `await` or a `yield return` (C# 13 allows it in async methods and iterators between those points) | `Memory<T>`, then `.Span` inside synchronous sections |
| Be a generic type argument, unless the type parameter declares `allows ref struct` (C# 13) | A non-generic overload |

The rule of thumb from the official guidelines: synchronous APIs take `Span<T>` or `ReadOnlySpan<T>`; asynchronous APIs and anything stored for later take `Memory<T>` or `ReadOnlyMemory<T>`. Accept the read-only form whenever you do not write.

## stackalloc

`stackalloc` allocates a buffer on the stack, which is freed automatically when the method returns. Assigned to a `Span<T>`, it needs no `unsafe` code:

```csharp
/// <summary>Formats a small integer into a stack buffer, then copies it into a string once.</summary>
public static string FormatId(int id)
{
    Span<char> buffer = stackalloc char[16];
    "ID-".CopyTo(buffer);
    id.TryFormat(buffer[3..], out int written, "D6");
    return new string(buffer[..(3 + written)]);
}
```

`FormatId(42)` returns `ID-000042`. Rules:

- Keep the size small and bounded (hundreds of bytes, not megabytes). A large or user-controlled size can overflow the stack and crash the process, and that cannot be caught.
- For sizes that vary, use a threshold: `Span<byte> buf = length <= 256 ? stackalloc byte[256] : new byte[length];`
- Do not use `stackalloc` inside a loop; the memory is only released when the method returns.

## ArrayPool

For large temporary buffers, rent from `ArrayPool<T>.Shared` instead of allocating. This matters most for buffers of 85,000 bytes or more, which would otherwise land on the Large Object Heap.

```csharp
/// <summary>Rents a buffer from the shared pool for a large temporary copy.</summary>
public static async Task<long> CopyAndCountAsync(Stream source, CancellationToken ct = default)
{
    byte[] buffer = ArrayPool<byte>.Shared.Rent(81_920);
    try
    {
        long total = 0;
        int read;
        while ((read = await source.ReadAsync(buffer.AsMemory(), ct)) > 0)
        {
            total += read;
        }
        return total;
    }
    finally
    {
        ArrayPool<byte>.Shared.Return(buffer);
    }
}
```

- `Rent` may return a **larger** array than you asked for. Track the length you actually use.
- Always return the array in `finally`, and never touch it after returning it.
- Pass `clearArray: true` to `Return` if the buffer held secrets.
- Note the `Memory<byte>` overload of `ReadAsync`: the method is async, so a `Span<T>` cannot be used across the `await`.

## Value types: struct, class, record struct

| Kind | Allocation | Equality | Good for |
| --- | --- | --- | --- |
| `class` | Heap, garbage-collected | Reference (by default) | Entities, services, anything large or long-lived |
| `record` (class) | Heap | Value-based, generated | Immutable DTOs and messages |
| `struct` | Inline (on the stack or inside the containing object) | Field-by-field; can fall back to slow reflection unless you implement `IEquatable<T>` | Small values, roughly 16 bytes or less |
| `readonly struct` | Inline | Same as `struct` | Small immutable values; the compiler avoids defensive copies |
| `readonly record struct` | Inline | Value-based, generated and fast | Small immutable values with free `Equals`, `GetHashCode` and `ToString` |

```csharp
/// <summary>A small immutable value: readonly record struct avoids a heap allocation per instance.</summary>
public readonly record struct Point(double X, double Y)
{
    public double Length => Math.Sqrt(X * X + Y * Y);
}
```

Large structs are copied on every assignment and every call. Pass them by `in` or `ref readonly`, or make them classes. Mark structs `readonly` whenever possible: the compiler then knows that calling a member cannot mutate the value, so it can skip the hidden defensive copy it otherwise makes for `in` parameters and `readonly` fields.

## FrozenDictionary and SearchValues (.NET 8+)

Both types do extra work once, at creation, so that every later read is faster. They suit data that is built at startup and then only read.

```csharp
// Read-mostly lookups built once at startup.
private static readonly FrozenDictionary<string, int> s_statusCodes =
    new Dictionary<string, int>
    {
        ["ok"] = 200,
        ["created"] = 201,
        ["not-found"] = 404,
    }.ToFrozenDictionary(StringComparer.OrdinalIgnoreCase);

// Precomputed search for a fixed set of characters.
private static readonly SearchValues<char> s_unsafeChars = SearchValues.Create("<>&\"'");

/// <summary>Looks up a status code by name, case-insensitively.</summary>
public static int StatusCode(string name) => s_statusCodes.GetValueOrDefault(name, 500);

/// <summary>Returns true when the text contains a character that needs HTML encoding.</summary>
public static bool NeedsEncoding(ReadOnlySpan<char> text) => text.ContainsAny(s_unsafeChars);
```

- `FrozenDictionary<TKey, TValue>` and `FrozenSet<T>` (namespace `System.Collections.Frozen`) analyze the keys and pick an optimized lookup strategy. They are slower to create than `Dictionary`, and they cannot be modified afterwards.
- `SearchValues<T>` precomputes the fastest search for a fixed set of values, using vectorized code where the CPU supports it. Use it with `IndexOfAny`, `ContainsAny` and similar span methods. .NET 9 added `SearchValues<string>` for searching for several substrings at once.
- Store both in `static readonly` fields. Creating them per call throws away the benefit.

## System.Text.Json source generation

By default `System.Text.Json` inspects types with reflection at runtime. The source generator produces the serialization code at compile time instead: faster startup, less memory, and it is required for trimming and Native AOT.

```csharp
public sealed record Order(int Id, string Customer, decimal Total);

/// <summary>System.Text.Json source generation: no runtime reflection, trimming and AOT friendly.</summary>
[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
[JsonSerializable(typeof(Order))]
public partial class AppJsonContext : JsonSerializerContext;
```

```csharp
string json = JsonSerializer.Serialize(new Order(1, "Ada", 9.5m), AppJsonContext.Default.Order);
// {"id":1,"customer":"Ada","total":9.5}
```

In ASP.NET Core, register the context with `builder.Services.ConfigureHttpJsonOptions(o => o.SerializerOptions.TypeInfoResolverChain.Insert(0, AppJsonContext.Default));`. Also reuse `JsonSerializerOptions` instances; creating a new one per call discards its metadata cache.

## Garbage collection basics

The .NET GC is generational, because most objects die young.

| Area | What lives there | Collected |
| --- | --- | --- |
| Gen0 | New small objects | Very often, and cheaply |
| Gen1 | Objects that survived one gen0 collection | A buffer between gen0 and gen2 |
| Gen2 | Long-lived objects (caches, singletons) | Rarely; a full, expensive collection |
| Large Object Heap (LOH) | Objects of 85,000 bytes or more | Only with gen2; not compacted by default |
| Pinned Object Heap (POH, .NET 5+) | Arrays allocated as pinned (`GC.AllocateArray(..., pinned: true)`) | With gen2 |

What this means for code: short-lived small objects are cheap. Objects that live just long enough to be promoted to gen2 ("mid-life crisis") and repeated large allocations are expensive. That is why `ArrayPool<T>` and reusing buffers pay off.

### GC modes

| Mode | Default for | Behaviour |
| --- | --- | --- |
| Workstation | Console and desktop apps | One heap; collections run on the triggering thread (background GC for gen2) |
| Server | ASP.NET Core apps | One heap and one GC thread per logical core; higher throughput, more memory |
| Server + DATAS | Server GC since .NET 9 | Dynamic Adaptation To Application Sizes: starts with one heap and adds or removes heaps based on load, so memory follows actual demand |

DATAS helps most in containers and other memory-limited environments. If a throughput-critical service measures better without it, opt out in the project file:

```xml
<PropertyGroup>
  <ServerGarbageCollection>true</ServerGarbageCollection>
  <GarbageCollectionAdaptationMode>0</GarbageCollectionAdaptationMode>
</PropertyGroup>
```

The same switch is available at run time as the environment variable `DOTNET_GCDynamicAdaptationMode=0`. Avoid calling `GC.Collect()` in application code; it almost always makes things worse.

## Diagnostics: dotnet-counters and dotnet-trace

Both are global .NET tools that attach to a running process, including one in a container, without a restart.

```powershell
dotnet tool install --global dotnet-counters
dotnet tool install --global dotnet-trace

dotnet-counters ps                                   # find the process id
dotnet-counters monitor --process-id 1234 --counters System.Runtime
dotnet-trace collect --process-id 1234 --duration 00:00:00:30
```

- **dotnet-counters** shows live metrics: CPU, working set, GC heap size and collection counts, allocation rate, thread-pool thread count and queue length, lock contention and exceptions. Use it first to see **what kind** of problem you have. A rising thread-pool queue with low CPU points to blocking code (see [Async and await](/docs/programming-langauge/c-sharp/async-await)); a high allocation rate with frequent gen2 collections points to memory churn.
- **dotnet-trace** records an EventPipe trace (a `.nettrace` file) with CPU samples, GC events and more. Open it in Visual Studio or PerfView, or add `--format speedscope` to view it at speedscope.app. Use it to find **where** the time goes.
- For memory leaks, `dotnet-gcdump` captures a heap snapshot that you can compare over time.

## Native AOT

Native AOT compiles the app ahead of time into a single native executable with no JIT:

```xml
<PropertyGroup>
  <PublishAot>true</PublishAot>
</PropertyGroup>
```

```powershell
dotnet publish -c Release -r linux-x64
```

| Benefit | Trade-off |
| --- | --- |
| Startup in milliseconds; good for CLIs, serverless and scale-to-zero | No runtime code generation (`Reflection.Emit`), and reflection is limited to what the trimmer can see |
| Smaller memory footprint and a smaller deployment (no runtime install) | Libraries must be trim- and AOT-compatible; the build reports warnings for those that are not |
| No JIT warmup, so performance is predictable from the first request | Build per OS and architecture; publishing for another OS needs that OS (or a container) |
| Smaller attack surface | Peak throughput can be lower than a JIT with Dynamic PGO for long-running servers |
| | In ASP.NET Core, minimal APIs, gRPC and worker services support Native AOT; MVC and Blazor Server do not |

Treat every AOT and trimming warning as an error. JSON source generation (above) and source-generated configuration binding exist largely to make Native AOT practical.

## Performance checklist

- Upgrade to the latest .NET release first, and measure the difference.
- Measure with BenchmarkDotNet (`[MemoryDiagnoser]`, Release build) before and after every change. Keep the benchmark in the repository.
- Find the real hot path with `dotnet-counters` and `dotnet-trace`, not by guessing.
- Make I/O asynchronous end to end; blocking costs more than any micro-optimization saves.
- Remove allocations in hot paths: no LINQ, no closures, no boxing, no substrings there.
- Use `ReadOnlySpan<T>` for parsing and slicing; use `Memory<T>` across `await`.
- Rent large temporary buffers from `ArrayPool<T>`; use `stackalloc` only for small, bounded sizes.
- Prefer `readonly record struct` for small immutable values, and `sealed` classes otherwise.
- Build read-only lookups once with `FrozenDictionary` and `SearchValues`.
- Use System.Text.Json source generation, and reuse `JsonSerializerOptions`.
- Use `[LoggerMessage]` source-generated logging in hot paths.
- Check that Server GC (with DATAS) suits the workload, and measure before opting out.
- Consider Native AOT for startup-sensitive workloads, after checking library compatibility.

## References

- [BenchmarkDotNet](https://benchmarkdotnet.org/)
- [Memory- and span-related types](https://learn.microsoft.com/en-us/dotnet/standard/memory-and-spans/)
- [`Memory<T>` and `Span<T>` usage guidelines](https://learn.microsoft.com/en-us/dotnet/standard/memory-and-spans/memory-t-usage-guidelines)
- [ref structure types](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/ref-struct)
- [stackalloc expression](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/stackalloc)
- [`ArrayPool<T>` API reference](https://learn.microsoft.com/en-us/dotnet/api/system.buffers.arraypool-1)
- [`FrozenDictionary<TKey,TValue>` API reference](https://learn.microsoft.com/en-us/dotnet/api/system.collections.frozen.frozendictionary-2)
- [`SearchValues<T>` API reference](https://learn.microsoft.com/en-us/dotnet/api/system.buffers.searchvalues-1)
- [Custom interpolated string handlers](https://learn.microsoft.com/en-us/dotnet/csharp/advanced-topics/performance/interpolated-string-handler)
- [Source generation in System.Text.Json](https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/source-generation)
- [Fundamentals of garbage collection](https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/fundamentals)
- [The large object heap on Windows systems](https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/large-object-heap)
- [Workstation and server garbage collection](https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/workstation-server-gc)
- [Dynamic adaptation to application sizes (DATAS)](https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/datas)
- [Runtime configuration options for garbage collection](https://learn.microsoft.com/en-us/dotnet/core/runtime-config/garbage-collector)
- [dotnet-counters](https://learn.microsoft.com/en-us/dotnet/core/diagnostics/dotnet-counters)
- [dotnet-trace](https://learn.microsoft.com/en-us/dotnet/core/diagnostics/dotnet-trace)
- [Native AOT deployment](https://learn.microsoft.com/en-us/dotnet/core/deploying/native-aot/)
- [ASP.NET Core support for Native AOT](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/native-aot)
