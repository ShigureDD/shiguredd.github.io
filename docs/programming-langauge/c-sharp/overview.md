---
sidebar_position: 1
description: C# overview covering current .NET releases, the LTS and STS support policy, the dotnet CLI, project files, central package management, file-based apps, analyzers, nullable reference types and publishing.
author: ShigureDD
tags:
  - C#
  - .NET
keywords:
  - c# overview
  - .net 10 lts
  - .net 11 c# 15
  - dotnet cli
  - directory.packages.props central package management
  - file-based apps dotnet run app.cs
  - native aot
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# C# overview

C# is a statically typed, object-oriented language with strong functional features (records, pattern matching, LINQ, lambdas) that runs on .NET, a cross-platform runtime with garbage collection and a JIT compiler, or compiled ahead of time with Native AOT. It is a strong fit for web APIs and services (ASP.NET Core), background workers, cloud functions, desktop apps, games (Unity) and command-line tools. It is a weaker fit for tiny scripts on machines without the SDK, data-science notebooks (Python has the ecosystem) and very low-level systems work where you need full control over memory layout and no runtime (Rust, C or C++).

## Current versions

| C# | .NET | Released | Type | Status (December 2026) | Release notes |
| --- | --- | --- | --- | --- | --- |
| C# 15 | .NET 11 | 2026-11-10 | STS | Active, supported until 2028-11-14 | [What's new in .NET 11](https://learn.microsoft.com/en-us/dotnet/core/whats-new/dotnet-11/overview) |
| C# 14 | .NET 10 | 2025-11-11 | LTS | Active, supported until 2028-11-14 | [What's new in .NET 10](https://learn.microsoft.com/en-us/dotnet/core/whats-new/dotnet-10/overview) |
| C# 13 | .NET 9 | 2024-11-12 | STS | Ended 2026-11-10 | [What's new in .NET 9](https://learn.microsoft.com/en-us/dotnet/core/whats-new/dotnet-9/overview) |
| C# 12 | .NET 8 | 2023-11-14 | LTS | Ended 2026-11-10 | [What's new in .NET 8](https://learn.microsoft.com/en-us/dotnet/core/whats-new/dotnet-8/overview) |

Checked against the official docs in December 2026. The latest patches at the time of writing were .NET 11.0.1 (SDK 11.0.101) and .NET 10.0.16 (SDK 10.0.405), both released on 2026-12-08; see the [release metadata](https://builds.dotnet.microsoft.com/dotnet/release-metadata/releases-index.json) for the newest ones.

Release policy:

- A new major version ships every November. Even-numbered releases are LTS (Long Term Support, 3 years); odd-numbered releases are STS (Standard Term Support, 2 years).
- The last 6 months of every release are a maintenance period with security fixes only.
- Patches ship monthly on Patch Tuesday, and you must be on the latest patch to stay supported.
- Because .NET 11 (STS) and .NET 10 (LTS) both reach end of support on 2028-11-14, the choice is about features and risk appetite, not support length. Pick .NET 10 for most production work; pick .NET 11 if you want C# 15 (union types, closed hierarchies) and Runtime Async now.

```mermaid
flowchart LR
  N8[".NET 8 LTS (ended)"] --> N9[".NET 9 STS (ended)"] --> N10[".NET 10 LTS"] --> N11[".NET 11 STS"] --> N12[".NET 12 LTS (expected Nov 2027)"]
```

Each C# version is tied to a target framework: the compiler picks the default language version from `TargetFramework` (net10.0 gives C# 14, net11.0 gives C# 15). Do not set `LangVersion` to `latest`: its meaning changes with whichever compiler is installed, which makes builds unreliable, and it can enable features that need runtime or library support your target framework does not have.

## Install

```bash
# Windows
winget install Microsoft.DotNet.SDK.10

# macOS: the official installer from https://dotnet.microsoft.com/download,
# or the community-maintained Homebrew cask
brew install --cask dotnet-sdk

# Ubuntu (recent releases ship .NET in the Ubuntu feeds)
sudo apt-get update && sudo apt-get install -y dotnet-sdk-10.0
```

Verify with `dotnet --info` (SDKs and runtimes installed) or `dotnet --list-sdks`. On some Ubuntu versions the packages come from the `ppa:dotnet/backports` repository instead; the Ubuntu install page lists which feed applies to each release.

Pin the SDK per repository with `global.json` so every developer and CI agent builds with the same feature band:

```json
{
  "sdk": {
    "version": "10.0.100",
    "rollForward": "latestFeature"
  }
}
```

`rollForward` controls how far the SDK may float: `latestPatch`, `latestFeature`, `latestMinor`, `latestMajor` or `disable`.

## CLI essentials

| Task | Command |
| --- | --- |
| New project | `dotnet new console -n Shop.Cli -o src/Shop.Cli` |
| New solution | `dotnet new sln -n Shop` (creates `Shop.slnx` on SDK 10) |
| Add project to solution | `dotnet sln add src/Shop.Cli` |
| Restore and build | `dotnet build` |
| Run | `dotnet run --project src/Shop.Cli -- --some-arg` |
| Test | `dotnet test` |
| Add a NuGet package | `dotnet package add Humanizer --project src/Shop.Cli` |
| Add a project reference | `dotnet reference add src/Shop.Core --project src/Shop.Cli` |
| Format and fix style | `dotnet format` (CI: `dotnet format --verify-no-changes`) |
| Publish | `dotnet publish -c Release -r linux-x64` |

The .NET 10 SDK added noun-first forms such as `dotnet package add` and `dotnet reference add`; the older `dotnet add package` still works. The SDK also ships `dnx` (an alias for `dotnet tool exec`) to run a .NET tool without installing it.

## Project files

A new console project on the .NET 10 SDK looks like this:

```xml
<Project Sdk="Microsoft.NET.Sdk">

  <PropertyGroup>
    <OutputType>Exe</OutputType>
    <TargetFramework>net10.0</TargetFramework>
    <ImplicitUsings>enable</ImplicitUsings>
    <Nullable>enable</Nullable>
  </PropertyGroup>

</Project>
```

| Property | What it does |
| --- | --- |
| `TargetFramework` | The .NET version you build for (`net10.0`, `net11.0`). Use `TargetFrameworks` (plural) to multi-target libraries. |
| `Nullable` | `enable` turns on nullable reference types. Keep it on for all new code. |
| `ImplicitUsings` | Adds common `global using` directives (`System`, `System.Linq`, `System.Threading.Tasks` and so on) based on the SDK. |
| `LangVersion` | Leave unset; the default follows `TargetFramework`. |
| `TreatWarningsAsErrors` | Fails the build on any warning, including nullable warnings. Turn it on in new repositories. |

### Directory.Build.props and Central Package Management

Put shared settings in a `Directory.Build.props` at the repository root. MSBuild imports it into every project below that folder:

```xml
<Project>
  <PropertyGroup>
    <TargetFramework>net10.0</TargetFramework>
    <Nullable>enable</Nullable>
    <ImplicitUsings>enable</ImplicitUsings>
    <TreatWarningsAsErrors>true</TreatWarningsAsErrors>
    <AnalysisLevel>latest-Recommended</AnalysisLevel>
    <EnforceCodeStyleInBuild>true</EnforceCodeStyleInBuild>
    <GenerateDocumentationFile>true</GenerateDocumentationFile>
  </PropertyGroup>
</Project>
```

`GenerateDocumentationFile` makes the build report public members without XML docs (CS1591) and lets IDE0005 (unnecessary `using`) run during build. With `TreatWarningsAsErrors` both become errors, so add `/// <summary>` docs to public APIs or suppress CS1591 for application projects.

Central Package Management (CPM) keeps all NuGet versions in one `Directory.Packages.props`:

```xml
<Project>
  <PropertyGroup>
    <ManagePackageVersionsCentrally>true</ManagePackageVersionsCentrally>
  </PropertyGroup>
  <ItemGroup>
    <PackageVersion Include="Humanizer" Version="2.14.1" />
  </ItemGroup>
</Project>
```

Projects then reference packages without a version (`<PackageReference Include="Humanizer" />`). With CPM enabled, `dotnet package add` writes the version into `Directory.Packages.props` for you. Use `VersionOverride` on a single reference only when one project really needs a different version, and consider `CentralPackageTransitivePinningEnabled` to pin vulnerable transitive packages.

## File-based apps

Since the .NET 10 SDK you can run a single `.cs` file without a project file. Directives at the top replace the `.csproj`:

```csharp
#:package Humanizer@2.14.1

using System.Globalization;
using Humanizer;

CultureInfo.CurrentUICulture = CultureInfo.GetCultureInfo("en-US");

string name = args.Length > 0 ? args[0] : "world";
Console.WriteLine($"Hello, {name}!");
Console.WriteLine("file_based_apps_are_handy".Humanize());
Console.WriteLine(TimeSpan.FromMinutes(90).Humanize(precision: 2));
```

```text
> dotnet run hello.cs -- Ada
Hello, Ada!
file based apps are handy
1 hour, 30 minutes
```

- Other directives: `#:project` (reference a project), `#:property` (set an MSBuild property), `#:sdk` (for example `Microsoft.NET.Sdk.Web`). `#:package` needs a version unless you use CPM or `@*`.
- `dotnet hello.cs` is a shorthand; use `dotnet run --file hello.cs` when a `.csproj` sits in the same folder.
- Publishing a file-based app uses Native AOT by default; add `#:property PublishAot=false` to opt out.
- When the script grows, `dotnet project convert hello.cs` turns it into a normal project.
- The .NET 11 SDK adds `#:include` to pull in more source files.

## Solution layout

```text
Shop/
  global.json
  Directory.Build.props
  Directory.Packages.props
  .editorconfig
  Shop.slnx
  src/
    Shop.Core/          # domain and application logic (class library)
    Shop.Api/           # ASP.NET Core host
  tests/
    Shop.Core.Tests/
    Shop.Api.Tests/
```

`.slnx` is the XML solution format. It is readable and merge-friendly compared with the old `.sln`, and `dotnet new sln` creates it by default from the .NET 10 SDK (pass `--format sln` for the old format). Folders in the solution follow the paths you add:

```xml
<Solution>
  <Folder Name="/src/">
    <Project Path="src/Shop.Cli/Shop.Cli.csproj" />
    <Project Path="src/Shop.Core/Shop.Core.csproj" />
  </Folder>
</Solution>
```

Keep one project per deployable unit plus libraries for shared logic. For larger services, see [CQRS](/docs/dotNet/cqrs) for one way to split commands and queries.

## Formatting and analyzers

.NET analyzers (CAxxxx quality rules and IDExxxx style rules) are on by default for .NET 5 and later. Three settings make them useful:

- `AnalysisLevel` picks the rule set and how strict it is. `latest-Recommended` turns on more rules as warnings; the modes are `None`, `Default`, `Minimum`, `Recommended` and `All`. Pin a number such as `10.0` if you want upgrades of the SDK not to add new warnings.
- `EnforceCodeStyleInBuild` reports IDE style rules during `dotnet build`, not only in the editor.
- `.editorconfig` sets severities and style preferences, and `dotnet format` applies them.

```ini
root = true

[*.cs]
indent_style = space
indent_size = 4
csharp_style_namespace_declarations = file_scoped:warning
csharp_prefer_braces = true:warning
dotnet_style_prefer_collection_expression = when_types_loosely_match:suggestion
dotnet_diagnostic.CA2007.severity = none
dotnet_diagnostic.IDE0005.severity = warning
```

Run `dotnet format --verify-no-changes` in CI; it exits non-zero when files need formatting. `dotnet format` can compile and run analyzers, so run it only on trusted code.

## Nullable reference types in practice

With `<Nullable>enable</Nullable>`, `string` means "never null" and `string?` means "may be null". The compiler tracks null state and warns (for example CS8602) when you might dereference null. The checks are static only: nothing changes at run time, so validate public inputs.

```csharp
using System.Diagnostics.CodeAnalysis;

public sealed record Address(string Street, string? Unit);

public static class AddressFormatter
{
    public static string Format(Address address)
    {
        ArgumentNullException.ThrowIfNull(address);

        // address.Unit.Length here would raise CS8602: possible null dereference.
        return address.Unit is { Length: > 0 } unit
            ? $"{unit}, {address.Street}"
            : address.Street;
    }

    public static bool TryParse(string? text, [NotNullWhen(true)] out Address? address)
    {
        if (string.IsNullOrWhiteSpace(text))
        {
            address = null;
            return false;
        }

        address = new Address(text.Trim(), Unit: null);
        return true;
    }
}
```

- Prefer patterns (`is { } x`, `is not null`) and guard clauses (`ArgumentNullException.ThrowIfNull`) over the null-forgiving operator `!`.
- Use attributes such as `[NotNullWhen(true)]`, `[MaybeNull]` and `[MemberNotNull]` when a signature alone cannot express the contract.
- For an older code base, enable it per file with `#nullable enable` and work outward, or set `Nullable` to `warnings` first.
- Combine with `TreatWarningsAsErrors` so new null warnings cannot pile up.

## Publishing

```mermaid
flowchart TD
  A["Target machine has the .NET runtime?"] -->|Yes| B["Framework-dependent (default)"]
  A -->|No| C["Self-contained"]
  C --> D["Need one file?"]
  D -->|Yes| E["PublishSingleFile"]
  C --> F["Need small size or fast startup?"]
  F -->|Yes| G["PublishTrimmed or PublishAot"]
```

| Mode | Command or property | Notes |
| --- | --- | --- |
| Framework-dependent | `dotnet publish -c Release` | Default. Small output; needs a matching runtime on the host. |
| Self-contained | `dotnet publish -c Release -r linux-x64 --self-contained` | Bundles the runtime. Larger, no runtime install needed. |
| Single file | `-p:PublishSingleFile=true` | Works for both modes. Some native libraries are still extracted unless `IncludeNativeLibrariesForSelfExtract` is set. |
| Trimmed | `<PublishTrimmed>true</PublishTrimmed>` | Self-contained only. Removes unused code; reflection-heavy code can break, so fix trim warnings. |
| Native AOT | `<PublishAot>true</PublishAot>` | Compiles to native code: fast startup, small memory. |

Native AOT caveats:

- You must publish for a specific runtime identifier (no portable `any` build). Cross-architecture publishing needs the matching C++ build tools.
- It needs the platform C toolchain: Visual Studio "Desktop development with C++" on Windows, `clang` on Linux.
- No dynamic assembly loading (`Assembly.LoadFile`), no `Reflection.Emit`, no C++/CLI, and trimming is always on. Libraries must be trim and AOT compatible; check the build warnings.
- Prefer source generators (for example `System.Text.Json` source generation) over runtime reflection.

## Orientation for Go and Python developers

| Topic | C# (.NET) | Go | Python |
| --- | --- | --- | --- |
| Output | IL plus runtime, or Native AOT binary | Single native binary | Source run by the interpreter |
| Typing | Static, nominal, generics, nullable annotations | Static, structural interfaces, generics | Dynamic, optional type hints |
| Concurrency | `async`/`await` on `Task`, thread pool | Goroutines and channels | `asyncio`, threads, processes |
| Errors | Exceptions | Returned `error` values | Exceptions |
| Packages | NuGet, `PackageReference` | Modules (`go.mod`) | PyPI, `pyproject.toml` |
| Formatting | `dotnet format` plus `.editorconfig` | `gofmt`, no options | Ruff or Black |
| Web | ASP.NET Core | `net/http` | FastAPI, Django |

Common adjustments: everything lives in a type (top-level statements only cover `Program`), interfaces are implemented explicitly, `async` flows all the way up instead of blocking, and exceptions are for exceptional cases, not normal control flow. See the [Go overview](/docs/programming-langauge/go/overview) and [Python overview](/docs/programming-langauge/python/overview) for the other direction.

## Production tips

- Target the current LTS (.NET 10) unless you need a feature from the STS release, and plan the upgrade every November.
- Stay on the latest patch: set up Dependabot or Renovate for both the SDK (`global.json`) and NuGet packages, and run `dotnet list package --vulnerable`.
- Turn on `Nullable`, `TreatWarningsAsErrors`, `AnalysisLevel` and `EnforceCodeStyleInBuild` in `Directory.Build.props` on day one; adding them later is much harder.
- Use CPM so every project uses the same package versions.
- Never block on async code (`.Result`, `.Wait()`); pass `CancellationToken` through. See [async and await](/docs/programming-langauge/c-sharp/async-await).
- Measure before optimising, with BenchmarkDotNet and `dotnet-counters`. See [performance](/docs/programming-langauge/c-sharp/performance).

## Which page next

| If you want to | Read |
| --- | --- |
| Learn records, pattern matching, primary constructors, extension members and C# 15 unions | [Modern C# features](/docs/programming-langauge/c-sharp/modern-csharp) |
| Write correct async code with cancellation | [Async and await](/docs/programming-langauge/c-sharp/async-await) |
| Reduce allocations with `Span<T>`, pooling and benchmarks | [Performance](/docs/programming-langauge/c-sharp/performance) |
| Set up unit and integration tests | [Testing](/docs/programming-langauge/c-sharp/testing) |

## References

- [.NET and .NET Core support policy](https://dotnet.microsoft.com/en-us/platform/support/policy/dotnet-core)
- [.NET release metadata index](https://builds.dotnet.microsoft.com/dotnet/release-metadata/releases-index.json)
- [What's new in .NET 11](https://learn.microsoft.com/en-us/dotnet/core/whats-new/dotnet-11/overview)
- [What's new in .NET 10](https://learn.microsoft.com/en-us/dotnet/core/whats-new/dotnet-10/overview)
- [What's new in the SDK for .NET 10](https://learn.microsoft.com/en-us/dotnet/core/whats-new/dotnet-10/sdk)
- [C# language versioning](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/configure-language-version)
- [Install .NET on Windows](https://learn.microsoft.com/en-us/dotnet/core/install/windows)
- [Install .NET on Ubuntu](https://learn.microsoft.com/en-us/dotnet/core/install/linux-ubuntu-install)
- [global.json overview](https://learn.microsoft.com/en-us/dotnet/core/tools/global-json)
- [Customize your build by folder](https://learn.microsoft.com/en-us/visualstudio/msbuild/customize-by-directory)
- [Central Package Management](https://learn.microsoft.com/en-us/nuget/consume-packages/central-package-management)
- [File-based apps](https://learn.microsoft.com/en-us/dotnet/core/sdk/file-based-apps)
- [dotnet new sln defaults to SLNX](https://learn.microsoft.com/en-us/dotnet/core/compatibility/sdk/10.0/dotnet-new-sln-slnx-default)
- [Code analysis in .NET](https://learn.microsoft.com/en-us/dotnet/fundamentals/code-analysis/overview)
- [IDE0005: Remove unnecessary using directives](https://learn.microsoft.com/en-us/dotnet/fundamentals/code-analysis/style-rules/ide0005)
- [dotnet format](https://learn.microsoft.com/en-us/dotnet/core/tools/dotnet-format)
- [Nullable reference types](https://learn.microsoft.com/en-us/dotnet/csharp/nullable-references)
- [.NET application publishing overview](https://learn.microsoft.com/en-us/dotnet/core/deploying/)
- [Single-file deployment](https://learn.microsoft.com/en-us/dotnet/core/deploying/single-file/overview)
- [Trim self-contained deployments](https://learn.microsoft.com/en-us/dotnet/core/deploying/trimming/trim-self-contained)
- [Native AOT deployment](https://learn.microsoft.com/en-us/dotnet/core/deploying/native-aot/)
