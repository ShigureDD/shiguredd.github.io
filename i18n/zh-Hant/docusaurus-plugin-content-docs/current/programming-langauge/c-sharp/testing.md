---
sidebar_position: 5
description: 在 Microsoft.Testing.Platform 上以 xUnit v3 測試現代 C#，涵蓋 fact 與 theory、async 測試、NSubstitute 與 Moq、assertion libraries、FakeTimeProvider、WebApplicationFactory、Testcontainers 及程式碼覆蓋率。
author: ShigureDD
tags:
  - C#
  - .NET
keywords:
  - c# unit testing
  - xunit v3
  - microsoft.testing.platform
  - dotnet test .net 10
  - nsubstitute moq
  - fluentassertions license
  - faketimeprovider
  - webapplicationfactory
  - testcontainers
  - code coverage
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# 測試 C#

一套好的測試讓你可以放心修改程式碼。在 .NET 中，這通常代表大量快速的**單元測試**覆蓋純邏輯和服務（依賴以 fake 取代），較少量的**整合測試**執行真實的 ASP.NET Core pipeline 或真實資料庫，再加上少數端對端檢查。

本頁在 .NET 10 SDK 上使用 xUnit.net v3 配合 Microsoft.Testing.Platform（MTP）。除非程式碼另有標示，以下範例 solution 中的所有內容都已在 SDK 10.0.403 上建置及執行。本頁用到的語言功能（records、primary constructors、collection expressions）見 [現代 C#](/docs/programming-langauge/c-sharp/modern-csharp)。測試所遵循的 async 規則見 [Async 與 await](/docs/programming-langauge/c-sharp/async-await)。

已於 2026 年 12 月對照官方文件核實。

## 選擇框架

| 框架 | 目前版本線（2026 年 12 月） | 備註 |
| --- | --- | --- |
| xUnit.net v3 | `xunit.v3` 4.0.x | 本頁採用。測試專案是可執行檔；原生支援 MTP；v2 已進入維護模式 |
| MSTest | MSTest 4.x | Microsoft 的框架；`MSTest.Sdk` 預設使用 MTP |
| NUnit | NUnit 4.x | 歷史悠久；attribute 模型豐富 |

三者都可以配合 `dotnet test`、Visual Studio、VS Code（C# Dev Kit）和 Rider 使用。每個 repository 選定一個並保持一致。

xUnit.net v3 4.0 於 2026 年 8 月發佈。它為測試專案加入了 Native AOT 支援，並停止支援 MTP v1 和 Mono。MTP v2 現已成為預設。

## Solution 結構

```text
Billing/
  global.json                       # opts dotnet test into MTP mode
  Billing.slnx
  src/
    Billing/                        # class library under test
    Billing.Api/                    # minimal API
  tests/
    Billing.Tests/                  # unit and in-memory integration tests
    Billing.IntegrationTests/       # tests that need Docker (Testcontainers)
```

```powershell
dotnet new sln -n Billing --format slnx
dotnet new classlib -o src/Billing
dotnet new web -o src/Billing.Api
dotnet new install xunit.v3.templates
dotnet new xunit3 -o tests/Billing.Tests
dotnet sln add src/Billing src/Billing.Api tests/Billing.Tests
dotnet add tests/Billing.Tests reference src/Billing src/Billing.Api
```

加入本頁用到的套件後，測試專案檔如下所示。`xunit3` 範本亦會為 .NET 10 SDK 寫入 `global.json`；在 .NET 8 或 9 SDK 上，它改為在專案中設定 `TestingPlatformDotnetTestSupport`。

```xml title="tests/Billing.Tests/Billing.Tests.csproj"
<Project Sdk="Microsoft.NET.Sdk">

  <PropertyGroup>
    <TargetFramework>net10.0</TargetFramework>
    <OutputType>Exe</OutputType>
    <Nullable>enable</Nullable>
    <ImplicitUsings>enable</ImplicitUsings>
    <TreatWarningsAsErrors>true</TreatWarningsAsErrors>
    <IsPackable>false</IsPackable>
  </PropertyGroup>

  <ItemGroup>
    <Using Include="Xunit" />
  </ItemGroup>

  <ItemGroup>
    <PackageReference Include="xunit.v3.mtp-v2" Version="4.0.4" />
    <PackageReference Include="NSubstitute" Version="6.2.0" />
    <PackageReference Include="Microsoft.Extensions.TimeProvider.Testing" Version="10.11.1" />
    <PackageReference Include="Microsoft.AspNetCore.Mvc.Testing" Version="10.0.16" />
    <PackageReference Include="Microsoft.Testing.Extensions.CodeCoverage" Version="18.12.0" />
  </ItemGroup>

  <ItemGroup>
    <ProjectReference Include="..\..\src\Billing\Billing.csproj" />
    <ProjectReference Include="..\..\src\Billing.Api\Billing.Api.csproj" />
  </ItemGroup>

</Project>
```

備註：

- `OutputType` 是 `Exe`。xUnit v3 測試專案是獨立程式，所以在專案內執行 `dotnet run` 也會執行其中的測試。
- `xunit.v3` 使用預設的 MTP 版本（4.x 中為 v2）。`xunit.v3.mtp-v2` 明確固定使用 MTP v2，`xunit.v3.mtp-off` 則關閉 MTP。
- `TreatWarningsAsErrors` 令 xUnit analyzers 強制執行良好習慣（見 [Analyzers 能抓出真正的錯誤](#analyzers-catch-real-mistakes)）。

## .NET 10 中的 MTP 與 VSTest

`dotnet test` 可以驅動兩個不同的測試平台：

| | VSTest | Microsoft.Testing.Platform (MTP) |
| --- | --- | --- |
| 是甚麼 | 原有的平台；測試在 `vstest.console` 和 adapters 內執行 | 內建於測試專案本身的輕量平台 |
| 測試專案 | 由 host 載入的 library | 可以直接執行的可執行檔 |
| .NET 10 SDK 上的 `dotnet test` | 預設模式 | 透過 `global.json` 啟用 |
| 額外選項 | 經由 `--` 和 run settings 傳入 | 直接傳入，例如 `dotnet test --coverage` |
| xUnit v3 配合 MTP v2 | 在 .NET 10 SDK 上不支援 | 支援 |

在 repository 根目錄的 `global.json` 中加入以下內容以啟用：

```json title="global.json"
{
  "test": {
    "runner": "Microsoft.Testing.Platform"
  }
}
```

然後照常執行測試。在 MTP 模式下，框架選項無需 `--` 分隔符即可傳入：

```powershell
dotnet test                                                    # every test project in the solution
dotnet test --project tests/Billing.Tests --filter-class Billing.Tests.DiscountTests
dotnet test --coverage --coverage-output-format cobertura      # needs the CodeCoverage extension
```

如果你看到「Testing with VSTest target is no longer supported by Microsoft.Testing.Platform on .NET 10 SDK and later」，代表缺少了 `global.json` 的啟用設定。

## 受測程式碼

範例 library 包含一個純函式、一個帶依賴的服務，以及位於持久化邊界的一個介面。時間來自 `TimeProvider`，所以測試可以控制它。

```csharp title="src/Billing/Subscriptions.cs"
namespace Billing;

/// <summary>A customer's subscription.</summary>
/// <param name="Id">Subscription identifier.</param>
/// <param name="Plan">Plan name, for example "pro".</param>
/// <param name="ExpiresAt">When the paid period ends.</param>
public sealed record Subscription(Guid Id, string Plan, DateTimeOffset ExpiresAt);

/// <summary>Persistence boundary, mocked in unit tests.</summary>
public interface ISubscriptionRepository
{
    /// <summary>Finds a subscription, or returns null when it does not exist.</summary>
    Task<Subscription?> FindAsync(Guid id, CancellationToken ct);

    /// <summary>Saves a subscription.</summary>
    Task SaveAsync(Subscription subscription, CancellationToken ct);
}

/// <summary>Renews subscriptions; time comes from <see cref="TimeProvider"/> so tests can control it.</summary>
public sealed class SubscriptionService(ISubscriptionRepository repository, TimeProvider time)
{
    /// <summary>Extends a subscription by 30 days from now, or from its current expiry if still active.</summary>
    /// <exception cref="KeyNotFoundException">The subscription does not exist.</exception>
    public async Task<Subscription> RenewAsync(Guid id, CancellationToken ct = default)
    {
        Subscription current = await repository.FindAsync(id, ct)
            ?? throw new KeyNotFoundException($"Subscription {id} not found");

        DateTimeOffset now = time.GetUtcNow();
        DateTimeOffset start = current.ExpiresAt > now ? current.ExpiresAt : now;
        Subscription renewed = current with { ExpiresAt = start.AddDays(30) };

        await repository.SaveAsync(renewed, ct);
        return renewed;
    }
}

/// <summary>Pure pricing rules, ideal for table-driven tests.</summary>
public static class Discount
{
    /// <summary>Returns the discounted price for a plan and number of seats.</summary>
    public static decimal Apply(decimal unitPrice, int seats) => seats switch
    {
        <= 0 => throw new ArgumentOutOfRangeException(nameof(seats), "Seats must be positive."),
        < 10 => unitPrice * seats,
        < 50 => unitPrice * seats * 0.9m,
        _ => unitPrice * seats * 0.8m,
    };
}
```

## Fact 與 theory

- `[Fact]` 是沒有參數的測試。
- `[Theory]` 會對每一行資料各執行一次同一個測試。資料行來自 `[InlineData]`（常數）、`[MemberData]`（靜態屬性或方法）或 `[ClassData]`。
- `TheoryData<...>` 提供型別安全的資料行。應優先使用它，而不是 `IEnumerable<object[]>`。

```csharp title="tests/Billing.Tests/DiscountTests.cs"
namespace Billing.Tests;

public class DiscountTests
{
    [Fact]
    public void Apply_ZeroSeats_Throws()
    {
        var ex = Assert.Throws<ArgumentOutOfRangeException>(() => Discount.Apply(10m, 0));
        Assert.Equal("seats", ex.ParamName);
    }

    [Theory]
    [InlineData(1, 10)]
    [InlineData(9, 90)]
    [InlineData(10, 90)]   // 10 % off from 10 seats
    [InlineData(50, 400)]  // 20 % off from 50 seats
    public void Apply_SeatTiers_ReturnsDiscountedTotal(int seats, decimal expected)
    {
        decimal total = Discount.Apply(unitPrice: 10m, seats);

        Assert.Equal(expected, total);
    }

    public static TheoryData<decimal, int, decimal> LargeOrders => new()
    {
        { 12.5m, 100, 1000m },
        { 99m, 49, 4365.9m },
    };

    [Theory]
    [MemberData(nameof(LargeOrders))]
    public void Apply_LargeOrders_UsesTierPrice(decimal unitPrice, int seats, decimal expected) =>
        Assert.Equal(expected, Discount.Apply(unitPrice, seats));
}
```

這些 theory 資料行測試的是邊界（9 和 10、49 和 50），也就是差一錯誤藏身之處。Attribute 引數必須是常數，所以 `[InlineData]` 中的 `decimal` 值要寫成 `int` 或 `double`，再由 xUnit 轉換。需要精確的 `decimal` 值（例如 `4365.9m`）時，使用 `TheoryData`。

## Async 測試與測試的 cancellation token

測試方法可以返回 `Task` 或 `ValueTask`。切勿使用 `async void`，也切勿用 `.Result` 阻塞等待。xUnit v3 提供 `TestContext.Current.CancellationToken`，在測試逾時或整個執行被中止時會被取消。把它傳給每個 async 呼叫。

如需每個測試各自的 async 設定和清理，實作 `IAsyncLifetime`。在 v3 中，它的方法返回 `ValueTask`：`ValueTask InitializeAsync()` 和 `ValueTask DisposeAsync()`。同步設定則用建構函式和 `Dispose` 處理。

## 用 NSubstitute 進行 mocking

只 mock 你擁有、而且跨越邊界的東西（repositories、HTTP clients、message buses）。不要 mock 受測類別本身或簡單的 value objects。

```csharp title="tests/Billing.Tests/SubscriptionServiceTests.cs"
using Microsoft.Extensions.Time.Testing;
using NSubstitute;

namespace Billing.Tests;

public class SubscriptionServiceTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 19, 9, 0, 0, TimeSpan.Zero);

    private readonly ISubscriptionRepository _repository = Substitute.For<ISubscriptionRepository>();
    private readonly FakeTimeProvider _time = new(Now);
    private readonly SubscriptionService _sut;

    public SubscriptionServiceTests() => _sut = new SubscriptionService(_repository, _time);

    [Fact]
    public async Task RenewAsync_ExpiredSubscription_ExtendsFromNow()
    {
        // Arrange
        var expired = new Subscription(Guid.NewGuid(), "pro", Now.AddDays(-3));
        _repository.FindAsync(expired.Id, Arg.Any<CancellationToken>()).Returns(expired);

        // Act
        Subscription renewed = await _sut.RenewAsync(expired.Id, TestContext.Current.CancellationToken);

        // Assert
        Assert.Equal(Now.AddDays(30), renewed.ExpiresAt);
        await _repository.Received(1).SaveAsync(renewed, Arg.Any<CancellationToken>());
    }

    [Fact]
    public async Task RenewAsync_ActiveSubscription_ExtendsFromCurrentExpiry()
    {
        var active = new Subscription(Guid.NewGuid(), "pro", Now.AddDays(10));
        _repository.FindAsync(active.Id, Arg.Any<CancellationToken>()).Returns(active);

        Subscription renewed = await _sut.RenewAsync(active.Id, TestContext.Current.CancellationToken);

        Assert.Equal(Now.AddDays(40), renewed.ExpiresAt);
    }

    [Fact]
    public async Task RenewAsync_UnknownId_ThrowsAndDoesNotSave()
    {
        _repository.FindAsync(Arg.Any<Guid>(), Arg.Any<CancellationToken>()).Returns((Subscription?)null);

        await Assert.ThrowsAsync<KeyNotFoundException>(
            () => _sut.RenewAsync(Guid.NewGuid(), TestContext.Current.CancellationToken));

        await _repository.DidNotReceive().SaveAsync(Arg.Any<Subscription>(), Arg.Any<CancellationToken>());
    }

    [Fact]
    public async Task Delay_CompletesOnlyWhenFakeTimeAdvances()
    {
        Task delay = Task.Delay(TimeSpan.FromMinutes(5), _time, TestContext.Current.CancellationToken);
        Assert.False(delay.IsCompleted);

        _time.Advance(TimeSpan.FromMinutes(5));

        await delay; // completes immediately, no real waiting
    }
}
```

xUnit 會為**每個測試建立一個新的測試類別實例**，所以上面的欄位每次都是全新的，測試之間不會互相洩漏狀態。

## 用 Moq 進行 mocking

Moq 是另一個廣泛使用的 library。以下是用 Moq 寫的同一個測試（這段程式碼以獨立專案配合 Moq 4.21.0 編譯及執行）：

```csharp
var expired = new Subscription(Guid.NewGuid(), "pro", Now.AddDays(-3));
var repository = new Mock<ISubscriptionRepository>();
repository.Setup(r => r.FindAsync(expired.Id, It.IsAny<CancellationToken>())).ReturnsAsync(expired);
var sut = new SubscriptionService(repository.Object, new FakeTimeProvider(Now));

Subscription renewed = await sut.RenewAsync(expired.Id, TestContext.Current.CancellationToken);

Assert.Equal(Now.AddDays(30), renewed.ExpiresAt);
repository.Verify(r => r.SaveAsync(renewed, It.IsAny<CancellationToken>()), Times.Once());
```

| | NSubstitute | Moq |
| --- | --- | --- |
| 最新穩定版（2026 年 12 月） | 6.2.0 | 4.21.0 |
| 風格 | 直接在 substitute 上呼叫成員：`sub.FindAsync(id, ...).Returns(x)` | Expression trees：`mock.Setup(m => m.FindAsync(...)).ReturnsAsync(x)` |
| 注入的物件 | Substitute 本身 | `mock.Object` |
| 驗證 | `await sub.Received(1).SaveAsync(...)` | `mock.Verify(m => m.SaveAsync(...), Times.Once())` |
| Strict mocks | 不支援（設計如此） | `MockBehavior.Strict` |

關於歷史的備註：Moq 4.20.0（2023 年 8 月）包含了 SponsorLink，這是一個在建置期間執行的贊助檢查，會讀取開發者 git 電郵地址的雜湊值。社群提出私隱疑慮後，它在 4.20.2 中被移除。當時有些團隊轉用 NSubstitute 或 FakeItEasy；目前的 Moq 版本已不包含它。兩個 library 都有人維護，所以按 API 風格選擇即可。

## Assertions

| Library | 授權 | 備註 |
| --- | --- | --- |
| xUnit 內建 `Assert` | Apache 2.0 | `Assert.Equal`、`Assert.Throws`、`Assert.Equivalent`（結構比較）、`Assert.Multiple`。足以應付大部分測試 |
| FluentAssertions 8.x | 商業用途需商業授權（Xceed）；開源及非商業用途免費 | `result.Should().Be(...)`。7.x 版本保持開源（Apache 2.0）並持續獲得修正 |
| AwesomeAssertions | Apache 2.0 | FluentAssertions 的社群分支，API 幾乎相同（`Should()`） |
| Shouldly | BSD-3-Clause | `result.ShouldBe(...)`；失敗訊息會包含原始碼表達式。4.3.0 為穩定版；5.0 仍在預覽 |

如果你的公司在商業程式碼中使用 FluentAssertions 8 或以後版本，就需要授權。否則，可以留在 7.x、轉用 AwesomeAssertions（通常只需更換套件和 namespace）、改用 Shouldly，或使用內建的 `Assert`。

## 用 FakeTimeProvider 控制時間

`FakeTimeProvider`（套件 `Microsoft.Extensions.TimeProvider.Testing`）是一個 `TimeProvider`，它的時鐘只會在你指示時才移動：

- `new FakeTimeProvider(start)` 把「現在」固定在一個已知時刻，令日期邏輯變得確定。
- `Advance(TimeSpan)` 把時間向前推進，並觸發所有到期的計時器和 `Task.Delay(..., timeProvider, ...)` 呼叫。
- `SetUtcNow(...)` 直接跳到指定時刻。

上面的 `Delay_CompletesOnlyWhenFakeTimeAdvances` 測試展示了一個即時完成的五分鐘延遲。正式程式碼必須把 `TimeProvider` 當作依賴（在 DI 中註冊 `TimeProvider.System`），而不是讀取 `DateTime.UtcNow`。

## 用 WebApplicationFactory 進行整合測試

`WebApplicationFactory<TEntryPoint>`（套件 `Microsoft.AspNetCore.Mvc.Testing`）會在記憶體中啟動真實的 ASP.NET Core 應用程式，包括完整的 middleware pipeline、routing、model binding 和 DI。請求經由記憶體內的 `HttpClient` 發出，不使用真實的網絡埠。

```csharp title="src/Billing.Api/Program.cs"
using Billing;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddSingleton(TimeProvider.System);

var app = builder.Build();

app.MapGet("/health", () => Results.Ok(new { status = "ok" }));
app.MapGet("/price", (decimal unitPrice, int seats) =>
    seats > 0 ? Results.Ok(new { total = Discount.Apply(unitPrice, seats) }) : Results.BadRequest());

app.Run();

/// <summary>Exposed so WebApplicationFactory can reference the entry point.</summary>
public partial class Program;
```

```csharp title="tests/Billing.Tests/PriceApiTests.cs"
using System.Net;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Mvc.Testing;

namespace Billing.Tests;

public class PriceApiTests(WebApplicationFactory<Program> factory)
    : IClassFixture<WebApplicationFactory<Program>>
{
    private sealed record PriceResponse(decimal Total);

    [Fact]
    public async Task GetPrice_TwentySeats_ReturnsDiscountedTotal()
    {
        HttpClient client = factory.CreateClient();

        var body = await client.GetFromJsonAsync<PriceResponse>(
            "/price?unitPrice=10&seats=20", TestContext.Current.CancellationToken);

        Assert.Equal(180m, body?.Total);
    }

    [Fact]
    public async Task GetPrice_ZeroSeats_ReturnsBadRequest()
    {
        HttpClient client = factory.CreateClient();

        HttpResponseMessage response = await client.GetAsync(
            "/price?unitPrice=10&seats=0", TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }
}
```

- `IClassFixture<T>` 每個測試類別只建立一次 factory，並在該類別的測試之間共用，所以應用程式只啟動一次，而不是每個測試啟動一次。
- 如要替換服務（例如 fake 支付閘道或 `FakeTimeProvider`），繼承 `WebApplicationFactory<Program>` 並覆寫 `ConfigureWebHost`，在其中呼叫 `builder.ConfigureTestServices(...)`。

## 用 Testcontainers 使用真實依賴

記憶體內的 fake 無法告訴你 SQL、migrations 或 JSON 欄位是否真的能運作。Testcontainers 會在測試期間於 Docker 中啟動一個真實資料庫，之後再把它移除。

```xml
<PackageReference Include="Testcontainers.PostgreSql" Version="4.17.0" />
<PackageReference Include="Npgsql" Version="10.0.4" />
```

```csharp title="tests/Billing.IntegrationTests/PostgresTests.cs"
using Npgsql;
using Testcontainers.PostgreSql;

namespace Billing.IntegrationTests;

public sealed class PostgresFixture : IAsyncLifetime
{
    private readonly PostgreSqlContainer _container =
        new PostgreSqlBuilder("postgres:17-alpine").Build();

    public string ConnectionString => _container.GetConnectionString();

    public async ValueTask InitializeAsync() => await _container.StartAsync();

    public async ValueTask DisposeAsync() => await _container.DisposeAsync();
}

public class PostgresTests(PostgresFixture db) : IClassFixture<PostgresFixture>
{
    [Fact]
    public async Task Database_AnswersSelectOne()
    {
        CancellationToken ct = TestContext.Current.CancellationToken;
        await using var connection = new NpgsqlConnection(db.ConnectionString);
        await connection.OpenAsync(ct);

        await using var command = new NpgsqlCommand("SELECT 1", connection);
        object? result = await command.ExecuteScalarAsync(ct);

        Assert.Equal(1, result);
    }
}
```

這個專案在 SDK 10.0.403 上編譯時沒有任何警告。由於它需要一個正在運行的 Docker daemon，本頁並未執行它。提示：

- 固定 image tag（`postgres:17-alpine`），與正式環境所用的版本一致。
- 每個測試類別（`IClassFixture`）或每個 assembly（xUnit v3 中的 `[assembly: AssemblyFixture(typeof(PostgresFixture))]`）共用一個容器，以保持測試套件快速。
- 把基於 Docker 的測試放在獨立專案中，讓快速的單元測試可以在任何地方執行。

## 程式碼覆蓋率

在 MTP 模式下，加入 `Microsoft.Testing.Extensions.CodeCoverage` 套件（上面的專案已經包含），然後執行：

```powershell
dotnet test --coverage --coverage-output-format cobertura --coverage-output coverage.cobertura.xml
```

報告會寫入測試專案的 `TestResults` 資料夾，執行結果會在「In process file artifacts produced」之下列出它。大部分 CI 系統都能讀取 Cobertura XML，而 ReportGenerator 工具可以把它轉為 HTML。

| 執行模式 | 覆蓋率套件 | 指令 |
| --- | --- | --- |
| MTP（以 `global.json` 啟用） | `Microsoft.Testing.Extensions.CodeCoverage` | `dotnet test --coverage` |
| MTP | `coverlet.MTP` | `dotnet test --coverlet` |
| VSTest | `coverlet.collector` | `dotnet test --collect "XPlat Code Coverage"` |

用覆蓋率找出未被測試的程式碼路徑，而不是把它當作目標。由甚麼都沒有斷言的測試堆砌出來的高百分比，比由有意義的測試組成的較低百分比更差。

## 命名與結構

- 測試命名為 `Method_Scenario_ExpectedResult`，例如 `RenewAsync_UnknownId_ThrowsAndDoesNotSave`。失敗報告應該不用打開程式碼也能自我說明。
- 使用 **Arrange、Act、Assert**：先準備，執行一個動作，然後驗證。用空行或註解分隔三個部分。
- 每個測試只測試一種行為。描述同一個結果時，多個 assert 也沒問題。
- 透過公開 API 測試行為，而不是測試私有方法或實作細節。
- 保持測試確定性：不用 `DateTime.Now`、不用 `Thread.Sleep`、沒有共用的可變靜態狀態、不依賴測試次序。
- 避免在測試中寫邏輯（`if`、迴圈）；改用 theory。
- 把受測系統命名為 `_sut`（或以其型別命名），令它一目了然。

## Analyzers 能抓出真正的錯誤 {#analyzers-catch-real-mistakes}

xUnit analyzers 隨框架套件一同提供。啟用 `TreatWarningsAsErrors` 後，範例初次撰寫時以下這一行令建置失敗：

```csharp
await _repository.DidNotReceiveWithAnyArgs().SaveAsync(default!, default);
```

```text
error xUnit1051: Calls to methods which accept CancellationToken should use TestContext.Current.CancellationToken ...
```

修正方法是把意圖寫清楚：`DidNotReceive().SaveAsync(Arg.Any<Subscription>(), Arg.Any<CancellationToken>())`。其他有用的規則會標記 `async void` 測試、測試方法中的 `ConfigureAwait(false)`，以及沒有資料的 theory。

## 執行測試套件

放好 `global.json` 後，在 solution 資料夾中執行：

```powershell
dotnet test
```

真實輸出（13 個測試：`DiscountTests` 7 個、`SubscriptionServiceTests` 4 個、`PriceApiTests` 2 個）：

```text
Running tests from ...\Billing.Tests\bin\Debug\net10.0\Billing.Tests.dll (net10.0|x64)
...\Billing.Tests.dll (net10.0|x64) passed (1s 257ms)

Test run summary: Passed!
  total: 13
  failed: 0
  succeeded: 13
  skipped: 0
  duration: 1s 591ms
```

用 `dotnet test --project tests/Billing.Tests --filter-class Billing.Tests.DiscountTests` 執行單一類別（7 個測試）。由於測試專案是可執行檔，`dotnet run --project tests/Billing.Tests` 同樣可行，並會印出 xUnit in-process runner 的摘要。

## 參考資料

- [Getting started with xUnit.net v3](https://xunit.net/docs/getting-started/v3/getting-started)
- [xUnit.net v3 and Microsoft Testing Platform](https://xunit.net/docs/getting-started/v3/microsoft-testing-platform)
- [xUnit.net v3 4.0.0 release notes](https://xunit.net/releases/v3/4.0.0)
- [Testing with dotnet test](https://learn.microsoft.com/en-us/dotnet/core/testing/unit-testing-with-dotnet-test)
- [Microsoft.Testing.Platform overview](https://learn.microsoft.com/en-us/dotnet/core/testing/microsoft-testing-platform-intro)
- [Unit testing best practices for .NET](https://learn.microsoft.com/en-us/dotnet/core/testing/unit-testing-best-practices)
- [Use code coverage for unit testing](https://learn.microsoft.com/en-us/dotnet/core/testing/unit-testing-code-coverage)
- [Microsoft.Testing.Platform code coverage extension](https://learn.microsoft.com/en-us/dotnet/core/testing/microsoft-testing-platform-extensions-code-coverage)
- [`FakeTimeProvider` API reference](https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.time.testing.faketimeprovider)
- [Integration tests in ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/test/integration-tests)
- [NSubstitute](https://nsubstitute.github.io/)
- [Moq on GitHub](https://github.com/devlooped/moq)
- [Moq issue 1372: privacy issues with SponsorLink](https://github.com/devlooped/moq/issues/1372)
- [Moq 4.20.2 release notes](https://github.com/devlooped/moq/releases/tag/v4.20.2)
- [Fluent Assertions](https://fluentassertions.com/)
- [AwesomeAssertions](https://github.com/AwesomeAssertions/AwesomeAssertions)
- [Shouldly documentation](https://docs.shouldly.org/)
- [Testcontainers for .NET](https://dotnet.testcontainers.org/)
- [Testcontainers PostgreSQL module](https://dotnet.testcontainers.org/modules/postgres/)
