---
sidebar_position: 6
description: 如何以 OpenTelemetry 為 ASP.NET Core 應用程式加入 APM。內容涵蓋追蹤、指標和日誌、Hangfire 工作追蹤、SQL 追蹤、取樣，以及把遙測資料傳送到 Azure Application Insights 或 AWS CloudWatch Application Signals。
author: ShigureDD
tags:
  - .net
  - ASP.NET Core
  - OpenTelemetry
  - Observability
  - Hangfire
keywords:
  - apm
  - application performance monitoring
  - opentelemetry .net
  - opentelemetry asp.net core
  - opentelemetry hangfire
  - opentelemetry sqlclient
  - application insights opentelemetry
  - microsoft opentelemetry distro
  - cloudwatch application signals .net
  - aws x-ray opentelemetry
last_update:
  date: 2026/12/30 GMT+8
  author: ShigureDD
---

# 以 OpenTelemetry 實現 APM

應用程式效能監控（APM）告訴你一個請求有多快、時間花在哪裏，以及為何失敗。本頁以 OpenTelemetry 為
ASP.NET Core 應用程式加入檢測，把一個請求追蹤到 Hangfire 工作之中，記錄 SQL 呼叫，並把資料傳送到
Azure Application Insights 或 AWS。本頁所用的 Hangfire 應用程式見
[在 ASP.NET Core 使用 Hangfire 執行背景工作](./hangfire.md)。

## APM 量度甚麼

OpenTelemetry 收集三種訊號。

| 訊號 | 回答的問題 | 例子 |
| --- | --- | --- |
| 追蹤（Trace） | 一個請求的時間花在哪裏？ | `POST /orders` 用了 40 ms，其中 30 ms 在 SQL |
| 指標（Metric） | 服務整體表現如何？ | 按路由劃分的 `http.server.request.duration` |
| 日誌（Log） | 程式碼在那一刻記錄了甚麼？ | 附有追蹤 ID 的 `ILogger` 記錄 |

一個追蹤是由多個 span 組成的樹狀結構。每個 span 是一個工作單位，例如一個 HTTP 請求、一條 SQL 命令或一個
Hangfire 工作。各 span 共用同一個追蹤 ID，因此一個請求可以跨服務和佇列追蹤。

Google SRE 為面向使用者的系統列出四個黃金訊號，分別是延遲、流量、錯誤和飽和度。原文是 "If you can only
measure four metrics of your user-facing system, focus on these four."。請求時長指標提供延遲和流量。span
狀態提供錯誤。執行緒集區佇列長度等執行階段指標提供飽和度。

## 為何選用 OpenTelemetry

OpenTelemetry 是不綁定供應商的標準。程式碼保持不變，只需更換匯出工具。同一個應用程式可以把 OTLP 傳送到
本機的 OpenTelemetry Collector、Application Insights 或 CloudWatch 代理程式。

```mermaid
flowchart LR
    A["ASP.NET Core app<br/>OpenTelemetry SDK"] -->|OTLP| C["OpenTelemetry Collector"]
    C --> B1["Any OTLP backend"]
    A -->|"Microsoft OpenTelemetry Distro"| AZ["Azure Application Insights"]
    A2["ASP.NET Core app<br/>ADOT auto-instrumentation"] -->|"OTLP on port 4316"| CW["CloudWatch agent"]
    CW --> AS["CloudWatch Application Signals<br/>and X-Ray traces"]
```

## 在 ASP.NET Core 設定 OpenTelemetry

加入套件。Hangfire 檢測套件尚未有穩定版本，因此需要 `--prerelease`。

```bash
dotnet add package OpenTelemetry.Extensions.Hosting
dotnet add package OpenTelemetry.Instrumentation.AspNetCore
dotnet add package OpenTelemetry.Instrumentation.Http
dotnet add package OpenTelemetry.Instrumentation.SqlClient
dotnet add package OpenTelemetry.Instrumentation.Runtime
dotnet add package OpenTelemetry.Exporter.OpenTelemetryProtocol
dotnet add package OpenTelemetry.Instrumentation.Hangfire --prerelease
```

| 套件 | 2026/12/30 查核的版本 | 狀態 |
| --- | --- | --- |
| OpenTelemetry.Extensions.Hosting, Instrumentation.AspNetCore, Instrumentation.Http, Instrumentation.SqlClient, Instrumentation.Runtime, Exporter.OpenTelemetryProtocol | 1.22.0 | 穩定版 |
| OpenTelemetry.Instrumentation.Hangfire | 1.22.0-beta.1 | Beta 版 |
| OpenTelemetry.Instrumentation.EntityFrameworkCore | 1.22.0-beta.1 | Beta 版 |

在 `Program.cs` 註冊 OpenTelemetry。

```csharp
using OpenTelemetry;
using OpenTelemetry.Metrics;
using OpenTelemetry.Resources;
using OpenTelemetry.Trace;

var builder = WebApplication.CreateBuilder(args);

builder.Services.AddOpenTelemetry()
    .ConfigureResource(r => r.AddService("orders-api"))
    .WithTracing(t => t
        .AddAspNetCoreInstrumentation()
        .AddHttpClientInstrumentation()
        .AddSqlClientInstrumentation()
        .AddHangfireInstrumentation(o => o.RecordException = true))
    .WithMetrics(m => m
        .AddAspNetCoreInstrumentation()
        .AddHttpClientInstrumentation()
        .AddRuntimeInstrumentation()
        .AddSqlClientInstrumentation()
        .AddHangfireInstrumentation())
    .WithLogging()
    .UseOtlpExporter();

var app = builder.Build();
app.Run();
```

`UseOtlpExporter` 以一次呼叫為追蹤、指標和日誌啟用 OTLP 匯出工具。它只能呼叫一次，亦不能與個別訊號的
`AddOtlpExporter` 方法同時使用。預設通訊協定是 `localhost:4317` 上的 gRPC。HTTP/protobuf 使用
`localhost:4318`。

以環境變數指定匯出目的地。程式碼不需按環境修改。

```bash
OTEL_SERVICE_NAME=orders-api
OTEL_RESOURCE_ATTRIBUTES=deployment.environment=staging
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4317
OTEL_EXPORTER_OTLP_PROTOCOL=grpc
```

## 追蹤 Hangfire 工作

在把工作加入佇列的程序和 Hangfire 伺服器中都呼叫 `AddHangfireInstrumentation()`。README 要求兩處都要呼叫。
這樣工作的 span 便會加入把它加入佇列的請求所屬的追蹤。

| 選項 | 預設值 | 用途 |
| --- | --- | --- |
| `RecordException` | `false` | 把工作的例外記錄為 span 事件 |
| `DisplayNameFunc` | `JOB {Type}.{Method}` | 重新命名 span，例如 `JOB {job.Id}` |
| `Filter` | 所有工作 | 傳回 `false` 以略過某個工作。README 指出，被篩走的工作的子 span 亦不會收集 |

Beta 套件亦會記錄工作流程指標，例如 `workflow.execution.duration`、`workflow.execution.outcome` 和
`workflow.execution.errors`。README 註明這些指標基於仍屬草案、可能變更的慣例。

### 實測：由請求到工作的同一個追蹤

實驗應用程式在 .NET 10 上使用 Hangfire 1.8.25，配合記憶體儲存體，伺服器和用戶端在同一個程序內，並使用
記憶體匯出工具。`POST /orders` 把一個工作加入佇列。該工作透過 `IHttpClientFactory` 呼叫 `GET /ping`。
應用程式其後呼叫會擲出例外的 `GET /boom`。追蹤 ID 和 span ID 分別截短為 8 及 6 個字元。部分行和標籤已省略，包括 `GET /boom` 的用戶端 span。

```text
0321cc95 c882a9 parent=-      Client   System.Net.Http                  "POST"                    status=Unset
0321cc95 f2371d parent=c882a9 Server   Microsoft.AspNetCore             "POST /orders"            status=Unset
0321cc95 33ad92 parent=f2371d Internal OpenTelemetry.Instrumentation.Hangfire "JOB OrderJob.SendAsync" status=Unset
      workflow.platform.name=hangfire
      job.id=1
0321cc95 464482 parent=33ad92 Client   System.Net.Http                  "GET"                     status=Unset
0321cc95 05629b parent=464482 Server   Microsoft.AspNetCore             "GET /ping"               status=Unset
5c710733 29ebfe parent=648925 Server   Microsoft.AspNetCore             "GET /boom"               status=Error
      error.type=System.InvalidOperationException
      http.response.status_code=500
```

這次執行顯示：

- Hangfire span `JOB OrderJob.SendAsync` 與 `POST /orders` 有相同的追蹤 ID `0321cc95`，而它的父項是
  `POST /orders` 伺服器 span。該工作在請求傳回 202 之後，才在背景工作執行緒上執行。
- 工作內發出的 HTTP 呼叫是工作 span 的子項。
- 失敗的請求狀態為 `Error`，並帶有 `error.type=System.InvalidOperationException`。ASP.NET Core 檢測
  預設沒有加入例外事件。
- 指標匯出工具收到 `http.server.request.duration`、`http.client.request.duration`、
  `dotnet.gc.collections`、`dotnet.thread_pool.queue.length`、`dotnet.exceptions` 及另外 28 個指標。

實驗沒有測試用戶端與伺服器分屬不同程序，亦沒有測試 SQL Server 儲存體。

## 追蹤 SQL 呼叫

`AddSqlClientInstrumentation()` 涵蓋 `Microsoft.Data.SqlClient` 和 `System.Data.SqlClient`。SQL Server 上的
EF Core 透過 `Microsoft.Data.SqlClient` 執行命令，因此這些命令亦會被追蹤。本節內容取自檢測套件的 README，
並未實測，因為實驗環境沒有 SQL Server。

| 項目 | 詳情 |
| --- | --- |
| Span 屬性 | `db.system.name`、`db.namespace`、`db.operation.name`、`db.query.summary`、`db.query.text`、`db.stored_procedure.name`、`db.response.status_code`、`error.type`、`server.address`、`server.port` |
| 指標 | `db.client.operation.duration` 直方圖，單位為秒 |
| 查詢參數 | 預設關閉。`OTEL_DOTNET_EXPERIMENTAL_SQLCLIENT_ENABLE_TRACE_DB_QUERY_PARAMETERS=true` 會加入 `db.query.parameter.<key>`。參數可能包含個人資料 |
| SQL Server 中的追蹤 ID | 預設關閉。`OTEL_DOTNET_EXPERIMENTAL_SQLCLIENT_ENABLE_TRACE_CONTEXT_PROPAGATION=true` 會為每條文字命令設定 `CONTEXT_INFO`，並多耗一次往返 |
| 已知限制 | `Microsoft.Data.SqlClient` 3.x 無法使用。請使用 4.0 或以上版本 |

較舊的指南使用 `db.statement` 和 `SetDbStatementForText`。目前的 README 使用 `db.query.text`，並已沒有該選項。

## 傳送到 Azure Application Insights

新應用程式方面，Microsoft Learn 建議使用 Microsoft OpenTelemetry Distro，套件為 `Microsoft.OpenTelemetry`。
已使用 `Azure.Monitor.OpenTelemetry.AspNetCore` 的應用程式不需更改。不要在同一個應用程式中同時初始化兩個
發行版本。

```bash
dotnet add package Microsoft.OpenTelemetry
```

```csharp
using Microsoft.OpenTelemetry;
using OpenTelemetry;
using OpenTelemetry.Trace;

var builder = WebApplication.CreateBuilder(args);

builder.UseMicrosoftOpenTelemetry(options =>
{
    options.Exporters = ExportTarget.AzureMonitor;
    // Keep 10% of traces instead of the default 5 traces per second.
    options.AzureMonitor.TracesPerSecond = null;
    options.AzureMonitor.SamplingRatio = 0.1f;
});

builder.Services.ConfigureOpenTelemetryTracerProvider(t => t
    .AddHangfireInstrumentation(o => o.RecordException = true));

var app = builder.Build();
app.Run();
```

- 發行版本從 `APPLICATIONINSIGHTS_CONNECTION_STRING` 讀取連接字串。不要把它放入原始碼控制。
- ASP.NET Core 請求、HttpClient 呼叫和 SQL 用戶端查詢由發行版本自動檢測。Hangfire 需如上自行加入。
- `ExportTarget.AzureMonitor | ExportTarget.Otlp` 會同時傳送到 Application Insights 和 OTLP 端點。
- 預設取樣為每秒 5 個追蹤的速率限制。如要降低，應刻意設定，而非無意中改變。
- 發行版本 1.2.0 加上 Hangfire beta 套件後編譯，警告為 0。未有在真實的 Application Insights 資源上執行。

### 在 Azure 入口網站查看

1. 開啟 Application Insights 資源。
2. 選擇 **Application map**，查看每個服務及其相依項目，例如 SQL 和 HTTP 呼叫。
3. 在 **Investigate** 下，選擇 **Performance** 查看緩慢的操作，或選擇 **Failures** 查看錯誤。
4. 選擇一個操作，再選擇一個樣本，以開啟 **Transaction diagnostics**。Hangfire 工作會顯示在把它加入佇列的
   請求之下。
5. 在 **Investigate** 下，選擇 **Search**，按時間或屬性尋找單一追蹤。

## 傳送到 AWS CloudWatch Application Signals

在 AWS 上，.NET 的官方文件做法是 AWS Distro for OpenTelemetry（ADOT）.NET 自動檢測，配合 CloudWatch 代理程式。
這做法不需修改程式碼。Application Signals 從追蹤建立服務指標，並把追蹤傳送到 X-Ray。

| 項目 | 詳情 |
| --- | --- |
| 執行階段 | .NET 8、9、10 及 .NET Framework 4.6.2 或以上 |
| 平台 | Linux x64、Linux ARM64、Windows Server 2022 x64 |
| AWS SDK | 使用 AWS SDK for .NET V3。ADOT .NET 不支援 V4 |
| 代理程式連接埠 | CloudWatch 代理程式在 4316 接收經 HTTP 傳送的 OTLP。X-Ray 取樣使用 2000 |

### 在 Amazon EC2 上的步驟

1. 在 CloudWatch 主控台中，選擇執行個體所在的區域，例如 ap-east-1（香港）或 ap-southeast-1（新加坡）。
   在帳戶中啟用 Application Signals。
2. 在 IAM 主控台中，開啟執行個體角色。選擇 **Add permissions**、**Attach policies**，然後附加
   **CloudWatchAgentServerPolicy**。
3. 以下列設定安裝最新版 CloudWatch 代理程式，然後啟動它。

```json
{
  "traces": {
    "traces_collected": {
      "application_signals": {}
    }
  },
  "logs": {
    "metrics_collected": {
      "application_signals": {}
    }
  }
}
```

4. 下載 ADOT .NET 自動檢測版本，並在應用程式啟動前設定以下變數。這是 AWS 指南中的 Linux 範例。

```bash
export INSTALL_DIR=OpenTelemetryDistribution
export CORECLR_ENABLE_PROFILING=1
export CORECLR_PROFILER={918728DD-259F-4A6A-AC2B-B85E1B658318}
export CORECLR_PROFILER_PATH=${INSTALL_DIR}/linux-x64/OpenTelemetry.AutoInstrumentation.Native.so
export DOTNET_ADDITIONAL_DEPS=${INSTALL_DIR}/AdditionalDeps
export DOTNET_SHARED_STORE=${INSTALL_DIR}/store
export DOTNET_STARTUP_HOOKS=${INSTALL_DIR}/net/OpenTelemetry.AutoInstrumentation.StartupHook.dll
export OTEL_DOTNET_AUTO_HOME=${INSTALL_DIR}

export OTEL_DOTNET_AUTO_PLUGINS="AWS.Distro.OpenTelemetry.AutoInstrumentation.Plugin, AWS.Distro.OpenTelemetry.AutoInstrumentation"

export OTEL_RESOURCE_ATTRIBUTES=service.name=dotnet-service-name
export OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
export OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4316
export OTEL_AWS_APPLICATION_SIGNALS_EXPORTER_ENDPOINT=http://127.0.0.1:4316/v1/metrics
export OTEL_METRICS_EXPORTER=none
export OTEL_AWS_APPLICATION_SIGNALS_ENABLED=true
export OTEL_TRACES_SAMPLER=xray
export OTEL_TRACES_SAMPLER_ARG=http://127.0.0.1:2000
```

在 EKS 上，CloudWatch Observability 附加元件透過 Pod 註解注入相同的代理程式。請參閱
[Enable your applications on Amazon EKS clusters](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/CloudWatch-Application-Signals-Enable-EKS.html)。

ADOT 步驟取自 AWS 指南，並未實際執行。ADOT 自動檢測下的 Hangfire span 亦未有測試。依賴前請先在測試執行個體上
查核。

### 在 CloudWatch 主控台查看

1. 在同一區域開啟 CloudWatch 主控台。
2. 在 **Application Signals** 下，選擇 **Services**，查看每個服務的故障率和延遲。
3. 選擇一個服務，以開啟包含其操作和相依項目的 **Service detail**。
4. 選擇 **Application Map**，查看服務與相依項目之間的連接。
5. 為重要的路由建立以延遲或可用性為目標的服務水準目標（SLO）。

新服務最多需要 10 分鐘才會出現。預設時間篩選為過去三小時。

## 取樣與成本

每個 span 都需要儲存成本。請決定要保留多少。

| 方式 | 在哪裏決定 | 取捨 |
| --- | --- | --- |
| 頭部取樣（Head sampling） | 追蹤開始時，例如保留 10% 的追蹤 ID | 便宜而簡單。可能會丟棄唯一失敗的追蹤 |
| 尾端取樣（Tail sampling） | span 完成後，通常在 Collector 中 | 可以保留所有錯誤和緩慢的追蹤。需要 Collector 和記憶體 |
| Azure 發行版本預設 | 每秒 5 個追蹤 | 在負載下保持成本穩定 |

OpenTelemetry SDK 的預設取樣器是 `parentbased_always_on`，會保留所有資料。以環境變數設定比率。

```bash
OTEL_TRACES_SAMPLER=parentbased_traceidratio
OTEL_TRACES_SAMPLER_ARG=0.1
```

`parentbased` 沿用呼叫端的決定。因此 Hangfire 工作會跟隨把它加入佇列的請求的取樣決定。

## 檢查清單

- [ ] 每個服務都透過程式碼或 `OTEL_SERVICE_NAME` 設定 `service.name`。
- [ ] 請求、HttpClient、SQL 和 Hangfire 的 span 顯示在同一個追蹤中。
- [ ] 連接字串和金鑰來自設定或機密存放區，而非原始碼。
- [ ] 除非資料可安全儲存，否則查詢參數保持關閉。
- [ ] 取樣經刻意設定，並保留錯誤。
- [ ] 如健康檢查和靜態檔案路由大量佔據追蹤，已將其篩走。
- [ ] Hangfire 檢測等 beta 套件已固定為確切版本。
- [ ] 控制台或 SLO 涵蓋延遲、流量、錯誤和飽和度。

## 參考資料

- [OpenTelemetry: .NET getting started](https://opentelemetry.io/docs/languages/dotnet/getting-started/)
- [OpenTelemetry: Signals](https://opentelemetry.io/docs/concepts/signals/)
- [OpenTelemetry: Sampling](https://opentelemetry.io/docs/concepts/sampling/)
- [OpenTelemetry: Collector](https://opentelemetry.io/docs/collector/)
- [OpenTelemetry: SDK environment variables](https://opentelemetry.io/docs/specs/otel/configuration/sdk-environment-variables/)
- [OTLP exporter for .NET README](https://github.com/open-telemetry/opentelemetry-dotnet/blob/main/src/OpenTelemetry.Exporter.OpenTelemetryProtocol/README.md)
- [Hangfire instrumentation README](https://github.com/open-telemetry/opentelemetry-dotnet-contrib/blob/main/src/OpenTelemetry.Instrumentation.Hangfire/README.md)
- [SqlClient instrumentation README](https://github.com/open-telemetry/opentelemetry-dotnet-contrib/blob/main/src/OpenTelemetry.Instrumentation.SqlClient/README.md)
- [Google SRE book: Monitoring Distributed Systems](https://sre.google/sre-book/monitoring-distributed-systems/)
- [Azure Monitor: Enable OpenTelemetry](https://learn.microsoft.com/en-us/azure/azure-monitor/app/opentelemetry-enable?tabs=aspnetcore)
- [Azure Monitor: Sampling in Application Insights with OpenTelemetry](https://learn.microsoft.com/en-us/azure/azure-monitor/app/opentelemetry-sampling)
- [Azure Monitor: Application map](https://learn.microsoft.com/en-us/azure/azure-monitor/app/app-map)
- [Azure Monitor: Investigate failures, performance and transactions](https://learn.microsoft.com/en-us/azure/azure-monitor/app/transaction-search-and-diagnostics)
- [Amazon CloudWatch: Application Signals supported systems](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/CloudWatch-Application-Signals-supportmatrix.html)
- [Amazon CloudWatch: Enable Application Signals on Amazon EC2](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/CloudWatch-Application-Signals-Enable-EC2Main.html)
- [Amazon CloudWatch: Enable Application Signals on Amazon EKS](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/CloudWatch-Application-Signals-Enable-EKS.html)
- [Amazon CloudWatch: Monitor applications with Application Signals](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/Services.html)
