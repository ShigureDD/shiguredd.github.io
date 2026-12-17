---
sidebar_position: 1
description: 歡迎來到 ShigureDD 的個人知識庫，記錄來自香港全端工程師的 AI Agents、AWS、GCP、Terraform、Azure、React 與 .NET 實務筆記。
author: ShigureDD
last_update:
  date: 2026/12/16 GMT+8
  author: ShigureDD
---

# 簡介

你好，我是 Tom（[ShigureDD](https://github.com/ShigureDD)），一位來自香港的全端工程師。以前經常忘記自己曾經解決過的問題，所以我建立了這個網站作為**個人知識庫**，記錄在建置與維運真實系統時學到的經驗，方便日後的自己（也許還有你）重用。

更多關於我的背景請參閱[關於](/about)頁面。

## 網站內容一覽

| 主題 | 內容簡介 |
| --- | --- |
| [AI Agents](/docs/artificial-intelligence/ai-agents/spec-driven-development) | 與 AI 編程代理進行規格驅動開發、[MCP](/docs/artificial-intelligence/ai-agents/model-context-protocol) 及 [Agent Skills](/docs/artificial-intelligence/ai-agents/agent-skills) |
| [人工智能](/docs/artificial-intelligence/natural-language-processing/byte-pair-encoding) | NLP 基礎（如 Byte Pair Encoding）與 Stable Diffusion 提示技巧 |
| [AWS](./cloud/aws/overview.md) | EKS vs ECS、零停機部署、Go 語言 Lambda + API Gateway、DocumentDB 遷移、CloudFront + WAF、Terraform CI/CD 及 k6 負載測試 |
| [GCP](./cloud/gcp/overview.md) | Google Cloud 概覽（資源階層、IAM、亞太區域）及 GA4 筆記（資料模型、gtag/GTM 設定、BigQuery 匯出） |
| [IaC](/docs/iac/overview) | 使用 Terraform 實踐基礎設施即程式碼：專案結構、State 與環境管理、測試與 CI/CD，以及 Terraform Agent Skills |
| [Redis](/docs/redis/overview) | Redis 與 Valkey 比較、資料結構、快取模式、限流與分散式鎖、持久化及高可用性 |
| [Azure](./cloud/azure/choose-an-azure-compute-service.mdx) | App Service、Azure SQL、API Management 及 Function App 定時工作 |
| [React](/docs/react/useState) | Hooks、Error Boundaries 與 shadcn/ui |
| [.NET](/docs/dotNet/cqrs) | CQRS 與資料存取層模式 |
| [程式語言](/docs/programming-langauge/javascript/live-code-example) | JavaScript 與 C# 筆記 |
| [金融基礎](/docs/finance/basic) | 給開發金融系統工程師的金融基礎知識 |

## 最新更新

- **GCP 與 GA4**：新增 Google Cloud 概覽及 Google Analytics 4（資料模型、gtag/GTM 設定與 BigQuery 匯出）參考筆記。
- **Redis**：新增 Redis 章節，涵蓋資料結構、快取模式、限流、分散式鎖及可靠運維。
- **IaC**：新增基礎設施即程式碼（Terraform）章節，涵蓋實務筆記與配合 AI 編程代理使用的 Terraform Agent Skills。
- **AI Agents**：新增日常使用 Gemini、Codex 及 Google Antigravity 的工作流程筆記。
- **AWS**：新增運算與容器、無伺服器架構、資料庫、網絡與邊緣運算，以及 DevOps 與測試章節。
- **Skills 備份**：所有使用的 Agent Skill 均備份於本儲存庫的 [`.agent` 目錄](https://github.com/ShigureDD/shiguredd.github.io/tree/master/.agent)。

## 筆記撰寫原則

- **源自真實專案。** 大部分頁面來自實際生產環境遇過的問題，已去敏並移除任何機密資訊。
- **實用為先。** 提供可直接複製的程式碼、設定與檢查清單，以及曾經踩過的坑。
- **持續更新。** 每頁均標示最後更新日期。

希望這裡的內容對你有幫助。如果發現錯誤，歡迎在 [GitHub](https://github.com/ShigureDD/shiguredd.github.io) 開立 Issue。

## 參考資料

- [Docusaurus documentation](https://docusaurus.io/docs)
- [AWS documentation](https://docs.aws.amazon.com/)
- [Google Cloud documentation](https://cloud.google.com/docs)
- [Azure documentation](https://learn.microsoft.com/en-us/azure/)
- [Terraform documentation](https://developer.hashicorp.com/terraform/docs)
- [React documentation](https://react.dev/)
- [.NET documentation](https://learn.microsoft.com/en-us/dotnet/)
- [Model Context Protocol](https://modelcontextprotocol.io/)
- [Agent Skills](https://agentskills.io/)
