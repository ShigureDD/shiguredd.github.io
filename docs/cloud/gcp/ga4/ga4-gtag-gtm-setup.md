---
sidebar_position: 2
description: Reference notes on setting up GA4 with gtag.js, Google Tag Manager, Consent Mode v2, DebugView, SPA page views, and Docusaurus plugin-google-gtag.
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

# gtag.js & GTM Setup

Reference notes on installing and verifying Google Analytics 4 (GA4) via `gtag.js` or Google Tag Manager (GTM), plus how this site configures it.

## Option 1: Direct `gtag.js` Snippet

Load the Google tag script in `<head>` with your web stream Measurement ID (`G-XXXXXXXXXX`):

```html
<script async src="https://www.googletagmanager.com/gtag/js?id=G-XXXXXXXXXX"></script>
<script>
  window.dataLayer = window.dataLayer || [];
  function gtag(){dataLayer.push(arguments);}
  gtag('js', new Date());
  gtag('config', 'G-XXXXXXXXXX');
</script>
```

To send a custom event:

```javascript
gtag('event', 'select_content', {
  content_type: 'article',
  content_id: 'ga4-setup',
});
```

## Option 2: Google Tag Manager (GTM)

When managing multiple tags or marketing pixels:

1. Install the GTM container snippet on the site.
2. Create a **Google Tag** in GTM with your GA4 Measurement ID and trigger it on **Initialization - All Pages**. When using Consent Mode, fire the CMP or consent default tag on **Consent Initialization - All Pages** so defaults are set before the Google tag runs.
3. Add **Google Analytics: GA4 Event** tags triggered by custom events pushed to `window.dataLayer`.

## Consent Mode v2

Consent Mode v2 adjusts tag behavior based on user consent choices (required for EEA, UK and Swiss traffic under Google's EU user consent policy since March 2024). In addition to `ad_storage` and `analytics_storage`, v2 adds `ad_user_data` and `ad_personalization`.

Set default consent states **before** the Google tag loads:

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

When the user grants consent via a Consent Management Platform (CMP), call `gtag('consent', 'update', { ... })`.

## Single-Page Applications (SPAs)

SPAs change routes via the browser History API without full page reloads:

- With **Enhanced Measurement** enabled, GA4 listens for browser history changes (`Page changes based on browser history events`) and automatically emits `page_view` events on route transitions.
- If a framework updates `document.title` asynchronously after the route change, or if Enhanced Measurement history tracking is disabled, send manual `page_view` events after navigation completes.

## Troubleshooting with `DebugView`

In GA4 (**Admin > DebugView**), you can inspect incoming events and parameters in real time. Enable debug mode using one of:

- **GTM Preview mode** — Automatically attaches `debug_mode: true` while previewing.
- **Google Analytics Debugger** Chrome extension — Toggles debug mode on any page.
- **Explicit parameter in `gtag.js`**:

```javascript
gtag('config', 'G-XXXXXXXXXX', { debug_mode: true });
```

## IP Anonymization & This Site's Docusaurus Config

In Universal Analytics, IP masking required passing `anonymize_ip: true`. In **GA4**, IP anonymization is enabled by default and cannot be disabled—GA4 drops IP addresses at collection time before logging or storing them, so manual `anonymize_ip` configuration is obsolete.

This Docusaurus site enables GA4 via `@docusaurus/plugin-google-gtag` in `docusaurus.config.ts` (with `trackingID` and `anonymizeIP: true` configured in the plugin options), which handles client-side route transitions automatically during SPA navigation.

## References

- [Set up the Google tag (gtag.js)](https://developers.google.com/tag-platform/gtagjs/install)
- [Consent Mode overview](https://developers.google.com/tag-platform/security/guides/consent)
- [DebugView in GA4](https://support.google.com/analytics/answer/7201382)
- [Docusaurus `@docusaurus/plugin-google-gtag`](https://docusaurus.io/docs/api/plugins/@docusaurus/plugin-google-gtag)
