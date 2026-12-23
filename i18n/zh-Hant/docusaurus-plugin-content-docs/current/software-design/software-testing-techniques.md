---
sidebar_position: 4
description: 把每一種經典軟件測試技術套用到同一個 .NET 10 訂單範例，每種技術都附上設計好的測試案例、xUnit v3 程式碼、覆蓋率數據和 k6 腳本。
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

# Software Testing Techniques（軟件測試技術）

測試技術是一種可重複的方法，把「這個東西應該做甚麼？」轉化成一小組很有機會找出缺陷的測試案例。測試技術有很多，列出來通常讀起來像一份詞彙表。這一頁換一個方式：只用一個細小的網上訂單系統，然後為每一種技術設計一套針對它的具體測試方法。每套方法都回答同樣四個問題：測試對象是甚麼、案例如何推導、得出哪些案例（以表格列出），以及執行或記錄它們的程式碼或文件。

範例沿用 [Test-Driven Development](/docs/software-design/test-driven-development) 和 [Domain-Driven Design, tactical patterns](/docs/software-design/domain-driven-design-tactical) 的同一個訂單領域，所以整個章節可以當成一個連貫的故事來讀：DDD 塑造模型，TDD 令它成長，而這一頁從每個角度去檢驗它。

:::note[本頁使用的版本]

範例以 **.NET 10**（SDK 10.0.403）和 **C# 14** 為目標。測試使用 Microsoft.Testing.Platform 上的 **xUnit v3**（`xunit.v3` 4.0.4）、`Microsoft.AspNetCore.Mvc.Testing` 10.0.16 和 `Microsoft.Testing.Extensions.CodeCoverage` 18.12.0。和 TDD 那一頁不同，這裏每一段 C# 都是從我建置並實際執行過的同一個 solution 複製過來的，頁面上的輸出也來自那些執行結果。測試檔案分散在幾個章節，所以它們的 `using` 指示詞和命名空間只在「專案檔與檔案開頭」一節列出一次；加上該節的 csproj 檔，這些程式碼區塊就能重建整個 solution。k6 腳本和 ZAP 指令沒有為這一頁執行過；Playwright 無障礙測試可以編譯，但因為範例沒有結帳網頁，只在略過（skipped）狀態下執行過。

:::

## 何時閱讀本頁

- 你懂得寫單元測試，但不確定應該寫哪些案例，或者何時可以停手。
- 你聽過邊界值、決策表或 MC/DC，想看看它們用在真實程式碼上的樣子。
- 你需要向團隊解釋為甚麼「90% 覆蓋率」不等於「測試充足」。
- 你正在規劃一個 .NET Web API 的非功能測試（負載、安全、無障礙），想為每一項找一個起步的設計。

## 測試的七大原則

每一份測試課程大綱都會提到這些原則。以下用我自己的說法重寫，每一條都連繫到訂單範例。

1. **測試能揭示缺陷，卻不能證明沒有缺陷。** 本頁的 65 個領域測試證明了 65 種情況表現正常，對第 66 種情況卻甚麼都說明不了。
2. **不可能測試所有東西。** 單是數量就是一個有大約 43 億個可能值的 `int`，再乘以是否會員、有沒有優惠碼，以及每一個可能的小計金額。測試技術的存在，就是為了挑選少數有代表性的值，而風險決定把最多精力放在哪裏。
3. **及早測試。** 在寫任何程式碼之前審查折扣規則，是發現「沒有人決定過優惠碼金額大於訂單時怎麼辦」最便宜的時機。
4. **缺陷會聚集。** 在訂單系統裏，大部分 bug 都出現在定價和訂單狀態機。以下大部分案例都集中在這兩個範圍。
5. **測試會失效。** 同一套測試反覆執行，就不再找到新 bug（常稱為殺蟲劑悖論）。要從生產事故加入新案例、輪換探索式測試的 charter，並用 mutation testing 檢查測試套件是否仍然有效。
6. **測試取決於情境。** 付款和定價路徑值得做 MC/DC 和安全測試；內部的管理報表就不需要。
7. **沒有 bug 不等於有用。** 一個把優惠碼疊加在會員折扣之上、完全沒有缺陷的結帳流程，如果業務其實想要「取最大折扣」，它仍然是錯的。和擁有這些規則的人一起做驗收測試，就是防範這種情況的方法。

:::note[GeeksforGeeks 的列表說法不同]

以上七條依照 ISTQB 課程大綱。GeeksforGeeks 那一頁用另一種方式陳述它的原則：每個測試都要追溯到顧客需求、執行測試前先規劃、由小組件開始逐步擴展到整合後的系統、預期大部分缺陷集中在一小部分程式碼（Pareto 80/20 法則），以及讓獨立於作者的人負責部分測試。兩份列表都說窮盡測試是不可能的，也都說測試顯示的是缺陷而不是沒有缺陷；Pareto 就是這裏的原則 4。其餘幾條在本頁稍後出現：可追溯性見於規則表、決策表和驗收準則，規劃見於 charter 和 k6 工作負載模型，由小到大見於功能測試層級，獨立性見於審查和探索式 session。

:::

## 技術地圖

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

| 類別 | 技術 | 在範例中的應用位置 |
| --- | --- | --- |
| 靜態 | 審查 | 規則表、`DiscountPolicy`、`OrderStore.Find` |
| 靜態 | 靜態分析 | 植入缺陷的 `ShippingLabel` 檔案、Roslyn analyzers、NuGet audit |
| 白盒 | 語句、判定、條件、MC/DC | `DiscountPolicy.Quote` |
| 黑盒 | 等價類劃分、邊界值 | 數量 1 至 999、500 HKD 門檻 |
| 黑盒 | 決策表 | 會員、優惠碼與小計的組合 |
| 黑盒 | 狀態轉換 | Draft、Placed、Paid、Shipped、Delivered、Cancelled |
| 黑盒 | 使用案例 | 「顧客下單並付款」 |
| 經驗 | 錯誤推測、探索式 | 格式錯誤的請求、優惠碼 charter |
| 層級 | 單元至回歸 | 領域、進程內 API、已部署 API、驗收準則 |
| 非功能 | 負載、壓力、浸泡、安全、可用性、無障礙 | k6、OWASP API Top 10、WCAG 2.2 |

## 貫穿全文的範例

系統是一間很小的網店。產品負責人寫下的規則如下：

| 規則 | 細節 |
| --- | --- |
| 數量 | 每一行訂單項目有 1 至 999 件。 |
| 會員折扣 | 會員消費未滿 500 HKD 享 95 折，500 HKD 或以上享 9 折，以四捨五入（half away from zero）計至仙。 |
| 優惠碼 | 優惠碼 `WELCOME50` 減 50 HKD，可與會員折扣疊加。折扣永遠不可超過小計。 |
| 運費 | 30 HKD；會員消費 500 HKD 或以上，或使用有效優惠碼時免運費。 |
| 生命週期 | Draft，然後 Placed、Paid、Shipped、Delivered。訂單在 Placed 或 Paid 狀態時可以取消。 |
| API | `POST /orders`、`GET /orders/{id}`、`POST /orders/{id}/pay`、`POST /orders/{id}/cancel`。呼叫者必須已登入，而且只能看到自己的訂單。 |

整個領域可以放在一個檔案裏。它刻意寫得很小，好讓每一種技術都能套用到它的全部內容。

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

API 是一個使用 JWT bearer 驗證和記憶體內儲存的 ASP.NET Core minimal API。記憶體內儲存只是範例的捷徑，稍後在浸泡測試中它會變成一個真正的發現。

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

### Solution 結構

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

`global.json` 固定 SDK 版本，並讓 `dotnet test` 使用 Microsoft.Testing.Platform：

```json
{
  "sdk": { "version": "10.0.403", "rollForward": "latestFeature" },
  "test": { "runner": "Microsoft.Testing.Platform" }
}
```

### 專案檔與檔案開頭

領域是一個沒有任何套件參考的普通類別庫：

```xml
<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>net10.0</TargetFramework>
    <ImplicitUsings>enable</ImplicitUsings>
    <Nullable>enable</Nullable>
  </PropertyGroup>
</Project>
```

API 是一個參考領域的 Web 專案：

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

領域測試專案：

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

API 測試專案參考 API 專案（領域會隨之一併帶入），並用測試 host 套件取代覆蓋率套件：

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

兩個測試專案都把 `Xunit` 和 `Ordering.Domain` 宣告為 global using，而 `ImplicitUsings` 會加入常用的 `System` 命名空間。每個測試檔案都以下面幾行開頭，後面章節列出的類別就跟在它們之後，放在同一個檔案裏。命名空間很重要：本頁的 `--filter-class` 指令使用 `Ordering.Domain.Tests.DiscountPolicyStatementTests` 這類完整名稱。

領域測試專案中的 `BlackBoxTests.cs` 和 `WhiteBoxTests.cs` 以此開頭：

```csharp
namespace Ordering.Domain.Tests;
```

`FunctionalTests.cs`（整合、使用案例、錯誤推測和驗收測試）以此開頭：

```csharp
using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;

namespace Ordering.Api.Tests;
```

`SecurityAndSystemTests.cs`（系統、安全和灰盒測試）以此開頭：

```csharp
using System.Net;
using System.Net.Http.Json;

namespace Ordering.Api.Tests;
```

### API 測試框架

以下所有 API 層級的測試都共用同一個 `WebApplicationFactory`。它在記憶體中託管真正的 `Program`，並把 JWT 驗證換成一個測試用 scheme，所以測試只需兩個 header 就能表示「我是 alice，一位會員」。其餘部分（路由、model binding、授權政策、JSON、領域）都是生產程式碼。以下是 `OrderingApiFactory.cs` 的完整內容：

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

## 靜態測試

靜態測試在不執行的情況下檢查工作產物：需求、設計、程式碼、測試案例，甚至這份規則表。它直接找出缺陷（錯誤的運算子、遺漏的規則），而不是先出現失敗、再要除錯追溯原因，而且在任何程式碼存在之前就可以開始。

### 審查

各種審查主要分別在於正式程度和由誰主導。

| 類型 | 主導者 | 正式程度 | 主要目的 | 在本範例的用途 |
| --- | --- | --- | --- | --- |
| 同儕審查（peer review） | 作者邀請同事 | 低：pull request、結對、在旁邊看一眼 | 快速捉到明顯錯誤 | 每一個改動 `DiscountPolicy` 的 pull request |
| 走查（walkthrough） | 作者主持會議 | 低至中 | 建立共同理解、收集問題 | 作者帶產品負責人和測試人員逐一看規則表和狀態圖 |
| 技術審查（technical review） | 技術同儕，通常包括一位指定專家 | 中 | 按標準和替代方案評估設計 | 安全工程師審查 API 的授權模型 |
| 正式檢查（inspection） | 受過訓練的主持人 | 高：角色、進入與退出準則、檢查清單、度量 | 盡量找出最多缺陷並改善流程 | 首次發佈前的 `DiscountPolicy.Quote` 和 `OrderStore.Find` |

在這個範例中，它們按自然的次序出現：在任何程式碼存在之前做走查，程式碼成長期間每個 pull request 都做同儕審查，API 設計定案後做技術審查，發佈前對完整的初稿做正式檢查。

#### 設計的方法：走查規則表和狀態圖

**測試對象：** 寫任何程式碼之前的規則表和訂單狀態圖。

**案例如何推導：** 由作者主導，產品負責人、兩位測試人員和一位開發人員出席。作者為每條規則展示一個具體例子，然後參與者按一份固定清單提出「如果……會怎樣」的問題：極端值、與其他每條規則的組合、相反的動作，以及顧客會看到甚麼。規則答不到的問題就是一個發現。

| 案例 | 走查的規則 | 「如果……」問題 | 會議中的答案 | 結果 |
| --- | --- | --- | --- | --- |
| W1 | 優惠碼 | ……優惠碼金額大於訂單？ | 規則沒有說明 | 新規則「折扣永遠不可超過小計」，以及決策表的第九個案例 |
| W2 | 優惠碼與會員折扣 | ……會員同時使用優惠碼？ | 兩者都適用 | 優惠碼規則現在寫明可以疊加；決策表規則 R1 和 R2 |
| W3 | 會員折扣 | ……5% 的結果尾數是半仙？ | 四捨五入（half away from zero） | 捨入方式寫進規則；為它加一個回歸測試 |
| W4 | 生命週期 | ……包裹寄出後顧客才取消？ | 網上不可以；由客戶服務當作退貨處理 | 取消仍然只限 Placed 和 Paid；Shipped 加 Cancel 是一個無效格子 |
| W5 | 優惠碼 | ……顧客輸入 `welcome50`？ | 產品負責人不確定 | 列為有負責人的待決問題（它會以 D5 和探索式 issue #1 再次出現） |
| W6 | 運費 | ……訪客消費 500 HKD 或以上？ | 除非使用優惠碼，運費仍然是 30 | 免運費寫成「會員且 500 或以上，或使用優惠碼」；決策表規則 R7 |

**產出物：** 簡短的會議記錄，包括出席者、走查過的例子、上面的問題表、各項決定，以及每個待決問題的負責人和日期。本頁頂部的規則表就是這次走查之後的版本。

#### 設計的方法：同儕審查優惠碼 pull request

**測試對象：** 把 `WELCOME50` 優惠碼加入 `DiscountPolicy.Quote` 和 `Program.cs` 的 pull request。

**案例如何推導：** 一位審查者，不開會。審查者把改動觸及的每條規則變成一個 diff 必須回答的問題，再加上團隊固定的 pull request 問題。每個問題的結果要麼是「是」，要麼是在不符合的那一行留下評論。

| 案例 | 問 diff 的問題 | 來源 | 第一個版本的結果 |
| --- | --- | --- | --- |
| PR1 | 優惠碼金額是具名常數嗎？ | 編碼標準 | 不是，兩處用了字面值 `50m`；改為 `CouponValue` |
| PR2 | 折扣會超過小計嗎？ | 走查 W1 | 會；留了評論，作者回覆「稍後處理」，沒有人追蹤 |
| PR3 | 單靠優惠碼能免運費嗎，即使是訪客？ | 運費規則 | 程式碼可以，但沒有測試證明；要求加測試（後來的 M4 和 R6） |
| PR4 | 優惠碼是寫死的嗎？ | 團隊標準 | 是，`Program.cs` 中的 `"WELCOME50"`；暫時接受，另開跟進 ticket |
| PR5 | 每個新分支都有一個缺少它就會失敗的測試嗎？ | 團隊標準 | 優惠碼分支沒有；合併前已加上測試 |
| PR6 | diff 中有任何密鑰、顧客資料或除錯輸出嗎？ | 團隊標準 | 沒有 |

**產出物：** pull request 上的評論，以及只有在每一行都是「是」或已協定跟進時才給予的批准。PR2 顯示了非正式審查的弱點：沒有人追蹤的評論會被遺忘，下面的正式檢查要再一次把同一個問題記錄為 D2。

#### 設計的方法：授權設計的技術審查

**測試對象：** API 如何識別呼叫者、把訂單限定於呼叫者，以及決定信任哪些請求欄位（`Program.cs` 和 `OrderStore`）。

**案例如何推導：** 由一位安全工程師（指定的專家）按一個標準審查設計，這裏用的是 OWASP API Security Top 10（2023）。每個相關風險變成一個問題；審查者為每個問題要求證據（程式碼、設定或測試），並記錄發現和決定。

| 案例 | OWASP 風險 | 問題 | 要求的證據 | 發現 | 決定 |
| --- | --- | --- | --- | --- | --- |
| T1 | API1 Broken object level authorization | 呼叫者能否存取不屬於自己的訂單？ | `OrderStore.Find`、一個有兩位顧客的測試 | 查詢按呼叫者的 `NameIdentifier` claim 篩選；別人的訂單看起來就像不存在 | 接受；保留 404，測試 Z2 |
| T2 | API2 Broken authentication | 每個訂單端點都需要驗證嗎？ | Route group、一個不帶憑證的測試 | `/orders` group 上有 `RequireAuthorization()`；`/health` 是唯一的匿名路由 | 接受；測試 U7 和 Z1，以及針對真實 JWT handler 的 Y2 |
| T3 | API2 Broken authentication | 有檢查 token 的 issuer、audience 和有效期嗎？ | 每個環境的 JWT bearer 設定 | `AddJwtBearer()` 從設定讀取它的設定值；這些檢查預設開啟，但數值不在程式碼中 | 行動：部署時檢查每個環境的設定；進程內測試替換了 handler，所以只有 Y2 會執行真實的 handler |
| T4 | API3 Broken object property level authorization | 客戶端能否設定價格、狀態、等級或折扣？ | 請求 record | `PlaceOrderRequest` 只包含訂單行（SKU 和數量）和優惠碼；價格來自 `Catalog`，等級來自 token | 接受；測試 Z3 |
| T5 | API4 Unrestricted resource consumption | 每張訂單的行數或每位呼叫者的請求數有上限嗎？ | 設定 | 沒有速率限制，也沒有最大行數 | 記錄為負載和浸泡測試的風險 |
| T6 | API5 Broken function level authorization | 有沒有只限員工呼叫的操作？ | 端點清單 | 暫時沒有；ship 和 deliver 沒有端點 | 加入這些端點時再審查 |

**產出物：** 一份審查報告，包括範圍、所用的標準、上面的表格和建議，這裏是「接受，附兩項行動」（T3 和 T5）。指向測試的那幾行把審查結論連繫到下面的安全測試，令它們持續受到檢查。

#### 設計的方法：對定價和授權程式碼進行正式檢查

**測試對象：** `DiscountPolicy.Quote` 和 `OrderStore.Find` 的初稿。

**案例如何推導：** 每位檢查員各自對照一份檢查清單閱讀程式碼，清單根據規則表以及過往在金錢和存取控制程式碼中出現過的缺陷而建立。檢查清單的每一項，就是一次審查的測試案例。

**進入準則：** 程式碼能編譯、單元測試通過、改動細小到可以一次讀完（幾百行以內），而且檢查清單已提前一天發出。

**角色：** 主持人（負責流程）、作者（回答問題、修正）、讀者（在會議中把程式碼用自己的話讀出來）、記錄員（記錄缺陷）、兩位檢查員。

| 檢查項目 | 在這段程式碼中要找甚麼 |
| --- | --- |
| 金額精確 | 只用 `decimal`，捨入模式有明確寫出，而不是交給預設值 |
| 每條規則都已實作和測試 | 規則表的每一行都對應一個分支和至少一個測試 |
| 總額有界限 | 沒有任何路徑會產生負數總額 |
| 邊界與文字一致 | 「500 HKD 或以上」是 `>=`，不是 `>` |
| 字串比較是刻意的 | 優惠碼比較的大小寫和文化設定是經過決定的，不是碰巧 |
| 查詢限定於呼叫者 | 屬於其他人的訂單和不存在的訂單無法區分 |
| 狀態改變受保護 | 無效的轉換會失敗，而且不改變任何東西 |

初稿的檢查記錄（上面的程式碼之所以是現在的樣子，正是因為這些缺陷）：

| 編號 | 位置 | 檢查項目 | 發現 | 嚴重程度 | 處理 |
| --- | --- | --- | --- | --- | --- |
| D1 | `Quote` | 金額精確 | `Math.Round(x, 2)` 使用銀行家捨入法，所以 16.665 變成 16.66 | 主要 | `MidpointRounding.AwayFromZero`，再加一個回歸測試 |
| D2 | `Quote` | 總額有界限 | 在 40 HKD 的訂單使用優惠碼，總額變成負 10 | 主要 | `Math.Min(discount, subtotal)`，再加一個測試 |
| D3 | `Quote` | 邊界與文字一致 | 規則寫「500 或以上」，程式碼卻是 `subtotal > 500` | 主要 | 改為 `>=`，再加 499.99、500.00、500.01 的邊界測試 |
| D4 | `OrderStore.Find` | 查詢限定於呼叫者 | 其他顧客的訂單回傳 403，等於確認了訂單存在 | 主要 | 甚麼都不回傳，讓端點回應 404 |
| D5 | `Program.cs` | 字串比較 | 優惠碼以大小寫敏感方式比較，規則沒有說明 | 疑問 | 交給產品負責人決定，暫時保留完全相符 |

**退出準則：** 每一個主要缺陷都已修正並經主持人確認，每個疑問都有負責人，而且記錄了度量數據（準備時間、每小時找到的缺陷數），以便和下一次檢查比較。

### 靜態分析

靜態分析是由工具去閱讀程式碼。經典的分類有：

- **資料流（data flow）：** 值如何在變數之間流動。寫入後從未讀取的值、寫入前就被讀取的變數、可能為 null 卻被取值的參考。
- **控制流（control flow）：** 程式碼中路徑的形狀。無法到達的語句、沒有出口的迴圈，以及圈複雜度（cyclomatic complexity）之類的複雜度指標。
- **資料結構（data structure）：** 型別的形狀。從屬性公開的陣列、呼叫者可以整個替換的集合、比實際需要更難安全使用的型別。

在 .NET 中，這些檢查來自 C# 編譯器、nullable reference types，以及隨 SDK 附帶的 Roslyn analyzers。

#### 設計的方法：植入缺陷的檔案

**測試對象：** analyzer 設定本身。如果建置不會標示一個已知的壞模式，它在真實程式碼中也不會標示。

**案例如何推導：** 每個分類植入一個缺陷，建置，然後檢查每一個都有被報告。把檔案放在產品 solution 以外，確保它永遠不會被發佈。

| 植入的缺陷 | 分類 | 預期的診斷 |
| --- | --- | --- |
| `retries` 被賦值但從未讀取 | 資料流 | CS0219、IDE0059 |
| `label` 在被讀取前被覆寫 | 資料流 | IDE0059 |
| 對 nullable 參數呼叫 `giftMessage.Trim()` | 資料流（null 狀態） | CS8602 |
| `return` 之後的語句 | 控制流 | CS0162 |
| `string[]` 屬性 | 資料結構 | CA1819 |
| 可設定的 `List<string>` 屬性 | 資料結構 | CA2227 |

專案開啟了程式碼風格強制執行和建議的 analyzer 組合：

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

`.editorconfig` 提升了三條預設只是建議的規則：

```ini
root = true

[*.cs]
dotnet_diagnostic.IDE0059.severity = warning
dotnet_diagnostic.CA1819.severity = warning
dotnet_diagnostic.CA2227.severity = warning
```

植入缺陷的檔案：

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

`dotnet build` 的真實輸出（已刪去文件連結），7 個警告、0 個錯誤：

```text
ShippingLabel.cs(5,21): warning CA1819: Properties should not return arrays
ShippingLabel.cs(6,25): warning CA2227: Change 'Notes' to be read-only by removing the property setter
ShippingLabel.cs(10,13): warning CS0219: The variable 'retries' is assigned but its value is never used
ShippingLabel.cs(10,13): warning IDE0059: Unnecessary assignment of a value to 'retries'
ShippingLabel.cs(11,13): warning IDE0059: Unnecessary assignment of a value to 'label'
ShippingLabel.cs(16,42): warning CS8602: Dereference of a possibly null reference.
ShippingLabel.cs(17,13): warning CS0162: Unreachable code detected
```

每一個植入的缺陷都被捉到。在真實專案中，我會再進一步在 CI 設定 `TreatWarningsAsErrors`，讓新的 CS8602 令 pull request 失敗，而不是在輸出中一閃而過。

#### 人手分析控制流：`Quote` 的圈複雜度

數一數 `DiscountPolicy.Quote` 中的判定點：`if (isMember)`、`bigOrder ? :`、`if (hasValidCoupon)`、`&&`、`||`，以及 `freeShipping ? :`。六個判定得出圈複雜度 7：有七條線性獨立路徑，所以基本路徑測試（basis path testing）需要七個案例。同一個數字也是分支覆蓋所需案例數的上限，並且是一個有用的警號（超過 10 我就會拆分方法）。下面的白盒測試一節只用三個案例就達到完整分支覆蓋，可見這個上限可以多麼寬鬆。

## 白盒測試

白盒（結構性）技術從程式碼推導案例，並量度測試觸及了多少結構。這一整節的目標是 `DiscountPolicy.Quote`。每一個準則都比上一個更強：

| 準則 | 要觸及每一個... | `Quote` 所需的最少案例 |
| --- | --- | --- |
| 語句 | 可執行語句 | 1 |
| 判定（分支） | 每個判定的每個結果，真和假 | 3 |
| 條件 | 每個原子條件的值，真和假 | 2（針對運費判定） |
| 多重條件 | 原子條件的每個組合 | 8（針對運費判定） |
| MC/DC | 每個條件都證明能單獨改變判定結果 | 4（針對運費判定） |

### 語句覆蓋

**測試對象：** `Quote` 中沒有任何語句是死碼，或者一執行就崩潰。

**案例如何推導：** 選擇會走進兩個 `if` 區塊的輸入。一位使用優惠碼、下大額訂單的會員，一個案例就做到。

| 案例 | subtotal | member | coupon | 預期折扣 | 預期運費 |
| --- | --- | --- | --- | --- | --- |
| S1 | 600 | true | true | 110（60 + 50） | 0 |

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

一個測試，`Quote` 的行覆蓋率達 100%。它從來沒有遇過非會員、小額訂單或沒有優惠碼的情況。

### 判定（分支）覆蓋

**測試對象：** 每一個判定都取得兩種結果，因此「else」那一邊（包括沒有 `else` 的 `if` 那個看不見的 else）都會被執行。

**案例如何推導：** 列出所有判定（`if (isMember)`、`bigOrder ? :`、`if (hasValidCoupon)`、`freeShipping ? :`），然後加入案例，直到每個判定都曾經為真和為假。

| 案例 | subtotal | member | coupon | `isMember` | `bigOrder ?` | `hasValidCoupon` | `freeShipping ?` |
| --- | --- | --- | --- | --- | --- | --- | --- |
| D1 | 600 | true | true | T | T | T | T |
| D2 | 200 | true | false | T | F | F | F |
| D3 | 200 | false | false | F | 未到達 | F | F |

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

三個案例，100% 分支覆蓋率。留意從未發生的情況：優惠碼單獨令運費免費。D1 有優惠碼，但會員加大額訂單已經令運費免費。

### 條件、多重條件與 MC/DC

運費判定是複合條件：`(isMember && bigOrder) || hasValidCoupon`。分支覆蓋只關心最終的真或假，不關心是哪一個條件導致的。

- **條件覆蓋** 要求每個原子條件為真一次、為假一次。兩個案例就足夠，而且可以毫無用處：（會員、大額、無優惠碼）和（訪客、小額、有優惠碼）令每個條件都取得兩個值，但判定兩次都是真。條件覆蓋甚至不蘊含分支覆蓋。
- **多重條件覆蓋** 要求每一種組合：2 的 3 次方 = 8 個案例。它很徹底，但會呈指數增長。三個條件還負擔得起，而後面的決策表測試已經覆蓋了全部八種。
- **MC/DC**（modified condition/decision coverage，修正條件／判定覆蓋）要求證明每個條件在其他條件不變時能翻轉結果。N 個條件最少可以只用 N + 1 個案例達成（純 AND 或純 OR 的條件鏈，以及這裏的運算式，都能達到這個下限；互相耦合的條件可能需要更多），也是航空軟件標準對最關鍵程式碼所要求的準則。它是實際可行的折衷。

**MC/DC 案例如何推導：** 由一個判定為真的案例開始，每次翻轉一個條件，找出只有該條件改變、而結果也隨之改變的配對。

| 案例 | member | bigOrder（subtotal） | coupon | 免運費 |
| --- | --- | --- | --- | --- |
| M1 | T | T（600） | F | T |
| M2 | F | T（600） | F | F |
| M3 | T | F（200） | F | F |
| M4 | T | F（200） | T | T |

| 條件 | 獨立性配對 | 原因 |
| --- | --- | --- |
| member | M1 與 M2 | 只有 member 改變，結果由免運費變為收運費 |
| bigOrder | M1 與 M3 | 只有 bigOrder 改變，結果由免運費變為收運費 |
| coupon | M3 與 M4 | 只有 coupon 改變，結果由收運費變為免運費 |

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

### 工具實際量度到的結果

我用兩個覆蓋率工具分別單獨執行每一組測試。Microsoft Code Coverage 透過測試專案中的 Microsoft.Testing.Platform 擴充功能執行：

```powershell
$exe = "tests/Ordering.Domain.Tests/bin/Debug/net10.0/Ordering.Domain.Tests.exe"
& $exe --filter-class Ordering.Domain.Tests.DiscountPolicyStatementTests `
  --coverage --coverage-output-format cobertura --coverage-output statement.cobertura.xml
```

相對路徑的 `--coverage-output` 會以測試結果資料夾為基準，而不是目前目錄，所以報告會寫到 `tests/Ordering.Domain.Tests/bin/Debug/net10.0/TestResults/`。如果想放在其他位置，請傳入絕對路徑，或加上 `--results-directory`。

coverlet.console（以 .NET 工具形式安裝一次）則從外部對同一個測試執行檔進行插樁：

```powershell
dotnet tool install --global coverlet.console
coverlet tests/Ordering.Domain.Tests/bin/Debug/net10.0/Ordering.Domain.Tests.dll `
  --target tests/Ordering.Domain.Tests/bin/Debug/net10.0/Ordering.Domain.Tests.exe `
  --targetargs "--filter-class Ordering.Domain.Tests.DiscountPolicyStatementTests" `
  --include "[Ordering.Domain]Ordering.Domain.DiscountPolicy" --format cobertura --output statement.xml
```

然後我植入一個 mutant：`var freeShipping = isMember && bigOrder;`（優惠碼不再提供免運費），再逐組執行一次。

| 測試組 | 測試數 | `Quote` 的行覆蓋率 | 分支（coverlet） | 分支覆蓋率（Microsoft Code Coverage） | Mutant |
| --- | --- | --- | --- | --- | --- |
| 語句 | 1 | 100% | 8 個中 4 個（50%） | 75% | 存活，1 個中 1 個通過 |
| 判定 | 3 | 100% | 8 個中 8 個（100%） | 100% | 存活，3 個中 3 個通過 |
| MC/DC | 4 | 100% | 8 個中 8 個（100%） | 100% | 被殺死，M4 失敗（運費 30，預期 0） |
| 決策表（全部 8 種組合） | 9 | 100% | 8 個中 8 個（100%） | 100% | 被殺死，9 個中 4 個失敗 |

這個表格中有三點值得讀兩遍：

- **工具對同一個測試有不同結論。** coverlet 報告語句組覆蓋了 8 個分支中的 4 個。Microsoft Code Coverage 報告 75%：它把兩個 `if` 語句都標示為完全覆蓋，雖然兩者都從未為假，最可能的原因是沒有 `else` 的 `if`，其假分支落在與下一個語句相同的指令上。要清楚你的品質關卡用的是哪個工具。
- **沒有工具量度 MC/DC。** 在兩份報告中，分支點都位於兩個 `if` 行、`bigOrder ?` 那一行和 `return` 那一行。`freeShipping` 那一行本身沒有貢獻任何分支。判定、MC/DC 和決策表三組的覆蓋率數字完全相同，但只有後兩組殺死優惠碼 mutant。獨立性配對要像上表一樣人手推算。
- **類別那一行會誤導。** 兩個工具每次執行都顯示 `DiscountPolicy` 類別的行覆蓋率為 85%。三個 `decimal` 常數在靜態建構函式中設定，兩個工具都把這個建構函式列為未覆蓋，拉低了類別那一行。要看方法那一行。

:::warning[覆蓋率看不見不存在的東西]

覆蓋率量度的是已存在的程式碼。如果業務加入「優惠碼不可與會員折扣同時使用」而沒有人實作，`Quote` 在上述每個準則仍然得到 100%，因為根本沒有分支可以漏掉。未實作的需求要靠黑盒技術、審查和驗收測試找出，覆蓋率永遠找不到。

:::

## 黑盒測試

黑盒（基於規格）技術只從規則推導案例，不看程式碼。它們是對付遺漏行為的主要防線，而遺漏的行為正是白盒技術看不見的。

### 等價類劃分

**測試對象：** 訂單項目和報價的輸入驗證。

**案例如何推導：** 把每個輸入分成系統應以相同方式處理的類別，包括有效和無效的，每個類別挑一個代表值。無效類別要逐一測試，令每次拒絕只可能有一個原因。

| 分區 | 輸入 | 類別 | 代表值 | 預期 |
| --- | --- | --- | --- | --- |
| P1 | quantity | 低於範圍（`quantity < 1`） | -5 | 拒絕 |
| P2 | quantity | 1 至 999 | 50 | 接受，以 120 HKD 計行總額 6000.00 |
| P3 | quantity | 高於範圍（`quantity > 999`） | 1500 | 拒絕 |
| P4 | subtotal | 負數 | -0.01 | 拒絕 |
| P5 | subtotal（會員） | 低於 500，5% 折扣率 | 由邊界測試覆蓋 | |
| P6 | subtotal（會員） | 500 或以上，10% 折扣率 | 由邊界測試覆蓋 | |
| P7 | SKU | 缺少（null） | `null` | 拒絕 |
| P8 | SKU | 空白或只有空白字元 | `"   "` | 拒絕 |
| P9 | SKU | 不在目錄中 | `SKU-404` | API 回傳 400（使用案例測試 U4） |
| P10 | unit price | 負數 | -0.01 | 拒絕 |
| P11 | unit price | 零或以上 | 120.00（與 P2 共用） | 接受 |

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

P9 取決於產品目錄，而領域並不知道目錄，所以它在使用案例測試中透過 API 測試。只存在於 HTTP 邊界的分區（數量為 `"two"` 或 `1.5`、訂單行完全沒有 SKU 屬性）在下面的錯誤推測中覆蓋，因為領域型別根本無法表達它們。

### 邊界值分析

**測試對象：** 分區的邊緣，也就是差一錯誤（off-by-one）出沒的地方（檢查記錄中的缺陷 D3 就是其中一個）。

**案例如何推導：** 每個邊界取邊界上的值，以及兩邊最接近的值（三值 BVA）。步長是最小的有意義單位：數量為 1，金額為 0.01 HKD。

| 邊界 | 之下 | 邊界上 | 之上 | 預期 |
| --- | --- | --- | --- | --- |
| 數量下限 1 | 0 | 1 | 2 | 0 拒絕，1 和 2 接受 |
| 數量上限 999 | 998 | 999 | 1000 | 998 和 999 接受，1000 拒絕 |
| 大額訂單 500 HKD（會員） | 499.99 | 500.00 | 500.01 | 折扣 25.00 及運費 30，然後 50.00 及 0，然後 50.00 及 0 |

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

用初稿的 `subtotal > 500`，500.00 那一行會失敗。499.99 那一行只檢查邊界：它的 5% 是 24.9995，捨入到兩位小數時被丟棄的部分（0.0095）大於半仙，所以無論用哪一種中點規則都會變成 25.00。要檢查缺陷 D1 的捨入規則，需要一個尾數剛好是半仙的折扣，這正是後面 `DiscountRoundingRegressionTests` 做的事（333.30 的 5% 是 16.665，必須變成 16.67）。

### 決策表測試

**測試對象：** 定價規則中業務條件的組合。

**案例如何推導：** 列出條件（會員、優惠碼、小計 500 或以上）和動作（折扣率、優惠碼金額、運費），然後每種組合寫一欄。三個真假條件得出 8 條規則。當某個條件不影響結果時，規則可以合併：R5 和 R6 只是小計不同，而折扣和運費相同，所以表格可以合併成一條小計為「任意」的規則。我保留兩者作為測試，因為它們幾乎沒有成本。

| | R1 | R2 | R3 | R4 | R5 | R6 | R7 | R8 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 會員 | T | T | T | T | F | F | F | F |
| 有效優惠碼 | T | T | F | F | T | T | F | F |
| 小計 500 或以上 | T | F | T | F | T | F | T | F |
| 折扣率 | 10% | 5% | 10% | 5% | 0 | 0 | 0 | 0 |
| 優惠碼減 50 | 是 | 是 | 否 | 否 | 是 | 是 | 否 | 否 |
| 免運費 | 是 | 是 | 是 | 否 | 是 | 是 | 否 | 否 |
| 測試小計 | 600 | 200 | 600 | 200 | 600 | 200 | 600 | 200 |
| 預期總額 | 490 | 140 | 540 | 220 | 550 | 150 | 630 | 230 |

走查加入了第九個案例，是上述條件表達不到的：優惠碼金額大於小計（缺陷 D2）。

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

由於表格列舉了三個運費條件的全部八種組合，這些測試同時達到多重條件覆蓋，這就是它們能殺死優惠碼 mutant 的原因。

### 狀態轉換測試

**測試對象：** 訂單生命週期，同一個動作是否有效取決於之前發生過甚麼。

**案例如何推導：** 畫出狀態圖，轉成狀態表（每個狀態對每個事件），然後選擇覆蓋層級。這裏的選擇是：每個有效轉換一次（0-switch 覆蓋）、每個無效格子一次，再加上 `Place` 的守衛條件。我不聲稱達到 1-switch 覆蓋（每個由兩個有效轉換組成的序列）。下面的輔助方法透過有效轉換到達每個起始狀態，所以五個有效配對（Place 然後 Pay、Place 然後 Cancel、Pay 然後 Ship、Pay 然後 Cancel、Ship 然後 Deliver）確實有執行，但每個配對只有第二步被斷言。刻意的 1-switch 設計會斷言兩步。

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

| 狀態／事件 | Place | Pay | Ship | Deliver | Cancel |
| --- | --- | --- | --- | --- | --- |
| Draft | Placed | 無效 | 無效 | 無效 | 無效 |
| Placed | 無效 | Paid | 無效 | 無效 | Cancelled |
| Paid | 無效 | 無效 | Shipped | 無效 | Cancelled |
| Shipped | 無效 | 無效 | 無效 | Delivered | 無效 |
| Delivered | 無效 | 無效 | 無效 | 無效 | 無效 |
| Cancelled | 無效 | 無效 | 無效 | 無效 | 無效 |

30 個格子：6 個有效轉換，24 個無效。無效事件必須拋出例外，並保持狀態不變。額外的守衛案例是為空訂單下單。測試從有效轉換清單生成無效格子，所以表格和測試不會互相脫節。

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

合共 31 個測試案例：6 個有效、24 個無效、1 個守衛。輔助方法只透過有效轉換到達每個狀態，所以沒有直接設定 `Status` 的後門。

### 使用案例測試

**測試對象：** 透過公開 API 完成的一個完整用戶目標，包括偏離正常路徑的各種方式。

**案例如何推導：** 寫下使用案例的主要流程、替代流程和例外流程，然後每個流程設計一個測試。使用案例本身就是文件：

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

| 案例 | 流程 | 輸入 | 預期 |
| --- | --- | --- | --- |
| U1 | 主要 | 會員，2 x SKU-2 | 201，總額 810（900 減 90，免運費），然後 Paid |
| U2、U3 | A1 | 數量 0、數量 1000 | 400，沒有 Location header |
| U4 | A2 | SKU-404 | 400，沒有 Location header |
| U5 | A3 | 下單，然後取消 | Cancelled |
| U6 | A4 | 下單、付款、再付款 | 第二次付款回傳 409 |
| U7 | E1 | 沒有憑證 | 401 |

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

## 基於經驗的測試

基於經驗的技術運用測試人員對軟件通常在哪裏出錯的認識。它們補足正式技術而不是取代它們，在規格單薄時尤其出色。

### 錯誤推測

**測試對象：** 用曾經弄垮類似端點的輸入去攻擊 `POST /orders` 端點。

**案例如何推導：** 保存一份錯誤清單（記錄過往專案中見過的錯誤的書面目錄），然後逐項攻擊。錯誤清單就是文件；每次事故之後它都會增長。

| 錯誤清單項目 | 攻擊 | 預期 |
| --- | --- | --- |
| 沒有檢查 null 集合 | `"lines": null` | 400 |
| 沒有檢查空集合 | `"lines": []` | 400 |
| 缺少的屬性被當作存在 | `{}` | 400 |
| 項目內缺少必填欄位 | 沒有 `sku` 的訂單行 | 400 |
| 算術中的整數溢位 | 數量 `2147483647` | 400（而不是 `LineTotal` 溢位） |
| JSON 型別錯誤 | 數量 `"two"` | 400 |
| 預期整數卻收到小數 | 數量 `1.5` | 400 |
| 內容根本不是 JSON | `not json` | 400，永遠不可以是 500 |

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

八個全部通過。沒有 `sku` 的那一行最有趣：`OrderLineRequest` 把 `Sku` 宣告為不可為 null 的 `string`，但 JSON 仍然可以傳來 null。`Program.cs` 中的 `line.Sku is null` 檢查之所以存在，正是因為這個推測第一次就猜中了。

### 探索式測試

探索式測試是同時進行學習、測試設計和執行。基於 session 的測試管理（session-based test management，SBTM）令它可以問責：一個有時限的 session、一個稱為 charter 的任務，以及事後要做匯報（debrief）的 session 記錄表。

**測試對象：** 結帳定價，由真人去找沒有人寫下來的東西。

**案例如何推導：** 來自 charter，以及即場運用的啟發法，例如邊界、中斷（重複提交、返回按鈕）、金錢之旅（追蹤顧客看到的每一個數字），以及 SFDPOT 口訣（structure、function、data、platform、operations、time）。

一份 session 記錄表的例子：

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

並行付款那一項是值得追查的假設，不是已驗證的結果：`Order.Pay` 先檢查狀態再設定狀態，沒有任何鎖，而記憶體內儲存由所有請求共用。匯報（發生了甚麼、找到甚麼、甚麼阻礙了 session、下一步是甚麼）會把每個 bug 變成一個腳本化測試。Issue #1 交回產品負責人，bug #1 則有自己一份關於並行的 charter。

## 功能測試層級

| 層級 | 範圍 | 本頁的例子 | 數量 |
| --- | --- | --- | --- |
| 單元 | 一個類別或函式，沒有 I/O | 所有領域測試 | 65 |
| 整合 | 幾個組件連接在一起 | 透過 `WebApplicationFactory` 的進程內 API | 29（除 smoke 以外的所有 API 測試類別） |
| 系統 | 整個已部署的應用程式 | 針對執行中伺服器的 `DeployedSmokeTests` | 2 |
| 驗收 | 由擁有者陳述的業務規則 | `CheckoutAcceptanceTests` | 3 |
| 回歸 | 改動後重新執行測試 | 以 trait 標記的捨入測試，以及 CI 中的整套測試 | 1 個已標記 |

### 單元測試

**測試對象：** 獨立的領域類別。上面每一種黑盒和白盒技術都是在這個層級套用的，因為單元測試是執行 31 個狀態格子或 9 條決策規則最便宜的地方。

領域測試專案的真實結果。兩個測試專案都是 Microsoft.Testing.Platform 執行檔，本頁每一段測試輸出都來自直接執行該執行檔；`dotnet test` 會為同一次執行印出較短的摘要。

```text
Test run summary: Passed! - Ordering.Domain.Tests.dll (net10.0|x64)
  total: 65
  failed: 0
  succeeded: 65
  skipped: 0
```

| 類別 | 技術 | 案例數 |
| --- | --- | --- |
| `QuantityPartitionTests` | 等價類劃分 | 4 |
| `SkuAndPricePartitionTests` | 等價類劃分 | 3 |
| `QuantityBoundaryTests` | 邊界值分析 | 6 |
| `BigOrderBoundaryTests` | 邊界值分析 | 3 |
| `DiscountDecisionTableTests` | 決策表 | 9 |
| `OrderStateTransitionTests` | 狀態轉換 | 31 |
| `DiscountPolicyStatementTests` | 語句覆蓋 | 1 |
| `DiscountPolicyDecisionTests` | 判定覆蓋 | 3 |
| `DiscountPolicyMcdcTests` | MC/DC | 4 |
| `DiscountRoundingRegressionTests` | 回歸 | 1 |

### 整合測試

**測試對象：** 路由、model binding、驗證、授權、領域、儲存和 JSON 序列化之間的接縫。

**案例如何推導：** 組件之間每個介面一個案例，檢查一方送出的東西另一方能夠理解。經典策略有大爆炸（big bang，全部連接後一次過測試）、由上而下（從 API 開始，下層用 stub）、由下而上（從領域開始，上層用 driver）以及三明治式。`WebApplicationFactory` 令由下而上的實際一步變得很便宜：領域已經有單元測試，所以下一層就是在記憶體中執行的真實 host。

| 案例 | 接縫 | 預期 |
| --- | --- | --- |
| I1 | POST，然後按 `Location` header 做 GET | 取回同一張訂單，`status` 序列化為字串 `"Placed"`，小計 240.00 |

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

API 測試專案的真實結果，這個專案同時包含使用案例、驗收、錯誤推測、安全和灰盒測試：

```text
Test run summary: Passed! - Ordering.Api.Tests.dll (net10.0|x64)
  total: 31
  failed: 0
  succeeded: 29
  skipped: 2
```

兩個被略過的測試是系統測試，它們需要一個執行中的伺服器。

### 系統測試

**測試對象：** 以真實進程執行的已建置應用程式，使用真實的 Kestrel、真實設定和真實的 JWT handler，並經由網絡存取。

**案例如何推導：** 先做 smoke 案例（它有沒有啟動、有沒有上鎖），然後是關鍵的端到端旅程。測試從環境變數讀取目標，未設定時略過，所以同一個專案可以在本機執行，也可以針對 staging 執行。

| 案例 | 請求 | 預期 |
| --- | --- | --- |
| Y1 | `GET /health` | 200 |
| Y2 | 不帶 token 的 `POST /orders` | 由真實 JWT bearer handler 回傳 401 |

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

我在 5199 埠啟動已建置的 API，並把測試指向它：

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

第一次嘗試時，兩個測試都失敗，得到的是 `Forbidden`，而不是 `OK` 和 `Unauthorized`。請求根本沒有到達應用程式：它們經過了我環境中一個拒絕它們的 HTTP proxy。進程內測試完全看不見這類問題，這正是系統測試存在的原因。

### 驗收測試

**測試對象：** 系統是否做到業務要求的事，以產品負責人寫下的準則判斷。變體包括用戶驗收測試、營運驗收（備份、監控）、合約或法規驗收，以及與真實顧客進行的 alpha 或 beta 測試。

**案例如何推導：** 每條驗收準則變成一個帶具體數字的例子，在開發開始前達成共識。

| 準則 | Given | When | Then |
| --- | --- | --- | --- |
| AC1 | 一位會員 | 訂購 2 x SKU-2（900 HKD） | 付 810（9 折，免運費） |
| AC2 | 一位訪客 | 訂購 2 x SKU-1（240 HKD） | 付 270（無折扣，運費 30） |
| AC3 | 一位持有 `WELCOME50` 的訪客 | 訂購 2 x SKU-1（240 HKD） | 付 190（減 50，免運費） |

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

準則文字是 theory 的第一個參數，所以失敗報告會以產品負責人的用語呈現。這也是執行原則 7 的地方：如果負責人的意思是「取最大折扣」，AC1 至 AC3 就會寫成另一個樣子，而程式碼會無法通過它們。

### 回歸測試

**測試對象：** 一次改動沒有弄壞原本正常的東西。

**案例如何推導：** 每個修正了的 bug 都有一個重現它的測試（在修正前寫，如 [TDD](/docs/software-design/test-driven-development) 所述）。然後選擇策略：全部重新測試、按改動觸及的範圍挑選測試，或在時間緊迫時按風險排列優先次序。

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

| 改動 | 挑選的測試 |
| --- | --- |
| 定價規則或捨入 | `DiscountPolicy*`、`DiscountDecisionTableTests`、`BigOrderBoundaryTests`、驗收測試 |
| 訂單生命週期 | `OrderStateTransitionTests`、灰盒、使用案例 |
| 驗證或授權 | 安全測試、系統 smoke 測試 |
| 任何改動，合併前 | 全部（整套測試數秒內跑完） |

trait 篩選只挑選已標記的測試：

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

## 非功能測試

功能測試問「它給出正確答案嗎？」。非功能測試問它做得多好：多快、能承受多少負載、能持續多久、有多安全、有多易用，以及為誰而設。

### 效能與負載測試

**測試對象：** 在預期高峰時，下單並付款這段旅程的回應時間和錯誤率。

**案例如何推導：** 來自工作負載模型。假設減價期間最繁忙的一小時是每秒 50 次結帳；每次結帳是兩個請求（下單、付款）。合格準則預先協定，並寫成 k6 thresholds，讓執行結果自行判定失敗。

一個 k6 腳本涵蓋負載、壓力和浸泡測試，用 `PROFILE` 變數選擇。開放模型（arrival-rate）執行器即使在伺服器變慢時也保持固定的請求速率，這才是真實顧客的行為。要在 AWS 上大規模執行 k6，請參閱 [k6 load testing on ECS](/docs/cloud/aws/devops/k6-load-testing-on-ecs)。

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

| 案例 | Profile | 速率 | 時長 | 合格準則 |
| --- | --- | --- | --- | --- |
| L1 | load | 每秒 50 次結帳（每秒 100 個請求） | 10 分鐘 | 錯誤低於 1%、p95 低於 300 ms、p99 低於 800 ms、checks 高於 99% |

token 必須屬於測試環境中的測試顧客，而負載產生器應該接近系統，免得網絡主導了數字。要針對規模與生產環境相若的環境執行，否則結果只能描述那部測試機。

### 壓力測試

**測試對象：** 超出預期高峰時的行為。它在哪裏崩潰、以甚麼方式失敗，以及能否恢復？

**案例如何推導：** 把到達速率分階段提升到超過負載目標，觀察延遲攀升、錯誤開始出現的拐點，然後降低速率並檢查恢復情況。這裏預期 thresholds 會失敗；結果是崩潰點，而不是合格與否。

| 案例 | 階段 | 速率 | 問題 |
| --- | --- | --- | --- |
| X1 | 1 | 每秒 50 至 100 次結帳 | 能否承受兩倍高峰？ |
| X2 | 2 | 100 至 200 | p95 和錯誤率從哪裏開始攀升？ |
| X3 | 3 | 200 至 400 | 它是乾淨地失敗（快速回傳 503），還是失敗得很難看（逾時、500、崩潰）？ |
| X4 | 下降 | 400 至 0 | 不用重新啟動能否恢復？ |

```bash
k6 run -e PROFILE=stress -e BASE_URL=https://staging.example.com -e TOKEN="$TOKEN" place-and-pay.js
```

k6 的 VU 池用盡 `maxVUs` 本身就是一個發現：當 k6 無法足夠快地發出請求時，會報告 dropped iterations，意思是伺服器佔用連線太久。

### 浸泡（耐久）測試

**測試對象：** 只會隨時間出現的問題：記憶體洩漏、不斷增長的快取、連線或 handle 耗盡、日誌檔填滿磁碟。

**案例如何推導：** 以溫和而穩定的速率（約高峰的 60%）持續數小時，同時觀察資源走勢而不是單一數字。比較第一小時和最後一小時。

| 案例 | Profile | 速率 | 時長 | 觀察 | 預期發現 |
| --- | --- | --- | --- | --- | --- |
| K1 | soak | 每秒 30 次結帳 | 4 小時 | Working set、GC heap 大小、第 1 小時與第 4 小時的 p95 | `OrderStore` 永遠保留每一張訂單，所以記憶體穩定上升 |

```bash
k6 run -e PROFILE=soak -e BASE_URL=https://staging.example.com -e TOKEN="$TOKEN" place-and-pay.js
dotnet-counters monitor --name Ordering.Api --counters System.Runtime
```

預期發現是從閱讀程式碼得出的設計預測：`OrderStore` 是一個只會增長的 `ConcurrentDictionary`。每秒 30 次結帳持續 4 小時，就是 432,000 張訂單留在記憶體中。浸泡測試會在生產環境出事之前，把它顯示成一條筆直向上的線。

### 安全與滲透測試

**測試對象：** API 能抵禦對訂單 API 來說重要的攻擊。

**案例如何推導：** 來自威脅清單。OWASP API Security Top 10 是不錯的起點：broken object level authorization（API1）、broken authentication（API2）、broken object property level authorization，其中包括 mass assignment（API3），再加上經典的注入 payload。

| 案例 | 威脅 | 攻擊 | 預期 |
| --- | --- | --- | --- |
| Z1 | Broken authentication | 不帶憑證存取任何訂單端點 | 401 |
| Z2 | Broken object level authorization | Mallory 讀取並支付 alice 的訂單 | 兩者都是 404，永遠不是 200 或 403 |
| Z3 | Mass assignment | 請求內容加入 `unitPrice`、`status`、`tier`、`discount` | 全部被忽略：價格 120、Placed、沒有折扣、運費 30 |
| Z4 至 Z7 | 注入與路徑技巧 | 在 `sku` 中放入 SQL、script、路徑遍歷和 NUL 字元 | 400 |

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

七個全部通過。單看 Z4 至 Z7，證據並不強：每個惡意 SKU 同時也只是一個未知 SKU，所以 400 證明的是目錄查詢拒絕了它，而不是程式碼能抵禦注入。這裏真正的防線是 SKU 只會被用作字典的鍵。如果使用真實資料庫，防線就是參數化查詢（或會產生參數化查詢的 ORM），而注入案例必須在針對該資料庫的整合測試中執行，而不是針對記憶體內儲存。

再加兩層，設計才算完整：

- **相依套件稽核（供應鏈的靜態分析）。** NuGet audit 在 restore 期間執行。在這個 solution 上，它報告了一個真實的安全公告，涉及 JWT bearer 套件帶進來的一個遞移套件：

  ```text
  warning NU1903: Package 'Microsoft.Bcl.Cryptography' 10.0.2 has a known high severity vulnerability, https://github.com/advisories/GHSA-jhxf-6qff-p2jg
  ```

  修正方法是直接參考已修補的版本，或改用會帶入已修補版本的 JwtBearer 發行版，並在 CI 中把 NU1903 設為錯誤，令下一個安全公告無法被忽略。
- **動態掃描。** OWASP ZAP baseline scan 以被動方式爬行已部署的環境，報告缺少的安全 header、cookie 旗標等問題。我沒有為這一頁執行它：

  ```bash
  docker run --rm -t ghcr.io/zaproxy/zaproxy:stable zap-baseline.py -t https://staging.example.com/health
  ```

**滲透測試** 與上面的自動化檢查不同：由獲授權的專家以人手方式，像真正的攻擊者一樣嘗試串連各個弱點。在任何人開始之前，必須先有一份交戰規則（rules of engagement）：

- [ ] 系統擁有者的書面許可，雙方都有指定聯絡人。
- [ ] 範圍：哪些主機、API 和帳戶在範圍內，以及明確排除的項目（支付服務供應商、生產數據、阻斷服務）。
- [ ] 時間窗口，以及如何立即停止測試。
- [ ] 為測試建立的測試帳戶（例如一位會員和一位訪客），測試後移除。
- [ ] 發現如何報告、評級和重新測試。

永遠不要把這些工具指向任何你沒有書面許可測試的系統。

### 可用性測試

**測試對象：** 真實顧客能否輕鬆、無誤地完成結帳。

**案例如何推導：** 來自最重要和風險最高的用戶任務。每輪約五位參與者就能找出大部分嚴重問題；做一輪、修正、再做一輪。主持人請參與者邊做邊說出想法（think aloud），而且不提供協助。

| 任務 | 給參與者的情境 | 成功條件 | 量度 |
| --- | --- | --- | --- |
| T1 | 「用你的會員帳戶買兩件 450 元的貨品。」 | 訂單已付款，總額 810 | 完成率、任務時間、錯誤 |
| T2 | 「你有一張迎新優惠碼。在一張小額訂單上使用它。」 | 優惠碼已套用，總額顯示減 50 | 完成率、他們找到優惠碼欄位嗎？ |
| T3 | 「你付款後改變主意了。取消訂單。」 | 訂單已取消 | 完成率、錯誤點擊次數 |
| T4 | 「付款前，運費是多少？」 | 說出正確金額 | 答案是否正確、找到答案的時間 |

每節結束後，每位參與者填寫 System Usability Scale（十條陳述，換算成 0 至 100 分；常被引用的平均分約為 68）。這個設計的合格準則：每個任務五位參與者中至少四位完成，而且沒有參與者對最終收費金額感到困惑。

### 無障礙測試

**測試對象：** 結帳流程能以鍵盤、螢幕閱讀器、放大功能使用，也能讓低視力或手部活動能力有限的人使用，以 WCAG 2.2 AA 級為量度標準。

**案例如何推導：** 分兩半。自動化規則能捉到一部分問題（缺少標籤、對比度不足、無效的 ARIA）。其餘部分需要人，以成功準則作指引。

自動化的一半使用 Playwright 和 `Deque.AxeCore.Playwright` 套件中的 axe 引擎，只限於 WCAG A 和 AA 的規則標籤：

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

專案可以建置，在沒有 `ORDERING_WEB_URL` 時，測試會報告為略過。它還需要先安裝一次 Playwright 瀏覽器（`pwsh bin/Debug/net10.0/playwright.ps1 install chromium`）。

人手的一半是在結帳頁面執行的一份檢查清單，特別留意 WCAG 2.2 新增的準則：

| 檢查 | 成功準則 | 如何在結帳頁測試 |
| --- | --- | --- |
| 只用鍵盤 | 2.1.1 Keyboard | 只用 Tab、Shift+Tab、Enter 和 Space 完成 T1 |
| 可見焦點 | 2.4.7 Focus Visible | 每個取得焦點的控制項都顯示清晰的指示 |
| 焦點不被遮蓋 | 2.4.11 Focus Not Obscured (Minimum)，2.2 新增 | 置頂的「Pay」列永遠不會遮蓋取得焦點的欄位 |
| 目標尺寸 | 2.5.8 Target Size (Minimum)，2.2 新增 | 數量加減按鈕至少 24 x 24 CSS 像素，或彼此保持間距 |
| 不用重複輸入 | 3.3.7 Redundant Entry，2.2 新增 | 同一次結帳中不會兩次要求輸入送貨地址 |
| 登入不用解謎 | 3.3.8 Accessible Authentication (Minimum)，2.2 新增 | 登入允許貼上和使用密碼管理器 |
| 螢幕閱讀器 | 4.1.2 Name, Role, Value | 使用 NVDA 或 VoiceOver 時，每個欄位都讀出其標籤，總額改變後會被讀出 |
| 放大與重排 | 1.4.10 Reflow | 在 400% 放大（320 CSS 像素寬）下，不需要橫向捲動 |

## 手動、自動化與混合測試

| 方式 | 擅長 | 不擅長 | 本頁用於 |
| --- | --- | --- | --- |
| 手動 | 判斷力、察覺意料之外的事、可用性、任何新東西 | 重複、速度、一致性 | 審查、探索式 session、可用性、人手 WCAG 檢查、滲透測試 |
| 自動化 | 快速、可重複、每次 commit 都執行、大量案例 | 只檢查被吩咐要檢查的東西、維護成本 | 所有 xUnit 測試、analyzers、NuGet audit、k6、axe |
| 混合 | 兩者兼得：機器負責回歸，人負責發現 | 需要刻意分工，否則兩邊都會被忽略 | 整個設計：人手 session 的發現變成自動化測試 |

我的經驗法則：每次改動都必須檢查、而且有清晰預期結果的，就自動化；需要判斷力或仍在探索中的，就交給人。探索式 session 中的並行假設，就是混合循環的縮影：由人發現風險，下一步是一個在每次建置中證實或推翻它的自動化測試。

### 設計的方法：評分決定甚麼要自動化

**測試對象：** 測試方式本身：每項候選檢查應該由機器還是由人執行？

**案例如何推導：** 每項候選檢查按四個問題各評 0 至 2 分，再把分數相加。它需要經常執行嗎（每次 commit 都要執行是 2）？預期結果是否精確（一個數字或狀態碼是 2）？人手做是否既慢又昂貴？能否不靠人判斷（需要大量判斷是 0）？總分 6 或以上就自動化，3 或以下就保留人手，4 或 5 就是混合：先人手做，預期結果確定後再自動化。

| 候選檢查 | 經常執行 | 結果精確 | 人手成本高 | 不需判斷 | 分數 | 方式 |
| --- | --- | --- | --- | --- | --- | --- |
| 決策表定價，9 個案例 | 2 | 2 | 2 | 2 | 8 | 自動化（xUnit） |
| 狀態表，31 個案例 | 2 | 2 | 2 | 2 | 8 | 自動化（xUnit） |
| 結帳頁的對比度和標籤 | 2 | 2 | 1 | 2 | 7 | 自動化（axe） |
| 每秒 50 次結帳的負載 | 1 | 2 | 2 | 1 | 6 | 自動化（k6，每晚） |
| 並行付款 | 1 | 1 | 2 | 1 | 5 | 混合：先人手探索，預期行為協定後再自動化 |
| 只用鍵盤結帳 | 1 | 1 | 1 | 0 | 3 | 手動（WCAG 檢查清單） |
| 以小寫輸入優惠碼 | 1 | 0 | 0 | 1 | 2 | 產品負責人決定前保持手動（D5） |
| Think-aloud 可用性任務 | 0 | 0 | 1 | 0 | 1 | 手動 |

**產出物：** 這個表格，與測試計劃放在一起，每當事實改變就重新評分。優惠碼大小寫規則一旦決定，它的「結果精確」就變成 2，總分達到 4，於是轉為混合：一個針對已決定行為的自動化測試，加上探索式 charter。

## 黑盒、白盒與灰盒測試

| | 黑盒 | 白盒 | 灰盒 |
| --- | --- | --- | --- |
| 對內部的了解 | 沒有，只有規格 | 完整原始碼 | 部分：設計、狀態模型、資料佈局 |
| 案例推導自 | 需求和規則 | 程式碼結構 | 內部知識，從外部執行 |
| 典型技術 | EP、BVA、決策表、狀態轉換、使用案例 | 語句、判定、條件、MC/DC | 基於狀態的 API 測試、針對性的安全測試 |
| 能找出遺漏的功能？ | 能 | 不能 | 部分能 |
| 本頁 | `DiscountDecisionTableTests`、使用案例測試 | `DiscountPolicyMcdcTests` 等 | `OrderLifecycleGreyBoxTests` |

### 設計的方法：從狀態表推導灰盒測試

**測試對象：** 透過公開 API 執行、從狀態表挑選出來的成對動作。這不是 1-switch 覆蓋：G1 和 G2 探測的是無效的第二個動作，而 Ship 和 Deliver 沒有端點，所以涉及它們的配對根本無法透過 API 到達。

**案例如何推導：** 測試人員知道狀態表（內部知識），但只透過 HTTP 驅動系統，並挑選最可能在 API 層被錯誤處理的動作配對：對已取消的訂單採取行動，以及在付款後取消。

| 案例 | 第一個動作 | 第二個動作 | 第二個動作前的狀態 | 預期 |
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

這些測試檢查純黑盒測試人員可能永遠不會嘗試、而純單元測試又看不見的東西：`Transition` 中由 `DomainException` 到 HTTP 409 的對應。

## 選擇合適的技術

沒有任何單一技術足夠，也沒有專案負擔得起在每處都使用所有技術。我按風險的樣貌來挑選：

| 情況 | 技術 | 在本範例中 |
| --- | --- | --- |
| 需求是新的、不清晰或有爭議 | 走查、審查規則 | 規則表走查找出優惠碼大於訂單的缺口 |
| 程式碼即將合併 | 同儕審查、建置中的靜態分析 | `DiscountPolicy` 的 pull request、analyzers 以警告形式出現 |
| 發佈前的關鍵金錢或存取控制程式碼 | 用檢查清單做正式檢查 | 檢查記錄 D1 至 D5 |
| 有範圍或類別的輸入 | 等價類劃分加邊界值 | 數量 1 至 999、500 HKD 門檻 |
| 幾個條件組合成一個結果 | 決策表 | 會員、優惠碼、小計 |
| 行為取決於之前發生過的事 | 狀態轉換 | 訂單生命週期，30 個格子 |
| 一個用戶目標跨越多個步驟 | 使用案例測試 | 下單並付款，附 A1 至 A4 及 E1 |
| 關鍵邏輯中的複合條件 | MC/DC | 免運費條件 |
| 需要知道測試從未觸及甚麼 | 語句和分支覆蓋，作為指引 | 覆蓋率報告，按方法閱讀 |
| 規格單薄或功能是新的 | 帶 charter 的探索式 session | 優惠碼與會員 charter |
| 你知道類似系統如何失敗 | 用錯誤清單做錯誤推測 | 格式錯誤的 JSON、溢位、錯誤型別 |
| 知道內部，但測試必須留在外部 | 灰盒 | 由狀態表驅動的 API 測試 |
| 剛修正了一個 bug | 回歸測試，然後按範圍挑選 | 帶 trait 的捨入測試 |
| 已知預期高峰 | 帶 thresholds 的負載測試 | 每秒 50 次結帳，10 分鐘 |
| 不知道極限在哪裏 | 壓力測試 | 提升至每秒 400 次 |
| 服務會連續運行多日 | 浸泡測試 | 每秒 30 次持續 4 小時，觀察記憶體 |
| 處理金錢、身份或個人資料 | 安全測試、稽核，然後滲透測試 | OWASP API Top 10 案例、NuGet audit |
| 真人會使用這個畫面 | 可用性和無障礙測試 | Think-aloud 任務、axe 加 WCAG 2.2 人手檢查 |
| 時間緊迫 | 在以上所有技術中按風險挑選 | 先做定價和生命週期，缺陷都聚集在那裏 |

## 常見陷阱

- **把覆蓋率當成目標。** 100% 分支覆蓋率讓優惠碼 mutant 存活下來。用覆蓋率找出未測試的程式碼，永遠不要用它來證明程式碼已經測試過。
- **相信跨工具的同一個覆蓋率數字。** 對同一個單一測試，coverlet 報告 50%，Microsoft Code Coverage 報告 75%。為品質關卡固定使用一個工具。
- **在同一個案例中組合多個無效值。** 數量為 0 再加一個未知 SKU，只要其中一個檢查有效就會通過。每個案例只放一個無效輸入。
- **只測試有效轉換。** 大部分狀態 bug 是被錯誤允許的無效動作。那 24 個無效格子比 6 個有效格子更重要。
- **邊界測試沒有使用業務步長。** 金額的步長是一仙；測試 499 和 501 會漏掉 500.00 的邊界 bug。
- **只做黑盒，或只做白盒。** 白盒看不見遺漏的需求；黑盒看不見死碼或無法到達的程式碼。兩者都要用。
- **沒有 charter 或筆記的探索式測試。** 它會變成「四處亂按」，沒有人說得出覆蓋了甚麼。設定時限，並寫 session 記錄表。
- **只用封閉模型做負載測試。** 固定數量的虛擬用戶在伺服器變慢時也會變慢，問題因此被掩蓋。面向用戶的流量要用 arrival-rate 執行器。
- **安全測試預期他人資料回傳 403。** 403 確認了物件存在。要預期 404，就像 `OrderStore.Find` 的做法。
- **只依賴自動化無障礙掃描。** 規則引擎只涵蓋 WCAG 的一部分。鍵盤和螢幕閱讀器檢查仍然要人手做。
- **系統測試連不上系統。** Proxy、防火牆或錯誤的 base URL 會令每個測試都因為與程式碼無關的原因失敗。怪責應用程式之前，先讀清楚失敗訊息。

## 檢查清單

- [ ] 在寫程式碼之前，已和產品負責人走查規則，並記錄缺口。
- [ ] 關鍵的金錢和存取控制程式碼已對照書面檢查清單做正式檢查。
- [ ] 已開啟 nullable reference types 和建議的 analyzers；警告會令 CI 失敗。
- [ ] NuGet audit 在 restore 時執行，已知漏洞會令 CI 失敗。
- [ ] 每個輸入範圍都有分區測試和三值邊界測試，以業務單位為步長。
- [ ] 每個業務規則組合都有決策表，每條規則都有測試。
- [ ] 每個有狀態的實體都有狀態表；有效和無效格子都有測試。
- [ ] 每個用戶目標都有使用案例，主要、替代和例外流程都有測試。
- [ ] 關鍵程式碼中的複合條件有 MC/DC 案例，並寫下獨立性配對。
- [ ] 覆蓋率按方法閱讀，用來找出缺口，而不是當成目標。
- [ ] 有一份錯誤清單，格式錯誤的輸入永遠不會產生 500。
- [ ] 探索式 session 有 charter、session 記錄表和匯報；發現會變成測試。
- [ ] 整合測試在記憶體中執行真實 host；系統 smoke 測試針對每次部署執行。
- [ ] 驗收準則是與業務協定並已自動化的具體例子。
- [ ] 每個修正了的 bug 都有回歸測試。
- [ ] 負載、壓力和浸泡 profile 都已存在，而且 thresholds 預先協定。
- [ ] 安全測試涵蓋驗證、物件層級授權和 mass assignment；滲透測試有書面交戰規則。
- [ ] 在關鍵旅程上，以約五位參與者進行多輪可用性測試。
- [ ] 無障礙以 axe 自動檢查，並對照 WCAG 2.2 AA 人手檢查。

## 參考資料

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
