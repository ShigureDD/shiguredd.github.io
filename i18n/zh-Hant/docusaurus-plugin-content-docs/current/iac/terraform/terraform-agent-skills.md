---
sidebar_position: 4
description: 我為 AI 程式設計 Agent 安裝的 Terraform Agent Skills、各自的用途，以及我如何搭配 plan 審查，讓 Agent 能安全地修改基礎設施。
author: ShigureDD
tags:
  - IaC
  - Terraform
  - AI Agents
keywords:
  - terraform agent skills
  - terraform-skill
  - terraform-specialist
  - ai agents infrastructure as code
  - antigravity skills
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# Terraform Agent Skills

AI 程式設計 Agent 早就懂 HCL 語法。它們常出錯的是團隊層級的決策：模組邊界、`for_each` 與 `count` 的選擇、
State 配置、版本鎖定與測試。[Agent Skill](/docs/artificial-intelligence/ai-agents/agent-skills)
會事先把這些規則交給 Agent，讓它的第一版草稿就像資深審查者會接受的程式碼。

以下是我安裝的 Terraform Skills。它們全都備份在本儲存庫的
[`.agent/skills-backup`](https://github.com/ShigureDD/shiguredd.github.io/tree/master/.agent/skills-backup)
資料夾中。

## 這些 Skills

| Skill | 涵蓋內容 | 我在何時使用 |
| --- | --- | --- |
| [`terraform-skill`](https://github.com/ShigureDD/shiguredd.github.io/tree/master/.agent/skills-backup/terraform-skill) | 來自 [terraform-best-practices.com](https://www.terraform-best-practices.com/) 的最佳實務：模組階層、命名、區塊順序、`for_each` 與 `count`、測試策略、CI/CD、安全掃描、版本鎖定。適用於 Terraform 與 OpenTofu。 | 任何 Terraform 變更的預設選擇 |
| [`terraform-specialist`](https://github.com/ShigureDD/shiguredd.github.io/tree/master/.agent/skills-backup/terraform-specialist) | 進階工作：State 後端與遷移、多環境設計、政策即程式碼、漂移與回復規劃。 | 設計新環境或理清 State |
| [`terraform-aws-modules`](https://github.com/ShigureDD/shiguredd.github.io/tree/master/.agent/skills-backup/terraform-aws-modules) | 可重複使用的 AWS 模組，具標準檔案配置、`default_tags`、鎖定版本、遠端 State。 | 撰寫或審查 AWS 模組 |
| [`terraform-module-library`](https://github.com/ShigureDD/shiguredd.github.io/tree/master/.agent/skills-backup/terraform-module-library) | AWS、Azure 與 GCP 的模組模式（VPC、EKS、RDS、S3 及其對應服務）。 | 從已知良好的結構開始建立模組 |
| [`terraform-infrastructure`](https://github.com/ShigureDD/shiguredd.github.io/tree/master/.agent/skills-backup/terraform-infrastructure) | 逐步的工作流程（設定、佈建、模組、State、環境），依序呼叫上述 Skills。 | 希望 Agent 分階段進行的較大型任務 |

同一份備份中也有相關的 IaC Skills，適用於不使用 Terraform 的專案：
`aws-cloudformation`、`cloudformation-best-practices`、`aws-cdk`、`aws-cdk-development` 與 `cdk-patterns`。

## 我如何使用它們

```mermaid
flowchart TD
    ASK["Task: add a queue to the app stack"] --> SKILL["Agent loads terraform-skill"]
    SKILL --> CODE["Agent writes HCL + tests"]
    CODE --> LOCAL["fmt, validate, TFLint, terraform test"]
    LOCAL --> PR["Pull request"]
    PR --> PLAN["CI posts terraform plan"]
    PLAN --> ME["I review the plan"]
    ME --> APPLY["Merge, CI applies"]
```

1. **在提示中指名 Skill**（在重要的時候），例如
   `Use terraform-skill to add an SQS queue and DLQ to infra/modules/app`。Agent 也會根據描述自動挑選 Skill，
   但直接指名可以免去猜測。
2. **要求程式碼附上測試。** 「Add a `.tftest.hcl` with a mock provider」會得到一個檢查名稱與條件判斷的
   `terraform test` 檔案。
3. **讓 Agent 執行本機檢查**（`fmt`、`validate`、TFLint、`terraform test`），並在開 Pull Request 之前修正回報的問題。
4. **我審查 plan，而不只是程式碼。** plan 才是即將發生之事的真實來源。
   [CI 流水線](./terraform-testing-and-ci.md)會把它放進 job summary。

## Agent 的防護措施

- **Agent 永遠不對共用環境執行 `terraform apply`。** 它們可以用唯讀憑證在本機執行 plan。
  apply 只在合併後於 CI 中進行。
- **Agent 不做 State 手術。** `terraform state rm`、`state mv` 與 `force-unlock` 由人類執行。
  Agent 改為提出會經過審查的 `moved`、`import` 或 `removed` 區塊（參見
  [State 與環境](./terraform-state-and-environments.md)）。
- **留意替換。** 請 Agent 列出 plan 中每一行 `must be replaced` 並說明原因。
  重新命名資源卻沒有 `moved` 區塊，是最常見的錯誤。
- **讓機密遠離提示與程式碼。** Agent 以名稱從 Secrets Manager 或 SSM 讀取機密，永遠不以值的形式處理。

## 安裝 Skill

Skill 是含有 `SKILL.md` 的資料夾。對於 Antigravity 與其他讀取 `~/.agents/skills` 的 Agent，
可以直接複製資料夾進去，或使用 skills CLI：

```bash
# from a public repo, for example the terraform-skill source
npx skills add antonbabenko/terraform-skill
```

HashiCorp 也在 [`hashicorp/agent-skills`](https://github.com/hashicorp/agent-skills) 發布官方的 Terraform 與 Packer Skills
（風格指南、模組產生、測試、Stacks 等），可用 `npx skills add hashicorp/agent-skills` 安裝。

安裝 Skill 前請先閱讀它。它是一組你的 Agent 會遵循的指示，所以請像對待來自網絡的程式碼一樣看待它。

## 參考資料

- [Agent Skills specification](https://agentskills.io/specification)
- [antonbabenko/terraform-skill](https://github.com/antonbabenko/terraform-skill)
- [hashicorp/agent-skills](https://github.com/hashicorp/agent-skills)
- [vercel-labs/skills (skills CLI)](https://github.com/vercel-labs/skills)
- [Terraform Best Practices](https://www.terraform-best-practices.com/)
