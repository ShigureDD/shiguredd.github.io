---
sidebar_position: 1
description: C# 概覽，涵蓋目前的 .NET 版本、LTS 及 STS 支援政策、dotnet CLI、專案檔、Central Package Management、file-based apps、analyzer、nullable reference types 及發佈方式。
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

# C# 概覽

C# 是一門靜態型別、物件導向的語言，同時具備強大的函數式特性（record、pattern matching、LINQ、lambda）。它運行於 .NET 之上：.NET 是一個跨平台、具備垃圾回收及 JIT 編譯器的 runtime，亦可以透過 Native AOT 預先編譯成原生程式碼。C# 很適合用來寫 Web API 及服務（ASP.NET Core）、背景 worker、雲端函數、桌面應用程式、遊戲（Unity）及命令列工具。如果是在沒有安裝 SDK 的機器上跑的細小腳本、數據科學 notebook（Python 的生態較完整），或者需要完全掌控記憶體佈局、不能有 runtime 的底層系統開發（Rust、C 或 C++），C# 就沒那麼適合。

## 目前版本

| C# | .NET | 發佈日期 | 類型 | 狀態（2026 年 12 月） | 發佈說明 |
| --- | --- | --- | --- | --- | --- |
| C# 15 | .NET 11 | 2026-11-10 | STS | 支援中，支援至 2028-11-14 | [What's new in .NET 11](https://learn.microsoft.com/en-us/dotnet/core/whats-new/dotnet-11/overview) |
| C# 14 | .NET 10 | 2025-11-11 | LTS | 支援中，支援至 2028-11-14 | [What's new in .NET 10](https://learn.microsoft.com/en-us/dotnet/core/whats-new/dotnet-10/overview) |
| C# 13 | .NET 9 | 2024-11-12 | STS | 已於 2026-11-10 停止支援 | [What's new in .NET 9](https://learn.microsoft.com/en-us/dotnet/core/whats-new/dotnet-9/overview) |
| C# 12 | .NET 8 | 2023-11-14 | LTS | 已於 2026-11-10 停止支援 | [What's new in .NET 8](https://learn.microsoft.com/en-us/dotnet/core/whats-new/dotnet-8/overview) |

已於 2026 年 12 月對照官方文件核實。撰寫本文時最新的修補版本為 .NET 11.0.1（SDK 11.0.101）及 .NET 10.0.16（SDK 10.0.405），兩者均於 2026-12-08 發佈；最新版本請參閱 [release metadata](https://builds.dotnet.microsoft.com/dotnet/release-metadata/releases-index.json)。

發佈政策：

- 每年十一月推出一個新的主要版本。雙數版本是 LTS（Long Term Support，3 年）；單數版本是 STS（Standard Term Support，2 年）。
- 每個版本的最後 6 個月是維護期，只提供安全修正。
- 修補版本每月在 Patch Tuesday 推出，你必須使用最新的修補版本才算仍在支援範圍內。
- 由於 .NET 11（STS）及 .NET 10（LTS）都在 2028-11-14 結束支援，選擇哪一個取決於功能需要及對風險的取態，而不是支援期長短。大部分生產環境工作選 .NET 10；如果你現在就想用 C# 15（union types、closed hierarchies）及 Runtime Async，就選 .NET 11。

```mermaid
flowchart LR
  N8[".NET 8 LTS (ended)"] --> N9[".NET 9 STS (ended)"] --> N10[".NET 10 LTS"] --> N11[".NET 11 STS"] --> N12[".NET 12 LTS (expected Nov 2027)"]
```

每個 C# 版本都與一個 target framework 綁定：編譯器會根據 `TargetFramework` 決定預設的語言版本（net10.0 對應 C# 14，net11.0 對應 C# 15）。不要把 `LangVersion` 設為 `latest`：它的意思會隨已安裝的編譯器而改變，令建置結果不可靠，而且可能會啟用一些你的 target framework 未有 runtime 或函式庫支援的功能。

## 安裝

```bash
# Windows
winget install Microsoft.DotNet.SDK.10

# macOS: the official installer from https://dotnet.microsoft.com/download,
# or the community-maintained Homebrew cask
brew install --cask dotnet-sdk

# Ubuntu (recent releases ship .NET in the Ubuntu feeds)
sudo apt-get update && sudo apt-get install -y dotnet-sdk-10.0
```

用 `dotnet --info`（列出已安裝的 SDK 及 runtime）或 `dotnet --list-sdks` 驗證。部分 Ubuntu 版本的套件改為來自 `ppa:dotnet/backports` repository；Ubuntu 安裝頁面列明每個版本適用哪個來源。

用 `global.json` 為每個 repository 固定 SDK 版本，令每位開發者及每個 CI agent 都用同一個 feature band 建置：

```json
{
  "sdk": {
    "version": "10.0.100",
    "rollForward": "latestFeature"
  }
}
```

`rollForward` 控制 SDK 可以浮動到多遠：`latestPatch`、`latestFeature`、`latestMinor`、`latestMajor` 或 `disable`。

## CLI 基本指令

| 工作 | 指令 |
| --- | --- |
| 新增專案 | `dotnet new console -n Shop.Cli -o src/Shop.Cli` |
| 新增 solution | `dotnet new sln -n Shop`（在 SDK 10 上會建立 `Shop.slnx`） |
| 把專案加入 solution | `dotnet sln add src/Shop.Cli` |
| 還原及建置 | `dotnet build` |
| 執行 | `dotnet run --project src/Shop.Cli -- --some-arg` |
| 測試 | `dotnet test` |
| 加入 NuGet 套件 | `dotnet package add Humanizer --project src/Shop.Cli` |
| 加入專案參考 | `dotnet reference add src/Shop.Core --project src/Shop.Cli` |
| 格式化及修正風格 | `dotnet format`（CI：`dotnet format --verify-no-changes`） |
| 發佈 | `dotnet publish -c Release -r linux-x64` |

.NET 10 SDK 新增了名詞在前的指令形式，例如 `dotnet package add` 及 `dotnet reference add`；舊的 `dotnet add package` 仍然可用。SDK 亦附帶 `dnx`（`dotnet tool exec` 的別名），讓你不用安裝就可以執行 .NET 工具。

## 專案檔

在 .NET 10 SDK 上新建的 console 專案如下：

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

| 屬性 | 作用 |
| --- | --- |
| `TargetFramework` | 你建置的目標 .NET 版本（`net10.0`、`net11.0`）。函式庫要同時支援多個版本時用 `TargetFrameworks`（複數）。 |
| `Nullable` | `enable` 會開啟 nullable reference types。所有新程式碼都應保持開啟。 |
| `ImplicitUsings` | 根據 SDK 自動加入常用的 `global using` 指示詞（`System`、`System.Linq`、`System.Threading.Tasks` 等）。 |
| `LangVersion` | 不要設定；預設值跟隨 `TargetFramework`。 |
| `TreatWarningsAsErrors` | 任何警告（包括 nullable 警告）都會令建置失敗。新 repository 應該開啟。 |

### Directory.Build.props 及 Central Package Management

把共用設定放在 repository 根目錄的 `Directory.Build.props`。MSBuild 會把它匯入該資料夾以下的每個專案：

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

`GenerateDocumentationFile` 會令建置報告沒有 XML 文件註解的公開成員（CS1591），亦讓 IDE0005（不必要的 `using`）可以在建置時執行。配合 `TreatWarningsAsErrors`，兩者都會變成錯誤，所以要為公開 API 加上 `/// <summary>` 註解，或者在應用程式專案中抑制 CS1591。

Central Package Management（CPM）把所有 NuGet 版本集中放在一個 `Directory.Packages.props`：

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

之後專案參考套件時不用寫版本（`<PackageReference Include="Humanizer" />`）。開啟 CPM 後，`dotnet package add` 會自動把版本寫入 `Directory.Packages.props`。只有當某個專案真的需要不同版本時，才在該參考上使用 `VersionOverride`；亦可以考慮用 `CentralPackageTransitivePinningEnabled` 固定有漏洞的間接相依套件。

## File-based apps

由 .NET 10 SDK 開始，你可以不用專案檔直接執行單一 `.cs` 檔案。檔案頂部的指示詞取代了 `.csproj`：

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

- 其他指示詞：`#:project`（參考一個專案）、`#:property`（設定 MSBuild 屬性）、`#:sdk`（例如 `Microsoft.NET.Sdk.Web`）。除非使用 CPM 或 `@*`，否則 `#:package` 必須指定版本。
- `dotnet hello.cs` 是簡寫；如果同一資料夾內有 `.csproj`，就要用 `dotnet run --file hello.cs`。
- 發佈 file-based app 時預設使用 Native AOT；加入 `#:property PublishAot=false` 即可關閉。
- 腳本變大之後，`dotnet project convert hello.cs` 可以把它轉成一般專案。
- .NET 11 SDK 新增 `#:include`，用來引入更多原始碼檔案。

## Solution 結構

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

`.slnx` 是 XML 格式的 solution 檔。與舊的 `.sln` 相比，它易讀而且容易合併；由 .NET 10 SDK 開始，`dotnet new sln` 預設建立這個格式（要用舊格式就加 `--format sln`）。Solution 內的資料夾會跟隨你加入的路徑：

```xml
<Solution>
  <Folder Name="/src/">
    <Project Path="src/Shop.Cli/Shop.Cli.csproj" />
    <Project Path="src/Shop.Core/Shop.Core.csproj" />
  </Folder>
</Solution>
```

每個可部署單元一個專案，共用邏輯放在函式庫。較大型的服務可以參考 [CQRS](/docs/dotNet/cqrs)，了解一種把 command 及 query 分開的做法。

## 格式化及 analyzer

.NET 5 及之後的版本預設開啟 .NET analyzer（CAxxxx 品質規則及 IDExxxx 風格規則）。以下三個設定令它們真正發揮作用：

- `AnalysisLevel` 選擇規則集及嚴格程度。`latest-Recommended` 會把更多規則開啟為警告；模式有 `None`、`Default`、`Minimum`、`Recommended` 及 `All`。如果不想升級 SDK 時多出新警告，可以固定一個數字，例如 `10.0`。
- `EnforceCodeStyleInBuild` 令 IDE 風格規則在 `dotnet build` 時也會報告，而不只在編輯器內顯示。
- `.editorconfig` 設定嚴重程度及風格偏好，`dotnet format` 則會套用這些設定。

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

在 CI 中執行 `dotnet format --verify-no-changes`；如果有檔案需要格式化，它會以非零 exit code 結束。`dotnet format` 可能會編譯並執行 analyzer，所以只應對可信任的程式碼執行。

## 實際使用 nullable reference types

開啟 `<Nullable>enable</Nullable>` 後，`string` 代表「永遠不會是 null」，`string?` 代表「可能是 null」。編譯器會追蹤 null 狀態，在你可能解參考 null 時發出警告（例如 CS8602）。這些檢查純屬靜態分析：runtime 行為完全不變，所以公開的輸入仍然要驗證。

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

- 優先使用 pattern（`is { } x`、`is not null`）及 guard clause（`ArgumentNullException.ThrowIfNull`），而不是 null-forgiving 運算子 `!`。
- 當單靠簽名無法表達約定時，使用 `[NotNullWhen(true)]`、`[MaybeNull]` 及 `[MemberNotNull]` 等 attribute。
- 較舊的程式碼庫可以用 `#nullable enable` 逐個檔案開啟再向外擴展，或者先把 `Nullable` 設為 `warnings`。
- 配合 `TreatWarningsAsErrors`，新的 null 警告就不會越積越多。

## 發佈

```mermaid
flowchart TD
  A["Target machine has the .NET runtime?"] -->|Yes| B["Framework-dependent (default)"]
  A -->|No| C["Self-contained"]
  C --> D["Need one file?"]
  D -->|Yes| E["PublishSingleFile"]
  C --> F["Need small size or fast startup?"]
  F -->|Yes| G["PublishTrimmed or PublishAot"]
```

| 模式 | 指令或屬性 | 備註 |
| --- | --- | --- |
| Framework-dependent | `dotnet publish -c Release` | 預設模式。輸出細小；主機上需要有相符的 runtime。 |
| Self-contained | `dotnet publish -c Release -r linux-x64 --self-contained` | 連同 runtime 一併打包。體積較大，但不用另外安裝 runtime。 |
| Single file | `-p:PublishSingleFile=true` | 兩種模式都適用。除非設定 `IncludeNativeLibrariesForSelfExtract`，否則部分原生函式庫仍會被解壓出來。 |
| Trimmed | `<PublishTrimmed>true</PublishTrimmed>` | 只適用於 self-contained。移除未使用的程式碼；大量使用 reflection 的程式碼可能會出錯，所以要處理 trim 警告。 |
| Native AOT | `<PublishAot>true</PublishAot>` | 編譯成原生程式碼：啟動快、記憶體用量少。 |

Native AOT 的注意事項：

- 必須針對特定 runtime identifier 發佈（不支援可攜式的 `any`）。跨架構發佈需要相應的 C++ 建置工具。
- 需要平台的 C 工具鏈：Windows 上要有 Visual Studio 的「Desktop development with C++」，Linux 上要有 `clang`。
- 不支援動態載入 assembly（`Assembly.LoadFile`）、`Reflection.Emit` 及 C++/CLI，而且 trimming 一定會開啟。函式庫必須兼容 trim 及 AOT；留意建置警告。
- 優先使用 source generator（例如 `System.Text.Json` source generation），而不是 runtime reflection。

## 給 Go 及 Python 開發者的對照

| 主題 | C# (.NET) | Go | Python |
| --- | --- | --- | --- |
| 輸出 | IL 加 runtime，或 Native AOT 執行檔 | 單一原生執行檔 | 由直譯器執行原始碼 |
| 型別 | 靜態、名義型別、泛型、nullable 標註 | 靜態、結構化介面、泛型 | 動態，可選的 type hint |
| 並行 | 基於 `Task` 的 `async`/`await`，thread pool | Goroutine 及 channel | `asyncio`、thread、process |
| 錯誤處理 | Exception | 回傳 `error` 值 | Exception |
| 套件 | NuGet，`PackageReference` | Modules（`go.mod`） | PyPI，`pyproject.toml` |
| 格式化 | `dotnet format` 加 `.editorconfig` | `gofmt`，無選項 | Ruff 或 Black |
| Web | ASP.NET Core | `net/http` | FastAPI、Django |

常見的思維調整：所有東西都要放在型別之內（top-level statements 只涵蓋 `Program`），介面要明確實作，`async` 要一路傳遞上去而不是阻塞等待，而 exception 是用於例外情況，不是一般流程控制。反方向的對照請參閱 [Go 概覽](/docs/programming-langauge/go/overview) 及 [Python 概覽](/docs/programming-langauge/python/overview)。

## 生產環境建議

- 除非需要 STS 版本的某項功能，否則以目前的 LTS（.NET 10）為目標，並在每年十一月計劃升級。
- 保持使用最新的修補版本：為 SDK（`global.json`）及 NuGet 套件設定 Dependabot 或 Renovate，並執行 `dotnet list package --vulnerable`。
- 第一天就在 `Directory.Build.props` 開啟 `Nullable`、`TreatWarningsAsErrors`、`AnalysisLevel` 及 `EnforceCodeStyleInBuild`；之後才加會困難得多。
- 使用 CPM，令每個專案都用相同的套件版本。
- 永遠不要阻塞等待 async 程式碼（`.Result`、`.Wait()`）；把 `CancellationToken` 一路傳遞下去。請參閱 [async 及 await](/docs/programming-langauge/c-sharp/async-await)。
- 先量度再優化，使用 BenchmarkDotNet 及 `dotnet-counters`。請參閱 [效能](/docs/programming-langauge/c-sharp/performance)。

## 下一頁讀甚麼

| 如果你想 | 閱讀 |
| --- | --- |
| 學習 record、pattern matching、primary constructor、extension members 及 C# 15 union | [現代 C# 特性](/docs/programming-langauge/c-sharp/modern-csharp) |
| 寫出正確、支援取消的 async 程式碼 | [Async 及 await](/docs/programming-langauge/c-sharp/async-await) |
| 用 `Span<T>`、pooling 及 benchmark 減少記憶體配置 | [效能](/docs/programming-langauge/c-sharp/performance) |
| 設定單元測試及整合測試 | [測試](/docs/programming-langauge/c-sharp/testing) |

## 參考資料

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
