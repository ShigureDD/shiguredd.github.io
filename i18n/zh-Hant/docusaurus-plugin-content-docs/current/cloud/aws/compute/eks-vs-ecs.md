---
sidebar_position: 1
description: 如何選擇 Amazon EKS 與 Amazon ECS，以及實際將 EKS 遷移至 ECS 的步驟與注意事項。
author: ShigureDD
tags:
  - AWS
  - EKS
  - ECS
  - Containers
keywords:
  - EKS vs ECS
  - Fargate
  - re-platform
  - Kubernetes
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# EKS vs ECS：選擇容器平台

兩個服務都能在 AWS 上運行容器，差別在於你想自行管理多少平台基礎設施。

## 快速比較

| | Amazon EKS | Amazon ECS |
| --- | --- | --- |
| 編排器 | 上游 Kubernetes | AWS 原生排程器 |
| Control plane 費用 | 每個叢集按小時收費（Kubernetes 版本進入延伸支援後費率更高） | 免 Control plane 費用 |
| 學習曲線 | 較陡峭（Kubernetes 物件、Helm、add-ons、升級） | 較平緩（Task definition + Service） |
| 可攜性 | 高：相同 Manifest 可在任何 Kubernetes 運行 | 僅限 AWS |
| 生態系 | 龐大（Operators、Helm charts、Service meshes） | 較小，但與 AWS 深度整合 |
| 升級 | 需定期自行升級 Kubernetes 版本與 add-ons（[EKS Auto Mode](https://docs.aws.amazon.com/eks/latest/userguide/automode.html) 可代管節點與核心 add-ons） | 由 AWS 託管 |
| 運算層 | EC2 node groups、Karpenter、Fargate、EKS Auto Mode | EC2 capacity providers、Fargate、ECS Managed Instances |

## 選型準則

**以下情況選擇 EKS：**

- 團隊已熟悉 Kubernetes 並使用其生態工具（Helm、Operators、GitOps）。
- 需要跨雲端或地端的可攜性。
- 同時運行大量服務，能受益於共用叢集工具鏈。

**以下情況選擇 ECS：**

- 只運行少數服務，希望維運負擔降到最低。
- 團隊規模較小，不想讓 Kubernetes 升級佔用開發時間。
- 希望以最少設定直接整合 ALB、IAM Task Roles、CloudWatch 與 Fargate。

## 將 EKS 遷移至 ECS

我曾將一套促銷系統從 EKS 遷移至 ECS 以降低維運開銷，主要步驟如下：

1. **盤點 Kubernetes 物件。** 將每個 `Deployment`、`Service`、`Ingress`、`ConfigMap`、`Secret` 與 `HorizontalPodAutoscaler` 對應至 ECS 等效元件。

   | Kubernetes | ECS |
   | --- | --- |
   | Deployment / Pod spec | Service + task definition |
   | Service + Ingress | ALB target group + listener rules |
   | ConfigMap / Secret | 環境變數、SSM Parameter Store、Secrets Manager |
   | HPA | Service Auto Scaling（目標追蹤） |
   | ServiceAccount + IRSA / EKS Pod Identity | Task role |
   | Liveness / readiness probes | 容器健康檢查 + ALB 健康檢查 |

2. **保留相同的容器映像檔。** 應用程式本身不應需要修改，只需調整執行時期設定。
3. **謹慎重建探針（Probes）。** Readiness probe 通常對應為 ALB target group 的健康檢查，請配合調整健康／不健康門檻與間隔。
4. **雙平台平行運行。** 逐步切換流量（加權 DNS 或加權 Target Groups）並比較錯誤率與延遲。
5. **切換前進行負載測試。** 參閱[ECS 上的 k6 負載測試](../devops/k6-load-testing-on-ecs.md)。
6. **待完整流量週期（包含尖峰時段）無異常後**再下線 EKS。

## 注意事項（Gotchas）

- **優雅關機（Graceful shutdown）同樣重要。** ECS 會先發送 `SIGTERM`，等待 `stopTimeout` 後才發送 `SIGKILL`。應用程式必須停止接收新工作並於該時間窗口內完成排空。參閱[零停機滾動部署](./zero-downtime-rolling-deploy.md)。
- **資料庫連線上限會隨 Task 數增加。** Task 越多代表連線數越多，請依單一 Task 而非整個 Service 來設定連線池大小。
- **日誌機制調整。** 將叢集日誌代理程式替換為 `awslogs` 驅動程式或 FireLens。

## 參考資料

- [選擇 AWS 容器服務](https://docs.aws.amazon.com/decision-guides/latest/decision-guides/choosing-aws-container-service.html)
- [Amazon Elastic Container Service 是甚麼？](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/Welcome.html)
- [Amazon ECS Managed Instances](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/ManagedInstances.html)
- [Amazon EKS 是甚麼？](https://docs.aws.amazon.com/eks/latest/userguide/what-is-eks.html)
- [Amazon EKS 定價](https://aws.amazon.com/eks/pricing/)
- [Amazon EKS Kubernetes 版本與支援週期](https://docs.aws.amazon.com/eks/latest/userguide/kubernetes-versions.html)
- [Amazon EKS Auto Mode](https://docs.aws.amazon.com/eks/latest/userguide/automode.html)
- [EKS Pod Identity](https://docs.aws.amazon.com/eks/latest/userguide/pod-identities.html)
