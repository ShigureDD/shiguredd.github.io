---
sidebar_position: 1
description: 什麼是基礎設施即程式碼（IaC）、Terraform、OpenTofu、CloudFormation 與 AWS CDK 的比較，以及我在什麼情況下選用哪一個。
author: ShigureDD
tags:
  - IaC
  - Terraform
  - AWS
keywords:
  - infrastructure as code
  - terraform vs cloudformation
  - terraform vs cdk
  - opentofu
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# 基礎設施即程式碼概覽

基礎設施即程式碼（Infrastructure as Code，IaC）是指把伺服器、網路、資料庫與權限寫成檔案，
放進 Git 管理，再交由工具建立或修改實際資源。如此一來，每一次變更都走與應用程式碼相同的流程：
開分支、審查、測試、合併、部署。

我從在雲端主控台上點來點去轉向 IaC，是因為主控台沒有歷史紀錄。沒有人記得某個安全群組為什麼開了某個連接埠，
或上週五改了哪個設定。使用 IaC 之後，答案就在 `git log` 裡。

## 為什麼值得

- **可審查。** Pull Request 會顯示基礎設施的差異，而 `terraform plan` 會在任何事情發生前顯示實際會變更的內容。
- **可重複。** 同一份程式碼建立 dev、staging 與 prod，環境之間不再越差越遠。
- **可復原。** 環境若遺失，可以從程式碼重建，而不是靠記憶。
- **對 Agent 友善。** AI 程式設計 Agent 擅長讀寫 HCL，而 plan 是人類在套用前容易且安全檢查的東西。

## 工具比較

| 工具 | 語言 | State | 雲端 | 我在何時使用 |
| --- | --- | --- | --- | --- |
| **Terraform** | HCL | 自行設定的後端（例如 S3） | 任何（AWS、Azure、GCP、SaaS 提供者） | 預設選擇，特別是專案涉及多個提供者時 |
| **OpenTofu** | HCL | 自行設定的後端 | 任何 | 想要與 Terraform 保持相容的開源（MPL）分支 |
| **CloudFormation** | YAML / JSON | 由 AWS 管理 | 僅 AWS | 團隊已經以它為標準，或某服務只提供 CloudFormation 範本 |
| **AWS CDK** | TypeScript、Python、C#、Go、Java | CloudFormation 堆疊 | 僅 AWS | 開發者偏好使用真正的程式語言與迴圈，而不是 HCL |

:::tip
每個程式碼庫只選一種工具。對同一批資源混用 Terraform 與 CloudFormation，會造成兩個真實來源，
資源也會互相打架。
:::

## Terraform 工作流程

```mermaid
flowchart TD
    W["Write .tf files"] --> I["terraform init"]
    I --> P["terraform plan"]
    P --> R["Review in pull request"]
    R --> A["terraform apply"]
    A --> S[("Remote state")]
    S --> P
```

1. **`init`** 下載提供者與模組，並連線到 State 後端。
2. **`plan`** 比較程式碼、State 與實際資源，並列出變更。
3. **`apply`** 執行這些變更，並將結果記錄到 State 檔案。

## 本章節的筆記

- [Terraform 專案結構](./terraform/terraform-project-structure.md)：檔案、命名、`for_each` 與 `count` 的選擇，以及版本鎖定。
- [State 與環境](./terraform/terraform-state-and-environments.md)：遠端 State、鎖定、各環境的目錄配置，
  以及用 `moved` 與 `import` 區塊安全地重構。
- [測試與 CI/CD](./terraform/terraform-testing-and-ci.md)：`fmt`、`validate`、TFLint、安全掃描、
  `terraform test` 與 GitHub Actions 流水線。
- [Terraform Agent Skills](./terraform/terraform-agent-skills.md)：AI 程式設計 Agent 處理 Terraform 時，我提供給它們的 Agent Skills。

實際的 AWS 範例放在 AWS 章節：
[以 Terraform 建立 Lambda + API Gateway](/docs/cloud/aws/serverless/lambda-go-api-gateway-terraform)
與 [Terraform + GitHub Actions 部署至 EC2](/docs/cloud/aws/devops/terraform-github-actions-ec2)。

## 參考資料

- [What is Terraform](https://developer.hashicorp.com/terraform/intro)
- [Overview of the core Terraform workflow](https://developer.hashicorp.com/terraform/intro/core-workflow)
- [terraform plan command reference](https://developer.hashicorp.com/terraform/cli/commands/plan)
- [OpenTofu: Getting started](https://opentofu.org/docs/intro/)
- [OpenTofu repository (MPL-2.0 license)](https://github.com/opentofu/opentofu)
- [What is CloudFormation?](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/Welcome.html)
- [What is the AWS CDK?](https://docs.aws.amazon.com/cdk/v2/guide/home.html)
- [Supported programming languages for the AWS CDK](https://docs.aws.amazon.com/cdk/v2/guide/languages.html)
