---
sidebar_position: 3
description: "如何用好 GitHub pull request：draft、template、撰寫與審閱易於 review 的 PR、深入 CODEOWNERS、rulesets 對比 branch protection、merge 方式、auto-merge、merge queue、stacked PR、gh CLI 及常見陷阱。"
author: ShigureDD
tags:
  - GitHub
  - Git
  - DevOps
  - Developer Productivity
keywords:
  - github pull requests
  - github merge queue
  - github rulesets
  - codeowners
  - stacked pull requests
  - gh pr checkout
last_update:
  date: 2026/12/26 GMT+8
  author: ShigureDD
---

# GitHub Pull Requests

[Git 團隊工作流程](/docs/git/team-workflows) 已介紹基本流程：一個 issue、一條 branch、一個 PR、squash merge、刪除 branch，以及 rulesets 與 CODEOWNERS 的基礎。本頁進一步說明由開啟 PR 到 merge 之間發生的事，以及如何設定 repository，讓正確的規則得到執行，同時不拖慢團隊。Issue 方面請參閱 [GitHub Issues](/docs/git/github/issues)。

## 生命週期一覽 {#the-lifecycle-at-a-glance}

```mermaid
flowchart TD
  A["Issue"] --> B["Branch from main"]
  B --> C["Draft PR"]
  C --> D["Ready for review"]
  D --> E{"Required reviews and checks pass?"}
  E -- "No" --> F["Push fixes, resolve threads"]
  F --> E
  E -- "Yes" --> G["Add to merge queue"]
  G --> H["Temporary branch gh-readonly-queue/main/..."]
  H --> I{"merge_group checks pass?"}
  I -- "No" --> J["Removed from queue"]
  J --> F
  I -- "Yes" --> K["Merged into main"]
  K --> L["Linked issue closed, head branch deleted"]
```

若沒有使用 merge queue，「Add to merge queue」這一步便只是「Merge」或 [auto-merge](#auto-merge)。

## Draft pull request {#draft-pull-requests}

Draft PR 無法 merge，code owner 也不會被自動邀請 review。推送第一個 commit 後便應開啟 draft：

- CI 會更早開始執行，在 review 之前已能發現環境問題。
- Issue 會顯示工作已經開始（啟用 issue statuses 後，已連結的 draft PR 會把 issue 移至 In progress）。
- 你可以先請一位同事就方向提供早期意見，而不必通知所有 code owner。

當 description 已完整、CI 通過，而你願意按現狀 merge 時，便按 **Ready for review**。若 PR 需要大幅修改，可在側欄使用 **Convert to draft** 退回 draft，同時告知 reviewer 暫時不必審閱。

```bash
gh pr create --draft --fill
gh pr ready 42
gh pr ready 42 --undo
```

## Pull request template {#pull-request-templates}

在 default branch 放置 `.github/pull_request_template.md`（root 或 `docs/` 亦可），每個新 PR 的內容便會以它作為起點：

```markdown
## What and why
<!-- One paragraph. Link the issue: Closes #123 -->

## How to test
<!-- Commands, URLs, test accounts (never real credentials) -->

## Risk and rollback
- Risk: low / medium / high
- Rollback: revert the PR / feature flag / data migration notes

## Screenshots
<!-- Before and after for UI changes -->

## Checklist
- [ ] Tests added or updated
- [ ] Docs updated
- [ ] No secrets, account IDs or customer data in code, logs or screenshots
```

如需多個 template，可建立 `.github/PULL_REQUEST_TEMPLATE/` 目錄，每個 template 一個檔案，例如 `release.md` 與 `hotfix.md`。PR 沒有 template 選擇器，須在 compare URL 加上 `template` query parameter 來選擇，例如 `https://github.com/octo-org/contoso-app/compare/main...hotfix-login?template=hotfix.md&expand=1`。請把這些連結放進 contributing guide。使用 CLI 時，`gh pr create --template hotfix.md` 會以指定 template 作為起始內容。

## 撰寫易於 review 的 PR {#writing-a-reviewable-pr}

Reviewer 才是瓶頸，因此應以節省他們的時間為優先：

- **細小**：一個邏輯改動。若要仔細 review，數百行改動是合理上限；generated 檔案、lockfile 與 snapshot 不計在內。把 refactor 與行為改動分開，或使用 [stacked PR](#stacked-pull-requests)。
- **Title**：採用 Conventional Commit 風格，因為 squash merge 後它就是 `main` 上的 commit。請參閱 [Conventional Commits](/docs/git/team-workflows#conventional-commits)。
- **Description**：改了甚麼、為何修改、如何測試、風險與 rollback。上面的 template 已涵蓋這些內容。
- **截圖或錄影**：任何視覺改動都應附上，包括修改前與修改後。
- **先自行 review**：request review 之前，先在 GitHub 上檢視自己的 diff。對於希望取得特定意見或原因不明顯的行，自己先留下 comment。
- **只有使用 rebase merge 時才需要整潔的 history**。使用 squash merge 時，中間的 commit 會消失，不必花時間整理。

## Review {#reviewing}

### Comment、approve 或 request changes {#comment-approve-or-request-changes}

每個已提交的 review 都帶有一個決定：

| 決定 | 意思 | 對 merge 的影響 |
| --- | --- | --- |
| Comment | 一般意見，沒有結論 | 不計作 approval |
| Approve | 可以 merge | 計入 required approvals |
| Request changes | merge 前必須處理 | 在 required reviews 下會阻止 merge，直至該 reviewer approve 或 review 被 dismiss |

Review 期間撰寫的 comment 會保持 pending，直至你提交 review，因此作者只會收到一則包含所有意見的通知，而非連串提示。

### Suggested changes 與批次提交 {#suggested-changes-and-batching}

在行 comment 中使用 `suggestion` block 提出精確的替換內容：

````markdown
```suggestion
const timeoutMs = 30_000;
```
````

作者可以按 **Commit suggestion**，或在多個 suggestion 上按 **Add suggestion to batch**，最後一次過按 **Commit suggestions**。兩種做法都只會產生一個 commit，而每位提出 suggestion 的人都會成為 co-author。要留意應盡量批次提交，因為每個獨立 commit 都會再次觸發 CI。

### 多行 comment、Viewed 檔案與 thread {#multi-line-comments-viewed-files-and-threads}

- **多行 comment**：按第一行的行號，再拖曳或 Shift-click 最後一行。對一個範圍提出的 suggestion 會取代整個範圍。
- **Viewed**：每看完一個檔案便勾選 **Viewed**。該檔案會收合，header 會顯示進度。若檔案之後有改動，標記會自動取消，令 re-review 快得多。
- **Thread**：每個行 comment 都會開啟一個 conversation。作者修正、回覆，然後 resolve。配合 required conversation resolution 規則，便不會有遺漏。大幅修改後，在側欄 re-request review。
- 若某個 suggestion 超出範圍，應開一個 issue 跟進，而不是令 PR 越來越大。

## 深入 CODEOWNERS {#codeowners-in-depth}

基礎內容（每個路徑設定 owner、最後一個符合的 pattern 生效、owner 需要 write access）已在 [Git 團隊工作流程](/docs/git/team-workflows) 說明。以下是日後才會遇到的細節：

- **位置**：GitHub 依次在 `.github/`、root、`docs/` 尋找，並使用第一個找到的 `CODEOWNERS`。
- **採用哪個版本**：PR **base** branch 上的檔案。修改 `CODEOWNERS` 的 PR 不會以其新規則來決定 reviewer。不同 branch 可以有不同 owner。
- **語法**：大致與 gitignore pattern 相同，但 `!` 否定、`[ ]` 字元範圍，以及用反斜線 escape 開頭的 `#` 都不支援。語法錯誤的行會被略過，開啟該檔案時 GitHub 會標示錯誤。
- **大小**：3 MB 或以上的檔案完全不會載入，因此不會邀請任何人。請使用 wildcard 與 team owner，而非逐一列出檔案。
- **Team**：team owner 本身必須可見並具備 write access，即使其成員已有權限亦然。盡量使用 team 而非個人，這樣人事變動後 ownership 仍然有效。
- **一位 owner 已足夠**：一行有多位 owner 時，任何一位 approve 即滿足要求。
- **移除 ownership**：pattern 後面不寫 owner，表示沒有人擁有這些路徑，適用於有 owner 的目錄內的 generated code。

```text
# Default owners for everything
*                       @octo-org/platform

# Frontend and API teams
/web/                   @octo-org/frontend
/services/api/          @octo-org/api-team

# Infrastructure needs two areas to agree
/infra/                 @octo-org/platform @octo-org/security

# Generated client: no owner
/web/src/generated/
```

CODEOWNERS 本身只會邀請 review。若要令其 approval 成為必要條件，須在目標 branch 的 ruleset 或 branch protection rule 中啟用 **Require review from Code Owners**。

## Rulesets 對比 classic branch protection {#rulesets-vs-classic-branch-protection}

兩者都用於保護 branch，而且會同時執行。Rulesets 是較新的選擇：

| | Rulesets | Classic branch protection |
| --- | --- | --- |
| 一條 branch 可套用多少個 | 可以多個；規則會合併，最嚴格者生效 | 每條 branch 一個 rule |
| 暫停 | 把 enforcement 設為 Disabled，無須刪除 | 刪除該 rule |
| 範圍 | Repository，或 Team 與 Enterprise plan 上的 organization 層面 | Repository |
| Bypass | 明確的 bypass list，可以是 role、team 與 GitHub App | Admin 預設可以 bypass，除非已設定 **Do not allow bypassing the above settings** |
| 上限 | 每個 repository 最多 75 個 ruleset，organization 層面亦最多 75 個 | 不適用 |

任何具備 read access 的人都可以查看 repository 正在生效的 rulesets，令「為何我無法 merge？」這個問題容易回答得多。

Default branch 值得認識的規則：

- **Require a pull request before merging**，配合：
  - **Required approvals**：大部分團隊設 1 個，敏感 repository 設 2 個。
  - **Dismiss stale approvals when new commits are pushed**：approval 針對的是特定 diff。沒有這個設定，有人可以在 approve 之後再推送。
  - **Require review from Code Owners**：見上文。
  - **Require approval of the most recent reviewable push**：必須由最後推送者以外的人 approve。即使推送者本身是 reviewer，也能堵住「approve 後再偷偷加 commit」的漏洞。
  - **Require conversation resolution before merging**：每個 review thread 都必須 resolve。
- **Require status checks to pass**：選擇必須成功的 CI job。**Require branches to be up to date before merging** 是 strict mode，亦是預設：PR 必須包含最新的 base commit，從而與將要 merge 進去的版本一同測試。代價是更多 CI run，以及經常要按「Update branch」；[merge queue](#merge-queue) 可以提供同樣保證而減少這些麻煩。
- **Require linear history**：禁止 merge commit，因此 PR 必須以 squash 或 rebase merge。
- **Require signed commits**：每個 commit 都必須簽署並通過驗證。若 PR 含有未簽署的 commit，squash merge 會被阻止，即使 GitHub 會為最終的 squash commit 簽署亦然。設定方法請參閱 [簽署 commit](/docs/git/team-workflows)。
- 在 `main` 上啟用 **Block force pushes** 與 **Restrict deletions**。

Bypass list 應盡量精簡：一個負責 release 自動化的 GitHub App，加上一個緊急用的 admin role。每個 bypass 都是所有其他規則的漏洞。

## Merge 方式與 repository 設定 {#merge-methods-and-repository-settings}

| 方式 | 在 base branch 上的結果 | 適用於 |
| --- | --- | --- |
| Merge commit | 所有 PR commit 加一個 merge commit（類似 `git merge --no-ff`） | 每個 commit 都重要的長期 branch |
| Squash and merge | 每個 PR 一個新 commit | 大部分團隊：一個 PR，一個可以 revert 的 commit |
| Rebase and merge | 每個 PR commit 逐一重放在上面，沒有 merge commit | 會仔細整理 commit history 的團隊 |

GitHub 上的 rebase and merge 必定會產生新的 SHA 並更新 committer，這與沒有內容需要重放的本地 `git rebase` 不同。Git 方面請參閱 [branching、merging 與 rebasing](/docs/git/branching-merging-rebasing)。

在 **Settings**、**General**、**Pull Requests** 中：

- **Allow merge commits / squash merging / rebase merging**：只啟用實際使用的方式。只允許 squash 能令 history 更可預測。
- **Default commit message for squash merging**：預設情況下，單一 commit 的 PR 使用 commit 標題與內容，否則使用 PR title 加 commit 列表。**Pull request title and description** 通常較佳，因為 title 採用 Conventional Commit 風格，description 則說明原因。
- **Always suggest updating pull request branches**：即使並非必要，也顯示 Update branch 按鈕。
- **Allow auto-merge**。
- **Automatically delete head branches**：merge 後自動刪除。來自 fork 的 PR 會採用 fork 的設定。

## Auto-merge {#auto-merge}

Auto-merge 會在所有 required reviews 與 checks 通過後立即 merge PR。須先在 repository 啟用 **Allow auto-merge**。該按鈕只會在 PR 未能立即 merge 時出現，而你需要 write permission。

```bash
gh pr merge 42 --auto --squash --delete-branch
gh pr merge 42 --disable-auto
```

若沒有 write permission 的人推送到 head branch，或 base branch 被更改，auto-merge 會被取消。在要求 merge queue 的 branch 上，同一動作稱為 **Merge when ready**，會把 PR 加入 queue。

## Merge queue {#merge-queue}

啟用 strict status checks 後，每次 merge 都會令其他所有開啟中的 PR 過時，作者要不斷按 Update branch 並等待 CI。Merge queue 可以解決這個問題：

1. 已 approve 的 PR 會加入 queue，而非立即 merge。
2. GitHub 建立一條以 `gh-readonly-queue/main/` 為前綴的臨時 branch，其中包含最新的 `main`、queue 中排在前面的 PR，以及這個 PR。
3. 它會發出 type 為 `checks_requested` 的 `merge_group` event，你的 CI 便在這個合併後的 commit 上執行 required checks。
4. 若通過，PR 會按先入先出的次序 merge。若失敗，PR 會被移出 queue，排在後面的 group 會在不包含它的情況下重新建立。

你的 workflow 除了 `pull_request` 之外，還必須監聽 `merge_group`。否則 required checks 永遠不會在 queue branch 上回報，所有 PR 都無法 merge：

```yaml
name: ci
on:
  pull_request:
  merge_group:

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - run: npm ci
      - run: npm test
```

第三方 CI 必須 build 以 `gh-readonly-queue/` 開頭的 branch。Workflow 細節請參閱 [GitHub Actions](/docs/git/github/actions)。

重要設定：merge 方式、build concurrency（同時 1 至 100 個 `merge_group` build）、每次 merge 的最少與最多 PR 數目、status check timeout，以及 **Only merge non-failing pull requests**。Queue 不支援 wildcard branch pattern。

適用範圍：organization 擁有的 public repository，以及 GitHub Enterprise Cloud organization 內的 private repository。Repository administrator 在 ruleset 或 branch protection rule 中啟用 **Require merge queue** 即可。

是否值得使用？若你已啟用 strict status checks、每日有大量 PR、CI 需時數分鐘以上，或者是 PR 之間經常出現語義衝突的 monorepo，便值得使用。若是小團隊每日只 merge 數個 PR，strict checks 加 auto-merge 會較簡單。

## 保持 PR 同步 {#keeping-a-pr-up-to-date}

- **Update branch** 按鈕：把 base merge 進你的 branch。其下拉選單有 **Update with rebase**，改為把你的 commit rebase 到 base 之上。兩者都只在沒有衝突時可用，而你需要 head branch 所屬 repository 的 write access。CLI：`gh pr update-branch 42` 或 `gh pr update-branch 42 --rebase`。
- **本地**：fetch 後 rebase，再以 lease 推送：

```bash
git fetch origin
git rebase origin/main
git push --force-with-lease --force-if-includes
```

在 force push 一條其他人已 checkout 的 branch 之前，請先參閱 [不會丟失工作的 force push](/docs/git/team-workflows#force-push)。若使用 squash merge，把 base merge 進你的 branch 並無問題；PR 被 squash 後，那些額外的 merge commit 會消失。

## Stacked pull request {#stacked-pull-requests}

Stack 是一串 PR，每個 PR 都以下方 PR 的 branch 作為目標，讓大型功能可以分成多層細小、易於 review 的部分合併。

GitHub 已有原生 stacked PR。截至 2026 年 12 月，相關 docs 頁面沒有 preview 標籤；第三方摘要指正式推出（GA）日期為 2026 年 10 月 6 日（此日期未在官方 GitHub 頁面核實）。工作流程使用官方的 `gh stack` CLI extension：

```bash
gh extension install github/gh-stack

# Start a stack with the first branch, based on main
gh stack init feature-auth

# Commit work, then add the next layer on top
gh stack add -Am "Add login API routes"

# Push every branch and create or update all PRs in the stack
gh stack submit

# See the stack, and rebase everything after a lower layer changes
gh stack view
gh stack sync
```

在 GitHub 上，每個 PR 都會顯示 stack map，方便 reviewer 在各層之間切換。Stack 由下而上 merge，可以一次一個 PR，或一次一組連續的 PR。Stack 只能在同一個 repository 內使用，不支援 fork。

不使用 extension 時，手動做法同樣可行：開啟 PR 2 時以 PR 1 的 branch 作為 base。PR 1 被 squash merge 後，其 commit 已不存在於 `main`，因此要把 PR 2 rebase 到 `main` 並捨棄那些 commit：

```bash
git fetch origin
git rebase --onto origin/main feature-auth feature-api
git push --force-with-lease
```

然後使用 title 旁的 **Edit** 或 `gh pr edit 43 --base main`，把 PR 2 的 base 改為 `main`。本地同時有多條 stacked branch 時，`git rebase --update-refs` 會有幫助。

## Pull request 的 gh CLI {#the-gh-cli-for-pull-requests}

```bash
# Create: draft, title and body from commits, reviewers and labels
gh pr create --draft --fill --base main --reviewer octo-org/frontend --label "area: web"

# Inspect
gh pr view 42 --comments
gh pr view 42 --web
gh pr diff 42 --name-only
gh pr checks 42 --watch --required

# Check out someone else's PR, including from a fork
gh pr checkout 42

# Review
gh pr review 42 --approve --body "Looks good"
gh pr review 42 --request-changes --body "See the comment on the retry loop"
gh pr review 42 --comment --body "Non-blocking: consider a constant here"

# Merge
gh pr merge 42 --squash --delete-branch
gh pr merge 42 --auto --squash --match-head-commit 0123abc
```

`--match-head-commit` 會在你檢視之後有人推送的情況下拒絕 merge，而 `--delete-branch` 會同時刪除本地與 remote branch。

## 在獨立 worktree 本地 review PR {#reviewing-a-pr-locally-in-its-own-worktree}

在主 working tree checkout 一個 PR，意味着要先 stash 自己的工作。改為把 PR 放在獨立的 worktree：

```bash
gh pr checkout 42 --branch review-42 --worktree ../contoso-app-pr-42
cd ../contoso-app-pr-42
npm ci
npm test

# When done
cd ../contoso-app
git worktree remove ../contoso-app-pr-42
git branch -D review-42
```

Worktree 如何共用同一個 repository，以及需要注意的地方，請參閱 [Git worktrees](/docs/git/worktrees)。

## Bot 與自動化 {#bots-and-automation}

- **Dependabot PR** 由 `dependabot` 開啟，預設帶有 `dependencies` label。Dependabot 會自動 rebase 以解決衝突，但當其他人推送 commit 到該 PR 後便會停止 rebase，未 merge 超過 30 日亦會停止。應把它們當作一般 PR 處理：required checks 必須通過。在 `dependabot.yml` 中把更新分組，以減少干擾。
- **來自 Actions 的 required checks**：required check 以 job 名稱配對，因此重新命名 job 後，舊的 required check 會無聲無息地永遠等待。應在同一個 PR 中更新 ruleset。
- **Path filter 與 required checks** 不易配合：若帶有 `paths:` 的 workflow 被略過，其 required check 永遠不會回報，PR 便無法 merge。請改用一個必定執行、在內部自行判斷的 job。
- Auto-merge 加上 Dependabot 與完善的測試，是保持 dependency 最新的低成本做法。

## 常見陷阱 {#gotchas}

- **來自 fork 的 PR 無法存取 secret。** 除了 `GITHUB_TOKEN` 之外，secret 不會傳給由 fork PR 觸發的 workflow，而 `GITHUB_TOKEN` 是唯讀的。需要 secret 的 deploy preview 對外部貢獻者會失敗。
- **不要用 `pull_request_target` 來「修正」這個問題**，除非你了解它的運作。它會以 base repository 的 secret 及具 write 權限的 token 執行，因此在其中 checkout 並執行 fork 的程式碼，等於把你的 secret 交給任何開啟 PR 的人。請參閱 [GitHub Actions](/docs/git/github/actions)。
- **Closing keyword 只對 merge 進 default branch 的 PR 有效。** 一個 merge 進 `develop` 並寫上 `Closes #123` 的 PR 不會關閉該 issue。請參閱 [連結 issue 與 pull request](/docs/git/github/issues#linking-issues-and-pull-requests)。
- **Squash merge 會令 `git branch -d` 拒絕刪除。** Squash 後的 commit 有新的 SHA，因此 Git 不認為你的本地 branch 已被 merge。確認 PR 已 merge 後，使用 `git branch -D`，或啟用自動刪除 head branch，再以 `git fetch --prune` 清理。
- **Approval 不等於鎖定。** 若沒有啟用 dismiss stale approvals 或 most recent push approval，approve 之後推送的 commit 會未經 review 便被 merge。
- **Request changes 會持續生效。** 一位 request changes 後去了休假的 reviewer，會一直阻擋該 PR，直至他 approve 或有權限的人 dismiss 該 review。

## 參考資料

- [Pull requests reference](https://docs.github.com/en/pull-requests/reference/pull-requests)
- [Changing the stage of a pull request](https://docs.github.com/en/pull-requests/how-tos/create-pull-requests/changing-the-stage-of-a-pull-request)
- [Creating a pull request template for your repository](https://docs.github.com/en/communities/using-templates-to-encourage-useful-issues-and-pull-requests/creating-a-pull-request-template-for-your-repository)
- [Pull request reviews](https://docs.github.com/en/pull-requests/reference/pull-request-reviews)
- [Reviewing proposed changes in a pull request](https://docs.github.com/en/pull-requests/how-tos/review-pull-requests/reviewing-proposed-changes-in-a-pull-request)
- [Incorporating feedback in your pull request](https://docs.github.com/en/pull-requests/how-tos/review-pull-requests/incorporating-feedback-in-your-pull-request)
- [About code owners](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners)
- [About rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets)
- [Available rules for rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets)
- [About protected branches](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches)
- [About merge methods on GitHub](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/about-merge-methods-on-github)
- [Configuring commit squashing for pull requests](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/configuring-commit-squashing-for-pull-requests)
- [Managing the automatic deletion of branches](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-the-automatic-deletion-of-branches)
- [Managing suggestions to update pull request branches](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-suggestions-to-update-pull-request-branches)
- [Automatically merging a pull request](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/automatically-merging-a-pull-request)
- [Managing a merge queue](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue)
- [Keeping your pull request in sync with the base branch](https://docs.github.com/en/pull-requests/how-tos/create-pull-requests/keeping-your-pull-request-in-sync-with-the-base-branch)
- [Stacked pull requests](https://docs.github.com/en/pull-requests/how-tos/stacked-pull-requests)
- [Stacked pull requests CLI commands](https://docs.github.com/en/pull-requests/reference/stacked-prs-cli-commands)
- [Events that trigger workflows](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows)
- [Managing Dependabot pull requests](https://docs.github.com/en/code-security/how-tos/secure-your-supply-chain/manage-your-dependency-security/manage-dependabot-prs)
- [GitHub CLI manual: gh pr create](https://cli.github.com/manual/gh_pr_create)
- [GitHub CLI manual: gh pr checkout](https://cli.github.com/manual/gh_pr_checkout)
- [GitHub CLI manual: gh pr review](https://cli.github.com/manual/gh_pr_review)
- [GitHub CLI manual: gh pr merge](https://cli.github.com/manual/gh_pr_merge)
- [GitHub CLI manual: gh pr checks](https://cli.github.com/manual/gh_pr_checks)
- [GitHub CLI manual: gh pr update-branch](https://cli.github.com/manual/gh_pr_update-branch)
