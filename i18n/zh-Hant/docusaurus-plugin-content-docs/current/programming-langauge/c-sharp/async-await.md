---
sidebar_position: 3
description: 現代 C# 中 async 與 await 的實務用法，涵蓋 Task 與 ValueTask、取消、逾時、ConfigureAwait、Task.WhenAll 與 Task.WhenEach、async streams、Parallel.ForEachAsync、channels、節流及 TimeProvider。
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

# Async 與 await

`async` 和 `await` 讓方法在等待 I/O（HTTP、資料庫、檔案、計時器）時不必佔用執行緒。操作進行期間，執行緒會返回 thread pool 或 UI 迴圈，去處理其他工作。好處在於可擴展性，而不是單純的速度：一個從不阻塞的 web server，用同樣數量的執行緒可以處理多得多的並發請求。

本頁假設你已掌握 [C# 概覽](/docs/programming-langauge/c-sharp/overview) 和 [現代 C#](/docs/programming-langauge/c-sharp/modern-csharp) 的基礎。除非另有標示，以下每段程式碼都已在 .NET 10 SDK（10.0.403）上編譯，並啟用 `<Nullable>enable</Nullable>`、`<TreatWarningsAsErrors>true</TreatWarningsAsErrors>` 和 `<AnalysisLevel>latest-recommended</AnalysisLevel>`。

已於 2026 年 12 月對照官方文件核實。

## 心智模型

- `async` 方法會同步執行，直到遇到第一個尚未完成的操作的 `await`。
- 到那一刻，它會向呼叫者返回一個未完成的 `Task`，並把方法餘下的部分登記為 continuation。
- 被等待的操作完成後，continuation 便會執行：在 UI 應用程式中於擷取到的 `SynchronizationContext` 上執行，在主控台應用程式和 ASP.NET Core 中則於 thread pool 執行緒上執行。
- 方法內拋出的例外會儲存在返回的 task 中，並在有人 await 它時重新拋出。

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

## Task 與 ValueTask

| 返回型別 | 適用情況 | 成本 |
| --- | --- | --- |
| `Task` / `Task<T>` | 幾乎所有 async 方法的預設選擇 | 方法以非同步方式完成時有一次 heap 配置（部分常見結果會被快取） |
| `ValueTask` / `ValueTask<T>` | 通常同步完成的熱路徑，例如快取命中或已緩衝的讀取，而且效能分析顯示這些配置確實有影響 | 同步路徑上沒有配置，但有嚴格的使用規則 |
| `void` | 只限事件處理常式（見 [async void](#async-void)） | 呼叫者無法 await 它，也無法觀察到它的例外 |

典型的 `ValueTask` 用例，是放在緩慢呼叫前面的快取：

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

使用 `ValueTask` 的規則來自 API 文件。`ValueTask` 背後可能是一個 pooled 物件，你使用完之後它會被重用，所以：

- 只 await **一次**。切勿 await 同一個實例兩次。
- 切勿從兩個地方**同時** await 它。
- 在它完成之前，不要讀取 `.Result` 或呼叫 `.GetAwaiter().GetResult()`。
- 如果你需要做上述任何一件事（儲存它、await 兩次、傳給 `Task.WhenAll`），先呼叫一次 `.AsTask()`，然後使用得到的 `Task`。

簡單規則：`var price = await cache.GetAsync(sku, ct);` 永遠安全。任何更花巧的用法都需要 `.AsTask()`。

## 由頭到尾都用 async

一旦呼叫鏈是非同步的，就要一直保持非同步，直到入口點（`Main`、controller action、minimal API handler、事件處理常式）。用 `.Result`、`.Wait()` 或 `.GetAwaiter().GetResult()` 阻塞等待 task，會引起兩種不同的問題。

**配合 `SynchronizationContext` 時出現死鎖。** WPF、WinForms、MAUI 和傳統 ASP.NET（System.Web）都有一個 context，會在某一條特定執行緒上執行 continuation。如果那條執行緒在 `.Result` 上阻塞，本來可以完成該 task 的 continuation 會被排到同一條已阻塞的執行緒上，雙方都無法前進。

```csharp
// UI event handler on the UI thread: deadlocks.
string text = client.GetStringAsync(url).Result; // the UI thread waits here...
// ...but GetStringAsync's continuation needs the UI thread to finish. Nothing moves.
```

**Thread pool 飢餓。** ASP.NET Core 和主控台應用程式沒有 `SynchronizationContext`，所以不會出現經典的死鎖。但阻塞仍然會在整段 I/O 等待期間佔用一條 pool 執行緒。負載上升時，每個請求都阻塞一條執行緒，pool 被耗盡，而 runtime 只會逐步增加執行緒。即使 CPU 使用率很低，延遲仍會急升。`dotnet-counters` 會顯示 thread pool 佇列長度不斷增加，而 CPU 一直維持低水平（見 [效能與記憶體](/docs/programming-langauge/c-sharp/performance)）。

| 建議 | 避免 |
| --- | --- |
| `await task` | `task.Result`、`task.Wait()` |
| `await Task.WhenAll(a, b)` | `Task.WaitAll(a, b)` |
| `await Task.Delay(ms, ct)` | 在 async 程式碼中使用 `Thread.Sleep(ms)` |
| `async Task Main` 或頂層 `await` | 在 `Main` 中使用 `.GetAwaiter().GetResult()` |
| 非同步多載（`ReadAllTextAsync`） | 在 library 內用 `Task.Run` 包裝同步 I/O |

## 取消

每個公開 async 方法都應以 `CancellationToken` 作為最後一個參數，並把它傳給每個接受 token 的呼叫。ASP.NET Core 會提供一個與請求綁定的 token（`HttpContext.RequestAborted`，或 minimal API handler 中的 `CancellationToken` 參數），所以客戶端斷線時，資料庫查詢也會一併停止。

```csharp
public static async Task<int> CountLinesAsync(string path, CancellationToken ct = default)
{
    string text = await File.ReadAllTextAsync(path, ct).ConfigureAwait(false);
    return text.Split('\n', StringSplitOptions.RemoveEmptyEntries).Length;
}
```

取消是協作式的。被取消的操作會拋出 `OperationCanceledException`（或其衍生類別 `TaskCanceledException`）。讓它向上傳播，或在預期會取消的頂層捕捉它。不要在呼叫鏈中途把它吞掉。

### 逾時

有兩種工具，它們做的事情不同。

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

| 技術 | 例外 | 會停止工作嗎？ | 適用於 |
| --- | --- | --- | --- |
| `task.WaitAsync(timeout, ct)`（.NET 6+） | `TimeoutException` | 不會，只停止等待 | 不接受 token 的操作 |
| Linked `CancellationTokenSource` + `CancelAfter` | `OperationCanceledException` | 會，前提是被呼叫方遵守 token | 所有接受 token 的操作（首選） |

例外篩選器 `when (!ct.IsCancellationRequested)` 用來區分「我們的逾時觸發了」和「呼叫者取消了我們」。在 .NET 8 及以後版本，於 async 程式碼中應優先使用 `await cts.CancelAsync()` 而非 `cts.Cancel()`，這樣已登記的 callback 就不會在你的執行緒上同步執行。

## ConfigureAwait(false)

`await` 會擷取目前的 `SynchronizationContext`（或 `TaskScheduler`），並在其上恢復執行。`ConfigureAwait(false)` 的意思是「在任何一條 thread pool 執行緒上恢復即可」。

| 程式碼 | 建議 | 原因 |
| --- | --- | --- |
| 可重用的 library（NuGet 套件、共用 class library） | 每個 await 都加上 `.ConfigureAwait(false)` | Library 無法得知是否存在 UI context；這樣可避免不必要的 context 切換，並保護會阻塞等待的呼叫者 |
| UI 應用程式程式碼（WPF、WinForms、MAUI） | 如果 await 之後的程式碼會存取 UI 控制項，就不要使用 | 你需要回到 UI 執行緒 |
| ASP.NET Core 應用程式程式碼 | 可有可無；大部分團隊都省略 | ASP.NET Core 沒有 `SynchronizationContext`，實際上沒有分別 |
| 測試程式碼（xUnit v3） | 省略 | xUnit1030 analyzer 會標記測試方法中的 `ConfigureAwait(false)` |

`ConfigureAwait(false)` 不能修正阻塞問題。呼叫 `.Result` 的程式碼依然是錯的，只是死鎖的機會較低。

## 並發執行工作

### Task.WhenAll 及其例外

`Task.WhenAll` 會等待每一個 task。如果有多個失敗，`await` 只會重新拋出**第一個**例外。完整清單存放在合併後 task 的 `Exception` 屬性（一個 `AggregateException`）中，所以需要所有錯誤時，要保留對該 task 的參考：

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

輸出：`4. await threw: A failed; all errors: A failed, B failed`。

### Task.WhenEach（.NET 9+）

`Task.WhenEach` 返回一個 `IAsyncEnumerable<Task<T>>`，按完成先後逐個產出 task。它取代了舊有的 `while (tasks.Count > 0) { var t = await Task.WhenAny(tasks); tasks.Remove(t); }` 迴圈，後者的複雜度是平方級。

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

輸出：`2. completion order: item-2, item-3, item-1`。每個產出的 task 都已經完成，所以 `await done` 會立即返回（或拋出該 task 的例外）。

### Parallel.ForEachAsync

`Parallel.ForEachAsync`（.NET 6+）會對一個集合執行 async 主體，並限制並發數量。如果你沒有設定 `MaxDegreeOfParallelism`，預設值是 `Environment.ProcessorCount`，對 I/O 工作而言通常並不合適。應選擇下游服務能承受的數字。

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

六個 200 ms 的呼叫，同時進行三個，大約 400 ms 完成。輸出：`1. fetched 6 items, max in flight = 3, elapsed ~400 ms`。

### 用 SemaphoreSlim 節流

當呼叫來自多個地方（例如多個請求共用同一個 client），`SemaphoreSlim` 可以限制同時執行的數量。一定要在 `finally` 中釋放。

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

| 需要 | 工具 |
| --- | --- |
| 等待一組固定的 task | `Task.WhenAll` |
| 按完成先後處理結果 | `Task.WhenEach` |
| 對集合執行有上限的 async 主體 | `Parallel.ForEachAsync` |
| 限制對共用資源的並發存取 | `SemaphoreSlim` |
| 分離生產者與消費者，並提供 backpressure | `Channel<T>` |
| 把 CPU 密集工作移離 UI 執行緒 | `Task.Run`（ASP.NET Core 中不需要） |

## Async streams

`IAsyncEnumerable<T>` 是一個項目以非同步方式到達的序列，例如 API 的分頁、資料庫的資料列或佇列中的訊息。用 `async` 加 `yield return` 產生它，用 `await foreach` 消費它。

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

`[EnumeratorCancellation]` attribute 把 token 參數與經由 `WithCancellation` 傳入的 token 連接起來。消費者不需要知道這個參數的存在：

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

輸出：`6. stream stopped after ticks 1, 2, 3`。如果沒有這個 attribute，編譯器會發出警告（CS8425），而且來自 `WithCancellation` 的 token 永遠不會到達 iterator。

## Channels：生產者與消費者

`System.Threading.Channels` 是為 async 程式碼設計的程序內、執行緒安全的佇列。**有界** channel 提供 backpressure：滿了的時候，`WriteAsync` 會等待，而不是讓記憶體無限增長。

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

輸出：`5. consumer summed 15`。要點：

- 生產結束時要呼叫 `Writer.Complete()`，否則 `ReadAllAsync` 會永遠等待。
- `await producer` 會把生產者拋出的任何例外浮現出來。如要把失敗傳遞給消費者，呼叫 `Writer.Complete(exception)`。
- `FullMode` 也可以丟棄最新、最舊或正在寫入的項目，適合遙測這類寧可遺失樣本也不要阻塞的場景。
- 在 ASP.NET Core 中，常見模式是一個 singleton channel，由請求處理常式寫入，再由一個 `BackgroundService` 讀取。

## 用 TimeProvider 實現可測試的延遲

`TimeProvider`（.NET 8+）把時鐘和計時器抽象化。注入它，而不是呼叫 `DateTime.UtcNow` 或普通的 `Task.Delay(TimeSpan)`，測試便可以用 `FakeTimeProvider` 即時快進時間（見 [測試 C#](/docs/programming-langauge/c-sharp/testing)）。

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

在正式環境中把 `TimeProvider.System` 註冊為 singleton（`builder.Services.AddSingleton(TimeProvider.System);`）。HTTP client 的真正重試策略，應優先使用 `Microsoft.Extensions.Http.Resilience`，它建基於 Polly，同樣使用 `TimeProvider`。

## async void

`async void` 方法無法被 await，所以呼叫者無法知道它何時完成。從中逃逸的例外會在 `SynchronizationContext` 上拋出，如果沒有 context 則在 thread pool 上拋出，結果令程序崩潰。

規則：

- 只在簽章固定的事件處理常式中使用 `async void`。
- 用 `try`/`catch` 包住整個主體。
- 切勿把 async lambda 傳給型別為 `Action` 的參數；那個 lambda 會變成 `async void`。應尋找接受 `Func<Task>` 的多載。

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

## .NET 11 的 runtime async

.NET 11（2026 年 11 月）加入了 **runtime async**。一般情況下，C# 編譯器會把每個 `async` 方法改寫成一個 state machine 類別。使用 runtime async 時，由 runtime 自行處理暫停和恢復，產生的程式碼更小，stack trace 也更清晰。你的原始碼不需要改變。在 .NET 11 中，runtime libraries 已經以這種方式編譯。至於你自己的程式碼，這是一個需要主動啟用的專案設定（requires .NET 11 SDK，本頁未編譯）：

```xml
<PropertyGroup>
  <TargetFramework>net11.0</TargetFramework>
  <Features>runtime-async=on</Features>
</PropertyGroup>
```

啟用前後都要量度（見 [效能與記憶體](/docs/programming-langauge/c-sharp/performance)）。本頁的建議不會因 runtime async 而改變。

## 常見陷阱

| 陷阱 | 症狀 | 修正 |
| --- | --- | --- |
| 對未完成的 task 使用 `.Result` / `.Wait()` | UI 應用程式死鎖；伺服器出現 thread pool 飢餓 | 一路 `await` 到頂層 |
| `async void` 方法（並非事件處理常式） | 出現例外時程序崩潰；呼叫者無法等待 | 返回 `Task` |
| 把 async lambda 傳給 `Action` 參數 | 與 `async void` 相同 | 使用接受 `Func<Task>` 的多載 |
| 接受了 token 但沒有傳下去 | 已取消的請求仍繼續使用資料庫 | 把 `ct` 傳給每個呼叫 |
| Await 同一個 `ValueTask` 兩次 | 結果錯誤或拋出例外，有時只在高負載下出現 | 只 await 一次，或呼叫 `.AsTask()` |
| 射後不理 `_ = DoAsync();` | 例外消失；關閉時工作中斷 | 使用 channel 加 `BackgroundService`，或 await 它 |
| 只捕捉 `Task.WhenAll` 的第一個例外 | 其他失敗被忽略 | 檢查 `task.Exception.InnerExceptions` |
| 在 ASP.NET Core 中用 `Task.Run` 包住 I/O | 多一次執行緒切換，毫無好處 | 直接呼叫 async API |
| 對數以千計的項目無上限地使用 `Task.WhenAll` | 壓垮下游服務；socket 耗盡 | 使用有上限的 `Parallel.ForEachAsync`，或 `SemaphoreSlim` |
| 從未呼叫 `Writer.Complete()` | 消費者永遠掛起 | 在 `finally` 中完成，或帶例外完成 |
| 邏輯中使用 `DateTime.UtcNow` 和 `Task.Delay(TimeSpan)` | 測試緩慢且不穩定 | 注入 `TimeProvider` |

## 綜合示例

以下完整程式產生了上文引用的輸出。它以 `net10.0` 為目標，啟用 nullable reference types、把警告視為錯誤及 `latest-recommended` analyzers，建置時沒有任何警告。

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

在 .NET 10.0.14 上連續執行三次，輸出完全相同。第 1 行的時間已四捨五入至最接近的 100 ms。

## 參考資料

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
