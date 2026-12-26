---
sidebar_position: 6
description: Multithreading in C# and .NET covering Thread, the thread pool, Task.Run, Parallel loops, PLINQ, lock and System.Threading.Lock, Interlocked, SemaphoreSlim, concurrent collections, channels, cancellation and the pitfalls behind races and deadlocks.
author: ShigureDD
tags:
  - C#
  - .NET
keywords:
  - c# multithreading
  - thread vs task
  - parallel.for plinq
  - system.threading.lock
  - interlocked
  - concurrentdictionary
  - system.threading.channels
  - aggregateexception
last_update:
  date: 2026/12/24 GMT+8
  author: ShigureDD
---

# Multithreading in C#

Multithreading means running code on more than one thread at the same time, so that CPU-heavy work uses every core instead of one. .NET gives you several layers for this: raw `Thread` objects, the shared thread pool, `Task.Run`, the `Parallel` class and PLINQ. On top of that you need tools that keep shared state correct: `lock`, `Interlocked`, `SemaphoreSlim`, concurrent collections and channels.

This page is the CPU-bound companion to [Async and await](/docs/programming-langauge/c-sharp/async-await), which covers I/O. Every example is a complete .NET 10 file-based app: save it under the file name shown and run it with `dotnet run <file>.cs`, for example `dotnet run threads.cs`. File-based apps and `dotnet new console` projects both enable implicit usings (`System`, `System.Linq`, `System.Threading`, `System.Threading.Tasks` and a few more), so each example only lists the extra namespaces it needs, and it also runs unchanged as `Program.cs` in a console project. The outputs below come from the .NET 10 SDK (10.0.403, runtime 10.0.14) on a 16-core Windows machine. Timings and race results will differ on your machine.

Checked against the official docs in December 2026.

## CPU-bound threads vs I/O-bound async

| Work | Bottleneck | Tool | Why |
| --- | --- | --- | --- |
| Image resize, hashing, parsing a large file in memory, number crunching | CPU | `Parallel.For`, PLINQ, `Task.Run` | More threads means more cores doing work |
| HTTP calls, database queries, file and socket reads | Waiting on a device or network | `async` / `await` | Waiting needs no thread at all |
| Many async calls that must be capped | Downstream capacity | `Parallel.ForEachAsync`, `SemaphoreSlim` | Concurrency without blocking threads |

The first question is always: what is the code waiting for? Wrapping an I/O call in `Task.Run` does not make it faster. It only moves the waiting to a pool thread that now sits idle. Use the async API directly and keep threads for computation.

## Thread: the raw building block

A `Thread` is an operating system thread that you create and own. Use one when you need full control: a long-running loop for the whole process lifetime, a specific name for debugging, or a thread-affine API such as an STA COM component. For short work items, the thread pool reuses a small set of threads and is much cheaper than creating new ones.

```csharp title="threads.cs"
// A dedicated thread: you own its lifetime, name and background flag.
var worker = new Thread(() =>
{
    Thread.Sleep(100); // simulate long blocking work
    Console.WriteLine($"{Thread.CurrentThread.Name}: pool thread = {Thread.CurrentThread.IsThreadPoolThread}");
})
{
    Name = "report-writer",
    IsBackground = true, // a background thread does not keep the process alive
};
worker.Start();
worker.Join(); // block until the thread finishes

// The thread pool: reuse a small set of threads for short work items.
int onPool = 0;
using var done = new CountdownEvent(8);
for (int i = 0; i < 8; i++)
    ThreadPool.QueueUserWorkItem(_ =>
    {
        if (Thread.CurrentThread.IsThreadPoolThread) Interlocked.Increment(ref onPool);
        done.Signal();
    });
done.Wait();
Console.WriteLine($"work items that ran on pool threads: {onPool}/8");
Console.WriteLine($"processors: {Environment.ProcessorCount}, pool threads now: {ThreadPool.ThreadCount}");
```

Output: `report-writer: pool thread = False`, `work items that ran on pool threads: 8/8` and `processors: 16, pool threads now: 4`. Gotchas:

- A new `Thread` is a foreground thread by default, and the process does not exit until every foreground thread finishes. Thread pool threads are always background threads.
- `Thread.Abort` throws `PlatformNotSupportedException` on every .NET implementation except .NET Framework, and is marked obsolete (SYSLIB0006) since .NET 5. Stop a thread with a `CancellationToken` instead.
- The pool adds threads gradually. Code that blocks pool threads for a long time (sleeping, waiting on locks, `.Result`) starves everything else that shares the pool.

## Task.Run and exceptions

`Task.Run` queues a delegate to the thread pool and gives you a `Task` or `Task<T>` back. You can await it, combine it with other tasks and read its result. This is the normal way to push CPU work off a UI thread or to run a few independent computations side by side.

```csharp title="taskrun.cs"
// CPU-bound work moved off the calling thread. Task<T> carries the result.
Task<int> primes = Task.Run(() => Enumerable.Range(2, 2_000_000).Count(IsPrime));
Console.WriteLine($"primes from 2 to 2,000,001: {await primes}");

// await rethrows the original exception; Wait() and Result wrap it.
Task failing = Task.Run(() => throw new InvalidOperationException("boom"));
try { failing.Wait(); }
catch (AggregateException ex) { Console.WriteLine($"Wait(): AggregateException wrapping {ex.InnerException!.Message}"); }
try { await failing; }
catch (InvalidOperationException ex) { Console.WriteLine($"await: InvalidOperationException {ex.Message}"); }

// Several failures: await shows the first, Task.Exception holds all of them.
Task all = Task.WhenAll(
    Task.Run(() => throw new InvalidOperationException("A")),
    Task.Run(() => throw new ArgumentException("B")));
try { await all; }
catch (Exception first)
{
    var messages = all.Exception!.InnerExceptions.Select(e => e.Message);
    Console.WriteLine($"first: {first.Message}, all: {string.Join(", ", messages)}");
}

static bool IsPrime(int n)
{
    if (n < 2) return false;
    for (int d = 2; d * d <= n; d++) if (n % d == 0) return false;
    return true;
}
```

Output: `primes from 2 to 2,000,001: 148933`, `Wait(): AggregateException wrapping boom`, `await: InvalidOperationException boom` and `first: A, all: A, B`. Gotchas:

- `.Wait()`, `.Result` and `Task.WaitAll` throw `AggregateException`, because one task can hold several errors. `await` unwraps it and throws the first inner exception. Call `ex.Flatten()` when tasks are nested inside tasks.
- An exception in a task that nobody awaits or observes does not crash the process and never reaches your code. The runtime only raises the `TaskScheduler.UnobservedTaskException` event when the faulted task is garbage collected, which can be much later or never. Always await, or at least keep the task and inspect it. This also applies to fire-and-forget `Task.Run` calls in ASP.NET Core. In ASP.NET Core, wrapping request work in `Task.Run` only adds a thread hop.

## Parallel.For, Parallel.ForEach and PLINQ

The `Parallel` class splits a loop across pool threads and blocks until every iteration finishes. PLINQ (`AsParallel()` or `ParallelEnumerable`) does the same for LINQ queries. Both fit data parallelism: the same independent operation applied to many items.

```csharp title="parallel.cs"
using System.Diagnostics;

const int N = 3_000_000;
var sw = Stopwatch.StartNew();
int sequential = 0;
for (int i = 0; i < N; i++) if (IsPrime(i)) sequential++;
Console.WriteLine($"for loop:     {sequential} primes in {sw.ElapsedMilliseconds} ms");

sw.Restart();
int total = 0;
Parallel.For(0, N,
    () => 0,                                       // localInit: one counter per worker
    (i, _, local) => IsPrime(i) ? local + 1 : local,
    local => Interlocked.Add(ref total, local));   // localFinally: merge once per worker
Console.WriteLine($"Parallel.For: {total} primes in {sw.ElapsedMilliseconds} ms");

sw.Restart();
int plinq = ParallelEnumerable.Range(0, N).Count(IsPrime);
Console.WriteLine($"PLINQ:        {plinq} primes in {sw.ElapsedMilliseconds} ms");

// Parallel.ForEach over a collection, with a cap on worker count.
string[] files = ["a.csv", "b.csv", "c.csv", "d.csv", "e.csv", "f.csv"];
int processed = 0;
Parallel.ForEach(files, new ParallelOptions { MaxDegreeOfParallelism = 2 }, file =>
{
    Thread.Sleep(50); // pretend to parse the file
    Interlocked.Increment(ref processed);
});
Console.WriteLine($"Parallel.ForEach processed {processed} files");

static bool IsPrime(int n)
{
    if (n < 2) return false;
    for (int d = 2; d * d <= n; d++) if (n % d == 0) return false;
    return true;
}
```

```text
for loop:     216816 primes in 485 ms
Parallel.For: 216816 primes in 41 ms
PLINQ:        216816 primes in 58 ms
Parallel.ForEach processed 6 files
```

Gotchas:

- The body runs on many threads at once. Writing to a shared `int` or `List<T>` without synchronization loses data. The `localInit` / `localFinally` overload gives each worker its own counter and merges once, which avoids contention on every iteration. Very small bodies can run slower in parallel because scheduling costs more than the work, so measure.
- For `Parallel.For` and `Parallel.ForEach`, `MaxDegreeOfParallelism` defaults to -1 (no limit; the scheduler decides). Set it when the work also uses a limited resource.
- PLINQ does not keep source order unless you add `.AsOrdered()`. An exception in any iteration stops the loop once the running iterations finish, and all exceptions arrive as one `AggregateException`.

## Parallel.ForEachAsync for async bodies

`Parallel.ForEach` with an async lambda is a bug: the lambda becomes `async void` and the loop returns before the work finishes. `Parallel.ForEachAsync` (added in .NET 6) takes a `Func` that returns a `ValueTask`, awaits every body and caps how many run at once.

```csharp title="foreachasync.cs"
using System.Diagnostics;

int inFlight = 0, peak = 0;
var sw = Stopwatch.StartNew();
await Parallel.ForEachAsync(
    Enumerable.Range(1, 12),
    new ParallelOptions { MaxDegreeOfParallelism = 4 },
    async (id, ct) =>
    {
        int now = Interlocked.Increment(ref inFlight);
        int seen;
        while (now > (seen = Volatile.Read(ref peak)) &&
               Interlocked.CompareExchange(ref peak, now, seen) != seen) { }
        await Task.Delay(100, ct); // stands in for an HTTP call
        Interlocked.Decrement(ref inFlight);
    });
long rounded = (long)Math.Round(sw.Elapsed.TotalMilliseconds / 100) * 100;
Console.WriteLine($"12 calls, peak in flight = {peak}, elapsed ~{rounded} ms");
```

Output: `12 calls, peak in flight = 4, elapsed ~300 ms`. Twelve 100 ms calls, four at a time, take about three rounds. Unlike `Parallel.For`, the default limit for `ForEachAsync` is `Environment.ProcessorCount`, which is rarely the right number for I/O. Pick a value the downstream service can handle.

## Shared state: lock, Lock and Interlocked

`count++` is three steps: read, add, write. Two threads can read the same value and both write back the same result, so one increment is lost. The program below runs four million increments in four ways.

```csharp title="race.cs"
const int Workers = 4, PerWorker = 1_000_000;
int unsafeCount = 0, monitorCount = 0, lockCount = 0, atomicCount = 0;
object monitorGate = new();
Lock lockGate = new(); // System.Threading.Lock, .NET 9+

Run(() => unsafeCount++);                                   // data race
Run(() => { lock (monitorGate) { monitorCount++; } });      // classic Monitor-based lock
Run(() => { lock (lockGate) { lockCount++; } });            // C# 13 lock on a Lock object
Run(() => Interlocked.Increment(ref atomicCount));          // lock-free atomic add

Console.WriteLine($"expected:    {Workers * PerWorker}");
Console.WriteLine($"no sync:     {unsafeCount}");
Console.WriteLine($"lock object: {monitorCount}");
Console.WriteLine($"lock Lock:   {lockCount}");
Console.WriteLine($"Interlocked: {atomicCount}");

static void Run(Action increment)
{
    Task[] tasks = Enumerable.Range(0, Workers)
        .Select(_ => Task.Run(() => { for (int i = 0; i < PerWorker; i++) increment(); }))
        .ToArray();
    Task.WaitAll(tasks);
}
```

Output: `expected: 4000000`, `no sync: 1299433`, and exactly 4000000 for `lock object`, `lock Lock` and `Interlocked`. The unsynchronized count changed on every run (1,299,433, then 1,462,048, 923,972 and 1,104,526). The other three were always exact.

- **`lock`** works on any reference type and compiles to `Monitor.Enter` / `Monitor.Exit` in a `try`/`finally`. Lock a private, dedicated object, never `this`, a `Type` or a string.
- **`System.Threading.Lock`** arrived in .NET 9. In C# 13 the compiler recognizes it, and `lock (lockGate)` becomes `using (lockGate.EnterScope())`. The docs recommend it for new code on .NET 9 and later. If you convert a `Lock` to `object` and lock that, you fall back to `Monitor`, and the compiler warns about it with CS9216.
- **`Interlocked`** gives atomic operations on a single variable (`Increment`, `Add`, `Exchange`, `CompareExchange`). It is the fastest option, but it cannot protect two fields that must change together. Use a lock for that.
- You cannot `await` inside a `lock` block (compiler error CS1996). Use `SemaphoreSlim` instead.

## SemaphoreSlim: async locking and throttling

`SemaphoreSlim` lets up to N callers in at once. With a count of 1 it is an async-friendly mutex: callers wait with `await WaitAsync()` instead of blocking a thread. With a larger count it throttles access to a shared resource.

```csharp title="semaphore.cs"
var cache = new TokenCache();
string[] tokens = await Task.WhenAll(Enumerable.Range(0, 10).Select(_ => cache.GetAsync()));
Console.WriteLine($"10 callers, {tokens.Distinct().Count()} distinct token, refreshes = {cache.Refreshes}");

internal sealed class TokenCache
{
    private readonly SemaphoreSlim _gate = new(1, 1); // count 1 = async mutex
    private string? _token;

    public int Refreshes { get; private set; }

    public async Task<string> GetAsync(CancellationToken ct = default)
    {
        await _gate.WaitAsync(ct); // a lock statement cannot contain await
        try
        {
            if (_token is null)
            {
                await Task.Delay(100, ct); // pretend to call an identity provider
                _token = $"token-{Guid.NewGuid():N}"[..14];
                Refreshes++;
            }
            return _token;
        }
        finally
        {
            _gate.Release();
        }
    }
}
```

Output: `10 callers, 1 distinct token, refreshes = 1`. Gotchas: always `Release()` in `finally`, or one exception leaves the gate closed forever. `SemaphoreSlim` is not reentrant, so a method that already holds it and calls itself deadlocks. Pass the `CancellationToken` to `WaitAsync` so waiting callers can give up.

## Concurrent collections

`Dictionary<TKey,TValue>`, `List<T>` and `Queue<T>` are not safe for concurrent writes. `System.Collections.Concurrent` provides `ConcurrentDictionary`, `ConcurrentQueue`, `ConcurrentStack` and `ConcurrentBag`, which handle their own synchronization.

```csharp title="collections.cs"
using System.Collections.Concurrent;

// ConcurrentDictionary: atomic per-key updates from many threads.
string[] words = "the quick fox and the lazy dog and the cat".Split(' ');
var counts = new ConcurrentDictionary<string, int>();
Parallel.For(0, 1_000, _ => { foreach (string w in words) counts.AddOrUpdate(w, 1, (_, old) => old + 1); });
Console.WriteLine($"the = {counts["the"]}, and = {counts["and"]}, fox = {counts["fox"]}");

// GetOrAdd may run the factory more than once under contention. Wrap it in Lazy<T>.
int factoryRuns = 0;
var cache = new ConcurrentDictionary<string, Lazy<string>>();
Parallel.For(0, 100, i =>
{
    _ = cache.GetOrAdd("config", key => new Lazy<string>(() =>
    {
        Interlocked.Increment(ref factoryRuns);
        Thread.Sleep(20); // expensive load
        return $"{key}-loaded";
    })).Value;
});
Console.WriteLine($"Lazy factory runs: {factoryRuns}");

// ConcurrentQueue: many writers, then drain without a lock in user code.
var queue = new ConcurrentQueue<int>();
Parallel.For(0, 500, i => queue.Enqueue(i));
int sum = 0;
while (queue.TryDequeue(out int item)) sum += item;
Console.WriteLine($"dequeued sum = {sum}");
```

Output: `the = 3000, and = 2000, fox = 1000`, `Lazy factory runs: 1` and `dequeued sum = 124750`. Gotchas:

- Each single call is thread-safe, but a sequence of calls is not. `if (!dict.ContainsKey(k)) dict[k] = v;` is still a race; use `GetOrAdd`, `AddOrUpdate` or `TryAdd`.
- The docs state that the `GetOrAdd` value factory runs outside the dictionary's locks and may be called several times for the same key. Only one result is stored. `Lazy<T>` makes the expensive work run once.
- Enumerating a `ConcurrentDictionary` is safe during writes, but it is not a moment-in-time snapshot.

## Producer and consumer with channels

`System.Threading.Channels` is a thread-safe, async-first queue. Producers write, consumers read, and a bounded channel applies backpressure: when the buffer is full, `WriteAsync` waits instead of letting memory grow. It replaces most uses of the older `BlockingCollection<T>`, which blocks threads.

```csharp title="channels.cs"
using System.Threading.Channels;

var channel = Channel.CreateBounded<int>(new BoundedChannelOptions(capacity: 10)
{
    FullMode = BoundedChannelFullMode.Wait, // producers wait when the buffer is full
});

// Two producers, for example two network listeners.
Task[] producers = Enumerable.Range(0, 2).Select(p => Task.Run(async () =>
{
    for (int i = 1; i <= 50; i++) await channel.Writer.WriteAsync(p * 1000 + i);
})).ToArray();

// Three consumers doing CPU work on pool threads.
long total = 0;
int handled = 0;
Task[] consumers = Enumerable.Range(0, 3).Select(_ => Task.Run(async () =>
{
    await foreach (int item in channel.Reader.ReadAllAsync())
    {
        Interlocked.Add(ref total, item);
        Interlocked.Increment(ref handled);
    }
})).ToArray();

try
{
    await Task.WhenAll(producers);
    channel.Writer.Complete(); // no more items: consumers finish their loops
}
catch (Exception ex)
{
    channel.Writer.Complete(ex); // pass the failure to the consumers
}
await Task.WhenAll(consumers);
Console.WriteLine($"handled {handled} items, total = {total}");
```

Output: `handled 100 items, total = 52550`. Gotchas: if nobody calls `Writer.Complete()`, `ReadAllAsync` waits forever. An unbounded channel (`Channel.CreateUnbounded`) never applies backpressure, so a slow consumer turns into a memory leak. Set `SingleReader` or `SingleWriter` only when it is really true; it enables faster internals.

## Cancellation

Cancellation in .NET is cooperative. A `CancellationTokenSource` signals, and the running code checks the token at safe points and stops. Nothing kills a thread from outside.

```csharp title="cancel.cs"
// 1. Cooperative cancellation in a long CPU loop.
using var cts = new CancellationTokenSource(TimeSpan.FromMilliseconds(200));
Task work = Task.Run(() =>
{
    while (true)
    {
        cts.Token.ThrowIfCancellationRequested(); // check at a safe point
        Thread.SpinWait(1_000);                   // one slice of CPU work
    }
}, cts.Token);
try { await work; }
catch (OperationCanceledException) { Console.WriteLine($"task status: {work.Status}"); }

// 2. Parallel loops stop when the token in ParallelOptions is cancelled.
using var stop = new CancellationTokenSource();
try
{
    Parallel.For(0, 1_000_000, new ParallelOptions { CancellationToken = stop.Token }, i =>
    {
        if (i == 1_000) stop.Cancel();
        Thread.SpinWait(100);
    });
}
catch (OperationCanceledException) { Console.WriteLine("Parallel.For was cancelled"); }
```

Output: `task status: Canceled` and `Parallel.For was cancelled`. Gotchas: the token passed to `Task.Run` only prevents the delegate from starting; the delegate must check the token itself. Throwing `OperationCanceledException` with the same token marks the task `Canceled` rather than `Faulted`. Dispose `CancellationTokenSource` objects, especially ones with a timeout, and pass tokens on to every API that accepts one.

## Deadlocks

A deadlock is two pieces of code each waiting for something the other holds. Two patterns cause almost all of them in C#:

- **Lock ordering.** Thread 1 takes lock A then B, thread 2 takes B then A. Each holds one and waits forever for the other. Fix it by always taking locks in the same global order, by holding only one lock at a time, or by using `Monitor.TryEnter` with a timeout so the failure is visible.
- **Sync over async.** Calling `.Result`, `.Wait()` or `.GetAwaiter().GetResult()` on an unfinished task while running on a single-threaded `SynchronizationContext` (WPF, WinForms, MAUI, classic ASP.NET). The continuation needs the thread that is blocked waiting for it. ASP.NET Core and console apps have no such context, so they can starve the thread pool instead of deadlocking. The fix is the same: `await` all the way up. [Async and await](/docs/programming-langauge/c-sharp/async-await) explains this in detail.

## Which tool when

| Need | Use | Avoid |
| --- | --- | --- |
| Long-lived dedicated worker, thread-affine API | `new Thread { IsBackground = true }` | Many short-lived threads |
| One CPU-bound job off the UI thread | `Task.Run` | `Task.Run` around I/O |
| Same CPU work over many items | `Parallel.For` / `Parallel.ForEach` | Async lambdas in `Parallel.ForEach` |
| CPU-bound LINQ query | PLINQ (`AsParallel()`) | PLINQ for tiny collections |
| Async work over many items with a cap | `Parallel.ForEachAsync` | Unbounded `Task.WhenAll` over thousands of items |
| Protect several fields that change together | `lock` (a `Lock` object on .NET 9+) | `await` inside the lock |
| Single counter or flag | `Interlocked` | `volatile` plus `++` |
| Critical section that contains `await`, or throttling | `SemaphoreSlim` | `lock`, `Monitor` |
| Shared dictionary or queue | `ConcurrentDictionary`, `ConcurrentQueue` | `Dictionary` with ad-hoc locks everywhere |
| Pipeline of producers and consumers | `Channel<T>` (bounded) | Busy-wait loops, `BlockingCollection<T>` in async code |
| Stop work early | `CancellationToken` | `Thread.Abort`, shared bool flags |

## Common pitfalls

| Pitfall | Symptom | Fix |
| --- | --- | --- |
| Unsynchronized `++` or `List<T>.Add` from many threads | Wrong totals, occasional `IndexOutOfRangeException` | `Interlocked`, `lock` or a concurrent collection |
| Blocking on `.Result` / `.Wait()` | Deadlock in UI apps, thread-pool starvation in servers | `await` |
| `Parallel.ForEach` with an `async` lambda | Loop ends before the work; lost exceptions | `Parallel.ForEachAsync` |
| `lock (this)` or `lock ("name")` | Unrelated code can take the same lock | Private dedicated lock object |
| Check-then-act on a concurrent collection | Duplicate work or lost updates | `GetOrAdd`, `AddOrUpdate`, `TryAdd` |
| Never calling `Writer.Complete()` | Consumers hang forever | Call `Writer.Complete()` after the producers finish and `Writer.Complete(ex)` in the `catch` |
| Parallelizing tiny loop bodies | Slower than the plain loop | Measure, or batch the work |

## References

- [Managed threading basics](https://learn.microsoft.com/en-us/dotnet/standard/threading/managed-threading-basics)
- [The managed thread pool](https://learn.microsoft.com/en-us/dotnet/standard/threading/the-managed-thread-pool)
- [Data parallelism (Task Parallel Library)](https://learn.microsoft.com/en-us/dotnet/standard/parallel-programming/data-parallelism-task-parallel-library)
- [Introduction to PLINQ](https://learn.microsoft.com/en-us/dotnet/standard/parallel-programming/introduction-to-plinq)
- [Exception handling (Task Parallel Library)](https://learn.microsoft.com/en-us/dotnet/standard/parallel-programming/exception-handling-task-parallel-library)
- [`Parallel.ForEachAsync` API reference](https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.parallel.foreachasync?view=net-10.0)
- [`ParallelOptions.MaxDegreeOfParallelism` API reference](https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.paralleloptions.maxdegreeofparallelism?view=net-10.0)
- [The lock statement](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/statements/lock)
- [`System.Threading.Lock` API reference](https://learn.microsoft.com/en-us/dotnet/api/system.threading.lock?view=net-10.0)
- [What's new in C# 13](https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-13)
- [`Interlocked` API reference](https://learn.microsoft.com/en-us/dotnet/api/system.threading.interlocked?view=net-10.0)
- [`SemaphoreSlim` API reference](https://learn.microsoft.com/en-us/dotnet/api/system.threading.semaphoreslim?view=net-10.0)
- [Thread-safe collections](https://learn.microsoft.com/en-us/dotnet/standard/collections/thread-safe/)
- [`ConcurrentDictionary.GetOrAdd` API reference](https://learn.microsoft.com/en-us/dotnet/api/system.collections.concurrent.concurrentdictionary-2.getoradd?view=net-10.0)
- [System.Threading.Channels library](https://learn.microsoft.com/en-us/dotnet/core/extensions/channels)
- [Cancellation in managed threads](https://learn.microsoft.com/en-us/dotnet/standard/threading/cancellation-in-managed-threads)
- [Thread.Abort is obsolete (.NET 5 breaking change)](https://learn.microsoft.com/en-us/dotnet/core/compatibility/core-libraries/5.0/thread-abort-obsolete)
- [File-based apps](https://learn.microsoft.com/en-us/dotnet/core/sdk/file-based-apps)
