---
sidebar_position: 1
description: "Google Analytics 4 (GA4) 資料模型參考筆記：帳戶、資源、資料串流、事件類型、參數、使用者屬性、重要事件、配額限制與資料保留期限。"
author: ShigureDD
tags:
  - GCP
  - GA4
  - Analytics
keywords:
  - GA4
  - Google Analytics 4
  - Data Model
  - Events
  - Custom Dimensions
  - Key Events
  - Data Retention
last_update:
  date: 2026/12/16 GMT+8
  author: ShigureDD
---

# GA4 資料模型

整理自 Google Analytics 官方文件的 Google Analytics 4 (GA4) 帳戶、資料串流、事件、維度與資料保留架構摘要。

## 階層結構：帳戶、資源與資料串流

1. **帳戶（Account）** — 最頂層的管理容器，用於管理帳單、存取權限及一個或多個資源。
2. **資源（Property）** — 資料處理與報表單位，在此設定時區、幣別、資料保留期限、BigQuery 連結及使用者權限。
3. **資料串流（Data Streams）** — 將資料傳送至資源的來源（網站、iOS 應用程式或 Android 應用程式）。單一 GA4 資源可同時結合網站與應用程式資料串流以進行跨平台分析。

## 事件導向模型（Event-Driven Model）

不同於 Universal Analytics（將點擊區分為網頁瀏覽、事件與交易），GA4 將所有互動都記錄為附帶**參數（Parameters）**的**事件（Event）**。

GA4 將事件分為四個類別：

| 類別 | 說明 | 範例 |
| --- | --- | --- |
| **自動收集事件** | 安裝 Google 代碼或 Firebase SDK 後預設發送 | `session_start`、`first_visit`、`user_engagement` |
| **加強型評估事件** | 可在管理介面開關的網站串流事件，無需額外程式碼 | `page_view`、`scroll`、`click`（外連）、`file_download`、`view_search_results` |
| **建議事件** | Google 為常見業務場景（如電子商務）定義的事件名稱與參數 | `login`、`sign_up`、`purchase`、`search` |
| **自訂事件** | 自行定義的事件，用於追蹤上述未涵蓋的互動 | `docs_feedback_submit`、`code_copy` |

## 參數、使用者屬性與重要事件

- **事件參數（Event parameters）** — 隨事件傳送的鍵值對，用於補充上下文（例如 `page_location`、`page_title` 或自訂參數）。若要在標準報表與「探索」中使用自訂參數，必須將其註冊為**自訂維度**或**自訂指標**。
- **使用者屬性（User properties）** — 描述使用者群體的特徵（例如帳戶等級或偏好語言），設定後會持續套用於後續事件。
- **重要事件（Key events，前稱「轉換」）** — 標記為重要商業行為的事件（例如 `sign_up` 或 `purchase`）。將事件標記為重要事件只會從啟用後開始生效。

## 自訂維度配額與資料保留期限

**標準版（免費）**與 **Analytics 360** 資源的上限有所不同：

| 配額／設定 | 標準版資源 | Analytics 360 |
| --- | --- | --- |
| 事件範圍自訂維度 | 50 | 125 |
| 使用者範圍自訂維度 | 25 | 100 |
| 項目範圍自訂維度 | 10 | 25 |
| 每個資源的重要事件數 | 30 | 50 |
| 事件與使用者資料保留期限 | 2 個月或 14 個月 | 最高 50 個月 |

官方限制備註：

- 封存／刪除自訂維度以釋放名額後，需等待 **48 小時**才能重用該名額。
- **資料保留期限**決定事件層級與使用者層級資料（含重要事件）在被刪除前可供**「探索（Explorations）」**查詢的時間長度。標準彙總報表不受此期限影響。

## 參考資料

- [GA4 Events 概覽](https://developers.google.com/analytics/devguides/collection/ga4/events)
- [GA4 自訂維度與指標](https://support.google.com/analytics/answer/10075209)
- [GA4 資料保留](https://support.google.com/analytics/answer/7667196)
