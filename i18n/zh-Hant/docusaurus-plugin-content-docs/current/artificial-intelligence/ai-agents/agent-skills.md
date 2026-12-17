---
sidebar_position: 3
description: Agent Skills 的運作方式（SKILL.md、漸進式披露、scripts 與 references）、如何寫好一個 skill，以及我如何備份已安裝的 skills。
author: ShigureDD
tags:
  - AI Agents
  - Agent Skills
keywords:
  - Agent Skills
  - SKILL.md
  - progressive disclosure
  - Google Antigravity
  - skills backup
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# Agent Skills

**Agent Skill** 是一個包含指示、腳本和參考資料的資料夾，用來教 AI agent 一套特定的工作流程，就像一本有需要時可以隨時翻出來的操作手冊（runbook）。Skills 遵循開放的
Agent Skills 標準（[agentskills.io](https://agentskills.io/specification)），可用於 Google
Antigravity、Gemini、Codex、Claude 及其他支援此格式的 agent。

## Skill 的結構

```text
skills/<skill-name>/
├── SKILL.md       # required: frontmatter + instructions
├── scripts/       # optional: helper scripts the agent can run
├── references/    # optional: detailed docs, loaded only when needed
└── assets/        # optional: templates, sample files
```

```markdown
---
name: k6-load-test
description: >-
  Use this skill when the user asks to load test or stress test an HTTP service with k6,
  or to analyze k6 results.
---

# k6 Load Test

1. Confirm the target environment is NOT production.
2. Generate a script from [the template](./assets/template.js) using an arrival-rate executor.
3. Run `k6 run --summary-export=summary.json script.js`.
4. Check: error rate under 1% and p95 under the agreed threshold. Report both.
```

只有 `name` 和 `description` 是必填欄位。根據規範，`name` 只可使用小寫字母、數字和連字號（最多 64 個字元），並且必須與資料夾名稱相同；`description` 最多 1024 個字元。

## 漸進式披露

安裝了 skills 也不會造成多大負擔：

1. 啟動時，agent 只會看到每個 skill 的**名稱和描述**。
2. 當請求與某個描述相符時，agent 才會讀取完整的 `SKILL.md`。
3. 只有當某個步驟需要時，它才會開啟 `references/` 或執行 `scripts/`。

所以**描述是最重要的一行**。它必須說明 skill **做甚麼**，以及**何時**使用。

## Skills 存放位置

| 範圍 | 位置（Antigravity） |
| --- | --- |
| 使用者（所有專案） | `~/.gemini/config/skills/<skill-name>/SKILL.md` 或 `~/.agents/skills/<skill-name>/SKILL.md` |
| 工作區（單一 repo） | `<repo>/.agents/skills/<skill-name>/SKILL.md` |
| 插件 | 打包在已安裝的插件內 |

工作區 skills 很適合透過 repo 本身分享團隊專屬的流程，例如如何部署、如何執行測試環境，或者團隊的 API 風格。

## 寫好 skills

- **要具體。** 寫下團隊的流程，而不是模型早已知道的一般編程建議。
- **包含驗證。** 每個步驟都應說明如何確認它已成功。
- **把複雜指令包裝成腳本。** 一個經過測試的腳本比 10 個步驟的文字說明更可靠。
- **保持 `SKILL.md` 簡短。** 把長篇手冊放到 `references/`。
- **安裝第三方 skills 前先審查。** Skill 可以叫 agent 執行指令。閱讀它時，要像閱讀從網上下載的 shell 腳本一樣謹慎。

## 我的 skills 備份

我把每個已安裝的 skill 都備份在這個網誌的 repository 中：
[GitHub 上的 `.agent/`](https://github.com/ShigureDD/shiguredd.github.io/tree/master/.agent)。

- `skills-backup/`：每個 skill 一個資料夾，從 `~/.agents/skills` 複製
- `skill-lock.json`：每個 skill 的上游來源 repository 和 hash
- `README.md`：還原和更新的指令

這個資料夾刻意命名為 `skills-backup`。如果用工作區的 `.agent/skills/` 資料夾，它會被自動發現，當 repo 在 Antigravity 中開啟時，每個 skill 都會被載入兩次。

## 參考資料

- [Agent Skills specification](https://agentskills.io/specification)
- [Google Antigravity documentation: Skills](https://antigravity.google/docs/skills/)
