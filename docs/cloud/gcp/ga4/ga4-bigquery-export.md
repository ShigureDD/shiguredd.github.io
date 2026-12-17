---
sidebar_position: 3
description: "Reference notes on exporting GA4 data to Google BigQuery: daily vs streaming export, table schemas, UNNEST(event_params) SQL examples, limits and cost tips."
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

# GA4 BigQuery Export

Reference notes on linking Google Analytics 4 (GA4) to BigQuery, understanding the exported schema, and querying `event_params` with `UNNEST`.

## How Linking Works

In GA4 (**Admin > Product links > BigQuery links**), you connect a GA4 property to a GCP project and choose a dataset location (such as `asia-east2` or `asia-southeast1`). GA4 creates a dataset named `analytics_<PROPERTY_ID>` in BigQuery.

```mermaid
flowchart LR
    WEB[Web / App Stream] --> GA4[GA4 Property]
    GA4 -->|Daily batch| DAILY[(events_YYYYMMDD)]
    GA4 -->|Streaming| INTRADAY[(events_intraday_YYYYMMDD)]
```

## Daily vs. Streaming Export

| Feature | Daily Export (`events_YYYYMMDD`) | Streaming Export (`events_intraday_YYYYMMDD`) |
| --- | --- | --- |
| **Latency** | Once per day (full day batch) | Near real-time (continuous) |
| **Standard property limit** | **1,000,000 events/day** | No daily event cap |
| **Analytics 360 limit** | **20,000,000,000 events/day** | No daily event cap |
| **BigQuery write cost** | Free (batch load) | Streaming insert fee applies (\$0.05 per GB) |
| **Attribution completeness** | Full user/session traffic source fields populated | Some user/session attribution fields are incomplete until the daily table is finalized |

Note: `events_intraday_YYYYMMDD` is updated continuously during the day and replaced once the finalized `events_YYYYMMDD` table is written. For acquisition and attribution reporting, query `events_YYYYMMDD`.

- If a Standard property consistently exceeds the 1 million events/day daily export limit, GA4 pauses the daily export and missed days are not reprocessed. To stay under the limit, exclude data streams or specific events in the BigQuery link settings, or use streaming export.
- Analytics 360 properties can also enable **Fresh Daily** export, which delivers the daily tables earlier in the day with hourly updates.

## Schema & Querying `event_params` with `UNNEST`

Each row in a GA4 export table represents a single **event**. Parameters are stored in `event_params`, a **repeated `RECORD` (`ARRAY<STRUCT>`)** where each element has:

- `key` (`STRING`)
- `value.string_value` (`STRING`)
- `value.int_value` (`INT64`)
- `value.float_value` (`FLOAT64`)
- `value.double_value` (`FLOAT64`)

Because `event_params` is nested and repeated, extract values using `UNNEST`:

### Scalar Subquery Pattern (Recommended for Specific Keys)

Using scalar subqueries avoids multiplying rows the way `CROSS JOIN UNNEST` does:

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

### Reusable `TEMP FUNCTION` Pattern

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

## Cost & Query Guardrails

- **Always filter `_TABLE_SUFFIX`** when querying wildcard `events_*` tables; without it, BigQuery scans every daily table in the dataset.
- **Select only required columns** — BigQuery is columnar, so avoiding `SELECT *` reduces bytes scanned.
- **Use Daily export only** unless you specifically need sub-day operational queries, to avoid streaming insert charges.

## References

- [BigQuery Export for GA4](https://support.google.com/analytics/answer/9358801)
- [GA4 BigQuery Export schema](https://support.google.com/analytics/answer/7029846)
