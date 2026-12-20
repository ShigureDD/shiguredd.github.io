---
sidebar_position: 5
description: 如何把 Google Stitch 與 enhance-prompt、design-md、stitch-design-taste、stitch-loop 和 remotion 等 agent skills 配合使用，由粗略構思一路走到 DESIGN.md、生成的畫面、程式碼和導覽影片。
author: ShigureDD
tags:
  - AI Agents
  - Agent Skills
  - Google Stitch
keywords:
  - Google Stitch
  - Stitch MCP
  - agent skills
  - DESIGN.md
  - enhance-prompt
  - design-md
  - stitch-design-taste
  - stitch-ui-design
  - stitch-loop
  - remotion
  - Antigravity
  - UI 設計工作流程
last_update:
  date: 2026/12/20 GMT+8
  author: ShigureDD
---

# 使用 Google Stitch skills

Google Stitch 可以把文字提示或圖片轉換成 UI 畫面和前端程式碼。單靠 Stitch 本身，成果好壞取決於你給它的提示。Agent skills 正好補上這個缺口：它們教你的 coding agent 如何寫出有力的 Stitch 提示、如何把設計系統保存在 `DESIGN.md` 檔案、如何以迴圈方式逐頁建立網站，以及如何把成果轉成程式碼或影片。

本頁介紹這個 workspace 已安裝的六個與 Stitch 相關的 skills、各自適用的時機，以及它們如何串連起來。本頁假設你已經知道 skill 是甚麼、MCP 有甚麼用途。如果還未了解，請先閱讀 [Agent Skills](/docs/artificial-intelligence/ai-agents/agent-skills) 和 [Model Context Protocol](/docs/artificial-intelligence/ai-agents/model-context-protocol)。

:::note
Stitch 和 Stitch skills 變化很快。本頁內容反映截至撰寫時（2026 年 12 月）的狀態。依賴任何細節之前，請先查閱本頁末尾參考資料中列出的官方頁面。
:::

## Skills 一覽

| Skill | 用途 | 輸入 | 輸出 | 來源 |
| --- | --- | --- | --- | --- |
| `enhance-prompt` | 把模糊的 UI 構思改寫成結構清晰、可直接交給 Stitch 的提示 | 粗略構思，可另附 `DESIGN.md` | 優化後的提示，可另寫 `next-prompt.md` | 官方（`google-labs-code/stitch-skills`） |
| `stitch-design-taste` | 撰寫有主見、避免千篇一律的設計系統 | 品牌或產品描述 | `DESIGN.md` | 社群（註明出自 `Leonxlnx/taste-skill`） |
| `design-md` | 描述現有 Stitch 畫面的設計系統 | 至少有一個畫面的 Stitch 專案 | `DESIGN.md` | 官方（`google-labs-code/stitch-skills`） |
| `stitch-ui-design` | 在 Stitch 生成和修改畫面的提示指南 | 畫面構思加上 `DESIGN.md` | Stitch 畫面、HTML 和 CSS 匯出 | 社群（本地 skill，未公開來源） |
| `stitch-loop` | 每次迭代建立一頁，逐步建成多頁網站 | `SITE.md`、`DESIGN.md` 和接力檔案 | 每次執行產生一個新頁面及下一個接力檔案 | 官方（`google-labs-code/stitch-skills`） |
| `remotion` | 為 Stitch 畫面製作導覽影片 | Stitch 專案 | Remotion 專案和 MP4 | 官方（`google-labs-code/stitch-skills`） |

「官方」指該 skill 發佈於 [google-labs-code/stitch-skills](https://github.com/google-labs-code/stitch-skills) repository。該 repository 自述並非 Google 官方支援的產品，因此應把它視為 Google Labs 的範例合集，而不是受支援的 SDK。部分已安裝的副本雖然現時已收錄於官方 repository，front matter 仍寫着 `source: community`；上表以 repository 為準。

## Stitch 是甚麼

Google 在 2025 年 5 月的 Google I/O 上發佈 Stitch，作為 Google Labs 的一項實驗。發佈文章介紹了以下功能：

- 以自然語言生成 UI，可包括顏色和版面提示。
- 以圖片、草圖、螢幕截圖或線框圖生成 UI。
- 為一個畫面生成多個變體，以比較不同版面和風格。
- 把設計貼到 Figma，或匯出前端程式碼。

Stitch 推出時使用 Gemini 2.5 Pro。此後模型、模式和使用限制都有所改變，日後亦可能再變，請到 Stitch 網站查看最新選項。截至撰寫時，`stitch.withgoogle.com` 會重新導向至 `stitch.google.com`。

Stitch 亦提供 MCP server，這正是 skills 能發揮作用的原因：你的 agent 可以透過 MCP 列出專案、讀取畫面和生成新畫面，不用你把提示逐一複製到瀏覽器。

## 設定

### 1. 建立 Stitch 帳戶和 API key

用 Google 帳戶登入 Stitch。Skills repository 的 README 指示在 Stitch 的 **Settings, API Keys** 建立 API key，或按照 Stitch MCP 設定指南使用 OAuth 或 Google Cloud 驗證。

請把 key 當作密碼看待。把它放在使用者層級的設定或環境變數中，切勿放進任何 repository。

### 2. 把 Stitch MCP server 加入 Antigravity

Stitch MCP server 的 URL 是 `https://stitch.googleapis.com/mcp`。在 Antigravity 中，把它加到全域 MCP 設定 `~/.gemini/config/mcp_config.json`：

```json title="~/.gemini/config/mcp_config.json"
{
  "mcpServers": {
    "stitch": {
      "serverUrl": "https://stitch.googleapis.com/mcp",
      "headers": {
        "X-Goog-Api-Key": "<YOUR_STITCH_API_KEY>"
      }
    }
  }
}
```

然後確認該 server 出現在 **Customizations, Installed, MCP Servers** 之下，或在 Antigravity CLI 執行 `/mcp`。應優先使用全域檔案而不是 workspace 的 `.agents/mcp_config.json`，這樣 key 就不會進入 Git。README 亦提供 Claude Code、Codex、Cursor 和 VS Code 的設定片段。

### 3. 安裝 skills

Skills 可以放在兩個位置：

| 範圍 | 位置 | 適用情況 |
| --- | --- | --- |
| 全域（使用者） | `~/.agents/skills/` 或 `~/.gemini/config/skills/` | 想在每個專案都使用的 skills |
| 專案（workspace） | `<repo>/.agents/skills/` | 需要透過 Git 與整個團隊共用的 skills |

官方 skills 以 `skills` CLI 安裝：

```bash
# All official Stitch skills, globally, for Antigravity
npx skills add google-labs-code/stitch-skills --skill '*' -a antigravity -g

# The same, but only in the current workspace (omit -g)
npx skills add google-labs-code/stitch-skills --skill '*' -a antigravity

# Pick skills interactively
npx skills add google-labs-code/stitch-skills
```

該 repository 亦把 skills 包裝成三個 Antigravity plugins（`stitch-design`、`stitch-build`、`stitch-utilities`），可用 `agy plugin install` 安裝。`stitch-design-taste` 等社群 skills 則要從各自的 repository 安裝，或手動複製到 skills 資料夾。

### 4. 確認 skills 已載入

開啟新的 agent 工作階段，提出一個應會觸發 skill 的問題，例如「Enhance this Stitch prompt: make a settings page」。Agent 應表示它正在讀取 `enhance-prompt/SKILL.md`。如果沒有，請檢查資料夾名稱是否與 skill front matter 中的 `name` 相符，以及 skill 是否直接放在上述其中一個 skills 資料夾之下。載入機制請參閱 [Agent Skills](/docs/artificial-intelligence/ai-agents/agent-skills)。

## 工作流程

這些 skills 組成一條流水線。單一任務很少需要用齊全部，但以下是由構思到影片的完整路徑。

```mermaid
flowchart TD
  A["粗略構思"] --> B["enhance-prompt"]
  B --> C{"已有 Stitch 畫面？"}
  C -->|"沒有，從頭開始"| D["stitch-design-taste"]
  C -->|"有"| E["design-md"]
  D --> F["DESIGN.md（唯一事實來源）"]
  E --> F
  F --> G["stitch-ui-design：生成畫面"]
  G --> H["stitch-loop：每次迭代一頁"]
  H --> I["匯出程式碼 / 前端實作"]
  I --> J["remotion：導覽影片"]
  F -.->|"之後每一步都會讀取"| B
```

關鍵在於 `DESIGN.md` 是顏色、字體、元件和版面的唯一事實來源。之後每一步都會讀取它，所以即使在不同日子生成的畫面，看起來仍像同一個產品。這與把規格保存在 repository 中的習慣相同，詳見 [Spec-Driven Development](/docs/artificial-intelligence/ai-agents/spec-driven-development)。

## 逐個 skill 介紹

### enhance-prompt

**用途。** 把簡短的構思改寫成結構化的 Stitch 提示。它會檢查缺少甚麼（平台、頁面類型、結構、視覺風格、顏色、元件），把含糊的字眼換成 UI 和 UX 術語，加入氛圍描述，並按順序列出頁面各部分。如果有 `DESIGN.md`，它會把相關 tokens 複製到 `DESIGN SYSTEM (REQUIRED)` 區塊。顏色會寫成名稱、hex 色碼和用途。

**適用時機。** 任何 Stitch 生成之前，特別是你最初的構思只有一句話的時候。

**不適用時機。** 當你已有一個遵循 `DESIGN.md` 的詳細提示，或只想修改現有畫面的某一個元素時。小而精準的修改比重寫整個提示更有效。

**提示範例。**

```text
Use enhance-prompt on this idea: "a settings page for my blog admin".
Read DESIGN.md first and include its colours.
```

**輸出。** 一個包含一行摘要、設計系統區塊和編號頁面結構的提示。它亦可以把結果寫入 `next-prompt.md`，供 `stitch-loop` 使用。

### stitch-design-taste

**用途。** 撰寫一份刻意遠離一般「AI 感」介面的 `DESIGN.md`。它使用三個刻度：Design Variance、Motion Intensity 和 Visual Density，每個由 1 至 10（預設為 8、6 和 4）。它執行嚴格規則：最多一種強調色且飽和度低於 80%、不用紫色或霓虹「AI」配色、不用純黑、不用 Inter 字體、標題不用一般襯線字體、variance 高時不用置中 hero、不用一排三張相同卡片，以及每個畫面只有一個主要行動呼籲。由於 Stitch 生成的是靜態畫面，它的動態部分描述的是程式碼階段的意圖，而不是 Stitch 會呈現的效果。

**適用時機。** 開始一個新產品或重新設計、尚未有設計系統，並且想要一個有主見的起點時。

**不適用時機。** 已有品牌指引時。它的規則是意見而非標準，部分會與既有品牌衝突。這種情況下，應把它當作檢查清單並調整規則，而不是照抄。

**提示範例。**

```text
Use stitch-design-taste to write DESIGN.md for a personal engineering blog
built with Docusaurus. Dark theme by default, one blue accent, calm and technical.
Set Variance 5, Motion 3, Density 5.
```

**輸出。** 一份 `DESIGN.md`，包含視覺主題與氛圍、色板與用途、字體排印、元件樣式、版面、動態與互動，以及禁止的反模式等章節。

官方 repository 有一個類似的 skill，名為 `taste-design`。已安裝的 `stitch-design-taste` 是社群版本，其 front matter 註明出自 `Leonxlnx/taste-skill`。

### design-md

**用途。** 透過 Stitch MCP server 讀取現有 Stitch 專案，下載畫面的 HTML 和螢幕截圖，並以淺白、語義化的語言描述設計系統。例如它會寫「柔和的圓角」而不是原始 CSS 數值，並為每種顏色提供描述性名稱、hex 色碼和用途。

**適用時機。** 你已經在 Stitch 設計了畫面（手動或用提示），並希望之後的畫面與之一致時。

**不適用時機。** 專案尚未有畫面時（至少需要一個），或真正的事實來源是你自己的程式碼庫時。對於已上線的網站，CSS 才是事實；從 Stitch 畫面生成的內容可能與之偏離。

**提示範例。**

```text
Use design-md to analyse my Stitch project "Blog redesign"
and write the result to .stitch/DESIGN.md.
```

**輸出。** 一份 `DESIGN.md`，包含視覺主題、色板與用途、字體排印、元件樣式和版面原則。

### stitch-ui-design

**用途。** 針對 Stitch 本身的提示指南。內容涵蓋具體描述畫面、指明視覺風格、描述多畫面流程、說明平台，以及列出功能需求。它亦涵蓋修改技巧：在畫面上加註以修改某一區域、要求生成變體，以及以小步驟改進設計，而不是寫一個龐大的提示。最後介紹匯出選項：HTML 和 CSS 程式碼，或貼到 Figma。

**適用時機。** 你或你的 agent 直接為 Stitch 撰寫提示並希望結構一致時，或你剛開始使用 Stitch 時。

**不適用時機。** 建立整個多頁網站（請用 `stitch-loop`），或撰寫設計系統本身（請用 `stitch-design-taste` 或 `design-md`）。已安裝副本中部分模型資料已經過時，因此有關模型和限制的資訊，應以 Stitch 網站為準，而不是以該 skill 為準。

**提示範例。**

```text
Use stitch-ui-design to write a Stitch prompt for a mobile reading view
of a blog post, following DESIGN.md. Then suggest two variants to compare.
```

**輸出。** 一個 Stitch 提示、在你的 Stitch 專案中生成的畫面，以及建議的下一步修改。

### stitch-loop

**用途。** 每次建立一頁，逐步建成網站。每次執行都會讀取接力檔案 `.stitch/next-prompt.md`，其 front matter 指明要建立的頁面。它亦會讀取 `.stitch/SITE.md`（網站規劃和網站地圖）和 `.stitch/DESIGN.md`。它透過 Stitch MCP server 生成頁面，把 HTML 和螢幕截圖儲存在 `.stitch/designs/`，把頁面整合到網站，並且必須在最後寫入下一個接力檔案，讓下一次執行知道要建立甚麼。它可以選擇使用 Chrome DevTools MCP server 以視覺方式檢查頁面。

**適用時機。** 你需要多個共用同一設計系統的頁面，並且願意在每次執行之間檢閱每一頁時。

**不適用時機。** 只需要單一畫面時，或網站已經建於 Docusaurus 等框架時。這個迴圈會寫出它自己的靜態頁面，之後你要手動移植。

**提示範例。**

```text
Use stitch-loop. SITE.md lists five pages for a portfolio site.
Build the next page from .stitch/next-prompt.md, then write the next baton.
```

**輸出。** 每次執行產生一個新頁面、更新後的 `SITE.md` 和 `metadata.json`，以及新的 `next-prompt.md`。官方 repository 亦有一個 `site-md` skill，可以為你寫出第一份 `SITE.md`。

### remotion

**用途。** 用 [Remotion](https://www.remotion.dev/docs/)（一個以程式碼製作影片的 React 框架）把 Stitch 畫面轉成導覽影片。它透過 Stitch MCP server 取得畫面，寫出 `screens.json` 清單，建立包含投影片和轉場元件的 Remotion 專案，並以 `npx remotion render` 輸出成品。

**適用時機。** 向不會打開 Stitch 的人展示設計時，例如在 pull request、示範或設計檢閱中。

**不適用時機。** 幾張螢幕截圖已經足夠時，或你需要真實的產品錄影時。影片展示的是帶有轉場和縮放效果的靜態畫面，不會展示真正的互動。

**提示範例。**

```text
Use remotion to make a 30 second walkthrough of my Stitch project
"Blog redesign", with a fade between each screen.
```

**輸出。** 一個可以用 `npm run dev` 在 Remotion Studio 預覽的 Remotion 專案，以及輸出的 MP4。Remotion 有自己的授權條款；在公司內使用前請先查閱。

## 實例：本 blog

本網站走過了工作流程的前半部分。`stitch-design-taste` skill 獲提供現有的 Docusaurus 樣式，並被要求把它們描述成設計系統，刻度按文件網站設定（Variance 5、Motion 3 至 4、Density 5）。成果是本 repository 根目錄的 `DESIGN.md` 檔案。

以下節錄（經整理）自本 repository 的 `DESIGN.md`：

```markdown
# Design System: ShigureDD's Blog

## 1. Visual Theme & Atmosphere

A quiet engineering notebook. The default theme is dark, a cool graphite canvas with raised panels that read like terminal windows and code reviews. The light theme is "drafting paper": an off-white sheet with crisp grey hairlines, ink-dark text and a pale blue reading path rail. Both themes share one restrained blue accent, used for links, focus rings and primary buttons, and little else.

## 2. Color Palette & Roles (dark theme, default)

- **Graphite Canvas** (#0e1116): page background, navbar and docs sidebar.
- **Slate Surface** (#161b22): cards, panels and fenced code blocks.
- **Raised Console** (#1c2330): inline code and the sidebar hover/active background.
- **Soft Ink** (#e6edf3): body text.
- **Muted Fog** (#9aa4b2): secondary text, metadata, captions.
- **Hairline Rule** (#262d38): borders and dividers.
- **Signal Blue** (#4d9fff): the single accent. Links, focus rings, primary buttons.
```

有兩個細節值得留意。第一，該檔案寫明 CSS 仍是事實來源，並記錄了現有網站在哪些地方違反 taste 規則（例如藍色強調色的飽和度高於該 skill 所允許的）。這令設計檔案保持誠實，而不是假裝網站完美無瑕。第二，每種顏色都有名稱和用途，這正是 `enhance-prompt` 複製到 Stitch 提示中的格式。

### 提示 Stitch 設計新的文件首頁畫面

假設你想為 Learn 部分設計一個新的首頁畫面。請 agent 以 `DESIGN.md` 作為上下文執行 `enhance-prompt`：

```text
Use enhance-prompt with DESIGN.md as context. Idea: a landing screen for the
"Learn" docs section of ShigureDD's Blog that helps readers pick a topic.
Then generate it in Stitch as a desktop screen.
```

最終送到 Stitch 的優化提示大致如下：

```text
A calm, technical landing screen for the "Learn" documentation hub of
ShigureDD's Blog, a personal engineering notebook. Desktop first, responsive.

DESIGN SYSTEM (REQUIRED):
- Platform: Web, desktop first
- Theme: dark, quiet engineering notebook, 1px borders instead of shadows
- Background: Graphite Canvas (#0e1116) for the page, navbar and docs sidebar
- Surfaces: Slate Surface (#161b22) for cards, panels and fenced code blocks
- Inline code: Raised Console (#1c2330)
- Text: Soft Ink (#e6edf3) for body, Muted Fog (#9aa4b2) for metadata
- Borders: Hairline Rule (#262d38)
- Accent: Signal Blue (#4d9fff), only for links, focus rings and the one primary button
- Type: Space Grotesk headings, IBM Plex Sans body (docs pages; the home page uses Space Grotesk for all text), JetBrains Mono for labels

Page Structure:
1. Navbar: site name on the left, Learn, Blog and a language switch on the right.
2. Header: left aligned title "Learn" with a one line summary and one primary button "Start the reading path".
3. Topic list: two column split. Left: Artificial Intelligence, Cloud, Software Design as large panels. Right: a compact list of smaller topics with article counts.
4. Recently updated: a list of five articles with date and tag metadata.
5. Footer: simple links on a darker background.
```

Stitch 回傳畫面後，對照 `DESIGN.md` 檢閱（只有一種強調色、沒有置中的漸變 hero、沒有三張相同卡片），然後用加註或簡短的後續提示修正不妥之處。畫面獲批准後，前端工作在 repository 內進行，可以手動或交由 agent 完成，並以匯出的 HTML 作為參考，而不是直接貼上。

## 技巧與陷阱

| 陷阱 | 會發生甚麼 | 應怎樣做 |
| --- | --- | --- |
| 提示含糊 | Stitch 會以一般化的版面和顏色填補空白 | 先執行 `enhance-prompt`，並把 `DESIGN.md` 放在上下文中 |
| `design-md` 與 `stitch-design-taste` 意見不一 | 一個描述現有狀態，另一個規定它認為好的做法，所以規則會衝突（例如字體或強調色飽和度） | 決定哪個檔案是事實來源。對於既有品牌，調整 taste 規則並記錄偏差，就像本 blog 的做法 |
| 把 taste 規則當作法律 | 「不用 Inter」或「只用一種強調色」只是意見 | 保留適合你品牌的規則，並記錄你捨棄的規則 |
| 原封不動地發佈 Stitch 輸出 | 生成的 HTML 可能缺少足夠對比度、focus 狀態、標籤和語義 | 把輸出視為起點。檢查無障礙設計，並在自己的程式碼庫中重建元件 |
| 期望有動態效果 | Stitch 畫面是靜態的；`DESIGN.md` 中的動態描述只是意圖 | 在程式碼中實作和測試動態效果，包括減少動態效果的設定 |
| `DESIGN.md` 只存在於一部手提電腦 | 每個新工作階段生成的畫面會愈來愈不一致 | 把 `DESIGN.md` 提交到版本控制，並像檢閱程式碼一樣檢閱它的改動 |
| API key 放在 workspace 設定 | Key 會留在 Git 歷史中 | 把它放在全域的 `~/.gemini/config/mcp_config.json` 或環境變數 |
| 配額與預覽狀態 | 生成次數可能有限制，功能、模型和 URL 亦會改變 | 在你的 Stitch 帳戶查看目前限制，並對照官方 README 重新核實設定步驟 |

## 檢查清單

- [ ] 已建立 Stitch 帳戶，API key 存放在任何 repository 之外。
- [ ] 已把 Stitch MCP server 加入 `~/.gemini/config/mcp_config.json`，並可在 Antigravity 中看到。
- [ ] Skills 已安裝在正確範圍（全域或專案），並確認能夠載入。
- [ ] 已用 `stitch-design-taste` 或 `design-md` 撰寫 `DESIGN.md`，並提交到 Git。
- [ ] 已調整與品牌衝突的 taste 規則，並記錄偏差。
- [ ] 每個 Stitch 提示都經過 `enhance-prompt`，並以 `DESIGN.md` 作為上下文。
- [ ] 撰寫任何程式碼之前，已檢閱生成畫面的無障礙設計。
- [ ] 前端已在自己的程式碼庫中實作，動態效果已在程式碼中加入和測試。
- [ ] 可選：已用 `remotion` 輸出導覽影片以供檢閱。

想了解這個設計步驟如何融入更廣泛的 agent 工作流程，請參閱 [AI workflow for software engineers](/docs/artificial-intelligence/ai-agents/ai-workflow-for-software-engineers)。

## 參考資料

- [Stitch](https://stitch.google.com/)
- [From idea to app: Introducing Stitch, a new way to design UIs (Google Developers Blog)](https://developers.googleblog.com/en/stitch-a-new-way-to-design-uis/)
- [Stitch MCP setup](https://stitch.google.com/docs/mcp/setup/)
- [Stitch prompting guide](https://stitch.google.com/docs/learn/prompting/)
- [google-labs-code/stitch-skills](https://github.com/google-labs-code/stitch-skills)
- [design-md skill](https://github.com/google-labs-code/stitch-skills/tree/main/plugins/stitch-utilities/skills/design-md)
- [enhance-prompt skill](https://github.com/google-labs-code/stitch-skills/tree/main/plugins/stitch-utilities/skills/enhance-prompt)
- [stitch-loop skill](https://github.com/google-labs-code/stitch-skills/tree/main/plugins/stitch-utilities/skills/stitch-loop)
- [taste-design skill](https://github.com/google-labs-code/stitch-skills/tree/main/plugins/stitch-utilities/skills/taste-design)
- [remotion skill](https://github.com/google-labs-code/stitch-skills/tree/main/plugins/stitch-build/skills/remotion)
- [Antigravity: Skills](https://antigravity.google/docs/skills/)
- [Antigravity: MCP](https://antigravity.google/docs/mcp/)
- [Agent Skills specification](https://agentskills.io/specification)
- [Remotion documentation](https://www.remotion.dev/docs/)
- [Remotion: Agent skills](https://www.remotion.dev/docs/agents/skills)
- [Remotion: License](https://www.remotion.dev/docs/license)
- [vercel-labs/skills (skills CLI)](https://github.com/vercel-labs/skills)
- [Leonxlnx/taste-skill (community)](https://github.com/Leonxlnx/taste-skill)
