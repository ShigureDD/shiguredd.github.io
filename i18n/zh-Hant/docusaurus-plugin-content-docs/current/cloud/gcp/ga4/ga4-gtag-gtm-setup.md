---
sidebar_position: 2
description: "使用 gtag.js、Google Tag Manager、Consent Mode v2、DebugView、SPA 頁面瀏覽及 Docusaurus plugin-google-gtag 設定 GA4 的參考筆記。"
author: ShigureDD
tags:
  - GCP
  - GA4
  - GTM
  - Docusaurus
keywords:
  - GA4
  - gtag.js
  - Google Tag Manager
  - Consent Mode v2
  - DebugView
  - SPA
  - anonymizeIP
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# gtag.js 與 GTM 設定

透過 `gtag.js` 或 Google Tag Manager (GTM) 安裝並驗證 Google Analytics 4 (GA4) 的參考筆記，以及本網站的設定方式。

## 方式一：直接使用 `gtag.js` 程式碼片段

在 `<head>` 載入 Google 代碼指令碼並填入網站串流的評估 ID（`G-XXXXXXXXXX`）：

```html
<script async src="https://www.googletagmanager.com/gtag/js?id=G-XXXXXXXXXX"></script>
<script>
  window.dataLayer = window.dataLayer || [];
  function gtag(){dataLayer.push(arguments);}
  gtag('js', new Date());
  gtag('config', 'G-XXXXXXXXXX');
</script>
```

發送自訂事件：

```javascript
gtag('event', 'select_content', {
  content_type: 'article',
  content_id: 'ga4-setup',
});
```

## 方式二：Google Tag Manager (GTM)

當需要管理多個追蹤碼或行銷像素時：

1. 在網站安裝 GTM 容器程式碼片段。
2. 在 GTM 建立 **Google 代碼（Google Tag）**，填入 GA4 評估 ID，並設定觸發條件為 **Initialization - All Pages**。若使用 Consent Mode，請將 CMP 或預設同意狀態代碼設定在 **Consent Initialization - All Pages** 觸發，確保在 Google 代碼執行前已設定預設值。
3. 針對推入 `window.dataLayer` 的自訂事件，建立對應的 **Google Analytics: GA4 事件**代碼。

## Consent Mode v2

Consent Mode v2 會根據使用者的同意選擇調整 Google 代碼行為（自 2024 年 3 月起，依 Google 歐盟使用者同意政策，EEA、英國與瑞士流量必須使用）。除原有的 `ad_storage` 與 `analytics_storage` 外，v2 新增了 `ad_user_data` 與 `ad_personalization`。

請在載入 Google 代碼**之前**設定預設同意狀態：

```javascript
window.dataLayer = window.dataLayer || [];
function gtag(){dataLayer.push(arguments);}

gtag('consent', 'default', {
  ad_storage: 'denied',
  ad_user_data: 'denied',
  ad_personalization: 'denied',
  analytics_storage: 'denied',
  wait_for_update: 500,
});
```

當使用者透過同意管理平台（CMP）授權後，再呼叫 `gtag('consent', 'update', { ... })`。

## 單頁應用程式（SPA）

SPA 透過瀏覽器 History API 切換路由而不會重新載入整頁：

- 啟用**加強型評估**後，GA4 會監聽瀏覽器歷史記錄變更（`Page changes based on browser history events`），在路由切換時自動發送 `page_view` 事件。
- 若框架在路由切換後才非同步更新 `document.title`，或停用了加強型評估的歷史記錄追蹤，則需在導覽完成後手動發送 `page_view`。

## 使用 `DebugView` 排錯

在 GA4（**管理 > DebugView**）可即時檢視傳入的事件與參數。可透過以下任一方式啟用除錯模式：

- **GTM 預覽模式** — 預覽時會自動附加 `debug_mode: true`。
- **Google Analytics Debugger** Chrome 擴充功能 — 在任何頁面切換除錯模式。
- **在 `gtag.js` 明確傳入參數**：

```javascript
gtag('config', 'G-XXXXXXXXXX', { debug_mode: true });
```

## IP 匿名化與本網站的 Docusaurus 設定

在 Universal Analytics 中，隱藏 IP 需要傳入 `anonymize_ip: true`。而在 **GA4** 中，IP 匿名化已預設啟用且無法停用——GA4 會在收集時直接捨棄 IP 位址，不會寫入或儲存於磁碟，因此手動設定 `anonymize_ip` 在 GA4 已不再需要。

本 Docusaurus 網站於 `docusaurus.config.ts` 透過 `@docusaurus/plugin-google-gtag` 啟用 GA4（在插件選項中設定 `trackingID` 與 `anonymizeIP: true`），會在用戶端 SPA 路由切換時自動處理追蹤。

## 參考資料

- [設定 Google 代碼 (gtag.js)](https://developers.google.com/tag-platform/gtagjs/install)
- [Consent Mode 概覽](https://developers.google.com/tag-platform/security/guides/consent)
- [GA4 中的 DebugView](https://support.google.com/analytics/answer/7201382)
- [Docusaurus `@docusaurus/plugin-google-gtag`](https://docusaurus.io/docs/api/plugins/@docusaurus/plugin-google-gtag)
