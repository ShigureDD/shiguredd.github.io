---
sidebar_position: 2
description: 現代 C# 導覽，由 records、pattern matching 到 primary constructors、collection expressions、extension members 及 C# 15 union types，附已編譯的範例。
author: ShigureDD
tags:
  - C#
  - .NET
keywords:
  - modern c#
  - c# records pattern matching
  - c# primary constructors
  - c# collection expressions
  - c# 14 extension members field keyword
  - c# 15 union types closed hierarchies
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# 現代 C# 特性

本頁按引入版本分組，介紹會改變日常程式碼寫法的 C# 特性。C# 14 或以前的所有範例都以 .NET 10 SDK（10.0.403）編譯及執行，設定為 `net10.0`、`<Nullable>enable</Nullable>` 及 `TreatWarningsAsErrors`。C# 15 範例標示為 **需要 .NET 11 SDK**，本頁並未編譯這些範例。

| 版本 | .NET | 本頁涵蓋的特性 |
| --- | --- | --- |
| C# 9 | .NET 5 | Records、`init` setters、relational 及 logical patterns |
| C# 10 | .NET 6 | Record structs、file-scoped namespaces、global usings、extended property patterns |
| C# 11 | .NET 7 | Required members、raw string literals、list patterns、generic math |
| C# 12 | .NET 8 | Primary constructors、collection expressions |
| C# 13 | .NET 9 | `params` collections、`System.Threading.Lock` |
| C# 14 | .NET 10 | `field` 關鍵字、extension members、null-conditional assignment、對 unbound generics 使用 `nameof` |
| C# 15 | .NET 11 | Union types、closed hierarchies、collection expression arguments、extension indexers、labeled `break`/`continue` |

語言版本跟隨 `TargetFramework`，所以把專案由 `net10.0` 改為 `net11.0` 才會啟用 C# 15。專案設定請參閱 [C# 概覽](/docs/programming-langauge/c-sharp/overview)。

## C# 9 及 10：records、init 及更少樣板

Records 提供值相等（value equality）、易讀的 `ToString`、解構（deconstruction），以及透過 `with` 進行的非破壞性修改：

```csharp
public record Point(int X, int Y);

public readonly record struct Money(decimal Amount, string Currency);

public class Settings
{
    public string Host { get; init; } = "localhost";
    public int Port { get; init; } = 8080;
}
```

```csharp
Point p1 = new(1, 2);
Point p2 = p1 with { Y = 5 };
Console.WriteLine($"{p1} {p2} equal={p1 == new Point(1, 2)}");
// Point { X = 1, Y = 2 } Point { X = 1, Y = 5 } equal=True

Money price = new(9.99m, "HKD");
Console.WriteLine(price with { Amount = 12.50m });
// Money { Amount = 12.50, Currency = HKD }

Settings settings = new() { Host = "localhost" };
// settings.Host = "other"; // error CS8852: init-only property
```

- `record`（或 `record class`）是參考型別；`record struct` 是值型別。除非需要修改，否則 record struct 應標記為 `readonly`。
- `with` 只做淺層複製。持有 `List<T>` 的 record 與其複本共用同一個 list，所以 record 內應優先使用不可變集合或 `IReadOnlyList<T>`。
- Positional records 會產生 public `init` 屬性。需要驗證時，請改用一般的 record 主體。

C# 10 為每個檔案去掉兩層雜訊：

```csharp
// GlobalUsings.cs: applies to every file in the project
global using System.Text;
```

```csharp
// Shapes.cs: a file-scoped namespace, no braces or extra indentation
namespace Tour.Shapes;

public abstract record Shape
{
    public sealed record Circle(double Radius) : Shape;

    public sealed record Rect(double Width, double Height) : Shape;
}
```

`<ImplicitUsings>enable</ImplicitUsings>` 已加入常用的 namespaces，你亦可以在專案檔內用 `<Using Include="System.Text.Json" />` 加入更多。

## C# 11：required members、raw strings 及 generic math

`required` 強制呼叫者在 object initializer 中設定該成員，適合沒有建構函式的 DTO 及 options 類別：

```csharp
public class User
{
    public required string Email { get; init; }
    public string? DisplayName { get; init; }
}

User user = new() { Email = "ada@example.com" };
// new User() without Email is error CS9035
```

Raw string literals 以三個或以上的引號開始及結束。不需要任何跳脫字元，而結尾引號的位置決定要去掉的縮排。使用 `$$` 時，插值改用雙大括號，單大括號會保留為字面值，處理 JSON 時十分方便：

```csharp
string name = "Ada";
string json = $$"""
    {
      "name": "{{name}}",
      "tags": ["c#", ".net"]
    }
    """;
Console.WriteLine(json);
```

```text
{
  "name": "Ada",
  "tags": ["c#", ".net"]
}
```

Generic math 透過 `INumber<T>` 等 static abstract interface members，讓一個方法適用於所有數值型別：

```csharp
using System.Numerics;

static T Sum<T>(IEnumerable<T> values) where T : INumber<T>
{
    T total = T.Zero;
    foreach (T value in values)
    {
        total += value;
    }
    return total;
}

Console.WriteLine(Sum([1, 2, 3]));     // 6
Console.WriteLine(Sum([1.5, 2.25]));   // 3.75
Console.WriteLine(Sum([0.1m, 0.2m]));  // 0.3
```

你多數時候是透過函式庫 API 間接使用 generic math；只有在撰寫可重用的數值程式碼時才需要自己寫。

## Pattern matching

Patterns 分幾個版本陸續加入：type 及 property patterns（C# 7 及 8）、relational 及 logical patterns（`<`、`and`、`or`、`not`，C# 9）、extended property patterns（`Customer.Tier`，C# 10）及 list patterns（C# 11）。配合 switch expressions，可以取代冗長的 `if` 鏈：

```csharp
static string Classify(Shape shape) => shape switch
{
    Shape.Circle { Radius: <= 0 } => "invalid circle",
    Shape.Circle c => $"circle, area {Math.PI * c.Radius * c.Radius:0.00}",
    Shape.Rect { Width: var w, Height: var h } when w == h => $"square {w}x{h}",
    Shape.Rect r => $"rectangle {r.Width}x{r.Height}",
    _ => "unknown",
};

static string Temperature(int celsius) => celsius switch
{
    < 0 => "freezing",
    >= 0 and < 25 => "mild",
    >= 25 => "hot",
};

static string Describe(int[] values) => values switch
{
    [] => "empty",
    [var only] => $"one item: {only}",
    [var first, .., var last] => $"{values.Length} items, {first}..{last}",
};
```

```text
circle, area 3.14
square 2x2
rectangle 2x3
freezing / mild / hot
empty / one item: 7 / 4 items, 1..4
```

- 編譯器會檢查是否窮盡（exhaustiveness）：`Temperature` 不需要 `_` 分支，因為 relational patterns 已涵蓋所有 `int`。`Classify` 需要 `_`，因為 `Shape` 仍可被新的子類別繼承（C# 15 的 closed hierarchies 解決了這個問題）。
- 分支應由最具體排到最不具體；編譯器會報告永遠不會匹配的分支。
- `is { } value` 及 `is not null` 是慣用的 null 檢查寫法。

## C# 12：primary constructors 及 collection expressions

Primary constructor 把參數放在型別宣告上。在 class 及 struct 中，它們是在整個主體內都可用的普通參數，適合依賴注入（dependency injection）：

```csharp
public class Greeter(string greeting)
{
    public string Greet(string name) => $"{greeting}, {name}!";
}

public class Counter(int start)
{
    // The parameter is captured and mutable; it is not a property.
    public int Current => start;
    public void Increment() => start++;
}
```

```text
Hello, Ada!
Counter = 12   (after new Counter(start: 10) and two Increment calls)
```

與 records 比較時要注意：

| | `record Person(string Name)` | `class Person(string Name)` |
| --- | --- | --- |
| 會否產生 public 屬性 | 會（`init`） | 不會，它只是參數 |
| 值相等、`ToString`、`with` | 有 | 沒有 |
| 參數在型別內可否修改 | 不適用 | 可以，而且沒有 `readonly` 參數 |
| 儲存位置 | 屬性的 backing field | 隱藏的捕獲欄位，只在 initializers 以外使用時才會產生 |

- 如果需要唯讀的依賴，請把它指派給欄位（`private readonly ILogger _logger = logger;`），之後只使用該欄位。若同時使用參數，會觸發警告 CS9124（值被儲存兩次）。
- 留意驗證：primary constructor 沒有主體，所以請在 field initializers 中驗證，或改用一般建構函式。

Collection expressions 為陣列、list、span 及其他集合提供統一語法，並以 `..` 展開：

```csharp
int[] evens = [2, 4, 6];
int[] odds = [1, 3, 5];
List<int> all = [.. odds, .. evens, 100];
ReadOnlySpan<int> span = [1, 2, 3];
IEnumerable<string> none = [];
Console.WriteLine($"{string.Join(",", all)} span={span.Length} none={none.Count()}");
// 1,3,5,2,4,6,100 span=3 none=0
```

目標型別決定實際的集合，而編譯器會選擇最有效率的建立方式：當目標不會被修改時，`[]` 可以變成 `Array.Empty<T>()`，而 span 目標可能會在 stack 上配置。`[]` 是建議用來表示空集合的寫法。

## C# 13：params collections 及 Lock

`params` 現在適用於任何編譯器能建立的集合型別，包括 `ReadOnlySpan<T>`，可避免每次呼叫都配置陣列：

```csharp
static int Total(params ReadOnlySpan<int> values)
{
    int sum = 0;
    foreach (int value in values)
    {
        sum += value;
    }
    return sum;
}

Console.WriteLine(Total(1, 2, 3));            // 6
Console.WriteLine(Total());                   // 0
Console.WriteLine(Total([.. evens, .. odds])); // 21
```

`System.Threading.Lock` 是專用的鎖型別。`lock` 陳述式會辨認它，並使用其較快的 API 而不是 `Monitor`：

```csharp
public sealed class Inventory
{
    private readonly Lock _gate = new();
    private int _count;

    public int Count
    {
        get
        {
            lock (_gate)
            {
                return _count;
            }
        }
    }

    public void Add()
    {
        lock (_gate)
        {
            _count++;
        }
    }
}
// Parallel.For(0, 1000, _ => inventory.Add()) gives Count = 1000
```

## C# 14：field、extension members 及其他

### field 關鍵字

`field` 指向編譯器產生的 backing field，讓你可以為其中一個 accessor 加入邏輯，而無需自行宣告欄位：

```csharp
public class Temperatures
{
    public double Celsius
    {
        get;
        set => field = value >= -273.15
            ? value
            : throw new ArgumentOutOfRangeException(nameof(value), "Below absolute zero.");
    }
}
```

如果型別已有名為 `field` 的成員，請在 accessors 內以 `@field` 或 `this.field` 參照它。

### Extension members

`extension` 區塊取代（並可與之並存）傳統的 `this` extension methods。它們支援 extension 屬性、static extension members 及運算子：

```csharp
public static class EnumerableExtensions
{
    extension<T>(IEnumerable<T> source)
    {
        // Extension property
        public bool IsEmpty => !source.Any();
    }

    extension(IEnumerable<int> source)
    {
        // Extension method declared inside an extension block
        public double Median()
        {
            int[] sorted = [.. source.Order()];
            if (sorted.Length == 0)
            {
                throw new InvalidOperationException("Sequence is empty.");
            }

            int mid = sorted.Length / 2;
            return sorted.Length % 2 == 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2.0;
        }
    }

    extension(Enumerable)
    {
        // Static extension member: called as Enumerable.Identity
        public static IEnumerable<int> Identity => Enumerable.Range(0, int.MaxValue);
    }
}
```

```csharp
List<int> empty = [];
Console.WriteLine($"empty.IsEmpty={empty.IsEmpty} all.IsEmpty={all.IsEmpty}");
// empty.IsEmpty=True all.IsEmpty=False
Console.WriteLine(string.Join(",", Enumerable.Identity.Take(3)));  // 0,1,2
Console.WriteLine($"Median={all.Median()}");                        // Median=4
```

現有的 `this` extension methods 仍然可用。兩種寫法編譯成相同的 IL，在原始碼及二進位層面都相容，所以可以逐個類別遷移。

### Null-conditional assignment

`?.` 及 `?[]` 現在可以出現在指派的左邊。只有當接收者不是 null 時，才會計算右邊：

```csharp
Customer? customer = FindCustomer("missing");
customer?.LastSeen = DateOnly.FromDateTime(DateTime.UtcNow); // skipped, no exception

Customer? found = FindCustomer("ada");
found?.LastSeen = new DateOnly(2026, 12, 19);
Console.WriteLine($"{customer is null} {found?.LastSeen:yyyy-MM-dd}");
// True 2026-12-19
```

`+=` 等複合指派同樣可用；`++` 及 `--` 則不行。

### 對 unbound generics 使用 nameof 及其他新增項目

```csharp
Console.WriteLine(nameof(List<>));          // List
Console.WriteLine(nameof(Dictionary<,>));   // Dictionary
```

C# 14 亦加入了陣列、`Span<T>` 與 `ReadOnlySpan<T>` 之間的隱式轉換、簡單 lambda 參數上的 `out` 等修飾詞（`(text, out result) => ...`）、partial 建構函式及事件，以及使用者定義的複合指派運算子。

## C# 15：unions、closed hierarchies 及更多（需要 .NET 11 SDK）

C# 15 是 `net11.0` 的預設語言版本。以下範例取自官方文件，由於需要 .NET 11 SDK，**本頁並未編譯這些範例**。

### Union types

```csharp
// requires .NET 11 SDK
public record class Cat(string Name);
public record class Dog(string Name);
public record class Bird(string Name);

public union Pet(Cat, Dog, Bird);

Pet pet = new Dog("Rex");          // implicit conversion from each case type

string name = pet switch
{
    Dog d => d.Name,
    Cat c => c.Name,
    Bird b => b.Name,              // exhaustive: no default arm needed
};
```

Union 把值存放在 `object?` 型別的 `Value` 屬性中，所以值型別的 case 會被 boxing。對 union 使用 patterns 時，測試的是其內容。Unions 依賴 .NET 11 runtime 隨附的型別（`UnionAttribute` 及 `IUnion`），而 .NET 11 的 `System.Text.Json` 可以序列化它們。

### Closed hierarchies

```csharp
// requires .NET 11 SDK
public closed record class GateState;
public record class Closed : GateState;
public record class Open(float Percent) : GateState;

string Describe(GateState state) => state switch
{
    Closed => "closed",
    Open(var percent) => $"{percent}% open",
    // No warning: every direct descendant of 'GateState' is handled.
};
```

`closed` 是上下文關鍵字（contextual keyword）。Closed class 隱含為 abstract，只能在其所屬 assembly 內被繼承，且不能同時是 `sealed`、`static` 或明確宣告為 `abstract`。它不具遞移性：如果想在更下層也有窮盡檢查，請把中間的類別同樣標記為 `closed`。

### Collection expression arguments、extension indexers 及 labeled jumps

```csharp
// requires .NET 11 SDK
List<string> names = [with(capacity: values.Length * 2), .. values];
HashSet<string> set = [with(StringComparer.OrdinalIgnoreCase), "Hello", "HELLO", "hello"];

public static class SequenceIndexer
{
    extension(IEnumerable<int> sequence)
    {
        public int this[int index] => sequence.ElementAt(index);
    }
}

outer: for (int row = 0; row < grid.Height; row++)
{
    for (int column = 0; column < grid.Width; column++)
    {
        if (grid[row, column].IsBlocked)
        {
            continue outer;
        }

        if (grid[row, column].IsGoal)
        {
            break outer;
        }
    }
}
```

- `with(...)` 必須是第一個元素，它把引數傳給集合的建構函式或 create 方法（容量、comparer）。
- 樣式規則 IDE0410 會在你使用 Boolean 旗標或 `goto` 的地方建議改用 labeled `break`/`continue`。
- 非 virtual 的 static interface members 現在即使在不支援 default interface methods 的 runtime 上也能運作。
- 新的記憶體安全規則（`unsafe(expression)`、指標限制放寬）屬 **preview** 特性：需要 `<LangVersion>preview</LangVersion>`、`AllowUnsafeBlocks`，而完整規則還需要 `updated-memory-safety-rules` 編譯器功能。暫時不要在生產環境使用。

## 建議與避免

| 建議 | 避免 | 原因 |
| --- | --- | --- |
| 資料用 `record` 或 `readonly record struct` | 手寫 `Equals`、`GetHashCode`、`ToString` | 程式碼更少，錯誤更少 |
| DTO 及 options 用 `required` 及 `init` | 不應改變的物件使用 public setters | 建構後保持不可變 |
| 配合 patterns 的 switch expressions | 冗長的 `if`/`else if` 型別檢查鏈 | 有窮盡檢查，程式碼更短 |
| 服務中用 primary constructors 做 DI | 需要驗證或 public 狀態的型別使用 primary constructors | 參數不是屬性，而且可被修改 |
| `[]` 及 `[.. a, .. b]` | `new List<int>()`、`Array.Empty<T>()`、`Concat(...).ToList()` | 統一語法；編譯器選擇有效率的形式 |
| 熱點 helper 用 `params ReadOnlySpan<T>` | 熱點路徑使用 `params T[]` | 避免每次呼叫配置陣列 |
| 新的鎖物件用 `Lock` | `lock (this)` 或鎖定 `object` | 更快，意圖更清晰 |
| 單一 accessor 有邏輯時用 `field` | 為一個檢查手寫 backing field | 樣板更少 |
| 新的 extension 程式碼用 `extension` 區塊 | 放滿 static `Helper` 方法的工具類別 | 更易發現，支援屬性 |
| File-scoped namespaces | 新檔案使用 block-scoped namespaces | 少一層縮排 |
| `LangVersion` 由 `TargetFramework` 決定預設值 | 生產環境把 `LangVersion` 設為 `latest` 或 `preview` | 語言與 runtime 的搭配受支援 |

## 實作範例：訂單定價

一個細小的定價引擎，結合了 records、`required`/`init`、`field` 關鍵字、primary constructors、collection expressions 及展開、`with`、property、list 及 relational patterns、extension 屬性，以及 null-conditional assignment。它以 SDK 10.0.403 編譯（`net10.0`、啟用 nullable、警告視為錯誤）。

```csharp
using System.Globalization;

CultureInfo.CurrentCulture = CultureInfo.InvariantCulture;

Catalog catalog = new([
    new Product("BOOK-1", "C# in Depth", 45.00m, Category.Books),
    new Product("KB-1", "Mechanical keyboard", 120.00m, Category.Electronics),
    new Product("TEA-1", "Oolong tea", 12.50m, Category.Grocery),
]);

Customer alice = new() { Name = "  Alice ", Tier = Tier.Gold };
Customer bob = new() { Name = "Bob" };

Order first = new(alice, [new("BOOK-1", 2), new("TEA-1", 4)]);
Order second = new(bob, [new("KB-1", 1)]);
Order tea = new(bob, [new("TEA-1", 6)]);
Order empty = new(bob, []);
Order bigger = first with { Lines = [.. first.Lines, new("KB-1", 3)] };

PricingService pricing = new(catalog);
AuditLog? audit = args.Contains("--audit") ? new AuditLog() : null;

Order[] orders = [first, second, tea, empty, bigger];
foreach (Order order in orders)
{
    Quote quote = pricing.Price(order);
    audit?.LastTotal = quote.Total; // C# 14: skipped when audit is null
    Console.WriteLine(
        $"{order.Customer.Name,-5} items={order.ItemCount,2} " +
        $"subtotal={quote.Subtotal,7:0.00} discount={quote.Discount,6:0.00} " +
        $"total={quote.Total,7:0.00} ({quote.Reason})");
}

Console.WriteLine($"audit={audit is not null} last={audit?.LastTotal?.ToString("0.00") ?? "n/a"}");
Console.WriteLine($"first == first with {{ }}: {first == first with { }}");

public enum Category { Books, Electronics, Grocery }

public enum Tier { Standard, Silver, Gold }

public sealed record Product(string Sku, string Name, decimal UnitPrice, Category Category);

public sealed record OrderLine(string Sku, int Quantity);

public sealed record Customer
{
    public required string Name
    {
        get;
        init => field = string.IsNullOrWhiteSpace(value)
            ? throw new ArgumentException("Name is required.", nameof(value))
            : value.Trim();
    }

    public Tier Tier { get; init; } = Tier.Standard;
}

public sealed record Order(Customer Customer, IReadOnlyList<OrderLine> Lines);

public sealed record Quote(decimal Subtotal, decimal Discount, string Reason)
{
    public decimal Total => Subtotal - Discount;
}

public sealed class AuditLog
{
    public decimal? LastTotal { get; set; }
}

public sealed class Catalog(IEnumerable<Product> products)
{
    private readonly Dictionary<string, Product> _bySku = products.ToDictionary(p => p.Sku);

    public Product Find(string sku) =>
        _bySku.TryGetValue(sku, out Product? product)
            ? product
            : throw new KeyNotFoundException($"Unknown SKU '{sku}'.");
}

public sealed class PricingService(Catalog catalog)
{
    public Quote Price(Order order)
    {
        decimal subtotal = order.Lines.Sum(line => catalog.Find(line.Sku).UnitPrice * line.Quantity);
        (decimal rate, string reason) = Discount(order, subtotal);
        return new Quote(subtotal, decimal.Round(subtotal * rate, 2), reason);
    }

    private static (decimal Rate, string Reason) Discount(Order order, decimal subtotal) => order switch
    {
        { Lines: [] } => (0m, "empty order"),
        { Customer.Tier: Tier.Gold } when subtotal >= 200m => (0.15m, "gold, 200+"),
        { Customer.Tier: Tier.Gold } => (0.10m, "gold"),
        { Lines: [{ Quantity: >= 5 }] } => (0.05m, "bulk single line"),
        _ => subtotal switch
        {
            >= 500m => (0.05m, "500+"),
            >= 100m => (0.02m, "100 to 499.99"),
            _ => (0m, "no discount"),
        },
    };
}

public static class OrderExtensions
{
    extension(Order order)
    {
        public int ItemCount => order.Lines.Sum(line => line.Quantity);
    }
}
```

`dotnet run -- --audit` 的輸出：

```text
Alice items= 6 subtotal= 140.00 discount= 14.00 total= 126.00 (gold)
Bob   items= 1 subtotal= 120.00 discount=  2.40 total= 117.60 (100 to 499.99)
Bob   items= 6 subtotal=  75.00 discount=  3.75 total=  71.25 (bulk single line)
Bob   items= 0 subtotal=   0.00 discount=  0.00 total=   0.00 (empty order)
Alice items= 9 subtotal= 500.00 discount= 75.00 total= 425.00 (gold, 200+)
audit=True last=425.00
first == first with { }: True
```

不加 `--audit` 時，`audit` 為 null，每次 `audit?.LastTotal = ...` 都會被略過，該行會顯示 `audit=False last=n/a`。

值得留意的地方：

- `field` 關鍵字把 `"  Alice "` 修剪為 `Alice`，並拒絕空白名稱，無需手寫 backing field。
- `first with { Lines = [.. first.Lines, new("KB-1", 3)] }` 建立新訂單，`first` 保持不變。
- `{ Lines: [{ Quantity: >= 5 }] }` 結合了 list pattern（剛好一行）與巢狀的 property 及 relational pattern。
- `Catalog` 及 `PricingService` 透過 primary constructors 取得依賴；`Catalog` 把參數複製到 `readonly` 欄位，所以參數不會被捕獲。
- 數值相同的 records 會相等，所以 `first == first with { }` 是 `True`。`Lines` 成員以參考比較，這裡成立只是因為複本共用同一個 list 實例；兩張內容相同但 list 分開的訂單並不相等。

## 下一頁讀甚麼

| 如果你想 | 閱讀 |
| --- | --- |
| 設定專案、analyzers 及發佈 | [C# 概覽](/docs/programming-langauge/c-sharp/overview) |
| 在 async 程式碼中使用這些特性 | [Async 及 await](/docs/programming-langauge/c-sharp/async-await) |
| 結合 spans、`params ReadOnlySpan<T>` 及 collection expressions 提升速度 | [效能](/docs/programming-langauge/c-sharp/performance) |
| 測試 records 及大量使用 patterns 的邏輯 | [測試](/docs/programming-langauge/c-sharp/testing) |

## 參考資料

- [What's new in C# 15](https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-15)
- [What's new in C# 14](https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-14)
- [What's new in C# 13](https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-13)
- [The history of C#](https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-version-history)
- [Records](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/record)
- [Pattern matching: patterns](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/patterns)
- [Primary constructors and instance constructors](https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/classes-and-structs/instance-constructors)
- [Collection expressions](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/collection-expressions)
- [Extension declaration](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/extension)
- [Union types](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/union)
- [C# language versioning](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/configure-language-version)
