---
sidebar_position: 2
description: A guided tour of modern C# from records and pattern matching to primary constructors, collection expressions, extension members and the C# 15 union types, with compiled examples.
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

# Modern C# features

This page walks through the C# features that change how everyday code looks, grouped by the version that introduced them. Everything up to C# 14 was compiled and run with the .NET 10 SDK (10.0.403) using `net10.0`, `<Nullable>enable</Nullable>` and `TreatWarningsAsErrors`. C# 15 examples are labelled **requires .NET 11 SDK** and were not compiled for this page.

| Version | .NET | Features on this page |
| --- | --- | --- |
| C# 9 | .NET 5 | Records, `init` setters, relational and logical patterns |
| C# 10 | .NET 6 | Record structs, file-scoped namespaces, global usings, extended property patterns |
| C# 11 | .NET 7 | Required members, raw string literals, list patterns, generic math |
| C# 12 | .NET 8 | Primary constructors, collection expressions |
| C# 13 | .NET 9 | `params` collections, `System.Threading.Lock` |
| C# 14 | .NET 10 | `field` keyword, extension members, null-conditional assignment, `nameof` on unbound generics |
| C# 15 | .NET 11 | Union types, closed hierarchies, collection expression arguments, extension indexers, labeled `break`/`continue` |

The language version follows your `TargetFramework`, so moving a project from `net10.0` to `net11.0` is what unlocks C# 15. See the [C# overview](/docs/programming-langauge/c-sharp/overview) for project setup.

## C# 9 and 10: records, init and less ceremony

Records give you value equality, a readable `ToString`, deconstruction and non-destructive mutation with `with`:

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

- `record` (or `record class`) is a reference type; `record struct` is a value type. Mark record structs `readonly` unless you need mutation.
- `with` makes a shallow copy. A record holding a `List<T>` shares the same list with its copy, so prefer immutable collections or `IReadOnlyList<T>` inside records.
- Positional records generate public `init` properties. Use a normal record body when you need validation.

C# 10 removed two levels of noise from every file:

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

`<ImplicitUsings>enable</ImplicitUsings>` already adds the common namespaces, and you can add more in the project file with `<Using Include="System.Text.Json" />`.

## C# 11: required members, raw strings and generic math

`required` forces callers to set a member in the object initializer, which suits DTOs and options classes without a constructor:

```csharp
public class User
{
    public required string Email { get; init; }
    public string? DisplayName { get; init; }
}

User user = new() { Email = "ada@example.com" };
// new User() without Email is error CS9035
```

Raw string literals start and end with three or more quotes. No escaping is needed, and the closing quotes set the indentation to strip. With `$$`, interpolation uses double braces so single braces stay literal, which is handy for JSON:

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

Generic math lets one method work over every numeric type through static abstract interface members such as `INumber<T>`:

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

You will mostly consume generic math through library APIs; write your own only for reusable numeric code.

## Pattern matching

Patterns arrived over several versions: type and property patterns (C# 7 and 8), relational and logical patterns (`<`, `and`, `or`, `not`, C# 9), extended property patterns (`Customer.Tier`, C# 10) and list patterns (C# 11). Combined with switch expressions, they replace long `if` chains:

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

- The compiler checks exhaustiveness: `Temperature` needs no `_` arm because the relational patterns cover every `int`. `Classify` needs `_` because `Shape` is open for new subclasses (C# 15 closed hierarchies fix that).
- Order arms from most to least specific; the compiler reports arms that can never match.
- `is { } value` and `is not null` are the idiomatic null checks.

## C# 12: primary constructors and collection expressions

A primary constructor puts parameters on the type declaration. In classes and structs they are plain parameters in scope for the whole body, which suits dependency injection:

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

Caveats compared with records:

| | `record Person(string Name)` | `class Person(string Name)` |
| --- | --- | --- |
| Public property generated | Yes (`init`) | No, it is only a parameter |
| Value equality, `ToString`, `with` | Yes | No |
| Parameter mutable inside the type | Not applicable | Yes, and there is no `readonly` parameter |
| Stored where | Backing field of the property | Hidden captured field, only if used outside initializers |

- If you need a read-only dependency, assign it to a field (`private readonly ILogger _logger = logger;`) and use only the field. Using the parameter as well triggers warning CS9124 (the value is stored twice).
- Keep validation in mind: there is no body for the primary constructor, so validate in field initializers or use a regular constructor.

Collection expressions give one syntax for arrays, lists, spans and other collections, with `..` to spread:

```csharp
int[] evens = [2, 4, 6];
int[] odds = [1, 3, 5];
List<int> all = [.. odds, .. evens, 100];
ReadOnlySpan<int> span = [1, 2, 3];
IEnumerable<string> none = [];
Console.WriteLine($"{string.Join(",", all)} span={span.Length} none={none.Count()}");
// 1,3,5,2,4,6,100 span=3 none=0
```

The target type decides the concrete collection, and the compiler picks the most efficient way to build it: `[]` can become `Array.Empty<T>()` when the target is not modified, and span targets may be stack allocated. `[]` is the preferred way to write an empty collection.

## C# 13: params collections and Lock

`params` now works with any collection type the compiler can build, including `ReadOnlySpan<T>`, which avoids allocating an array on each call:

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

`System.Threading.Lock` is a dedicated lock type. The `lock` statement recognises it and uses its faster API instead of `Monitor`:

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

## C# 14: field, extension members and friends

### The field keyword

`field` refers to the compiler-generated backing field, so you can add logic to one accessor without declaring the field yourself:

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

If a type already has a member named `field`, refer to it as `@field` or `this.field` inside accessors.

### Extension members

`extension` blocks replace (and coexist with) classic `this` extension methods. They add extension properties, static extension members and operators:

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

Existing `this` extension methods keep working. Both forms compile to the same IL and are source and binary compatible, so you can migrate one class at a time.

### Null-conditional assignment

`?.` and `?[]` can now appear on the left of an assignment. The right side is evaluated only when the receiver is not null:

```csharp
Customer? customer = FindCustomer("missing");
customer?.LastSeen = DateOnly.FromDateTime(DateTime.UtcNow); // skipped, no exception

Customer? found = FindCustomer("ada");
found?.LastSeen = new DateOnly(2026, 12, 19);
Console.WriteLine($"{customer is null} {found?.LastSeen:yyyy-MM-dd}");
// True 2026-12-19
```

Compound assignment such as `+=` works too; `++` and `--` do not.

### nameof on unbound generics and other additions

```csharp
Console.WriteLine(nameof(List<>));          // List
Console.WriteLine(nameof(Dictionary<,>));   // Dictionary
```

C# 14 also added implicit conversions between arrays, `Span<T>` and `ReadOnlySpan<T>`, modifiers such as `out` on simple lambda parameters (`(text, out result) => ...`), partial constructors and events, and user-defined compound assignment operators.

## C# 15: unions, closed hierarchies and more (requires .NET 11 SDK)

C# 15 is the default for `net11.0`. The examples below come from the official docs and were **not compiled for this page** because they require the .NET 11 SDK.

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

A union stores its value in an `object?` `Value` property, so value-type cases are boxed. Patterns on the union test its contents. Unions depend on types that ship with the .NET 11 runtime (`UnionAttribute` and `IUnion`), and `System.Text.Json` in .NET 11 can serialize them.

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

`closed` is a contextual keyword. A closed class is implicitly abstract, can only be derived from in its own assembly, and cannot also be `sealed`, `static` or explicitly `abstract`. It is not transitive: mark intermediate classes `closed` as well if you want exhaustiveness further down.

### Collection expression arguments, extension indexers and labeled jumps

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

- `with(...)` must be the first element and passes arguments to the collection's constructor or create method (capacity, comparer).
- The style rule IDE0410 suggests labeled `break`/`continue` where you used a Boolean flag or `goto`.
- Non-virtual static interface members now work even on runtimes without default interface method support.
- The new memory safety rules (`unsafe(expression)`, pointer relaxations) are a **preview** feature: they need `<LangVersion>preview</LangVersion>`, `AllowUnsafeBlocks` and, for the full rules, the `updated-memory-safety-rules` compiler feature. Do not use them in production yet.

## Prefer and avoid

| Prefer | Avoid | Why |
| --- | --- | --- |
| `record` or `readonly record struct` for data | Hand-written `Equals`, `GetHashCode`, `ToString` | Less code, fewer bugs |
| `required` and `init` for DTOs and options | Public setters on objects that should not change | Immutability after construction |
| Switch expressions with patterns | Long `if`/`else if` chains on type checks | Exhaustiveness checks, shorter code |
| Primary constructors for DI in services | Primary constructors for types that need validation or public state | Parameters are not properties and are mutable |
| `[]` and `[.. a, .. b]` | `new List<int>()`, `Array.Empty<T>()`, `Concat(...).ToList()` | One syntax; the compiler picks an efficient form |
| `params ReadOnlySpan<T>` for hot helpers | `params T[]` in hot paths | Avoids an array allocation per call |
| `Lock` for new lock objects | `lock (this)` or locking on `object` | Faster and clearer intent |
| `field` for a single accessor with logic | A manual backing field for one check | Less boilerplate |
| `extension` blocks for new extension code | Utility classes with static `Helper` methods | Discoverable, supports properties |
| File-scoped namespaces | Block-scoped namespaces in new files | One less indentation level |
| `LangVersion` defaulted from `TargetFramework` | `LangVersion` set to `latest` or `preview` in production | Supported language and runtime pairing |

## Worked example: order pricing

A small pricing engine that combines records, `required`/`init`, the `field` keyword, primary constructors, collection expressions and spread, `with`, property, list and relational patterns, an extension property and null-conditional assignment. It was compiled with SDK 10.0.403 (`net10.0`, nullable enabled, warnings as errors).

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

Output of `dotnet run -- --audit`:

```text
Alice items= 6 subtotal= 140.00 discount= 14.00 total= 126.00 (gold)
Bob   items= 1 subtotal= 120.00 discount=  2.40 total= 117.60 (100 to 499.99)
Bob   items= 6 subtotal=  75.00 discount=  3.75 total=  71.25 (bulk single line)
Bob   items= 0 subtotal=   0.00 discount=  0.00 total=   0.00 (empty order)
Alice items= 9 subtotal= 500.00 discount= 75.00 total= 425.00 (gold, 200+)
audit=True last=425.00
first == first with { }: True
```

Without `--audit`, `audit` is null, every `audit?.LastTotal = ...` is skipped and the line reads `audit=False last=n/a`.

Points worth noticing:

- The `field` keyword trims `"  Alice "` to `Alice` and rejects blank names without a manual backing field.
- `first with { Lines = [.. first.Lines, new("KB-1", 3)] }` builds a new order and leaves `first` unchanged.
- `{ Lines: [{ Quantity: >= 5 }] }` combines a list pattern (exactly one line) with a nested property and relational pattern.
- `Catalog` and `PricingService` take their dependencies through primary constructors; `Catalog` copies its parameter into a `readonly` field so the parameter is not captured.
- Records with the same values compare equal, so `first == first with { }` is `True`. The `Lines` member compares by reference, so this works only because the copy shares the same list instance; two orders with equal but separate lists would not be equal.

## Which page next

| If you want to | Read |
| --- | --- |
| Set up projects, analyzers and publishing | [C# overview](/docs/programming-langauge/c-sharp/overview) |
| Use these features in async code | [Async and await](/docs/programming-langauge/c-sharp/async-await) |
| Combine spans, `params ReadOnlySpan<T>` and collection expressions for speed | [Performance](/docs/programming-langauge/c-sharp/performance) |
| Test records and pattern-heavy logic | [Testing](/docs/programming-langauge/c-sharp/testing) |

## References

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
