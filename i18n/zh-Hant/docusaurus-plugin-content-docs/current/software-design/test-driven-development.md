---
sidebar_position: 1
description: 以 .NET 和 xUnit v3 實踐測試驅動開發（TDD），由 red-green-refactor 和 Canon TDD，到 test double、Detroit 與 London 兩大流派、完整的訂單 kata、驗收測試、Testcontainers、mutation testing，以及配合 AI 編程代理使用 TDD。
author: ShigureDD
tags:
  - Software Design
  - .NET
  - TDD
  - Testing
  - xUnit
keywords:
  - test driven development
  - tdd c#
  - red green refactor
  - canon tdd
  - xunit v3
  - nsubstitute
  - test doubles
  - classicist vs mockist
  - outside-in tdd
  - testcontainers dotnet
  - stryker.net mutation testing
  - timeprovider
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# Test-Driven Development（測試驅動開發，TDD）

Test-Driven Development（測試驅動開發）是一種寫程式碼的方式：先寫一個細小而會失敗的測試，然後只寫剛好足夠令它通過的程式碼，最後再整理。測試只是副產品，真正的產出是一個容易修改的設計，因為每一部分在存在之前，都必須先做到容易測試。

這一頁是我在 .NET 實踐 TDD 的方法：這個循環其實是甚麼、測試如何推動設計、一個訂單領域的完整 kata、在哪裏用哪種 test double、單元測試以外要測甚麼、工具，以及 TDD 如何配合 AI 編程代理。

:::note[本頁使用的版本]

範例以 **.NET 10**（LTS，支援至 2028 年 11 月）和 **C# 14** 為目標。.NET 11（STS，2026 年 11 月發佈）對本頁所有內容的用法相同，而且終止支援日期一樣。測試使用 **xUnit v3**（`xunit.v3` 套件，撰寫時為 4.x 版），預設使用 Microsoft.Testing.Platform。較長的範例屬示意性質：結構上可以編譯，但省略了一般的專案設定。

:::

## TDD 是甚麼

Kent Beck 在 *Test-Driven Development: By Example* 一書中把 TDD 描述為一個短循環：

1. **Red（紅）**：為下一小段行為寫一個細小的測試，看着它失敗。
2. **Green（綠）**：盡快令它通過。醜一點也沒關係。
3. **Refactor（重構）**：在所有測試保持綠色的情況下，消除重複、改善命名。

```mermaid
flowchart LR
    L["Test list"] --> R["Red: one failing test"]
    R --> G["Green: simplest code that passes"]
    G --> F["Refactor: tidy, tests stay green"]
    F -->|"next item"| R
    F -->|"list empty"| D["Done"]
```

2023 年，Beck 寫下了他稱為 **Canon TDD** 的版本，因為這個詞的意思已經走樣。步驟如下：

1. 寫一份 **test list（測試清單）**：你預計需要的行為和邊界情況。
2. 把**剛好一項**變成一個具體、可執行的測試。
3. 修改程式碼，令這個測試（以及之前所有測試）通過。
4. **可選地**重構，改善設計。
5. 直到清單清空為止，返回第 2 步。

那篇文章中有三個細節值得記住：

- 測試清單是會變的文件。你發現的新情況要加到清單上，而不是直接寫進程式碼。
- 不要一開始就把整份清單變成測試。你寫的每一個測試都會教曉你一些東西，從而改變下一個測試。
- 令它通過和令它正確是兩個獨立的步驟（"two hats"，兩頂帽子）。在 green 步驟中混入重構，是他特別指出的錯誤之一。

用 Beck 的說法，當你對程式碼行為的恐懼變成了沉悶，就可以停下來。

## TDD 不是甚麼

| 誤解 | 實際情況 |
| --- | --- |
| 「TDD 就是寫測試」 | 先寫程式碼再寫測試是 test-after development。TDD 講的是次序：由測試塑造程式碼。 |
| 「TDD 就是 100% 覆蓋率」 | 高覆蓋率是副作用，不是目標。沒有有意義斷言的測試會增加覆蓋率，卻不增加任何保障。 |
| 「TDD 就是 mock 一切」 | 那是 TDD 其中一個流派（London 流派），而即使在那裏，mock 也只用於你擁有的角色，而不是每一個類別。 |
| 「TDD 取代設計」 | 它把設計變成細小而頻繁的決定。你仍然需要思考邊界，而這正是 DDD 幫得上忙的地方。 |
| 「TDD 就是每個方法一個測試」 | 測試針對的是**行為**。一個方法可能需要十個測試；一個私有輔助方法則不需要自己的測試。 |
| 「TDD 很慢」 | 以每行程式碼計是較慢，但以每個推出的功能計通常較快，因為除錯時間減少了。把這視為取捨，而不是承諾。 |

## 何時使用 TDD（以及何時不用）

**適合使用的情況：**

- 邏輯涉及規則、邊界情況或金錢：定價、折扣、資格判斷、狀態機。
- 你正在修正 bug。先把它重現為一個失敗的測試，再修正，它就不會悄悄地回來。
- 你正在建立領域模型。TDD 與豐富的領域模型（見[戰術 DDD 頁面](/docs/software-design/domain-driven-design-tactical)）相輔相成。
- 你準備重構遺留程式碼。先在它周圍寫 characterization test（特徵測試）。
- 你把工作交給 AI 編程代理，並希望有一個可執行的「完成定義」。

**可以略過或放寬的情況：**

- 你在做 spike，用來學習某個 API 或驗證一個想法。之後把 spike 丟掉，再用測試驅動寫正式版本。
- 程式碼只是一層薄薄的映射、自動產生的程式碼，或者沒有邏輯的純設定。
- 你在探索 UI 排版。那裏視覺回饋比斷言更有效；改為測試背後的邏輯。
- 回饋循環非常慢（硬件、長時間執行的工作）。把邏輯推到可以快速測試的地方，慢的邊緣部分則用較少、較廣的測試覆蓋。

## 測試如何推動設計

先寫測試的價值，在於你在決定採用一個差劣的設計*之前*，就已經感受到它的痛。測試是你的 API 的第一個使用者。Freeman 和 Pryce 在 *Growing Object-Oriented Software, Guided by Tests* 中用了一整章講這件事，章名是 "Listening to the Tests"（聆聽測試）。

| 測試中的痛點 | 它在告訴你甚麼 | 常見修正 |
| --- | --- | --- |
| arrange 部分長達 40 行 | 這個物件需要太多東西才能存在 | 拆分職責；為真實情況引入 test data builder |
| 你需要 mock 五個協作者 | 這個類別做得太多 | 抽出較小的物件或 domain service（領域服務） |
| 沒有資料庫或時鐘就無法測試 | 對基礎設施有隱藏的依賴 | 透過 port（介面）或一個值把依賴傳入 |
| 你要 mock 一個會回傳 mock 的 mock | 違反 Law of Demeter（迪米特法則） | 直接要求你需要的東西，而不是要求一個能給你它的東西 |
| 你需要測試私有方法 | 有一個隱藏的概念想成為獨立的型別 | 抽出類別或 Value Object（值物件），直接測試它 |
| 每次重構測試都會壞 | 測試與實作細節耦合 | 斷言可觀察的行為和輸出，而不是呼叫次序 |

### Seam、port 與依賴注入

**Seam（接縫）**（來自 Michael Feathers 的 *Working Effectively with Legacy Code*）是一個可以在不修改該處程式碼的情況下改變行為的地方。在現代 .NET 中，最有用的 seam 是一個型別為介面的建構函式參數，由依賴注入接駁。

保持這些介面**細小並以角色為本**。只有一個 `FindAsync` 方法的 `ICustomerRepository` 很容易 fake。一個有二十個方法的泛型 `IRepository` of T 就不容易，而且會把持久化的關注點滲進每一個測試。

### 保持領域純粹

最容易測試的程式碼，是只取決於輸入的函式。我會把決策（價格、限額、狀態轉換）推進接收值、回傳值的領域型別，並把 I/O 留在包圍它們的一層薄薄的應用層。這就是 "functional core, imperative shell"（函數式核心、命令式外殼）的概念：核心完全不需要 double，外殼只需要少量較廣的測試。

### 時間和隨機性都是依賴

`DateTime.UtcNow`、`Guid.NewGuid()` 和 `Random.Shared` 都是隱藏的輸入。把它們變得明確：

- 注入 **`TimeProvider`**（.NET 8 及以後內建），而不是讀取系統時鐘。正式環境使用 `TimeProvider.System`，測試則使用 `Microsoft.Extensions.TimeProvider.Testing` 套件中的 `FakeTimeProvider`，可以 `Advance` 或 `SetUtcNow`。`TimeProvider` 亦驅動計時器和 `Task.Delay`，所以逾時邏輯不用真的等待也能測試。
- 更好的做法是讓領域**以值的形式接收時間**（`placedAt`）：由 handler 讀取 `TimeProvider`，再把時間傳入。這樣領域就完全沒有時鐘依賴。
- 隨機性和 ID 產生也一樣處理：傳入一個有 seed 的 `Random`，或者在邊緣產生 ID，當測試需要斷言它們時再傳入。

### 不要 mock 你不擁有的型別

"Only Mock Types That You Own"（只 mock 你擁有的型別）是同一本書第 8 章中的一節，該章講的是建基於第三方程式碼。如果你 mock `HttpClient`、`DbContext` 或某個雲端 SDK，你的測試記錄的只是你對那個程式庫行為的*猜測*。猜錯了，測試會通過，正式環境卻會失敗。

正確做法是把第三方型別包在一個你擁有、並使用你領域語言的介面後面（`IPaymentGateway`，而不是 `IStripeClient`），mock 那個介面，然後用少量針對真實系統（或其容器）的整合測試覆蓋真正的 adapter。

## 完整 kata：帶折扣和信用檢查的訂單總額

領域是一個小型訂單服務，與[戰略](/docs/software-design/domain-driven-design-strategic)及[戰術](/docs/software-design/domain-driven-design-tactical) DDD 頁面所用的相同。這裏我們由零開始，一次一個測試地培養 `Order` Aggregate（聚合）。戰術頁面展示了較完整的模型；本節講的是*如何*走到那一步。

### 測試清單

在寫任何程式碼之前，我會先在註解或草稿檔案中寫下清單：

```text
- [ ] a new order has a total of zero
- [ ] one line: total = unit price x quantity
- [ ] several lines: total = sum of line totals
- [ ] quantity must be positive
- [ ] 10% off when the subtotal is 100.00 or more
- [ ] Gold customers get 15% off instead          (added during iteration 5)
- [ ] placing an order over the available credit is rejected
- [ ] placing an order raises OrderPlaced with the time it was placed
- [ ] adding a line in a different currency is rejected
- [ ] an order cannot be placed twice
```

最後兩項刻意在本頁結束時仍留在清單上。在真實工作中，測試清單很少會清空。

### 第 1 輪：新訂單的總額為零

**Red。** 第一個測試迫使各個名稱出現。它還未能編譯，這也算是紅色。

```csharp
namespace Ordering.Domain.Tests;

public class OrderTests
{
    [Fact]
    public void Total_NewOrder_IsZero()
    {
        var order = new Order("HKD");

        Assert.Equal(Money.Zero("HKD"), order.Total);
    }
}
```

**Green。** 能編譯並通過的最少程式碼：

```csharp
namespace Ordering.Domain;

public sealed record Money(decimal Amount, string Currency)
{
    public static Money Zero(string currency) => new(0m, currency);
}

public sealed class Order(string currency)
{
    public Money Total => Money.Zero(currency);
}
```

**Refactor。** 暫時沒有。`Money` 是一個 `record`，所以已經有值相等性，這正是 Value Object 所需要的。

### 第 2 輪：一個訂單項目

**Red。**

```csharp
[Fact]
public void Total_OneLine_IsUnitPriceTimesQuantity()
{
    var order = new Order("HKD");

    order.AddLine("SKU-1", new Money(12.50m, "HKD"), quantity: 2);

    Assert.Equal(new Money(25.00m, "HKD"), order.Total);
}
```

**Green。** Beck 的 **Fake It（假裝）** 招式：回傳一個常數。感覺有點傻，而這正是重點。它證明測試可以通過、接駁正確，並把真正的邏輯留給一個真正需要它的測試。

```csharp
public sealed class Order(string currency)
{
    private Money _total = Money.Zero(currency);

    public Money Total => _total;

    public void AddLine(string sku, Money unitPrice, int quantity) =>
        _total = new Money(25.00m, currency);
}
```

當真正的實作很明顯時，Beck 的另一招 **Obvious Implementation（明顯實作）** 也完全可以。Fake It 在你沒有把握時最有用。

### 第 3 輪：多個訂單項目（三角定位，然後重構）

**Red。** 一個假實作無法滿足的第二個例子。這就是 **triangulation（三角定位）**。

```csharp
[Fact]
public void Total_TwoLines_IsSumOfLineTotals()
{
    var order = new Order("HKD");

    order.AddLine("SKU-1", new Money(12.50m, "HKD"), quantity: 2);
    order.AddLine("SKU-2", new Money(3.00m, "HKD"), quantity: 1);

    Assert.Equal(new Money(28.00m, "HKD"), order.Total);
}
```

**Green。** 儲存各個項目並加總。**Refactor。** 三個測試都是綠色後，重複就很明顯：金額是人手相乘和相加的。這些運算屬於 `Money`，而訂單項目也值得有自己的型別。

```csharp
namespace Ordering.Domain;

public sealed record Money(decimal Amount, string Currency)
{
    public static Money Zero(string currency) => new(0m, currency);

    public static Money operator +(Money left, Money right)
    {
        EnsureSameCurrency(left, right);
        return left with { Amount = left.Amount + right.Amount };
    }

    public static Money operator -(Money left, Money right)
    {
        EnsureSameCurrency(left, right);
        return left with { Amount = left.Amount - right.Amount };
    }

    public static Money operator *(Money money, int quantity) =>
        money with { Amount = money.Amount * quantity };

    private static void EnsureSameCurrency(Money left, Money right)
    {
        if (left.Currency != right.Currency)
        {
            throw new InvalidOperationException(
                $"Cannot combine {left.Currency} and {right.Currency}.");
        }
    }
}

public sealed record OrderLine(string Sku, Money UnitPrice, int Quantity)
{
    public Money LineTotal => UnitPrice * Quantity;
}

public sealed class Order(string currency)
{
    private readonly List<OrderLine> _lines = [];

    public string Currency { get; } = currency;
    public IReadOnlyList<OrderLine> Lines => _lines;

    public Money Total =>
        _lines.Aggregate(Money.Zero(Currency), (sum, line) => sum + line.LineTotal);

    public void AddLine(string sku, Money unitPrice, int quantity) =>
        _lines.Add(new OrderLine(sku, unitPrice, quantity));
}
```

我在這次重構中加入了 `-` 運算子，因為清單上下一項就是折扣。這是一個判斷；嚴格的實踐者會等到有測試需要它才加。

### 第 4 輪：數量必須為正數

**Red。** `[Theory]` 會用多組輸入執行同一個測試。

```csharp
[Theory]
[InlineData(0)]
[InlineData(-1)]
public void AddLine_QuantityNotPositive_Throws(int quantity)
{
    var order = new Order("HKD");

    Assert.Throws<ArgumentOutOfRangeException>(
        () => order.AddLine("SKU-1", new Money(1.00m, "HKD"), quantity));
}
```

**Green。** 內建的 guard 輔助方法（.NET 8 起提供）已經足夠：

```csharp
public void AddLine(string sku, Money unitPrice, int quantity)
{
    ArgumentOutOfRangeException.ThrowIfNegativeOrZero(quantity);
    _lines.Add(new OrderLine(sku, unitPrice, quantity));
}
```

### 第 5 輪：滿 100.00 減 10%

**Red。** Bug 都住在邊界值，所以測試案例正好落在門檻上及其兩旁。Attribute 不能放 `decimal` 常數，所以資料放在 `TheoryData` 成員中。

```csharp
public static TheoryData<decimal, decimal> ThresholdCases => new()
{
    { 99.99m, 99.99m },
    { 100.00m, 90.00m },
    { 150.00m, 135.00m },
};

[Theory]
[MemberData(nameof(ThresholdCases))]
public void Total_SubtotalFrom100_GetsTenPercentOff(decimal subtotal, decimal expected)
{
    var order = new Order("HKD");

    order.AddLine("SKU-1", new Money(subtotal, "HKD"), quantity: 1);

    Assert.Equal(new Money(expected, "HKD"), order.Total);
}
```

**Green。** 把規則直接寫在 `Order` 內：計算 `Subtotal`，如果至少是 100.00，就減去 10%，並以 `MidpointRounding.AwayFromZero` 四捨五入至兩位小數。

在令它通過的期間，產品負責人提到 Gold 客戶有 15% 折扣。這是**測試清單**上的新項目，而不是要硬塞進目前 green 步驟的東西。

### 第 6 輪：Gold 客戶享 15%（規則變成 policy）

**Red。** 同一規則出現兩個變體，就是為規則命名的訊號。我先為規則本身寫測試：

```csharp
public class ThresholdDiscountTests
{
    public static TheoryData<decimal, decimal, decimal> Cases => new()
    {
        // rate, subtotal, expected discount
        { 0.10m, 99.99m, 0.00m },
        { 0.10m, 100.00m, 10.00m },
        { 0.15m, 100.00m, 15.00m },
        { 0.15m, 123.45m, 18.52m },
    };

    [Theory]
    [MemberData(nameof(Cases))]
    public void DiscountFor_AppliesRateFromThreshold(decimal rate, decimal subtotal, decimal expected)
    {
        var policy = new ThresholdDiscount(threshold: 100.00m, rate: rate);

        var discount = policy.DiscountFor(new Money(subtotal, "HKD"));

        Assert.Equal(new Money(expected, "HKD"), discount);
    }
}
```

**Green 和 refactor。** 把規則抽到一個細小的介面後面，並注入 `Order`：

```csharp
namespace Ordering.Domain;

public interface IDiscountPolicy
{
    Money DiscountFor(Money subtotal);
}

public sealed class NoDiscount : IDiscountPolicy
{
    public static readonly NoDiscount Instance = new();

    public Money DiscountFor(Money subtotal) => Money.Zero(subtotal.Currency);
}

public sealed class ThresholdDiscount(decimal threshold, decimal rate) : IDiscountPolicy
{
    public Money DiscountFor(Money subtotal) =>
        subtotal.Amount >= threshold
            ? subtotal with
            {
                Amount = Math.Round(subtotal.Amount * rate, 2, MidpointRounding.AwayFromZero),
            }
            : Money.Zero(subtotal.Currency);
}
```

`Order` 現在依賴的是角色，而不是規則。原本 `Order` 的門檻測試移到 `ThresholdDiscountTests`（它們一直測試的其實是規則），而 `Order` 的測試使用一個手寫的小型 **stub**，只檢查折扣有被扣除：

```csharp
[Fact]
public void Total_SubtractsDiscountFromPolicy()
{
    var order = new Order("HKD", new FixedDiscount(new Money(5.00m, "HKD")));

    order.AddLine("SKU-1", new Money(20.00m, "HKD"), quantity: 1);

    Assert.Equal(new Money(15.00m, "HKD"), order.Total);
}

file sealed class FixedDiscount(Money discount) : IDiscountPolicy
{
    public Money DiscountFor(Money subtotal) => discount;
}
```

客戶得到哪一個 policy 是應用層的決定，所以它放在 Aggregate 之外：

```csharp
public static class DiscountPolicies
{
    public static IDiscountPolicy For(CustomerTier tier) => tier switch
    {
        CustomerTier.Gold => new ThresholdDiscount(threshold: 100.00m, rate: 0.15m),
        _ => new ThresholdDiscount(threshold: 100.00m, rate: 0.10m),
    };
}
```

### 第 7 輪：落單（信用檢查和 Domain Event）

**Red。** 兩個測試：正常路徑會發出 `OrderPlaced`，而超出可用信用額的訂單會被拒絕，且不發出任何事件。留意時間是**以值的形式傳入**的。

```csharp
private static readonly DateTimeOffset PlacedAt =
    new(2026, 12, 19, 9, 30, 0, TimeSpan.FromHours(8));

private static Customer CustomerWith(decimal creditLimit, decimal outstanding) =>
    new(new CustomerId(Guid.NewGuid()),
        CustomerTier.Standard,
        CreditLimit: new Money(creditLimit, "HKD"),
        OutstandingBalance: new Money(outstanding, "HKD"));

[Fact]
public void Place_TotalWithinAvailableCredit_RaisesOrderPlaced()
{
    var customer = CustomerWith(creditLimit: 100.00m, outstanding: 40.00m);
    var order = new Order("HKD");
    order.AddLine("SKU-1", new Money(30.00m, "HKD"), quantity: 2);

    order.Place(customer, PlacedAt);

    var placed = Assert.IsType<OrderPlaced>(Assert.Single(order.DomainEvents));
    Assert.Equal(new Money(60.00m, "HKD"), placed.Total);
    Assert.Equal(PlacedAt, placed.PlacedAt);
}

[Fact]
public void Place_TotalAboveAvailableCredit_ThrowsAndRaisesNothing()
{
    var customer = CustomerWith(creditLimit: 100.00m, outstanding: 50.00m);
    var order = new Order("HKD");
    order.AddLine("SKU-1", new Money(30.00m, "HKD"), quantity: 2);

    Assert.Throws<CreditLimitExceededException>(() => order.Place(customer, PlacedAt));
    Assert.Empty(order.DomainEvents);
}
```

**Green 和 refactor。** 這個 kata 完成後的領域程式碼（示意）：

```csharp
namespace Ordering.Domain;

public enum CustomerTier { Standard, Gold }

public readonly record struct CustomerId(Guid Value);

public readonly record struct OrderId(Guid Value)
{
    public static OrderId New() => new(Guid.CreateVersion7());
}

public sealed record Customer(
    CustomerId Id, CustomerTier Tier, Money CreditLimit, Money OutstandingBalance)
{
    public Money AvailableCredit => CreditLimit - OutstandingBalance;
}

public interface IDomainEvent { }

public sealed record OrderPlaced(
    OrderId OrderId, CustomerId CustomerId, Money Total, DateTimeOffset PlacedAt) : IDomainEvent;

public sealed class CreditLimitExceededException(Money total, Money availableCredit)
    : InvalidOperationException(
        $"Order total {total.Amount} {total.Currency} exceeds available credit " +
        $"{availableCredit.Amount} {availableCredit.Currency}.");

public sealed class Order(string currency, IDiscountPolicy discountPolicy)
{
    private readonly List<OrderLine> _lines = [];
    private readonly List<IDomainEvent> _domainEvents = [];

    public Order(string currency) : this(currency, NoDiscount.Instance) { }

    public OrderId Id { get; } = OrderId.New();
    public string Currency { get; } = currency;
    public IReadOnlyList<OrderLine> Lines => _lines;
    public IReadOnlyList<IDomainEvent> DomainEvents => _domainEvents;

    public Money Subtotal =>
        _lines.Aggregate(Money.Zero(Currency), (sum, line) => sum + line.LineTotal);

    public Money Total => Subtotal - discountPolicy.DiscountFor(Subtotal);

    public void AddLine(string sku, Money unitPrice, int quantity)
    {
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(quantity);
        _lines.Add(new OrderLine(sku, unitPrice, quantity));
    }

    public void Place(Customer customer, DateTimeOffset placedAt)
    {
        var total = Total;
        if (total.Amount > customer.AvailableCredit.Amount)
        {
            throw new CreditLimitExceededException(total, customer.AvailableCredit);
        }

        _domainEvents.Add(new OrderPlaced(Id, customer.Id, total, placedAt));
    }
}
```

看看測試在沒有人預先規劃的情況下，對設計做了甚麼：`Money` 變成了一個有運算能力的真正 Value Object，折扣規則變成了有名字、可替換的 policy，Aggregate 發出 Domain Event（領域事件）而不是呼叫基礎設施，而領域沒有時鐘、沒有資料庫、也沒有 logger。之前的每一個測試仍然通過，因為便利建構函式 `Order(string)` 令舊的呼叫點繼續運作。

## 應用層與 test double

Aggregate 是純粹的，所以它的測試不需要 double。包圍它的應用服務，才是 double 發揮作用的地方。`PlaceOrderHandler` 會載入客戶、建立訂單、從 `TimeProvider` 讀取目前時間並傳入 `Place`、儲存訂單並發佈其事件。（如果你為此使用 mediator 程式庫，請先檢查其授權；[CQRS 頁面](/docs/dotNet/cqrs)講述了 MediatR 的授權變更。）

```csharp
namespace Ordering.Application;

public sealed record OrderLineRequest(string Sku, decimal UnitPrice, int Quantity);
public sealed record PlaceOrder(CustomerId CustomerId, IReadOnlyList<OrderLineRequest> Lines);

public interface ICustomerRepository
{
    Task<Customer?> FindAsync(CustomerId id, CancellationToken ct);
}

public interface IOrderRepository
{
    Task AddAsync(Order order, CancellationToken ct);
}

public interface IEventPublisher
{
    Task PublishAsync(IDomainEvent domainEvent, CancellationToken ct);
}

public sealed class PlaceOrderHandler(
    ICustomerRepository customers,
    IOrderRepository orders,
    IEventPublisher events,
    TimeProvider clock,
    ILogger<PlaceOrderHandler> logger)
{
    public async Task<OrderId> HandleAsync(PlaceOrder command, CancellationToken ct)
    {
        var customer = await customers.FindAsync(command.CustomerId, ct)
            ?? throw new InvalidOperationException($"Customer {command.CustomerId.Value} not found.");

        var currency = customer.CreditLimit.Currency;
        var order = new Order(currency, DiscountPolicies.For(customer.Tier));
        foreach (var line in command.Lines)
        {
            order.AddLine(line.Sku, new Money(line.UnitPrice, currency), line.Quantity);
        }

        order.Place(customer, clock.GetUtcNow());

        // Simplified: no unit of work, so saving and publishing are not atomic (see the note below).
        await orders.AddAsync(order, ct);
        foreach (var domainEvent in order.DomainEvents)
        {
            await events.PublishAsync(domainEvent, ct);
        }

        logger.LogInformation("Placed order {OrderId}", order.Id.Value);
        return order.Id;
    }
}
```

:::note[正式環境中要以原子方式儲存與發佈]

為了令範例簡短，handler 先儲存訂單，再發佈其事件，兩者是分開的步驟，沒有 unit of work（工作單元）。如果發佈失敗，或程序在兩者之間停止，訂單已經儲存，事件卻遺失了。在正式環境中，應把事件與 Aggregate 在同一個交易中儲存，並只在 commit 之後才發佈，例如使用[交易式 outbox](/docs/software-design/domain-driven-design-tactical#the-transactional-outbox)。

:::

下面的測試同時使用了四種 double，並在註解中標明：

```csharp
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Time.Testing;
using NSubstitute;

namespace Ordering.Application.Tests;

public class PlaceOrderHandlerTests
{
    private static readonly CustomerId KnownCustomer =
        new(Guid.Parse("0193f0a0-0000-7000-8000-000000000001"));

    private readonly ICustomerRepository _customers = Substitute.For<ICustomerRepository>(); // stub
    private readonly InMemoryOrderRepository _orders = new();                               // fake
    private readonly IEventPublisher _events = Substitute.For<IEventPublisher>();           // spy
    private readonly FakeTimeProvider _clock =
        new(new DateTimeOffset(2026, 12, 19, 1, 30, 0, TimeSpan.Zero));                      // fake

    private PlaceOrderHandler CreateHandler() =>
        new(_customers, _orders, _events, _clock,
            NullLogger<PlaceOrderHandler>.Instance);                                         // dummy

    [Fact]
    public async Task HandleAsync_CustomerHasCredit_SavesOrderAndPublishesOrderPlaced()
    {
        var ct = TestContext.Current.CancellationToken;
        _customers.FindAsync(KnownCustomer, Arg.Any<CancellationToken>())
            .Returns(new Customer(KnownCustomer, CustomerTier.Standard,
                new Money(500.00m, "HKD"), Money.Zero("HKD")));

        var orderId = await CreateHandler().HandleAsync(
            new PlaceOrder(KnownCustomer, [new OrderLineRequest("SKU-1", 20.00m, 2)]), ct);

        var saved = Assert.Single(_orders.Saved);
        Assert.Equal(orderId, saved.Id);

        var placed = Assert.IsType<OrderPlaced>(Assert.Single(saved.DomainEvents));
        Assert.Equal(_clock.GetUtcNow(), placed.PlacedAt);

        await _events.Received(1).PublishAsync(
            Arg.Is<IDomainEvent>(placed), Arg.Any<CancellationToken>());
    }
}

internal sealed class InMemoryOrderRepository : IOrderRepository
{
    public List<Order> Saved { get; } = [];

    public Task AddAsync(Order order, CancellationToken ct)
    {
        Saved.Add(order);
        return Task.CompletedTask;
    }
}
```

`TestContext.Current.CancellationToken` 是 xUnit v3 為每個測試提供的 token。把它傳下去，代表被取消或逾時的測試執行會即時停止，而 xUnit 的 analyzer 也會提醒你使用它。

### 五種 test double

這套詞彙來自 Gerard Meszaros 的 *xUnit Test Patterns*，並由 Martin Fowler 推廣：

| Double | 作用 | 範例中的對應 | 是否對它斷言？ |
| --- | --- | --- | --- |
| **Dummy** | 用來填參數，實際上從不使用 | `NullLogger<T>.Instance` | 否 |
| **Stub** | 對呼叫回傳預設的答案 | 回傳已知客戶的 `_customers`；`FixedDiscount` | 否，它只為測試提供資料 |
| **Spy** | 記錄呼叫，讓測試事後檢查 | `_events`，在 act 步驟之後以 `Received(1).PublishAsync(...)` 檢查；或一個手寫、帶 `Published` 清單的 `RecordingEventPublisher` | 是，在 act 步驟之後 |
| **Mock** | 在 act 步驟之前預先設定期望，然後驗證它們 | 本例沒有使用；例如以 `Setup(...)` 和 `VerifyAll()` 配合的 Moq `MockBehavior.Strict` mock | 是，驗證本身就是斷言 |
| **Fake** | 一個可運作的簡化實作 | `InMemoryOrderRepository`、`FakeTimeProvider` | 透過它的狀態 |

NSubstitute 這類程式庫把 stub、spy 和 mock 合成一個物件，這很方便。按 Meszaros 和 Fowler 的用語，`Received(1)` 是在 act 步驟之後檢查呼叫，所以 `_events` 是當作 spy 使用；mock 則是在 act 步驟之前就設定好期望。但閱讀測試時，這個區分仍然重要：**stub 供應 query，spy 和 mock 檢查 command**。如果你發現自己在驗證某個 query 方法有被呼叫，你多半是在測試實作細節。

對任何有狀態的東西（例如 repository），手寫 fake 往往比程式庫 mock 更好。它可以在多個測試中重用，誤解契約時會明顯地失敗，而且重構工具會一併更新它。

## TDD 的流派

| | Classicist（Detroit / Chicago，古典派） | Mockist（London，模擬派） |
| --- | --- | --- |
| 起源 | Beck 的 *TDD by Example*；Fowler 在 *Mocks Aren't Stubs* 中所說的 "classical" 風格 | Freeman 和 Pryce 的 *Growing Object-Oriented Software, Guided by Tests* |
| 受測單元 | 一個行為，通常是一小組真實物件 | 一個物件，其協作者全部以 mock 代替 |
| Double | 便宜的就用真實物件；慢或外部的東西用 fake 和 stub | 每個協作者角色都用 mock，以發掘介面 |
| 典型方向 | Inside-out：由領域核心開始，向外建立 | Outside-in：由邊緣（API）開始，向內發掘角色 |
| 優點 | 測試經得起重構；與結構耦合較少 | 推動出乾淨的介面和 "tell, don't ask" 的設計 |
| 風險 | 可能建出最終沒有人需要的領域部件 | 過度指定的測試，內部一改就壞 |

實際上我會混合使用：在功能層面用 **outside-in**（先寫驗收測試），在領域內部則主要用 **classicist**，只在通往外部世界的 port 使用 mock。上面的 kata 是 classicist 風格；`PlaceOrderHandlerTests` 只對對外的事件發佈者驗證呼叫（使用 spy）。

## 單元測試以外

### 金字塔還是獎盃？

| 模型 | 形狀 | 起源 | 最適合 |
| --- | --- | --- | --- |
| Test pyramid（測試金字塔） | 大量單元測試、較少整合測試、極少端對端測試 | Mike Cohn，由 Martin Fowler 和 Ham Vocke 討論 | 領域邏輯豐富的系統、後端服務 |
| Testing trophy（測試獎盃） | 底層是靜態分析，主要是整合測試，加上一些單元和端對端測試 | Kent C. Dodds | UI 為主的應用，以及大部分 bug 出在接駁的薄服務 |

兩種形狀都不是定律。問問自己 bug 來自哪裏、回饋在哪裏慢，然後把測試放在那裏。對 DDD 風格的後端來說，領域往往是金字塔形（大量快速的單元測試），邊緣則往往是獎盃形（每個 adapter 少量真實的整合測試）。

### Outside-in：先寫驗收測試

**Double loop（雙循環）**：外層一個失敗的驗收測試從外部描述功能；內層的 red-green-refactor 循環逐一建立各部件，直到外層測試通過。

```mermaid
flowchart TB
    A["Write a failing acceptance test"] --> U["Write a failing unit test"]
    U --> P["Make it pass"]
    P --> RF["Refactor"]
    RF -->|"acceptance test still red"| U
    RF -->|"acceptance test green"| N["Next feature"]
```

在 ASP.NET Core 中，`WebApplicationFactory`（來自 `Microsoft.AspNetCore.Mvc.Testing`）在記憶體中裝載真正的應用程式，包括真正的路由、model binding 和 DI。由 .NET 10 開始，自動產生的 `Program` 類別是 public 的，所以舊有的 `public partial class Program { }` 變通方法已不再需要。

```csharp
using System.Net;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;

namespace Ordering.Api.Tests;

public class PlaceOrderEndpointTests(WebApplicationFactory<Program> factory)
    : IClassFixture<WebApplicationFactory<Program>>
{
    private static readonly CustomerId KnownCustomer =
        new(Guid.Parse("0193f0a0-0000-7000-8000-000000000001"));

    [Fact]
    public async Task PostOrders_KnownCustomerWithCredit_Returns201WithLocation()
    {
        var client = factory
            .WithWebHostBuilder(builder => builder.ConfigureTestServices(services =>
                services.AddSingleton<ICustomerRepository>(new InMemoryCustomerRepository(
                    new Customer(KnownCustomer, CustomerTier.Standard,
                        new Money(500.00m, "HKD"), Money.Zero("HKD"))))))
            .CreateClient();

        var response = await client.PostAsJsonAsync("/orders", new
        {
            customerId = KnownCustomer.Value,
            lines = new[] { new { sku = "SKU-1", unitPrice = 20.00m, quantity = 2 } },
        }, TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        Assert.NotNull(response.Headers.Location);
    }
}
```

`InMemoryCustomerRepository` 是另一個小型 fake（未列出）。`ConfigureTestServices` 在應用程式自己的註冊之後執行，所以會取代它們。

### 以 Testcontainers 做整合測試

對於 adapter（EF Core repository、訊息發佈者），要針對真實系統測試。EF Core 團隊**強烈不建議**為此使用 in-memory provider：它不是關聯式資料庫，所以能用的查詢較少或行為不同，不支援 transaction，也完全不支援 raw SQL。他們的建議是針對你真正的資料庫引擎測試，而 Testcontainers 令這件事變得便宜：為每個測試類別或每次測試執行啟動一個用完即棄的容器。

```csharp
using Testcontainers.PostgreSql;

namespace Ordering.Infrastructure.Tests;

public sealed class PostgresFixture : IAsyncLifetime
{
    // Pin the image tag so the suite does not change under you.
    private readonly PostgreSqlContainer _container =
        new PostgreSqlBuilder("postgres:17").Build();

    public string ConnectionString => _container.GetConnectionString();

    public async ValueTask InitializeAsync() => await _container.StartAsync();

    public async ValueTask DisposeAsync() => await _container.DisposeAsync();
}

public class OrderRepositoryTests(PostgresFixture db) : IClassFixture<PostgresFixture>
{
    [Fact]
    public async Task AddAsync_ThenLoad_RoundTripsTheOrder()
    {
        var ct = TestContext.Current.CancellationToken;
        // Illustrative: build your DbContext against db.ConnectionString,
        // apply migrations, save an order, then load it in a fresh context.
    }
}
```

在 xUnit v3 中，`IAsyncLifetime` 的方法回傳 `ValueTask`。如果你不想自己寫 fixture，`Testcontainers.XunitV3` 套件提供了現成的基底類別。容器需要開發機和 CI runner 上有相容 Docker 的 runtime。

### Test data builder

當很多測試都需要「一張有幾個項目的訂單」時，builder 令 arrange 步驟保持簡短，並把預設值集中在一處：

```csharp
public sealed class OrderBuilder
{
    private const string Currency = "HKD";
    private IDiscountPolicy _discount = NoDiscount.Instance;
    private readonly List<(string Sku, decimal Price, int Quantity)> _lines = [];

    public OrderBuilder WithDiscount(IDiscountPolicy discount)
    {
        _discount = discount;
        return this;
    }

    public OrderBuilder WithLine(string sku = "SKU-1", decimal price = 10.00m, int quantity = 1)
    {
        _lines.Add((sku, price, quantity));
        return this;
    }

    public Order Build()
    {
        var order = new Order(Currency, _discount);
        foreach (var (sku, price, quantity) in _lines)
        {
            order.AddLine(sku, new Money(price, Currency), quantity);
        }
        return order;
    }
}
```

### 命名與結構

- **以行為為測試命名。** Microsoft 的單元測試最佳實踐建議使用 `MethodName_Scenario_ExpectedBehavior`，本頁亦採用這個格式。句子式名稱（`Placing_an_order_over_the_credit_limit_is_rejected`）也可以；揀一種並保持一致。
- **Arrange、Act、Assert。** 用空行分隔三部分。每個測試只有一個 act。
- **只有一個失敗原因。** 如果多個斷言檢查的是同一個行為（事件型別及其內容），那沒問題。如果它們檢查的是不相關的行為，就拆開測試。
- **用 `[Theory]` 處理一組例子。** 常數用 `InlineData`，其他東西（例如 `decimal` 值或物件）用有型別的 `TheoryData`。
- **測試中不放邏輯。** 不要用迴圈或條件決定斷言甚麼。如果一個測試需要邏輯，那段邏輯就需要自己的測試。

### 簡談 property-based testing

以例子為本的測試只檢查你想到的情況。Property-based testing（基於性質的測試）會產生數以百計的輸入，並檢查一條必須永遠成立的規則。**CsCheck**（以 C# 為先）和 **FsCheck**（有 xUnit v3 整合套件）都可以在 C# 中使用。一個 CsCheck 例子：

```csharp
using CsCheck;

[Fact]
public void Total_NeverExceedsSubtotal_AndIsNeverNegative()
{
    Gen.Select(Gen.Int[1, 100_000], Gen.Int[1, 50])
        .Sample(t =>
        {
            var (cents, quantity) = t;
            var order = new OrderBuilder()
                .WithDiscount(new ThresholdDiscount(threshold: 100.00m, rate: 0.15m))
                .WithLine(price: cents / 100m, quantity: quantity)
                .Build();

            return order.Total.Amount <= order.Subtotal.Amount && order.Total.Amount >= 0m;
        });
}
```

當某個性質失敗時，程式庫會把輸入縮減（shrink）至最小的失敗案例。這個縮減後的案例，正好是一個值得加入的以例子為本的新測試。

## 工具

### 專案設定

```bash
dotnet new install xunit.v3.templates
dotnet new classlib -n Ordering.Domain -o src/Ordering.Domain
dotnet new xunit3 -n Ordering.Domain.Tests -o tests/Ordering.Domain.Tests
dotnet add tests/Ordering.Domain.Tests reference src/Ordering.Domain
dotnet add tests/Ordering.Domain.Tests package NSubstitute
dotnet add tests/Ordering.Domain.Tests package Microsoft.Extensions.TimeProvider.Testing
dotnet add tests/Ordering.Domain.Tests package Microsoft.Testing.Extensions.CodeCoverage
```

xUnit v3 測試專案是**可執行檔**（`OutputType` 為 `Exe`），所以你也可以直接執行它。4.x 套件預設在 Microsoft.Testing.Platform（MTP）v2 上執行（`xunit.v3` 等同 `xunit.v3.mtp-v2`，而 `xunit.v3.mtp-off` 則明確停用 MTP 支援）。

在 .NET 10 SDK 上，`dotnet test` 預設使用較舊的 VSTest 模式。要使用 MTP 模式，需在每個 repository 的 `global.json` 中啟用一次：

```json
{
  "sdk": {
    "version": "10.0.100",
    "rollForward": "latestFeature"
  },
  "test": {
    "runner": "Microsoft.Testing.Platform"
  }
}
```

如果你的測試專案基於 MTP 而你略過這一步，.NET 10 SDK 會停止並顯示錯誤，指不再支援以 VSTest target 測試。在 MTP 模式下，請移除舊範本遺留的 `TestingPlatformDotnetTestSupport` 屬性。

### 執行測試與覆蓋率

```bash
dotnet test                                   # whole solution
dotnet test --filter-class "*OrderTests"      # xUnit v3 filter options under MTP
dotnet test --coverage --coverage-output-format cobertura
```

`--coverage` 參數來自在設定步驟中加入的 `Microsoft.Testing.Extensions.CodeCoverage` 套件；每個需要覆蓋率的測試專案都要加入它。Coverlet 也有 MTP 套件（`coverlet.MTP`，以 `--coverlet` 啟用）。用覆蓋率找出**未被測試的行為**，而不是當作要達到的指標：覆蓋率門檻只會鼓勵沒有斷言的測試。

### 以 Stryker.NET 做 mutation testing

覆蓋率告訴你哪些行被執行過。Mutation testing（變異測試）告訴你，如果那些行寫錯了，你的測試會不會**察覺**：Stryker.NET 會修改你的程式碼（把 `>=` 改成 `>`、`+` 改成 `-`、刪除語句），然後重新執行測試。存活下來的 mutant 就是一個沒有測試鎖定的行為。第 5 輪的邊界案例，正是為了殺死 `>=` 變成 `>` 這個 mutant 而存在。

```bash
dotnet new tool-manifest
dotnet tool install dotnet-stryker
cd tests/Ordering.Domain.Tests
dotnet stryker
```

:::warning[Stryker 與 Microsoft.Testing.Platform]

Stryker.NET 的預設 test runner 是 VSTest。它的 MTP runner（`--test-runner mtp`）在文件中標示為 preview，並提示需要核實結果。對於只用 MTP 的 xUnit v3 專案，可以嘗試 preview runner 並檢查報告，或者在測試專案中保留 VSTest adapter（`xunit.runner.visualstudio`）供 Stryker 使用。Mutation testing 很慢，所以應在每晚執行，或只針對領域專案執行，而不是每次 push 都跑。

:::

### 持續整合

一個最簡單的 GitHub Actions workflow（action 版本為撰寫時的最新版本）：

```yaml
name: test
on:
  pull_request:
  push:
    branches: [main]

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-dotnet@v6
        with:
          global-json-file: global.json
      - run: dotnet restore
      - run: dotnet build --no-restore -c Release
      # --coverage needs Microsoft.Testing.Extensions.CodeCoverage in each test project (see setup)
      - run: dotnet test --no-build -c Release --coverage --coverage-output-format cobertura
```

`ubuntu-latest` runner 已包含 Docker，所以 Testcontainers 測試可以原封不動地在那裏執行。保持單元測試 job 快速（幾分鐘以內）；如果整合測試很慢，就把它們放在獨立的 job。

### 關於斷言與 mocking 程式庫授權的說明

有兩個熱門程式庫近年改變了條款，所以在商業程式碼庫採用前請先檢查：

- **FluentAssertions** 第 8 版及以後（由 2025 年 1 月起）對開源和非商業用途免費，商業用途則需要付費授權。第 7 版仍然採用 Apache 2.0。**AwesomeAssertions** 是一個 Apache 2.0 的社群 fork，**Shouldly**（BSD）是另一個免費選擇。xUnit 本身的 `Assert` 則一直可用。
- **Moq** 4.20.0（2023 年 8 月）附帶了 SponsorLink，它會在建置期間讀取並雜湊開發者的 git 電郵。在社群反彈後，一天後的 4.20.2 已把它移除。Moq 仍有維護；有些團隊轉用了本頁使用的 **NSubstitute**（BSD）。

## 配合 AI 編程代理使用 TDD

TDD 原來是與 AI 編程代理合作的最佳方式之一，因為一個失敗的測試就是一份毫不含糊、可執行的規格。我的循環是：

1. **我自己寫測試清單**和第一個失敗的測試。測試就是契約；思考就發生在寫測試的時候。
2. **代理令它變綠。** 我要求它做出能通過的最小改動，而且不能碰測試。代理在這一步非常快。
3. **我審查，然後一起重構。** 我像審閱 pull request 一樣閱讀 diff，要求（或自己進行）重構，再執行整套測試。
4. 對清單上的下一項**重複**以上步驟。

與代理合作時重要的防護措施：

- 明確告訴代理**測試是唯讀的**。一個急於變綠的代理，會樂意削弱斷言或刪除失敗的測試。
- 當你要求代理在事後補寫測試時，要留意**為配合程式碼而寫的測試**。它們會通過、會覆蓋程式碼行，但斷言的只是程式碼碰巧做了甚麼，連 bug 也包括在內。
- Mutation testing 是一個便宜的方法，用來檢查代理寫的測試是否真的鎖定了行為。

這與 spec-driven development 是同一個概念，只是規模較小：規格是一個測試，而不是一份文件。見 [Spec-Driven Development](/docs/artificial-intelligence/ai-agents/spec-driven-development)。

## 常見陷阱

| 陷阱 | 徵狀 | 修正 |
| --- | --- | --- |
| 測試實作細節 | 改一個私有方法的名稱就令十個測試失敗 | 透過公開行為測試；斷言輸出和狀態 |
| 過度 mock | 測試驗證呼叫次序；mock 回傳 mock | 只 mock 你擁有的 port；領域內使用真實物件和 fake |
| 測試套件很慢 | 開發者不再在本機執行測試 | 讓領域不涉及 I/O；把慢的測試放到獨立 job |
| 略過重構 | 程式碼通過測試，卻越變越亂 | 把重構視為必要步驟；綠色時出現的重複就是提示 |
| 第一個測試太龐大 | 在紅色中耗上幾小時，沒有回饋 | 由清單上最簡單的情況（總額為零）開始，再逐步擴展 |
| 脆弱的 snapshot 測試 | 每次改動都要更新一個沒有人審閱的 snapshot | 只斷言重要的幾個欄位；snapshot 只用於穩定的格式 |
| Mock 你不擁有的型別 | 測試通過，正式環境卻因程式庫的怪癖而失敗 | 把依賴包在你自己的介面中；為 adapter 做整合測試 |
| 把 EF Core in-memory 當作「資料庫」 | 查詢在測試中通過，在真正的引擎上失敗 | 以 Testcontainers 使用真正的引擎，或在 port 使用 repository fake |
| 共用可變的測試狀態 | 測試單獨執行會通過，一起（或平行）執行就失敗 | 每個測試使用全新的 fixture；xUnit 為每個測試建立新的類別實例 |
| 把覆蓋率當作指標 | 出現沒有斷言的測試 | 追蹤覆蓋率作參考；用 mutation testing 衡量測試質素 |

## 檢查清單

- [ ] 我在寫程式碼之前寫了測試清單，新想法都加到清單上。
- [ ] 每個循環都是一個失敗的測試、能通過的最簡單程式碼，然後重構。
- [ ] 測試描述行為，並以一致的方式命名（`MethodName_Scenario_ExpectedBehavior` 或句子）。
- [ ] 領域模型不依賴時鐘、資料庫或 logger。
- [ ] 由 handler 讀取 `TimeProvider`，再以值的形式把時間傳入；隨機性和 ID 都可以控制。
- [ ] Double 只用於我擁有的 port；有狀態的協作者使用手寫 fake。
- [ ] 邊界值都有覆蓋（每個門檻的稍低、正好和稍高）。
- [ ] 每個功能至少有一個透過 `WebApplicationFactory` 執行的驗收測試。
- [ ] Adapter 以 Testcontainers 針對真正的引擎做整合測試，而不是用 EF Core in-memory。
- [ ] 當測試專案使用 Microsoft.Testing.Platform 時，`global.json` 已啟用它。
- [ ] CI 在每個 pull request 執行整套測試；mutation testing 按排程執行。
- [ ] 已檢查斷言和 mocking 程式庫在商業用途上的授權。
- [ ] 使用 AI 代理時，測試對代理而言是唯讀的，而且每個 diff 都經過人工審查。

## 參考資料

- [Test-Driven Development: By Example, Kent Beck (InformIT / Pearson)](https://www.informit.com/store/test-driven-development-by-example-9780321146533)
- [Canon TDD, Kent Beck (Tidy First?)](https://newsletter.kentbeck.com/p/canon-tdd)
- [Test Driven Development (martinfowler.com)](https://martinfowler.com/bliki/TestDrivenDevelopment.html)
- [Mocks Aren't Stubs (martinfowler.com)](https://martinfowler.com/articles/mocksArentStubs.html)
- [Test Double (martinfowler.com)](https://martinfowler.com/bliki/TestDouble.html)
- [Growing Object-Oriented Software, Guided by Tests, Freeman and Pryce (InformIT / Pearson)](https://www.informit.com/store/growing-object-oriented-software-guided-by-tests-9780321503626)
- [The Practical Test Pyramid, Ham Vocke (martinfowler.com)](https://martinfowler.com/articles/practical-test-pyramid.html)
- [The Testing Trophy and Testing Classifications (Kent C. Dodds)](https://kentcdodds.com/blog/the-testing-trophy-and-testing-classifications)
- [Getting started with xUnit.net v3 (xunit.net)](https://xunit.net/docs/getting-started/v3/getting-started)
- [xUnit.net v3 4.0.0 release notes (xunit.net)](https://xunit.net/releases/v3/4.0.0)
- [Microsoft Testing Platform support in xUnit.net v3 (xunit.net)](https://xunit.net/docs/getting-started/v3/microsoft-testing-platform)
- [Testing with dotnet test (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/core/testing/unit-testing-with-dotnet-test)
- [Unit testing best practices for .NET (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/core/testing/unit-testing-best-practices)
- [What is TimeProvider? (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/standard/datetime/timeprovider-overview)
- [Integration tests in ASP.NET Core (Microsoft Learn)](https://learn.microsoft.com/en-us/aspnet/core/test/integration-tests)
- [Choosing a testing strategy, EF Core (Microsoft Learn)](https://learn.microsoft.com/en-us/ef/core/testing/choosing-a-testing-strategy)
- [Microsoft.Testing.Platform code coverage (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/core/testing/microsoft-testing-platform-extensions-code-coverage)
- [.NET and .NET Core support policy (Microsoft)](https://dotnet.microsoft.com/platform/support/policy/dotnet-core)
- [PostgreSQL module (Testcontainers for .NET)](https://dotnet.testcontainers.org/modules/postgres/)
- [Testing with xUnit.net (Testcontainers for .NET)](https://dotnet.testcontainers.org/test_frameworks/xunit_net/)
- [Getting started (NSubstitute)](https://nsubstitute.github.io/help/getting-started/)
- [Stryker.NET configuration (Stryker Mutator)](https://stryker-mutator.io/docs/stryker-net/configuration/)
- [CsCheck (GitHub)](https://github.com/AnthonyLloyd/CsCheck)
- [Fluent Assertions (fluentassertions.com)](https://fluentassertions.com/)
- [AwesomeAssertions (GitHub)](https://github.com/AwesomeAssertions/AwesomeAssertions)
- [SponsorLink discussion, Moq issue 1372 (GitHub)](https://github.com/devlooped/moq/issues/1372)
