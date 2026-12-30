---
sidebar_position: 6
description: How to add APM to an ASP.NET Core app with OpenTelemetry. Covers traces, metrics and logs, Hangfire job tracing, SQL tracing, sampling, and sending telemetry to Azure Application Insights or AWS CloudWatch Application Signals.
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

# APM with OpenTelemetry

Application performance monitoring (APM) tells you how fast a request is, where the time goes and
why it failed. This page instruments an ASP.NET Core app with OpenTelemetry, follows a request into a
Hangfire job, records SQL calls, and sends the data to Azure Application Insights or AWS. The Hangfire
app it builds on is in [Hangfire Background Jobs](./hangfire.md).

## What APM measures

OpenTelemetry collects three signals.

| Signal | Answers | Example |
| --- | --- | --- |
| Trace | Where did the time go in one request? | `POST /orders` took 40 ms, 30 ms of it in SQL |
| Metric | How is the service doing overall? | `http.server.request.duration` per route |
| Log | What did the code say at that moment? | An `ILogger` line tagged with the trace id |

A trace is a tree of spans. Each span is one unit of work such as an HTTP request, a SQL command or a
Hangfire job. Spans share a trace id, so one request can be followed across services and queues.

Google SRE names four golden signals for a user-facing system. They are latency, traffic, errors and
saturation. "If you can only measure four metrics of your user-facing system, focus on these four."
Request duration metrics give latency and traffic. Span status gives errors. Runtime metrics such as
thread pool queue length give saturation.

## Why OpenTelemetry

OpenTelemetry is a vendor-neutral standard. The code stays the same and only the exporter changes.
The same app can send OTLP to a local OpenTelemetry Collector, to Application Insights or to the
CloudWatch agent.

```mermaid
flowchart LR
    A["ASP.NET Core app<br/>OpenTelemetry SDK"] -->|OTLP| C["OpenTelemetry Collector"]
    C --> B1["Any OTLP backend"]
    A -->|"Microsoft OpenTelemetry Distro"| AZ["Azure Application Insights"]
    A2["ASP.NET Core app<br/>ADOT auto-instrumentation"] -->|"OTLP on port 4316"| CW["CloudWatch agent"]
    CW --> AS["CloudWatch Application Signals<br/>and X-Ray traces"]
```

## Set up OpenTelemetry in ASP.NET Core

Add the packages. The Hangfire instrumentation has no stable release yet, so it needs `--prerelease`.

```bash
dotnet add package OpenTelemetry.Extensions.Hosting
dotnet add package OpenTelemetry.Instrumentation.AspNetCore
dotnet add package OpenTelemetry.Instrumentation.Http
dotnet add package OpenTelemetry.Instrumentation.SqlClient
dotnet add package OpenTelemetry.Instrumentation.Runtime
dotnet add package OpenTelemetry.Exporter.OpenTelemetryProtocol
dotnet add package OpenTelemetry.Instrumentation.Hangfire --prerelease
```

| Package | Version checked on 2026/12/30 | Status |
| --- | --- | --- |
| OpenTelemetry.Extensions.Hosting, Instrumentation.AspNetCore, Instrumentation.Http, Instrumentation.SqlClient, Instrumentation.Runtime, Exporter.OpenTelemetryProtocol | 1.22.0 | Stable |
| OpenTelemetry.Instrumentation.Hangfire | 1.22.0-beta.1 | Beta |
| OpenTelemetry.Instrumentation.EntityFrameworkCore | 1.22.0-beta.1 | Beta |

Register OpenTelemetry in `Program.cs`.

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

`UseOtlpExporter` turns on the OTLP exporter for traces, metrics and logs in one call. It can be
called only once, and not together with the per-signal `AddOtlpExporter` methods. The default
protocol is gRPC on `localhost:4317`. HTTP/protobuf uses `localhost:4318`.

Point the exporter somewhere with environment variables. Nothing in the code changes per environment.

```bash
OTEL_SERVICE_NAME=orders-api
OTEL_RESOURCE_ATTRIBUTES=deployment.environment=staging
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4317
OTEL_EXPORTER_OTLP_PROTOCOL=grpc
```

## Trace Hangfire jobs

Call `AddHangfireInstrumentation()` in the process that enqueues jobs and in the Hangfire server. The
README says to do both. The job span then joins the trace of the request that enqueued it.

| Option | Default | Use |
| --- | --- | --- |
| `RecordException` | `false` | Record a job exception as a span event |
| `DisplayNameFunc` | `JOB {Type}.{Method}` | Rename the span, for example `JOB {job.Id}` |
| `Filter` | all jobs | Return `false` to skip a job. The README notes that child spans of a filtered job are not collected either |

The beta package also records workflow metrics such as `workflow.execution.duration`,
`workflow.execution.outcome` and `workflow.execution.errors`. The README marks these as based on a
draft convention that may change.

### Measured: one trace from request to job

A lab app on .NET 10 used Hangfire 1.8.25 with in-memory storage, server and client in one process,
and an in-memory exporter. `POST /orders` enqueued a job. The job called `GET /ping` through
`IHttpClientFactory`. The app then called `GET /boom`, which throws. Trace and span ids are cut to
8 and 6 characters. Some lines and tags are left out, including the client span of `GET /boom`.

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

What the run shows:

- The Hangfire span `JOB OrderJob.SendAsync` has the same trace id `0321cc95` as `POST /orders`, and
  its parent is the `POST /orders` server span. The job ran on a worker thread after the request had
  returned 202.
- The HTTP call made inside the job is a child of the job span.
- The failed request has status `Error` and `error.type=System.InvalidOperationException`. The
  ASP.NET Core instrumentation added no exception event by default.
- The metric exporter saw `http.server.request.duration`, `http.client.request.duration`,
  `dotnet.gc.collections`, `dotnet.thread_pool.queue.length`, `dotnet.exceptions` and 28 more.

The lab did not test separate client and server processes or SQL Server storage.

## Trace SQL calls

`AddSqlClientInstrumentation()` covers `Microsoft.Data.SqlClient` and `System.Data.SqlClient`. EF Core
on SQL Server runs its commands through `Microsoft.Data.SqlClient`, so those commands are traced too.
This section is sourced from the instrumentation README. It was not measured, because the lab had no
SQL Server.

| Item | Detail |
| --- | --- |
| Span attributes | `db.system.name`, `db.namespace`, `db.operation.name`, `db.query.summary`, `db.query.text`, `db.stored_procedure.name`, `db.response.status_code`, `error.type`, `server.address`, `server.port` |
| Metric | `db.client.operation.duration` histogram, in seconds |
| Query parameters | Off. `OTEL_DOTNET_EXPERIMENTAL_SQLCLIENT_ENABLE_TRACE_DB_QUERY_PARAMETERS=true` adds `db.query.parameter.<key>`. Parameters can hold personal data |
| Trace id in SQL Server | Off. `OTEL_DOTNET_EXPERIMENTAL_SQLCLIENT_ENABLE_TRACE_CONTEXT_PROPAGATION=true` sets `CONTEXT_INFO` per text command and costs one extra round trip |
| Known gap | `Microsoft.Data.SqlClient` 3.x does not work. Use 4.0 or later |

Older guides use `db.statement` and `SetDbStatementForText`. The current README uses `db.query.text`
and has no such option.

## Send to Azure Application Insights

For a new app, Microsoft Learn recommends the Microsoft OpenTelemetry Distro, package
`Microsoft.OpenTelemetry`. Apps already on `Azure.Monitor.OpenTelemetry.AspNetCore` need no change.
Do not initialize both distros in one app.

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

- The distro reads the connection string from `APPLICATIONINSIGHTS_CONNECTION_STRING`. Keep it out of
  source control.
- ASP.NET Core requests, HttpClient calls and SQL client queries are instrumented by the distro. Add
  Hangfire yourself, as above.
- `ExportTarget.AzureMonitor | ExportTarget.Otlp` sends to both Application Insights and an OTLP
  endpoint.
- The default sampling is rate-limited at 5 traces per second. Lower it on purpose, not by accident.
- Version 1.2.0 of the distro, with the Hangfire beta package added, compiled with 0 warnings. It was
  not run against a real Application Insights resource.

### Where to look in the Azure portal

1. Open the Application Insights resource.
2. Choose **Application map** to see each service and its dependencies, such as SQL and HTTP calls.
3. Under **Investigate**, choose **Performance** for slow operations or **Failures** for errors.
4. Choose an operation, then a sample, to open **Transaction diagnostics**. The Hangfire job appears
   under the request that enqueued it.
5. Under **Investigate**, choose **Search** to find one trace by time or by property.

## Send to AWS CloudWatch Application Signals

On AWS the documented path for .NET is the AWS Distro for OpenTelemetry (ADOT) .NET
auto-instrumentation plus the CloudWatch agent. It needs no code change. Application Signals builds
service metrics from traces and sends the traces to X-Ray.

| Item | Detail |
| --- | --- |
| Runtimes | .NET 8, 9, 10 and .NET Framework 4.6.2 or later |
| Platforms | Linux x64, Linux ARM64, Windows Server 2022 x64 |
| AWS SDK | Use AWS SDK for .NET V3. ADOT .NET does not support V4 |
| Agent port | The CloudWatch agent listens for OTLP over HTTP on 4316. X-Ray sampling uses 2000 |

### Steps on Amazon EC2

1. In the CloudWatch console, choose the Region your instances run in, such as ap-east-1 (Hong Kong)
   or ap-southeast-1 (Singapore). Enable Application Signals in the account.
2. In the IAM console, open the instance role. Choose **Add permissions**, **Attach policies**, and
   attach **CloudWatchAgentServerPolicy**.
3. Install the latest CloudWatch agent with this configuration, then start it.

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

4. Download the ADOT .NET auto-instrumentation release and set these variables before the app starts.
   This is the Linux example from the AWS guide.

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

On EKS, the CloudWatch Observability add-on injects the same agent through a pod annotation. See
[Enable your applications on Amazon EKS clusters](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/CloudWatch-Application-Signals-Enable-EKS.html).

The ADOT steps are sourced from the AWS guide and were not run. Hangfire spans under ADOT
auto-instrumentation were not tested. Check them on a test instance before you rely on them.

### Where to look in the CloudWatch console

1. Open the CloudWatch console in the same Region.
2. Under **Application Signals**, choose **Services** to see each service with its fault rate and
   latency.
3. Choose a service to open **Service detail** with its operations and dependencies.
4. Choose **Application Map** to see how services and dependencies connect.
5. Create a service level objective (SLO) on latency or availability for the routes that matter.

New services can take up to 10 minutes to appear. The default time filter is the past three hours.

## Sampling and cost

Every span costs money to store. Decide how much to keep.

| Method | Where it decides | Trade-off |
| --- | --- | --- |
| Head sampling | When the trace starts, for example 10% of trace ids | Cheap and simple. It can drop the one trace that failed |
| Tail sampling | After the spans finish, usually in the Collector | Can keep all errors and slow traces. Needs a Collector and memory |
| Azure distro default | 5 traces per second | Keeps cost flat under load |

The OpenTelemetry SDK default sampler is `parentbased_always_on`, which keeps everything. Set a ratio
with environment variables.

```bash
OTEL_TRACES_SAMPLER=parentbased_traceidratio
OTEL_TRACES_SAMPLER_ARG=0.1
```

`parentbased` keeps the decision of the caller. A Hangfire job then follows the sampling decision of
the request that enqueued it.

## Checklist

- [ ] Every service sets `service.name`, through code or `OTEL_SERVICE_NAME`.
- [ ] The request, HttpClient, SQL and Hangfire spans show in one trace.
- [ ] Connection strings and keys come from configuration or a secret store, not source code.
- [ ] Query parameters stay off unless the data is safe to store.
- [ ] Sampling is set on purpose, and errors are kept.
- [ ] Health check and static file routes are filtered if they flood the traces.
- [ ] Beta packages, such as the Hangfire instrumentation, are pinned to an exact version.
- [ ] Dashboards or SLOs cover latency, traffic, errors and saturation.

## References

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
