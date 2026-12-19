---
sidebar_position: 4
description: 以量度為先的現代 C# 效能工作，涵蓋 BenchmarkDotNet、記憶體配置、Span 與 Memory、stackalloc、ArrayPool、value types、FrozenDictionary、SearchValues、JSON source generation、GC 模式、診斷工具及 Native AOT。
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

# 效能與記憶體

現代 .NET 預設已經很快。每個版本都會令 JIT、GC 和基礎 libraries 更快，所以升級 runtime 往往是成本最低的優化。當你真的需要更多時，流程永遠一樣：**先量度，找出熱路徑，在那裏減少工作量和記憶體配置，然後再量度。** 優化不在熱路徑上的程式碼，只會令它更難閱讀。

本頁建基於 [C# 概覽](/docs/programming-langauge/c-sharp/overview) 和 [現代 C#](/docs/programming-langauge/c-sharp/modern-csharp)。在大部分服務中，非阻塞 I/O 比微優化更重要，相關內容見 [Async 與 await](/docs/programming-langauge/c-sharp/async-await)。除非另有標示，以下程式碼都已在 .NET 10 SDK（10.0.403）上編譯，並啟用 nullable reference types 及把警告視為錯誤。

已於 2026 年 12 月對照官方文件核實。

## 先用 BenchmarkDotNet 量度

在迴圈外包一個 `Stopwatch` 得出的數字會誤導人：沒有 warmup、JIT 分層編譯、GC 雜訊和死碼消除都會造成干擾。[BenchmarkDotNet](https://benchmarkdotnet.org/) 會替你處理這些問題。它在獨立程序中執行每個方法，先進行 warmup，再執行多次迭代並報告統計數據。加上 `[MemoryDiagnoser]` 後，它也會報告記憶體配置。

```powershell
dotnet new console -n PerfBench
cd PerfBench
dotnet add package BenchmarkDotNet --version 0.15.8
```

以下 benchmark 用三種方法加總一行 100 個以逗號分隔的整數：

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

一定要對 Release build 進行 benchmark：

```powershell
dotnet run -c Release -- --filter "*CsvSum*"
```

撰寫本頁所用機器的真實輸出：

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

如何解讀：

- `Span` 比 baseline 快約 17%，而且**完全沒有**記憶體配置。`string.Split` 會配置一個陣列加上 100 個子字串（每次呼叫 3,952 bytes）。Span 版本則用 `Range` 值切割原本的字串（`ReadOnlySpan<char>.Split` 需要 .NET 9+）。
- `Linq` 在同一個陣列之上再加一個 enumerator 和一個 delegate，所以慢了 15%。每個請求只做一次的話無關痛癢，放在密集迴圈中就會明顯。
- `Gen0` 是每 1,000 次操作的 gen0 回收次數。配置越少，回收越少；在負載下這比單純的納秒數字更重要。
- `[ShortRunJob]` 只用 3 次迭代以縮短執行時間（這裏約 34 秒），所以 `Error` 欄的數值很闊。在根據細微差異作出決定之前，應移除它，改用預設且更精確的 job。

## 留意記憶體配置

在 heap 上配置很便宜，回收才是成本所在，而每次配置都會令下一次 gen0 回收更快到來。熱路徑中常見的隱藏來源：

| 來源 | 例子 | 較便宜的替代方案 |
| --- | --- | --- |
| Boxing | 把 `int` 或 struct 當作 `object` 傳遞，或透過持有 struct 的介面型別變數呼叫介面方法 | 泛型方法（`T` 受介面約束），或接受該 value type 的多載 |
| Closures | 擷取區域變數或 `this` 的 lambda 會配置一個 closure 物件和一個 delegate | `static` lambda（編譯器會拒絕擷取），或明確傳遞狀態 |
| 熱迴圈中的 LINQ | 每次呼叫都執行 `items.Where(...).Select(...).ToList()` | 普通的 `foreach`，或把 LINQ 留給非熱路徑的程式碼 |
| 迴圈中的字串串接 | `s += part;` 每次都建立新字串（平方級） | `StringBuilder`、`string.Join`、`string.Create` |
| 子字串 | `Substring`、`Split` | 切割 `ReadOnlySpan<char>` |
| `params` 陣列 | `Log("x", a, b)` 會配置一個陣列 | C# 13 的 `params ReadOnlySpan<T>` 多載（許多基礎 library API 已經採用） |
| 用字串插值寫日誌 | `logger.LogInformation($"User {id}")` 即使該等級已停用也會格式化 | `[LoggerMessage]` source-generated 方法 |

字串值得特別一提。像 `$"{name} has {count} items"` 這樣的**插值字串**（C# 10+）會編譯成 `DefaultInterpolatedStringHandler`，直接格式化到一個 pooled 緩衝區，而不會把 `count` boxing。一次性的字串這樣已經足夠。在迴圈中建立字串時，使用 `StringBuilder`：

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

`StringBuilder.Append` 也有插值字串 handler 的多載，所以 `sb.Append($"{key}={value};")` 會直接附加內容，不會建立暫時字串。

## Span、ReadOnlySpan 與 Memory

`Span<T>` 是連續記憶體的一個視圖：可以是陣列的一部分、字串（作為 `ReadOnlySpan<char>`）、stack 記憶體或原生記憶體。切割 span 不會複製，也不會配置記憶體。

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

`Span<T>` 是一個 `ref struct`，所以只能存在於 stack 上。限制如下：

| `ref struct`（例如 `Span<T>`）不能 | 改用 |
| --- | --- |
| 作為 class 或普通 struct 的欄位 | `Memory<T>` / `ReadOnlyMemory<T>` |
| 被 boxing，或儲存在 `object` 或集合中 | `Memory<T>`，或 array segment |
| 被 lambda 或會轉換為 delegate 的 local function 擷取 | 以參數形式傳遞 |
| 跨越 `await` 或 `yield return` 使用（C# 13 允許在 async 方法和 iterator 中、這些點之間使用） | `Memory<T>`，然後在同步區段內使用 `.Span` |
| 作為泛型型別引數，除非該型別參數宣告了 `allows ref struct`（C# 13） | 非泛型的多載 |

官方指引的經驗法則：同步 API 接受 `Span<T>` 或 `ReadOnlySpan<T>`；非同步 API 及任何需要留待之後使用的東西，接受 `Memory<T>` 或 `ReadOnlyMemory<T>`。只要不寫入，就接受唯讀的形式。

## stackalloc

`stackalloc` 在 stack 上配置緩衝區，方法返回時會自動釋放。指派給 `Span<T>` 時，不需要 `unsafe` 程式碼：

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

`FormatId(42)` 返回 `ID-000042`。規則：

- 保持大小細小且有上限（數百 bytes，而不是數 MB）。過大或由使用者控制的大小可能令 stack 溢位並令程序崩潰，而且無法捕捉。
- 大小會變動時，使用門檻值：`Span<byte> buf = length <= 256 ? stackalloc byte[256] : new byte[length];`
- 不要在迴圈內使用 `stackalloc`；記憶體只會在方法返回時釋放。

## ArrayPool

對於大型暫時緩衝區，應從 `ArrayPool<T>.Shared` 租用，而不是自行配置。這對 85,000 bytes 或以上的緩衝區最重要，否則它們會落在 Large Object Heap 上。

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

- `Rent` 可能返回比你要求的**更大**的陣列。要記錄你實際使用的長度。
- 一定要在 `finally` 中歸還陣列，歸還後切勿再存取它。
- 如果緩衝區曾存放機密資料，呼叫 `Return` 時傳入 `clearArray: true`。
- 留意這裏用的是 `ReadAsync` 的 `Memory<byte>` 多載：方法是 async 的，所以 `Span<T>` 不能跨越 `await` 使用。

## Value types：struct、class、record struct

| 種類 | 配置 | 相等比較 | 適用於 |
| --- | --- | --- | --- |
| `class` | Heap，由 GC 回收 | 參考（預設） | 實體、服務、任何大型或長壽的物件 |
| `record`（class） | Heap | 以值為基礎，自動產生 | 不可變的 DTO 和訊息 |
| `struct` | 內嵌（在 stack 上或包含它的物件內） | 逐個欄位比較；除非你實作 `IEquatable<T>`，否則可能退回使用緩慢的 reflection | 細小的值，大約 16 bytes 或以下 |
| `readonly struct` | 內嵌 | 與 `struct` 相同 | 細小的不可變值；編譯器會避免防禦性複製 |
| `readonly record struct` | 內嵌 | 以值為基礎，自動產生且快速 | 細小的不可變值，免費獲得 `Equals`、`GetHashCode` 和 `ToString` |

```csharp
/// <summary>A small immutable value: readonly record struct avoids a heap allocation per instance.</summary>
public readonly record struct Point(double X, double Y)
{
    public double Length => Math.Sqrt(X * X + Y * Y);
}
```

大型 struct 在每次指派和每次呼叫時都會被複製。用 `in` 或 `ref readonly` 傳遞它們，或者改為 class。盡可能把 struct 標記為 `readonly`：編譯器便知道呼叫成員不會修改該值，因而可以省去原本對 `in` 參數和 `readonly` 欄位所做的隱藏防禦性複製。

## FrozenDictionary 與 SearchValues（.NET 8+）

這兩種型別都在建立時多做一次工作，令之後的每次讀取更快。它們適合在啟動時建立、之後只會讀取的資料。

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

- `FrozenDictionary<TKey, TValue>` 和 `FrozenSet<T>`（namespace `System.Collections.Frozen`）會分析鍵值並選擇優化的查找策略。它們的建立速度比 `Dictionary` 慢，而且建立後不能修改。
- `SearchValues<T>` 會為一組固定的值預先計算最快的搜尋方式，在 CPU 支援時使用向量化程式碼。配合 `IndexOfAny`、`ContainsAny` 及類似的 span 方法使用。.NET 9 新增了 `SearchValues<string>`，可一次搜尋多個子字串。
- 兩者都應存放在 `static readonly` 欄位中。每次呼叫都重新建立會白白浪費好處。

## System.Text.Json source generation

`System.Text.Json` 預設在執行時以 reflection 檢查型別。Source generator 則在編譯時產生序列化程式碼：啟動更快、記憶體更少，而且 trimming 和 Native AOT 都需要它。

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

在 ASP.NET Core 中，用 `builder.Services.ConfigureHttpJsonOptions(o => o.SerializerOptions.TypeInfoResolverChain.Insert(0, AppJsonContext.Default));` 註冊該 context。另外要重用 `JsonSerializerOptions` 實例；每次呼叫都建立新實例會丟棄它的 metadata 快取。

## Garbage collection 基礎

.NET GC 是分代式的，因為大部分物件都很早就死亡。

| 區域 | 存放甚麼 | 回收方式 |
| --- | --- | --- |
| Gen0 | 新建立的小型物件 | 非常頻繁，而且成本低 |
| Gen1 | 熬過一次 gen0 回收的物件 | gen0 與 gen2 之間的緩衝 |
| Gen2 | 長壽物件（快取、singleton） | 很少；一次完整而昂貴的回收 |
| Large Object Heap (LOH) | 85,000 bytes 或以上的物件 | 只隨 gen2 回收；預設不壓縮 |
| Pinned Object Heap (POH, .NET 5+) | 以 pinned 方式配置的陣列（`GC.AllocateArray(..., pinned: true)`） | 隨 gen2 回收 |

這對程式碼的意義：短命的小型物件很便宜。活得剛好夠久而被提升到 gen2 的物件（「中年危機」），以及重複的大型配置，都很昂貴。這就是 `ArrayPool<T>` 和重用緩衝區值得的原因。

### GC 模式

| 模式 | 預設用於 | 行為 |
| --- | --- | --- |
| Workstation | 主控台及桌面應用程式 | 一個 heap；回收在觸發它的執行緒上進行（gen2 使用 background GC） |
| Server | ASP.NET Core 應用程式 | 每個邏輯核心一個 heap 和一條 GC 執行緒；吞吐量更高，記憶體用量更多 |
| Server + DATAS | .NET 9 起的 Server GC | Dynamic Adaptation To Application Sizes：由一個 heap 開始，按負載增減 heap，令記憶體用量貼合實際需求 |

DATAS 在容器及其他記憶體受限的環境中最有幫助。如果一個對吞吐量要求嚴格的服務經量度後在停用它時表現更好，可在專案檔中停用：

```xml
<PropertyGroup>
  <ServerGarbageCollection>true</ServerGarbageCollection>
  <GarbageCollectionAdaptationMode>0</GarbageCollectionAdaptationMode>
</PropertyGroup>
```

同一個開關也可以在執行時以環境變數 `DOTNET_GCDynamicAdaptationMode=0` 設定。避免在應用程式程式碼中呼叫 `GC.Collect()`；這幾乎總會令情況更差。

## 診斷：dotnet-counters 與 dotnet-trace

兩者都是 .NET global tools，可以附加到正在執行的程序（包括容器內的程序），無需重新啟動。

```powershell
dotnet tool install --global dotnet-counters
dotnet tool install --global dotnet-trace

dotnet-counters ps                                   # find the process id
dotnet-counters monitor --process-id 1234 --counters System.Runtime
dotnet-trace collect --process-id 1234 --duration 00:00:00:30
```

- **dotnet-counters** 顯示即時指標：CPU、working set、GC heap 大小和回收次數、配置速率、thread pool 執行緒數目和佇列長度、lock 爭用及例外。先用它看清你遇到的是**哪一類**問題。Thread pool 佇列不斷上升而 CPU 偏低，指向阻塞程式碼（見 [Async 與 await](/docs/programming-langauge/c-sharp/async-await)）；配置速率高並伴隨頻繁的 gen2 回收，則指向記憶體翻騰。
- **dotnet-trace** 錄製一個 EventPipe trace（`.nettrace` 檔案），包含 CPU 取樣、GC 事件等。可以在 Visual Studio 或 PerfView 中開啟，或加上 `--format speedscope` 後在 speedscope.app 檢視。用它找出時間花在**哪裏**。
- 處理記憶體洩漏時，`dotnet-gcdump` 可擷取 heap 快照，供你隨時間比較。

## Native AOT

Native AOT 會預先把應用程式編譯成單一原生執行檔，不需要 JIT：

```xml
<PropertyGroup>
  <PublishAot>true</PublishAot>
</PropertyGroup>
```

```powershell
dotnet publish -c Release -r linux-x64
```

| 好處 | 取捨 |
| --- | --- |
| 以毫秒計的啟動時間；適合 CLI、serverless 及可縮減至零的部署 | 不能在執行時產生程式碼（`Reflection.Emit`），reflection 也只限於 trimmer 能看到的部分 |
| 記憶體佔用更少，部署體積更小（無需安裝 runtime） | Libraries 必須相容 trimming 和 AOT；不相容的會在建置時報告警告 |
| 沒有 JIT warmup，由第一個請求開始效能已可預測 | 要按作業系統和架構分別建置；為另一個作業系統發佈需要該作業系統（或容器） |
| 攻擊面更小 | 對長時間運行的伺服器而言，峰值吞吐量可能低於使用 Dynamic PGO 的 JIT |
| | 在 ASP.NET Core 中，minimal APIs、gRPC 和 worker services 支援 Native AOT；MVC 和 Blazor Server 則不支援 |

把每個 AOT 和 trimming 警告都當作錯誤處理。JSON source generation（見上文）和 source-generated configuration binding 的存在，很大程度上就是為了令 Native AOT 變得可行。

## 效能檢查清單

- 先升級到最新的 .NET 版本，並量度差異。
- 每次修改前後都用 BenchmarkDotNet 量度（`[MemoryDiagnoser]`、Release build）。把 benchmark 保留在 repository 中。
- 用 `dotnet-counters` 和 `dotnet-trace` 找出真正的熱路徑，不要靠估計。
- 由頭到尾把 I/O 改為非同步；阻塞的代價比任何微優化省下的都多。
- 移除熱路徑中的配置：那裏不要有 LINQ、closure、boxing 或子字串。
- 解析和切割時使用 `ReadOnlySpan<T>`；跨越 `await` 時使用 `Memory<T>`。
- 從 `ArrayPool<T>` 租用大型暫時緩衝區；`stackalloc` 只用於細小且有上限的大小。
- 細小的不可變值優先使用 `readonly record struct`，其他情況使用 `sealed` class。
- 用 `FrozenDictionary` 和 `SearchValues` 一次過建立唯讀查找表。
- 使用 System.Text.Json source generation，並重用 `JsonSerializerOptions`。
- 在熱路徑中使用 `[LoggerMessage]` source-generated 日誌。
- 確認 Server GC（配合 DATAS）適合你的工作負載，停用前先量度。
- 對啟動時間敏感的工作負載，在確認 library 相容性後考慮使用 Native AOT。

## 參考資料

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
