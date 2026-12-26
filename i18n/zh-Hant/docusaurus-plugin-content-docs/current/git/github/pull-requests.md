---
sidebar_position: 3
description: "點樣用好 GitHub pull request：draft、template、寫同 review 一個易審嘅 PR、深入 CODEOWNERS、rulesets 對比 branch protection、merge 方式、auto-merge、merge queue、stacked PR、gh CLI 同常見陷阱。"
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

[Git 團隊工作流程](/docs/git/team-workflows) 已經講咗基本流程：一個 issue、一條 branch、一個 PR、squash merge、刪 branch，仲有 rulesets 同 CODEOWNERS 嘅基礎。呢頁再深入一啲，講由開 PR 到 merge 之間發生咩事，同埋點樣設定 repository，令啱嘅嘢被強制執行之餘又唔會拖慢大家。Issue 嗰邊請睇 [GitHub Issues](/docs/git/github/issues)。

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

如果冇用 merge queue，「Add to merge queue」呢一步就只係「Merge」或者 [auto-merge](#auto-merge)。

## Draft pull request {#draft-pull-requests}

Draft PR 唔可以 merge，code owner 亦唔會被自動邀請 review。推咗第一個 commit 就應該開 draft：

- CI 會早啲開始跑，喺 review 之前已經發現環境問題。
- Issue 會顯示工作已經開始（開咗 issue statuses 嘅話，連結咗嘅 draft PR 會將 issue 移去 In progress）。
- 你可以先搵一個人就方向俾早期意見，唔使驚動晒所有 code owner。

當 description 寫齊、CI 綠燈、而你願意照現狀 merge，就撳 **Ready for review**。如果 PR 需要大改，可以喺側欄用 **Convert to draft** 打回 draft，順便話俾 reviewer 知暫時唔使睇。

```bash
gh pr create --draft --fill
gh pr ready 42
gh pr ready 42 --undo
```

## Pull request template {#pull-request-templates}

喺 default branch 放一個 `.github/pull_request_template.md`（root 同 `docs/` 都得），每個新 PR 嘅內容就會由佢開始：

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

要多過一個 template，就開一個 `.github/PULL_REQUEST_TEMPLATE/` 目錄，每個 template 一個檔，例如 `release.md` 同 `hotfix.md`。PR 冇 template 揀選器，要喺 compare URL 加 `template` query parameter 去揀，例如 `https://github.com/octo-org/contoso-app/compare/main...hotfix-login?template=hotfix.md&expand=1`。將呢啲連結放入 contributing guide。用 CLI 的話，`gh pr create --template hotfix.md` 會用指定 template 做起始內容。

## 寫一個易審嘅 PR {#writing-a-reviewable-pr}

Reviewer 先係樽頸，所以要為佢哋嘅時間着想：

- **細**：一個邏輯改動。想認真 review，幾百行改動係一個合理上限；generated 檔、lockfile 同 snapshot 唔計。將 refactor 同行為改動分開，或者用 [stacked PR](#stacked-pull-requests)。
- **Title**：用 Conventional Commit 風格，因為 squash merge 之後佢就係 `main` 上面嘅 commit。請睇 [Conventional Commits](/docs/git/team-workflows#conventional-commits)。
- **Description**：改咗咩、點解改、點樣測試、風險同 rollback。上面個 template 已經包晒。
- **截圖或錄影**：任何視覺改動都要有，改之前同改之後。
- **先自己 review**：request review 之前喺 GitHub 睇一次自己嘅 diff。想要特定意見、或者原因唔明顯嘅行，自己先留 comment。
- **用 rebase merge 先需要整齊 history**。用 squash merge 的話，中間嘅 commit 會消失，唔好浪費時間執佢哋。

## Review {#reviewing}

### Comment、approve 定 request changes {#comment-approve-or-request-changes}

每個提交咗嘅 review 都有一個決定：

| 決定 | 意思 | 對 merge 嘅影響 |
| --- | --- | --- |
| Comment | 一般意見，冇結論 | 唔計做 approval |
| Approve | 可以 merge | 計入 required approvals |
| Request changes | merge 之前一定要處理 | 喺 required reviews 之下會阻止 merge，直至該 reviewer approve 或者 review 被 dismiss |

Review 期間寫嘅 comment 會保持 pending，直至你提交 review，所以作者只會收到一個包晒所有嘢嘅通知，而唔係一連串 ping。

### Suggested changes 同批量提交 {#suggested-changes-and-batching}

喺行 comment 入面用 `suggestion` block 提議準確嘅替換內容：

````markdown
```suggestion
const timeoutMs = 30_000;
```
````

作者可以撳 **Commit suggestion**，或者喺幾個 suggestion 上撳 **Add suggestion to batch**，最後一次過撳 **Commit suggestions**。兩種做法都只會產生一個 commit，而每個提出 suggestion 嘅人都會成為 co-author。要留意盡量批量提交，因為每個獨立 commit 都會再觸發 CI。

### 多行 comment、Viewed 檔案同 thread {#multi-line-comments-viewed-files-and-threads}

- **多行 comment**：撳第一行嘅行號，再拖或者 Shift-click 最後一行。對一個範圍提出 suggestion 會取代成個範圍。
- **Viewed**：每個檔睇完就剔 **Viewed**。個檔會收起，header 會顯示進度。如果個檔之後有改動，會自動取消標記，令 re-review 快好多。
- **Thread**：每個行 comment 都會開一個 conversation。作者改好、回覆、然後 resolve。配合 required conversation resolution 規則，就唔會有嘢漏咗。大改之後喺側欄 re-request review。
- 如果某個 suggestion 超出範圍，開一個 issue 跟進，唔好令個 PR 越變越大。

## 深入 CODEOWNERS {#codeowners-in-depth}

基礎（每個路徑有 owner、最後一個符合嘅 pattern 生效、owner 需要 write access）已經喺 [Git 團隊工作流程](/docs/git/team-workflows) 講咗。以下係之後先會咬你嘅細節：

- **位置**：GitHub 依次搵 `.github/`、root、`docs/`，用第一個搵到嘅 `CODEOWNERS`。
- **用邊個版本**：PR **base** branch 上面嘅檔。一個修改 `CODEOWNERS` 嘅 PR 唔會用佢自己嘅新規則去 review。唔同 branch 可以有唔同 owner。
- **語法**：大致係 gitignore pattern，但 `!` 否定、`[ ]` 字元範圍同用反斜線 escape 開頭嘅 `#` 都唔得。語法錯誤嘅行會被略過，打開個檔時 GitHub 會標示錯誤。
- **大小**：3 MB 或以上嘅檔完全唔會載入，所以冇人會被邀請。用 wildcard 同 team owner，唔好逐個檔列出。
- **Team**：team owner 本身一定要可見並有 write access，就算佢嘅成員已經有都一樣。盡量用 team 而唔係個人，咁人事變動之後 ownership 仍然存在。
- **一個 owner 已經夠**：一行有幾個 owner 的話，任何一個 approve 就滿足要求。
- **移除 ownership**：pattern 後面冇 owner 即係冇人擁有嗰啲路徑，適合用喺有 owner 嘅目錄入面嘅 generated code。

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

CODEOWNERS 本身只會邀請 review。要令佢哋嘅 approval 成為必須，就要喺目標 branch 嘅 ruleset 或 branch protection rule 開 **Require review from Code Owners**。

## Rulesets 對比 classic branch protection {#rulesets-vs-classic-branch-protection}

兩者都保護 branch，而且會一齊執行。Rulesets 係較新嘅選擇：

| | Rulesets | Classic branch protection |
| --- | --- | --- |
| 一條 branch 可以套用幾多個 | 幾個都得；規則會合併，最嚴格嗰個生效 | 每條 branch 一個 rule |
| 暫停 | 將 enforcement 設為 Disabled，唔使刪除 | 刪除個 rule |
| 範圍 | Repository，或者 Team 同 Enterprise plan 上嘅 organization 層面 | Repository |
| Bypass | 明確嘅 bypass list，可以係 role、team 同 GitHub App | Admin 預設可以 bypass，除非設定咗 **Do not allow bypassing the above settings** |
| 上限 | 每個 repository 最多 75 個 ruleset，organization 層面亦最多 75 個 | 不適用 |

任何有 read access 嘅人都可以睇到 repository 生效緊嘅 rulesets，令「點解我 merge 唔到？」呢條問題易答好多。

Default branch 值得認識嘅規則：

- **Require a pull request before merging**，配合：
  - **Required approvals**：大部分團隊 1 個，敏感 repository 2 個。
  - **Dismiss stale approvals when new commits are pushed**：approval 係針對某個 diff。冇呢個設定，有人可以喺 approve 之後再 push。
  - **Require review from Code Owners**：見上文。
  - **Require approval of the most recent reviewable push**：最後 push 嗰個人以外嘅人一定要 approve。就算 push 嘅人本身係 reviewer，都可以堵住「approve 完再偷偷加 commit」呢個漏洞。
  - **Require conversation resolution before merging**：每個 review thread 都要 resolve。
- **Require status checks to pass**：揀選一定要成功嘅 CI job。**Require branches to be up to date before merging** 係 strict mode，亦係預設：PR 一定要包含最新嘅 base commit，咁就係同佢將會 merge 入去嘅版本一齊測試。代價係多咗 CI run 同經常要撳「Update branch」；[merge queue](#merge-queue) 可以提供同樣保證而冇咁多折騰。
- **Require linear history**：禁止 merge commit，所以 PR 一定要 squash 或 rebase merge。
- **Require signed commits**：每個 commit 都要簽名並通過驗證。如果 PR 入面有未簽名嘅 commit，squash merge 會被阻止，就算 GitHub 會幫最終嘅 squash commit 簽名都一樣。設定方法請睇 [簽署 commit](/docs/git/team-workflows)。
- `main` 上面開 **Block force pushes** 同 **Restrict deletions**。

Bypass list 要盡量短：一個 release 自動化嘅 GitHub App，加一個緊急用嘅 admin role。每個 bypass 都係其他所有規則嘅一個窿。

## Merge 方式同 repository 設定 {#merge-methods-and-repository-settings}

| 方式 | 喺 base branch 上嘅結果 | 適合 |
| --- | --- | --- |
| Merge commit | 所有 PR commit 加一個 merge commit（好似 `git merge --no-ff`） | 每個 commit 都重要嘅長命 branch |
| Squash and merge | 每個 PR 一個新 commit | 大部分團隊：一個 PR，一個可以 revert 嘅 commit |
| Rebase and merge | 每個 PR commit 逐個重放喺上面，冇 merge commit | 會仔細整理 commit history 嘅團隊 |

GitHub 上嘅 rebase and merge 一定會產生新 SHA 並更新 committer，同本地冇嘢需要重放嘅 `git rebase` 唔同。Git 嗰邊請睇 [branching、merging 同 rebasing](/docs/git/branching-merging-rebasing)。

喺 **Settings**、**General**、**Pull Requests**：

- **Allow merge commits / squash merging / rebase merging**：只開你會用嘅。只開 squash 會令 history 可預測。
- **Default commit message for squash merging**：預設對單一 commit 嘅 PR 用 commit 標題同內容，否則用 PR title 加 commit 列表。**Pull request title and description** 通常較好，因為 title 係 Conventional Commit 風格，description 解釋原因。
- **Always suggest updating pull request branches**：就算唔係必須都顯示 Update branch 按鈕。
- **Allow auto-merge**。
- **Automatically delete head branches**：merge 之後自動刪除。來自 fork 嘅 PR 會用 fork 嘅設定。

## Auto-merge {#auto-merge}

Auto-merge 會喺所有 required reviews 同 checks 通過之後即刻 merge PR。要先喺 repository 開 **Allow auto-merge**。個按鈕只會喺 PR 未能即刻 merge 時出現，而你需要 write permission。

```bash
gh pr merge 42 --auto --squash --delete-branch
gh pr merge 42 --disable-auto
```

如果冇 write permission 嘅人 push 去 head branch，或者 base branch 被更改，auto-merge 會被取消。喺要求 merge queue 嘅 branch 上，同一個動作叫 **Merge when ready**，會將 PR 加入 queue。

## Merge queue {#merge-queue}

開咗 strict status checks，每次 merge 都會令其他所有開住嘅 PR 過時，作者要不停撳 Update branch 再等 CI。Merge queue 解決呢個問題：

1. Approve 咗嘅 PR 會加入 queue，而唔係即刻 merge。
2. GitHub 建立一條以 `gh-readonly-queue/main/` 開頭嘅臨時 branch，入面有最新嘅 `main`、queue 入面排前面嘅 PR 同呢個 PR。
3. 佢會發出一個 type 係 `checks_requested` 嘅 `merge_group` event，你嘅 CI 就喺呢個合併咗嘅 commit 上跑 required checks。
4. 通過的話，PR 會按先入先出次序 merge。失敗的話，PR 會被移出 queue，排喺後面嘅 group 會唔包含佢重新建立。

你嘅 workflow 除咗 `pull_request` 之外一定要監聽 `merge_group`。冇嘅話 required checks 永遠唔會喺 queue branch 上回報，乜都 merge 唔到：

```yaml
name: ci
on:
  pull_request:
  merge_group:

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: npm ci
      - run: npm test
```

第三方 CI 一定要 build 以 `gh-readonly-queue/` 開頭嘅 branch。Workflow 細節請睇 [GitHub Actions](/docs/git/github/actions)。

重要設定：merge 方式、build concurrency（同時 1 至 100 個 `merge_group` build）、一次 merge 嘅最少同最多 PR 數目、status check timeout，同埋 **Only merge non-failing pull requests**。Queue 唔支援 wildcard branch pattern。

適用範圍：organization 擁有嘅 public repository，同埋 GitHub Enterprise Cloud organization 入面嘅 private repository。Repository administrator 喺 ruleset 或 branch protection rule 開 **Require merge queue** 就可以啟用。

值唔值得用？如果你開咗 strict status checks、每日好多 PR、CI 要跑幾分鐘以上，或者係一個 PR 之間經常有語義衝突嘅 monorepo，就值得。如果係細團隊每日 merge 幾個 PR，strict checks 加 auto-merge 會簡單啲。

## 保持 PR 同步 {#keeping-a-pr-up-to-date}

- **Update branch** 按鈕：將 base merge 入你嘅 branch。佢嘅下拉選單有 **Update with rebase**，改為將你嘅 commit rebase 到 base 上面。兩者都只喺冇衝突時可用，而你需要 head branch 所屬 repository 嘅 write access。CLI：`gh pr update-branch 42` 或 `gh pr update-branch 42 --rebase`。
- **本地**：fetch 再 rebase，然後用 lease push：

```bash
git fetch origin
git rebase origin/main
git push --force-with-lease --force-if-includes
```

Force push 一條其他人已經 checkout 咗嘅 branch 之前，請先睇 [唔會整走工作嘅 force push](/docs/git/team-workflows#force-push)。如果用 squash merge，將 base merge 入你嘅 branch 冇問題；PR squash 之後嗰啲額外 merge commit 會消失。

## Stacked pull request {#stacked-pull-requests}

Stack 係一串 PR，每個都以下面嗰個 PR 嘅 branch 做目標，令一個大功能可以分開幾層細而易審嘅部分落地。

GitHub 有原生 stacked PR。截至 2026 年 12 月，相關 docs 頁面冇 preview 標籤；第三方摘要指正式推出（GA）日期係 2026 年 10 月 6 日（呢個日期未喺官方 GitHub 頁面核實）。工作流程用官方嘅 `gh stack` CLI extension：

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

喺 GitHub 上每個 PR 都會顯示 stack map，方便 reviewer 喺各層之間切換。Stack 由下而上 merge，可以一次一個 PR，或者一組連續嘅 PR。Stack 只可以喺同一個 repository 入面用，唔支援 fork。

唔用 extension，人手做法一樣得：開 PR 2 時用 PR 1 嘅 branch 做 base。PR 1 squash merge 之後，佢嘅 commit 已經唔存在於 `main`，所以要將 PR 2 rebase 到 `main` 並丟棄嗰啲 commit：

```bash
git fetch origin
git rebase --onto origin/main feature-auth feature-api
git push --force-with-lease
```

然後用 title 旁邊嘅 **Edit** 或 `gh pr edit 43 --base main` 將 PR 2 嘅 base 改為 `main`。本地同時有幾條 stacked branch 時，`git rebase --update-refs` 會幫到手。

## Pull request 用嘅 gh CLI {#the-gh-cli-for-pull-requests}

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

`--match-head-commit` 會喺你睇完之後有人 push 嘅情況下拒絕 merge，而 `--delete-branch` 會同時刪除本地同 remote branch。

## 喺獨立 worktree 本地 review PR {#reviewing-a-pr-locally-in-its-own-worktree}

喺主 working tree checkout 一個 PR 即係要 stash 自己嘅工作。改為將 PR 放喺獨立 worktree：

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

Worktree 點樣共用一個 repository、同埋要留意咩，請睇 [Git worktrees](/docs/git/worktrees)。

## Bot 同自動化 {#bots-and-automation}

- **Dependabot PR** 由 `dependabot` 開，預設有 `dependencies` label。Dependabot 會自動 rebase 去解決衝突，但有其他人 push commit 入個 PR 之後就會停止 rebase，未 merge 超過 30 日亦會停止。當佢哋係普通 PR 咁處理：required checks 一定要通過。喺 `dependabot.yml` 將更新分組，減少噪音。
- **來自 Actions 嘅 required checks**：required check 係按 job 名稱配對，所以改咗 job 名，舊嘅 required check 就會靜靜雞永遠等落去。要喺同一個 PR 更新 ruleset。
- **Path filter 同 required checks** 唔夾：如果一個有 `paths:` 嘅 workflow 被略過，佢嘅 required check 永遠唔會回報，PR 就 merge 唔到。用一個永遠會跑、喺入面自行判斷嘅 job。
- Auto-merge 加 Dependabot 加好嘅測試，係保持 dependency 最新嘅平價方法。

## 常見陷阱 {#gotchas}

- **來自 fork 嘅 PR 睇唔到 secret。** 除咗 `GITHUB_TOKEN`，secret 唔會傳俾由 fork PR 觸發嘅 workflow，而 `GITHUB_TOKEN` 係唯讀。需要 secret 嘅 deploy preview 對外部貢獻者會失敗。
- **唔好用 `pull_request_target` 去「修正」呢個問題**，除非你明白佢。佢會用 base repository 嘅 secret 同有 write 權限嘅 token 去跑，所以喺入面 checkout 並執行 fork 嘅 code，就等於將你嘅 secret 交俾任何開 PR 嘅人。請睇 [GitHub Actions](/docs/git/github/actions)。
- **Closing keyword 只對 merge 入 default branch 嘅 PR 有效。** 一個 merge 入 `develop` 而寫咗 `Closes #123` 嘅 PR 唔會關閉個 issue。請睇 [連結 issue 同 pull request](/docs/git/github/issues#linking-issues-and-pull-requests)。
- **Squash merge 會令 `git branch -d` 拒絕刪除。** Squash 出嚟嘅 commit 有新 SHA，所以 Git 唔覺得你嘅本地 branch 已經 merge。確認 PR 已經 merge 之後，用 `git branch -D`，或者開自動刪除 head branch，再用 `git fetch --prune` 清理。
- **Approval 唔係鎖。** 冇開 dismiss stale approvals 或 most recent push approval 的話，approve 之後 push 嘅 commit 會未經 review 就 merge。
- **Request changes 會黐住。** 一個 request 咗 changes 然後去咗放假嘅 reviewer，會一直阻住個 PR，直至佢 approve 或者有權限嘅人 dismiss 個 review。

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
