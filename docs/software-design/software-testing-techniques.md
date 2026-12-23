---
sidebar_position: 4
description: Every classic software testing technique applied to one .NET 10 ordering example, each with designed test cases, xUnit v3 code, coverage and k6 scripts.
author: ShigureDD
tags:
  - Software Design
  - Testing
  - .NET
  - xUnit
keywords:
  - software testing techniques
  - static testing
  - static analysis
  - white box testing
  - black box testing
  - grey box testing
  - statement coverage
  - branch coverage
  - mc/dc
  - equivalence partitioning
  - boundary value analysis
  - decision table testing
  - state transition testing
  - use case testing
  - exploratory testing
  - session based test management
  - webapplicationfactory
  - k6 load testing
  - owasp api security
  - wcag 2.2
  - xunit v3
last_update:
  date: 2026/12/24 GMT+8
  author: ShigureDD
---

# Software Testing Techniques

A testing technique is a repeatable way of turning "what should this thing do?" into a small set of
test cases that has a good chance of finding defects. There are many of them, and lists of them tend
to read like a glossary. This page takes a different route: one small online ordering system, and
for every technique I design a concrete test method against it. Each method answers the same four
questions: what is under test, how the cases are derived, which cases come out (as a table), and
the code or artifact that runs or records them.

The example is the same ordering domain used in
[Test-Driven Development](/docs/software-design/test-driven-development) and
[Domain-Driven Design, tactical patterns](/docs/software-design/domain-driven-design-tactical), so
the section reads as one story: DDD shapes the model, TDD grows it, and this page checks it from
every angle.

:::note[Versions used on this page]

Examples target **.NET 10** (SDK 10.0.403) with **C# 14**. Tests use **xUnit v3** (`xunit.v3`
4.0.4) on Microsoft.Testing.Platform, `Microsoft.AspNetCore.Mvc.Testing` 10.0.16 and
`Microsoft.Testing.Extensions.CodeCoverage` 18.12.0. Unlike the TDD page, every C# block here is
copied from one solution that I built and ran, and the outputs shown come from those runs. Test
files are split across several sections, so their `using` directives and namespaces are shown once,
in the project files section; together with the csproj files shown there, the blocks rebuild the
solution. The k6 scripts and the ZAP command were not run for this page, and the Playwright accessibility test
compiles but was only run in its skipped state because the sample has no checkout web page.

:::

## When to read this

- You know how to write a unit test, but you are not sure which cases to write, or when to stop.
- You have heard of boundary values, decision tables or MC/DC and want to see them on real code.
- You need to explain to a team why "90% coverage" does not mean "well tested".
- You are planning the non-functional side (load, security, accessibility) of a .NET web API and
  want a starting design for each.

## Seven principles of testing

These principles come up in every testing syllabus. Here they are in my own words, each tied to the
ordering example.

1. **Testing reveals defects, it cannot prove their absence.** The 65 domain tests on this page show
   that 65 situations behave. They say nothing about the 66th.
2. **Testing everything is impossible.** Quantity alone is an `int` with about 4.3 billion values,
   multiplied by member yes or no, coupon yes or no, and every possible subtotal. Techniques exist
   to pick a few representative values, and risk decides where to spend the most effort.
3. **Test early.** A review of the discount rules before any code is written is the cheapest place
   to find that nobody decided what happens when the coupon is bigger than the order.
4. **Defects cluster.** In an ordering system, most bugs live in pricing and in the order state
   machine. Those two areas get most of the cases below.
5. **Tests wear out.** Running the same suite again and again stops finding new bugs (often called
   the pesticide paradox). Add cases from production incidents, rotate exploratory charters, and
   use mutation testing to check that the suite still bites.
6. **Testing depends on context.** The payment and pricing path deserves MC/DC and security tests;
   an internal admin report does not.
7. **No bugs is not the same as useful.** A checkout that stacks the coupon on top of the member
   discount without a single defect is still wrong if the business wanted "best discount wins".
   Acceptance testing with the people who own the rules is the guard against this.

:::note[The GeeksforGeeks list is phrased differently]

The seven above follow the ISTQB syllabus. The GeeksforGeeks page states its principles another
way: trace every test to a customer requirement, plan testing before running it, start with small
components and grow towards the integrated system, expect most defects in a small part of the code
(the Pareto 80/20 rule), and let someone independent of the author do part of the testing. Both
lists say that exhaustive testing is impossible and that testing shows defects rather than their
absence, and Pareto is principle 4 here. The others appear later on this page: traceability in the
rules table, the decision table and the acceptance criteria, planning in the charters and the k6
workload model, small to large in the functional levels, and independence in the reviews and the
exploratory sessions.

:::

## A map of the techniques

```mermaid
flowchart TD
    T["Software testing techniques"] --> S["Static: nothing runs"]
    T --> D["Dynamic: the code runs"]
    S --> SR["Reviews: peer review, walkthrough, technical review, inspection"]
    S --> SA["Static analysis: data flow, control flow, data structure"]
    D --> WB["White box: statement, decision, condition, MC/DC"]
    D --> BB["Black box: EP, BVA, decision table, state transition, use case"]
    D --> EX["Experience based: error guessing, exploratory"]
    T --> LV["Levels: unit, integration, system, acceptance, regression"]
    T --> NF["Non-functional: load, stress, soak, security, usability, accessibility"]
```

| Family | Technique | Where it bites in the example |
| --- | --- | --- |
| Static | Reviews | Rules table, `DiscountPolicy`, `OrderStore.Find` |
| Static | Static analysis | Seeded `ShippingLabel` file, Roslyn analyzers, NuGet audit |
| White box | Statement, decision, condition, MC/DC | `DiscountPolicy.Quote` |
| Black box | Equivalence partitioning, boundary values | Quantity 1 to 999, 500 HKD threshold |
| Black box | Decision table | Member, coupon and subtotal combinations |
| Black box | State transition | Draft, Placed, Paid, Shipped, Delivered, Cancelled |
| Black box | Use case | "Customer places and pays an order" |
| Experience | Error guessing, exploratory | Malformed requests, coupon charter |
| Levels | Unit to regression | Domain, in-process API, deployed API, acceptance criteria |
| Non-functional | Load, stress, soak, security, usability, accessibility | k6, OWASP API Top 10, WCAG 2.2 |

## The running example

The system is a tiny online shop. The rules, as the product owner wrote them:

| Rule | Detail |
| --- | --- |
| Quantity | Each order line holds 1 to 999 units. |
| Member discount | Members get 5% off below 500 HKD and 10% off at 500 HKD or more, rounded half away from zero to cents. |
| Coupon | The code `WELCOME50` takes 50 HKD off and stacks with the member discount. The discount can never exceed the subtotal. |
| Shipping | 30 HKD, free when a member spends 500 HKD or more, or when a valid coupon is used. |
| Lifecycle | Draft, then Placed, Paid, Shipped, Delivered. An order can be cancelled while Placed or Paid. |
| API | `POST /orders`, `GET /orders/{id}`, `POST /orders/{id}/pay`, `POST /orders/{id}/cancel`. Callers must be signed in and only ever see their own orders. |

The domain fits in one file. It is deliberately small so that every technique can be applied to all
of it.

```csharp
namespace Ordering.Domain;

public sealed class DomainException(string message) : Exception(message);

public sealed record OrderLine
{
    public const int MinQuantity = 1;
    public const int MaxQuantity = 999;

    public OrderLine(string sku, decimal unitPrice, int quantity)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(sku);
        ArgumentOutOfRangeException.ThrowIfNegative(unitPrice);
        ArgumentOutOfRangeException.ThrowIfLessThan(quantity, MinQuantity);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(quantity, MaxQuantity);
        (Sku, UnitPrice, Quantity) = (sku, unitPrice, quantity);
    }

    public string Sku { get; }
    public decimal UnitPrice { get; }
    public int Quantity { get; }
    public decimal LineTotal => UnitPrice * Quantity;
}

public sealed record PriceQuote(decimal Subtotal, decimal Discount, decimal Shipping)
{
    public decimal Total => Subtotal - Discount + Shipping;
}

public static class DiscountPolicy
{
    public const decimal BigOrderThreshold = 500m;
    public const decimal StandardShipping = 30m;
    public const decimal CouponValue = 50m;

    public static PriceQuote Quote(decimal subtotal, bool isMember, bool hasValidCoupon)
    {
        ArgumentOutOfRangeException.ThrowIfNegative(subtotal);
        var bigOrder = subtotal >= BigOrderThreshold;

        var rate = 0m;
        if (isMember)
        {
            rate = bigOrder ? 0.10m : 0.05m;
        }

        var discount = Math.Round(subtotal * rate, 2, MidpointRounding.AwayFromZero);
        if (hasValidCoupon)
        {
            discount += CouponValue;
        }

        discount = Math.Min(discount, subtotal);
        var freeShipping = (isMember && bigOrder) || hasValidCoupon;
        return new PriceQuote(subtotal, discount, freeShipping ? 0m : StandardShipping);
    }
}

public enum OrderStatus { Draft, Placed, Paid, Shipped, Delivered, Cancelled }

public sealed class Order(string customerId)
{
    private readonly List<OrderLine> _lines = [];

    public Guid Id { get; } = Guid.CreateVersion7();
    public string CustomerId { get; } = customerId;
    public OrderStatus Status { get; private set; } = OrderStatus.Draft;
    public PriceQuote? Quote { get; private set; }
    public IReadOnlyList<OrderLine> Lines => _lines;
    public decimal Subtotal => _lines.Sum(line => line.LineTotal);

    public void AddLine(string sku, decimal unitPrice, int quantity)
    {
        EnsureStatus(OrderStatus.Draft);
        _lines.Add(new OrderLine(sku, unitPrice, quantity));
    }

    public void Place(bool isMember, bool hasValidCoupon)
    {
        EnsureStatus(OrderStatus.Draft);
        if (_lines.Count == 0)
        {
            throw new DomainException("Cannot place an empty order.");
        }

        Quote = DiscountPolicy.Quote(Subtotal, isMember, hasValidCoupon);
        Status = OrderStatus.Placed;
    }

    public void Pay() => MoveFrom(OrderStatus.Placed, to: OrderStatus.Paid);
    public void Ship() => MoveFrom(OrderStatus.Paid, to: OrderStatus.Shipped);
    public void Deliver() => MoveFrom(OrderStatus.Shipped, to: OrderStatus.Delivered);

    public void Cancel()
    {
        if (Status is not (OrderStatus.Placed or OrderStatus.Paid))
        {
            throw new DomainException($"Cannot cancel an order that is {Status}.");
        }

        Status = OrderStatus.Cancelled;
    }

    private void MoveFrom(OrderStatus from, OrderStatus to)
    {
        EnsureStatus(from);
        Status = to;
    }

    private void EnsureStatus(OrderStatus expected)
    {
        if (Status != expected)
        {
            throw new DomainException($"Order is {Status}, expected {expected}.");
        }
    }
}
```

The API is an ASP.NET Core minimal API with JWT bearer authentication and an in-memory store. The
in-memory store is a shortcut for the sample, and it becomes a real finding in the soak test later.

```csharp
using System.Collections.Concurrent;
using System.Security.Claims;
using Ordering.Domain;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddAuthentication().AddJwtBearer();
builder.Services.AddAuthorization();
builder.Services.AddProblemDetails();
builder.Services.AddSingleton<Catalog>();
builder.Services.AddSingleton<OrderStore>();

var app = builder.Build();

app.MapGet("/health", () => Results.Ok("healthy"));

var orders = app.MapGroup("/orders").RequireAuthorization();

orders.MapPost("/", (PlaceOrderRequest request, ClaimsPrincipal user, Catalog catalog, OrderStore store) =>
{
    if (request.Lines is not { Count: > 0 })
    {
        return Problems.Invalid("lines", "At least one line is required.");
    }

    var order = new Order(user.FindFirstValue(ClaimTypes.NameIdentifier)!);
    try
    {
        foreach (var line in request.Lines)
        {
            if (line.Sku is null || !catalog.TryGetPrice(line.Sku, out var price))
            {
                return Problems.Invalid("sku", "Unknown SKU.");
            }

            order.AddLine(line.Sku, price, line.Quantity);
        }

        order.Place(
            isMember: user.HasClaim("tier", "member"),
            hasValidCoupon: request.CouponCode == "WELCOME50");
    }
    catch (ArgumentOutOfRangeException ex)
    {
        return Problems.Invalid("quantity", ex.Message);
    }

    store.Add(order);
    return Results.Created($"/orders/{order.Id}", OrderResponse.From(order));
});

orders.MapGet("/{id:guid}", (Guid id, ClaimsPrincipal user, OrderStore store) =>
    store.Find(id, user) is { } order ? Results.Ok(OrderResponse.From(order)) : Results.NotFound());

orders.MapPost("/{id:guid}/pay", (Guid id, ClaimsPrincipal user, OrderStore store) =>
    Transition(id, user, store, order => order.Pay()));

orders.MapPost("/{id:guid}/cancel", (Guid id, ClaimsPrincipal user, OrderStore store) =>
    Transition(id, user, store, order => order.Cancel()));

app.Run();

static IResult Transition(Guid id, ClaimsPrincipal user, OrderStore store, Action<Order> change)
{
    if (store.Find(id, user) is not { } order)
    {
        return Results.NotFound();
    }

    try
    {
        change(order);
        return Results.Ok(OrderResponse.From(order));
    }
    catch (DomainException ex)
    {
        return Results.Problem(ex.Message, statusCode: StatusCodes.Status409Conflict);
    }
}

public sealed record OrderLineRequest(string Sku, int Quantity);

public sealed record PlaceOrderRequest(IReadOnlyList<OrderLineRequest>? Lines, string? CouponCode);

public sealed record OrderResponse(
    Guid Id, string Status, decimal Subtotal, decimal Discount, decimal Shipping, decimal Total)
{
    public static OrderResponse From(Order order) => new(
        order.Id, order.Status.ToString(), order.Subtotal,
        order.Quote?.Discount ?? 0m, order.Quote?.Shipping ?? 0m, order.Quote?.Total ?? order.Subtotal);
}

public sealed class Catalog
{
    private readonly Dictionary<string, decimal> _prices = new()
    {
        ["SKU-1"] = 120.00m,
        ["SKU-2"] = 450.00m,
        ["SKU-3"] = 33.33m,
    };

    public bool TryGetPrice(string sku, out decimal price) => _prices.TryGetValue(sku, out price);
}

public sealed class OrderStore
{
    private readonly ConcurrentDictionary<Guid, Order> _orders = new();

    public void Add(Order order) => _orders[order.Id] = order;

    // Someone else's order looks exactly like a missing one: 404, not 403.
    public Order? Find(Guid id, ClaimsPrincipal user) =>
        _orders.TryGetValue(id, out var order)
        && order.CustomerId == user.FindFirstValue(ClaimTypes.NameIdentifier)
            ? order
            : null;
}

internal static class Problems
{
    public static IResult Invalid(string field, string message) =>
        Results.ValidationProblem(new Dictionary<string, string[]> { [field] = [message] });
}
```

### Solution layout

```text
stt.sln
global.json
src/
  Ordering.Domain/        Domain.cs
  Ordering.Api/           Program.cs
  Ordering.Seeded/        ShippingLabel.cs (static analysis only, not in the solution)
tests/
  Ordering.Domain.Tests/  BlackBoxTests.cs, WhiteBoxTests.cs
  Ordering.Api.Tests/     OrderingApiFactory.cs, FunctionalTests.cs, SecurityAndSystemTests.cs
  Ordering.Ui.Tests/      CheckoutAccessibilityTests.cs
```

`global.json` pins the SDK and opts `dotnet test` into Microsoft.Testing.Platform:

```json
{
  "sdk": { "version": "10.0.403", "rollForward": "latestFeature" },
  "test": { "runner": "Microsoft.Testing.Platform" }
}
```

### Project files and file headers

The domain is a plain class library with no package references:

```xml
<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>net10.0</TargetFramework>
    <ImplicitUsings>enable</ImplicitUsings>
    <Nullable>enable</Nullable>
  </PropertyGroup>
</Project>
```

The API is a web project that references the domain:

```xml
<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup>
    <TargetFramework>net10.0</TargetFramework>
    <ImplicitUsings>enable</ImplicitUsings>
    <Nullable>enable</Nullable>
  </PropertyGroup>
  <ItemGroup>
    <PackageReference Include="Microsoft.AspNetCore.Authentication.JwtBearer" Version="10.0.16" />
    <ProjectReference Include="..\Ordering.Domain\Ordering.Domain.csproj" />
  </ItemGroup>
</Project>
```

The domain test project:

```xml
<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>net10.0</TargetFramework>
    <ImplicitUsings>enable</ImplicitUsings>
    <Nullable>enable</Nullable>
    <OutputType>Exe</OutputType>
    <UseMicrosoftTestingPlatformRunner>true</UseMicrosoftTestingPlatformRunner>
  </PropertyGroup>
  <ItemGroup>
    <PackageReference Include="xunit.v3" Version="4.0.4" />
    <PackageReference Include="Microsoft.Testing.Extensions.CodeCoverage" Version="18.12.0" />
    <ProjectReference Include="..\..\src\Ordering.Domain\Ordering.Domain.csproj" />
    <Using Include="Xunit" />
    <Using Include="Ordering.Domain" />
  </ItemGroup>
</Project>
```

The API test project references the API project, which brings the domain with it, and uses the
test host package instead of the coverage package:

```xml
<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>net10.0</TargetFramework>
    <ImplicitUsings>enable</ImplicitUsings>
    <Nullable>enable</Nullable>
    <OutputType>Exe</OutputType>
    <UseMicrosoftTestingPlatformRunner>true</UseMicrosoftTestingPlatformRunner>
  </PropertyGroup>
  <ItemGroup>
    <PackageReference Include="xunit.v3" Version="4.0.4" />
    <PackageReference Include="Microsoft.AspNetCore.Mvc.Testing" Version="10.0.16" />
    <ProjectReference Include="..\..\src\Ordering.Api\Ordering.Api.csproj" />
    <Using Include="Xunit" />
    <Using Include="Ordering.Domain" />
  </ItemGroup>
</Project>
```

Both test projects declare `Xunit` and `Ordering.Domain` as global usings, and `ImplicitUsings`
adds the common `System` namespaces. Each test file starts with the lines below, and the classes
shown in later sections follow them in the same file. The namespaces matter: the `--filter-class`
commands on this page use full names such as `Ordering.Domain.Tests.DiscountPolicyStatementTests`.

`BlackBoxTests.cs` and `WhiteBoxTests.cs` in the domain test project start with:

```csharp
namespace Ordering.Domain.Tests;
```

`FunctionalTests.cs` (integration, use case, error guessing and acceptance tests) starts with:

```csharp
using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;

namespace Ordering.Api.Tests;
```

`SecurityAndSystemTests.cs` (system, security and grey-box tests) starts with:

```csharp
using System.Net;
using System.Net.Http.Json;

namespace Ordering.Api.Tests;
```

### The API test harness

Every API-level test below shares one `WebApplicationFactory`. It hosts the real `Program` in
memory and swaps JWT validation for a test scheme, so a test can say "I am alice, a member" with two
headers. Everything else (routing, model binding, authorization policy, JSON, the domain) is the
production code. This is `OrderingApiFactory.cs` in full:

```csharp
using System.Security.Claims;
using System.Text.Encodings.Web;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace Ordering.Api.Tests;

public sealed class OrderingApiFactory : WebApplicationFactory<Program>
{
    protected override void ConfigureWebHost(IWebHostBuilder builder) =>
        builder.ConfigureTestServices(services => services
            .AddAuthentication(TestAuthHandler.SchemeName)
            .AddScheme<AuthenticationSchemeOptions, TestAuthHandler>(TestAuthHandler.SchemeName, _ => { }));

    public HttpClient ClientFor(string customer, bool member = false)
    {
        var client = CreateClient();
        client.DefaultRequestHeaders.Add("X-Test-Customer", customer);
        if (member)
        {
            client.DefaultRequestHeaders.Add("X-Test-Tier", "member");
        }

        return client;
    }
}

// Test-only scheme: the caller says who they are in headers. Never register it in production.
public sealed class TestAuthHandler(
    IOptionsMonitor<AuthenticationSchemeOptions> options, ILoggerFactory logger, UrlEncoder encoder)
    : AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder)
{
    public const string SchemeName = "Test";

    protected override Task<AuthenticateResult> HandleAuthenticateAsync()
    {
        if (!Request.Headers.TryGetValue("X-Test-Customer", out var customer))
        {
            return Task.FromResult(AuthenticateResult.NoResult());
        }

        List<Claim> claims = [new(ClaimTypes.NameIdentifier, customer.ToString())];
        if (Request.Headers.TryGetValue("X-Test-Tier", out var tier))
        {
            claims.Add(new Claim("tier", tier.ToString()));
        }

        var principal = new ClaimsPrincipal(new ClaimsIdentity(claims, SchemeName));
        return Task.FromResult(AuthenticateResult.Success(new AuthenticationTicket(principal, SchemeName)));
    }
}
```

## Static testing

Static testing examines work products without executing them: requirements, designs, code, test
cases, even this rules table. It finds defects directly (a wrong operator, a missing rule) instead
of failures that then have to be debugged back to a cause, and it can start before any code exists.

### Reviews

Reviews differ mainly in how formal they are and who drives them.

| Type | Driven by | Formality | Main goal | Use in this example |
| --- | --- | --- | --- | --- |
| Peer review | The author asks a colleague | Low: a pull request, pairing, a look over the shoulder | Catch obvious mistakes quickly | Every pull request that touches `DiscountPolicy` |
| Walkthrough | The author leads the meeting | Low to medium | Shared understanding, collect questions | Author walks the product owner and testers through the rules table and the state diagram |
| Technical review | Technical peers, often a chosen expert | Medium | Judge a design against standards and alternatives | Security engineer reviews the authorization model of the API |
| Inspection | A trained moderator | High: roles, entry and exit criteria, checklist, metrics | Find as many defects as possible and improve the process | `DiscountPolicy.Quote` and `OrderStore.Find` before the first release |

In this example they happen in a natural order: the walkthrough before any code exists, peer
reviews on every pull request while the code grows, the technical review once the API design is
settled, and the inspection on the complete first draft before release.

#### Designed method: a walkthrough of the rules and the state diagram

**What is under test:** the rules table and the order state diagram, before any code is written.

**How the cases are derived:** the author leads; the product owner, two testers and a developer
attend. For each rule the author presents one concrete example, then the participants ask "what
if" questions from a fixed list: the extreme value, the combination with every other rule, the
reverse action, and what the customer sees. A question the rules cannot answer is a finding.

| Case | Rule walked through | "What if" question | Answer in the meeting | Outcome |
| --- | --- | --- | --- | --- |
| W1 | Coupon | ... the coupon is bigger than the order? | The rules do not say | New rule "the discount never exceeds the subtotal", and a ninth decision-table case |
| W2 | Coupon and member discount | ... a member also uses the coupon? | Both apply | Coupon rule now says it stacks; decision-table rules R1 and R2 |
| W3 | Member discount | ... 5% ends in half a cent? | Round half away from zero | Rounding written into the rule; regression test for it |
| W4 | Lifecycle | ... the customer cancels after the parcel has shipped? | Not online; support handles it as a return | Cancel stays limited to Placed and Paid; Shipped plus Cancel is an invalid cell |
| W5 | Coupon | ... the customer types `welcome50`? | Product owner unsure | Open question with an owner (it returns as D5 and as exploratory issue #1) |
| W6 | Shipping | ... a guest spends 500 HKD or more? | Shipping is still 30 unless a coupon is used | Free shipping written as "member and 500 or more, or a coupon"; decision-table rule R7 |

**Artifact:** short minutes with the attendees, the examples walked through, the questions table
above, the decisions, and each open question with an owner and a date. The rules table at the top
of this page is the version after this walkthrough.

#### Designed method: a peer review of the coupon pull request

**What is under test:** the pull request that adds the `WELCOME50` coupon to `DiscountPolicy.Quote`
and `Program.cs`.

**How the cases are derived:** one reviewer, no meeting. The reviewer turns every rule the change
touches into a question the diff must answer, and adds the team's standing pull request questions.
Each question ends as a yes, or as a comment on the line that fails it.

| Case | Question for the diff | Derived from | Outcome on the first version |
| --- | --- | --- | --- |
| PR1 | Is the coupon amount a named constant? | Coding standard | No, a literal `50m` in two places; changed to `CouponValue` |
| PR2 | Can the discount exceed the subtotal? | Walkthrough W1 | Yes; commented, the author replied "later", nobody tracked it |
| PR3 | Does a coupon make shipping free on its own, even for a guest? | Shipping rule | The code does, but no test shows it; a test was requested (later M4 and R6) |
| PR4 | Is the coupon code hard-coded? | Team standard | Yes, `"WELCOME50"` in `Program.cs`; accepted for now, follow-up ticket |
| PR5 | Does every new branch have a test that fails without it? | Team standard | Not the coupon branch; a test was added before merge |
| PR6 | Any secrets, customer data or debug output in the diff? | Team standard | None |

**Artifact:** the comments on the pull request, and an approval only when every row is a yes or
has an agreed follow-up. PR2 shows the weakness of an informal review: a comment nobody tracks gets
lost, and the inspection below had to log the same problem again as D2.

#### Designed method: a technical review of the authorization design

**What is under test:** how the API identifies callers, scopes orders to them, and decides which
request fields it trusts (`Program.cs` and `OrderStore`).

**How the cases are derived:** a security engineer, the chosen expert, reviews the design against a
standard, here the OWASP API Security Top 10 (2023). Each relevant risk becomes a question; for
each, the reviewer asks for evidence (code, configuration or a test) and records a finding and a
decision.

| Case | OWASP risk | Question | Evidence asked for | Finding | Decision |
| --- | --- | --- | --- | --- | --- |
| T1 | API1 Broken object level authorization | Can a caller reach an order that is not theirs? | `OrderStore.Find`, a test with two customers | Lookup filters by the caller's `NameIdentifier` claim; a foreign order looks missing | Accepted; keep 404, test Z2 |
| T2 | API2 Broken authentication | Is every order endpoint behind authentication? | Route group, a test without credentials | `RequireAuthorization()` on the `/orders` group; `/health` is the only anonymous route | Accepted; tests U7 and Z1, and Y2 against the real JWT handler |
| T3 | API2 Broken authentication | Are token issuer, audience and lifetime checked? | JWT bearer settings per environment | `AddJwtBearer()` reads its settings from configuration; the checks are on by default, the values are not in the code | Action: check each environment's settings at deployment; in-process tests replace the handler, so only Y2 exercises the real one |
| T4 | API3 Broken object property level authorization | Can a client set price, status, tier or discount? | Request records | `PlaceOrderRequest` holds only lines (SKU and quantity) and a coupon code; price comes from `Catalog`, tier from the token | Accepted; test Z3 |
| T5 | API4 Unrestricted resource consumption | Is there a limit on lines per order or requests per caller? | Configuration | No rate limit and no maximum line count | Logged as a risk for the load and soak tests |
| T6 | API5 Broken function level authorization | Are there operations only staff may call? | Endpoint list | None yet; ship and deliver have no endpoints | Review again when they are added |

**Artifact:** a review report with the scope, the standard used, the table above and a
recommendation, here "accepted with two actions" (T3 and T5). The rows that point to tests tie the
review's conclusions to the security tests further down, so they keep being checked.

#### Designed method: an inspection of the pricing and authorization code

**What is under test:** the first draft of `DiscountPolicy.Quote` and `OrderStore.Find`.

**How the cases are derived:** each inspector reads the code alone against a checklist built from
the rules table and from past defects in money and access-control code. The checklist items are the
test cases of a review.

**Entry criteria:** the code compiles, the unit tests pass, the change is small enough to read in
one sitting (a few hundred lines), and the checklist was sent out a day before.

**Roles:** moderator (runs the process), author (answers questions, fixes), reader (paraphrases the
code aloud in the meeting), scribe (logs defects), two inspectors.

| Checklist item | What to look for in this code |
| --- | --- |
| Money is exact | `decimal` only, rounding mode written down, not left to the default |
| Every rule is implemented and tested | Each row of the rules table maps to a branch and at least one test |
| Totals are bounded | No path produces a negative total |
| Boundaries match the words | "500 HKD or more" is `>=`, not `>` |
| String comparisons are deliberate | Case and culture of the coupon comparison are decided, not accidental |
| Lookups are scoped to the caller | An order that belongs to someone else is indistinguishable from a missing one |
| State changes are guarded | Invalid transitions fail without changing anything |

The inspection log of the first draft (these defects are why the code above looks the way it does):

| ID | Location | Checklist item | Finding | Severity | Resolution |
| --- | --- | --- | --- | --- | --- |
| D1 | `Quote` | Money is exact | `Math.Round(x, 2)` uses banker's rounding, so 16.665 becomes 16.66 | Major | `MidpointRounding.AwayFromZero`, plus a regression test |
| D2 | `Quote` | Totals are bounded | Coupon on a 40 HKD order gives a total of minus 10 | Major | `Math.Min(discount, subtotal)`, plus a test |
| D3 | `Quote` | Boundaries match the words | `subtotal > 500` while the rule says "500 or more" | Major | `>=`, plus boundary tests at 499.99, 500.00, 500.01 |
| D4 | `OrderStore.Find` | Lookups are scoped | Other customers' orders returned 403, which confirms they exist | Major | Return nothing, so the endpoint answers 404 |
| D5 | `Program.cs` | String comparisons | Coupon compared case-sensitively, the rules are silent | Question | Raised with the product owner, kept exact match for now |

**Exit criteria:** every major defect fixed and checked by the moderator, questions assigned an
owner, and the metrics (preparation time, defects found per hour) recorded so the next inspection
can be compared.

### Static analysis

Static analysis is a tool reading the code. The classic categories are:

- **Data flow:** how values move through variables. A value written and never read, a variable read
  before it is written, a possibly null value dereferenced.
- **Control flow:** the shape of the paths through the code. Unreachable statements, loops with no
  exit, and complexity metrics such as cyclomatic complexity.
- **Data structure:** the shape of the types. Arrays exposed from properties, collections that
  callers can replace, types that are harder to use safely than they need to be.

In .NET these come from the C# compiler, nullable reference types and the Roslyn analyzers that
ship with the SDK.

#### Designed method: a seeded-defect file

**What is under test:** the analyzer configuration itself. If the build does not flag a known bad
pattern, it will not flag it in real code either.

**How the cases are derived:** plant one defect per category, build, and check that each one is
reported. Keep the file outside the product solution so it never ships.

| Seeded defect | Category | Expected diagnostic |
| --- | --- | --- |
| `retries` assigned, never read | Data flow | CS0219, IDE0059 |
| `label` overwritten before it is read | Data flow | IDE0059 |
| `giftMessage.Trim()` on a nullable parameter | Data flow (null state) | CS8602 |
| Statement after `return` | Control flow | CS0162 |
| `string[]` property | Data structure | CA1819 |
| Settable `List<string>` property | Data structure | CA2227 |

The project turns on code style enforcement and the recommended analyzer set:

```xml
<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>net10.0</TargetFramework>
    <Nullable>enable</Nullable>
    <ImplicitUsings>enable</ImplicitUsings>
    <EnforceCodeStyleInBuild>true</EnforceCodeStyleInBuild>
    <AnalysisLevel>latest-recommended</AnalysisLevel>
  </PropertyGroup>
</Project>
```

`.editorconfig` raises three rules that are suggestions by default:

```ini
root = true

[*.cs]
dotnet_diagnostic.IDE0059.severity = warning
dotnet_diagnostic.CA1819.severity = warning
dotnet_diagnostic.CA2227.severity = warning
```

The seeded file:

```csharp
namespace Ordering.Seeded;

public sealed class ShippingLabel
{
    public string[] Tags { get; set; } = [];
    public List<string> Notes { get; set; } = [];

    public static string Render(Guid orderId, string? giftMessage, bool express)
    {
        var retries = 3;
        var label = "ORD-";
        label = $"ORD-{orderId:N}";

        if (express)
        {
            return label + " EXPRESS " + giftMessage.Trim();
            Console.WriteLine("express label printed");
        }

        return label;
    }
}
```

Real output of `dotnet build` (documentation links trimmed), 7 warnings and 0 errors:

```text
ShippingLabel.cs(5,21): warning CA1819: Properties should not return arrays
ShippingLabel.cs(6,25): warning CA2227: Change 'Notes' to be read-only by removing the property setter
ShippingLabel.cs(10,13): warning CS0219: The variable 'retries' is assigned but its value is never used
ShippingLabel.cs(10,13): warning IDE0059: Unnecessary assignment of a value to 'retries'
ShippingLabel.cs(11,13): warning IDE0059: Unnecessary assignment of a value to 'label'
ShippingLabel.cs(16,42): warning CS8602: Dereference of a possibly null reference.
ShippingLabel.cs(17,13): warning CS0162: Unreachable code detected
```

Every seeded defect was caught. In the real projects I would go one step further and set
`TreatWarningsAsErrors` in CI, so a new CS8602 fails the pull request instead of scrolling past.

#### Control flow by hand: cyclomatic complexity of `Quote`

Counting decision points in `DiscountPolicy.Quote`: `if (isMember)`, `bigOrder ? :`,
`if (hasValidCoupon)`, the `&&`, the `||`, and `freeShipping ? :`. Six decisions give a cyclomatic
complexity of 7: there are seven linearly independent paths, so basis path testing needs seven
cases. The same number is an upper bound on the cases that branch coverage needs, and a useful
warning sign (above 10 I would split the method). The white-box section below reaches full branch
coverage with three cases, which shows how loose that bound can be.

## White-box testing

White-box (structural) techniques derive cases from the code and measure how much of the structure
the tests exercise. The target for this whole section is `DiscountPolicy.Quote`. Each criterion is
stronger than the previous one:

| Criterion | Every ... is exercised | Minimum cases for `Quote` |
| --- | --- | --- |
| Statement | executable statement | 1 |
| Decision (branch) | outcome of every decision, true and false | 3 |
| Condition | value of every atomic condition, true and false | 2 (for the shipping decision) |
| Multiple condition | combination of atomic conditions | 8 (for the shipping decision) |
| MC/DC | condition shown to change the decision on its own | 4 (for the shipping decision) |

### Statement coverage

**What is under test:** that no statement in `Quote` is dead or crashes when it runs.

**How the cases are derived:** pick inputs that walk into both `if` blocks. A member with a coupon
and a big order does it in one case.

| Case | subtotal | member | coupon | Expected discount | Expected shipping |
| --- | --- | --- | --- | --- | --- |
| S1 | 600 | true | true | 110 (60 + 50) | 0 |

```csharp
public class DiscountPolicyStatementTests
{
    [Fact]
    public void Quote_MemberBigOrderWithCoupon_RunsEveryStatement()
    {
        var quote = DiscountPolicy.Quote(600m, isMember: true, hasValidCoupon: true);

        Assert.Equal(new PriceQuote(600m, 110m, 0m), quote);
    }
}
```

One test, 100% of the lines of `Quote`. It never sees a non-member, a small order or a missing
coupon.

### Decision (branch) coverage

**What is under test:** each decision taking both outcomes, so the "else" sides (including the
invisible ones of an `if` without `else`) are exercised.

**How the cases are derived:** list the decisions (`if (isMember)`, `bigOrder ? :`,
`if (hasValidCoupon)`, `freeShipping ? :`) and add cases until each has been true and false.

| Case | subtotal | member | coupon | `isMember` | `bigOrder ?` | `hasValidCoupon` | `freeShipping ?` |
| --- | --- | --- | --- | --- | --- | --- | --- |
| D1 | 600 | true | true | T | T | T | T |
| D2 | 200 | true | false | T | F | F | F |
| D3 | 200 | false | false | F | not reached | F | F |

```csharp
public class DiscountPolicyDecisionTests
{
    public static TheoryData<decimal, bool, bool, decimal, decimal> Cases => new()
    {
        // subtotal, member, coupon, discount, shipping
        { 600m, true, true, 110m, 0m },   // every decision true
        { 200m, true, false, 10m, 30m },  // bigOrder ? : false, coupon if false, shipping false
        { 200m, false, false, 0m, 30m },  // member if false
    };

    [Theory]
    [MemberData(nameof(Cases))]
    public void Quote_EachDecisionBothWays(
        decimal subtotal, bool member, bool coupon, decimal discount, decimal shipping) =>
        Assert.Equal(new PriceQuote(subtotal, discount, shipping),
            DiscountPolicy.Quote(subtotal, member, coupon));
}
```

Three cases, 100% branch coverage. Notice what never happens: a coupon making shipping free on its
own. D1 has a coupon, but member and big order already make shipping free.

### Condition, multiple condition and MC/DC

The shipping decision is compound: `(isMember && bigOrder) || hasValidCoupon`. Branch coverage only
cares about the final true or false, not about which condition caused it.

- **Condition coverage** asks every atomic condition to be true once and false once. Two cases are
  enough, and they can be useless: (member, big, no coupon) and (guest, small, coupon) give every
  condition both values, yet the decision is true both times. Condition coverage does not even
  imply branch coverage.
- **Multiple condition coverage** asks for every combination: 2 to the power of 3 = 8 cases. It is
  thorough and grows exponentially. For three conditions it is affordable, and the decision table
  tests further down already cover all eight.
- **MC/DC** (modified condition/decision coverage) asks that every condition is shown to flip the
  outcome while the others stay fixed. It can be met with as few as N + 1 cases for N conditions
  (pure AND or OR chains, and the expression here, hit that minimum; coupled conditions can need
  more) and is the criterion aviation software standards require for the most critical code. It
  is the practical middle ground.

**How the MC/DC cases are derived:** start from a case where the decision is true, then flip one
condition at a time and find pairs where only that condition changed and the outcome changed too.

| Case | member | bigOrder (subtotal) | coupon | Free shipping |
| --- | --- | --- | --- | --- |
| M1 | T | T (600) | F | T |
| M2 | F | T (600) | F | F |
| M3 | T | F (200) | F | F |
| M4 | T | F (200) | T | T |

| Condition | Independence pair | Why |
| --- | --- | --- |
| member | M1 and M2 | Only member changes, outcome goes from free to paid |
| bigOrder | M1 and M3 | Only bigOrder changes, outcome goes from free to paid |
| coupon | M3 and M4 | Only coupon changes, outcome goes from paid to free |

```csharp
public class DiscountPolicyMcdcTests
{
    // Free shipping = (member && bigOrder) || coupon. N = 3 conditions, N + 1 = 4 cases.
    public static TheoryData<decimal, bool, bool, decimal, decimal> Cases => new()
    {
        // subtotal, member, coupon, discount, shipping
        { 600m, true, false, 60m, 0m },   // M1: T T F -> free
        { 600m, false, false, 0m, 30m },  // M2: F T F -> paid (member flips the outcome vs M1)
        { 200m, true, false, 10m, 30m },  // M3: T F F -> paid (bigOrder flips the outcome vs M1)
        { 200m, true, true, 60m, 0m },    // M4: T F T -> free (coupon flips the outcome vs M3)
    };

    [Theory]
    [MemberData(nameof(Cases))]
    public void Quote_EachConditionIndependentlyAffectsShipping(
        decimal subtotal, bool member, bool coupon, decimal discount, decimal shipping) =>
        Assert.Equal(new PriceQuote(subtotal, discount, shipping),
            DiscountPolicy.Quote(subtotal, member, coupon));
}
```

### What the tools measured

I ran each test set alone with two coverage tools. Microsoft Code Coverage runs through the
Microsoft.Testing.Platform extension in the test project:

```powershell
$exe = "tests/Ordering.Domain.Tests/bin/Debug/net10.0/Ordering.Domain.Tests.exe"
& $exe --filter-class Ordering.Domain.Tests.DiscountPolicyStatementTests `
  --coverage --coverage-output-format cobertura --coverage-output statement.cobertura.xml
```

A relative `--coverage-output` name is resolved against the test results folder, not the current
directory, so the report lands in `tests/Ordering.Domain.Tests/bin/Debug/net10.0/TestResults/`.
Pass an absolute path, or add `--results-directory`, if you want it somewhere else.

coverlet.console, installed once as a .NET tool, instruments the same test executable from outside:

```powershell
dotnet tool install --global coverlet.console
coverlet tests/Ordering.Domain.Tests/bin/Debug/net10.0/Ordering.Domain.Tests.dll `
  --target tests/Ordering.Domain.Tests/bin/Debug/net10.0/Ordering.Domain.Tests.exe `
  --targetargs "--filter-class Ordering.Domain.Tests.DiscountPolicyStatementTests" `
  --include "[Ordering.Domain]Ordering.Domain.DiscountPolicy" --format cobertura --output statement.xml
```

Then I planted a mutant: `var freeShipping = isMember && bigOrder;` (the coupon no longer gives free
shipping) and ran each set again.

| Test set | Tests | Lines of `Quote` | Branches (coverlet) | Branch rate (Microsoft Code Coverage) | Mutant |
| --- | --- | --- | --- | --- | --- |
| Statement | 1 | 100% | 4 of 8 (50%) | 75% | Survived, 1 of 1 passed |
| Decision | 3 | 100% | 8 of 8 (100%) | 100% | Survived, 3 of 3 passed |
| MC/DC | 4 | 100% | 8 of 8 (100%) | 100% | Killed, M4 failed (shipping 30, expected 0) |
| Decision table (all 8 combinations) | 9 | 100% | 8 of 8 (100%) | 100% | Killed, 4 of 9 failed |

Three things in that table are worth reading twice:

- **The tools disagree on the same test.** coverlet reported the statement set at 4 of 8 branches.
  Microsoft Code Coverage reported 75%: it marked both `if` statements fully covered although
  neither was ever false, most likely because the false edge of an `if` without `else` lands on the
  same instruction as the next statement. Know which tool your quality gate uses.
- **No tool measures MC/DC.** In both reports the branch points sat on the two `if` lines, the
  `bigOrder ?` line and the `return` line. The `freeShipping` line contributed no branches of its
  own. The decision, MC/DC and decision table sets have identical coverage numbers, yet only the
  last two kill the coupon mutant. Independence pairs are worked out by hand, as in the table above.
- **Class rows mislead.** Both tools showed the `DiscountPolicy` class at 85% lines in every run.
  The three `decimal` constants are set up in a static constructor, both tools list that
  constructor as uncovered, and it drags the class row down. Read the method row.

:::warning[Coverage cannot see what is not there]

Coverage measures the code that exists. If the business adds "coupons cannot be combined with the
member discount" and nobody implements it, `Quote` still scores 100% on every criterion above,
because there is no branch to miss. Unimplemented requirements are found by black-box techniques,
reviews and acceptance tests, never by coverage.

:::

## Black-box testing

Black-box (specification-based) techniques derive cases from the rules alone, without looking at
the code. They are the main defence against missing behaviour, which white-box techniques cannot
see.

### Equivalence partitioning

**What is under test:** input validation of order lines and quotes.

**How the cases are derived:** split each input into classes the system should treat the same way,
valid and invalid, and pick one representative per class. Test invalid classes one at a time, so a
rejection can only have one cause.

| Partition | Input | Class | Representative | Expected |
| --- | --- | --- | --- | --- |
| P1 | quantity | below the range (`quantity < 1`) | -5 | Rejected |
| P2 | quantity | 1 to 999 | 50 | Accepted, line total 6000.00 at 120 HKD |
| P3 | quantity | above the range (`quantity > 999`) | 1500 | Rejected |
| P4 | subtotal | negative | -0.01 | Rejected |
| P5 | subtotal (member) | below 500, 5% rate | covered by the boundary tests | |
| P6 | subtotal (member) | 500 or more, 10% rate | covered by the boundary tests | |
| P7 | SKU | missing (null) | `null` | Rejected |
| P8 | SKU | empty or whitespace | `"   "` | Rejected |
| P9 | SKU | not in the catalog | `SKU-404` | 400 at the API (use case test U4) |
| P10 | unit price | negative | -0.01 | Rejected |
| P11 | unit price | zero or more | 120.00 (shared with P2) | Accepted |

```csharp
public class QuantityPartitionTests
{
    [Theory]
    [InlineData(-5)]   // P1: below the range (invalid)
    [InlineData(1500)] // P3: above the range (invalid)
    public void New_QuantityInInvalidPartition_Throws(int quantity) =>
        Assert.Throws<ArgumentOutOfRangeException>(() => new OrderLine("SKU-1", 120.00m, quantity));

    [Fact]
    public void New_QuantityInValidPartition_ComputesLineTotal() // P2: 1..999, one representative
    {
        var line = new OrderLine("SKU-1", 120.00m, 50);

        Assert.Equal(6000.00m, line.LineTotal);
    }

    [Fact]
    public void Quote_NegativeSubtotal_Throws() => // P4: subtotal below zero (invalid)
        Assert.Throws<ArgumentOutOfRangeException>(
            () => DiscountPolicy.Quote(-0.01m, isMember: false, hasValidCoupon: false));
}

public class SkuAndPricePartitionTests
{
    [Fact]
    public void New_NullSku_Throws() => // P7: SKU missing (invalid)
        Assert.Throws<ArgumentNullException>(() => new OrderLine(null!, 120.00m, 1));

    [Fact]
    public void New_BlankSku_Throws() => // P8: SKU empty or whitespace (invalid)
        Assert.Throws<ArgumentException>(() => new OrderLine("   ", 120.00m, 1));

    [Fact]
    public void New_NegativeUnitPrice_Throws() => // P10: unit price below zero (invalid)
        Assert.Throws<ArgumentOutOfRangeException>(() => new OrderLine("SKU-1", -0.01m, 1));
}
```

P9 depends on the catalog, which the domain does not know, so it is tested through the API in the
use case tests. Partitions that only exist at the HTTP boundary (a quantity of `"two"` or `1.5`, a
line with no SKU property at all) are covered in error guessing below, because the domain types
make them impossible to express.

### Boundary value analysis

**What is under test:** the edges of the partitions, where off-by-one mistakes live (defect D3 in
the inspection log was one).

**How the cases are derived:** for each boundary take the value on it and the nearest values on
each side (three-value BVA). The step is the smallest meaningful unit: 1 for quantity, 0.01 HKD for
money.

| Boundary | Below | On | Above | Expected |
| --- | --- | --- | --- | --- |
| Quantity minimum 1 | 0 | 1 | 2 | 0 rejected, 1 and 2 accepted |
| Quantity maximum 999 | 998 | 999 | 1000 | 998 and 999 accepted, 1000 rejected |
| Big order 500 HKD (member) | 499.99 | 500.00 | 500.01 | Discount 25.00 and shipping 30, then 50.00 and 0, then 50.00 and 0 |

```csharp
public class QuantityBoundaryTests
{
    [Theory]
    [InlineData(1)]
    [InlineData(2)]
    [InlineData(998)]
    [InlineData(999)]
    public void New_QuantityOnOrInsideBoundary_IsAccepted(int quantity) =>
        Assert.Equal(quantity, new OrderLine("SKU-1", 120.00m, quantity).Quantity);

    [Theory]
    [InlineData(0)]
    [InlineData(1000)]
    public void New_QuantityJustOutsideBoundary_Throws(int quantity) =>
        Assert.Throws<ArgumentOutOfRangeException>(() => new OrderLine("SKU-1", 120.00m, quantity));
}

public class BigOrderBoundaryTests
{
    public static TheoryData<decimal, decimal, decimal> MemberCases => new()
    {
        // subtotal, expected discount, expected shipping
        { 499.99m, 25.00m, 30m },
        { 500.00m, 50.00m, 0m },
        { 500.01m, 50.00m, 0m },
    };

    [Theory]
    [MemberData(nameof(MemberCases))]
    public void Quote_MemberAroundThreshold_SwitchesRateAndShipping(
        decimal subtotal, decimal discount, decimal shipping)
    {
        var quote = DiscountPolicy.Quote(subtotal, isMember: true, hasValidCoupon: false);

        Assert.Equal(discount, quote.Discount);
        Assert.Equal(shipping, quote.Shipping);
    }
}
```

With the draft `subtotal > 500`, the 500.00 row fails. The 499.99 row checks the boundary only:
5% of it is 24.9995, and the part dropped at two decimals (0.0095) is more than half a cent, so it
becomes 25.00 under any midpoint rule. Checking the rounding rule from defect D1 needs a discount
that ends in exactly half a cent, which is what `DiscountRoundingRegressionTests` does further down
(5% of 333.30 is 16.665, which must become 16.67).

### Decision table testing

**What is under test:** the combination of business conditions in the pricing rules.

**How the cases are derived:** list the conditions (member, coupon, subtotal of 500 or more) and
the actions (discount rate, coupon amount, shipping), then write one column per combination. Three
true or false conditions give 8 rules. Rules can be merged where a condition does not matter: R5
and R6 differ only in subtotal and produce the same discount and shipping, so the table could show
one rule with "any" for subtotal. I keep both as tests because they cost nothing.

| | R1 | R2 | R3 | R4 | R5 | R6 | R7 | R8 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Member | T | T | T | T | F | F | F | F |
| Valid coupon | T | T | F | F | T | T | F | F |
| Subtotal 500 or more | T | F | T | F | T | F | T | F |
| Rate | 10% | 5% | 10% | 5% | 0 | 0 | 0 | 0 |
| Coupon 50 off | yes | yes | no | no | yes | yes | no | no |
| Free shipping | yes | yes | yes | no | yes | yes | no | no |
| Test subtotal | 600 | 200 | 600 | 200 | 600 | 200 | 600 | 200 |
| Expected total | 490 | 140 | 540 | 220 | 550 | 150 | 630 | 230 |

The walkthrough added a ninth case that the conditions above do not express: a coupon larger than
the subtotal (defect D2).

```csharp
public class DiscountDecisionTableTests
{
    public static TheoryData<bool, bool, decimal, decimal, decimal, decimal> Rules => new()
    {
        // member, coupon, subtotal, discount, shipping, total
        { true, true, 600m, 110m, 0m, 490m },   // R1
        { true, true, 200m, 60m, 0m, 140m },    // R2
        { true, false, 600m, 60m, 0m, 540m },   // R3
        { true, false, 200m, 10m, 30m, 220m },  // R4
        { false, true, 600m, 50m, 0m, 550m },   // R5
        { false, true, 200m, 50m, 0m, 150m },   // R6
        { false, false, 600m, 0m, 30m, 630m },  // R7
        { false, false, 200m, 0m, 30m, 230m },  // R8
    };

    [Theory]
    [MemberData(nameof(Rules))]
    public void Quote_FollowsDecisionTable(
        bool member, bool coupon, decimal subtotal, decimal discount, decimal shipping, decimal total)
    {
        var quote = DiscountPolicy.Quote(subtotal, member, coupon);

        Assert.Equal(new PriceQuote(subtotal, discount, shipping), quote);
        Assert.Equal(total, quote.Total);
    }

    [Fact]
    public void Quote_CouponLargerThanSubtotal_NeverGoesBelowZero()
    {
        var quote = DiscountPolicy.Quote(40m, isMember: false, hasValidCoupon: true);

        Assert.Equal(40m, quote.Discount);
        Assert.Equal(0m, quote.Total);
    }
}
```

Because the table enumerates all eight combinations of the three shipping conditions, these tests
also achieve multiple condition coverage, which is why they killed the coupon mutant.

### State transition testing

**What is under test:** the order lifecycle, where the same action is valid or invalid depending on
history.

**How the cases are derived:** draw the state diagram, turn it into a state table (every state
against every event), then choose a coverage level. Here: every valid transition once (0-switch
coverage), every invalid cell once, plus the guard on `Place`. I do not claim 1-switch coverage
(every valid sequence of two transitions). The helper below reaches each start state through valid
transitions, so the five valid pairs (Place then Pay, Place then Cancel, Pay then Ship, Pay then
Cancel, Ship then Deliver) do run, but only the second step of each is asserted. A deliberate
1-switch design would assert both steps.

```mermaid
stateDiagram-v2
    [*] --> Draft
    Draft --> Placed: Place
    Placed --> Paid: Pay
    Paid --> Shipped: Ship
    Shipped --> Delivered: Deliver
    Placed --> Cancelled: Cancel
    Paid --> Cancelled: Cancel
    Delivered --> [*]
    Cancelled --> [*]
```

| From / event | Place | Pay | Ship | Deliver | Cancel |
| --- | --- | --- | --- | --- | --- |
| Draft | Placed | invalid | invalid | invalid | invalid |
| Placed | invalid | Paid | invalid | invalid | Cancelled |
| Paid | invalid | invalid | Shipped | invalid | Cancelled |
| Shipped | invalid | invalid | invalid | Delivered | invalid |
| Delivered | invalid | invalid | invalid | invalid | invalid |
| Cancelled | invalid | invalid | invalid | invalid | invalid |

30 cells: 6 valid transitions, 24 invalid ones. An invalid event must throw and leave the state
unchanged. The extra guard case is placing an empty order. The test generates the invalid cells
from the valid list, so the table and the test cannot drift apart.

```csharp
public class OrderStateTransitionTests
{
    private static readonly (OrderStatus From, string Trigger, OrderStatus To)[] Valid =
    [
        (OrderStatus.Draft, "Place", OrderStatus.Placed),
        (OrderStatus.Placed, "Pay", OrderStatus.Paid),
        (OrderStatus.Paid, "Ship", OrderStatus.Shipped),
        (OrderStatus.Shipped, "Deliver", OrderStatus.Delivered),
        (OrderStatus.Placed, "Cancel", OrderStatus.Cancelled),
        (OrderStatus.Paid, "Cancel", OrderStatus.Cancelled),
    ];

    private static readonly string[] Triggers = ["Place", "Pay", "Ship", "Deliver", "Cancel"];

    public static TheoryData<OrderStatus, string, OrderStatus> ValidCases()
    {
        var data = new TheoryData<OrderStatus, string, OrderStatus>();
        foreach (var (from, trigger, to) in Valid)
        {
            data.Add(from, trigger, to);
        }

        return data;
    }

    // Every (state, trigger) cell that is not in the valid list: 6 x 5 - 6 = 24 cases.
    public static TheoryData<OrderStatus, string> InvalidCases()
    {
        var data = new TheoryData<OrderStatus, string>();
        foreach (var from in Enum.GetValues<OrderStatus>())
        {
            foreach (var trigger in Triggers.Where(t => !Valid.Any(v => v.From == from && v.Trigger == t)))
            {
                data.Add(from, trigger);
            }
        }

        return data;
    }

    [Theory]
    [MemberData(nameof(ValidCases))]
    public void Trigger_ValidTransition_MovesToNextState(OrderStatus from, string trigger, OrderStatus to)
    {
        var order = Orders.In(from);

        Fire(order, trigger);

        Assert.Equal(to, order.Status);
    }

    [Theory]
    [MemberData(nameof(InvalidCases))]
    public void Trigger_InvalidTransition_ThrowsAndKeepsState(OrderStatus from, string trigger)
    {
        var order = Orders.In(from);

        Assert.Throws<DomainException>(() => Fire(order, trigger));
        Assert.Equal(from, order.Status);
    }

    [Fact]
    public void Place_EmptyOrder_Throws() =>
        Assert.Throws<DomainException>(
            () => new Order("alice").Place(isMember: false, hasValidCoupon: false));

    private static void Fire(Order order, string trigger)
    {
        switch (trigger)
        {
            case "Place": order.Place(isMember: false, hasValidCoupon: false); break;
            case "Pay": order.Pay(); break;
            case "Ship": order.Ship(); break;
            case "Deliver": order.Deliver(); break;
            case "Cancel": order.Cancel(); break;
            default: throw new ArgumentOutOfRangeException(nameof(trigger));
        }
    }
}

internal static class Orders
{
    // Drives a new order along the valid path to the requested state.
    public static Order In(OrderStatus status)
    {
        var order = new Order("alice");
        order.AddLine("SKU-1", 120.00m, 1);
        if (status == OrderStatus.Draft)
        {
            return order;
        }

        order.Place(isMember: false, hasValidCoupon: false);
        switch (status)
        {
            case OrderStatus.Paid: order.Pay(); break;
            case OrderStatus.Shipped: order.Pay(); order.Ship(); break;
            case OrderStatus.Delivered: order.Pay(); order.Ship(); order.Deliver(); break;
            case OrderStatus.Cancelled: order.Cancel(); break;
        }

        return order;
    }
}
```

That is 31 test cases: 6 valid, 24 invalid, 1 guard. The helper reaches each state only through
valid transitions, so there is no back door that sets `Status` directly.

### Use case testing

**What is under test:** a complete user goal through the public API, including the ways it can go
off the happy path.

**How the cases are derived:** write the use case with its main flow, alternative flows and
exceptions, then design one test per flow. The use case is the artifact:

```text
UC-01  Customer places and pays an order
Actor           Signed-in customer
Precondition    Catalog has SKU-1 (120.00), SKU-2 (450.00), SKU-3 (33.33)
Main flow       1. Customer submits order lines (and optionally a coupon)
                2. System prices the order and returns it as Placed (201, Location header)
                3. Customer pays the order
                4. System marks it Paid (200)
Alternatives    A1 A quantity outside 1..999         -> 400, nothing created
                A2 A SKU not in the catalog          -> 400, nothing created
                A3 Customer cancels instead of paying -> Cancelled (200)
                A4 Customer pays a second time        -> 409 Conflict
Exception       E1 Caller is not signed in           -> 401
Postcondition   The order is stored under the caller and visible only to them
```

| Case | Flow | Input | Expected |
| --- | --- | --- | --- |
| U1 | Main | Member, 2 x SKU-2 | 201, total 810 (900 minus 90, free shipping), then Paid |
| U2, U3 | A1 | Quantity 0, quantity 1000 | 400, no Location header |
| U4 | A2 | SKU-404 | 400, no Location header |
| U5 | A3 | Place, then cancel | Cancelled |
| U6 | A4 | Place, pay, pay | Second pay returns 409 |
| U7 | E1 | No credentials | 401 |

```csharp
public class PlaceAndPayUseCaseTests(OrderingApiFactory factory) : IClassFixture<OrderingApiFactory>
{
    private static readonly object TwoOfSku2 = new { lines = new[] { new { sku = "SKU-2", quantity = 2 } } };

    [Fact]
    public async Task MainFlow_MemberPlacesThenPays_OrderIsPaid()
    {
        var ct = TestContext.Current.CancellationToken;
        var client = factory.ClientFor("alice", member: true);

        var placed = await client.PostAsJsonAsync("/orders", TwoOfSku2, ct);
        var order = await placed.Content.ReadFromJsonAsync<OrderResponse>(ct);
        var paid = await client.PostAsync($"/orders/{order!.Id}/pay", null, ct);

        Assert.Equal(HttpStatusCode.Created, placed.StatusCode);
        Assert.Equal(new OrderResponse(order.Id, "Placed", 900m, 90m, 0m, 810m), order);
        Assert.Equal("Paid", (await paid.Content.ReadFromJsonAsync<OrderResponse>(ct))!.Status);
    }

    [Theory]
    [InlineData("SKU-1", 0)]    // A1: quantity outside 1..999
    [InlineData("SKU-1", 1000)] // A1
    [InlineData("SKU-404", 1)]  // A2: SKU not in the catalog
    public async Task Alt_InvalidLine_Returns400AndCreatesNothing(string sku, int quantity)
    {
        var ct = TestContext.Current.CancellationToken;
        var client = factory.ClientFor("alice");

        var response = await client.PostAsJsonAsync("/orders",
            new { lines = new[] { new { sku, quantity } } }, ct);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Null(response.Headers.Location);
    }

    [Fact]
    public async Task Alt_CancelBeforePaying_OrderIsCancelled() // A3
    {
        var ct = TestContext.Current.CancellationToken;
        var client = factory.ClientFor("alice");
        var order = await (await client.PostAsJsonAsync("/orders", TwoOfSku2, ct))
            .Content.ReadFromJsonAsync<OrderResponse>(ct);

        var cancelled = await client.PostAsync($"/orders/{order!.Id}/cancel", null, ct);

        Assert.Equal("Cancelled", (await cancelled.Content.ReadFromJsonAsync<OrderResponse>(ct))!.Status);
    }

    [Fact]
    public async Task Alt_PayTwice_SecondPayReturns409() // A4
    {
        var ct = TestContext.Current.CancellationToken;
        var client = factory.ClientFor("alice");
        var order = await (await client.PostAsJsonAsync("/orders", TwoOfSku2, ct))
            .Content.ReadFromJsonAsync<OrderResponse>(ct);

        await client.PostAsync($"/orders/{order!.Id}/pay", null, ct);
        var second = await client.PostAsync($"/orders/{order.Id}/pay", null, ct);

        Assert.Equal(HttpStatusCode.Conflict, second.StatusCode);
    }

    [Fact]
    public async Task Exc_NotSignedIn_Returns401() // E1
    {
        var response = await factory.CreateClient()
            .PostAsJsonAsync("/orders", TwoOfSku2, TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
    }
}
```

## Experience-based testing

Experience-based techniques use the tester's knowledge of where software usually breaks. They
complement the formal techniques instead of replacing them, and they shine when the specification
is thin.

### Error guessing

**What is under test:** the `POST /orders` endpoint against inputs that have broken similar
endpoints before.

**How the cases are derived:** keep a fault list (a written catalogue of mistakes seen in past
projects) and attack each entry. The fault list is the artifact; it grows after every incident.

| Fault list entry | Attack | Expected |
| --- | --- | --- |
| Null collection not checked | `"lines": null` | 400 |
| Empty collection not checked | `"lines": []` | 400 |
| Missing property treated as present | `{}` | 400 |
| Required field missing inside an item | line without `sku` | 400 |
| Integer overflow in arithmetic | quantity `2147483647` | 400 (not an overflow in `LineTotal`) |
| Wrong JSON type | quantity `"two"` | 400 |
| Fraction where an integer is expected | quantity `1.5` | 400 |
| Body is not JSON at all | `not json` | 400, never 500 |

```csharp
public class ErrorGuessingTests(OrderingApiFactory factory) : IClassFixture<OrderingApiFactory>
{
    [Theory]
    [InlineData("""{"lines":null}""")]
    [InlineData("""{"lines":[]}""")]
    [InlineData("""{}""")]
    [InlineData("""{"lines":[{"quantity":1}]}""")]
    [InlineData("""{"lines":[{"sku":"SKU-1","quantity":2147483647}]}""")]
    [InlineData("""{"lines":[{"sku":"SKU-1","quantity":"two"}]}""")]
    [InlineData("""{"lines":[{"sku":"SKU-1","quantity":1.5}]}""")]
    [InlineData("""not json""")]
    public async Task PostOrders_MalformedBody_Returns400NotServerError(string body)
    {
        var client = factory.ClientFor("alice");

        var response = await client.PostAsync("/orders",
            new StringContent(body, Encoding.UTF8, "application/json"), TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }
}
```

All eight pass. The line without `sku` is the interesting one: `OrderLineRequest` declares `Sku` as
a non-nullable `string`, but JSON can still deliver null. The `line.Sku is null` check in
`Program.cs` exists because this guess was right on the first try.

### Exploratory testing

Exploratory testing is learning, test design and execution at the same time. Session-based test
management (SBTM) makes it accountable: a time-boxed session, a mission called a charter, and a
session sheet that is debriefed afterwards.

**What is under test:** checkout pricing, with a human looking for things nobody wrote down.

**How the cases are derived:** from the charter and from heuristics applied on the fly, for example
boundaries, interruptions (double submit, back button), the money tour (follow every number the
customer sees) and the SFDPOT mnemonic (structure, function, data, platform, operations, time).

An example session sheet:

```text
CHARTER   Explore checkout pricing with coupons and the member tier
          to discover rounding, stacking and display problems
AREAS     Pricing | Coupon | Member tier | POST /orders
START     2026-12-23 14:00        DURATION  60 min (normal session)
TESTER    ShigureDD
TASK BREAKDOWN
  Test design and execution  60%
  Bug investigation          25%
  Session setup              15%
  Charter vs opportunity     90 / 10
TEST NOTES
  - Member, 10 x SKU-3 (333.30): discount 16.67, half away from zero as specified
  - Coupon on a 40 HKD order: discount 40, total 0, shipping 0
  - Coupon "welcome50" in lower case: accepted silently at full price
  - Two pay requests sent at the same moment: both answered 200 in some runs?
BUGS
  #1 Concurrent pay: Order has no locking, two requests can both see Placed
ISSUES
  #1 Is the coupon code case-sensitive? Product owner to decide (see inspection D5)
  #2 No feedback when a coupon is rejected
```

The concurrent pay note is a hypothesis worth chasing, not a verified result: `Order.Pay` checks
the status and then sets it, with no lock, and an in-memory store shared by all requests. The
debrief (what happened, what was found, what blocked the session, what is next) turns each bug into
a scripted test. Issue #1 went back to the product owner, bug #1 gets its own charter on
concurrency.

## Functional testing levels

| Level | Scope | Example on this page | Count |
| --- | --- | --- | --- |
| Unit | One class or function, no I/O | All domain tests | 65 |
| Integration | Several components wired together | In-process API through `WebApplicationFactory` | 29 (all API test classes except smoke) |
| System | The deployed application as a whole | `DeployedSmokeTests` against a running server | 2 |
| Acceptance | The business rules as the owner states them | `CheckoutAcceptanceTests` | 3 |
| Regression | Re-running tests after a change | Trait-tagged rounding test, the whole suite in CI | 1 tagged |

### Unit testing

**What is under test:** domain classes in isolation. Every black-box and white-box technique above
was applied at this level, because unit tests are the cheapest place to run 31 state cells or 9
decision rules.

Real result of the domain test project. Both test projects are Microsoft.Testing.Platform
executables, and every test output on this page comes from running the executable directly;
`dotnet test` prints a shorter summary of the same run.

```text
Test run summary: Passed! - Ordering.Domain.Tests.dll (net10.0|x64)
  total: 65
  failed: 0
  succeeded: 65
  skipped: 0
```

| Class | Technique | Cases |
| --- | --- | --- |
| `QuantityPartitionTests` | Equivalence partitioning | 4 |
| `SkuAndPricePartitionTests` | Equivalence partitioning | 3 |
| `QuantityBoundaryTests` | Boundary value analysis | 6 |
| `BigOrderBoundaryTests` | Boundary value analysis | 3 |
| `DiscountDecisionTableTests` | Decision table | 9 |
| `OrderStateTransitionTests` | State transition | 31 |
| `DiscountPolicyStatementTests` | Statement coverage | 1 |
| `DiscountPolicyDecisionTests` | Decision coverage | 3 |
| `DiscountPolicyMcdcTests` | MC/DC | 4 |
| `DiscountRoundingRegressionTests` | Regression | 1 |

### Integration testing

**What is under test:** the seams between routing, model binding, authentication, authorization,
the domain, the store and JSON serialization.

**How the cases are derived:** one case per interface between components, checking that what one
side sends the other side understands. Classic strategies are big bang (wire everything, test at
once), top-down (start from the API with stubs below), bottom-up (start from the domain with
drivers above) and sandwich. `WebApplicationFactory` makes a practical bottom-up step cheap: the
domain is already unit tested, so the next layer is the real host in memory.

| Case | Seam | Expected |
| --- | --- | --- |
| I1 | POST then GET by `Location` header | Same order back, `status` serialized as the string `"Placed"`, subtotal 240.00 |

```csharp
public class OrderApiIntegrationTests(OrderingApiFactory factory) : IClassFixture<OrderingApiFactory>
{
    [Fact]
    public async Task PostThenGet_SameCustomer_ReturnsStoredOrderWithStringStatus()
    {
        var ct = TestContext.Current.CancellationToken;
        var client = factory.ClientFor("alice");

        var created = await client.PostAsJsonAsync("/orders",
            new { lines = new[] { new { sku = "SKU-1", quantity = 2 } } }, ct);
        var fetched = await client.GetAsync(created.Headers.Location, ct);

        Assert.Equal(HttpStatusCode.OK, fetched.StatusCode);
        using var json = JsonDocument.Parse(await fetched.Content.ReadAsStringAsync(ct));
        Assert.Equal("Placed", json.RootElement.GetProperty("status").GetString());
        Assert.Equal(240.00m, json.RootElement.GetProperty("subtotal").GetDecimal());
    }
}
```

Real result of the API test project, which also holds the use case, acceptance, error guessing,
security and grey-box tests:

```text
Test run summary: Passed! - Ordering.Api.Tests.dll (net10.0|x64)
  total: 31
  failed: 0
  succeeded: 29
  skipped: 2
```

The two skipped tests are the system tests, which need a running server.

### System testing

**What is under test:** the built application running as a real process, with real Kestrel, real
configuration and the real JWT handler, reached over the network.

**How the cases are derived:** smoke cases first (is it up, is it locked), then the critical end to
end journeys. The tests read the target from an environment variable and skip when it is not set,
so the same project runs locally and against staging.

| Case | Request | Expected |
| --- | --- | --- |
| Y1 | `GET /health` | 200 |
| Y2 | `POST /orders` without a token | 401 from the real JWT bearer handler |

```csharp
public class DeployedSmokeTests
{
    private static readonly string? BaseUrl = Environment.GetEnvironmentVariable("ORDERING_BASE_URL");

    [Fact]
    public async Task Health_DeployedApp_Returns200()
    {
        Assert.SkipWhen(BaseUrl is null, "Set ORDERING_BASE_URL to run system tests.");
        using var client = new HttpClient { BaseAddress = new Uri(BaseUrl!) };

        var response = await client.GetAsync("/health", TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }

    [Fact]
    public async Task Orders_DeployedAppWithoutToken_Returns401()
    {
        Assert.SkipWhen(BaseUrl is null, "Set ORDERING_BASE_URL to run system tests.");
        using var client = new HttpClient { BaseAddress = new Uri(BaseUrl!) };

        var response = await client.PostAsJsonAsync("/orders",
            new { lines = new[] { new { sku = "SKU-1", quantity = 1 } } }, TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
    }
}
```

I started the built API on port 5199 and pointed the tests at it:

```powershell
Start-Process src/Ordering.Api/bin/Debug/net10.0/Ordering.Api.exe -ArgumentList "--urls", "http://localhost:5199"
$env:ORDERING_BASE_URL = "http://localhost:5199"
& tests/Ordering.Api.Tests/bin/Debug/net10.0/Ordering.Api.Tests.exe --filter-class Ordering.Api.Tests.DeployedSmokeTests
```

```text
Test run summary: Passed! - Ordering.Api.Tests.dll (net10.0|x64)
  total: 2
  failed: 0
  succeeded: 2
  skipped: 0
```

The first attempt failed both tests with `Forbidden` instead of `OK` and `Unauthorized`. The
requests never reached the app: they went through an HTTP proxy in my environment that refused
them. No in-process test can see that kind of problem, which is exactly why system tests exist.

### Acceptance testing

**What is under test:** whether the system does what the business asked for, judged by criteria
the product owner wrote. Variants include user acceptance testing, operational acceptance (backups,
monitoring), contractual or regulatory acceptance, and alpha or beta testing with real customers.

**How the cases are derived:** each acceptance criterion becomes one example with concrete numbers,
agreed before development starts.

| Criterion | Given | When | Then |
| --- | --- | --- | --- |
| AC1 | A member | they order 2 x SKU-2 (900 HKD) | they pay 810 (10% off, free shipping) |
| AC2 | A guest | they order 2 x SKU-1 (240 HKD) | they pay 270 (no discount, 30 shipping) |
| AC3 | A guest with `WELCOME50` | they order 2 x SKU-1 (240 HKD) | they pay 190 (50 off, free shipping) |

```csharp
public class CheckoutAcceptanceTests(OrderingApiFactory factory) : IClassFixture<OrderingApiFactory>
{
    public static TheoryData<string, bool, string?, string, int, decimal> Criteria => new()
    {
        // criterion, member, coupon, sku, quantity, expected total
        { "AC1 member spending 500 or more", true, null, "SKU-2", 2, 810m },
        { "AC2 guest under 500 pays shipping", false, null, "SKU-1", 2, 270m },
        { "AC3 coupon takes 50 off and ships free", false, "WELCOME50", "SKU-1", 2, 190m },
    };

    [Theory]
    [MemberData(nameof(Criteria))]
    public async Task Checkout_MeetsAcceptanceCriterion(
        string criterion, bool member, string? coupon, string sku, int quantity, decimal total)
    {
        var ct = TestContext.Current.CancellationToken;
        var client = factory.ClientFor($"customer-{criterion[..3]}", member);

        var response = await client.PostAsJsonAsync("/orders",
            new { lines = new[] { new { sku, quantity } }, couponCode = coupon }, ct);

        var order = await response.Content.ReadFromJsonAsync<OrderResponse>(ct);
        Assert.Equal(total, order!.Total);
    }
}
```

The criterion text is the first theory argument, so a failure report reads in the product owner's
words. This is also where principle 7 is enforced: if the owner had meant "best discount wins",
AC1 to AC3 would have been written differently and the code would fail them.

### Regression testing

**What is under test:** that a change did not break something that used to work.

**How the cases are derived:** every fixed bug gets a test that reproduces it (written before the
fix, as in [TDD](/docs/software-design/test-driven-development)). Then choose a strategy: retest
everything, select tests by the area a change touches, or prioritise by risk when time is short.

```csharp
public class DiscountRoundingRegressionTests
{
    // Regression: a member order of 10 x 33.33 HKD showed a 16.66 discount. Math.Round
    // defaults to banker's rounding, which turns 16.665 into 16.66; the business rule is
    // half away from zero. This test keeps the fix from being undone.
    [Fact]
    [Trait("Category", "Regression")]
    public void Quote_MidpointDiscount_RoundsHalfAwayFromZero()
    {
        var quote = DiscountPolicy.Quote(333.30m, isMember: true, hasValidCoupon: false);

        Assert.Equal(16.67m, quote.Discount);
    }
}
```

| Change | Selected tests |
| --- | --- |
| Pricing rule or rounding | `DiscountPolicy*`, `DiscountDecisionTableTests`, `BigOrderBoundaryTests`, acceptance |
| Order lifecycle | `OrderStateTransitionTests`, grey-box, use case |
| Authentication or authorization | Security tests, system smoke tests |
| Anything, before merge | Everything (the full suite runs in seconds) |

The trait filter selects just the tagged tests:

```powershell
& $exe --filter-trait "Category=Regression"
```

```text
Test run summary: Passed! - Ordering.Domain.Tests.dll (net10.0|x64)
  total: 1
  failed: 0
  succeeded: 1
  skipped: 0
```

## Non-functional testing

Functional tests ask "does it give the right answer?". Non-functional tests ask how well: how fast,
under how much load, for how long, how safely, how easily, and for whom.

### Performance and load testing

**What is under test:** response time and error rate of the place-and-pay journey at the expected
peak.

**How the cases are derived:** from a workload model. Assume the busiest hour of a sale is 50
checkouts per second; each checkout is two requests (place, pay). Pass criteria are agreed up front
and written as k6 thresholds so the run fails by itself.

One k6 script covers load, stress and soak, selected with a `PROFILE` variable. Open-model
(arrival-rate) executors keep the request rate fixed even when the server slows down, which is what
real customers do. For running k6 at scale on AWS, see
[k6 load testing on ECS](/docs/cloud/aws/devops/k6-load-testing-on-ecs).

```javascript
import http from 'k6/http';
import { check } from 'k6';

const BASE_URL = __ENV.BASE_URL || 'http://localhost:5199';
const TOKEN = __ENV.TOKEN;

const profiles = {
  load: {
    executor: 'constant-arrival-rate',
    rate: 50,
    timeUnit: '1s',
    duration: '10m',
    preAllocatedVUs: 50,
    maxVUs: 200,
  },
  stress: {
    executor: 'ramping-arrival-rate',
    startRate: 50,
    timeUnit: '1s',
    preAllocatedVUs: 100,
    maxVUs: 1000,
    stages: [
      { target: 100, duration: '5m' },
      { target: 200, duration: '5m' },
      { target: 400, duration: '5m' },
      { target: 0, duration: '2m' },
    ],
  },
  soak: {
    executor: 'constant-arrival-rate',
    rate: 30,
    timeUnit: '1s',
    duration: '4h',
    preAllocatedVUs: 30,
    maxVUs: 100,
  },
};

const profile = __ENV.PROFILE || 'load';

export const options = {
  scenarios: { [profile]: profiles[profile] },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<300', 'p(99)<800'],
    checks: ['rate>0.99'],
  },
};

const params = {
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
};

export default function () {
  const body = JSON.stringify({ lines: [{ sku: 'SKU-2', quantity: 2 }] });
  const placed = http.post(`${BASE_URL}/orders`, body, params);
  check(placed, { 'placed is 201': (r) => r.status === 201 });

  const location = placed.headers['Location'];
  if (location) {
    const paid = http.post(`${BASE_URL}${location}/pay`, null, params);
    check(paid, { 'paid is 200': (r) => r.status === 200 });
  }
}
```

```bash
k6 run -e PROFILE=load -e BASE_URL=https://staging.example.com -e TOKEN="$TOKEN" place-and-pay.js
```

| Case | Profile | Rate | Duration | Pass criteria |
| --- | --- | --- | --- | --- |
| L1 | load | 50 checkouts/s (100 requests/s) | 10 min | Errors below 1%, p95 below 300 ms, p99 below 800 ms, checks above 99% |

The token must belong to a test customer in a test environment, and the load generator should sit
close to the system so the network does not dominate the numbers. Run it against an environment
sized like production, or the result only describes the test box.

### Stress testing

**What is under test:** behaviour beyond the expected peak. Where does it break, how does it fail,
and does it recover?

**How the cases are derived:** ramp the arrival rate in steps past the load target and watch for
the knee where latency climbs and errors start, then ramp down and check recovery. The thresholds
are expected to fail here; the result is the breaking point, not a pass.

| Case | Stage | Rate | Question |
| --- | --- | --- | --- |
| X1 | 1 | 50 to 100 checkouts/s | Does it hold twice the peak? |
| X2 | 2 | 100 to 200 | Where do p95 and the error rate start to climb? |
| X3 | 3 | 200 to 400 | Does it fail cleanly (fast 503s) or badly (timeouts, 500s, crashes)? |
| X4 | ramp down | 400 to 0 | Does it recover without a restart? |

```bash
k6 run -e PROFILE=stress -e BASE_URL=https://staging.example.com -e TOKEN="$TOKEN" place-and-pay.js
```

A k6 VU pool that hits `maxVUs` is itself a finding: k6 reports dropped iterations when it cannot
start requests fast enough, which means the server is holding connections too long.

### Soak (endurance) testing

**What is under test:** problems that only appear with time: memory leaks, growing caches,
connection or handle exhaustion, log files filling the disk.

**How the cases are derived:** a moderate, steady rate (about 60% of peak) for hours, while
watching resource trends rather than single numbers. Compare the first and last hour.

| Case | Profile | Rate | Duration | Watch | Expected finding |
| --- | --- | --- | --- | --- | --- |
| K1 | soak | 30 checkouts/s | 4 h | Working set, GC heap size, p95 in hour 1 vs hour 4 | `OrderStore` keeps every order forever, so memory rises steadily |

```bash
k6 run -e PROFILE=soak -e BASE_URL=https://staging.example.com -e TOKEN="$TOKEN" place-and-pay.js
dotnet-counters monitor --name Ordering.Api --counters System.Runtime
```

The expected finding is a design prediction from reading the code: `OrderStore` is a
`ConcurrentDictionary` that only ever grows. 30 checkouts per second for 4 hours is 432,000 orders
held in memory. A soak test makes that visible as a straight upward line before production does.

### Security and penetration testing

**What is under test:** that the API resists the attacks that matter for an ordering API.

**How the cases are derived:** from a threat list. The OWASP API Security Top 10 is a good start:
broken object level authorization (API1), broken authentication (API2), broken object property
level authorization, which includes mass assignment (API3), plus classic injection payloads.

| Case | Threat | Attack | Expected |
| --- | --- | --- | --- |
| Z1 | Broken authentication | Any order endpoint without credentials | 401 |
| Z2 | Broken object level authorization | Mallory reads and pays alice's order | 404 for both, never 200 or 403 |
| Z3 | Mass assignment | Body adds `unitPrice`, `status`, `tier`, `discount` | All ignored: price 120, Placed, no discount, shipping 30 |
| Z4 to Z7 | Injection and path tricks | SQL, script, path traversal and NUL byte in `sku` | 400 |

```csharp
public class OrderSecurityTests(OrderingApiFactory factory) : IClassFixture<OrderingApiFactory>
{
    [Fact]
    public async Task AnyOrderEndpoint_NoCredentials_Returns401()
    {
        var response = await factory.CreateClient()
            .GetAsync($"/orders/{Guid.CreateVersion7()}", TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
    }

    [Fact]
    public async Task OtherCustomersOrder_ReadOrPay_Returns404()
    {
        var ct = TestContext.Current.CancellationToken;
        var alice = factory.ClientFor("alice");
        var mallory = factory.ClientFor("mallory");
        var created = await alice.PostAsJsonAsync("/orders",
            new { lines = new[] { new { sku = "SKU-1", quantity = 1 } } }, ct);

        var read = await mallory.GetAsync(created.Headers.Location, ct);
        var pay = await mallory.PostAsync($"{created.Headers.Location}/pay", null, ct);

        Assert.Equal(HttpStatusCode.NotFound, read.StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, pay.StatusCode);
    }

    [Fact]
    public async Task PostOrders_TamperedFields_AreIgnored()
    {
        var ct = TestContext.Current.CancellationToken;
        var client = factory.ClientFor("alice"); // not a member

        var response = await client.PostAsJsonAsync("/orders", new
        {
            lines = new[] { new { sku = "SKU-1", quantity = 1, unitPrice = 0.01m } },
            status = "Paid",
            tier = "member",
            discount = 120m,
        }, ct);

        var order = await response.Content.ReadFromJsonAsync<OrderResponse>(ct);
        Assert.Equal(new OrderResponse(order!.Id, "Placed", 120m, 0m, 30m, 150m), order);
    }

    [Theory]
    [InlineData("' OR 1=1 --")]
    [InlineData("<script>alert(1)</script>")]
    [InlineData("../../etc/passwd")]
    [InlineData("SKU-1\u0000")]
    public async Task PostOrders_HostileSku_Returns400(string sku)
    {
        var client = factory.ClientFor("alice");

        var response = await client.PostAsJsonAsync("/orders",
            new { lines = new[] { new { sku, quantity = 1 } } }, TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }
}
```

All seven pass. Z4 to Z7 are weak evidence on their own: every hostile SKU is also simply an
unknown SKU, so the 400 proves that the catalog lookup rejects it, not that the code resists
injection. The real defence here is that the SKU is only ever used as a dictionary key. With a real
database the defence is parameterized queries (or an ORM that generates them), and the injection
cases must then run in an integration test against that database, not against an in-memory store.

Two more layers complete the design:

- **Dependency audit (static analysis of the supply chain).** NuGet audit runs during restore. On
  this solution it reported a real advisory in a transitive package pulled in by the JWT bearer
  package:

  ```text
  warning NU1903: Package 'Microsoft.Bcl.Cryptography' 10.0.2 has a known high severity vulnerability, https://github.com/advisories/GHSA-jhxf-6qff-p2jg
  ```

  The fix is to reference a patched version directly or move to a JwtBearer release that pulls one
  in, and to make NU1903 an error in CI so the next advisory cannot be ignored.
- **Dynamic scanning.** An OWASP ZAP baseline scan crawls a deployed environment passively and
  reports missing security headers, cookie flags and similar issues. I did not run it for this page:

  ```bash
  docker run --rm -t ghcr.io/zaproxy/zaproxy:stable zap-baseline.py -t https://staging.example.com/health
  ```

**Penetration testing** is different from the automated checks above: an authorised specialist
tries to chain weaknesses the way a real attacker would, by hand. The artifact that must exist
before anyone starts is the rules of engagement:

- [ ] Written permission from the system owner, with named contacts on both sides.
- [ ] Scope: hosts, APIs and accounts in scope, and what is explicitly out (payment provider,
  production data, denial of service).
- [ ] Time window and how to stop the test immediately.
- [ ] Test accounts (for example a member and a guest) created for the test, removed afterwards.
- [ ] How findings are reported, rated and retested.

Never point any of these tools at a system you do not have written permission to test.

### Usability testing

**What is under test:** whether real customers can complete checkout easily and without mistakes.

**How the cases are derived:** from the most important and the riskiest user tasks. About five
participants per round find most of the serious problems; run a round, fix, run again. A moderator
asks participants to think aloud and does not help.

| Task | Scenario given to the participant | Success | Measures |
| --- | --- | --- | --- |
| T1 | "Buy two of the 450 dollar item using your member account." | Order paid, total 810 | Completion, time on task, errors |
| T2 | "You have a welcome coupon. Use it on a small order." | Coupon applied, total shows 50 off | Completion, did they find the coupon field? |
| T3 | "You changed your mind after paying. Cancel the order." | Order cancelled | Completion, number of wrong clicks |
| T4 | "Before paying, how much is shipping?" | Correct amount stated | Answer correct, time to find it |

After the session each participant fills in the System Usability Scale (ten statements, scored to
a 0 to 100 scale; around 68 is a commonly quoted average). Pass criteria for this design: every
task completed by at least four of five participants, and no participant confused about the final
amount charged.

### Accessibility testing

**What is under test:** that the checkout can be used with a keyboard, a screen reader, zoom, and
by people with low vision or limited dexterity, measured against WCAG 2.2 level AA.

**How the cases are derived:** two halves. Automated rules catch a part of the issues (missing
labels, low contrast, invalid ARIA). The rest needs a person, guided by the success criteria.

The automated half uses Playwright and the axe engine from the `Deque.AxeCore.Playwright` package,
limited to the WCAG A and AA rule tags:

```xml
<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>net10.0</TargetFramework>
    <ImplicitUsings>enable</ImplicitUsings>
    <Nullable>enable</Nullable>
    <OutputType>Exe</OutputType>
    <UseMicrosoftTestingPlatformRunner>true</UseMicrosoftTestingPlatformRunner>
  </PropertyGroup>
  <ItemGroup>
    <PackageReference Include="xunit.v3" Version="4.0.4" />
    <PackageReference Include="Microsoft.Playwright" Version="1.66.1" />
    <PackageReference Include="Deque.AxeCore.Playwright" Version="4.14.0" />
    <Using Include="Xunit" />
  </ItemGroup>
</Project>
```

```csharp
using Deque.AxeCore.Commons;
using Deque.AxeCore.Playwright;
using Microsoft.Playwright;

namespace Ordering.Ui.Tests;

public class CheckoutAccessibilityTests
{
    private static readonly string? WebUrl = Environment.GetEnvironmentVariable("ORDERING_WEB_URL");

    [Fact]
    public async Task CheckoutPage_HasNoAutomaticallyDetectableWcagViolations()
    {
        Assert.SkipWhen(WebUrl is null, "Set ORDERING_WEB_URL to run browser tests.");
        using var playwright = await Playwright.CreateAsync();
        await using var browser = await playwright.Chromium.LaunchAsync();
        var page = await browser.NewPageAsync();
        await page.GotoAsync($"{WebUrl}/checkout");

        var result = await page.RunAxe(new AxeRunOptions
        {
            RunOnly = new RunOnlyOptions
            {
                Type = "tag",
                Values = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
            },
        });

        Assert.True(result.Violations.Length == 0,
            string.Join(Environment.NewLine, result.Violations.Select(v => $"{v.Id}: {v.Help}")));
    }
}
```

The project builds, and without `ORDERING_WEB_URL` the test reports as skipped. It also needs the
Playwright browsers installed once (`pwsh bin/Debug/net10.0/playwright.ps1 install chromium`).

The manual half is a checklist run on the checkout page, with extra attention to criteria that are
new in WCAG 2.2:

| Check | Success criterion | How to test on checkout |
| --- | --- | --- |
| Keyboard only | 2.1.1 Keyboard | Complete T1 with Tab, Shift+Tab, Enter and Space only |
| Visible focus | 2.4.7 Focus Visible | Every focused control shows a clear indicator |
| Focus not hidden | 2.4.11 Focus Not Obscured (Minimum), new in 2.2 | A sticky "Pay" bar never covers the focused field |
| Target size | 2.5.8 Target Size (Minimum), new in 2.2 | Quantity plus and minus buttons are at least 24 by 24 CSS pixels or spaced apart |
| No re-typing | 3.3.7 Redundant Entry, new in 2.2 | Shipping address is not asked for twice in one checkout |
| Login without puzzles | 3.3.8 Accessible Authentication (Minimum), new in 2.2 | Sign-in allows paste and password managers |
| Screen reader | 4.1.2 Name, Role, Value | With NVDA or VoiceOver, every field announces its label, the total is read out after a change |
| Zoom and reflow | 1.4.10 Reflow | At 400% zoom (320 CSS pixels wide) nothing needs horizontal scrolling |

## Manual, automated and hybrid testing

| Approach | Good at | Weak at | Used on this page for |
| --- | --- | --- | --- |
| Manual | Judgement, noticing the unexpected, usability, anything new | Repetition, speed, consistency | Reviews, exploratory sessions, usability, manual WCAG checks, penetration testing |
| Automated | Fast, repeatable, runs on every commit, large case counts | Only checks what it was told to check, upkeep cost | All xUnit tests, analyzers, NuGet audit, k6, axe |
| Hybrid | Gets both: machines for regression, people for discovery | Needs a deliberate split, or both halves get neglected | The whole design: findings from manual sessions become automated tests |

My rule of thumb: automate what must be checked on every change and has a clear expected result;
keep people on what needs judgement or is still being discovered. The concurrency hypothesis from
the exploratory session is the hybrid loop in miniature: a human spotted the risk, and the next step
is an automated test that proves or disproves it on every build.

### Designed method: scoring what to automate

**What is under test:** the test approach itself: for each candidate check, should a machine or a
person run it?

**How the cases are derived:** score every candidate from 0 to 2 on four questions and add the
scores. Does it need to run often (every commit is 2)? Is the expected result exact (a number or a
status code is 2)? Is it slow or costly by hand? Can it be judged without a human (much judgement
is 0)? A total of 6 or more means automate, 3 or less means keep it manual, and 4 or 5 means hybrid:
start by hand, automate once the expected result is settled.

| Candidate check | Runs often | Exact result | Costly by hand | No judgement needed | Score | Approach |
| --- | --- | --- | --- | --- | --- | --- |
| Decision-table pricing, 9 cases | 2 | 2 | 2 | 2 | 8 | Automated (xUnit) |
| State table, 31 cases | 2 | 2 | 2 | 2 | 8 | Automated (xUnit) |
| Contrast and labels on checkout | 2 | 2 | 1 | 2 | 7 | Automated (axe) |
| Load at 50 checkouts per second | 1 | 2 | 2 | 1 | 6 | Automated (k6, nightly) |
| Concurrent pay | 1 | 1 | 2 | 1 | 5 | Hybrid: explored by hand, automated once the expected behaviour is agreed |
| Keyboard-only checkout | 1 | 1 | 1 | 0 | 3 | Manual (WCAG checklist) |
| Coupon typed in lower case | 1 | 0 | 0 | 1 | 2 | Manual until the product owner decides (D5) |
| Think-aloud usability tasks | 0 | 0 | 1 | 0 | 1 | Manual |

**Artifact:** this table, kept next to the test plan and rescored when a fact changes. Once the
coupon case rule is decided, its exact result becomes a 2, the total reaches 4, and it moves to
hybrid: one automated test for the decided behaviour, plus the exploratory charter.

## Black-box, white-box and grey-box testing

| | Black box | White box | Grey box |
| --- | --- | --- | --- |
| Knowledge of internals | None, only the specification | Full source code | Partial: design, state model, data layout |
| Cases derived from | Requirements and rules | Code structure | Internal knowledge, executed from outside |
| Typical techniques | EP, BVA, decision table, state transition, use case | Statement, decision, condition, MC/DC | State-based API tests, targeted security tests |
| Finds missing features? | Yes | No | Partly |
| On this page | `DiscountDecisionTableTests`, use case tests | `DiscountPolicyMcdcTests` and friends | `OrderLifecycleGreyBoxTests` |

### Designed method: grey-box tests from the state table

**What is under test:** selected pairs of actions through the public API, chosen from the state
table. This is not 1-switch coverage: G1 and G2 probe invalid second actions, and Ship and Deliver
have no endpoint, so pairs that involve them cannot be reached through the API at all.

**How the cases are derived:** the tester knows the state table (internal knowledge) but drives the
system only through HTTP, and picks the action pairs most likely to be mishandled at the API layer:
acting on a cancelled order, and cancelling after payment.

| Case | First action | Second action | State before the second action | Expected |
| --- | --- | --- | --- | --- |
| G1 | cancel | pay | Cancelled | 409 |
| G2 | cancel | cancel | Cancelled | 409 |
| G3 | pay | cancel | Paid | 200 |

```csharp
public class OrderLifecycleGreyBoxTests(OrderingApiFactory factory) : IClassFixture<OrderingApiFactory>
{
    // Derived from the state table (internal knowledge), executed through the public API only.
    [Theory]
    [InlineData("cancel", "pay", HttpStatusCode.Conflict)]    // Cancelled + Pay is an invalid cell
    [InlineData("cancel", "cancel", HttpStatusCode.Conflict)] // Cancelled + Cancel is an invalid cell
    [InlineData("pay", "cancel", HttpStatusCode.OK)]          // Paid + Cancel is a valid cell
    public async Task SecondAction_FollowsStateTable(string first, string second, HttpStatusCode expected)
    {
        var ct = TestContext.Current.CancellationToken;
        var client = factory.ClientFor("alice");
        var location = (await client.PostAsJsonAsync("/orders",
            new { lines = new[] { new { sku = "SKU-1", quantity = 1 } } }, ct)).Headers.Location;

        await client.PostAsync($"{location}/{first}", null, ct);
        var response = await client.PostAsync($"{location}/{second}", null, ct);

        Assert.Equal(expected, response.StatusCode);
    }
}
```

These check what a pure black-box tester might never try, and what a pure unit test cannot see: the
mapping from `DomainException` to HTTP 409 in `Transition`.

## Choosing the right technique

No single technique is enough, and no project can afford all of them everywhere. I pick by looking
at what the risk looks like:

| Situation | Technique | In this example |
| --- | --- | --- |
| Requirements are new, unclear or disputed | Walkthrough, review of the rules | Rules table walkthrough found the coupon-larger-than-order gap |
| Code is about to be merged | Peer review, static analysis in the build | Pull requests on `DiscountPolicy`, analyzers as warnings |
| Critical money or access-control code before release | Inspection with a checklist | Inspection log D1 to D5 |
| Inputs with ranges or classes | Equivalence partitioning plus boundary values | Quantity 1 to 999, 500 HKD threshold |
| Several conditions combine into an outcome | Decision table | Member, coupon, subtotal |
| Behaviour depends on what happened before | State transition | Order lifecycle, 30 cells |
| A user goal spans several steps | Use case testing | Place and pay, with A1 to A4 and E1 |
| Compound conditions in critical logic | MC/DC | Free shipping condition |
| You need to know what the tests never touched | Statement and branch coverage, as a pointer | Coverage reports, read per method |
| Specification is thin or the feature is new | Exploratory sessions with charters | Coupon and member charter |
| You know how similar systems failed | Error guessing with a fault list | Malformed JSON, overflow, wrong types |
| Internals are known but tests must stay external | Grey box | State table driven API tests |
| A bug was just fixed | Regression test, then selection by area | Rounding test with a trait |
| Expected peak is known | Load test with thresholds | 50 checkouts per second, 10 minutes |
| Limits are unknown | Stress test | Ramp to 400 per second |
| The service runs for days | Soak test | 4 hours at 30 per second, watch memory |
| It handles money, identities or personal data | Security tests, audit, then penetration test | OWASP API Top 10 cases, NuGet audit |
| Real people use the screen | Usability and accessibility testing | Think-aloud tasks, axe plus WCAG 2.2 manual checks |
| Time is short | Risk-based selection across all of the above | Pricing and lifecycle first, they are where defects cluster |

## Pitfalls

- **Treating coverage as the goal.** 100% branch coverage let the coupon mutant survive. Use
  coverage to find untested code, never to prove code is tested.
- **Trusting one coverage number across tools.** coverlet and Microsoft Code Coverage reported 50%
  and 75% for the same single test. Fix one tool for the quality gate.
- **Combining invalid values in one case.** A quantity of 0 with an unknown SKU passes when either
  check works. One invalid input per case.
- **Testing only the valid transitions.** Most state bugs are invalid actions that are wrongly
  allowed. The 24 invalid cells matter more than the 6 valid ones.
- **Boundary tests without the business step.** For money the step is a cent; testing 499 and 501
  misses the 500.00 boundary bug.
- **Black-box only, or white-box only.** White box cannot see missing requirements; black box cannot
  see dead or unreachable code. Use both.
- **Exploratory testing without a charter or notes.** It becomes "clicking around" and nobody can
  tell what was covered. Time-box it and write the session sheet.
- **Load testing with a closed model only.** Fixed virtual users slow down when the server slows
  down, which hides the problem. Use arrival-rate executors for user-facing traffic.
- **Security tests that expect 403 for other people's data.** 403 confirms the object exists. Expect
  404, as `OrderStore.Find` does.
- **Relying on automated accessibility scans alone.** Rules engines cover only part of WCAG. Keyboard
  and screen reader checks are still manual.
- **System tests that cannot reach the system.** A proxy, a firewall or a wrong base URL fails every
  test for reasons unrelated to the code. Read the failure before blaming the app.

## Checklist

- [ ] The rules were walked through with the product owner before coding, and gaps logged.
- [ ] Critical money and access-control code was inspected against a written checklist.
- [ ] Nullable reference types and recommended analyzers are on; warnings fail CI.
- [ ] NuGet audit runs on restore and known vulnerabilities fail CI.
- [ ] Every input range has partition and three-value boundary tests, stepping by the business unit.
- [ ] Every business rule combination has a decision table and a test per rule.
- [ ] Every stateful entity has a state table; valid and invalid cells are tested.
- [ ] Every user goal has a use case with tests for the main, alternative and exception flows.
- [ ] Compound conditions in critical code have MC/DC cases with written independence pairs.
- [ ] Coverage is read per method and used to find gaps, not as a target.
- [ ] A fault list exists and malformed input never produces a 500.
- [ ] Exploratory sessions have charters, session sheets and debriefs; findings become tests.
- [ ] Integration tests run the real host in memory; system smoke tests run against each deployment.
- [ ] Acceptance criteria are concrete examples agreed with the business and automated.
- [ ] Every fixed bug has a regression test.
- [ ] Load, stress and soak profiles exist with thresholds agreed up front.
- [ ] Security tests cover authentication, object level authorization and mass assignment; a
  penetration test has written rules of engagement.
- [ ] Usability rounds with about five participants run on key journeys.
- [ ] Accessibility is checked automatically with axe and manually against WCAG 2.2 AA.

## References

- [Software Testing Techniques (GeeksforGeeks)](https://www.geeksforgeeks.org/software-testing/software-testing-techniques/)
- [Certified Tester Foundation Level (CTFL) v4.0 (ISTQB)](https://istqb.org/certifications/certified-tester-foundation-level-ctfl-v4-0/)
- [A Practical Tutorial on Modified Condition/Decision Coverage (NASA Technical Reports Server)](https://ntrs.nasa.gov/citations/20010057789)
- [Session-Based Test Management, Jonathan Bach (Satisfice)](https://www.satisfice.com/download/session-based-test-management)
- [The Practical Test Pyramid, Ham Vocke (martinfowler.com)](https://martinfowler.com/articles/practical-test-pyramid.html)
- [Getting started with xUnit.net v3 (xunit.net)](https://xunit.net/docs/getting-started/v3/getting-started)
- [Microsoft.Testing.Platform code coverage (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/core/testing/microsoft-testing-platform-extensions-code-coverage)
- [coverlet (GitHub)](https://github.com/coverlet-coverage/coverlet)
- [Integration tests in ASP.NET Core (Microsoft Learn)](https://learn.microsoft.com/en-us/aspnet/core/test/integration-tests)
- [Overview of .NET source code analysis (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/fundamentals/code-analysis/overview)
- [Resolve nullable warnings (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/nullable-warnings)
- [Auditing package dependencies for security vulnerabilities (Microsoft Learn)](https://learn.microsoft.com/en-us/nuget/concepts/auditing-packages)
- [Thresholds (Grafana k6 documentation)](https://grafana.com/docs/k6/latest/using-k6/thresholds/)
- [Scenarios (Grafana k6 documentation)](https://grafana.com/docs/k6/latest/using-k6/scenarios/)
- [Load test types (Grafana k6 documentation)](https://grafana.com/docs/k6/latest/testing-guides/test-types/)
- [Web Security Testing Guide (OWASP)](https://owasp.org/www-project-web-security-testing-guide/)
- [API1:2023 Broken Object Level Authorization (OWASP API Security Top 10)](https://owasp.org/API-Security/editions/2023/en/0xa1-broken-object-level-authorization/)
- [ZAP Baseline Scan (ZAP)](https://www.zaproxy.org/docs/docker/baseline-scan/)
- [Web Content Accessibility Guidelines (WCAG) 2.2 (W3C)](https://www.w3.org/TR/WCAG22/)
- [axe-core for .NET, including Deque.AxeCore.Playwright (GitHub)](https://github.com/dequelabs/axe-core-nuget)
