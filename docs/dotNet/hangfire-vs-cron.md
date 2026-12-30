---
sidebar_position: 5
description: How to choose between Hangfire and a cron job (Linux cron, Windows Task Scheduler, Kubernetes CronJob, EventBridge Scheduler, Azure Functions timer) by trigger type, retries, overlap, missed runs, time zones and infrastructure.
author: ShigureDD
tags:
  - .net
  - ASP.NET Core
  - Hangfire
keywords:
  - hangfire vs cron
  - hangfire vs cron job
  - hangfire vs kubernetes cronjob
  - hangfire vs task scheduler
  - hangfire misfire handling
  - MisfireHandlingMode
  - eventbridge scheduler retry
  - azure functions timer trigger retry
last_update:
  date: 2026/12/30 GMT+8
  author: ShigureDD
---

# Hangfire or a Cron Job?

Both run code on a schedule. They differ in who creates the work and what happens when a run fails,
overlaps or is missed. This page compares a Hangfire recurring job with five common cron-style
schedulers and ends with a rule of thumb. The Hangfire example app is in
[Hangfire Background Jobs](./hangfire.md).

## Short answer

- **Pick a cron job** when the work is triggered by time only, can run as its own script, console
  app or container, and a failed run can wait for the next schedule or for the platform's retries.
- **Pick Hangfire** when your .NET app creates jobs at run time (on a request, after a delay, after
  another job), you want automatic retries and a dashboard, and the jobs need the app's code, DI and
  database.
- **Use both** when the schedule belongs to the platform but the work belongs to the app. A cloud
  scheduler calls an endpoint and the endpoint enqueues a Hangfire job.

## Decision flow

```mermaid
flowchart TD
  Q1{"Does app code create jobs at run time? (on request, delayed, chained)"}
  Q1 -->|"Yes"| HF["Hangfire"]
  Q1 -->|"No, time only"| Q2{"Does the work need the app's .NET code, DI and database?"}
  Q2 -->|"No"| CRON["Cron job: cron, Task Scheduler, CronJob or a cloud scheduler"]
  Q2 -->|"Yes"| Q3{"Is an always-on app with durable Hangfire storage already running?"}
  Q3 -->|"Yes"| HF
  Q3 -->|"No"| Q4{"Do you need retries, history and a dashboard per run?"}
  Q4 -->|"Yes"| HFW["Hangfire in a worker service"]
  Q4 -->|"No"| CRONAPP["Cron job that runs a .NET console app"]
```

## What each option does on failure

The table is the part that decides most cases. "Not built in" means you have to add it yourself.

| Scheduler | Retry on failure | Overlapping runs | Missed run (scheduler was down) | Time zone |
| --- | --- | --- | --- | --- |
| Hangfire recurring job | Yes. `AutomaticRetry`, 10 attempts by default | `[DisableConcurrentExecution]`, a best-effort lock | `MisfireHandling`. `Relaxed` (default) runs once, `Strict` runs every missed occurrence, `Ignorable` skips runs more than 30 seconds late | UTC unless `RecurringJobOptions.TimeZone` is set |
| Linux cron | Not built in | Not built in. Wrap the command in `flock` | Not run. For a DST change of under 3 hours, cronie runs fixed-time jobs from the skipped hour at once and does not run them twice in a repeated hour. Jobs that run hourly or more often follow the clock | System zone, or `CRON_TZ` in the crontab |
| Windows Task Scheduler | "If the task fails, restart every" with a restart count | "If the task is already running" policy. Run in parallel, queue, do not start a new instance, or stop the existing one | "Run task as soon as possible after a scheduled start is missed", started after a delay (10 minutes by default) | The trigger's `StartBoundary`, which carries a UTC offset such as `+08:00` |
| Kubernetes CronJob | The Job's `backoffLimit` retries failed Pods | `concurrencyPolicy`. `Allow` (default), `Forbid` or `Replace` | Starts the most recent missed run. `startingDeadlineSeconds` skips runs that are too late | `.spec.timeZone`, otherwise the kube-controller-manager's zone |
| Amazon EventBridge Scheduler | Retry policy. Up to 185 retries within up to 24 hours, then an optional SQS dead-letter queue | Not built in. Delivery is at least once | Serverless, so there is no scheduler host to go down | `ScheduleExpressionTimezone` per schedule |
| Azure Functions timer trigger | Not by default. Add a function-level retry policy such as `[FixedDelayRetry]` | Only one instance runs the timer, and it does not fire again while a run is still going | `UseMonitor` persists occurrences. A late run has `IsPastDue = true` | UTC, or the `WEBSITE_TIME_ZONE` app setting (not on Linux Consumption or Flex Consumption) |

Two rows of the table are easy to misread.

- crontab(5) defines no retry or lock setting. That is why cron jobs are often wrapped in
  `flock`, which holds a file lock while the command runs, and in a retry loop.
- No option guarantees exactly once. Kubernetes says a CronJob creates a Job "approximately once"
  per schedule, EventBridge Scheduler delivers at least once, and Hangfire retries a job that was cut
  off by a crash. Make every scheduled job safe to run twice.

## How they fit an app

| | Hangfire | Cron job |
| --- | --- | --- |
| Triggers | Time, app code (`Enqueue`, `Schedule`, `ContinueJobWith`) and the dashboard | Time only, plus a manual run from the console or CLI |
| What runs | A public method in your .NET app or worker service | Any executable, script or container |
| Needs | Durable storage (SQL Server, PostgreSQL, Redis) and a server process that is always running | A host, a cluster or a cloud service |
| Visibility | Dashboard with succeeded, failed and retrying jobs and their arguments | Logs, exit codes and platform metrics |
| Schedule lives in | App code, deployed with the app | crontab, task XML, Kubernetes YAML or infrastructure as code |
| Resources | Shares CPU and memory with the app | Its own process, Pod or function |
| Cost | Runs inside an app you already pay for | Serverless options cost nothing while idle |

### Pick Hangfire when

- Jobs start from user actions or other jobs, not only from the clock.
- You want retries, a failed-job list and a "Requeue" button without building them.
- The job uses the app's services, `DbContext` and configuration, and should ship with the app.
- The app already runs all the time with SQL Server, PostgreSQL or Redis behind it.

### Pick a cron job when

- The task is a standalone script, a database maintenance step or a container.
- The app is scaled to zero, runs on serverless, or is hosted in IIS where the app pool can stop
  when idle. A recurring job only fires while a Hangfire server is running.
- The job is heavy and should not compete with web requests for CPU and memory.
- Ops already manage schedules in Kubernetes, EventBridge or Task Scheduler.
- The codebase is not .NET.

## Use both

Let the platform own the clock and Hangfire own the work. EventBridge Scheduler, a Kubernetes
CronJob or an Azure Functions timer calls an authenticated endpoint, and the endpoint enqueues a
job. The app keeps retries, DI and the dashboard, and the schedule survives the app being scaled
down.

```csharp
// Called by the external scheduler. Do not also register the same work
// as a Hangfire recurring job, or it runs twice.
app.MapPost("/internal/jobs/nightly-cleanup", (IBackgroundJobClient jobs) =>
{
    var id = jobs.Enqueue<IReportService>(s => s.CleanupAsync());
    return Results.Accepted(value: new { id });
}).RequireAuthorization("scheduler");
```

`"scheduler"` stands for an authorization policy you define for the caller, for example an API key
or a token from the cloud provider.

## Missed runs in Hangfire, measured

`RecurringJobOptions.MisfireHandling` decides what Hangfire does when no server was running at the
scheduled time. The default is `Relaxed`.

```csharp title="MisfireDemo.cs"
using Hangfire;

public static class MisfireDemo
{
    public static void Register(IRecurringJobManager recurring)
    {
        recurring.AddOrUpdate<IReportService>(
            "nightly-cleanup",
            "critical",                     // queue
            s => s.CleanupAsync(),
            Cron.Daily(2),
            new RecurringJobOptions
            {
                TimeZone = TimeZoneInfo.FindSystemTimeZoneById("Asia/Hong_Kong"),
                MisfireHandling = MisfireHandlingMode.Ignorable,
            });
    }
}

public interface IReportService
{
    Task CleanupAsync();
}
```

`RecurringJobOptions.QueueName` is obsolete in Hangfire 1.8. Pass the queue as the second argument,
as above.

To check the three modes, a console app registered three every-minute recurring jobs, one per
mode, and started a `BackgroundJobServer` only after a few minutes. It used Hangfire 1.8.25 with
in-memory storage on .NET 10. In this run the server started at 04:09:40 UTC, so three occurrences
(04:07, 04:08 and 04:09) had been missed.

```text
04:06:31 registered 3 jobs, no server for 150 s
04:09:40 starting server
04:09:40 ran Relaxed
04:09:40 ran Strict
04:09:40 ran Strict
04:09:40 ran Strict
04:09:55 server stopped
RESULT Relaxed: 1 run(s)
RESULT Strict: 3 run(s)
```

- `Strict` ran once per missed occurrence. Use it when every run counts, such as daily billing.
- `Relaxed` ran once. Use it for cleanup, where one catch-up run is enough.
- `Ignorable` did not run, so the log has no RESULT line for it. Use it for sends that are wrong when late, such as a 9 am reminder.

`Ignorable` is not "skip every late run". The scheduler still creates the job when the occurrence is
at most 2 × `SchedulePollingInterval` old, which is 30 seconds by default. In an earlier run the
server started 6 seconds after an occurrence, and `Ignorable` ran once.

## Checklist for any scheduled job

- [ ] The job is safe to run twice. Use an idempotency key or check "already done" first.
- [ ] The time zone is set explicitly. Avoid times that a DST change skips or repeats.
- [ ] Overlap is decided: allow, skip or replace.
- [ ] A failed run raises an alert, not only a log line.
- [ ] The job has a time limit, so a hung run does not block the next one.
- [ ] You know how to run it by hand: "Trigger now" on the Hangfire **Recurring Jobs** page,
  **Run** in Task Scheduler, or `kubectl create job --from=cronjob/<name> <job-name>` for a CronJob.

## Where the settings are in the GUI

- **Windows Task Scheduler**: task properties, **Settings** tab. "Run task as soon as possible after
  a scheduled start is missed", "If the task fails, restart every" and "If the task is already
  running, then the following rule applies".
- **EventBridge Scheduler console**: **Create schedule**, then the **Settings** page. Retry policy,
  maximum age of the event and the dead-letter queue are there.
- **Hangfire dashboard**: **Recurring Jobs** lists each job with its CRON, time zone, next run and a
  **Trigger now** button. **Retries** and **Failed** show runs that need attention.

## References

- [Hangfire: Performing Recurrent Tasks](https://docs.hangfire.io/en/latest/background-methods/performing-recurrent-tasks.html)
- [Hangfire source: MisfireHandlingMode](https://github.com/HangfireIO/Hangfire/blob/main/src/Hangfire.Core/MisfireHandlingMode.cs)
- [Hangfire source: RecurringJobEntity (ScheduleNext)](https://github.com/HangfireIO/Hangfire/blob/main/src/Hangfire.Core/RecurringJobEntity.cs)
- [Hangfire source: RecurringJobOptions](https://github.com/HangfireIO/Hangfire/blob/main/src/Hangfire.Core/RecurringJobOptions.cs)
- [Hangfire: Throttling (DisableConcurrentExecution)](https://docs.hangfire.io/en/latest/background-processing/throttling.html)
- [Hangfire: Dealing with Exceptions (AutomaticRetry)](https://docs.hangfire.io/en/latest/background-processing/dealing-with-exceptions.html)
- [crontab(5) manual page](https://man7.org/linux/man-pages/man5/crontab.5.html)
- [cron(8) manual page (Daylight Saving Time)](https://man7.org/linux/man-pages/man8/cron.8.html)
- [Kubernetes: CronJob](https://kubernetes.io/docs/concepts/workloads/controllers/cron-jobs/)
- [Amazon EventBridge Scheduler User Guide: What is EventBridge Scheduler?](https://docs.aws.amazon.com/scheduler/latest/UserGuide/what-is-scheduler.html)
- [EventBridge Scheduler API: RetryPolicy](https://docs.aws.amazon.com/scheduler/latest/APIReference/API_RetryPolicy.html)
- [EventBridge Scheduler API: CreateSchedule (ScheduleExpressionTimezone)](https://docs.aws.amazon.com/scheduler/latest/APIReference/API_CreateSchedule.html)
- [Azure Functions: Timer trigger](https://learn.microsoft.com/en-us/azure/azure-functions/functions-bindings-timer)
- [Azure Functions: Error handling and retries](https://learn.microsoft.com/en-us/azure/azure-functions/functions-bindings-error-pages)
- [Task Scheduler: TaskSettings.MultipleInstances](https://learn.microsoft.com/en-us/windows/win32/taskschd/tasksettings-multipleinstances)
- [Task Scheduler: TaskSettings.StartWhenAvailable](https://learn.microsoft.com/en-us/windows/win32/taskschd/tasksettings-startwhenavailable)
- [Task Scheduler: TaskSettings.RestartCount](https://learn.microsoft.com/en-us/windows/win32/taskschd/tasksettings-restartcount)
- [Task Scheduler: Trigger.StartBoundary](https://learn.microsoft.com/en-us/windows/win32/taskschd/trigger-startboundary)
- [flock(1) manual page](https://man7.org/linux/man-pages/man1/flock.1.html)
- [Kubernetes: Jobs (backoffLimit)](https://kubernetes.io/docs/concepts/workloads/controllers/job/)
