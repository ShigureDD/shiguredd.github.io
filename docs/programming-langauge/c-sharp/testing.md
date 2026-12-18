---
sidebar_position: 5
description: Testing modern C# with xUnit v3 on Microsoft.Testing.Platform, covering facts and theories, async tests, NSubstitute and Moq, assertion libraries, FakeTimeProvider, WebApplicationFactory, Testcontainers and code coverage.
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

# Testing C#

A good test suite lets you change code without fear. In .NET that usually means many fast **unit tests** for pure logic and services (dependencies replaced by fakes), fewer **integration tests** that run the real ASP.NET Core pipeline or a real database, and a handful of end-to-end checks.

This page uses xUnit.net v3 on Microsoft.Testing.Platform (MTP) with the .NET 10 SDK. Everything in the sample solution below was built and run on SDK 10.0.403, unless a snippet is labelled otherwise. For the language features used here (records, primary constructors, collection expressions), see [Modern C#](/docs/programming-langauge/c-sharp/modern-csharp). For the async rules the tests follow, see [Async and await](/docs/programming-langauge/c-sharp/async-await).

Checked against the official docs in December 2026.

## Choosing a framework

| Framework | Current line (December 2026) | Notes |
| --- | --- | --- |
| xUnit.net v3 | `xunit.v3` 4.0.x | Used on this page. Test projects are executables; native MTP support; v2 is in maintenance mode |
| MSTest | MSTest 4.x | Microsoft's framework; `MSTest.Sdk` uses MTP by default |
| NUnit | NUnit 4.x | Long-standing; rich attribute model |

All three work with `dotnet test`, Visual Studio, VS Code (C# Dev Kit) and Rider. Pick one per repository and stay consistent.

xUnit.net v3 4.0 shipped in August 2026. It added Native AOT support for test projects and dropped support for MTP v1 and Mono. MTP v2 is now the default.

## Solution layout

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

After you add the packages used on this page, the test project file looks like the one below. The `xunit3` template also writes the `global.json` for the .NET 10 SDK; on the .NET 8 or 9 SDK it sets `TestingPlatformDotnetTestSupport` in the project instead.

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

Notes:

- `OutputType` is `Exe`. An xUnit v3 test project is a standalone program, so `dotnet run` inside the project runs its tests too.
- `xunit.v3` uses the default MTP version (v2 in 4.x). `xunit.v3.mtp-v2` pins MTP v2 explicitly, and `xunit.v3.mtp-off` turns MTP off.
- `TreatWarningsAsErrors` makes the xUnit analyzers enforce good habits (see [Analyzers catch real mistakes](#analyzers-catch-real-mistakes)).

## MTP vs VSTest in .NET 10

`dotnet test` can drive two different test platforms:

| | VSTest | Microsoft.Testing.Platform (MTP) |
| --- | --- | --- |
| What it is | The original platform; tests run inside `vstest.console` and adapters | A lightweight platform built into the test project itself |
| Test project | A library loaded by the host | An executable you can run directly |
| `dotnet test` on the .NET 10 SDK | Default mode | Opt in with `global.json` |
| Extra options | Passed through `--` and run settings | Passed directly, for example `dotnet test --coverage` |
| xUnit v3 with MTP v2 | Not supported on the .NET 10 SDK | Supported |

Opt in by adding this to `global.json` at the repository root:

```json title="global.json"
{
  "test": {
    "runner": "Microsoft.Testing.Platform"
  }
}
```

Then run tests as usual. In MTP mode, framework options are passed without a `--` separator:

```powershell
dotnet test                                                    # every test project in the solution
dotnet test --project tests/Billing.Tests --filter-class Billing.Tests.DiscountTests
dotnet test --coverage --coverage-output-format cobertura      # needs the CodeCoverage extension
```

If you see "Testing with VSTest target is no longer supported by Microsoft.Testing.Platform on .NET 10 SDK and later", the `global.json` opt-in is missing.

## Code under test

The sample library has a pure function, a service with a dependency, and an interface at the persistence boundary. Time comes from `TimeProvider`, so tests can control it.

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

## Facts and theories

- `[Fact]` is a test with no parameters.
- `[Theory]` runs the same test once per data row. Rows come from `[InlineData]` (constants), `[MemberData]` (a static property or method), or `[ClassData]`.
- `TheoryData<...>` gives type-safe rows. Prefer it to `IEnumerable<object[]>`.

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

The theory rows test the boundaries (9 and 10, 49 and 50), where off-by-one bugs live. Attribute arguments must be constants, so `decimal` values in `[InlineData]` are written as `int` or `double` and converted by xUnit. Use `TheoryData` when you need exact `decimal` values such as `4365.9m`.

## Async tests and the test cancellation token

Test methods can return `Task` or `ValueTask`. Never use `async void` and never block with `.Result`. xUnit v3 provides `TestContext.Current.CancellationToken`, which is cancelled when the test times out or the run is aborted. Pass it to every async call.

For per-test async setup and teardown, implement `IAsyncLifetime`. In v3 its methods return `ValueTask`: `ValueTask InitializeAsync()` and `ValueTask DisposeAsync()`. A constructor and `Dispose` cover synchronous setup.

## Mocking with NSubstitute

Mock only what you own and what crosses a boundary (repositories, HTTP clients, message buses). Do not mock the class under test or simple value objects.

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

xUnit creates a **new instance of the test class for every test**, so the fields above are fresh each time and tests cannot leak state into each other.

## Mocking with Moq

Moq is the other widely used library. The same test, written with Moq (this snippet was compiled and run as a separate project, with Moq 4.21.0):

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
| Latest stable (December 2026) | 6.2.0 | 4.21.0 |
| Style | Call the member on the substitute: `sub.FindAsync(id, ...).Returns(x)` | Expression trees: `mock.Setup(m => m.FindAsync(...)).ReturnsAsync(x)` |
| Object to inject | The substitute itself | `mock.Object` |
| Verify | `await sub.Received(1).SaveAsync(...)` | `mock.Verify(m => m.SaveAsync(...), Times.Once())` |
| Strict mocks | Not supported (by design) | `MockBehavior.Strict` |

A note on history: Moq 4.20.0 (August 2023) included SponsorLink, a sponsorship check that ran during the build and read a hash of the developer's git email address. After privacy concerns were raised by the community, it was removed in 4.20.2. Some teams moved to NSubstitute or FakeItEasy at the time; current Moq releases do not include it. Both libraries are maintained, so choose based on API style.

## Assertions

| Library | License | Notes |
| --- | --- | --- |
| xUnit built-in `Assert` | Apache 2.0 | `Assert.Equal`, `Assert.Throws`, `Assert.Equivalent` (structural comparison), `Assert.Multiple`. Enough for most tests |
| FluentAssertions 8.x | Commercial license for commercial use (Xceed); free for open-source and non-commercial use | `result.Should().Be(...)`. Version 7.x stays open source (Apache 2.0) and receives fixes |
| AwesomeAssertions | Apache 2.0 | A community fork of FluentAssertions with a near-identical API (`Should()`) |
| Shouldly | BSD-3-Clause | `result.ShouldBe(...)`; failure messages include the source expression. 4.3.0 is stable; 5.0 is in preview |

If your company uses FluentAssertions 8 or later in commercial code, it needs a license. Otherwise, stay on 7.x, move to AwesomeAssertions (usually a package and namespace change), switch to Shouldly, or use the built-in `Assert`.

## Controlling time with FakeTimeProvider

`FakeTimeProvider` (package `Microsoft.Extensions.TimeProvider.Testing`) is a `TimeProvider` whose clock only moves when you tell it to:

- `new FakeTimeProvider(start)` fixes "now" at a known instant, so date logic is deterministic.
- `Advance(TimeSpan)` moves time forward and fires any timers and `Task.Delay(..., timeProvider, ...)` calls that are due.
- `SetUtcNow(...)` jumps to a specific instant.

The `Delay_CompletesOnlyWhenFakeTimeAdvances` test above shows a five-minute delay that completes instantly. The production code must take `TimeProvider` as a dependency (register `TimeProvider.System` in DI) instead of reading `DateTime.UtcNow`.

## Integration tests with WebApplicationFactory

`WebApplicationFactory<TEntryPoint>` (package `Microsoft.AspNetCore.Mvc.Testing`) boots the real ASP.NET Core app in memory, with the full middleware pipeline, routing, model binding and DI. Requests go through an in-memory `HttpClient`, with no real network port.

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

- `IClassFixture<T>` creates the factory once per test class and shares it between that class's tests, so the app starts once rather than once per test.
- To replace services (for example, a fake payment gateway or a `FakeTimeProvider`), subclass `WebApplicationFactory<Program>` and override `ConfigureWebHost`, calling `builder.ConfigureTestServices(...)`.

## Real dependencies with Testcontainers

In-memory fakes cannot tell you whether your SQL, migrations or JSON columns actually work. Testcontainers starts a real database in Docker for the test run and removes it afterwards.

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

This project compiles with no warnings on SDK 10.0.403. It was not run for this page, because it needs a running Docker daemon. Tips:

- Pin the image tag (`postgres:17-alpine`), matching what production runs.
- Share one container per test class (`IClassFixture`) or per assembly (`[assembly: AssemblyFixture(typeof(PostgresFixture))]` in xUnit v3) to keep the suite fast.
- Keep Docker-based tests in a separate project, so the fast unit tests can run anywhere.

## Code coverage

In MTP mode, add the `Microsoft.Testing.Extensions.CodeCoverage` package (already in the project above) and run:

```powershell
dotnet test --coverage --coverage-output-format cobertura --coverage-output coverage.cobertura.xml
```

The report is written to the test project's `TestResults` folder, and the run lists it under "In process file artifacts produced". Cobertura XML can be read by most CI systems, and the ReportGenerator tool turns it into HTML.

| Runner mode | Coverage package | Command |
| --- | --- | --- |
| MTP (`global.json` opt-in) | `Microsoft.Testing.Extensions.CodeCoverage` | `dotnet test --coverage` |
| MTP | `coverlet.MTP` | `dotnet test --coverlet` |
| VSTest | `coverlet.collector` | `dotnet test --collect "XPlat Code Coverage"` |

Use coverage to find untested code paths, not as a target. A high percentage made of tests that assert nothing is worse than a lower one made of meaningful tests.

## Naming and structure

- Name tests `Method_Scenario_ExpectedResult`, for example `RenewAsync_UnknownId_ThrowsAndDoesNotSave`. A failure report should explain itself without opening the code.
- Use **Arrange, Act, Assert**: set up, perform one action, then verify. Blank lines or comments separate the three parts.
- Test one behaviour per test. Several asserts are fine when they describe the same outcome.
- Test behaviour through public APIs, not private methods or implementation details.
- Keep tests deterministic: no `DateTime.Now`, no `Thread.Sleep`, no shared mutable static state, no dependency on test order.
- Avoid logic (`if`, loops) in tests; use a theory instead.
- Name the system under test `_sut` (or after its type) so it stands out.

## Analyzers catch real mistakes

The xUnit analyzers ship with the framework package. With `TreatWarningsAsErrors`, this line failed the build when the sample was first written:

```csharp
await _repository.DidNotReceiveWithAnyArgs().SaveAsync(default!, default);
```

```text
error xUnit1051: Calls to methods which accept CancellationToken should use TestContext.Current.CancellationToken ...
```

The fix was to make the intent explicit: `DidNotReceive().SaveAsync(Arg.Any<Subscription>(), Arg.Any<CancellationToken>())`. Other useful rules flag `async void` tests, `ConfigureAwait(false)` in test methods, and theories without data.

## Running the suite

With `global.json` in place, run from the solution folder:

```powershell
dotnet test
```

Real output (13 tests: 7 in `DiscountTests`, 4 in `SubscriptionServiceTests`, 2 in `PriceApiTests`):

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

Run one class with `dotnet test --project tests/Billing.Tests --filter-class Billing.Tests.DiscountTests` (7 tests). Because the test project is an executable, `dotnet run --project tests/Billing.Tests` also works and prints the xUnit in-process runner summary.

## References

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
