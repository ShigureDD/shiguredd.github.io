---
sidebar_position: 6
description: C# 與 .NET 多執行緒入門，涵蓋 Thread、執行緒集區、Task.Run、Parallel 迴圈、PLINQ、lock 與 System.Threading.Lock、Interlocked、SemaphoreSlim、並行集合、Channel、取消機制，以及導致競爭條件和死鎖的常見陷阱。
author: ShigureDD
tags:
  - C#
  - .NET
keywords:
  - c# multithreading
  - c# 多執行緒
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

# C# 多執行緒

多執行緒是指同時在多於一條執行緒上執行程式碼，令 CPU 密集的工作可以用盡所有核心，而不是只用一個。.NET 提供幾個層次：原始的 `Thread` 物件、共用的執行緒集區、`Task.Run`、`Parallel` 類別和 PLINQ。除此之外，你還需要一些工具來保持共用狀態正確：`lock`、`Interlocked`、`SemaphoreSlim`、並行集合和 Channel。

本頁是 [Async 與 await](/docs/programming-langauge/c-sharp/async-await) 的 CPU 密集篇，該頁負責 I/O。每個範例都是完整的 .NET 10 檔案式應用程式（file-based app）：以標示的檔名儲存，再用 `dotnet run <file>.cs` 執行，例如 `dotnet run threads.cs`。檔案式應用程式和 `dotnet new console` 專案都會啟用隱含 using（`System`、`System.Linq`、`System.Threading`、`System.Threading.Tasks` 等），所以每個範例只列出額外需要的命名空間，而且放進主控台專案的 `Program.cs` 也可以原封不動地執行。以下輸出來自 .NET 10 SDK（10.0.403，執行階段 10.0.14），在一部 16 核心的 Windows 電腦上執行。你機器上的耗時和競爭結果會有所不同。

已於 2026 年 12 月對照官方文件核實。

## CPU 密集的執行緒與 I/O 密集的 async

| 工作 | 瓶頸 | 工具 | 原因 |
| --- | --- | --- | --- |
| 縮放圖片、計算雜湊、在記憶體中解析大型檔案、數值運算 | CPU | `Parallel.For`、PLINQ、`Task.Run` | 執行緒越多，做事的核心越多 |
| HTTP 呼叫、資料庫查詢、檔案及 socket 讀取 | 等待裝置或網絡 | `async` / `await` | 等待本身完全不需要執行緒 |
| 大量需要設上限的 async 呼叫 | 下游的承載能力 | `Parallel.ForEachAsync`、`SemaphoreSlim` | 有並發但不阻塞執行緒 |

第一個問題永遠是：這段程式碼在等甚麼？把 I/O 呼叫包在 `Task.Run` 裏不會令它變快，只會把等待搬到一條集區執行緒上，讓它閒置空等。請直接使用 async API，把執行緒留給運算。

## Thread：最原始的基本單位

`Thread` 是由你建立和擁有的作業系統執行緒。需要完全掌控時才用它：例如整個程序生命週期都在跑的長期迴圈、為了除錯而指定名稱，或者需要綁定執行緒的 API（例如 STA COM 元件）。至於短小的工作項目，執行緒集區會重用一小組執行緒，比建立新執行緒便宜得多。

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

輸出：`report-writer: pool thread = False`、`work items that ran on pool threads: 8/8` 和 `processors: 16, pool threads now: 4`。注意事項：

- 新建的 `Thread` 預設是前景執行緒，程序要等所有前景執行緒結束才會退出。執行緒集區的執行緒一定是背景執行緒。
- 除了 .NET Framework 之外，`Thread.Abort` 在所有 .NET 實作上都會拋出 `PlatformNotSupportedException`，而且自 .NET 5 起已標示為過時（SYSLIB0006）。要停止執行緒，請改用 `CancellationToken`。
- 集區是逐步增加執行緒的。長時間阻塞集區執行緒的程式碼（sleep、等候鎖、`.Result`）會餓死所有共用同一個集區的其他工作。

## Task.Run 與例外

`Task.Run` 把委派排進執行緒集區，並交回一個 `Task` 或 `Task<T>`。你可以 await 它、把它和其他工作組合，以及讀取結果。這是把 CPU 工作移離 UI 執行緒，或同時執行幾個獨立運算的標準做法。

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

輸出：`primes from 2 to 2,000,001: 148933`、`Wait(): AggregateException wrapping boom`、`await: InvalidOperationException boom` 和 `first: A, all: A, B`。注意事項：

- `.Wait()`、`.Result` 和 `Task.WaitAll` 會拋出 `AggregateException`，因為一個工作可以帶有多個錯誤。`await` 會把它拆開，拋出第一個內部例外。工作裏面再包工作時，請呼叫 `ex.Flatten()`。
- 沒有人 await 或檢查的工作，其例外不會令程序崩潰，也永遠不會回到你的程式碼。runtime 只會在出錯的工作被垃圾回收時引發 `TaskScheduler.UnobservedTaskException` 事件，時間可能很遲，甚至永遠不會發生。一定要 await，或者至少保留工作物件並檢查它。這也適用於 ASP.NET Core 裏射後不理的 `Task.Run` 呼叫。在 ASP.NET Core 中，把請求的工作包進 `Task.Run` 只會多一次執行緒切換。

## Parallel.For、Parallel.ForEach 與 PLINQ

`Parallel` 類別把迴圈分拆到多條集區執行緒上，並阻塞到所有迭代完成為止。PLINQ（`AsParallel()` 或 `ParallelEnumerable`）對 LINQ 查詢做同樣的事。兩者都適合資料平行：對大量項目套用同一個互不相干的操作。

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

注意事項：

- 迴圈主體會同時在多條執行緒上執行。在沒有同步的情況下寫入共用的 `int` 或 `List<T>` 會遺失資料。`localInit` / `localFinally` 這個多載讓每個工作執行緒擁有自己的計數器，最後才合併一次，避免每次迭代都爭用。非常細小的迴圈主體平行化後可能更慢，因為排程成本比工作本身還高，所以請實際量度。
- 對 `Parallel.For` 和 `Parallel.ForEach` 而言，`MaxDegreeOfParallelism` 預設為 -1（不設上限，由排程器決定）。當工作同時用到有限的資源時，請設定這個值。
- 除非加上 `.AsOrdered()`，否則 PLINQ 不保證保留來源次序。任何一次迭代出現例外，迴圈會在正在執行的迭代完成後停止，所有例外會合併成一個 `AggregateException` 拋出。

## Parallel.ForEachAsync：處理 async 主體

在 `Parallel.ForEach` 裏使用 async lambda 是一個錯誤：lambda 會變成 `async void`，迴圈會在工作完成前就返回。`Parallel.ForEachAsync`（.NET 6 加入）接受一個回傳 `ValueTask` 的 `Func`，會 await 每個主體，並限制同時執行的數量。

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

輸出：`12 calls, peak in flight = 4, elapsed ~300 ms`。十二個各需 100 毫秒的呼叫，每次四個，大約需要三輪。和 `Parallel.For` 不同，`ForEachAsync` 的預設上限是 `Environment.ProcessorCount`，這對 I/O 而言很少是合適的數字。請按下游服務能承受的程度選擇數值。

## 共用狀態：lock、Lock 與 Interlocked

`count++` 其實是三個步驟：讀取、相加、寫回。兩條執行緒可能讀到同一個值，然後都寫回相同的結果，於是少了一次遞增。以下程式用四種方式執行四百萬次遞增。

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

輸出：`expected: 4000000`、`no sync: 1299433`，而 `lock object`、`lock Lock` 和 `Interlocked` 都剛好是 4000000。沒有同步的計數每次執行都不同（1,299,433，之後是 1,462,048、923,972 和 1,104,526），其餘三個每次都準確無誤。

- **`lock`** 適用於任何參考型別，會編譯成包在 `try`/`finally` 中的 `Monitor.Enter` / `Monitor.Exit`。請鎖定一個私有、專用的物件，切勿鎖定 `this`、`Type` 或字串。
- **`System.Threading.Lock`** 在 .NET 9 推出。C# 13 編譯器會識別它，`lock (lockGate)` 會變成 `using (lockGate.EnterScope())`。官方文件建議在 .NET 9 及之後的新程式碼中使用它。如果把 `Lock` 轉換為 `object` 再鎖定，就會退回使用 `Monitor`，編譯器會為此發出警告 CS9216。
- **`Interlocked`** 為單一變數提供原子操作（`Increment`、`Add`、`Exchange`、`CompareExchange`）。它是最快的選擇，但無法保護兩個必須一起改變的欄位，這種情況請用鎖。
- 不能在 `lock` 區塊內使用 `await`（編譯器錯誤 CS1996），請改用 `SemaphoreSlim`。

## SemaphoreSlim：非同步鎖定與節流

`SemaphoreSlim` 容許最多 N 個呼叫者同時進入。計數為 1 時，它是一個適合 async 的互斥鎖：呼叫者用 `await WaitAsync()` 等候，而不是阻塞執行緒。計數較大時，它可以為共用資源節流。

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

輸出：`10 callers, 1 distinct token, refreshes = 1`。注意事項：一定要在 `finally` 中呼叫 `Release()`，否則一個例外就會令閘門永遠關閉。`SemaphoreSlim` 不可重入，已持有它的方法再呼叫自己會造成死鎖。請把 `CancellationToken` 傳給 `WaitAsync`，讓等候中的呼叫者可以放棄。

## 並行集合

`Dictionary<TKey,TValue>`、`List<T>` 和 `Queue<T>` 都不支援並發寫入。`System.Collections.Concurrent` 提供 `ConcurrentDictionary`、`ConcurrentQueue`、`ConcurrentStack` 和 `ConcurrentBag`，它們會自行處理同步。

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

輸出：`the = 3000, and = 2000, fox = 1000`、`Lazy factory runs: 1` 和 `dequeued sum = 124750`。注意事項：

- 每一次單獨呼叫都是執行緒安全的，但一連串呼叫並不是。`if (!dict.ContainsKey(k)) dict[k] = v;` 仍然有競爭條件；請使用 `GetOrAdd`、`AddOrUpdate` 或 `TryAdd`。
- 官方文件指出，`GetOrAdd` 的值工廠在字典的鎖之外執行，同一個鍵可能被呼叫多次，但只會儲存其中一個結果。`Lazy<T>` 能確保昂貴的工作只執行一次。
- 在寫入期間列舉 `ConcurrentDictionary` 是安全的，但它並不是某一時刻的快照。

## 以 Channel 實現生產者與消費者

`System.Threading.Channels` 是一個執行緒安全、以 async 為先的佇列。生產者寫入，消費者讀取，而有界 Channel 會施加背壓：緩衝區滿了時，`WriteAsync` 會等候，而不是任由記憶體增長。它取代了大部分舊有 `BlockingCollection<T>` 的用途，後者會阻塞執行緒。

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

輸出：`handled 100 items, total = 52550`。注意事項：如果沒有人呼叫 `Writer.Complete()`，`ReadAllAsync` 會永遠等下去。無界 Channel（`Channel.CreateUnbounded`）永遠不會施加背壓，消費者一慢就會變成記憶體洩漏。只有在真的成立時才設定 `SingleReader` 或 `SingleWriter`，這樣可以啟用較快的內部實作。

## 取消

.NET 的取消機制是協作式的。`CancellationTokenSource` 發出訊號，正在執行的程式碼在安全的位置檢查 token 並自行停止。沒有任何東西會從外部殺掉執行緒。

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

輸出：`task status: Canceled` 和 `Parallel.For was cancelled`。注意事項：傳給 `Task.Run` 的 token 只能阻止委派開始執行，委派本身必須自行檢查 token。以同一個 token 拋出 `OperationCanceledException`，工作會被標示為 `Canceled` 而不是 `Faulted`。請 Dispose `CancellationTokenSource` 物件（尤其是設有逾時的），並把 token 傳給每個接受它的 API。

## 死鎖

死鎖是指兩段程式碼各自等待對方持有的東西。在 C# 中，幾乎所有死鎖都來自兩種模式：

- **鎖定次序。** 執行緒 1 先取鎖 A 再取鎖 B，執行緒 2 先取 B 再取 A。雙方各持一把，永遠等待另一把。解決方法是永遠按同一個全域次序取鎖、每次只持有一把鎖，或者使用帶逾時的 `Monitor.TryEnter`，讓失敗變得可見。
- **以同步方式等待非同步。** 在單執行緒的 `SynchronizationContext`（WPF、WinForms、MAUI、傳統 ASP.NET）上，對未完成的工作呼叫 `.Result`、`.Wait()` 或 `.GetAwaiter().GetResult()`。continuation 需要那條正被阻塞、等待它的執行緒。ASP.NET Core 和主控台應用程式沒有這種 context，所以不會死鎖，但可能令執行緒集區飢餓。解決方法一樣：由下至上全程使用 `await`。[Async 與 await](/docs/programming-langauge/c-sharp/async-await) 有詳細說明。

## 何時用哪個工具

| 需求 | 使用 | 避免 |
| --- | --- | --- |
| 長期專用的工作執行緒、需綁定執行緒的 API | `new Thread { IsBackground = true }` | 大量短命的執行緒 |
| 把一項 CPU 密集工作移離 UI 執行緒 | `Task.Run` | 用 `Task.Run` 包住 I/O |
| 對大量項目執行相同的 CPU 工作 | `Parallel.For` / `Parallel.ForEach` | 在 `Parallel.ForEach` 中使用 async lambda |
| CPU 密集的 LINQ 查詢 | PLINQ（`AsParallel()`） | 對極小的集合使用 PLINQ |
| 對大量項目執行有上限的 async 工作 | `Parallel.ForEachAsync` | 對數以千計的項目無上限地 `Task.WhenAll` |
| 保護幾個需要一起改變的欄位 | `lock`（.NET 9+ 使用 `Lock` 物件） | 在鎖內 `await` |
| 單一計數器或旗標 | `Interlocked` | `volatile` 加 `++` |
| 包含 `await` 的臨界區段，或節流 | `SemaphoreSlim` | `lock`、`Monitor` |
| 共用的字典或佇列 | `ConcurrentDictionary`、`ConcurrentQueue` | 到處臨時加鎖的 `Dictionary` |
| 生產者與消費者的管線 | `Channel<T>`（有界） | 忙碌等待迴圈、在 async 程式碼中使用 `BlockingCollection<T>` |
| 提早停止工作 | `CancellationToken` | `Thread.Abort`、共用的 bool 旗標 |

## 常見陷阱

| 陷阱 | 症狀 | 修正 |
| --- | --- | --- |
| 多條執行緒在沒有同步下執行 `++` 或 `List<T>.Add` | 總數錯誤，偶爾出現 `IndexOutOfRangeException` | `Interlocked`、`lock` 或並行集合 |
| 以 `.Result` / `.Wait()` 阻塞 | UI 應用程式死鎖，伺服器執行緒集區飢餓 | `await` |
| 在 `Parallel.ForEach` 中使用 `async` lambda | 迴圈比工作先結束；例外遺失 | `Parallel.ForEachAsync` |
| `lock (this)` 或 `lock ("name")` | 不相干的程式碼可以取得同一把鎖 | 私有的專用鎖物件 |
| 對並行集合先檢查後行動 | 重複工作或更新遺失 | `GetOrAdd`、`AddOrUpdate`、`TryAdd` |
| 從不呼叫 `Writer.Complete()` | 消費者永遠卡住 | 生產者完成後呼叫 `Writer.Complete()`，並在 `catch` 中呼叫 `Writer.Complete(ex)` |
| 把極細小的迴圈主體平行化 | 比普通迴圈更慢 | 先量度，或把工作分批 |

## 參考資料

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
