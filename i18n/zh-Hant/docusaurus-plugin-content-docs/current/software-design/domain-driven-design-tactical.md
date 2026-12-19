---
sidebar_position: 3
description: 以 C# 14 及 .NET 10 實踐戰術式領域驅動設計，涵蓋實體、值物件、聚合、領域服務、領域事件、儲存庫及 EF Core 持久化，並以網上訂購為例。
author: ShigureDD
tags:
  - Software Design
  - .NET
  - Domain-Driven Design
  - C#
  - EF Core
keywords:
  - domain-driven design
  - tactical design
  - aggregate
  - value object
  - entity
  - domain event
  - repository
  - ef core complex types
  - transactional outbox
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# Domain-Driven Design（領域驅動設計）：C# 中的戰術模式

戰術模式是你在**單一 Bounded Context（限界上下文）內部**使用的構件：Entity（實體）、Value Object（值物件）、
Aggregate（聚合）、Domain Service（領域服務）、Domain Event（領域事件）、Repository（儲存庫）及 Factory（工廠）。
它們幫助你把業務規則放在一個明顯的地方，並讓規則一直留在那裏。它們不能取代策略層面的工作。
如果你還未劃出邊界，請先閱讀
[Domain-Driven Design：策略設計](/docs/software-design/domain-driven-design-strategic)。

貫穿全文的例子與 Software Design 系列其他頁面相同：一間網上商店的 **Ordering** 上下文。
一張訂單有多個訂單項目，價格以 `Money` 表示，顧客有信用額度，一張訂單可以
使用一個折扣，而下單會引發 `OrderPlaced` 事件。
[Test-Driven Development（測試驅動開發）](/docs/software-design/test-driven-development) 一頁以測試先行的方式
逐步建立這個模型的較小版本：一個帶運算子的位置式 `Money`、一個折扣政策，以及
在 `Order.Place` 內會拋出例外的信用檢查。本頁展示較完整的版本，並在兩者不同之處說明
取捨（經驗證的 `Money`、以領域服務處理信用檢查，以及
以結果取代例外）。兩種做法都合理；每個程式碼庫選定一種並保持一致。

:::info 本頁使用的版本

範例以 **.NET 10（LTS）及 C# 14** 為目標，C# 14 是
`net10.0` 的預設語言版本。.NET 11（STS）及 EF Core 11 已於 2026 年 11 月推出；範例同樣可在其上編譯
（`net11.0` 的預設版本是 C# 15）。.NET 10 及 .NET 11 均支援至 2028 年 11 月。
選擇版本前，請先查看
[.NET 支援政策](https://dotnet.microsoft.com/en-us/platform/support/policy/dotnet-core)。

:::

## 何時使用戰術模式，何時不用

在業務規則豐富且經常變更的地方使用它們：定價、折扣、信用檢查、
訂單生命週期。這通常就是你的核心子領域。

不要到處使用。參考資料畫面、報表查詢或簡單的 CRUD 管理頁面
不會從聚合和領域事件中得到任何好處。在那些地方，普通的 record、一個 `DbContext` 加上一條查詢
就足夠。我是**按每個 Bounded Context** 作決定，而不是按整個方案。

| 訊號 | 豐富的領域模型 | 簡單 CRUD 或交易腳本（transaction script） |
| --- | --- | --- |
| 必須一直成立的規則（invariant，不變條件） | 很多，而且互相影響 | 很少，主要是欄位驗證 |
| 規則變更的頻率 | 經常，由業務推動 | 很少 |
| 誰在談論它 | 領域專家，用他們自己的語言 | 主要是開發人員 |
| 錯誤狀態的代價 | 高（金錢、合規、信任） | 低，容易人手修正 |
| 讀取與寫入 | 有行為的寫入端 | 主要是讀取 |

## 構件一覽

| 構件 | 是甚麼 | Ordering 例子 |
| --- | --- | --- |
| Entity（實體） | 擁有身分的物件，資料改變時身分保持不變 | `OrderLine`、`Customer` |
| Value Object（值物件） | 只由其值定義的物件，不可變，按值比較 | `Money`、`Discount`、`OrderId` |
| Aggregate（聚合） | 作為一個單位一起變更的一組物件，由一個根守護不變條件 | `Order` 及其 `OrderLine` 項目 |
| Domain Service（領域服務） | 不屬於單一實體的無狀態操作 | 橫跨 `Order` 與 `Customer` 的信用額度檢查 |
| Domain Event（領域事件） | 記錄一件業務關心、已經發生的事 | `OrderPlaced` |
| Repository（儲存庫） | 以類似集合的方式存取整個聚合 | `IOrderRepository` |
| Factory（工廠） | 封裝複雜的建立過程 | `Order.Create(...)` |
| Specification（規格） | 一個有名稱、可重用的業務判斷條件 | 「訂單符合免運費資格」 |

```mermaid
flowchart LR
    App["應用層：PlaceOrderHandler"] --> Repo["IOrderRepository"]
    App --> Svc["OrderPlacementService"]
    Repo --> Root
    subgraph Agg["Order 聚合（一個一致性邊界）"]
        Root["Order（根）"] --> Line1["OrderLine"]
        Root --> Line2["OrderLine"]
        Root --> Disc["Discount（值）"]
        Line1 --> Price["Money（值）"]
    end
    Root -. "只持有 CustomerId" .-> Cust["Customer 聚合"]
    Root -- "引發" --> Evt["OrderPlaced"]
```

## 實體與強型別 ID

實體由其身分定義，而不是由其屬性定義。兩個產品和數量都相同的訂單項目
仍然是兩個不同的項目。

我為每個聚合提供一個強型別 ID。`readonly record struct` 幾乎沒有成本，而且
能防止你在需要 `OrderId` 的地方傳入 `CustomerId`。

```csharp
namespace Ordering.Domain;

public readonly record struct OrderId(Guid Value)
{
    public static OrderId New() => new(Guid.CreateVersion7());
    public override string ToString() => Value.ToString();
}

public readonly record struct OrderLineId(Guid Value)
{
    public static OrderLineId New() => new(Guid.CreateVersion7());
}

public readonly record struct CustomerId(Guid Value);

public readonly record struct ProductId(Guid Value);
```

`Guid.CreateVersion7()`（自 .NET 9 起提供）會建立按時間排序的 GUID，其索引效能
比隨機的第 4 版 GUID 更好。在程式碼中產生 ID 也代表聚合在
接觸資料庫之前已經完整，因此你可以引發包含該 ID 的事件。

## 值物件

值物件沒有身分。`10.00 HKD` 等於任何其他 `10.00 HKD`。值物件是
不可變的：操作會回傳一個新的實例。Martin Fowler 的
[ValueObject](https://martinfowler.com/bliki/ValueObject.html) 一文講解了這個概念，以及
不可變性所能防止的別名（aliasing）錯誤。

C# record 免費提供值相等。重要的設計決定是**驗證放在
哪裏**。把驗證放在建構函式中，並讓屬性唯讀，這樣就不可能存在
無效的 `Money`。

```csharp
namespace Ordering.Domain;

public sealed record Money
{
    public decimal Amount { get; }
    public string Currency { get; }

    // Parameter names match the properties so EF Core can bind them on read.
    public Money(decimal amount, string currency)
    {
        ArgumentOutOfRangeException.ThrowIfNegative(amount);
        ArgumentException.ThrowIfNullOrWhiteSpace(currency);
        if (currency.Length != 3)
        {
            throw new ArgumentException("Use a three-letter ISO 4217 code.", nameof(currency));
        }

        // Simplified: real systems round per currency and per business rule.
        Amount = decimal.Round(amount, 2, MidpointRounding.AwayFromZero);
        Currency = currency.ToUpperInvariant();
    }

    public static Money Zero(string currency) => new(0m, currency);

    public Money Add(Money other)
    {
        EnsureSameCurrency(other);
        return new Money(Amount + other.Amount, Currency);
    }

    public Money Subtract(Money other)
    {
        EnsureSameCurrency(other);
        return new Money(Amount - other.Amount, Currency);
    }

    public Money Multiply(int quantity) => new(Amount * quantity, Currency);

    public bool IsGreaterThan(Money other)
    {
        EnsureSameCurrency(other);
        return Amount > other.Amount;
    }

    private void EnsureSameCurrency(Money other)
    {
        if (other.Currency != Currency)
        {
            throw new InvalidOperationException($"Cannot combine {Currency} with {other.Currency}.");
        }
    }

    public override string ToString() => $"{Amount:0.00} {Currency}";
}
```

為甚麼不用一行的位置式 record `record Money(decimal Amount, string Currency)`？因為
位置式 record 會產生 `init` 屬性，而 `with` 運算式會複製實例，然後
**在不執行你的建構函式的情況下**設定這些屬性。`price with { Amount = -5 }` 可以
編譯，並會跳過驗證。C# 語言參考明確指出，明確宣告的屬性
需要 `init` 或 `set` 存取子才能在 `with` 運算式中被變更，因此唯讀屬性堵住了
這個漏洞。

折扣規則同樣是值物件：

```csharp
namespace Ordering.Domain;

public sealed record Discount
{
    public string Code { get; }
    public decimal Percentage { get; }

    public Discount(string code, decimal percentage)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(code);
        if (percentage is <= 0m or > 50m)
        {
            throw new ArgumentOutOfRangeException(nameof(percentage), "A discount must be above 0% and at most 50%.");
        }

        Code = code.ToUpperInvariant();
        Percentage = percentage;
    }

    public Money AmountOff(Money subtotal) =>
        new(subtotal.Amount * Percentage / 100m, subtotal.Currency);
}
```

## 聚合

我採用 Fowler 的 [DDD_Aggregate](https://martinfowler.com/bliki/DDD_Aggregate.html) 定義：
「DDD 聚合是一組可以當作單一單位處理的領域物件。」
Aggregate Root（聚合根）是唯一的入口。聚合以外的程式碼持有對根的參照，
絕不直接持有 `OrderLine`。

Vaughn Vernon 的三部分論文
[Effective Aggregate Design](https://www.dddcommunity.org/library/vernon_2011/)（2011）提供了一些
我至今仍然遵循的經驗法則，摘要如下：

- **在一致性邊界內為真正的不變條件建模。** 聚合的存在是為了保護在每次交易後
  都必須成立的規則，例如「訂單下單後總額不能再改變」。
- **設計小型聚合。** 大型聚合會載入過多資料，並引致並行衝突。
- **以身分參照其他聚合。** `Order` 持有 `CustomerId`，而不是 `Customer`。
- **在邊界以外使用最終一致性。** 如果規則橫跨多個聚合，就稍後才更新另一個
  聚合，通常由領域事件觸發。

一個實際的後果：**每次交易只變更一個聚合**。如果某個使用案例想變更
兩個，就要問這條規則是否真的需要即時成立。通常並不需要。

### Order 聚合

這是說明用的例子，但它可以編譯，並把所有不變條件集中在一個地方展示。

```csharp
namespace Ordering.Domain;

public enum OrderStatus { Draft, Placed, Cancelled }

public sealed class Order : AggregateRoot
{
    private readonly List<OrderLine> _lines = [];

    public OrderId Id { get; private set; }
    public CustomerId CustomerId { get; private set; }
    public string Currency { get; private set; } = "";
    public OrderStatus Status { get; private set; }
    public Discount? Discount { get; private set; }
    public DateTimeOffset? PlacedAt { get; private set; }

    public IReadOnlyList<OrderLine> Lines => _lines.AsReadOnly();

    public Money Subtotal =>
        _lines.Aggregate(Money.Zero(Currency), (sum, line) => sum.Add(line.LineTotal));

    public Money Total =>
        Discount is null ? Subtotal : Subtotal.Subtract(Discount.AmountOff(Subtotal));

    private Order() { } // for EF Core

    public static Order Create(CustomerId customerId, string currency) => new()
    {
        Id = OrderId.New(),
        CustomerId = customerId,
        Currency = Money.Zero(currency).Currency, // reuse Money's validation
        Status = OrderStatus.Draft,
    };

    public void AddLine(ProductId productId, int quantity, Money unitPrice)
    {
        EnsureDraft();
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(quantity);
        if (unitPrice.Currency != Currency)
        {
            throw new DomainException($"This order is priced in {Currency}.");
        }

        var existing = _lines.Find(l => l.ProductId == productId);
        if (existing is not null)
        {
            existing.IncreaseQuantity(quantity);
            return;
        }

        _lines.Add(new OrderLine(productId, quantity, unitPrice));
    }

    public void ApplyDiscount(Discount discount)
    {
        EnsureDraft();
        if (Discount is not null)
        {
            throw new DomainException("An order can take only one discount.");
        }

        Discount = discount;
    }

    // Called by OrderPlacementService after the credit check passes.
    // The caller passes the time in, so the domain model has no clock dependency.
    internal void Place(DateTimeOffset placedAt)
    {
        EnsureDraft();
        if (_lines.Count == 0)
        {
            throw new DomainException("Cannot place an empty order.");
        }

        Status = OrderStatus.Placed;
        PlacedAt = placedAt;
        Raise(new OrderPlaced(Id, CustomerId, Total, placedAt));
    }

    private void EnsureDraft()
    {
        if (Status != OrderStatus.Draft)
        {
            throw new DomainException($"Order {Id} is {Status} and can no longer change.");
        }
    }
}

public sealed class OrderLine
{
    public OrderLineId Id { get; private set; }
    public ProductId ProductId { get; private set; }
    public int Quantity { get; private set; }
    public Money UnitPrice { get; private set; } = null!;

    public Money LineTotal => UnitPrice.Multiply(Quantity);

    private OrderLine() { } // for EF Core

    internal OrderLine(ProductId productId, int quantity, Money unitPrice)
    {
        Id = OrderLineId.New();
        ProductId = productId;
        Quantity = quantity;
        UnitPrice = unitPrice;
    }

    internal void IncreaseQuantity(int extra)
    {
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(extra);
        Quantity += extra;
    }
}

public sealed class DomainException(string message) : Exception(message);
```

值得照抄的重點：

- 集合是私有的 `List`，以 `IReadOnlyList` 公開。新增項目的唯一途徑是
  `AddLine`，因此「只限草稿」和「相同貨幣」的規則無法被跳過。
- `OrderLine` 的建構函式和變更方法都是 `internal`。只有聚合才能變更它的子物件。
- `Subtotal` 和 `Total` 是計算出來的，不是儲存的，因此永遠不會與訂單項目脫節。
- `Place` 以 `DateTimeOffset` 接收時間。由應用層讀取
  `TimeProvider.GetUtcNow()` 再傳入，因此領域不依賴時鐘，測試亦具確定性。

## 工廠

對於簡單的建立過程，像 `Order.Create` 這樣的靜態工廠方法就足夠。它為這個
操作提供一個來自 Ubiquitous Language（通用語言）的名稱，並保證一個有效的起始狀態。

只有當建立過程需要聚合不應知道的資訊時，才把它移到獨立的工廠類別或領域服務，
例如「以今天的價格按之前的訂單重新下單」，
這需要查詢價格。

## 領域服務

有些規則不屬於單一聚合。信用額度規則需要訂單總額、
顧客的額度及顧客的未清餘額。把它放在 `Order` 上會令 `Order`
需要載入 `Customer`；放在 `Customer` 上則會令 `Customer` 知道訂單的存在。領域服務
讓規則留在領域中，又不會產生這種耦合。

這個服務是純粹的：由應用層載入資料、讀取目前時間，再一併傳入。

```csharp
namespace Ordering.Domain;

public sealed class Customer : AggregateRoot
{
    public CustomerId Id { get; private set; }
    public Money CreditLimit { get; private set; } = null!;

    private Customer() { } // for EF Core

    public Customer(CustomerId id, Money creditLimit)
    {
        Id = id;
        CreditLimit = creditLimit;
    }
}

public abstract record PlacementResult
{
    private PlacementResult() { }

    public sealed record Placed(OrderId OrderId) : PlacementResult;
    public sealed record CreditLimitExceeded(Money Available) : PlacementResult;
}

public sealed class OrderPlacementService
{
    public PlacementResult Place(Order order, Customer customer, Money outstandingBalance, DateTimeOffset placedAt)
    {
        var exposure = outstandingBalance.Add(order.Total);
        if (exposure.IsGreaterThan(customer.CreditLimit))
        {
            var available = customer.CreditLimit.IsGreaterThan(outstandingBalance)
                ? customer.CreditLimit.Subtract(outstandingBalance)
                : Money.Zero(customer.CreditLimit.Currency);
            return new PlacementResult.CreditLimitExceeded(available);
        }

        order.Place(placedAt);
        return new PlacementResult.Placed(order.Id);
    }
}
```

不要把領域服務與應用服務混淆。領域服務持有業務規則，
並以領域型別溝通。應用服務（或命令處理器）負責編排一個使用案例：
載入、呼叫領域、儲存。如果你的「領域服務」會呼叫儲存庫和訊息匯流排，它其實
是應用服務。

## 領域事件

領域事件記錄領域中發生過的事，以過去式命名。在聚合內部、
狀態改變的那一刻引發它，稍後才分派。

```csharp
namespace Ordering.Domain;

public interface IDomainEvent
{
    DateTimeOffset OccurredAt { get; }
}

public sealed record OrderPlaced(
    OrderId OrderId, CustomerId CustomerId, Money Total, DateTimeOffset OccurredAt) : IDomainEvent;

public abstract class AggregateRoot
{
    private readonly List<IDomainEvent> _domainEvents = [];

    public IReadOnlyList<IDomainEvent> DomainEvents => _domainEvents.AsReadOnly();

    protected void Raise(IDomainEvent domainEvent) => _domainEvents.Add(domainEvent);

    public void ClearDomainEvents() => _domainEvents.Clear();
}
```

Microsoft 的[領域事件指南](https://learn.microsoft.com/en-us/dotnet/architecture/microservices/microservice-ddd-cqrs-patterns/domain-events-design-implementation)
劃出了我所採用的界線：

| | 領域事件 | 整合事件（Integration Event） |
| --- | --- | --- |
| 受眾 | 同一個 Bounded Context 內的處理器 | 其他 Bounded Context 及服務 |
| 傳輸 | 程序內 | 訊息代理，非同步 |
| 型別 | 領域型別（`Money`、`OrderId`） | 基本型別、有版本的合約 |
| 時機 | 提交之前或之後立即 | 只在成功提交之後 |
| 例子 | `OrderPlaced` | `Ordering.Contracts` 中的 `OrderPlacedIntegrationEvent` |

同一份指南建議在聚合上收集事件，並在 `SaveChanges` 之前或之後
立即分派，並指出這個選擇決定了副作用是共用同一個
交易，還是需要最終一致性。

### 不用函式庫的小型分派器

分派領域事件不需要 mediator 函式庫。以下大約只有 20 行：

```csharp
namespace Ordering.Application;

using Ordering.Domain;

public interface IDomainEventHandler
{
    Task HandleAsync(IDomainEvent domainEvent, CancellationToken ct);
}

public abstract class DomainEventHandler<TEvent> : IDomainEventHandler
    where TEvent : IDomainEvent
{
    public Task HandleAsync(IDomainEvent domainEvent, CancellationToken ct) =>
        domainEvent is TEvent typed ? HandleEventAsync(typed, ct) : Task.CompletedTask;

    protected abstract Task HandleEventAsync(TEvent domainEvent, CancellationToken ct);
}

public sealed class DomainEventDispatcher(IEnumerable<IDomainEventHandler> handlers)
{
    public async Task DispatchAsync(IEnumerable<IDomainEvent> events, CancellationToken ct)
    {
        foreach (var domainEvent in events)
        {
            foreach (var handler in handlers)
            {
                await handler.HandleAsync(domainEvent, ct);
            }
        }
    }
}
```

:::note MediatR 與 AutoMapper 的授權

很多 DDD 範例使用 MediatR 進行分派，並使用 AutoMapper 進行對應。自 2025 年 7 月起，MediatR
13.0.0 及以後版本和 AutoMapper 15.0.0 及以後版本由
[Lucky Penny Software](https://luckypennysoftware.com/) 以雙重授權發佈：商業授權，
或 Reciprocal Public License 1.5。年度總收入低於 USD 5 million（500 萬美元）的機構
及非牟利機構可使用免費的 Community 授權；較早的版本保留原有
授權。加入任何一個套件之前，請先查看最新條款。像上面那樣手寫的分派器，
以及普通的對應方法，都是免費的替代方案。另請參閱
[CQRS 頁面](/docs/dotNet/cqrs)中的說明。

:::

## 儲存庫

儲存庫為應用程式提供**以類似集合的方式存取整個聚合**。我遵循的規則：

- 每個聚合根一個儲存庫，絕不按資料表劃分。沒有 `IOrderLineRepository`。
- 介面位於領域（或應用）層，並以領域型別溝通。
- 它載入及儲存整個聚合，包括子物件。
- 儲存是另一個 Unit of Work（工作單元）呼叫，因此一個使用案例只提交一次。

```csharp
namespace Ordering.Domain;

public interface IOrderRepository
{
    Task<Order?> GetAsync(OrderId id, CancellationToken ct);
    void Add(Order order);
}

public interface ICustomerRepository
{
    Task<Customer?> GetAsync(CustomerId id, CancellationToken ct);
}

public interface IUnitOfWork
{
    Task SaveChangesAsync(CancellationToken ct);
}
```

我避免用泛型 `IRepository<T>` 包裝 `DbContext`。`DbContext` 本身已經是工作單元，
`DbSet` 本身已經是泛型儲存庫。泛型包裝會多加一層，而且通常會洩漏
`IQueryable`，令查詢邏輯散落到每個呼叫端。畫面所需的查詢屬於讀取
端；請參閱 [CQRS](/docs/dotNet/cqrs) 及[資料存取層頁面](/docs/dotNet/dal)。

## 規格

規格為一個業務判斷條件命名，讓你可以在程式碼和查詢中重用。保持它
小巧並以運算式為基礎，讓 EF Core 可以轉譯：

```csharp
namespace Ordering.Domain;

public static class OrderSpecifications
{
    public static readonly System.Linq.Expressions.Expression<Func<Order, bool>> AwaitingFulfilment =
        order => order.Status == OrderStatus.Placed;
}
```

當同一條規則出現在多個地方時才使用。在你有三個真實的規格之前，
不要建立規格框架。

## 分層與相依關係

領域專案不參照 EF Core、ASP.NET Core 或任何基礎設施套件。
Microsoft 的[以 DDD 為導向的微服務指南](https://learn.microsoft.com/en-us/dotnet/architecture/microservices/microservice-ddd-cqrs-patterns/ddd-oriented-microservice)
也是這樣說：領域層只相依於 .NET，並應該是普通的類別。Clean、Onion 及
Hexagonal 架構都是同一個概念的變化：相依關係指向內部，朝向領域。

```mermaid
flowchart TB
    Api["Ordering.Api（端點）"] --> AppL["Ordering.Application（使用案例）"]
    Infra["Ordering.Infrastructure（EF Core、outbox）"] --> AppL
    Infra --> Dom["Ordering.Domain（實體、值、事件）"]
    AppL --> Dom
    Api -. "只在組合根" .-> Infra
```

應用層把請求轉換成領域呼叫：

```csharp
namespace Ordering.Application;

using Ordering.Domain;

public sealed record PlaceOrderLine(Guid ProductId, int Quantity, decimal UnitPrice);

public sealed record PlaceOrderCommand(
    Guid CustomerId, string Currency, IReadOnlyList<PlaceOrderLine> Lines, string? DiscountCode);

public interface IOutstandingBalanceQuery
{
    Task<Money> ForCustomerAsync(CustomerId id, string currency, CancellationToken ct);
}

public interface IDiscountCatalog
{
    Task<Discount?> FindAsync(string code, CancellationToken ct);
}

public sealed class PlaceOrderHandler(
    IOrderRepository orders,
    ICustomerRepository customers,
    IOutstandingBalanceQuery balances,
    IDiscountCatalog discounts,
    OrderPlacementService placement,
    IUnitOfWork unitOfWork,
    TimeProvider clock)
{
    public async Task<PlacementResult> HandleAsync(PlaceOrderCommand command, CancellationToken ct)
    {
        var customerId = new CustomerId(command.CustomerId);
        var customer = await customers.GetAsync(customerId, ct)
            ?? throw new InvalidOperationException($"Customer {customerId} not found.");

        var order = Order.Create(customerId, command.Currency);
        foreach (var line in command.Lines)
        {
            order.AddLine(new ProductId(line.ProductId), line.Quantity, new Money(line.UnitPrice, command.Currency));
        }

        if (command.DiscountCode is { } code && await discounts.FindAsync(code, ct) is { } discount)
        {
            order.ApplyDiscount(discount);
        }

        var outstanding = await balances.ForCustomerAsync(customerId, command.Currency, ct);
        var result = placement.Place(order, customer, outstanding, clock.GetUtcNow());

        if (result is PlacementResult.Placed)
        {
            orders.Add(order);
            await unitOfWork.SaveChangesAsync(ct);
        }

        return result;
    }
}
```

在真實系統中，價格來自產品目錄，而不是來自請求。範例把價格傳入只是為了
保持簡短。

## 使用 EF Core 持久化

EF Core 可以對應一個封裝良好的模型，而不需要在領域中加入持久化的考量。
對應設定位於 `Ordering.Infrastructure`。

### 以複雜型別或擁有型別對應值物件

**Complex type（複雜型別）** 在
[EF Core 8](https://learn.microsoft.com/en-us/ef/core/what-is-new/ef-core-8.0/whatsnew) 引入，現在是對應值物件的建議方式。
[複雜型別官方說明](https://learn.microsoft.com/en-us/ef/core/modeling/complex-types)
指出，Owned type（擁有型別）仍然是實體型別，帶有隱藏的鍵和參照語義，並
鼓勵把值物件改為複雜型別。EF Core 8 的版本說明已有 struct 範例，但複雜型別指南把 struct
支援列在 EF Core 10 之下，所以請在你使用的 EF Core 版本上確認實際行為。

| 需要 | 複雜型別（`ComplexProperty`） | 擁有型別（`OwnsOne` / `OwnsMany`） |
| --- | --- | --- |
| 語義 | 值，沒有身分 | 帶有隱藏鍵的實體 |
| Record 與 struct | 類別、record 及 struct（EF Core 8 起支援 struct；不支援 struct 集合） | 類別及 record |
| 獨立資料表或指向實體的導覽 | 不支援 | 支援（`ToTable`、參照一般實體） |
| 可選的值 | EF Core 10 起（至少需要一個必填屬性） | 支援 |
| 集合 | EF Core 10 起；在關聯式資料庫上對應為 JSON | 支援，獨立資料表或 JSON |
| 以 JSON 儲存 | EF Core 10 起，使用 `ToJson()` | 支援 |
| 新值物件的建議做法 | 是 | 只在複雜型別暫時做不到時 |

EF Core 11 加入更多複雜型別支援，包括複雜型別屬性上的鍵和索引、
TPT 及 TPC 繼承中的複雜型別，以及 Azure Cosmos DB 支援。請參閱
[What's new in EF Core 11](https://learn.microsoft.com/en-us/ef/core/what-is-new/ef-core-11.0/whatsnew)。

`OrderLine` **不是**值物件：它有身分，並會隨時間改變。把它對應為
同一個聚合中的實體。

### 對應 Order 聚合

```csharp
namespace Ordering.Infrastructure;

using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Ordering.Domain;

internal sealed class OrderConfiguration : IEntityTypeConfiguration<Order>
{
    public void Configure(EntityTypeBuilder<Order> builder)
    {
        builder.HasKey(o => o.Id);
        builder.Property(o => o.Id).ValueGeneratedNever();
        builder.Property(o => o.Currency).HasMaxLength(3);
        builder.Property(o => o.Status).HasConversion<string>().HasMaxLength(16);

        builder.ComplexProperty(o => o.Discount, discount =>
        {
            discount.Property(d => d.Code).HasMaxLength(32);
            discount.Property(d => d.Percentage).HasPrecision(5, 2);
        });

        // Required FK: lines cannot exist without their order and are deleted with it.
        builder.HasMany(o => o.Lines).WithOne().HasForeignKey("OrderId").IsRequired();
        builder.Navigation(o => o.Lines)
            .UsePropertyAccessMode(PropertyAccessMode.Field)
            .AutoInclude();

        // Optimistic concurrency without a property on the domain class.
        builder.Property<byte[]>("RowVersion").IsRowVersion();

        builder.Ignore(o => o.DomainEvents);
    }
}

internal sealed class CustomerConfiguration : IEntityTypeConfiguration<Customer>
{
    public void Configure(EntityTypeBuilder<Customer> builder)
    {
        builder.HasKey(c => c.Id);
        builder.Property(c => c.Id).ValueGeneratedNever();

        builder.ComplexProperty(c => c.CreditLimit, limit =>
        {
            limit.Property(m => m.Amount).HasPrecision(18, 2);
            limit.Property(m => m.Currency).HasMaxLength(3);
        });

        builder.Ignore(c => c.DomainEvents);
    }
}

internal sealed class OrderLineConfiguration : IEntityTypeConfiguration<OrderLine>
{
    public void Configure(EntityTypeBuilder<OrderLine> builder)
    {
        builder.ToTable("OrderLines");
        builder.HasKey(l => l.Id);
        builder.Property(l => l.Id).ValueGeneratedNever();

        builder.ComplexProperty(l => l.UnitPrice, price =>
        {
            price.Property(m => m.Amount).HasPrecision(18, 2);
            price.Property(m => m.Currency).HasMaxLength(3);
        });
    }
}
```

各部分的作用：

- **唯讀的 `Money` 屬性。** 按慣例，EF Core 不會對應沒有 setter 的屬性，
  因此設定中明確對應 `Amount` 和 `Currency`，而 EF Core 會使用相符的
  建構函式來具體化值。請參閱
  [有建構函式的實體型別](https://learn.microsoft.com/en-us/ef/core/modeling/constructors)。
- **可選的 `Discount`。** 可為 null 的複雜屬性需要 EF Core 10 或以後版本。在 EF Core 8 或 9，
  請改為把 `Discount` 對應為擁有型別或兩個可為 null 的欄位。
- **封裝的集合。** `UsePropertyAccessMode(PropertyAccessMode.Field)` 令 EF Core 讀寫
  `_lines` 這個 backing field（支援欄位），因此公開介面只需要 `IReadOnlyList`。請參閱
  [支援欄位](https://learn.microsoft.com/en-us/ef/core/modeling/backing-field)。
- **整體載入聚合。** `AutoInclude()` 在每次載入訂單時都會載入訂單項目，這
  符合聚合「要麼全部載入，要麼完全不載入」的規則。請參閱
  [積極式載入](https://learn.microsoft.com/en-us/ef/core/querying/related-data/eager)。
- **影子資料列版本（shadow row version）。** 在 SQL Server 上，`IsRowVersion()` 令 EF Core 在兩個使用者變更同一張訂單時拋出
  `DbUpdateConcurrencyException`。請參閱
  [處理並行衝突](https://learn.microsoft.com/en-us/ef/core/saving/concurrency)。
  在 PostgreSQL 上使用 Npgsql 時，可以把一個 `uint` 屬性對應到 `xmin` 系統欄作為並行權杖，
  而不必另加資料列版本欄；請參閱
  [Npgsql 並行權杖](https://www.npgsql.org/efcore/modeling/concurrency.html)。
- **忽略事件。** `_domainEvents` 欄位符合 EF Core 的支援欄位命名慣例，
  因此每個聚合的設定都明確忽略 `DomainEvents`，而不是靠運氣。

### 以值轉換器處理強型別 ID

在 `ConfigureConventions` 中為每個 ID 型別註冊一個 value converter（值轉換器）：

```csharp
namespace Ordering.Infrastructure;

using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage.ValueConversion;
using Ordering.Domain;

public sealed class OrderingDbContext(DbContextOptions<OrderingDbContext> options)
    : DbContext(options), IUnitOfWork
{
    public DbSet<Order> Orders => Set<Order>();
    public DbSet<Customer> Customers => Set<Customer>();
    public DbSet<OutboxMessage> OutboxMessages => Set<OutboxMessage>();

    protected override void ConfigureConventions(ModelConfigurationBuilder configurationBuilder)
    {
        configurationBuilder.Properties<OrderId>().HaveConversion<OrderIdConverter>();
        configurationBuilder.Properties<OrderLineId>().HaveConversion<OrderLineIdConverter>();
        configurationBuilder.Properties<CustomerId>().HaveConversion<CustomerIdConverter>();
        configurationBuilder.Properties<ProductId>().HaveConversion<ProductIdConverter>();
    }

    protected override void OnModelCreating(ModelBuilder modelBuilder) =>
        modelBuilder.ApplyConfigurationsFromAssembly(typeof(OrderingDbContext).Assembly);

    async Task IUnitOfWork.SaveChangesAsync(CancellationToken ct) => await SaveChangesAsync(ct);
}

internal sealed class OrderIdConverter()
    : ValueConverter<OrderId, Guid>(id => id.Value, value => new OrderId(value));

internal sealed class OrderLineIdConverter()
    : ValueConverter<OrderLineId, Guid>(id => id.Value, value => new OrderLineId(value));

internal sealed class CustomerIdConverter()
    : ValueConverter<CustomerId, Guid>(id => id.Value, value => new CustomerId(value));

internal sealed class ProductIdConverter()
    : ValueConverter<ProductId, Guid>(id => id.Value, value => new ProductId(value));
```

來自
[值轉換官方說明](https://learn.microsoft.com/en-us/ef/core/modeling/value-conversions)
的兩項提醒：其「以值物件作為鍵」的例子附有一則說明，指出展示這個模式不代表
團隊建議使用它；而且大多數透過轉換器對應的鍵都不支援值產生。
這就是為甚麼 ID 是在程式碼中以 `Guid.CreateVersion7()` 建立，而鍵則設定為
`ValueGeneratedNever()`。我認為型別安全是值得的；請為你的團隊權衡。

### 從 SaveChanges 分派領域事件

EF Core 的
[SaveChanges interceptor（攔截器）](https://learn.microsoft.com/en-us/ef/core/logging-events-diagnostics/interceptors)
在資料庫寫入之前（`SavingChangesAsync`）和之後（`SavedChangesAsync`）都有掛鈎。
`SavedChangesAsync` 在 `SaveChanges` 完成後執行。只有在沒有明確或環境外層交易
（`BeginTransaction` 或 `TransactionScope`）時，這才代表已經提交；在外層交易之內，
該交易仍可能回滾。要讓程序內處理器在 `SaveChanges` 成功後才執行：

```csharp
namespace Ordering.Infrastructure;

using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Ordering.Application;
using Ordering.Domain;

public sealed class DispatchDomainEventsInterceptor(DomainEventDispatcher dispatcher)
    : SaveChangesInterceptor
{
    public override async ValueTask<int> SavedChangesAsync(
        SaveChangesCompletedEventData eventData, int result, CancellationToken cancellationToken = default)
    {
        if (eventData.Context is DbContext context)
        {
            var roots = context.ChangeTracker.Entries<AggregateRoot>()
                .Select(e => e.Entity)
                .Where(r => r.DomainEvents.Count > 0)
                .ToList();

            var events = roots.SelectMany(r => r.DomainEvents).ToList();
            roots.ForEach(r => r.ClearDomainEvents());

            await dispatcher.DispatchAsync(events, cancellationToken);
        }

        return await base.SavedChangesAsync(eventData, result, cancellationToken);
    }
}
```

這適用於同一個上下文內、可以重試或遺失的副作用，例如
重新整理快取。對於其他系統所依賴的任何事情，它**並不**可靠：如果程序
在提交和處理器之間停止，事件就會消失。這種情況請使用 outbox。

### 交易式 Outbox（Transactional outbox） {#the-transactional-outbox}

[交易式 outbox](https://microservices.io/patterns/data/transactional-outbox.html) 把
外發訊息與聚合儲存在**同一個資料庫交易**中。然後由背景 worker
讀取 outbox 資料表並發佈訊息。訂單和它的訊息要麼一起儲存，
要麼都不儲存。

```mermaid
flowchart LR
    Handler["PlaceOrderHandler"] -->|SaveChanges| Tx
    subgraph Tx["同一個資料庫交易"]
        OrdersTable["Orders 及 OrderLines 資料列"]
        OutboxTable["OutboxMessages 資料列"]
    end
    Worker["OutboxPublisher（BackgroundService）"] -->|"讀取未處理的訊息"| OutboxTable
    Worker -->|"發佈"| Broker["訊息代理"]
    Broker --> Shipping["Shipping 上下文"]
```

說明用的實作：在 `SavingChangesAsync` 中把領域事件轉換為整合訊息，
讓它們由同一個 `SaveChanges` 呼叫插入。

```csharp
namespace Ordering.Infrastructure;

using System.ComponentModel.DataAnnotations.Schema;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Ordering.Domain;

public sealed class OutboxMessage
{
    public Guid Id { get; init; } = Guid.CreateVersion7();
    public required string Type { get; init; }
    public required string Payload { get; init; }
    public DateTimeOffset OccurredAt { get; init; }
    public DateTimeOffset? ProcessedAt { get; set; }

    // Not stored; lets the interceptor recognise events it has already converted.
    [NotMapped]
    public IDomainEvent? SourceEvent { get; init; }
}

public sealed class OutboxInterceptor : SaveChangesInterceptor
{
    public override ValueTask<InterceptionResult<int>> SavingChangesAsync(
        DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
    {
        if (eventData.Context is DbContext context)
        {
            // Events that already have a pending outbox row from an earlier attempt.
            var converted = context.ChangeTracker.Entries<OutboxMessage>()
                .Where(e => e.State == EntityState.Added && e.Entity.SourceEvent is not null)
                .Select(e => e.Entity.SourceEvent!)
                .ToHashSet(ReferenceEqualityComparer.Instance);

            var messages = context.ChangeTracker.Entries<AggregateRoot>()
                .SelectMany(e => e.Entity.DomainEvents)
                .Where(domainEvent => !converted.Contains(domainEvent))
                .Select(ToOutboxMessage)
                .OfType<OutboxMessage>()
                .ToList();

            context.Set<OutboxMessage>().AddRange(messages);
        }

        return base.SavingChangesAsync(eventData, result, cancellationToken);
    }

    // Only events other contexts care about become integration messages.
    private static OutboxMessage? ToOutboxMessage(IDomainEvent domainEvent) => domainEvent switch
    {
        OrderPlaced e => new OutboxMessage
        {
            Type = "ordering.order-placed.v1",
            OccurredAt = e.OccurredAt,
            SourceEvent = e,
            Payload = JsonSerializer.Serialize(new
            {
                OrderId = e.OrderId.Value,
                CustomerId = e.CustomerId.Value,
                TotalAmount = e.Total.Amount,
                e.Total.Currency,
            }),
        },
        _ => null,
    };
}
```

在設定上下文時註冊攔截器，例如在 `AddDbContext` 中使用 `AddInterceptors(...)`。
outbox 攔截器在寫入之前執行，而分派攔截器在寫入之後
執行，因此 outbox 總能在事件被清除之前看到它們。如果 `SaveChanges` 失敗而呼叫端重試，
事件仍然留在聚合上，而先前的 outbox 資料列仍在變更追蹤器中等待寫入，所以攔截器會略過
已經轉換過的事件，同一則訊息永遠不會寫入兩次。

發佈者是一個 `BackgroundService`，它分批讀取未處理的資料列、發佈它們，然後
設定 `ProcessedAt`。Outbox 的傳遞是**至少一次**：如果在發佈之後、標記資料列之前
當機，訊息就會再次發送，因此消費者必須具冪等性（例如
記錄已處理的訊息 ID）。策略設計頁面在
[團隊與架構](/docs/software-design/domain-driven-design-strategic)
中展示整合事件如何跨越上下文邊界。

## 貧血領域模型

Fowler 在 2003 年把 [anemic domain model（貧血領域模型）](https://martinfowler.com/bliki/AnemicDomainModel.html)
描述為一種反模式：類別看起來像領域物件，但只持有帶 getter 和 setter 的資料，
而所有行為都放在「service」類別中。你付出了對應領域
模型的成本，卻得不到任何好處。

```csharp
// Hypothetical anemic version: any caller can break the rules.
order.Status = OrderStatus.Placed;
order.Lines.Add(new OrderLine { Quantity = -3 });

// Rich: the rule is enforced in one place.
order.AddLine(productId, quantity: 3, unitPrice);
```

修正方法並不是「到處加方法」。把規則移到擁有它所需資料的物件上，
並把 setter 設為私有，讓規則無法被繞過。

## 驗證：不變條件與輸入

兩種驗證，放在兩個地方：

| 類型 | 例子 | 位置 | 失敗方式 |
| --- | --- | --- | --- |
| 輸入驗證 | 數量是數字、貨幣存在、承載資料格式正確 | API 邊緣或應用層 | 帶欄位錯誤的 `400 Bad Request` |
| 領域不變條件 | 訂單在變更前是草稿、每張訂單一個折扣、相同貨幣 | 在聚合或值物件內 | 例外或領域結果 |
| 跨聚合規則 | 總額在信用額度內 | 領域服務 | 領域結果 |

兩者都要做。邊緣驗證提供友善的訊息。領域不變條件令無效狀態無法出現，
即使新的端點或背景工作忘記驗證也一樣。

## 結果或例外

我使用一條簡單的規則：

- **例外**用於被破壞的不變條件和程式錯誤：在已下單的訂單上新增項目、
  負數金額。如果呼叫端正確，這些情況不應發生。
- **結果**用於呼叫端必須處理的預期業務結果：「超出信用額度」是
  正常的答案，而不是當機。上面的 `PlacementResult` 是一個小型的封閉階層（私有
  建構函式阻止其他型別從它衍生），並由 `switch` 運算式處理每個情況。

TDD kata 則改為拋出 `CreditLimitExceededException`。當每個呼叫端都把這個情況視為例外時，
這樣做沒有問題；一旦某個端點必須把它轉換為正常回應，我會偏好使用結果。

```csharp
var response = result switch
{
    PlacementResult.Placed placed => Results.Created($"/orders/{placed.OrderId}", placed),
    PlacementResult.CreditLimitExceeded limit => Results.Problem(
        $"Credit limit exceeded. Available: {limit.Available}.", statusCode: 409),
    _ => throw new System.Diagnostics.UnreachableException(),
};
```

C# 15（配合 .NET 11）加入 union type 和封閉階層，令這種風格更自然，並
讓編譯器檢查是否涵蓋所有情況。語法是新的，因此採用之前請先查看
[What's new in C# 15](https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-15)；
上面的 C# 14 版本現在已可在 .NET 10 和 .NET 11 上運作。

## 測試領域

好的領域模型是方案中最容易測試的程式碼：不需要資料庫、不需要 mock、不需要主機。
測試讀起來就像 given-when-then。
[Test-Driven Development](/docs/software-design/test-driven-development) 一頁展示如何
每次以一個失敗的測試逐步建立這些規則。

```csharp
namespace Ordering.Domain.Tests;

using Ordering.Domain;
using Xunit;

public sealed class OrderTests
{
    private static readonly CustomerId BuyerId = new(Guid.CreateVersion7());
    private static readonly Money Ten = new(10m, "HKD");
    private static readonly DateTimeOffset PlacedAt = new(2026, 12, 19, 2, 0, 0, TimeSpan.Zero);

    [Fact]
    public void Placing_an_order_raises_OrderPlaced_with_the_discounted_total()
    {
        // Given
        var order = Order.Create(BuyerId, "HKD");
        order.AddLine(new ProductId(Guid.CreateVersion7()), 3, Ten);
        order.ApplyDiscount(new Discount("WELCOME10", 10m));
        var service = new OrderPlacementService();

        // When
        var result = service.Place(order, new Customer(BuyerId, new Money(1_000m, "HKD")), Money.Zero("HKD"), PlacedAt);

        // Then
        Assert.IsType<PlacementResult.Placed>(result);
        var placed = Assert.IsType<OrderPlaced>(Assert.Single(order.DomainEvents));
        Assert.Equal(new Money(27m, "HKD"), placed.Total);
        Assert.Equal(PlacedAt, placed.OccurredAt);
    }

    [Fact]
    public void An_order_over_the_credit_limit_is_not_placed()
    {
        var order = Order.Create(BuyerId, "HKD");
        order.AddLine(new ProductId(Guid.CreateVersion7()), 10, Ten);
        var service = new OrderPlacementService();

        var result = service.Place(order, new Customer(BuyerId, new Money(150m, "HKD")), new Money(100m, "HKD"), PlacedAt);

        var exceeded = Assert.IsType<PlacementResult.CreditLimitExceeded>(result);
        Assert.Equal(new Money(50m, "HKD"), exceeded.Available);
        Assert.Equal(OrderStatus.Draft, order.Status);
        Assert.Empty(order.DomainEvents);
    }

    [Fact]
    public void A_second_discount_is_rejected()
    {
        var order = Order.Create(BuyerId, "HKD");
        order.ApplyDiscount(new Discount("WELCOME10", 10m));

        Assert.Throws<DomainException>(() => order.ApplyDiscount(new Discount("VIP", 20m)));
    }
}
```

領域測試傳入固定的 `DateTimeOffset`，因此不需要假時鐘。只有應用層會接觸
`TimeProvider`。測試 `PlaceOrderHandler` 時，`Microsoft.Extensions.TimeProvider.Testing`
套件提供可以設定及推進時間的 `FakeTimeProvider`；請參閱
[TimeProvider 概覽](https://learn.microsoft.com/en-us/dotnet/standard/datetime/timeprovider-overview)。
請注意 `Order.Place` 是 `internal`，因此測試要經過 `OrderPlacementService`，與
正式環境程式碼的做法相同。

用幾個針對真實資料庫引擎的整合測試確保持久化對應正確，
並與這些快速的單元測試分開。

## 常見陷阱

| 陷阱 | 症狀 | 修正 |
| --- | --- | --- |
| 一個巨型聚合 | `Customer` 持有每張訂單；載入緩慢，儲存時衝突 | 小型聚合、以 ID 參照、聚合之間採用最終一致性 |
| 每個資料表一個儲存庫 | `IOrderLineRepository` 讓程式碼可以繞過根變更訂單項目 | 每個聚合根一個儲存庫 |
| 公開 setter 和公開集合 | 規則被任何呼叫端繞過，形成貧血模型 | 私有 setter、`IReadOnlyList`、行為方法 |
| 以位置式 record 表示需驗證的值 | `with` 運算式建立無效實例 | 會驗證的建構函式及唯讀屬性 |
| 領域中出現 EF Core 型別 | 領域專案參照 EF Core，到處都是 attribute | 在 Infrastructure 中使用 Fluent 設定 |
| 包裝 `DbContext` 的泛型儲存庫 | 洩漏的 `IQueryable`，查詢邏輯分散在各層 | 寫入使用專屬儲存庫，另設獨立的讀取端 |
| 在提交前發佈事件 | 其他服務對一張已回滾的訂單採取行動 | 提交後才分派，整合事件使用 outbox |
| 非冪等的消費者 | 重試後重複出貨 | 記錄已處理的訊息 ID，把處理器設計成可重複執行 |
| 呼叫基礎設施的領域服務 | 難以測試的「服務」，其實是使用案例 | 保持領域服務純粹；在應用層編排 |
| 在 CRUD 畫面使用戰術模式 | 大量繁瑣程序，卻沒有規則需要保護 | 領域簡單的地方就用簡單的模型 |

## 檢查清單

- [ ] 上下文足夠複雜，值得使用豐富模型；簡單的部分保持簡單。
- [ ] 每個聚合只有一個根，保護有名稱的不變條件，並且盡可能細小。
- [ ] 聚合之間以強型別 ID 互相參照。
- [ ] 值物件不可變，在建構函式中驗證，並按值比較。
- [ ] 集合是私有的，只能透過根的方法變更。
- [ ] 橫跨聚合的規則放在純粹的領域服務中。
- [ ] 領域事件在聚合中引發，並在提交後分派，或儲存到 outbox。
- [ ] 整合事件是獨立、有版本的合約。
- [ ] 每個聚合根一個儲存庫；每個使用案例一次提交。
- [ ] 領域專案不參照 EF Core 或 ASP.NET Core。
- [ ] 值物件以複雜型別對應；ID 使用轉換器及 `ValueGeneratedNever()`。
- [ ] 以 row version 或並行權杖（concurrency token）處理並行。
- [ ] 領域測試無需資料庫即可執行；少量整合測試涵蓋對應設定。
- [ ] 已檢查第三方套件的授權（例如 MediatR 及 AutoMapper）。

## 參考資料

- Eric Evans, [Domain-Driven Design: Tackling Complexity in the Heart of Software](https://www.informit.com/store/domain-driven-design-tackling-complexity-in-the-heart-9780321125217), Addison-Wesley, 2003.
- Eric Evans, [Domain-Driven Design Reference](https://www.domainlanguage.com/ddd/reference/), Domain Language.
- Vaughn Vernon, [Effective Aggregate Design](https://www.dddcommunity.org/library/vernon_2011/), 第 1 至 3 部分, DDD Community, 2011.
- Vaughn Vernon, [Implementing Domain-Driven Design](https://www.informit.com/store/implementing-domain-driven-design-9780321834577), Addison-Wesley, 2013.
- Martin Fowler, [DDD Aggregate](https://martinfowler.com/bliki/DDD_Aggregate.html).
- Martin Fowler, [Value Object](https://martinfowler.com/bliki/ValueObject.html).
- Martin Fowler, [Anemic Domain Model](https://martinfowler.com/bliki/AnemicDomainModel.html), 2003.
- Microsoft Learn, [Design a DDD-oriented microservice](https://learn.microsoft.com/en-us/dotnet/architecture/microservices/microservice-ddd-cqrs-patterns/ddd-oriented-microservice).
- Microsoft Learn, [Domain events: design and implementation](https://learn.microsoft.com/en-us/dotnet/architecture/microservices/microservice-ddd-cqrs-patterns/domain-events-design-implementation).
- Microsoft Learn, [Complex types](https://learn.microsoft.com/en-us/ef/core/modeling/complex-types), EF Core.
- Microsoft Learn, [Owned entity types](https://learn.microsoft.com/en-us/ef/core/modeling/owned-entities), EF Core.
- Microsoft Learn, [Entity types with constructors](https://learn.microsoft.com/en-us/ef/core/modeling/constructors), EF Core.
- Microsoft Learn, [Backing fields](https://learn.microsoft.com/en-us/ef/core/modeling/backing-field), EF Core.
- Microsoft Learn, [Value conversions](https://learn.microsoft.com/en-us/ef/core/modeling/value-conversions), EF Core.
- Microsoft Learn, [Handling concurrency conflicts](https://learn.microsoft.com/en-us/ef/core/saving/concurrency), EF Core.
- Microsoft Learn, [Interceptors](https://learn.microsoft.com/en-us/ef/core/logging-events-diagnostics/interceptors), EF Core.
- Microsoft Learn, [Eager loading of related data](https://learn.microsoft.com/en-us/ef/core/querying/related-data/eager), EF Core.
- Microsoft Learn, [What's new in EF Core 8](https://learn.microsoft.com/en-us/ef/core/what-is-new/ef-core-8.0/whatsnew).
- Microsoft Learn, [What's new in EF Core 11](https://learn.microsoft.com/en-us/ef/core/what-is-new/ef-core-11.0/whatsnew).
- Npgsql, [Concurrency tokens](https://www.npgsql.org/efcore/modeling/concurrency.html), Npgsql Entity Framework Core provider.
- Chris Richardson, [Pattern: Transactional outbox](https://microservices.io/patterns/data/transactional-outbox.html), microservices.io.
- Microsoft Learn, [Records](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/record), C# 參考.
- Microsoft Learn, [What's new in C# 14](https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-14) and [What's new in C# 15](https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-15).
- Microsoft Learn, [Guid.CreateVersion7 method](https://learn.microsoft.com/en-us/dotnet/api/system.guid.createversion7).
- Microsoft Learn, [What is TimeProvider?](https://learn.microsoft.com/en-us/dotnet/standard/datetime/timeprovider-overview)
- Microsoft, [.NET and .NET Core support policy](https://dotnet.microsoft.com/en-us/platform/support/policy/dotnet-core).
- Lucky Penny Software, [MediatR and AutoMapper licensing](https://luckypennysoftware.com/).
