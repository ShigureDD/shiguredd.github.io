---
sidebar_position: 3
description: Tactical Domain-Driven Design in C# 14 and .NET 10, covering entities, value objects, aggregates, domain services, domain events, repositories and EF Core persistence, with an online ordering example.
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

# Domain-Driven Design: tactical patterns in C#

Tactical patterns are the building blocks you use **inside one Bounded Context**: entities, value
objects, aggregates, domain services, domain events, repositories and factories. They help you put
business rules in one obvious place and keep them there. They do not replace the strategic work.
If you have not drawn your boundaries yet, start with
[Domain-Driven Design: strategic design](/docs/software-design/domain-driven-design-strategic).

The running example is the same as the rest of the Software Design set: the **Ordering** context of
an online shop. An order has lines, prices are `Money`, a customer has a credit limit, an order can
take one discount, and placing an order raises an `OrderPlaced` event. The
[Test-Driven Development](/docs/software-design/test-driven-development) page grows a smaller
version of this model test first: a positional `Money` with operators, a discount policy, and a
credit check inside `Order.Place` that throws. This page shows a fuller version and explains the
trade-offs where the two differ (validated `Money`, a domain service for the credit check, and a
result instead of an exception). Both are reasonable; pick one per codebase and stay consistent.

:::info Versions used on this page

The samples target **.NET 10 (LTS) and C# 14**, which is the default language version for
`net10.0`. .NET 11 (STS) and EF Core 11 shipped in November 2026; the samples also compile there
(C# 15 is the default for `net11.0`). .NET 10 and .NET 11 are both supported until November 2028.
Check the [.NET support policy](https://dotnet.microsoft.com/en-us/platform/support/policy/dotnet-core)
before you choose.

:::

## When to use tactical patterns, and when not to

Use them where the business rules are rich and change often: pricing, discounts, credit checks,
order lifecycles. That is usually your core subdomain.

Do not use them everywhere. A reference-data screen, a reporting query or a thin CRUD admin page
gains nothing from aggregates and domain events. Plain records, a `DbContext` and a query are
fine there. I decide **per Bounded Context**, not per solution.

| Signal | Rich domain model | Simple CRUD or transaction script |
| --- | --- | --- |
| Rules that must always hold (invariants) | Many, and they interact | Few, mostly field validation |
| How often rules change | Often, driven by the business | Rarely |
| Who talks about it | Domain experts, in their own words | Mostly developers |
| Cost of a wrong state | High (money, compliance, trust) | Low, easy to fix by hand |
| Read vs write | Write side with behaviour | Mostly reads |

## Building blocks at a glance

| Building block | What it is | Ordering example |
| --- | --- | --- |
| Entity | Object with an identity that stays the same while its data changes | `OrderLine`, `Customer` |
| Value Object | Object defined only by its values, immutable, compared by value | `Money`, `Discount`, `OrderId` |
| Aggregate | Cluster of objects changed as one unit, with one root that guards the invariants | `Order` with its `OrderLine` items |
| Domain Service | Stateless operation that does not belong to one entity | Credit-limit check across `Order` and `Customer` |
| Domain Event | Record of something that happened that the business cares about | `OrderPlaced` |
| Repository | Collection-like access to whole aggregates | `IOrderRepository` |
| Factory | Encapsulates complex creation | `Order.Create(...)` |
| Specification | A named, reusable business predicate | "Order is eligible for free shipping" |

```mermaid
flowchart LR
    App["Application: PlaceOrderHandler"] --> Repo["IOrderRepository"]
    App --> Svc["OrderPlacementService"]
    Repo --> Root
    subgraph Agg["Order aggregate (one consistency boundary)"]
        Root["Order (root)"] --> Line1["OrderLine"]
        Root --> Line2["OrderLine"]
        Root --> Disc["Discount (value)"]
        Line1 --> Price["Money (value)"]
    end
    Root -. "CustomerId only" .-> Cust["Customer aggregate"]
    Root -- raises --> Evt["OrderPlaced"]
```

## Entities and strongly typed IDs

An entity is defined by its identity, not by its attributes. Two order lines with the same product
and quantity are still two different lines.

I give every aggregate a strongly typed ID. A `readonly record struct` costs almost nothing and
stops you from passing a `CustomerId` where an `OrderId` was expected.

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

`Guid.CreateVersion7()` (available since .NET 9) creates time-ordered GUIDs, which index better
than random version 4 GUIDs. Generating IDs in code also means the aggregate is complete before it
touches the database, so you can raise events that contain the ID.

## Value objects

A value object has no identity. `10.00 HKD` is equal to any other `10.00 HKD`. Value objects are
immutable: an operation returns a new instance. Martin Fowler's
[ValueObject](https://martinfowler.com/bliki/ValueObject.html) article covers the idea and the
aliasing bugs that immutability prevents.

C# records give you value equality for free. The important design choice is **where validation
lives**. Put it in the constructor and make the properties read-only, so no invalid `Money` can
exist.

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

Why not the one-line positional record `record Money(decimal Amount, string Currency)`? Because
positional records generate `init` properties, and a `with` expression copies the instance and then
sets those properties **without running your constructor**. `price with { Amount = -5 }` would
compile and skip the validation. The C# reference confirms that explicitly declared properties
need an `init` or `set` accessor to be changed in a `with` expression, so read-only properties close
that hole.

The discount rule is a value object too:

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

## Aggregates

Fowler's [DDD_Aggregate](https://martinfowler.com/bliki/DDD_Aggregate.html) definition is the one I
use: "A DDD aggregate is a cluster of domain objects that can be treated as a single unit." The
aggregate root is the only entry point. Code outside the aggregate holds a reference to the root,
never to an `OrderLine` directly.

Vaughn Vernon's three-part paper
[Effective Aggregate Design](https://www.dddcommunity.org/library/vernon_2011/) (2011) gives rules
of thumb that I still follow, summarised here:

- **Model true invariants in consistency boundaries.** An aggregate exists to protect rules that
  must be true after every transaction, such as "the total cannot change after the order is placed".
- **Design small aggregates.** Big aggregates load too much data and cause concurrency conflicts.
- **Reference other aggregates by identity.** `Order` holds a `CustomerId`, not a `Customer`.
- **Use eventual consistency outside the boundary.** If a rule spans aggregates, update the other
  aggregate later, usually from a domain event.

A practical consequence: **change one aggregate per transaction**. If a use case wants to change
two, ask whether the rule is truly immediate. Usually it is not.

### The Order aggregate

This is illustrative, but it compiles and shows every invariant in one place.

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

Points worth copying:

- The collection is a private `List` exposed as `IReadOnlyList`. The only way to add a line is
  `AddLine`, so the "draft only" and "same currency" rules cannot be skipped.
- `OrderLine` constructors and mutators are `internal`. Only the aggregate changes its children.
- `Subtotal` and `Total` are computed, not stored, so they can never drift from the lines.
- `Place` takes the time as a `DateTimeOffset`. The application layer reads
  `TimeProvider.GetUtcNow()` and passes it in, so the domain has no clock dependency and tests are
  deterministic.

## Factories

For simple creation a static factory method such as `Order.Create` is enough. It gives the
operation a name from the Ubiquitous Language and guarantees a valid starting state.

Move creation into a separate factory class or domain service only when it needs information the
aggregate should not know about, for example "reorder from a previous order using today's prices",
which needs a price lookup.

## Domain services

Some rules do not belong to a single aggregate. The credit-limit rule needs the order total, the
customer's limit and the customer's outstanding balance. Putting it on `Order` would make `Order`
load `Customer`; putting it on `Customer` would make `Customer` know about orders. A domain service
keeps it in the domain without that coupling.

The service is pure: the application layer loads the data, reads the current time and passes both in.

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

Do not confuse domain services with application services. A domain service holds a business rule
and talks in domain types. An application service (or command handler) orchestrates a use case:
load, call the domain, save. If your "domain service" calls a repository and a message bus, it is
an application service.

## Domain events

A domain event records something that happened in the domain, named in the past tense. Raise it
inside the aggregate, at the moment the state changes, and dispatch it later.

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

Microsoft's [domain events guide](https://learn.microsoft.com/en-us/dotnet/architecture/microservices/microservice-ddd-cqrs-patterns/domain-events-design-implementation)
draws the line I use:

| | Domain event | Integration event |
| --- | --- | --- |
| Audience | Handlers in the same Bounded Context | Other Bounded Contexts and services |
| Transport | In process | Message broker, asynchronous |
| Types | Domain types (`Money`, `OrderId`) | Primitive, versioned contract |
| When | Right before or right after commit | Only after a successful commit |
| Example | `OrderPlaced` | `OrderPlacedIntegrationEvent` in `Ordering.Contracts` |

The same guide recommends collecting events on the aggregate and dispatching them right before or
right after `SaveChanges`, and points out that this choice decides whether side effects share the
transaction or need eventual consistency.

### A small dispatcher without a library

You do not need a mediator library to dispatch domain events. This is about 20 lines:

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

:::note Licensing of MediatR and AutoMapper

Many DDD samples use MediatR for dispatch and AutoMapper for mapping. Since July 2025, MediatR
13.0.0 and later and AutoMapper 15.0.0 and later are published by
[Lucky Penny Software](https://luckypennysoftware.com/) under a dual licence: a commercial licence,
or the Reciprocal Public License 1.5. There is a free Community licence for organisations under
USD 5 million annual gross revenue and for non-profits; earlier versions keep their original
licences. Check the current terms before you add either package. A hand-written dispatcher like the
one above, and plain mapping methods, are free alternatives. See also the note on the
[CQRS page](/docs/dotNet/cqrs).

:::

## Repositories

A repository gives the application **collection-like access to whole aggregates**. Rules I follow:

- One repository per aggregate root, never per table. There is no `IOrderLineRepository`.
- The interface lives in the domain (or application) layer and speaks domain types.
- It loads and saves the whole aggregate, including children.
- Saving is a separate unit-of-work call, so one use case commits once.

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

I avoid a generic `IRepository<T>` wrapped around `DbContext`. `DbContext` already is a unit of work
and `DbSet` already is a generic repository. A generic wrapper adds a layer and usually leaks
`IQueryable`, which lets query logic escape into every caller. Queries for screens belong on the read
side; see [CQRS](/docs/dotNet/cqrs) and the [data access layer page](/docs/dotNet/dal).

## Specifications

A specification names a business predicate so you can reuse it in code and in queries. Keep it
small and expression based so EF Core can translate it:

```csharp
namespace Ordering.Domain;

public static class OrderSpecifications
{
    public static readonly System.Linq.Expressions.Expression<Func<Order, bool>> AwaitingFulfilment =
        order => order.Status == OrderStatus.Placed;
}
```

Use them when the same rule appears in several places. Do not build a specification framework
before you have three real ones.

## Layers and dependencies

The domain project has no reference to EF Core, ASP.NET Core or any infrastructure package.
Microsoft's [DDD-oriented microservice guide](https://learn.microsoft.com/en-us/dotnet/architecture/microservices/microservice-ddd-cqrs-patterns/ddd-oriented-microservice)
says the same: the domain layer depends only on .NET and should be plain classes. Clean, Onion and
Hexagonal architecture are variations of this one idea: dependencies point inward, toward the domain.

```mermaid
flowchart TB
    Api["Ordering.Api (endpoints)"] --> AppL["Ordering.Application (use cases)"]
    Infra["Ordering.Infrastructure (EF Core, outbox)"] --> AppL
    Infra --> Dom["Ordering.Domain (entities, values, events)"]
    AppL --> Dom
    Api -. "composition root only" .-> Infra
```

The application layer turns a request into domain calls:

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

In a real system, prices come from a catalogue, not from the request. The sample passes them in to
stay short.

## Persistence with EF Core

EF Core can map a well-encapsulated model without adding persistence concerns to the domain. The
mapping lives in `Ordering.Infrastructure`.

### Complex types or owned types for value objects

**Complex types**, introduced in
[EF Core 8](https://learn.microsoft.com/en-us/ef/core/what-is-new/ef-core-8.0/whatsnew), are now the
recommended way to map value objects. The
[complex types documentation](https://learn.microsoft.com/en-us/ef/core/modeling/complex-types)
says owned entity types are still entity types with hidden keys and reference semantics, and
encourages moving value objects to complex types. Struct examples appear in the EF Core 8 release
notes, while the complex types guide lists struct support under EF Core 10, so check the behaviour on
the EF Core version you use.

| Need | Complex type (`ComplexProperty`) | Owned type (`OwnsOne` / `OwnsMany`) |
| --- | --- | --- |
| Semantics | Value, no identity | Entity with a hidden key |
| Records and structs | Classes, records and structs (structs since EF Core 8; collections of structs are not supported) | Classes and records |
| Own table or navigations to entities | No | Yes (`ToTable`, references to regular entities) |
| Optional value | From EF Core 10 (needs at least one required property) | Yes |
| Collections | From EF Core 10; on relational databases mapped to JSON | Yes, own table or JSON |
| Stored as JSON | From EF Core 10 with `ToJson()` | Yes |
| Recommended for new value objects | Yes | Only if a complex type cannot do it yet |

EF Core 11 adds more complex type support, including keys and indexes on complex type properties,
complex types on TPT and TPC inheritance, and Azure Cosmos DB support. See
[What's new in EF Core 11](https://learn.microsoft.com/en-us/ef/core/what-is-new/ef-core-11.0/whatsnew).

`OrderLine` is **not** a value object: it has an identity and changes over time. Map it as an
entity in the same aggregate.

### Mapping the Order aggregate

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

What each part does:

- **Read-only `Money` properties.** EF Core does not map properties without setters by convention,
  so the configuration maps `Amount` and `Currency` explicitly, and EF Core uses the matching
  constructor to materialise values. See
  [entity types with constructors](https://learn.microsoft.com/en-us/ef/core/modeling/constructors).
- **Optional `Discount`.** A nullable complex property needs EF Core 10 or later. On EF Core 8 or 9,
  map `Discount` as an owned type or as two nullable columns instead.
- **Encapsulated collection.** `UsePropertyAccessMode(PropertyAccessMode.Field)` makes EF Core read
  and write the `_lines` backing field, so `IReadOnlyList` is enough on the public surface. See
  [backing fields](https://learn.microsoft.com/en-us/ef/core/modeling/backing-field).
- **Load the aggregate as a whole.** `AutoInclude()` loads lines whenever an order is loaded, which
  matches the aggregate rule "load all or nothing". See
  [eager loading](https://learn.microsoft.com/en-us/ef/core/querying/related-data/eager).
- **Shadow row version.** `IsRowVersion()` on SQL Server makes EF Core throw
  `DbUpdateConcurrencyException` when two users change the same order. See
  [handling concurrency conflicts](https://learn.microsoft.com/en-us/ef/core/saving/concurrency).
  On PostgreSQL with Npgsql, map a `uint` property to the `xmin` system column as the concurrency
  token instead of adding a row version column; see
  [Npgsql concurrency tokens](https://www.npgsql.org/efcore/modeling/concurrency.html).
- **Ignore events.** The `_domainEvents` field matches EF Core's backing field naming convention,
  so every aggregate configuration ignores `DomainEvents` explicitly rather than relying on luck.

### Strongly typed IDs with value converters

Register one converter per ID type in `ConfigureConventions`:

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

Two cautions from the
[value conversions documentation](https://learn.microsoft.com/en-us/ef/core/modeling/value-conversions):
its "value objects as keys" example comes with a note that showing the pattern does not mean the
team recommends it, and value generation is not supported for most keys mapped through converters.
That is why the IDs are created in code with `Guid.CreateVersion7()` and the keys are configured
with `ValueGeneratedNever()`. I think the type safety is worth it; weigh it for your team.

### Dispatching domain events from SaveChanges

An EF Core
[SaveChanges interceptor](https://learn.microsoft.com/en-us/ef/core/logging-events-diagnostics/interceptors)
has hooks before (`SavingChangesAsync`) and after (`SavedChangesAsync`) the database write.
`SavedChangesAsync` runs once `SaveChanges` has completed. That is after the commit only when there
is no explicit or ambient outer transaction (`BeginTransaction` or `TransactionScope`); inside one,
the outer transaction can still roll back. To run in-process handlers once `SaveChanges` succeeds:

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

This is fine for side effects inside the same context that can be retried or lost, such as
refreshing a cache. It is **not** reliable for anything another system depends on: if the process
stops between the commit and the handler, the event is gone. For that, use an outbox.

### The transactional outbox

The [transactional outbox](https://microservices.io/patterns/data/transactional-outbox.html) saves
outgoing messages in the **same database transaction** as the aggregate. A background worker then
reads the outbox table and publishes the messages. Either both the order and its message are saved,
or neither is.

```mermaid
flowchart LR
    Handler["PlaceOrderHandler"] -->|SaveChanges| Tx
    subgraph Tx["One database transaction"]
        OrdersTable["Orders and OrderLines rows"]
        OutboxTable["OutboxMessages row"]
    end
    Worker["OutboxPublisher (BackgroundService)"] -->|"read unprocessed"| OutboxTable
    Worker -->|publish| Broker["Message broker"]
    Broker --> Shipping["Shipping context"]
```

Illustrative implementation: convert domain events into integration messages in
`SavingChangesAsync`, so they are inserted by the same `SaveChanges` call.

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

Register the interceptors when you configure the context, for example with `AddInterceptors(...)`
in `AddDbContext`. The outbox interceptor runs before the write and the dispatch interceptor runs
after it, so the outbox always sees the events before they are cleared. If `SaveChanges` fails and
the caller retries, the events are still on the aggregate and the earlier outbox rows are still
pending in the change tracker, so the interceptor skips events it has already converted and never
writes the same message twice.

The publisher is a `BackgroundService` that reads unprocessed rows in batches, publishes them and
sets `ProcessedAt`. Outbox delivery is **at least once**: a crash after publishing but before
marking the row means the message is sent again, so consumers must be idempotent (for example, by
recording processed message IDs). The strategic page shows how the integration event crosses the
context boundary in
[Teams and architecture](/docs/software-design/domain-driven-design-strategic).

## Anemic domain model

Fowler described the [anemic domain model](https://martinfowler.com/bliki/AnemicDomainModel.html)
in 2003 as an anti-pattern: classes that look like domain objects but hold only data with getters
and setters, while all behaviour lives in "service" classes. You pay the cost of mapping a domain
model and get none of the benefit.

```csharp
// Hypothetical anemic version: any caller can break the rules.
order.Status = OrderStatus.Placed;
order.Lines.Add(new OrderLine { Quantity = -3 });

// Rich: the rule is enforced in one place.
order.AddLine(productId, quantity: 3, unitPrice);
```

The fix is not "add methods everywhere". Move a rule onto the object that owns the data it needs,
and make setters private so the rule cannot be bypassed.

## Validation: invariants vs input

Two kinds of validation, in two places:

| Kind | Example | Where | How it fails |
| --- | --- | --- | --- |
| Input validation | Quantity is a number, currency is present, payload is well formed | API edge or application layer | `400 Bad Request` with field errors |
| Domain invariant | Order is a draft before it changes, one discount per order, same currency | Inside the aggregate or value object | Exception or domain result |
| Cross-aggregate rule | Total within credit limit | Domain service | Domain result |

Do both. Edge validation gives friendly messages. Domain invariants make invalid states impossible,
even when a new endpoint or a background job forgets to validate.

## Results or exceptions

I use a simple rule:

- **Exceptions** for broken invariants and programming errors: adding a line to a placed order, a
  negative amount. These should not happen if the caller is correct.
- **Results** for expected business outcomes the caller must handle: "credit limit exceeded" is a
  normal answer, not a crash. `PlacementResult` above is a small closed hierarchy (a private
  constructor stops other types deriving from it), and a `switch` expression handles each case.

The TDD kata throws a `CreditLimitExceededException` instead. That is fine when every caller treats
the case as exceptional; I prefer a result once an endpoint must turn it into a normal response.

```csharp
var response = result switch
{
    PlacementResult.Placed placed => Results.Created($"/orders/{placed.OrderId}", placed),
    PlacementResult.CreditLimitExceeded limit => Results.Problem(
        $"Credit limit exceeded. Available: {limit.Available}.", statusCode: 409),
    _ => throw new System.Diagnostics.UnreachableException(),
};
```

C# 15 (with .NET 11) adds union types and closed hierarchies, which make this style more natural and
let the compiler check exhaustiveness. The syntax is new, so check
[What's new in C# 15](https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-15) before you
adopt it; the C# 14 version above works today on both .NET 10 and .NET 11.

## Testing the domain

A good domain model is the easiest code in the solution to test: no database, no mocks, no host.
Tests read like given-when-then. The
[Test-Driven Development](/docs/software-design/test-driven-development) page shows how to grow
these rules one failing test at a time.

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

The domain tests pass a fixed `DateTimeOffset`, so they need no fake clock. Only the application
layer touches `TimeProvider`. When you test `PlaceOrderHandler`, the
`Microsoft.Extensions.TimeProvider.Testing` package ships a `FakeTimeProvider` that can set and
advance time; see the
[TimeProvider overview](https://learn.microsoft.com/en-us/dotnet/standard/datetime/timeprovider-overview).
Note that `Order.Place` is `internal`, so tests go through `OrderPlacementService`, the same way
production code does.

Keep the persistence mapping honest with a few integration tests against a real database engine,
separate from these fast unit tests.

## Common pitfalls

| Pitfall | Symptom | Fix |
| --- | --- | --- |
| One giant aggregate | `Customer` holds every order; loads are slow and saves conflict | Small aggregates, reference by ID, eventual consistency between them |
| Repository per table | `IOrderLineRepository` lets code change lines without the root | One repository per aggregate root |
| Public setters and public collections | Rules bypassed by any caller, anemic model | Private setters, `IReadOnlyList`, behaviour methods |
| Positional records for validated values | `with` expressions create invalid instances | Validating constructor and read-only properties |
| EF Core types in the domain | Domain project references EF Core, attributes everywhere | Fluent configuration in Infrastructure |
| Generic repository over `DbContext` | Leaky `IQueryable`, query logic spread across layers | Specific repositories for writes, a separate read side |
| Events published before commit | Other services act on an order that was rolled back | Dispatch after commit, use an outbox for integration events |
| Non-idempotent consumers | Duplicate shipments after a retry | Record processed message IDs, design handlers to be repeatable |
| Domain services that call infrastructure | Hard-to-test "services" that are really use cases | Keep domain services pure; orchestrate in the application layer |
| Tactical patterns on CRUD screens | Lots of ceremony, no rules to protect | Use a simple model where the domain is simple |

## Checklist

- [ ] The context is complex enough to deserve a rich model; simple areas stay simple.
- [ ] Every aggregate has one root, protects named invariants and is as small as it can be.
- [ ] Aggregates reference each other by strongly typed ID.
- [ ] Value objects are immutable, validated in the constructor and compared by value.
- [ ] Collections are private and changed only through root methods.
- [ ] Rules that span aggregates live in pure domain services.
- [ ] Domain events are raised in the aggregate and dispatched after commit, or saved to an outbox.
- [ ] Integration events are separate, versioned contracts.
- [ ] One repository per aggregate root; one commit per use case.
- [ ] The domain project has no reference to EF Core or ASP.NET Core.
- [ ] Value objects are mapped as complex types; IDs use converters and `ValueGeneratedNever()`.
- [ ] Concurrency is handled with a row version or concurrency token.
- [ ] Domain tests run without a database; a few integration tests cover the mapping.
- [ ] Third-party package licences (for example MediatR and AutoMapper) are checked.

## References

- Eric Evans, [Domain-Driven Design: Tackling Complexity in the Heart of Software](https://www.informit.com/store/domain-driven-design-tackling-complexity-in-the-heart-9780321125217), Addison-Wesley, 2003.
- Eric Evans, [Domain-Driven Design Reference](https://www.domainlanguage.com/ddd/reference/), Domain Language.
- Vaughn Vernon, [Effective Aggregate Design](https://www.dddcommunity.org/library/vernon_2011/), parts 1 to 3, DDD Community, 2011.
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
- Microsoft Learn, [Records](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/record), C# reference.
- Microsoft Learn, [What's new in C# 14](https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-14) and [What's new in C# 15](https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-15).
- Microsoft Learn, [Guid.CreateVersion7 method](https://learn.microsoft.com/en-us/dotnet/api/system.guid.createversion7).
- Microsoft Learn, [What is TimeProvider?](https://learn.microsoft.com/en-us/dotnet/standard/datetime/timeprovider-overview)
- Microsoft, [.NET and .NET Core support policy](https://dotnet.microsoft.com/en-us/platform/support/policy/dotnet-core).
- Lucky Penny Software, [MediatR and AutoMapper licensing](https://luckypennysoftware.com/).
