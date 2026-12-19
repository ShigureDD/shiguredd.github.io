---
sidebar_position: 2
description: Strategic Domain-Driven Design for .NET teams, covering Ubiquitous Language, subdomains, Bounded Contexts, context mapping, EventStorming and a modular monolith layout, with an online ordering example.
author: ShigureDD
tags:
  - Software Design
  - .NET
  - Domain-Driven Design
  - Architecture
keywords:
  - domain-driven design
  - strategic design
  - ubiquitous language
  - bounded context
  - context map
  - anticorruption layer
  - event storming
  - modular monolith
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# Domain-Driven Design: strategic design

Most failed "DDD projects" I have seen failed on the strategic side, not the tactical one. The team
wrote perfect aggregates and value objects inside one huge model that meant different things to
different people. Strategic design is the part that decides **where the boundaries are** and **how
the parts talk to each other**. Get it right and the code inside each boundary can stay simple.

This page uses one running example for the whole Software Design set: an online ordering business
with orders, order lines, money, customers, a "place order" use case, an `OrderPlaced` event, and
discount and credit-limit rules. The tactical patterns (entities, value objects, aggregates,
repositories) are on [Domain-Driven Design: tactical patterns in C#](/docs/software-design/domain-driven-design-tactical),
and the test-first workflow that grows the model is on
[Test-Driven Development](/docs/software-design/test-driven-development).

## What DDD is

Domain-Driven Design comes from Eric Evans' book *Domain-Driven Design: Tackling Complexity in the
Heart of Software* (Addison-Wesley, published August 2003). Martin Fowler's short definition:

> Domain-Driven Design is an approach to software development that centers the development on
> programming a domain model that has a rich understanding of the processes and rules of a domain.
> (Martin Fowler, *DomainDrivenDesign* bliki)

DDD has two halves:

| Half | Question it answers | Main tools |
| --- | --- | --- |
| Strategic design (this page) | Which models exist, where are their boundaries, how do they integrate? | Ubiquitous Language, subdomains, Bounded Contexts, context maps |
| Tactical design | How do I write a rich model inside one boundary? | Entities, value objects, aggregates, domain events, repositories |

The problem DDD targets is **complexity in the business rules**, not technical complexity. If the
hard part of your system is throughput, latency or a tricky integration protocol, DDD will not help
much with that part.

## When to use it, and when not to

| Use strategic DDD when | Skip it (or keep it very light) when |
| --- | --- |
| The business rules are complex and change often (pricing, eligibility, scheduling, claims) | The app is mostly CRUD: forms in, rows out, little logic |
| Several teams work on one product and keep stepping on each other | One small team owns a small app |
| The same word means different things in different departments | The domain is generic (a blog, a to-do list, an admin screen) |
| You are splitting a monolith and need to know where to cut | You are building a throwaway prototype or a spike |
| Domain experts are available to talk to | Nobody from the business will spend time with the team |

Even in a simple app, two ideas are almost free and always pay off: **use the business's words in
the code** (Ubiquitous Language) and **draw a rough context map** of the systems you integrate with.

## Ubiquitous Language

> Ubiquitous Language is the term Eric Evans uses in Domain Driven Design for the practice of
> building up a common, rigorous language between developers and users.
> (Martin Fowler, *UbiquitousLanguage* bliki)

The language is shared by developers and domain experts, and it lives **inside one Bounded
Context**. Keep a short glossary in the repo (for example `docs/glossary.md` next to the module) and
update it when a conversation changes the meaning of a word.

A glossary for the Ordering context:

| Term | Meaning in Ordering | Not the same as |
| --- | --- | --- |
| Order | A customer's request to buy one or more products, with a lifecycle (Draft, Placed, Cancelled) | A shopping cart (no commitment, can be abandoned) |
| Order line | One product on an order, with quantity and the unit price at the time it was added | A catalog product (its price can change later) |
| Place an order | The moment the customer commits; prices and discounts are frozen | "Submit", "save" or "checkout" (UI words, not business words) |
| Subtotal | Sum of line totals before discounts | Total (after discounts) |
| Discount | A price reduction applied to an order, from a discount code or a customer tier rule | A catalogue price change in the Pricing context |
| Credit limit | The maximum unpaid amount a business customer may owe | A card's limit at the payment provider |
| Order placed | The domain event raised when an order is placed | "Order created" (a draft is created earlier) |

How it shows up in code:

```csharp
// Before: technical words, the business rule is hidden in arithmetic and magic numbers.
order.Status = 2;
order.Total = order.Items.Sum(i => i.Price * i.Qty) * 0.9m;
_orderRepository.Update(order);

// After: the code reads like the glossary. (Simplified sketch: the tactical page reaches
// Order.Place through OrderPlacementService.)
order.ApplyDiscount(discountCode);
order.Place(placedAt: clock.GetUtcNow()); // the handler reads the clock; the domain does not
await orders.SaveChangesAsync(ct);
```

Rules of thumb that keep the language honest:

- Class, method and event names come from the glossary: `Order.Place()`, `OrderPlaced`,
  `CreditLimitExceeded`. Avoid `Manager`, `Helper`, `Processor` and `Data` in domain names.
- If a domain expert would not understand a name in a pull request, rename it or add it to the
  glossary.
- When two people argue about what a word means, you may have found a context boundary (see below).
- Tests use the language too: `Placing_an_order_over_the_credit_limit_is_rejected` beats
  `Test_Validate_3`.

## Subdomains: core, supporting, generic

A **domain** is the business area you work in. It splits into **subdomains**. The idea comes from
Eric Evans' *Domain-Driven Design* (2003), whose distillation chapters separate the Core Domain from
Generic Subdomains; Vaughn Vernon's *Implementing Domain-Driven Design* (2013) popularised the
three-way core, supporting and generic split used here. The types differ in how much they matter
to the business:

| Type | What it is | Where to spend effort |
| --- | --- | --- |
| Core | What makes this business different from competitors; the reason the software exists | Your best people, rich models, DDD tactical patterns, TDD |
| Supporting | Needed and specific to the business, but not a differentiator | Build simply, or outsource; a transaction script is often enough |
| Generic | A solved problem that every business has | Buy or use a product or service; do not build |

For the example online ordering business:

| Subdomain | Type | Why | Build or buy |
| --- | --- | --- | --- |
| Ordering (order lifecycle, placing orders, credit limits for business customers) | Core | B2B credit terms and the order flow are what customers choose the shop for | Build, with a rich domain model |
| Pricing and promotions (discounts, price rules) | Core | Promotions are a key competitive lever for this business | Build |
| Catalog (product descriptions, categories, images) | Supporting | Needed, but any reasonable catalog works | Build simply, or use a headless CMS |
| Shipping (parcels, carriers, tracking) | Supporting | Business-specific rules, but carriers do the hard work | Build a thin layer over carrier APIs |
| Payments (card capture, refunds) | Generic | Regulated, solved problem | Buy: a payment provider, behind an anticorruption layer |
| Identity (sign-in, MFA, accounts) | Generic | Security-critical, solved problem | Buy: a managed OpenID Connect identity provider |
| Notifications (email, SMS) | Generic | Commodity | Buy: an email or SMS service |

The classification belongs to **this** business. For a payments company, payments would be core.
Revisit it when the strategy changes; Core Domain Charts (below) are a good way to do that.

## Bounded Contexts

> Bounded Context is a central pattern in Domain-Driven Design. It is the focus of DDD's strategic
> design section which is all about dealing with large models and teams.
> (Martin Fowler, *BoundedContext* bliki)

A **Bounded Context** is the boundary inside which one model and one Ubiquitous Language apply
consistently. Inside it, "Order" has exactly one meaning. Outside it, the same word may mean
something else, and that is fine.

Subdomains are in the **problem space** (how the business is organised). Bounded Contexts are in the
**solution space** (how you structure the software). Ideally one context covers one subdomain, but
legacy systems and bought products rarely line up perfectly.

### The same word, different models

"Product" in four contexts:

| Context | What "Product" means there | Data it cares about |
| --- | --- | --- |
| Catalog | Something we describe and show | Name, description, images, category, SEO text |
| Pricing | Something with a price and rules | List price, currency, price rules, effective dates |
| Ordering | A snapshot on an order line | SKU, name and unit price **at the time of ordering** |
| Shipping | A physical item in a parcel | Weight, dimensions, hazardous flag |

A single `Product` class with all of these fields is the classic "one model to rule them all"
mistake: every team changes it, every change breaks someone, and nobody can say what a valid product
is. Separate models per context look like duplication, but they are different concepts that happen
to share a name.

"Customer" is the same story. In Ordering a customer has a credit limit; in Shipping the concept is
a recipient with an address; in Identity it is an account with credentials:

```csharp
// Ordering context: a customer who places orders and may buy on credit.
namespace Ordering.Domain.Customers;

public sealed class Customer
{
    public CustomerId Id { get; private set; }
    public Money CreditLimit { get; private set; }
    public bool IsOnCreditHold { get; private set; }
    // ...behaviour such as PlaceOnHold(), RaiseCreditLimit(...)
}
```

```csharp
// Shipping context: the same person, modelled as someone who receives parcels.
namespace Shipping.Domain;

public sealed record Recipient(string Name, Address DeliveryAddress, string? Phone);
```

The contexts share an identifier (the customer ID) and nothing else.

### Contexts, modules and microservices

A Bounded Context is a **model boundary**, not a deployment unit. You can implement it as:

| Option | Good for | Cost |
| --- | --- | --- |
| A module in a modular monolith (one deployable, separate projects and schemas) | Most teams starting out; boundaries still moving | Needs discipline (and tests) to keep modules from reaching into each other |
| A separately deployed service | Independent scaling, release cadence or team autonomy that you actually need | Network calls, distributed data, eventual consistency, more operations work |

My default is **modular monolith first**. Boundaries found in the first months are often wrong, and
moving code between projects is far cheaper than moving it between services and databases. A module
with its own schema, its own `DbContext` and a contracts project is easy to extract later if you need
to. One context can become one service; splitting one context across several services that share
tables gives you the costs of both and the benefits of neither.

## Context mapping

A **context map** shows the Bounded Contexts and the relationship between each pair. The
relationship is as much about **teams and power** as about code: who is upstream (their changes
affect you) and who is downstream (you depend on them).

| Pattern | Relationship | Use when | Example in the ordering business |
| --- | --- | --- | --- |
| Partnership | Two teams succeed or fail together and plan jointly | Two core contexts that change together | Pricing and Ordering |
| Shared Kernel | A small part of the model is shared and jointly owned; changes need agreement | A tiny, stable, shared concept; keep it very small | A `BuildingBlocks` package with base types only |
| Customer-Supplier | Upstream supplier, downstream customer; the customer's needs feed the supplier's planning | Teams in the same organisation with a working relationship | Catalog (upstream) supplies product data to Ordering |
| Conformist | Downstream adopts the upstream model as is | You have no influence and the upstream model is good enough | Ordering uses the identity provider's user ID and claims unchanged |
| Anticorruption Layer (ACL) | Downstream translates the upstream model into its own | The upstream model is messy, legacy, or third party, and would pollute yours | Ordering wraps the payment provider's API |
| Open Host Service (OHS) | Upstream offers a well-defined API or protocol for all consumers | Many consumers; one-off integrations do not scale | The payment provider's public API; Ordering's order status API |
| Published Language (PL) | A documented exchange format, often used with OHS | Contexts or organisations exchange data | The `OrderPlaced` integration event schema |
| Separate Ways | No integration at all | Integration costs more than the duplication | The marketing newsletter tool keeps its own subscriber list |

The map for the example business:

```mermaid
flowchart LR
    Catalog["Catalog (supporting)"]
    Pricing["Pricing (core)"]
    Ordering["Ordering (core)"]
    Payments["Payment provider (generic, external)"]
    Identity["Identity provider (generic, external)"]
    Shipping["Shipping (supporting)"]
    Notify["Notifications (generic)"]

    Pricing <-->|"Partnership"| Ordering
    Catalog -->|"Customer-Supplier"| Ordering
    Payments -->|"OHS; Ordering uses an ACL"| Ordering
    Identity -->|"Conformist"| Ordering
    Ordering -->|"PL: OrderPlaced event"| Shipping
    Ordering -->|"PL: OrderPlaced event"| Notify
```

Arrows point from upstream to downstream. Draw your real map early, even on a whiteboard; the
DDD Crew [context mapping](https://github.com/ddd-crew/context-mapping) repo has a cheat sheet and
templates.

### Anticorruption Layer in C#

The payment provider ("Contoso Pay", a made-up API) returns amounts in minor units, uses its own
status strings and its own decline codes. None of that should leak into Ordering. The ACL is an
adapter in Ordering's infrastructure that implements a port defined in Ordering's language.

The port, in the Application layer of Ordering:

```csharp
namespace Ordering.Application.Payments;

public interface IPaymentGateway
{
    Task<PaymentAuthorization> AuthorizeAsync(OrderId orderId, Money amount, CancellationToken ct);
}

public enum DeclineReason { InsufficientFunds, CardExpired, SuspectedFraud, Other }

public sealed record PaymentAuthorization(bool IsAuthorized, string? PaymentReference, DeclineReason? Reason)
{
    public static PaymentAuthorization Authorized(string reference) => new(true, reference, null);
    public static PaymentAuthorization Declined(DeclineReason reason) => new(false, null, reason);
}
```

The adapter, in the Infrastructure layer (illustrative):

```csharp
namespace Ordering.Infrastructure.Payments;

// The provider's model. These types never leave this folder.
internal sealed record ContosoChargeRequest(string MerchantRef, long AmountMinor, string Ccy);
internal sealed record ContosoChargeResponse(string ChargeId, string State, string? DeclineCode);

internal sealed class ContosoPayGateway(HttpClient http) : IPaymentGateway
{
    public async Task<PaymentAuthorization> AuthorizeAsync(OrderId orderId, Money amount, CancellationToken ct)
    {
        // Translate our language into theirs.
        var request = new ContosoChargeRequest(
            MerchantRef: orderId.Value.ToString(),
            AmountMinor: (long)(amount.Amount * 100), // simplified: assumes 2 decimal places
            Ccy: amount.Currency);

        using var response = await http.PostAsJsonAsync("v2/charges", request, ct);
        response.EnsureSuccessStatusCode();
        var charge = await response.Content.ReadFromJsonAsync<ContosoChargeResponse>(ct)
                     ?? throw new InvalidOperationException("Empty response from payment provider.");

        // Translate their language back into ours.
        return charge.State switch
        {
            "SUCCEEDED" => PaymentAuthorization.Authorized(charge.ChargeId),
            "DECLINED" => PaymentAuthorization.Declined(MapDecline(charge.DeclineCode)),
            _ => throw new InvalidOperationException($"Unexpected charge state '{charge.State}'.")
        };
    }

    private static DeclineReason MapDecline(string? code) => code switch
    {
        "insufficient_funds" => DeclineReason.InsufficientFunds,
        "expired_card" => DeclineReason.CardExpired,
        "fraud_suspected" => DeclineReason.SuspectedFraud,
        _ => DeclineReason.Other
    };
}
```

Register it with a typed `HttpClient` (`services.AddHttpClient<IPaymentGateway, ContosoPayGateway>(...)`)
and add resilience there. When you switch providers, only this folder changes. Microsoft's
[Anti-corruption Layer pattern](https://learn.microsoft.com/en-us/azure/architecture/patterns/anti-corruption-layer)
page covers the same idea at the system level, including running the ACL as its own service.

## Discovering the model

You do not find Bounded Contexts by staring at a database schema. You find them by talking to domain
experts, ideally in collaborative workshops.

### EventStorming

EventStorming was created by Alberto Brandolini. A group puts **domain events** (orange sticky
notes, written in the past tense, such as "Order placed") on a long wall in time order, then adds
commands, actors, policies, external systems and hot spots (open questions and conflicts). It is
commonly run at three levels:

| Level | Who | Output |
| --- | --- | --- |
| Big Picture | Many people across the business, plus developers | The whole flow, pain points, candidate context boundaries |
| Process Modelling | A smaller group around one process | Commands, policies, read models and actors for that process |
| Software Design | Developers and domain experts | Aggregates and their rules, ready to code |

A process-level slice of "place order":

```mermaid
flowchart LR
    A["Customer (actor)"] --> C1["Place order (command)"]
    C1 --> AG["Order (aggregate)"]
    AG --> E1["Order placed (event)"]
    E1 --> P1["Policy: when an order is placed, authorise payment"]
    P1 --> C2["Authorise payment (command)"]
    C2 --> X["Payment provider (external system)"]
    X --> E2["Payment authorised (event)"]
    E2 --> P2["Policy: when payment is authorised, create shipment"]
```

Where the language changes along the wall ("order" becomes "shipment", "customer" becomes
"recipient"), you have a strong hint for a context boundary.

### Other tools

- **Domain Storytelling** (Stefan Hofer and Henning Schwentner): domain experts tell a concrete story
  ("the customer adds two items, the clerk checks the credit limit...") and the facilitator draws it
  with a simple pictographic language of actors, work objects and activities. Good for one process
  at a time and for people who find a wall of sticky notes intimidating.
- **Bounded Context Canvas** (DDD Crew): one canvas per context with its purpose, strategic
  classification, domain roles, inbound and outbound communication, Ubiquitous Language terms,
  business decisions, assumptions and open questions. I fill one in for each module and keep it in
  the repo as markdown.
- **Core Domain Charts** (DDD Crew): plot each subdomain by business differentiation against model
  complexity. It starts the right conversation about where to invest (core) and what to buy
  (generic), and it changes over time.
- **DDD Starter Modelling Process** (DDD Crew): a step-by-step path from understanding the business
  through discovery, decomposition, strategy and connection to coding, if you want a recipe for the
  first few weeks.

## Teams and architecture

### Conway's Law

> Any organization that designs a system (defined broadly) will produce a design whose structure is a
> copy of the organization's communication structure.
> (Melvin Conway, "How Do Committees Invent?", Datamation, April 1968)

Practical consequences:

- Align **one team to one or more Bounded Contexts**, never one context to several teams. Two teams
  editing one model will create two models anyway, just without the boundary.
- If the context map and the org chart disagree, one of them will win. Change the boundaries or the
  team structure on purpose rather than letting the codebase drift.
- Upstream and downstream relationships on the map are team relationships. A Customer-Supplier
  relationship only works if the supplier team actually plans for the customer team's needs.

### Integrating contexts with integration events

Inside one context, a change uses one transaction. **Between contexts**, prefer asynchronous
integration events over synchronous calls, so that Shipping being down does not stop customers
from placing orders.

The event is a **published contract**: primitives only, no domain types, and versioned like an API.
It lives in Ordering's contracts project, the only Ordering project other modules may reference:

```csharp
namespace Ordering.Contracts;

public sealed record OrderPlacedIntegrationEvent(
    Guid MessageId,
    Guid OrderId,
    Guid CustomerId,
    decimal TotalAmount,
    string Currency,
    IReadOnlyList<OrderPlacedLine> Lines,
    DateTimeOffset OccurredAt);

public sealed record OrderPlacedLine(string Sku, int Quantity);
```

To avoid the "saved the order but lost the message" (or the reverse) bug, use the **transactional
outbox**: write the event to an outbox table in the same database transaction as the order, then a
background relay publishes it.

```mermaid
sequenceDiagram
    participant H as PlaceOrder handler
    participant DB as Ordering database
    participant R as Outbox relay
    participant B as Message broker
    participant S as Shipping module
    H->>DB: Save order and outbox row in one transaction
    R->>DB: Read unsent outbox rows
    R->>B: Publish OrderPlacedIntegrationEvent
    R->>DB: Mark row as sent
    B->>S: Deliver at least once
    S->>S: Skip if MessageId already processed
```

The relay can publish more than once, so consumers must be **idempotent** (store processed
`MessageId` values). In a modular monolith the "broker" can start as an in-process channel or the
outbox table itself, and become a real broker when a module is extracted. The EF Core side of the
outbox is on the [tactical patterns page](/docs/software-design/domain-driven-design-tactical#the-transactional-outbox).

### A .NET solution layout for a modular monolith

```text
src/
  Shop.Host/                         ASP.NET Core host: composition root, no business logic
  BuildingBlocks/
    BuildingBlocks.Domain/           Entity and AggregateRoot base types, IDomainEvent (small, stable)
  Modules/
    Ordering/
      Ordering.Domain/               Aggregates, value objects, domain events; no EF Core reference
      Ordering.Application/          Use cases (command handlers), ports such as IPaymentGateway
      Ordering.Infrastructure/       OrderingDbContext (schema "ordering"), outbox, ACL adapters
      Ordering.Contracts/            Integration events and public DTOs other modules may use
    Pricing/
      ...same four projects
    Shipping/
      ...same four projects
tests/
  Ordering.Domain.Tests/
  Ordering.Application.Tests/
  Architecture.Tests/
```

Creating one module with the `dotnet` CLI:

```bash
dotnet new sln -n Shop
dotnet new classlib -n Ordering.Domain -o src/Modules/Ordering/Ordering.Domain
dotnet new classlib -n Ordering.Application -o src/Modules/Ordering/Ordering.Application
dotnet new classlib -n Ordering.Infrastructure -o src/Modules/Ordering/Ordering.Infrastructure
dotnet new classlib -n Ordering.Contracts -o src/Modules/Ordering/Ordering.Contracts

dotnet add src/Modules/Ordering/Ordering.Application reference src/Modules/Ordering/Ordering.Domain
dotnet add src/Modules/Ordering/Ordering.Infrastructure reference src/Modules/Ordering/Ordering.Application
dotnet add src/Modules/Ordering/Ordering.Application reference src/Modules/Ordering/Ordering.Contracts

dotnet sln add src/Modules/Ordering/Ordering.Domain src/Modules/Ordering/Ordering.Application
dotnet sln add src/Modules/Ordering/Ordering.Infrastructure src/Modules/Ordering/Ordering.Contracts
```

Reference rules:

| Project | May reference | Must not reference |
| --- | --- | --- |
| `Ordering.Domain` | `BuildingBlocks.Domain` | EF Core, ASP.NET Core, any other module |
| `Ordering.Application` | `Ordering.Domain`, `Ordering.Contracts`, other modules' `*.Contracts` | Other modules' Domain, Application or Infrastructure |
| `Ordering.Infrastructure` | `Ordering.Application`, EF Core, HTTP clients | Other modules' Infrastructure or database schema |
| `Shop.Host` | Every module's Infrastructure (to register it) | Domain types directly in endpoints |

Each module owns its schema. No module queries another module's tables; it asks through the
contracts or reacts to events.

Rules that are not tested get broken, so guard them with a plain xUnit test:

```csharp
namespace Architecture.Tests;

public class ModuleBoundaryTests
{
    [Theory]
    [InlineData("Ordering.Domain")]
    [InlineData("Ordering.Application")]
    [InlineData("Ordering.Infrastructure")]
    public void Shipping_only_depends_on_Ordering_contracts(string forbidden)
    {
        // Note: only assemblies whose types are actually used appear here.
        var references = typeof(Shipping.Application.AssemblyMarker).Assembly
            .GetReferencedAssemblies()
            .Select(a => a.Name);

        Assert.DoesNotContain(forbidden, references);
    }
}
```

`Shipping.Application.AssemblyMarker` is an empty class that exists only to find the assembly.

## Common pitfalls

| Pitfall | Why it hurts | What to do instead |
| --- | --- | --- |
| Starting with aggregates and repositories, skipping the strategic part | A beautiful model of the wrong boundaries | Map subdomains and contexts first, even roughly |
| One shared model (one `Product`, one `Customer`) for the whole company | Every change breaks someone; no one owns it | One model per Bounded Context; share IDs, not classes |
| Treating every subdomain as core | DDD effort spent on login screens and email sending | Classify subdomains; buy generic ones, keep supporting ones simple |
| Bounded Context equals microservice, from day one | Distributed monolith, network calls inside one business transaction | Modular monolith first; extract when there is a concrete reason |
| A big Shared Kernel | It grows into the shared model you were avoiding | Keep shared code to tiny, stable base types |
| Integrating by reading another context's tables | Hidden coupling; schema changes break other teams | Contracts project, APIs or integration events |
| Publishing domain events as integration events | Internal model changes break consumers | Separate, versioned integration events with primitives only |
| Sending messages outside the database transaction | Lost or phantom events | Transactional outbox, idempotent consumers |
| A glossary written once and forgotten | Code and conversations drift apart | Update the glossary in the same pull request as the code |
| Workshops without domain experts | Developers model their guesses | Get the people who do the work into the room |

## Checklist

- [ ] Subdomains are listed and classified as core, supporting or generic, with a build or buy decision.
- [ ] Each Bounded Context has a name, an owner team and a short purpose statement (a Bounded Context Canvas works well).
- [ ] A context map exists and shows upstream and downstream and the pattern for each relationship.
- [ ] Each context has a glossary, and class, method and event names match it.
- [ ] Third-party and legacy models are behind an anticorruption layer.
- [ ] Each module owns its schema and its `DbContext`; no cross-module table access.
- [ ] Cross-context communication uses contracts or integration events, not domain types.
- [ ] Integration events go through an outbox, and consumers are idempotent.
- [ ] Architecture tests enforce the project reference rules.
- [ ] The context map and subdomain chart are reviewed when the business strategy or team structure changes.

## References

- [Domain-Driven Design: Tackling Complexity in the Heart of Software, Eric Evans (InformIT)](https://www.informit.com/store/domain-driven-design-tackling-complexity-in-the-heart-9780321125217)
- [DDD Reference, Eric Evans (Domain Language)](https://www.domainlanguage.com/ddd/reference/)
- [Implementing Domain-Driven Design, Vaughn Vernon (InformIT)](https://www.informit.com/store/implementing-domain-driven-design-9780321834577)
- [Domain-Driven Design Distilled, Vaughn Vernon (InformIT)](https://www.informit.com/store/domain-driven-design-distilled-9780134434421)
- [DomainDrivenDesign (Martin Fowler)](https://martinfowler.com/bliki/DomainDrivenDesign.html)
- [BoundedContext (Martin Fowler)](https://martinfowler.com/bliki/BoundedContext.html)
- [UbiquitousLanguage (Martin Fowler)](https://martinfowler.com/bliki/UbiquitousLanguage.html)
- [Conway's Law (Mel Conway)](https://www.melconway.com/Home/Conways_Law.html)
- [Using domain analysis to model microservices (Azure Architecture Center)](https://learn.microsoft.com/en-us/azure/architecture/microservices/model/domain-analysis)
- [Anti-corruption Layer pattern (Azure Architecture Center)](https://learn.microsoft.com/en-us/azure/architecture/patterns/anti-corruption-layer)
- [Context Mapping (DDD Crew)](https://github.com/ddd-crew/context-mapping)
- [Bounded Context Canvas (DDD Crew)](https://github.com/ddd-crew/bounded-context-canvas)
- [Core Domain Charts (DDD Crew)](https://github.com/ddd-crew/core-domain-charts)
- [DDD Starter Modelling Process (DDD Crew)](https://github.com/ddd-crew/ddd-starter-modelling-process)
- [EventStorming (Alberto Brandolini)](https://www.eventstorming.com/)
- [Introducing EventStorming, Alberto Brandolini (Leanpub)](https://leanpub.com/introducing_eventstorming)
- [Domain Storytelling](https://domainstorytelling.org/)
- [Domain Storytelling, Stefan Hofer and Henning Schwentner (InformIT)](https://www.informit.com/store/domain-storytelling-a-collaborative-visual-and-agile-9780137458912)
- [Pattern: Transactional outbox (microservices.io)](https://microservices.io/patterns/data/transactional-outbox.html)
- [Command Query Responsibility Segregation (this site)](/docs/dotNet/cqrs)
