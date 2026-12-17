---
sidebar_position: 4
description: "給軟體工程師的端到端 AI 工作流程，從理解程式碼庫到程式碼審查與事故處理，涵蓋工具模式、工作區設定、驗證、安全風險、研究證據，以及一個完整的錯誤修復範例。"
author: ShigureDD
tags:
  - AI Agents
  - Software Engineering
  - Developer Productivity
keywords:
  - AI workflow
  - AI coding agent
  - AGENTS.md
  - Google Antigravity
  - Codex
  - Gemini
  - AI code review
  - prompt injection
  - DORA
  - developer productivity
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# 軟體工程師的 AI 工作流程

我每天都在使用 Gemini、Codex 和 Google Antigravity。本頁整理我在整個軟體生命週期中的端到端工作流程：
什麼情況下該用哪一種 AI 模式、如何一次性設定好儲存庫、每日循環、如何驗證，以及風險在哪裡。

關於內層的規格、計畫、測試、實作循環，請參考
[使用 AI 程式代理進行規格驅動開發](/docs/artificial-intelligence/ai-agents/spec-driven-development)。
本頁則是包覆在它外面的更大框架。

## 哪些改變了，哪些沒有

| 改變了 | 沒有改變 |
| --- | --- |
| 撰寫程式碼變便宜了；閱讀與檢查程式碼成為新的瓶頸 | 你合併的每一行程式碼都由你負責，不論是誰打出來的 |
| 代理可以自行執行指令、測試和瀏覽器 | 測試、CI 與審查仍然是把關的關卡 |
| 你會花更多時間撰寫脈絡（規格、`AGENTS.md`、提示詞） | 清楚的需求仍然決定最終結果 |
| 你可以平行執行多個代理 | 你的注意力仍是最稀缺的資源 |

研究結果也支持這個觀點。2025 年 DORA 報告將 AI 稱為**放大器**：它會放大組織既有的優勢與弱點
（[DORA 2025](#參考資料)）。紮實的測試與小批次交付會讓 AI 更快；薄弱的基礎則只會讓問題更大聲。

## AI 在軟體開發生命週期中能幫上忙的地方

| 階段 | 適合交給 AI 的工作 | 仍由你負責的部分 |
| --- | --- | --- |
| 理解程式碼庫 | 解釋模組、端到端追蹤一個請求、繪製相依關係圖 | 對照程式碼檢查這些解釋 |
| 設計與規格 | 透過提問找出缺漏、列出邊界情況、比較方案 | 決策本身及其取捨 |
| 實作 | 範圍明確、遵循既有模式的小型變更 | 範圍、架構、命名 |
| 測試 | 將驗收條件轉成會失敗的測試、補上邊界情況 | 測試是否檢查了正確的東西 |
| 除錯 | 重現問題、二分搜尋、閱讀日誌與堆疊追蹤、提出假設 | 確認根本原因，而不只是症狀 |
| 審查 | 第一輪審查、安全檢查清單、為審查者撰寫摘要 | 核准與合併 |
| 文件 | 從 diff 起草 README、ADR、變更日誌 | 正確性與語氣 |
| 維運與事故 | 摘要日誌、起草 runbook 步驟、撰寫事後檢討的時間軸 | 任何對正式環境的操作 |

2026 年 Stack Overflow 調查也呈現同樣的分布：最常見的 AI 工作是在熟悉領域產生程式碼（69%）、
除錯或重構（64%）以及撰寫測試（58%），而在溝通與設計工作上的使用率則明顯下降
（[Stack Overflow 2026](#參考資料)）。

## 選擇合適的模式

| 模式 | 最適合 | 範例（2026 年 12 月驗證） |
| --- | --- | --- |
| 行內補全 | 樣板程式碼、完成你心中已有的一行或一個區塊 | GitHub Copilot 行內建議 |
| 對話 | 提問、解釋、一次性的程式片段 | 任何對話助理；IDE 中的 Copilot Chat |
| IDE 中的代理 | 想要邊看邊引導的多檔案變更 | Antigravity IDE、VS Code 中的 Copilot、Claude Code 與 Codex 的 IDE 擴充功能 |
| CLI 代理 | 以終端機為主的工作、腳本、與 CI 相關的任務 | Antigravity CLI（`agy`）、Codex CLI、Claude Code、Gemini CLI |
| 背景或雲端代理 | 規格明確、最後產出 pull request 的工單 | GitHub.com 上的 Copilot、Jules、Codex Web |
| 多代理管理器 | 平行處理多個獨立任務 | Antigravity App |

以下工具說明僅限於其官方文件所述內容：

- **Google Antigravity** 提供 App（平行管理多個本機代理）、CLI、IDE 與 SDK。
- **Gemini CLI** 是開源專案，但自 2026 年 6 月 18 日起，免費及 Google AI Pro / Ultra 使用者已轉移至
  Antigravity CLI；Gemini CLI 現在改為支援企業版 Gemini Code Assist 而持續維護。
- **Codex CLI** 在本機執行；雲端代理 Codex Web 位於 chatgpt.com/codex。
- **Jules** 在虛擬機器中執行，會複製你的儲存庫，並在修改程式碼前先顯示計畫供你核准。
- **GitHub.com 上的 Copilot** 可以在雲端開發環境中研究、規劃與實作，執行測試與 linter，並開啟 pull request。
- **Claude Code** 可在終端機、IDE、桌面應用程式與瀏覽器中執行。

我的經驗法則：越難事先描述清楚的任務，我就越靠近編輯器工作。只有具備明確驗收條件的工單才會交給雲端代理。

## 一次性設定工作區

### 1. 儲存庫脈絡檔案

`AGENTS.md` 是一種開放格式，「給代理看的 README」，已被超過 6 萬個開源專案採用，
並由 Codex、Jules、Gemini CLI、Copilot coding agent 等眾多工具讀取（[agents.md](#參考資料)）。

| 檔案 | 讀取者 |
| --- | --- |
| `AGENTS.md` | Codex、Jules、Copilot coding agent、Antigravity，以及 Claude Code（可取代 `CLAUDE.md`） |
| `GEMINI.md` | Gemini CLI（預設檔名，可設定為同時讀取 `AGENTS.md`）、Antigravity |
| `CLAUDE.md` | Claude Code |

我只維護一份 `AGENTS.md` 作為唯一真實來源，避免把它複製到各工具專屬的檔案中。

```markdown
# AGENTS.md

## Setup
- Install: `make install`
- Run tests: `make test` (must pass before every commit)
- Lint and type check: `make lint`

## Conventions
- Python 3.12, type hints required, money is always `Decimal`
- Follow the existing module layout under `src/billing/`

## Boundaries
- Never edit files under `migrations/` without asking
- Never read `.env` or print secrets
- Use the UAT database only
```

### 2. Skills 與 MCP 伺服器

- **Agent Skills** 用來封裝可重複的流程（發布、資料遷移、事故分流）。請參考
  [Agent Skills](/docs/artificial-intelligence/ai-agents/agent-skills)。
- **MCP 伺服器**讓代理使用真正的工具：議題追蹤系統、資料庫、瀏覽器、雲端主控台。請參考
  [Model Context Protocol](/docs/artificial-intelligence/ai-agents/model-context-protocol)。

規則（rules）用於限制（「一律使用 zod」），skills 用於流程（「如何執行資料遷移」）。
Antigravity 的文件也是這樣劃分的（[Antigravity rules](#參考資料)）。

### 3. 權限與沙箱

先決定代理在不詢問的情況下可以做哪些事。在 Antigravity 中，預設的 **Request Review** 預設組合會在終端機沙箱內執行指令，
沙箱外的任何操作都會先詢問；**Turbo** 則不受限制地執行所有操作。你自己設定的允許、拒絕與詢問規則永遠優先
（[Antigravity agent settings](#參考資料)）。

我的預設做法：在沙箱中執行指令、機器上不放正式環境憑證，任何推送、部署、刪除或觸及資料庫的操作都需要明確核准。

### 4. 使用 Git worktree 平行執行代理

每個代理使用一個 worktree，讓平行的變更互不干擾：

```bash
git worktree add ../app-bug-412 -b fix/bug-412
git worktree list
git worktree remove ../app-bug-412
```

## 每日循環

```mermaid
flowchart LR
    C["Context (ticket, AGENTS.md)"] --> P[Plan]
    P --> S[Small change]
    S --> V["Verify (tests, lint, run it)"]
    V -->|fails| S
    V -->|passes| R[Review the diff]
    R --> M[Commit]
    M --> C
```

1. **脈絡**：讓代理看工單、規格與相關檔案。
2. **計畫**：在寫程式碼前先要求計畫，並像審查設計文件一樣審查它。
3. **小型變更**：每一步只處理一件事，小到幾分鐘內就能審查完。
4. **驗證**：真實的指令、真實的輸出（見下一節）。
5. **審查**：自己先讀 diff，再取得第二意見。
6. **提交**：經常提交，讓回復的成本很低。

[SDD 頁面](/docs/artificial-intelligence/ai-agents/spec-driven-development)深入說明了第 1 到第 4 步。

## 驗證：證據勝於宣稱

代理說「完成了」只是一種宣稱。請要求證據：

| 檢查項目 | 要求代理提供 |
| --- | --- |
| 測試 | 確切的指令與輸出，包括修復前失敗的那次執行 |
| 型別檢查與 lint | 乾淨的輸出，而不是「應該沒問題」 |
| CI | 推送後的分支上綠燈的 pipeline |
| 執行應用程式 | 真實流程中的螢幕截圖、HTTP 回應或日誌 |
| 範圍 | `git diff --stat`，讓你能發現意料之外的檔案 |

這與開發者的回報一致：在 2026 年 Stack Overflow 調查中，48% 的人只有在能輕鬆驗證輸出時才信任 AI
（[Stack Overflow 2026](#參考資料)）。讓驗證變簡單，你就能信任更多的工作成果。

## 程式碼審查中的 AI

AI 審查者很適合做第一輪審查，但它們不是核准者。

- **Copilot code review** 會審查 pull request 的變更、找出潛在問題並建議修正。預設情況下，它的審查不計入必要核准數；
  管理員可以啟用 Copilot 核准（[GitHub Docs](#參考資料)）。我仍然要求必須有人類核准。
- **GitHub 上的 Gemini Code Assist** 會摘要 pull request 並撰寫深入的審查；你可以在 PR 留言中使用 `/gemini` 追問
  （[Google Developers](#參考資料)）。

我的用法：先讓 AI 審查跑完，修掉容易處理的問題，再請人類審查設計、安全邊界以及任何不可逆的部分。

## 安全與防護

| 風險 | 表現形式 | 我的做法 |
| --- | --- | --- |
| 提示詞中的機密 | 把 `.env` 內容或 token 貼到對話中 | 使用預留位置與機密管理工具；提示詞最後會進到日誌裡 |
| 提示詞注入（OWASP LLM01:2026） | README、議題或網頁要求代理執行某個指令 | 將抓取的內容視為不可信任；保持核准機制開啟 |
| 過度代理權限（OWASP LLM03:2026，2025 年為 LLM06） | 代理擁有超出任務所需的工具或權限 | 最小權限、沙箱、不放正式環境憑證 |
| 幻覺套件（「slopsquatting」） | 代理加入一個不存在、或已被攻擊者註冊的相依套件 | 安裝前先在套件登錄庫上確認每一個新的相依套件 |
| 授權 | 產生的程式碼與公開程式碼相符 | 使用工具提供的公開程式碼過濾或參照功能 |
| 資料保留 | 你的程式碼以公司未核准的方式被保存或使用 | 在工作程式碼上使用前，先確認方案的資料與保留設定 |

表格背景說明：

- OWASP 的 **Top 10 for LLM Applications 2026** 將提示詞注入維持在 LLM01，並把過度代理權限移到 LLM03
  （2025 年版本中為 LLM06）。另一份 **Top 10 for Agentic Applications 2026** 則加入代理專屬的風險，例如
  Agent Goal Hijack（ASI01）、Tool Misuse and Exploitation（ASI02）與 Unexpected Code Execution（ASI05）
  （[OWASP](#參考資料)）。
- 一篇 USENIX Security 2025 論文使用 16 個 LLM 產生 576,000 個程式碼樣本，發現商用模型的平均幻覺套件比例至少為 5.2%，
  開源模型則為 21.7%，共出現 205,474 個不重複的幻覺套件名稱（[Spracklen et al.](#參考資料)）。
  以「slopsquatting」稱呼搶註這些名稱的行為，是由 PSF 駐點開發者 Seth Larson 提出的（[Socket](#參考資料)）。
- GitHub 表示，與公開程式碼相符的情況通常出現在不到百分之一的 Copilot 行內建議中，
  而程式碼參照功能會顯示相符的儲存庫與授權（[GitHub Docs](#參考資料)）。

## 證據怎麼說

| 來源 | 主要發現 |
| --- | --- |
| **DORA 2025** State of AI-assisted Software Development（近 5,000 名受訪者） | 90% 在工作中使用 AI；超過 80% 認為 AI 提升了生產力；30% 表示對 AI 產生的程式碼幾乎或完全不信任。AI 採用現在與吞吐量及產品績效呈正向關係，但與交付穩定性仍呈負向關係。 |
| **METR 2025** 隨機對照試驗（16 名資深開源開發者，246 個真實議題） | 允許使用 AI 時，任務多花了 19% 的時間（信賴區間 +2% 到 +39%）。開發者事前預期會加快 24%，事後仍相信 AI 讓他們加快了 20%。 |
| **METR 2026 年 2 月**更新 | METR 現在將 2025 年的結果標示為過時。新研究受到選擇效應影響（30% 到 50% 的開發者略過了不想在沒有 AI 的情況下完成的任務），因此 METR 認為新資料只是非常薄弱的證據，但相信開發者在 2026 年初的速度提升可能更大。 |
| **Stack Overflow 2026** 調查（30,903 份回覆） | 73% 每天使用程式助理與代理；48% 在能輕鬆驗證輸出時信任 AI；只有 6.6% 在重要的工作決策上信任它。 |

截至撰寫本文時（2026 年 12 月），DORA 研究彙整頁列出的最新報告為 2025 年版，因此本文使用 2025 年版本。

我的解讀：個人速度感覺很棒，但很難衡量，而且可能掩蓋下游成本。DORA 給出的答案是控制系統：
紮實的自動化測試、成熟的版本控制與快速的回饋循環。這也是我優先投資的地方。

## 實作範例：修正四捨五入錯誤

**工單 BUG-412：**「金額 0.125 的發票總額顯示為 0.12。財務部門預期為 0.13（四捨五入，half up）。」

**1. 理解。** 動手改程式碼前先提問：

```text
Read AGENTS.md. Find where invoice totals are rounded. Explain the current
rounding behavior and list every caller. Do not change any files.
```

代理在 `src/billing/money.py` 中找到 `round(value, 2)`。Python 對 `Decimal` 值採用銀行家捨入（half to even），
因此 0.125 會變成 0.12。

**2. 用會失敗的測試重現問題。**

```text
Write a failing test for BUG-412 in tests/test_money.py. Run it and show me
the failure output. Do not fix the code yet.
```

```python
from decimal import Decimal

from billing.money import round_money


def test_round_half_up_for_invoice_totals():
    assert round_money(Decimal("0.125")) == Decimal("0.13")
```

**3. 規劃。**

```text
Propose the smallest fix. List other callers of round_money that could change
behavior and the tests you will add for them.
```

**4. 修正。**

```python
from decimal import ROUND_HALF_UP, Decimal


def round_money(value: Decimal) -> Decimal:
    return value.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
```

**5. 驗證。**

```text
Run make test and make lint. Paste the full output and git diff --stat.
```

**6. 審查。**

```text
Review this diff as a finance auditor. Which existing totals change after this
fix? Are any stored values recalculated?
```

最後這個問題很重要：修改捨入方式可能會改變歷史發票。這個決定應該交給人類，而不是代理。

**7. 提交並開啟 PR**，以 AI 審查作為第一輪，並由人類核准。

## 反模式

- 沒看到輸出就接受「所有測試都通過」。
- 把一個模糊、需要好幾天的任務交給單一代理，最後才審查 3,000 行的 diff。
- 在工作電腦上以正式環境憑證或 Turbo 模式執行代理。
- 只因為代理建議就安裝相依套件，沒有先查套件登錄庫。
- 讓 AI 核准並合併 pull request，流程中完全沒有人類參與。
- 把指示複製到五個各工具專屬的檔案，結果內容逐漸不一致。
- 以產生的程式碼行數或花費的 token 來衡量成功，而不是實際交付的成果。

## 檢查清單

- [ ] `AGENTS.md` 包含設定、測試指令、慣例與邊界
- [ ] 重複流程使用 Skills，只接入你信任的 MCP 伺服器
- [ ] 開啟沙箱，推送、部署、刪除與資料庫寫入都需要核准
- [ ] 代理無法存取任何機密或正式環境憑證
- [ ] 每個平行代理各用一個 worktree
- [ ] 寫程式碼前先審查計畫
- [ ] 修復前先有會失敗的測試
- [ ] 每一個「完成」都有證據：測試輸出、lint、CI、真實執行
- [ ] 新的相依套件都已在套件登錄庫上確認
- [ ] AI 審查作為第一輪，合併需人類核准

## 參考資料

- [AGENTS.md](https://agents.md/)
- [Gemini CLI: Provide context with GEMINI.md files](https://geminicli.com/docs/cli/gemini-md/)
- [Gemini CLI on GitHub](https://github.com/google-gemini/gemini-cli)
- [Google Antigravity](https://antigravity.google/)
- [Google Antigravity Docs: Rules](https://antigravity.google/docs/rules/)
- [Google Antigravity Docs: Agent settings](https://antigravity.google/docs/agent-settings/)
- [Claude Code overview](https://code.claude.com/docs/en/overview)
- [Claude Code: How Claude remembers your project](https://code.claude.com/docs/en/memory)
- [OpenAI Codex on GitHub](https://github.com/openai/codex)
- [Jules: Getting started](https://jules.google/docs/)
- [GitHub Docs: GitHub Copilot on GitHub.com](https://docs.github.com/en/copilot/concepts/copilot-surfaces/copilot-on-github)
- [GitHub Docs: Agentic code review](https://docs.github.com/en/copilot/concepts/agent-capabilities/agent-powered-workflows-and-operations/code-review)
- [GitHub Docs: GitHub Copilot in IDEs (references to matching public code)](https://docs.github.com/en/copilot/concepts/copilot-surfaces/copilot-in-ides)
- [Google Developers: Review GitHub code using Gemini Code Assist](https://developers.google.com/gemini-code-assist/docs/review-github-code)
- [OWASP Top 10 for LLM Applications 2026](https://genai.owasp.org/top-10-for-llm-applications-2026/)
- [OWASP Top 10 for LLM Applications 2025](https://genai.owasp.org/llm-top-10/)
- [OWASP LLM01:2025 Prompt Injection](https://genai.owasp.org/llmrisk/llm01-prompt-injection/)
- [OWASP LLM06:2025 Excessive Agency](https://genai.owasp.org/llmrisk/llm062025-excessive-agency/)
- [OWASP Top 10 for Agentic Applications 2026](https://genai.owasp.org/top-10-for-agentic-applications-2026/)
- [Spracklen et al., We Have a Package for You! (USENIX Security 2025)](https://arxiv.org/abs/2406.10279)
- [Socket: Slopsquatting](https://socket.dev/blog/slopsquatting-how-ai-hallucinations-are-fueling-a-new-class-of-supply-chain-attacks)
- [Stack Overflow Developer Survey 2026](https://survey.stackoverflow.co/2026/)
- [Stack Overflow Developer Survey 2026: AI](https://survey.stackoverflow.co/2026/ai)
- [Google Cloud Blog: Announcing the 2025 DORA Report](https://cloud.google.com/blog/products/ai-machine-learning/announcing-the-2025-dora-report)
- [DORA: State of AI-assisted Software Development 2025](https://dora.dev/research/2025/dora-report/)
- [DORA Research archive](https://dora.dev/research/)
- [METR: Measuring the Impact of Early-2025 AI on Experienced Open-Source Developer Productivity](https://metr.org/blog/2025-07-10-early-2025-ai-experienced-os-dev-study/)
- [METR: We are Changing our Developer Productivity Experiment Design (February 2026)](https://metr.org/blog/2026-02-24-uplift-update/)
- [Git: git-worktree documentation](https://git-scm.com/docs/git-worktree)
