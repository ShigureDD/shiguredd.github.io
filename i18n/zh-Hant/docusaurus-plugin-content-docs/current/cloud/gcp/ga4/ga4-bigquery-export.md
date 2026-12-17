---
sidebar_position: 3
description: "將 GA4 資料匯出至 Google BigQuery 的參考筆記：每日匯出與串流匯出、資料表結構、UNNEST(event_params) SQL 範例、限制與成本控制。"
author: ShigureDD
tags:
  - GCP
  - GA4
  - BigQuery
  - SQL
keywords:
  - GA4
  - BigQuery
  - Export
  - UNNEST
  - event_params
  - events_intraday
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# GA4 BigQuery 匯出

將 Google Analytics 4 (GA4) 連結至 BigQuery、理解匯出結構及使用 `UNNEST` 查詢 `event_params` 的參考筆記。

## 連結運作方式

在 GA4（**管理 > 產品連結 > BigQuery 連結**）中，將 GA4 資源連接至 GCP 專案並選擇資料集位置（例如 `asia-east2` 或 `asia-southeast1`）。GA4 會在 BigQuery 建立名為 `analytics_<PROPERTY_ID>` 的資料集。

```mermaid
flowchart LR
    WEB[Web / App Stream] --> GA4[GA4 Property]
    GA4 -->|Daily batch| DAILY[(events_YYYYMMDD)]
    GA4 -->|Streaming| INTRADAY[(events_intraday_YYYYMMDD)]
```

## 每日匯出 vs. 串流匯出

| 項目 | 每日匯出（`events_YYYYMMDD`） | 串流匯出（`events_intraday_YYYYMMDD`） |
| --- | --- | --- |
| **延遲** | 每日一次（完整單日批次） | 近即時（持續寫入） |
| **標準版資源上限** | **每日 1,000,000 個事件** | 無每日事件數上限 |
| **Analytics 360 上限** | **每日 20,000,000,000 個事件** | 無每日事件數上限 |
| **BigQuery 寫入費用** | 免費（批次載入） | 需支付串流寫入費用（每 GB \$0.05） |
| **歸因資料完整度** | 完整填充使用者／工作階段流量來源欄位 | 部分使用者／工作階段歸因欄位在每日資料表完成前尚未齊全 |

備註：`events_intraday_YYYYMMDD` 會在當日持續更新，待最終的 `events_YYYYMMDD` 資料表產生後取代。進行獲客與歸因分析時，應查詢 `events_YYYYMMDD`。

- 若標準版資源持續超過每日匯出 1,000,000 個事件的上限，GA4 會暫停每日匯出，且暫停期間的日子不會補發。可在 BigQuery 連結設定中排除部分資料串流或特定事件，或改用串流匯出，以維持在上限之內。
- Analytics 360 資源另可啟用 **Fresh Daily** 匯出，提早在當日產生每日資料表並每小時更新。

## 資料表結構與使用 `UNNEST` 查詢 `event_params`

GA4 匯出資料表的每一列代表單一**事件（Event）**。參數儲存於 `event_params`，屬於**重複的 `RECORD`（`ARRAY<STRUCT>`）**，每個元素包含：

- `key`（`STRING`）
- `value.string_value`（`STRING`）
- `value.int_value`（`INT64`）
- `value.float_value`（`FLOAT64`）
- `value.double_value`（`FLOAT64`）

由於 `event_params` 屬於巢狀重複結構，需使用 `UNNEST` 擷取數值：

### 純量副查詢模式（建議用於擷取特定鍵值）

使用純量副查詢可避免像 `CROSS JOIN UNNEST` 一樣使資料列數倍增：

```sql
SELECT
  event_date,
  event_name,
  event_timestamp,
  (SELECT value.string_value FROM UNNEST(event_params) WHERE key = 'page_location') AS page_location,
  (SELECT value.int_value FROM UNNEST(event_params) WHERE key = 'ga_session_id') AS ga_session_id
FROM
  `your-project.analytics_PROPERTY_ID.events_*`
WHERE
  _TABLE_SUFFIX BETWEEN '20261201' AND '20261215'
  AND event_name = 'page_view'
LIMIT 100;
```

### 可重用的 `TEMP FUNCTION` 模式

```sql
CREATE TEMP FUNCTION GetStringParam(
  params ARRAY<STRUCT<
    key STRING,
    value STRUCT<string_value STRING, int_value INT64, float_value FLOAT64, double_value FLOAT64>
  >>,
  param_name STRING
) AS (
  (SELECT value.string_value FROM UNNEST(params) WHERE key = param_name)
);

SELECT
  GetStringParam(event_params, 'page_location') AS page_location,
  COUNT(*) AS views
FROM
  `your-project.analytics_PROPERTY_ID.events_*`
WHERE
  _TABLE_SUFFIX = '20261215'
  AND event_name = 'page_view'
GROUP BY
  page_location
ORDER BY
  views DESC;
```

## 成本與查詢護欄

- **查詢萬用字元資料表 `events_*` 時務必過濾 `_TABLE_SUFFIX`**；若無過濾，BigQuery 會掃描資料集內所有歷史每日資料表。
- **只選取需要的欄位** — BigQuery 採用欄式儲存，避免 `SELECT *` 可有效減少掃描位元組數。
- 除非確實需要當日即時營運查詢，否則**僅啟用每日匯出**，以避免串流寫入費用。

## 參考資料

- [GA4 BigQuery Export](https://support.google.com/analytics/answer/9358801)
- [GA4 BigQuery 匯出結構](https://support.google.com/analytics/answer/7029846)
