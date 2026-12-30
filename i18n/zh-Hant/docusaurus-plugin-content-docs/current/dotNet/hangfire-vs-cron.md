---
sidebar_position: 5
description: 按觸發方式、重試、重疊執行、錯過的排程、時區和基礎設施，比較 Hangfire 與 cron 工作（Linux cron、Windows 工作排程器、Kubernetes CronJob、EventBridge Scheduler、Azure Functions 計時器），決定應選用哪一種。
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

# Hangfire 還是 Cron 工作？

兩者都能按排程執行程式碼，分別在於由誰建立工作，以及執行失敗、重疊或錯過排程時會發生甚麼事。本頁把
Hangfire 週期性工作與五種常見的 cron 式排程器作比較，最後給出經驗法則。Hangfire 範例應用程式見
[在 ASP.NET Core 使用 Hangfire 執行背景工作](./hangfire.md)。

## 簡短答案

- **選用 cron 工作**：工作只由時間觸發，可以獨立作為指令碼、主控台應用程式或容器執行，而且失敗後可以等下一次排程或依賴平台的重試。
- **選用 Hangfire**：.NET 應用程式會在執行期間建立工作（因應請求、延遲之後、另一項工作之後），你需要自動重試和控制台，而且工作要用到應用程式的程式碼、DI 和資料庫。
- **兩者並用**：排程屬於平台，但工作屬於應用程式。由雲端排程器呼叫端點，端點再把工作加入 Hangfire 佇列。

## 決策流程

```mermaid
flowchart TD
  Q1{"應用程式會否在執行期間建立工作？（因應請求、延遲、串連）"}
  Q1 -->|"會"| HF["Hangfire"]
  Q1 -->|"不會，只按時間"| Q2{"工作是否需要應用程式的 .NET 程式碼、DI 和資料庫？"}
  Q2 -->|"否"| CRON["Cron 工作：cron、工作排程器、CronJob 或雲端排程器"]
  Q2 -->|"是"| Q3{"是否已有長期運作、配備持久 Hangfire 儲存的應用程式？"}
  Q3 -->|"是"| HF
  Q3 -->|"否"| Q4{"是否需要每次執行的重試、歷史記錄和控制台？"}
  Q4 -->|"是"| HFW["在 worker service 中執行 Hangfire"]
  Q4 -->|"否"| CRONAPP["由 cron 工作執行 .NET 主控台應用程式"]
```

## 各選項在失敗時的行為

大部分情況由此表決定。「沒有內建」表示需要自行加上。

| 排程器 | 失敗時重試 | 重疊執行 | 錯過的排程（排程器停機） | 時區 |
| --- | --- | --- | --- | --- |
| Hangfire 週期性工作 | 有。`AutomaticRetry`，預設 10 次 | `[DisableConcurrentExecution]`，盡力而為的鎖 | `MisfireHandling`。`Relaxed`（預設）執行一次，`Strict` 每個錯過的時間各執行一次，`Ignorable` 略過遲於 30 秒的執行 | 除非設定 `RecurringJobOptions.TimeZone`，否則為 UTC |
| Linux cron | 沒有內建 | 沒有內建。用 `flock` 包住指令 | 不會執行。夏令時間變動少於 3 小時時，cronie 會立即執行被跳過時段內的固定時間工作，在重複的時段內亦不會再執行一次。每小時或更頻繁執行的工作則按時鐘排程 | 系統時區，或 crontab 中的 `CRON_TZ` |
| Windows 工作排程器 | 「If the task fails, restart every」及重新啟動次數 | 「If the task is already running」規則。平行執行、排入佇列、不啟動新執行個體，或停止現有執行個體 | 「Run task as soon as possible after a scheduled start is missed」，延遲後才啟動（預設 10 分鐘） | 觸發程序的 `StartBoundary`，附帶 UTC 偏移，例如 `+08:00` |
| Kubernetes CronJob | 由 Job 的 `backoffLimit` 重試失敗的 Pod | `concurrencyPolicy`。`Allow`（預設）、`Forbid` 或 `Replace` | 只啟動最近一次錯過的執行。`startingDeadlineSeconds` 會略過太遲的執行 | `.spec.timeZone`，否則為 kube-controller-manager 的時區 |
| Amazon EventBridge Scheduler | 重試政策。最多 185 次重試、最長 24 小時，之後可送往 SQS 死信佇列 | 沒有內建。傳遞為至少一次 | 無伺服器，沒有會停機的排程主機 | 每個排程的 `ScheduleExpressionTimezone` |
| Azure Functions 計時器觸發程序 | 預設沒有。可加上函式層級的重試政策，例如 `[FixedDelayRetry]` | 只有一個執行個體執行計時器，上一次執行未完成時不會再次觸發 | `UseMonitor` 會保存排程記錄。遲到的執行 `IsPastDue = true` | UTC，或 `WEBSITE_TIME_ZONE` 應用程式設定（Linux Consumption 及 Flex Consumption 不支援） |

表中有兩點容易誤解。

- crontab(5) 沒有定義重試或鎖的設定，所以 cron 工作常以 `flock`（在指令執行期間持有檔案鎖）和重試迴圈包住。
- 沒有任何選項保證只執行一次。Kubernetes 指 CronJob 每個排程「大約一次」建立 Job，EventBridge Scheduler 至少傳遞一次，Hangfire 亦會重試因當機而中斷的工作。每項排程工作都必須可以安全地執行兩次。

## 與應用程式的配合

| | Hangfire | Cron 工作 |
| --- | --- | --- |
| 觸發方式 | 時間、應用程式程式碼（`Enqueue`、`Schedule`、`ContinueJobWith`）及控制台 | 只有時間，另可從主控台或 CLI 手動執行 |
| 執行內容 | .NET 應用程式或 worker service 中的公開方法 | 任何執行檔、指令碼或容器 |
| 需要 | 持久儲存（SQL Server、PostgreSQL、Redis）和長期運作的伺服器處理程序 | 一部主機、一個叢集或一項雲端服務 |
| 可見度 | 控制台列出成功、失敗和重試中的工作及其參數 | 日誌、結束代碼和平台指標 |
| 排程存放於 | 應用程式程式碼，隨應用程式部署 | crontab、工作 XML、Kubernetes YAML 或基礎設施即程式碼 |
| 資源 | 與應用程式共用 CPU 和記憶體 | 獨立的處理程序、Pod 或函式 |
| 成本 | 在已付費的應用程式內執行 | 無伺服器選項閒置時不收費 |

### 以下情況選用 Hangfire

- 工作由使用者操作或其他工作啟動，而不只是由時鐘啟動。
- 你需要重試、失敗工作清單和「Requeue」按鈕，又不想自行開發。
- 工作要用到應用程式的服務、`DbContext` 和設定，並應隨應用程式一同發佈。
- 應用程式本身已長期運作，背後有 SQL Server、PostgreSQL 或 Redis。

### 以下情況選用 cron 工作

- 工作是獨立的指令碼、資料庫維護步驟或容器。
- 應用程式會縮減至零、在無伺服器平台上執行，或寄存於 IIS 而應用程式集區可能在閒置時停止。週期性工作只會在 Hangfire 伺服器運作時觸發。
- 工作負載很重，不應與網頁請求爭奪 CPU 和記憶體。
- 營運團隊已在 Kubernetes、EventBridge 或工作排程器中管理排程。
- 程式碼庫不是 .NET。

## 兩者並用

讓平台負責時鐘，Hangfire 負責工作。EventBridge Scheduler、Kubernetes CronJob 或 Azure Functions
計時器呼叫一個需要驗證的端點，端點再把工作加入佇列。應用程式保留重試、DI 和控制台，而應用程式縮減時排程依然有效。

```csharp
// Called by the external scheduler. Do not also register the same work
// as a Hangfire recurring job, or it runs twice.
app.MapPost("/internal/jobs/nightly-cleanup", (IBackgroundJobClient jobs) =>
{
    var id = jobs.Enqueue<IReportService>(s => s.CleanupAsync());
    return Results.Accepted(value: new { id });
}).RequireAuthorization("scheduler");
```

`"scheduler"` 代表你為呼叫方定義的授權政策，例如 API 金鑰或雲端供應商發出的權杖。

## Hangfire 錯過的排程：實測

`RecurringJobOptions.MisfireHandling` 決定排定時間沒有伺服器運作時 Hangfire 的處理方式，預設為 `Relaxed`。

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

Hangfire 1.8 已將 `RecurringJobOptions.QueueName` 標為過時。請如上例把佇列作為第二個參數傳入。

為驗證三種模式，以一個主控台應用程式登錄三個每分鐘執行的週期性工作（每種模式一個），並在數分鐘後才啟動 `BackgroundJobServer`。環境為 .NET 10、Hangfire 1.8.25 及記憶體儲存。此次伺服器於 UTC 04:09:40 啟動，期間錯過了 04:07、04:08 及 04:09 三個排定時間。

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

- `Strict` 每個錯過的時間各執行一次。適用於每次都不可遺漏的工作，例如每日計費。
- `Relaxed` 只執行一次。適用於清理工作，補執行一次已足夠。
- `Ignorable` 沒有執行，所以日誌中沒有它的 RESULT 行。適用於延遲發送即屬錯誤的工作，例如上午 9 時的提醒。

`Ignorable` 並非「略過所有遲到的執行」。若排定時間距今不超過 2 × `SchedulePollingInterval`（預設為 30 秒），排程器仍會建立工作。在較早的一次測試中，伺服器於排定時間後 6 秒啟動，`Ignorable` 便執行了一次。

## 任何排程工作的檢查清單

- [ ] 工作可以安全地執行兩次。使用冪等鍵，或先檢查「是否已完成」。
- [ ] 明確設定時區。避免使用夏令時間切換時會被跳過或重複的時間。
- [ ] 已決定重疊時的處理：允許、略過或取代。
- [ ] 執行失敗會發出警報，而不只是寫一行日誌。
- [ ] 工作有時間上限，卡住的執行不會阻擋下一次。
- [ ] 知道如何手動執行：Hangfire **Recurring Jobs** 頁面的「Trigger now」、工作排程器的 **Run**，或對 CronJob 使用 `kubectl create job --from=cronjob/<name> <job-name>`。

## 圖形介面中的設定位置

- **Windows 工作排程器**：工作內容的 **Settings** 索引標籤，包括「Run task as soon as possible after a scheduled start is missed」、「If the task fails, restart every」及「If the task is already running, then the following rule applies」。此處列出英文介面的名稱，中文版 Windows 的字眼未經核實。
- **EventBridge Scheduler 主控台**：**Create schedule**，然後到 **Settings** 頁面，重試政策、事件最長保留時間和死信佇列都在此設定。
- **Hangfire 控制台**：**Recurring Jobs** 列出每項工作的 CRON、時區、下次執行時間及 **Trigger now** 按鈕。**Retries** 和 **Failed** 顯示需要處理的執行。

## 參考資料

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
