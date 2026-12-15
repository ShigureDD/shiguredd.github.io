---
sidebar_position: 1
description: "Reference notes on the Google Analytics 4 (GA4) data model: accounts, properties, data streams, event types, parameters, user properties, key events, limits and retention."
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

# GA4 Data Model

Reference summary of how Google Analytics 4 (GA4) structures accounts, streams, events, dimensions, and retention, based on official Google Analytics documentation.

## Hierarchy: Account, Property, and Data Streams

1. **Account** — Top-level administrative container for billing/access management and one or more properties.
2. **Property** — The reporting unit where data is processed, settings (time zone, currency, retention, BigQuery links) are configured, and users are granted access.
3. **Data Streams** — The sources feeding data into a property (Web, iOS app, or Android app). A single GA4 property can combine web and app data streams for cross-platform reporting.

## Event-Driven Model

Unlike Universal Analytics (which separated hits into pageviews, events, and transactions), GA4 records every interaction as an **event** with attached **parameters**.

GA4 groups events into four categories:

| Category | Description | Examples |
| --- | --- | --- |
| **Automatically collected** | Sent by default when the Google tag or Firebase SDK is installed | `session_start`, `first_visit`, `user_engagement` |
| **Enhanced measurement** | Optional web stream events toggled in Admin without extra code | `page_view`, `scroll`, `click` (outbound), `file_download`, `view_search_results` |
| **Recommended** | Google-defined event names and parameters for common verticals (such as ecommerce) | `login`, `sign_up`, `purchase`, `search` |
| **Custom** | User-defined events for interactions not covered above | `docs_feedback_submit`, `code_copy` |

## Parameters, User Properties, and Key Events

- **Event parameters** — Key-value pairs sent with an event to provide context (for example, `page_location`, `page_title`, or custom parameters). To use custom parameters in standard reports and Explorations, register them as **custom dimensions** or **custom metrics**.
- **User properties** — Attributes describing segments of your user base (such as account tier or preferred language) that persist across events once set.
- **Key events (formerly conversions)** — Events marked as important business actions (such as `sign_up` or `purchase`). Marking an event as a key event applies going forward from the time it is enabled.

## Custom Dimension Limits & Data Retention

Limits differ between **Standard** (free) properties and **Analytics 360** properties:

| Quota / Setting | Standard Property | Analytics 360 |
| --- | --- | --- |
| Event-scoped custom dimensions | 50 | 125 |
| User-scoped custom dimensions | 25 | 100 |
| Item-scoped custom dimensions | 10 | 25 |
| Key events per property | 30 | 50 |
| Event & user data retention | 2 months or 14 months | Up to 50 months |

Notes from the official limits:

- After archiving/deleting a custom dimension to free a slot, there is a **48-hour** waiting period before reusing that slot.
- **Data retention** controls how long event-level and user-level data (including key events) remain available in **Explorations** before deletion. Standard aggregate reports are not affected by this window.

## References

- [GA4 Events overview](https://developers.google.com/analytics/devguides/collection/ga4/events)
- [GA4 Custom dimensions and metrics](https://support.google.com/analytics/answer/10075209)
- [GA4 Data retention](https://support.google.com/analytics/answer/7667196)
