---
sidebar_position: 1
description: 我每天使用 AI 編程 agent（Gemini、Codex、Google Antigravity）進行規格驅動開發的工作流程，涵蓋規格、計劃、測試、實作和驗證，並附上提示詞和防護措施。
author: ShigureDD
tags:
  - AI Agents
  - Spec-Driven Development
  - Prompt Engineering
keywords:
  - AI coding agent
  - spec-driven development
  - Google Antigravity
  - Gemini
  - Codex
  - prompt engineering
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# 使用 AI 編程 Agent 進行規格驅動開發

我每天都使用 AI 編程 agent（Gemini、Codex 和 Google Antigravity）。最大的教訓是：
**agent 的表現只會和你給它的規格，以及檢查它工作的測試一樣好。**
憑著這套工作流程，我在 **5 個工作天**內交付了一套 production 會員系統，包括安全審查和
**138 個自動化測試**。

## 循環

```mermaid
flowchart LR
    S[1. Spec] --> P[2. Plan]
    P --> T[3. Tests first]
    T --> I[4. Implement]
    I --> V[5. Verify]
    V -->|fails| I
    V -->|passes| R[6. Human review]
    R -->|changes| S
```

### 1. 撰寫規格（由你寫，而不是 agent）

一個放在 repo 中的簡短 markdown 檔案，agent 可以隨時重新閱讀：

```markdown
# Feature: Points redemption

## Goal
Members redeem points for a voucher at checkout.

## Rules
- A redemption must never take the balance below 0.
- Each redemption is idempotent per request ID.
- Expired points (> 24 months) are not redeemable.

## Out of scope
- Partial refunds of redeemed points.

## Acceptance criteria
- [ ] POST /redemptions returns 201 and the new balance
- [ ] A duplicate request ID returns the original result (no double spend)
- [ ] Concurrent redemptions cannot overdraw the balance
```

**規則、範圍外項目和驗收準則**完成了大部分工作。它們令 agent 不用靠估。

### 2. 先要求計劃，再寫程式碼

> 閱讀 `specs/points-redemption.md`。提出實作計劃：要修改的檔案、數據模型、
> 邊界情況，以及你會寫的測試。**先不要寫程式碼。**

像審查設計文件一樣審查這份計劃。修正錯誤的計劃成本很低；修正錯誤的程式碼則不然。

### 3. 測試先行

讓 agent 把每項驗收準則轉成一個會失敗的測試。這些測試會成為 agent 可以自行檢查的合約，合併後亦會成為回歸測試套件。

### 4. 以小步驟實作

- 每一步只處理一件事（先 schema，然後 service，然後 API，最後 UI）。
- 要求 agent 每完成一步就執行測試，並把輸出給你看。
- 每次改動都要細小得讓你可以在幾分鐘內審查完。

### 5. 用真實工具驗證

這正是 **MCP servers** 和 **Agent Skills** 派上用場的地方：agent 可以查詢開發資料庫、呼叫 API、讀取日誌或開啟瀏覽器來檢查自己的工作。參閱
[Model Context Protocol](./model-context-protocol.md) 和 [Agent Skills](./agent-skills.md)。

### 6. 人工審查仍然是最後關卡

我會閱讀每一個 diff。我最仔細檢查的是安全邊界（身份驗證、付款、環境隔離）、並行處理，以及任何不可逆的操作（migration、刪除）。

## 值得投資的防護措施

| 防護措施 | 原因 |
| --- | --- |
| 設定有問題時以失敗收場（fail closed） | 缺少環境變數時應該令應用程式停止，而不是令 UAT 指向 production |
| 分開 UAT 和 production 憑證 | Agent 會執行指令，所以要令 production 遙不可及 |
| 要求證據，而不是聲稱 | 「給我看測試輸出」勝過「現在應該可以了」 |
| 不要把機密資料放進提示詞 | 使用 secret manager 和佔位符；提示詞最終會出現在日誌中 |
| 經常 commit | 當 agent 走錯方向時容易回滾 |

## 我常用的提示詞模式

- **先訪問我：**「規劃之前，就規格中任何含糊的地方問我最多 5 個問題。」
- **對抗式審查：**「以一位充滿敵意的安全審查員身份審查這個 diff。列出具體的攻擊手法，而不是風格問題。」
- **解釋舊有程式碼：**「這是一個舊有排程工作的反編譯程式碼。把它的行為描述成一份規格，包括輸入、輸出和副作用，然後列出任何看似 bug 的地方。」
- **平行工作：**把互不相干的任務（例如後端 API 與管理介面）分配給不同的 subagent，然後整合並執行完整的測試套件。

## 參考資料

- [GitHub Spec Kit: open-source toolkit for spec-driven development](https://github.com/github/spec-kit)
- [GitHub Blog: Spec-driven development with AI: Get started with a new open source toolkit](https://github.blog/ai-and-ml/generative-ai/spec-driven-development-with-ai-get-started-with-a-new-open-source-toolkit/)
