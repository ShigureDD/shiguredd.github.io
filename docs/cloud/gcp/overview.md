---
sidebar_position: 1
description: Google Cloud (GCP) reference overview covering resource hierarchy, IAM, APAC regions (asia-east2, asia-southeast1), service mapping to AWS and Azure, and GA4 notes.
author: ShigureDD
tags:
  - GCP
  - Cloud
keywords:
  - GCP
  - Google Cloud
  - Resource Hierarchy
  - IAM
  - asia-east2
  - asia-southeast1
  - GA4
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# Google Cloud (GCP) Overview

General reference notes on Google Cloud (GCP) fundamentals and Google Analytics 4 (GA4) integration, compiled from official Google documentation.

## Resource Hierarchy

Google Cloud organizes resources in a four-level hierarchy where IAM policies and Organization Policies inherit downward from parent nodes to child resources:

```mermaid
flowchart TD
    ORG[Organization] --> F1[Folder e.g. APAC]
    ORG --> F2[Folder e.g. Shared]
    F1 --> P1[Project: prod]
    F1 --> P2[Project: staging]
    P1 --> R1[Resources: Compute, BigQuery, GCS]
    BA[Cloud Billing Account] -.->|linked| P1
    BA -.->|linked| P2
```

1. **Organization** — The root node tied to a Google Workspace or Cloud Identity domain. Organization Policies and top-level IAM bindings cascade to all folders and projects underneath.
2. **Folders** — Optional logical grouping nodes (such as departments, environments, or regions) that can contain projects or nested sub-folders.
3. **Projects** — The mandatory container and trust boundary for enabling APIs, managing service accounts, and linking a **Cloud Billing Account**.
4. **Resources** — Individual service instances (Compute Engine VMs, Cloud Storage buckets, BigQuery datasets) created inside a project.

### IAM & Policy Inheritance

- **IAM** grants roles (`roles/viewer`, `roles/editor`, or predefined/custom least-privilege roles) to principals (Google accounts, service accounts, Google Groups) at the organization, folder, project, or resource level.
- Permissions are **additive** down the hierarchy: a role granted at a folder applies to every project inside it.
- **IAM deny policies** are also inherited down the hierarchy and override any allow grant for the denied permissions, while **Principal Access Boundary (PAB) policies** limit which resources a set of principals is eligible to access. See [Deny policies](https://cloud.google.com/iam/docs/deny-overview) and [Principal access boundary policies](https://cloud.google.com/iam/docs/principal-access-boundary-policies).
- **Organization Policy** constraints (for example, `gcp.resourceLocations` to restrict deployments to approved regions) enforce guardrails across child folders and projects.

See the [Google Cloud Resource Hierarchy documentation](https://cloud.google.com/resource-manager/docs/cloud-platform-resource-hierarchy).

## APAC Regions

For workloads serving Hong Kong and Southeast Asia, two primary GCP regions are:

| Region | Location | Common Use Case |
| --- | --- | --- |
| `asia-east2` | Hong Kong | Low-latency serving for Hong Kong and nearby East Asia traffic |
| `asia-southeast1` | Singapore | Regional hub for Southeast Asia and multi-region redundancy |

See [Cloud Locations](https://cloud.google.com/about/locations).

## GCP vs AWS vs Azure Service Mapping

| Capability | GCP | AWS | Azure |
| --- | --- | --- | --- |
| Virtual Machines | Compute Engine | Amazon EC2 | Azure Virtual Machines |
| Managed Kubernetes | Google Kubernetes Engine (GKE) | Amazon EKS | Azure Kubernetes Service (AKS) |
| Serverless Containers | Cloud Run | Amazon ECS Express Mode / ECS on Fargate | Azure Container Apps |
| Serverless Functions | Cloud Run functions | AWS Lambda | Azure Functions |
| Object Storage | Cloud Storage | Amazon S3 | Azure Blob Storage |
| Managed Relational DB | Cloud SQL / AlloyDB | Amazon RDS / Aurora | Azure SQL Database |
| Data Warehouse | BigQuery | Amazon Redshift / Athena | Microsoft Fabric Data Warehouse / Azure Synapse Analytics |
| CDN & Edge Security | Cloud CDN + Cloud Armor | CloudFront + AWS WAF | Azure Front Door + WAF |
| Identity & Access | Cloud IAM | AWS IAM | Microsoft Entra ID + Azure RBAC |

Note: AWS App Runner is closed to new customers (existing customers can keep using it), and AWS recommends Amazon ECS Express Mode for new container web apps. Microsoft positions Microsoft Fabric as the successor platform for Azure Synapse Analytics workloads.

## Google Analytics 4 (GA4) Notes

| Note | What's inside |
| --- | --- |
| [GA4 Data Model](./ga4/ga4-data-model.md) | Account/property/data stream hierarchy, event types, parameters, user properties, key events, limits and data retention |
| [gtag.js & GTM Setup](./ga4/ga4-gtag-gtm-setup.md) | `gtag.js` snippet, GTM Google tag, Consent Mode v2, `DebugView`, SPA page views and Docusaurus `plugin-google-gtag` |
| [GA4 BigQuery Export](./ga4/ga4-bigquery-export.md) | Daily vs streaming export, `events_YYYYMMDD` / `events_intraday_` tables, `UNNEST(event_params)` SQL and export limits |

## References

- [Resource hierarchy](https://cloud.google.com/resource-manager/docs/cloud-platform-resource-hierarchy)
- [IAM overview](https://cloud.google.com/iam/docs/overview)
- [Deny policies](https://cloud.google.com/iam/docs/deny-overview)
- [Cloud locations](https://cloud.google.com/about/locations)
- [Compare AWS and Azure services to Google Cloud](https://cloud.google.com/docs/get-started/aws-azure-gcp-service-comparison)
