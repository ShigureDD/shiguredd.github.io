---
sidebar_position: 1
description: AWS 筆記概覽，涵蓋運算、無伺服器架構、資料庫、邊緣網絡與 DevOps，以及各服務如何協同運作的架構圖。
author: ShigureDD
tags:
  - AWS
  - Cloud
keywords:
  - AWS
  - EKS
  - ECS
  - Lambda
  - DocumentDB
  - CloudFront
  - Terraform
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# AWS 概覽

這些筆記源自於在 AWS 上維運正式環境網頁平台的實戰經驗：包含 Next.js / NestJS 網站與 CMS、高流量促銷系統、無伺服器通知服務，以及遷移後的舊系統排程工作。每篇筆記聚焦於單一主題，說明決策背後的原因與實際踩過的坑。

## 系統元件如何協同運作

```mermaid
flowchart LR
    User((User)) --> CF[CloudFront + WAF]
    CF -->|static assets| S3[(S3)]
    CF -->|dynamic| ALB[Application Load Balancer]
    ALB --> APP[Containers on EKS / ECS]
    APP --> RDS[(RDS MySQL)]
    APP --> DOCDB[(DocumentDB)]
    APP --> REDIS[(Redis)]
    APIGW[API Gateway] --> LAMBDA[Lambda - Go]
    EC2[EC2 scheduled jobs] --> RDS
    GH[GitHub Actions] -->|Terraform / OIDC| AWS{{AWS account}}
```

## 章節一覽

| 章節 | 內容 |
| --- | --- |
| [運算與容器](./compute/eks-vs-ecs.md) | 選擇 EKS 或 ECS、平台遷移，以及零停機滾動部署 |
| [無伺服器架構](./serverless/lambda-go-api-gateway-terraform.md) | 全程以 Terraform 佈建 API Gateway HTTP API 後端的 Go Lambda |
| [資料庫](./databases/mongodb-to-documentdb-migration.md) | 將 MongoDB 遷移至 Amazon DocumentDB、連線池管理與一致性驗證 |
| [網絡與邊緣運算](./networking-edge/cloudfront-waf-s3.md) | CloudFront + WAF + S3 搭配 Origin Access Control 與快取原則 |
| [DevOps 與測試](./devops/terraform-github-actions-ec2.md) | Terraform + GitHub Actions（OIDC），以及 [ECS 上的 k6 負載測試](./devops/k6-load-testing-on-ecs.md) |
| [無伺服器 PDF 問答系統](./serverless-pdf-qa-architecture.md) | 基於 Bedrock 的文件問答系統參考架構 |
| [Amazon Bedrock](./ai-ml/bedrock.md) | 基礎模型、Converse API、Knowledge Bases、Guardrails、Agents、IAM 與成本 |

## 反覆驗證的核心原則

- **基礎設施即程式碼優先。** 只要生命週期超過一次測試的資源都用 Terraform 管理，基礎設施變更同樣經過 Code Review。
- **先量測再擴展。** 負載測試會告訴你真正的瓶頸在哪裡——通常問題出在連線池，而非 CPU。
- **預設失敗關閉（Fail closed）。** 缺少設定時應停止服務，而不是默默回退到指向錯誤環境的預設值。
- **全面落實最小權限。** 使用短期憑證（OIDC、IAM Roles），切勿在 CI 中放置長期 Access Key。

## 參考資料

- [AWS Well-Architected Framework](https://docs.aws.amazon.com/wellarchitected/latest/framework/framework.html)
- [Amazon Web Services 概覽（白皮書）](https://docs.aws.amazon.com/whitepapers/latest/aws-overview/introduction.html)
- [選擇 AWS 容器服務](https://docs.aws.amazon.com/decision-guides/latest/decision-guides/choosing-aws-container-service.html)
- [IAM 安全最佳實踐](https://docs.aws.amazon.com/IAM/latest/UserGuide/best-practices.html)
