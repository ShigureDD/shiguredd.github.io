---
sidebar_position: 1
description: Test-Driven Development in practice with .NET and xUnit v3, from red-green-refactor and Canon TDD to test doubles, the Detroit and London schools, a worked ordering kata, acceptance tests, Testcontainers, mutation testing and TDD with AI coding agents.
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

# Test-Driven Development (TDD)

Test-Driven Development is a way of writing code where a small failing test comes first, then just
enough code to make it pass, then a clean-up. The tests are a by-product. The real output is a design
that is easy to change, because every piece of it had to be easy to test before it existed.

This page is how I approach TDD in .NET: what the cycle really is, how tests push the design
around, a full worked kata in an ordering domain, which test doubles to use where, what to test
beyond unit tests, the tooling, and how TDD fits with AI coding agents.

:::note[Versions used on this page]

Examples target **.NET 10** (LTS, supported until November 2028) with **C# 14**. .NET 11 (STS,
released November 2026) works the same way for everything shown here and has the same end of support
date. Tests use **xUnit v3** (the `xunit.v3` package, version 4.x at the time of writing), which
defaults to Microsoft.Testing.Platform. Longer samples are illustrative: they compile in shape, but
trimmed of the usual project plumbing.

:::

## What TDD is

Kent Beck described TDD in *Test-Driven Development: By Example* as a short loop:

1. **Red**: write a small test for the next bit of behaviour and watch it fail.
2. **Green**: make it pass as quickly as possible. Ugly is fine.
3. **Refactor**: remove duplication and improve names while every test stays green.

```mermaid
flowchart LR
    L["Test list"] --> R["Red: one failing test"]
    R --> G["Green: simplest code that passes"]
    G --> F["Refactor: tidy, tests stay green"]
    F -->|"next item"| R
    F -->|"list empty"| D["Done"]
```

In 2023 Beck wrote down what he calls **Canon TDD**, because the term had drifted. The steps are:

1. Write a **test list**: the behaviours and edge cases you expect to need.
2. Turn **exactly one** item into a concrete, runnable test.
3. Change the code to make that test (and all previous ones) pass.
4. **Optionally** refactor to improve the design.
5. Until the list is empty, go back to step 2.

Three details in that post are worth keeping in your head:

- The test list is a living document. New cases you discover go on the list, not straight into code.
- Do not turn the whole list into tests up front. Each test you write teaches you something that
  changes the next one.
- Making it pass and making it right are separate steps ("two hats"). Mixing refactoring into the
  green step is one of the mistakes he calls out.

You stop when, in Beck's words, your fear about the behaviour of the code has turned into boredom.

## What TDD is not

| Misconception | Reality |
| --- | --- |
| "TDD means writing tests" | Writing tests after the code is test-after development. TDD is about the order: the test shapes the code. |
| "TDD means 100% coverage" | High coverage is a side effect, not the goal. A test with no meaningful assertion adds coverage and no safety. |
| "TDD means mocking everything" | That is one school of TDD (the London school), and even there mocks are for roles you own, not for every class. |
| "TDD replaces design" | It moves design into small, frequent decisions. You still need to think about boundaries, which is where DDD helps. |
| "TDD means one test per method" | Tests target **behaviour**. One method may need ten tests; a private helper needs none of its own. |
| "TDD is slow" | It is slower per line written and usually faster per feature shipped, because debugging time drops. Treat this as a trade-off, not a promise. |

## When to use TDD (and when not to)

**Use it when:**

- The logic has rules, edge cases or money involved: pricing, discounts, eligibility, state machines.
- You are fixing a bug. Reproduce it as a failing test first, then fix it. It never comes back silently.
- You are building a domain model. TDD and a rich domain model (see the
  [tactical DDD page](/docs/software-design/domain-driven-design-tactical)) reinforce each other.
- You are about to refactor legacy code. Write characterization tests around it first.
- You hand work to an AI coding agent and want an executable definition of done.

**Skip it or loosen it when:**

- You are spiking to learn an API or prove an idea. Throw the spike away, then test-drive the real thing.
- The code is a thin mapping layer, generated code or pure configuration with no logic.
- You are exploring a UI layout. Visual feedback loops beat assertions there; test the logic behind it.
- The feedback loop is very slow (hardware, long-running jobs). Push logic out to where it is fast,
  and test the slow edge with fewer, broader tests.

## How tests drive design

The value of writing the test first is that you feel the pain of a bad design *before* you commit to
it. The test is the first client of your API. Freeman and Pryce devote a chapter of *Growing
Object-Oriented Software, Guided by Tests* to this, called "Listening to the Tests".

| Pain in the test | What it is telling you | Typical fix |
| --- | --- | --- |
| The arrange section is 40 lines long | The object needs too much to exist | Split responsibilities; introduce a test data builder for real cases |
| You need to mock five collaborators | The class does too much | Extract a smaller object or a domain service |
| You cannot test without a database or clock | A hidden dependency on infrastructure | Pass the dependency in through a port (interface) or a value |
| You mock a mock that returns a mock | Law of Demeter violation | Ask for what you need, not for something that can give it to you |
| You have to test a private method | A hidden concept wants to be its own type | Extract a class or Value Object and test it directly |
| Tests break on every refactor | Tests are coupled to implementation details | Assert on observable behaviour and outputs, not on call sequences |

### Seams, ports and dependency injection

A **seam** (a term from Michael Feathers' *Working Effectively with Legacy Code*) is a place where
you can change behaviour without editing the code at that point. In modern .NET the most useful seam
is a constructor parameter typed as an interface, wired up by dependency injection.

Keep those interfaces **small and role-based**. `ICustomerRepository` with one `FindAsync` method is
easy to fake. A generic `IRepository` of T with twenty methods is not, and it leaks persistence
concerns into every test.

### Keep the domain pure

The easiest code to test is a function of its inputs. I push decisions (prices, limits, state
transitions) into domain types that take values and return values, and keep I/O in a thin
application layer around them. This is the "functional core, imperative shell" idea: the core needs
no doubles at all, and the shell needs only a few broad tests.

### Time and randomness are dependencies

`DateTime.UtcNow`, `Guid.NewGuid()` and `Random.Shared` are hidden inputs. Make them explicit:

- Inject **`TimeProvider`** (built into .NET 8 and later) instead of reading the system clock. Use
  `TimeProvider.System` in production and `FakeTimeProvider` from the
  `Microsoft.Extensions.TimeProvider.Testing` package in tests, which you can `Advance` or `SetUtcNow`.
  `TimeProvider` also drives timers and `Task.Delay`, so timeouts become testable without waiting.
- Better still, let the domain **receive the time as a value** (`placedAt`): the handler reads
  `TimeProvider` and passes the time in. The domain then has no clock dependency at all.
- Treat randomness and ID generation the same way: pass in a seeded `Random`, or generate IDs at the
  edge and pass them in when a test needs to assert on them.

### Do not mock types you do not own

"Only Mock Types That You Own" is a section in chapter 8 of the same book, on building on
third-party code.
If you mock `HttpClient`, `DbContext` or a cloud SDK, your test encodes your *guess* about how that
library behaves. When the guess is wrong, the test passes and production fails.

Instead, wrap the third-party type behind an interface you own and that speaks your domain's
language (`IPaymentGateway`, not `IStripeClient`), mock that, and cover the real adapter with a
small number of integration tests against the real thing (or a container of it).

## Worked kata: an order total with discounts and a credit check

The domain is a small ordering service, the same one used on the
[strategic](/docs/software-design/domain-driven-design-strategic) and
[tactical](/docs/software-design/domain-driven-design-tactical) DDD pages. Here we grow the `Order`
aggregate from nothing, one test at a time. The tactical page shows a fuller version of the model;
this section is about *how* you get there.

### The test list

Before writing any code, I write the list in a comment or a scratch file:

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

The last two items are left on the list at the end of this page on purpose. A test list is rarely
empty in real work.

### Iteration 1: a new order has a total of zero

**Red.** The first test forces the names into existence. It does not compile yet, which counts as red.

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

**Green.** The least code that compiles and passes:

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

**Refactor.** Nothing yet. `Money` is a `record`, so it already has value equality, which is exactly
what a Value Object needs.

### Iteration 2: one line

**Red.**

```csharp
[Fact]
public void Total_OneLine_IsUnitPriceTimesQuantity()
{
    var order = new Order("HKD");

    order.AddLine("SKU-1", new Money(12.50m, "HKD"), quantity: 2);

    Assert.Equal(new Money(25.00m, "HKD"), order.Total);
}
```

**Green.** Beck's **Fake It** move: return a constant. It feels silly, and that is the point. It
proves the test can pass and that the wiring is right, and it leaves the real logic to a test that
demands it.

```csharp
public sealed class Order(string currency)
{
    private Money _total = Money.Zero(currency);

    public Money Total => _total;

    public void AddLine(string sku, Money unitPrice, int quantity) =>
        _total = new Money(25.00m, currency);
}
```

When the real implementation is obvious, Beck's other move, **Obvious Implementation**, is fine
too. Fake It earns its keep when you are unsure.

### Iteration 3: several lines (triangulate, then refactor)

**Red.** A second example the fake cannot satisfy. This is **triangulation**.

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

**Green.** Store the lines and sum them. **Refactor.** With three tests green, the duplication is
visible: amounts are multiplied and added by hand. That arithmetic belongs on `Money`, and a line
deserves its own type.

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

I added the `-` operator during this refactor because the discount work is next on the list. That
is a judgement call; strict practitioners would wait for a test to need it.

### Iteration 4: quantity must be positive

**Red.** A `[Theory]` runs the same test for several inputs.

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

**Green.** The built-in guard helper (available since .NET 8) is enough:

```csharp
public void AddLine(string sku, Money unitPrice, int quantity)
{
    ArgumentOutOfRangeException.ThrowIfNegativeOrZero(quantity);
    _lines.Add(new OrderLine(sku, unitPrice, quantity));
}
```

### Iteration 5: 10% off from 100.00

**Red.** Boundary values are where bugs live, so the cases sit right on and around the threshold.
Attributes cannot hold `decimal` constants, so the data goes in a `TheoryData` member.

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

**Green.** Inline the rule in `Order`: compute `Subtotal`, and if it is at least 100.00, subtract 10%
rounded to two decimals with `MidpointRounding.AwayFromZero`.

While making it pass, the product owner mentions that Gold customers get 15%. That is a new item
for the **test list**, not something to squeeze into the current green step.

### Iteration 6: Gold customers get 15% (the rule becomes a policy)

**Red.** Two variants of one rule is the signal to give the rule a name. I start with a test for the
rule on its own:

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

**Green and refactor.** Extract the rule behind a small interface and inject it into `Order`:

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

`Order` now depends on the role, not on the rule. The old `Order` threshold tests move to
`ThresholdDiscountTests` (they were testing the rule all along), and the `Order` test uses a tiny
hand-written **stub** so it only checks that the discount is subtracted:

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

Which policy a customer gets is an application decision, so it lives outside the aggregate:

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

### Iteration 7: place the order (credit check and a Domain Event)

**Red.** Two tests: the happy path raises `OrderPlaced`, and an order over the available credit is
rejected without raising anything. Note that the time is **passed in as a value**.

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

**Green and refactor.** The finished domain code from this kata (illustrative):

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

Look at what the tests did to the design without anyone planning it up front: `Money` became a real
Value Object with arithmetic, the discount rule became a named, swappable policy, the aggregate
raises a Domain Event instead of calling out to infrastructure, and the domain has no clock, no
database and no logger. Every earlier test still passes, because the convenience constructor
`Order(string)` keeps the old call sites working.

## The application layer and test doubles

The aggregate is pure, so its tests need no doubles. The application service around it is where
doubles earn their place. `PlaceOrderHandler` loads the customer, builds the order, reads the current
time from `TimeProvider` and passes it in to `Place`, saves the order and publishes its events. (If you use a mediator library for this, check
its licence first; the [CQRS page](/docs/dotNet/cqrs) covers the MediatR licence change.)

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

:::note[Save and publish atomically in production]

To keep the example short, the handler saves the order and then publishes its events as two
separate steps, with no unit of work. If publishing fails or the process stops in between, the order
is saved but its event is lost. In production, save the events in the same transaction as the
aggregate and publish them only after the commit, for example with a
[transactional outbox](/docs/software-design/domain-driven-design-tactical#the-transactional-outbox).

:::

The test below uses four kinds of double at once, labelled in comments:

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

`TestContext.Current.CancellationToken` is xUnit v3's per-test token. Passing it through means a
cancelled or timed-out test run stops promptly, and the xUnit analyzers will remind you to use it.

### The five kinds of test double

The vocabulary comes from Gerard Meszaros' *xUnit Test Patterns*, popularised by Martin Fowler:

| Double | What it does | In the example | Assert on it? |
| --- | --- | --- | --- |
| **Dummy** | Fills a parameter; never actually used | `NullLogger<T>.Instance` | No |
| **Stub** | Returns canned answers to calls | `_customers` returning a known customer; `FixedDiscount` | No, it only feeds the test |
| **Spy** | Records calls so the test can inspect them afterwards | `_events`, checked after the act step with `Received(1).PublishAsync(...)`; or a hand-written `RecordingEventPublisher` with a `Published` list | Yes, after the act step |
| **Mock** | Pre-programmed with expectations before the act step, then verifies them | Not used here; for example a Moq `MockBehavior.Strict` mock with `Setup(...)` and `VerifyAll()` | Yes, the verification is the assertion |
| **Fake** | A working, simplified implementation | `InMemoryOrderRepository`, `FakeTimeProvider` | Via its state |

Libraries like NSubstitute blur stub, spy and mock into one object, which is convenient. In
Meszaros' and Fowler's terms, `Received(1)` checks calls after the act step, so `_events` is used as
a spy; a mock has its expectations set before the act step. The distinction still matters when you
read a test: **stubs feed queries, spies and mocks check commands**. If you
find yourself verifying that a query method was called, you are probably testing implementation
details.

A hand-written fake is often better than a library mock for anything stateful, such as repositories.
It is reusable across tests, it fails loudly if the contract is misunderstood, and refactoring tools
update it.

## Schools of TDD

| | Classicist (Detroit / Chicago) | Mockist (London) |
| --- | --- | --- |
| Origin | Beck's *TDD by Example*; the "classical" style in Fowler's *Mocks Aren't Stubs* | Freeman and Pryce, *Growing Object-Oriented Software, Guided by Tests* |
| Unit under test | A behaviour, often a small cluster of real objects | One object, with its collaborators replaced by mocks |
| Doubles | Real objects where cheap; fakes and stubs for slow or external things | Mocks for every collaborator role, to discover interfaces |
| Typical direction | Inside-out: start with the domain core, build outwards | Outside-in: start at the edge (the API), discover roles inwards |
| Strength | Tests survive refactoring; less coupling to structure | Drives clean interfaces and "tell, don't ask" designs |
| Risk | Can build domain pieces nobody ends up needing | Over-specified tests that break when internals change |

In practice I mix them: **outside-in** at the feature level (an acceptance test first), and mostly
**classicist** inside the domain, with mocks only at the ports to the outside world. The kata above
is classicist; `PlaceOrderHandlerTests` verifies calls (with a spy) only on the outbound event
publisher.

## Beyond unit tests

### Pyramid or trophy?

| Model | Shape | Origin | Best fit |
| --- | --- | --- | --- |
| Test pyramid | Many unit tests, fewer integration tests, very few end-to-end tests | Mike Cohn, discussed by Martin Fowler and Ham Vocke | Rich domain logic, backend services |
| Testing trophy | Static analysis at the base, mostly integration tests, some unit and end-to-end | Kent C. Dodds | UI-heavy apps and thin services where most bugs live in the wiring |

Neither shape is a law. Ask where your bugs come from and where your feedback is slow, and put tests
there. For a DDD-style backend, the domain tends to be pyramid-shaped (lots of fast unit tests) and
the edges tend to be trophy-shaped (a handful of real integration tests per adapter).

### Outside-in with an acceptance test first

The **double loop**: an outer, failing acceptance test describes the feature from the outside; inner
red-green-refactor cycles build the pieces until the outer test passes.

```mermaid
flowchart TB
    A["Write a failing acceptance test"] --> U["Write a failing unit test"]
    U --> P["Make it pass"]
    P --> RF["Refactor"]
    RF -->|"acceptance test still red"| U
    RF -->|"acceptance test green"| N["Next feature"]
```

In ASP.NET Core, `WebApplicationFactory` (from `Microsoft.AspNetCore.Mvc.Testing`) hosts the real
app in memory, with the real routing, model binding and DI. From .NET 10 the generated `Program`
class is public, so the old `public partial class Program { }` workaround is no longer needed.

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

`InMemoryCustomerRepository` is another small fake (not shown). `ConfigureTestServices` runs after
the app's own registrations, so it replaces them.

### Integration tests with Testcontainers

For the adapters (EF Core repositories, message publishers), test against the real thing. The EF
Core team **highly discourages the in-memory provider** for this: it is not a relational database,
so fewer queries work or they behave differently, transactions are not supported and raw SQL is not
supported at all.
Their guidance is to test against your real database engine, and Testcontainers makes that cheap by
starting a throwaway container per test class or test run.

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

In xUnit v3, `IAsyncLifetime` methods return `ValueTask`. The `Testcontainers.XunitV3` package
offers ready-made base classes if you prefer not to write the fixture yourself. Containers need a
Docker-compatible runtime on the developer machine and the CI runner.

### Test data builders

When many tests need "an order with some lines", a builder keeps the arrange step short and puts
the defaults in one place:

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

### Naming and structure

- **Name tests after behaviour.** Microsoft's unit testing best practices suggest
  `MethodName_Scenario_ExpectedBehavior`, which is what this page uses. Sentence-style names
  (`Placing_an_order_over_the_credit_limit_is_rejected`) work too; pick one and be consistent.
- **Arrange, Act, Assert.** Separate the three parts with a blank line. One act per test.
- **One reason to fail.** Several asserts are fine if they check one behaviour (the event type and
  its payload). Split the test if they check unrelated behaviours.
- **`[Theory]` for tables of examples.** Use `InlineData` for constants and `TheoryData` (typed) for
  anything else, such as `decimal` values or objects.
- **No logic in tests.** No loops or conditionals deciding what to assert. If a test needs logic, it
  needs its own test.

### Property-based testing, briefly

Example-based tests check the cases you thought of. Property-based tests generate hundreds of inputs
and check a rule that must always hold. **CsCheck** (C#-first) and **FsCheck** (with an xUnit v3
integration package) both work from C#. A CsCheck example:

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

When a property fails, the library shrinks the input to a minimal failing case. That shrunk case is
an excellent new example-based test to add.

## Tooling

### Project setup

```bash
dotnet new install xunit.v3.templates
dotnet new classlib -n Ordering.Domain -o src/Ordering.Domain
dotnet new xunit3 -n Ordering.Domain.Tests -o tests/Ordering.Domain.Tests
dotnet add tests/Ordering.Domain.Tests reference src/Ordering.Domain
dotnet add tests/Ordering.Domain.Tests package NSubstitute
dotnet add tests/Ordering.Domain.Tests package Microsoft.Extensions.TimeProvider.Testing
dotnet add tests/Ordering.Domain.Tests package Microsoft.Testing.Extensions.CodeCoverage
```

xUnit v3 test projects are **executables** (`OutputType` is `Exe`), so you can also run one directly.
The 4.x packages run on Microsoft.Testing.Platform (MTP) v2 by default (`xunit.v3` is the same as
`xunit.v3.mtp-v2`, and `xunit.v3.mtp-off` explicitly disables MTP support).

On the .NET 10 SDK, `dotnet test` defaults to the older VSTest mode. To use MTP mode, opt in once
per repository in `global.json`:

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

If you skip this with an MTP-based test project, the .NET 10 SDK stops with an error saying testing
with the VSTest target is no longer supported. In MTP mode, remove any
`TestingPlatformDotnetTestSupport` property left over from older templates.

### Running tests and coverage

```bash
dotnet test                                   # whole solution
dotnet test --filter-class "*OrderTests"      # xUnit v3 filter options under MTP
dotnet test --coverage --coverage-output-format cobertura
```

The `--coverage` switch comes from the `Microsoft.Testing.Extensions.CodeCoverage` package added in
the setup step; add it to every test project you want coverage for.
Coverlet has an MTP package as well (`coverlet.MTP`, enabled with `--coverlet`). Use coverage to find
**untested behaviour**, not as a target to hit: a coverage gate encourages assertion-free tests.

### Mutation testing with Stryker.NET

Coverage tells you which lines ran. Mutation testing tells you whether your tests would **notice** if
those lines were wrong: Stryker.NET changes your code (`>=` to `>`, `+` to `-`, removes statements)
and reruns the tests. A surviving mutant is a behaviour no test pins down. The boundary cases in
iteration 5 exist exactly to kill the `>=` to `>` mutant.

```bash
dotnet new tool-manifest
dotnet tool install dotnet-stryker
cd tests/Ordering.Domain.Tests
dotnet stryker
```

:::warning[Stryker and Microsoft.Testing.Platform]

Stryker.NET's default test runner is VSTest. Its MTP runner (`--test-runner mtp`) is marked as
preview in the docs, with a note to verify results. For MTP-only xUnit v3 projects, either try the
preview runner and check the report, or keep the VSTest adapter (`xunit.runner.visualstudio`) in the
test project for Stryker runs. Mutation testing is slow, so run it nightly or on the domain project
only, not on every push.

:::

### Continuous integration

A minimal GitHub Actions workflow (action versions current at the time of writing):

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

`ubuntu-latest` runners include Docker, so the Testcontainers tests run there unchanged. Keep the
unit test job fast (under a few minutes); if integration tests are slow, run them as a separate job.

### A note on assertion and mocking library licences

Two popular libraries changed terms in recent years, so check before you adopt them in a commercial
codebase:

- **FluentAssertions** version 8 and later (from January 2025) is free for open-source and
  non-commercial use, and requires a paid licence for commercial use. Version 7 remains under
  Apache 2.0. **AwesomeAssertions** is an Apache 2.0 community fork, and **Shouldly** (BSD) is
  another free option. Plain xUnit `Assert` is always available.
- **Moq** 4.20.0 (August 2023) shipped SponsorLink, which read and hashed the developer's git email
  during builds. After community pushback it was removed in 4.20.2 a day later. Moq is still
  maintained; some teams moved to **NSubstitute** (BSD), which this page uses.

## TDD with AI coding agents

TDD turns out to be one of the best ways to work with an AI coding agent, because a failing test is
an unambiguous, executable spec. My loop:

1. **I write the test list** and the first failing test myself. The test is the contract; writing it
   is where the thinking happens.
2. **The agent makes it green.** I ask for the smallest change that passes, without touching the
   tests. Agents are fast at this step.
3. **I review, then we refactor.** I read the diff like a pull request, ask for (or do) the refactor,
   and run the whole suite again.
4. **Repeat** with the next item on the list.

Guardrails that matter with agents:

- Tell the agent explicitly that **tests are read-only**. An agent under pressure to go green will
  happily weaken an assertion or delete a failing test.
- Watch for **tests written to match the code** when you ask an agent to add tests after the fact.
  They pass, they cover lines, and they assert whatever the code happens to do, bugs included.
- Mutation testing is a cheap check that agent-written tests actually pin behaviour down.

This is the same idea as spec-driven development, at a smaller scale: the spec is a test instead of
a document. See [Spec-Driven Development](/docs/artificial-intelligence/ai-agents/spec-driven-development).

## Pitfalls

| Pitfall | Symptom | Fix |
| --- | --- | --- |
| Testing implementation details | Renaming a private method breaks ten tests | Test through the public behaviour; assert on outputs and state |
| Over-mocking | Tests verify call sequences; mocks return mocks | Mock only ports you own; use real objects and fakes inside the domain |
| Slow suite | Developers stop running tests locally | Keep the domain free of I/O; push slow tests to a separate job |
| Skipping refactor | Code passes tests but grows into a mess | Treat refactor as a required step; duplication on green is the cue |
| A giant first test | Hours in red, no feedback | Start with the simplest case on the list (a zero total), then grow |
| Brittle snapshot tests | Every change needs a snapshot update nobody reviews | Assert on the few fields that matter; use snapshots only for stable formats |
| Mocking types you do not own | Tests pass, production fails on a library quirk | Wrap the dependency in your own interface; integration-test the adapter |
| Using EF Core in-memory as "the database" | Queries pass in tests and fail on the real engine | Testcontainers with the real engine, or a repository fake at the port |
| Shared mutable test state | Tests pass alone and fail together (or in parallel) | Fresh fixture per test; xUnit creates a new class instance per test |
| Coverage as a target | Assertion-free tests appear | Track coverage for insight; use mutation testing for test quality |

## Checklist

- [ ] I wrote a test list before writing code, and new ideas go on the list.
- [ ] Each cycle has one failing test, the simplest code to pass, then a refactor.
- [ ] Tests describe behaviour and are named consistently (`MethodName_Scenario_ExpectedBehavior` or sentences).
- [ ] The domain model has no dependency on the clock, the database or a logger.
- [ ] The handler reads `TimeProvider` and passes the time in as a value; randomness and IDs are
  controllable.
- [ ] Doubles are used only at ports I own; stateful collaborators use hand-written fakes.
- [ ] Boundary values are covered (just below, on, and above every threshold).
- [ ] At least one acceptance test per feature runs through `WebApplicationFactory`.
- [ ] Adapters are integration-tested against the real engine with Testcontainers, not EF Core in-memory.
- [ ] `global.json` opts into Microsoft.Testing.Platform when the test projects use it.
- [ ] CI runs the full suite on every pull request; mutation testing runs on a schedule.
- [ ] Library licences (assertion and mocking) are checked for commercial use.
- [ ] With AI agents, tests are read-only for the agent and every diff gets a human review.

## References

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
