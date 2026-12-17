---
sidebar_position: 1
description: "Google Cloud (GCP) 參考概覽，涵蓋資源階層、IAM、亞太區域 (asia-east2, asia-southeast1)、與 AWS 及 Azure 的服務對照，以及 GA4 筆記。"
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

# Google Cloud (GCP) 概覽

整理自 Google 官方文件的 Google Cloud (GCP) 基礎與 Google Analytics 4 (GA4) 整合參考筆記。

## 資源階層（Resource Hierarchy）

Google Cloud 採用四層階層結構管理資源，IAM 權限與 Organization Policies 會由上層節點向下繼承至子資源：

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

1. **Organization（機構）** — 綁定至 Google Workspace 或 Cloud Identity 網域的根節點。機構政策與頂層 IAM 綁定會向下套用至所有資料夾與專案。
2. **Folders（資料夾）** — 可選的邏輯分組節點（例如依部門、環境或區域劃分），可包含專案或巢狀子資料夾。
3. **Projects（專案）** — 啟用 API、管理服務帳戶（Service Accounts）及連結 **Cloud Billing Account** 的必要容器與信任邊界。
4. **Resources（資源）** — 在專案內建立的個別服務實例（如 Compute Engine VM、Cloud Storage Bucket、BigQuery Dataset）。

### IAM 與政策繼承

- **IAM** 會在機構、資料夾、專案或資源層級，向主體（Google 帳戶、服務帳戶、Google 群組）授予角色（`roles/viewer`、`roles/editor` 或預定義／自訂最小權限角色）。
- 權限沿階層向下**累加**：在資料夾層級授予的角色會套用至該資料夾內的所有專案。
- **IAM 拒絕政策（Deny Policies）** 同樣會沿階層向下繼承，並優先於任何授予相同權限的允許政策；**主體存取邊界（Principal Access Boundary, PAB）政策**則限制一組主體可存取的資源範圍。參閱 [Deny policies](https://cloud.google.com/iam/docs/deny-overview) 與 [Principal access boundary policies](https://cloud.google.com/iam/docs/principal-access-boundary-policies)。
- **Organization Policy** 約束條件（例如使用 `gcp.resourceLocations` 限制部署區域）可在子資料夾與專案間強制執行安全護欄。

參閱 [Google Cloud 資源階層官方文件](https://cloud.google.com/resource-manager/docs/cloud-platform-resource-hierarchy)。

## 亞太區域（APAC Regions）

針對服務香港與東南亞流量的工作負載，兩個主要的 GCP 區域為：

| 區域 | 位置 | 常見用途 |
| --- | --- | --- |
| `asia-east2` | 香港 | 為香港及鄰近東亞流量提供低延遲服務 |
| `asia-southeast1` | 新加坡 | 東南亞區域樞紐與跨區域備援 |

參閱 [Cloud Locations](https://cloud.google.com/about/locations)。

## GCP vs AWS vs Azure 服務對照表

| 功能類別 | GCP | AWS | Azure |
| --- | --- | --- | --- |
| 虛擬機器 | Compute Engine | Amazon EC2 | Azure Virtual Machines |
| 託管 Kubernetes | Google Kubernetes Engine (GKE) | Amazon EKS | Azure Kubernetes Service (AKS) |
| 無伺服器容器 | Cloud Run | Amazon ECS Express Mode / ECS on Fargate | Azure Container Apps |
| 無伺服器函式 | Cloud Run functions | AWS Lambda | Azure Functions |
| 物件儲存 | Cloud Storage | Amazon S3 | Azure Blob Storage |
| 託管關聯式資料庫 | Cloud SQL / AlloyDB | Amazon RDS / Aurora | Azure SQL Database |
| 資料倉儲 | BigQuery | Amazon Redshift / Athena | Microsoft Fabric Data Warehouse / Azure Synapse Analytics |
| CDN 與邊緣安全 | Cloud CDN + Cloud Armor | CloudFront + AWS WAF | Azure Front Door + WAF |
| 身分與存取管理 | Cloud IAM | AWS IAM | Microsoft Entra ID + Azure RBAC |

備註：AWS App Runner 已不再接受新客戶（現有客戶可繼續使用），AWS 建議新的容器 Web 應用程式改用 Amazon ECS Express Mode。Microsoft 則將 Microsoft Fabric 定位為 Azure Synapse Analytics 工作負載的後繼平台。

## Google Analytics 4 (GA4) 筆記

| 筆記 | 內容 |
| --- | --- |
| [GA4 資料模型](./ga4/ga4-data-model.md) | 帳戶／資源／資料串流階層、事件類型、參數、使用者屬性、重要事件、配額限制與資料保留期限 |
| [gtag.js 與 GTM 設定](./ga4/ga4-gtag-gtm-setup.md) | `gtag.js` 程式碼片段、GTM Google 代碼、Consent Mode v2、`DebugView`、SPA 頁面瀏覽及 Docusaurus `plugin-google-gtag` |
| [GA4 BigQuery 匯出](./ga4/ga4-bigquery-export.md) | 每日匯出與串流匯出、`events_YYYYMMDD` / `events_intraday_` 資料表、`UNNEST(event_params)` SQL 範例與匯出限制 |

## 參考資料

- [Resource hierarchy](https://cloud.google.com/resource-manager/docs/cloud-platform-resource-hierarchy)
- [IAM overview](https://cloud.google.com/iam/docs/overview)
- [Deny policies](https://cloud.google.com/iam/docs/deny-overview)
- [Cloud locations](https://cloud.google.com/about/locations)
- [Compare AWS and Azure services to Google Cloud](https://cloud.google.com/docs/get-started/aws-azure-gcp-service-comparison)
