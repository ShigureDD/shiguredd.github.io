---
sidebar_position: 2
description: "如何用好 GitHub Issues：寫出別人接手得到的 issue、label 策略、issue forms、issue types 與 sub-issues、連結 issue 與 pull request、Projects、搜尋語法、gh CLI，以及保持 issue 安全。"
author: ShigureDD
tags:
  - GitHub
  - Git
  - Developer Productivity
  - Security
keywords:
  - github issues
  - github issue forms
  - github sub-issues
  - github issue types
  - gh issue develop
  - closing keywords
last_update:
  date: 2026/12/26 GMT+8
  author: ShigureDD
---

# GitHub Issues

在 [Git 團隊工作流程](/docs/git/team-workflows) 描述的「一個 issue 對應一個 PR」流程裏，issue 是工作的基本單位。那一頁講流程本身，這一頁講得更深入：如何寫一個別人接手得到的 issue、如何用 labels、types 與 sub-issues 組織工作，以及如何讓 forms、Projects、搜尋和 `gh` 代你處理瑣碎的記錄工作。

## 寫一個好的 issue

一個好的 issue 在任何人寫 code 之前已經回答三個問題：

- **目標（Goal）**：為甚麼重要，完成後用戶或維運人員會看到甚麼結果。
- **範圍（Scope）**：包括甚麼，以及同樣重要的，不包括甚麼。
- **驗收準則（Acceptance criteria）**：reviewer 可以逐項剔選的具體陳述。如果你寫不出來，代表這項工作仍未被理解清楚。

```markdown
## Goal
Users can reset their password without contacting support.

## Scope
- In: reset request form, email with a one-time link, new password page.
- Out: SMS reset, admin-initiated reset (tracked in #212).

## Acceptance criteria
- [ ] A reset link expires after 30 minutes and works only once.
- [ ] The response is the same whether or not the email address exists.
- [ ] Unit tests cover expiry and reuse.

## Notes
Related: octo-org/auth-service#45
```

令 backlog 保持有用的習慣：

- 每個 issue 只有一個結果。如果需要多於一個 PR，就把它變成 parent issue，再拆成 [sub-issues](#issue-types-and-sub-issues)。
- 標題寫結果（「Password reset by email」），而不是活動（「auth work」）。
- Bug 要寫：重現步驟、預期結果、實際結果、版本與環境，以及已移除 secrets 的 log。
- 用連結，不要複製。用 `#123` 引用相關的 issue、PR 和 discussion，timeline 就會顯示它們之間的關係。

## Label 策略 {#labels-strategy}

Label 是 repository 內 issue 與 pull request 共用的自由文字。新 repository 有一組預設 label（`bug`、`documentation`、`duplicate`、`enhancement`、`good first issue`、`help wanted`、`invalid`、`question`、`wontfix`）。個人項目用這組已經足夠；團隊的話，用一套沿四個維度、帶前綴的小型方案會更易擴展：

| 維度 | 例子 | 回答的問題 |
| --- | --- | --- |
| type | `type: bug`, `type: feature`, `type: chore`, `type: docs` | 這是哪一類工作？ |
| priority | `priority: p0` to `priority: p3` | 要幾快完成？ |
| risk | `risk: low`, `risk: high`, `risk: breaking` | review 和上線要幾小心？ |
| area | `area: api`, `area: web`, `area: infra` | 應該由誰看？ |

令 label 保持有意義的規則：

- 每個維度最多一個 label，`area` 除外。
- 如果你的組織使用 [issue types](#issue-types-and-sub-issues)，issue 上的 bug、feature、task 就改用 Type 欄位，不要再用 `type:` label，讓資料只有一個來源。只有當你想在 pull request 上也標示類型時才保留 `type:` label，因為 issue types 不適用於 PR。
- `good first issue` 和 `help wanted` 留給公開 repository 用。GitHub 會用它們向新貢獻者推介 issue。
- 每個 label 都寫描述。滑鼠懸停和 label 選擇器都會顯示。

用 `gh label` 把 label 當成 code 管理，令每個 repository 都有同一套：

```bash
# Create a label, or update colour and description if it exists
gh label create "priority: p1" --color D93F0B --description "Fix this sprint" --force
gh label create "area: api" --color 1D76DB --description "API service" --force

# List labels
gh label list --limit 100

# Copy every label from a template repository into another repository
gh label clone octo-org/label-template --repo octo-org/contoso-api
```

## Issue templates 與 issue forms {#issue-templates-and-issue-forms}

兩者都放在 default branch 的 `.github/ISSUE_TEMPLATE/`，有人按 **New issue** 時會在 template 選擇器出現。

| | Markdown template（`*.md`） | Issue form（`*.yml`） |
| --- | --- | --- |
| 報告者看到甚麼 | 預先填好、可以修改或刪除的 Markdown 內文 | 有輸入欄、下拉選單和剔選框的網頁表格 |
| 必填欄位 | 無法強制 | 每個欄位用 `validations: required` |
| 輸出 | 報告者留下甚麼就是甚麼 | 每個欄位一個標題的 Markdown |
| 狀態 | 正式推出（GA） | 截至 2026 年 12 月，GitHub 文件仍標示為 public preview |

Issue forms 不支援 pull request。PR 請用 [pull request template](/docs/git/github/pull-requests#pull-request-templates)。

一個完整的 issue form，`.github/ISSUE_TEMPLATE/bug-report.yml`：

```yaml
name: Bug report
description: Report something that does not work as documented.
title: "[Bug]: "
labels: ["triage"]
type: bug
projects: ["octo-org/1"]
body:
  - type: markdown
    attributes:
      value: |
        Thanks for the report. Do not paste secrets, tokens or customer data.
        Security problems go through private vulnerability reporting, not here.
  - type: input
    id: version
    attributes:
      label: Version
      description: Output of `contoso --version`.
      placeholder: "2.4.1"
    validations:
      required: true
  - type: textarea
    id: what-happened
    attributes:
      label: What happened?
      description: Steps to reproduce, expected result and actual result.
      placeholder: |
        1. Run ...
        2. See ...
    validations:
      required: true
  - type: dropdown
    id: environment
    attributes:
      label: Environment
      multiple: true
      options:
        - Windows
        - macOS
        - Linux
        - Container
    validations:
      required: true
  - type: dropdown
    id: impact
    attributes:
      label: Impact
      options:
        - Blocks my work
        - Has a workaround
        - Cosmetic
      default: 1
  - type: textarea
    id: logs
    attributes:
      label: Relevant log output
      description: Remove secrets first. This is rendered as a code block.
      render: shell
  - type: checkboxes
    id: checks
    attributes:
      label: Before you submit
      options:
        - label: I searched existing issues and this is not a duplicate.
          required: true
        - label: I removed tokens, passwords and personal data from the logs.
          required: true
```

Form 語法要留意的地方：

- `name`、`description` 和 `body` 是必填。`title`、`labels`、`assignees`、`projects` 和 `type` 是選填。
- `type` 設定的 issue type 必須已在組織中存在。`projects` 只有在開 issue 的人對該 project 有寫入權限時才生效。不適用的話就刪除這兩項。
- 除 `markdown` 外，每個元素都需要唯一的 `id`。元素類型有 `markdown`、`input`、`textarea`、`dropdown`、`checkboxes` 和 `upload`。
- Dropdown 的 `default` 是由 0 開始的索引。Textarea 的 `render` 會把答案包成該語言的 code block。

加入 `.github/ISSUE_TEMPLATE/config.yml` 可以關閉空白 issue，並把不屬於 issue 的事引導到別處：

```yaml
blank_issues_enabled: false
contact_links:
  - name: Questions and ideas
    url: https://github.com/octo-org/contoso-app/discussions
    about: Ask usage questions and share ideas in Discussions.
  - name: Report a security vulnerability
    url: https://github.com/octo-org/contoso-app/security/advisories/new
    about: Report privately. Do not open a public issue.
```

有 write 或以上權限的人仍然會看到空白 issue 選項，方便 maintainer 開自由格式的 issue。

## Issue types 與 sub-issues {#issue-types-and-sub-issues}

**Issue types** 為組織或用戶帳戶下所有 repository 的 issue 分類。預設有 task、bug 和 feature，可以修改、停用或刪除，最多可以有 25 種。組織 owner 在組織 **Settings** 的 **Planning**、**Issue types** 管理。在 issues 頁面用 `type:Bug` 篩選，CLI 則用 `gh issue create --type Bug` 或 `gh issue edit 123 --type Feature` 設定。

**Sub-issues** 把一個 parent issue 拆成較細的 issue，並在 parent 上顯示進度。文件列出的上限：每個 parent 最多 100 個 sub-issues，最多 8 層嵌套。Sub-issue 可以來自其他 repository，加入時需要最少 triage 權限。

```bash
# Create a new issue as a sub-issue of #120
gh issue create --title "Send reset link email" --parent 120

# Attach an existing issue, or detach it again
gh issue edit 120 --add-sub-issue 131
gh issue edit 120 --remove-sub-issue 131
gh issue edit 131 --remove-parent
```

截至 2026 年 12 月，兩個功能的文件頁面都沒有 preview 標示，即是已正式推出。GitHub 亦支援 issue dependencies（blocked by 與 blocking），用來安排 issue 之間的先後次序。

組織亦可以另外定義跨 repository 使用的 **issue fields**（例如 Priority、Effort、Start date 和 Target date）。這裏未有核實（not verified）其確實上限與預設值，依賴之前請先查看 issue fields 的文件。

實際的分工：issue type 回答「哪一類工作」，label 回答「在哪裏、風險多高」，sub-issues 回答「完成由哪些部分組成」。

## Milestones 與 assignees {#milestones-and-assignees}

**Milestone** 把同一個 repository 內的 issue 和 pull request 歸到一個截止日期之下，並顯示完成百分比。每次發佈用一個 milestone（`v2.5`），發佈後關閉，配合 [GitHub Releases](/docs/git/github/releases) 使用效果很好。一個 issue 最多屬於一個 milestone。你可以在 milestone 內拖放 issue 排優先次序，但當中有多於 500 個 open issue 時就不行。Milestone 只限一個 repository；跨 repository 的規劃請用帶 [iteration 欄位](#github-projects) 的 Project。

**Assignee** 表示現在由誰負責。Issue 和 pull request 最多支援 10 個 assignee，但多過一個通常代表沒有人真正負責。開始時指派給自己，停下時取消指派，並在搜尋中用 `no:assignee` 找出沒有人接手的工作。

## 連結 issue 與 pull request {#linking-issues-and-pull-requests}

### Closing keywords {#closing-keywords}

在 PR 描述中寫上關鍵字加 issue 引用，PR merge 後就會關閉該 issue：

- `close`、`closes`、`closed`
- `fix`、`fixes`、`fixed`
- `resolve`、`resolves`、`resolved`

關鍵字不分大小寫，後面可以加冒號。

```markdown
Closes #123
Fixes: octo-org/contoso-api#45
Resolves #124, resolves #125
```

要留意：

- **關鍵字只在 PR 的目標是 default branch 時才生效。** 目標是 `develop` 或 `release/2.5` 的 PR 會忽略它們，用 Gitflow 的團隊經常因此中伏。這些 issue 要手動關閉，或用 workflow 處理。
- 每個 issue 都要有自己的關鍵字。`Closes #1, #2` 只會關閉 `#1`。
- 寫在 commit message 的關鍵字，在該 commit 進入 default branch 時同樣會關閉 issue，但 PR 不會顯示為已連結。
- 一個 PR 最多連結 10 個 issue，一個 issue 最多連結 10 個 PR。
- 由關鍵字建立的連結，只能透過修改 PR 描述來移除。

### 在 Development 側欄手動連結 {#manual-linking-in-the-development-sidebar}

不想用關鍵字時（例如 PR 只處理了 issue 的一部分），就用側欄的 **Development** 部分。這需要 write 權限。由 PR 側欄連結時，issue 必須與 PR 在同一個 repository。

同一部分亦有 **Create a branch**（public preview），會建立一條與 issue 連結的 branch。由該 branch 開的 PR 會自動連結。CLI 的對應指令是 [`gh issue develop`](#the-gh-cli-for-issues)。

### 跨 repository 引用 {#cross-repository-references}

以下任何一種寫在 issue、PR 或留言中都會變成連結，而目標 issue 會多一條指回來的 timeline 記錄：

```markdown
#123
GH-123
octo-org/contoso-api#45
https://github.com/octo-org/contoso-api/issues/45
```

在任何可能於 repository 以外被閱讀的地方（例如 release notes，或另一個 repository 的 sub-issue），都用 `owner/repo#number` 格式。

## GitHub Projects {#github-projects}

Projects 是位於 repository 之上的規劃板。一個 project 可以容納來自多個 repository 的 issue 和 PR，以及之後再轉成正式 issue 的 draft issue。

- **版面**：table（試算表）、board（按欄位分組的看板）和 roadmap（按日期或 iteration 排在時間線上）。每個 view 各自儲存篩選、分組、排序和顯示的欄位。
- **自訂欄位**：text、number、date、single select 和 iteration，另有內建欄位，例如 assignees、labels、milestone、issue type、linked pull requests 和 sub-issue progress。
- **Iteration 欄位**：以日或星期為單位重複的時間段，可以加入休息期，每個 iteration 都可以改名或修改日期。這就是 sprint 欄位。
- **內建 workflows**：有兩個預設開啟：item 關閉時把 Status 設為 Done，以及 PR merge 後把 Status 設為 Done。其他可以開啟的包括：item 加入時把 Status 設為 Todo、Status 變成 Done 時關閉 issue、自動封存 item，以及按篩選條件自動由 repository 加入 item。

先開一個用來 triage 的 table view，每個團隊一個 board view。只在有人真的會用某欄位篩選或排序時才加欄位。

## 搜尋與 saved views {#searching-and-saved-views}

Issues 頁面直接接受搜尋語法。`AND` 和 `OR` 可用，空格代表 `AND`，括號最多可以嵌套五層。

| Query | 找到甚麼 |
| --- | --- |
| `is:issue is:open label:bug no:assignee` | 沒有人接手的 open bug |
| `is:open involves:@me` | 你建立、被指派、被提及或留過言的所有項目 |
| `is:open assignee:@me sort:updated-asc` | 你的工作，最久沒更新的排先 |
| `is:issue is:open no:label` | 未有人 triage 的 issue |
| `is:issue is:open no:milestone label:"priority: p1"` | 未排入任何發佈的緊急工作 |
| `is:issue is:open linked:pr` | 會被某個 PR 關閉的 issue |
| `is:issue is:closed reason:"not planned"` | 被拒絕的請求，重開討論前值得先看 |
| `is:issue is:open type:Bug (label:"area: api" OR label:"area: web")` | 兩個範疇的 bug |
| `is:pr is:open review-requested:@me` | 等你 review 的 pull request |
| `is:locked archived:false` | 未封存 repository 中被鎖定的對話 |

在 issues 頁面，`type:` 是按 issue type 篩選。要分開 issue 和 pull request，請用 `is:issue` 和 `is:pr`。

每天都會用的 query，可以在 issues dashboard（任何頁面頂部的 issues 圖示）建立 **saved view**。最多可以有 25 個 saved views，每個都有自己的 query，涵蓋你看得到的所有 repository。在 view 的 query 加上 `is:pr` 就會包括 pull request。

## 用 gh CLI 處理 issue {#the-gh-cli-for-issues}

```bash
# Create: from a template, or with type, labels and a parent
gh issue create --template "Bug report"
gh issue create --title "Send reset link email" --type Bug --label "area: api" --parent 120

# List and view
gh issue list --state open --label bug --assignee "@me"
gh issue list --search "is:open no:assignee label:bug sort:created-asc"
gh issue view 123 --comments
gh issue view 123 --web

# Edit
gh issue edit 123 --add-label "priority: p1" --remove-label triage --add-assignee "@me" --milestone "v2.5"

# Close with a reason
gh issue close 123 --reason completed --comment "Fixed in #130"
gh issue close 124 --reason "not planned" --comment "Out of scope for this year."
gh issue close 125 --duplicate-of 98

# Start work: create a branch linked to the issue and check it out
gh issue develop 123 --checkout --name 123-password-reset --base main
gh issue develop 123 --list
```

`gh issue develop` 會在 GitHub 上建立 branch 並連結到 issue，所以它會出現在 Development 側欄，由它開的 PR 亦會自動連結。加上 `--worktree path` 可以把 branch checkout 到另一個 worktree，而不用切換你目前的工作目錄；詳見 [Git worktrees](/docs/git/worktrees)。

## Pin、鎖定與轉移 {#pinning-locking-and-transferring}

- **Pin**（`gh issue pin 123`）：把 issue 顯示在 issue 列表上方。適合 roadmap、已知故障，或「開 issue 前請先讀這個」。需要 write 權限。
- **鎖定**（`gh issue lock 123 --reason too_heated`）：阻止沒有相應權限的人留言，並停用 reactions。原因可以是 `off_topic`、`resolved`、`spam` 和 `too_heated`，而且原因是公開的。已封存的 repository 會自動鎖定所有對話。
- **轉移**（`gh issue transfer 123 octo-org/contoso-api`）：把開錯 repository 的 issue 搬走。兩個 repository 必須屬於同一個 owner，而且不能由 private repository 轉到 public repository。留言和 assignees 會一併轉移；labels 和 milestones 只會在目標有同名（milestone 還要同一截止日期）的項目時才保留。舊 URL 會重新導向。

## 關閉：completed、not planned 或 duplicate {#closing-completed-not-planned-or-duplicate}

每次關閉都有原因，揀對原因可以令搜尋和統計數字保持準確：

| 原因 | 何時使用 | CLI |
| --- | --- | --- |
| Completed | 工作已完成 | `gh issue close 123 --reason completed` |
| Not planned | 不會修、超出範圍、過時、無法重現 | `gh issue close 123 --reason "not planned"` |
| Duplicate | 已有另一個 issue 追蹤；必須揀選那個 issue | `gh issue close 123 --duplicate-of 98` |

留言 `Duplicate of #98` 同樣可以標記重複，但只有留言者有 write 權限時，才會出現「marked as duplicate」的 timeline 事件。

GitHub 亦正在推出 **issue statuses**（截至 2026 年 12 月為 public preview）：open issue 有 Backlog、Todo、In progress 和 In review，closed issue 有 Done、Not planned 和 Duplicate。連結一個 draft PR 會把 issue 移到 In progress，而 ready for review 的 PR 會把它移到 In review。Preview 期間細節可能會改變。

## Discussions 與 Issues 的分別 {#discussions-vs-issues}

| 用 Issues 的情況 | 用 Discussions 的情況 |
| --- | --- |
| 有具體改動和驗收準則 | 是問題、意念、建議或公告 |
| 會指派給某人，並由 PR 關閉 | 答案是知識，而不是 code |
| 你想把它放上 board 或 milestone | 你想要分層回覆、分類和標記答案 |

如果寫不出驗收準則，它多數是一個 discussion。Maintainer 可以把開放式的 issue 轉成 discussion。當 discussion 產生具體工作時，就開一個 issue 並連結該 discussion。把 `config.yml` 的 `contact_links` 指向 Discussions，問題一開始就不會變成 issue。

## 保持 issue 安全 {#keeping-issues-secure}

- **永遠不要貼上 secrets、token 或 connection string。** 公開 repository 的 issue 是公開的，而編輯記錄和通知電郵會保留原文。貼出的任何東西都當作已洩漏：先輪換（rotate），再清理。
- **遮蓋 log 內容**：account ID、內部主機名稱、客戶名稱和電郵地址。用 `111122223333` 和 `contoso.example` 這類佔位符。
- **不要在公開 issue 報告漏洞。** 在公開 repository 啟用 private vulnerability reporting，報告者就可以在 Security 分頁使用 **Report a vulnerability**。報告會變成只有 maintainer 看到的 draft security advisory。它與 `SECURITY.md` 是分開的，所以要加一個指向它的 `SECURITY.md`，並如上所示在 `config.yml` 加 contact link。
- Private repository 的 issue，所有有 read 權限的人（包括外部協作者）都看得到。也不要把它當成保險箱。

## 參考資料

- [Syntax for issue forms](https://docs.github.com/en/communities/using-templates-to-encourage-useful-issues-and-pull-requests/syntax-for-issue-forms)
- [Configuring issue templates for your repository](https://docs.github.com/en/communities/using-templates-to-encourage-useful-issues-and-pull-requests/configuring-issue-templates-for-your-repository)
- [Managing labels](https://docs.github.com/en/issues/using-labels-and-milestones-to-track-work/managing-labels)
- [About milestones](https://docs.github.com/en/issues/using-labels-and-milestones-to-track-work/about-milestones)
- [Assigning issues and pull requests to other GitHub users](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/assigning-issues-and-pull-requests-to-other-github-users)
- [Managing issue types in an organization](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/managing-issue-types-in-an-organization)
- [Adding sub-issues](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/adding-sub-issues)
- [Linking a pull request to an issue](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/linking-a-pull-request-to-an-issue)
- [Creating a branch for an issue](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/creating-a-branch-for-an-issue)
- [Autolinked references and URLs](https://docs.github.com/en/get-started/writing-on-github/working-with-advanced-formatting/autolinked-references-and-urls)
- [About Projects](https://docs.github.com/en/issues/planning-and-tracking-with-projects/learning-about-projects/about-projects)
- [Using the built-in automations](https://docs.github.com/en/issues/planning-and-tracking-with-projects/automating-your-project/using-the-built-in-automations)
- [About iteration fields](https://docs.github.com/en/issues/planning-and-tracking-with-projects/understanding-fields/about-iteration-fields)
- [Filtering and searching issues and pull requests](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/filtering-and-searching-issues-and-pull-requests)
- [Searching issues and pull requests](https://docs.github.com/en/search-github/searching-on-github/searching-issues-and-pull-requests)
- [About issue statuses](https://docs.github.com/en/issues/tracking-your-work-with-issues/learning-about-issues/about-issue-statuses)
- [Closing an issue](https://docs.github.com/en/issues/tracking-your-work-with-issues/administering-issues/closing-an-issue)
- [Marking issues or pull requests as a duplicate](https://docs.github.com/en/issues/tracking-your-work-with-issues/administering-issues/marking-issues-or-pull-requests-as-a-duplicate)
- [Pinning an issue to your repository](https://docs.github.com/en/issues/tracking-your-work-with-issues/administering-issues/pinning-an-issue-to-your-repository)
- [Locking conversations](https://docs.github.com/en/communities/moderating-comments-and-conversations/locking-conversations)
- [Transferring an issue to another repository](https://docs.github.com/en/issues/tracking-your-work-with-issues/administering-issues/transferring-an-issue-to-another-repository)
- [About discussions](https://docs.github.com/en/discussions/collaborating-with-your-community-using-discussions/about-discussions)
- [Privately reporting a security vulnerability](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/report-privately)
- [GitHub CLI manual: gh issue develop](https://cli.github.com/manual/gh_issue_develop)
- [GitHub CLI manual: gh issue close](https://cli.github.com/manual/gh_issue_close)
- [GitHub CLI manual: gh issue create](https://cli.github.com/manual/gh_issue_create)
- [GitHub CLI manual: gh label create](https://cli.github.com/manual/gh_label_create)
