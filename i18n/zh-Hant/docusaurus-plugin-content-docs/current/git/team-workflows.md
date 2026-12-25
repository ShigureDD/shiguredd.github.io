---
sidebar_position: 4
description: "團隊如何使用 Git：remote 與追蹤分支、fetch 與 pull 的分別、安全地 force push、揀選分支模型、一個 issue 一個 PR 的流程、Conventional Commits、SSH 簽署 commit、rulesets、CODEOWNERS 與發佈 tag。"
author: ShigureDD
tags:
  - Git
  - DevOps
  - Developer Productivity
  - Security
keywords:
  - git team workflow
  - git fetch vs pull
  - git push force-with-lease force-if-includes
  - trunk based development vs github flow vs gitflow
  - conventional commits
  - git ssh commit signing
  - github rulesets codeowners
last_update:
  date: 2026/12/25 GMT+8
  author: ShigureDD
---

# Git 團隊工作流程

自己一個人用 Git 很簡單。十個人同時 push 到同一個 repository，就會出現歷史遺失、`main` 壞掉、沒有人知道
哪個 commit 已經上線。這一頁整理了我用的習慣和設定，讓團隊可以快速前進而又不會互相踩到對方。

本頁假設你已經懂 commit、分支和 rebase。如果未懂，請先看
[Git Fundamentals](/docs/git/git-fundamentals) 和
[Branching, Merging and Rebasing](/docs/git/branching-merging-rebasing)。

## Remote 與追蹤分支

Remote 是一個有名稱的 URL。`origin` 是你 clone 的來源。在 fork 工作流程中，你會為原本的 repository 再加一個
remote，通常叫 `upstream`。

```bash
git remote -v
git remote add upstream https://github.com/contoso/app.git
```

`origin/main` 並不是伺服器本身。它是一條 **remote-tracking branch**：一個唯讀的本機快照，記錄你上次 fetch 時
`origin` 上的 `main` 在哪裏。你本機的 `main` 可以設定一條 **upstream**（追蹤）分支，`git status` 顯示
「ahead 2, behind 1」時就是跟它比較。

```bash
git branch -vv                       # every local branch, its upstream, ahead/behind
git fetch --all --prune              # refresh all remotes, drop deleted branches
git log --oneline main..origin/main  # commits on the server that I do not have
git log --oneline origin/main..main  # commits I have not pushed
git rev-parse --abbrev-ref '@{u}'    # name of the current upstream
```

要留意：「ahead/behind」只反映你最後一次 fetch 的狀態。如果你由昨天起都未 fetch 過，`git status` 可能顯示
「up to date」，但伺服器其實已經多了 20 個 commit。

兩個設定可以減少大部分麻煩：

```bash
git config --global fetch.prune true            # remove origin/* branches deleted on the server
git config --global push.autoSetupRemote true   # first push of a new branch sets its upstream
```

有了 `push.autoSetupRemote`，在新分支上直接 `git push` 就可以，不會再出現「has no upstream branch」然後要你
輸入 `--set-upstream`。

上面例子中的 `@{u}` 是刻意加上引號的。在 PowerShell 中，沒有引號的 `@{u}` 會被解析成 hash table。詳情見
[Git on Windows](/docs/git/git-on-windows)。

## fetch 與 pull 的分別

- `git fetch` 下載新的 commit 並移動 `origin/*`。它永遠不會改動你的工作目錄或本機分支，所以一定安全。
- `git pull` 等於 `git fetch` 加上一個整合步驟：把你的分支 merge 或 rebase 到它的 upstream 上。

我會先 fetch，看清楚再整合，因為 `pull` 會替你作決定：

```bash
git fetch
git log --oneline --graph HEAD..'@{u}'   # what is coming in
git rebase '@{u}'                        # or: git merge '@{u}'
```

### 令 pull 的行為可預期

當你的分支和它的 upstream 都有新 commit 時，現時的 Git 不會再自行猜測。如果沒有任何設定，`git pull` 只會做
fast-forward，否則就會停下並顯示「Need to specify how to reconcile divergent branches」。請刻意揀選一種行為：

```bash
# Option A: replay my local commits on top of upstream (no merge bubbles)
git config --global pull.rebase true
git config --global rebase.autoStash true

# Option B: never integrate implicitly; fail if a fast-forward is not possible
git config --global pull.ff only
```

- `pull.rebase true` 可以避免共用分支上出現大量「Merge branch 'main' of github.com:contoso/app」commit。它只會
  重播未在 upstream 上的 commit，所以不會改寫其他人已經擁有的東西。
- `pull.ff only` 是較嚴格的選擇。`pull` 要麼 fast-forward，要麼失敗，由你自己決定 merge 還是 rebase。在我主要
  做 review、很少 commit 的電腦上，我喜歡用這個。

如果 rebase 出了問題，`git rebase --abort` 會帶你回到開始前的狀態。更嚴重的情況，請看
[Undo and Recovery](/docs/git/undo-and-recovery)。

## 安全地 force push 而不遺失工作 {#force-push}

當你 rebase 或 amend 一條已經 push 的分支後，普通 push 會被拒絕，因為伺服器上的歷史不再是你的歷史的祖先。
你必須強制 push，而怎樣強制很重要。

- `git push --force` 直接用你的分支取代遠端分支，不作任何檢查。如果隊友在你上次 fetch 之後 push 了 commit，那個
  commit 就會從分支上消失。
- `git push --force-with-lease` 只會在遠端分支仍然指向你的 remote-tracking branch 所記錄的位置時才覆寫。如果
  期間有人 push 過，push 會被拒絕。
- `git push --force-if-includes`（Git 2.30 或以上）堵塞了 lease 的一個漏洞。IDE 和某些工具會在背景執行
  `git fetch`，這會更新 `origin/feature`，於是即使你從未看過那些新 commit，lease 檢查也會通過。加上
  `--force-if-includes` 後，Git 還會檢查遠端的最新 commit 是否出現在你本機分支的 reflog 中，即是你確實整合過它。

```bash
git push --force-with-lease --force-if-includes

# make it the default whenever you use --force-with-lease
git config --global push.useForceIfIncludes true
git config --global alias.pushf "push --force-with-lease --force-if-includes"
```

我遵守的規則：

- 只 force push 自己的 feature 分支。永遠不要對 `main` 或 release 分支這樣做。用伺服器上的 ruleset（見下文）
  封鎖它，免得有人在疲倦時誤操作。
- 如果一條分支由兩個人共用，改寫前先協調好，或者乾脆用 merge 代替 rebase。
- 如果 force push 真的移除了某人的 commit，那些 commit 仍然存在於那個人的本機 repository 和 reflog 中。復原
  方法見 [Undo and Recovery](/docs/git/undo-and-recovery)。

## 揀選分支模型

| | Trunk-based development | GitHub flow | GitFlow |
| --- | --- | --- | --- |
| 長期分支 | 只有 `main` | 只有 `main` | `main` 和 `develop`，加上 `release/*` 和 `hotfix/*` |
| Feature 分支 | 非常短（幾小時至一兩日），或者完全沒有 | 短，每個改動一條，經 pull request merge | 由 `develop` 開出 `feature/*`，可以存在幾個星期 |
| 未完成的工作如何上線 | Feature flag | Feature flag 或小型 PR | 留在自己的分支直至發佈 |
| 發佈 | 由 `main` 發佈，或由 `main` 開出短期 release 分支 | 每次 merge 後部署 `main` | 開出 `release/*`、穩定化、merge 到 `main` 並打 tag |
| 適合 | 有快速而可信的 CI 的持續交付 | Web 應用程式和服務，大部分使用 GitHub 的團隊 | 需要同時支援多個版本的產品（桌面、流動、本地部署） |
| 主要代價 | 需要 feature flag 和真正的測試紀律 | 需要 `main` 一直保持可部署 | Merge 債務、回饋慢、繁複的儀式 |

我的預設是小分支的 GitHub flow，實際上就是加了 review 關卡的 trunk-based development。只有當我真的需要在開發
4.0 的同時修補 3.2 版，我才會用 GitFlow。就連 GitFlow 的作者也在 2020 年加了註明，表示它不適合持續交付的
Web 軟件。

## 可擴展的 pull request 流程

一個 issue、一條分支、一個 pull request、`main` 上一個 squash commit。

```mermaid
flowchart LR
  I["Issue #142"] --> B["Branch feat/142-rate-limit"]
  B --> C["Small commits"]
  C --> P["Push and open draft PR"]
  P --> CI["CI checks"]
  CI --> R["Code review"]
  R -->|"changes requested"| C
  R -->|"approved"| S["Squash merge to main"]
  S --> D["Delete branch"]
  S --> X["Deploy main"]
```

```bash
git switch main
git pull --ff-only
git switch -c feat/142-login-rate-limit

# ...work and commit...
git push                                  # push.autoSetupRemote sets the upstream
gh pr create --draft --fill               # optional, GitHub CLI
```

在 PR 描述中寫上「Closes #142」。GitHub 會把 PR 連結到 issue，並在 PR merge 到預設分支時關閉該 issue。

PR 開啟期間，透過 rebase 到 `main` 保持更新，然後安全地 force push：

```bash
git fetch
git rebase origin/main
git pushf                                 # the alias from the previous section
```

為甚麼用 squash merge：

- `main` 上每個 commit 都是經過 review 和 CI 測試的單位。`git bisect` 和 `git revert` 都以完整改動為單位。
  bisect 見 [Power Tools](/docs/git/power-tools)。
- 「fix typo」和「address review」之類的進行中 commit 永遠不會進入 `main`。
- PR 標題會成為 commit 主旨，所以 review 措辭時要看的是標題。

代價是一個大 PR 會變成一個大 commit。這是保持 PR 細小的理由，而不是避免 squash 的理由。

Merge 之後，在 repository 設定中開啟 **Automatically delete head branches**，並在本機清理：

```bash
git switch main
git pull --ff-only
git fetch --prune
git branch -D feat/142-login-rate-limit
```

要留意：squash merge 之後，`git branch -d`（小楷）會以「not fully merged」拒絕。`main` 上的 squash commit 跟你
分支上的 commit 歷史不同，Git 無法證明它們已經 merge。確認 PR 已經 merge 後，改用 `-D`。

## Conventional Commits 與好的 commit 訊息 {#conventional-commits}

Commit 訊息被閱讀的次數遠多於被撰寫的次數：在 `git log`、`git blame` 和發佈說明中都會看到。
[Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) 為它提供了一個細小而機器可讀的結構：

```text
<type>(<optional scope>)!: <description>

<optional body>

<optional footer(s)>
```

- `feat` 加入功能，對應 semver 的 **minor** 版本提升。
- `fix` 修正錯誤，對應 **patch** 版本提升。
- 在 type 後加 `!`，或者加上 `BREAKING CHANGE:` footer，對應 **major** 版本提升。
- 規格只定義了 `feat` 和 `fix`。`docs`、`refactor`、`test`、`ci`、`build`、`perf` 和 `chore` 等 type 是廣泛
  使用的慣例。請在團隊內協議好清單。

由於結構可預期，commitlint、release-please 或 semantic-release 等工具可以驗證訊息，並由此產生 changelog 和
版本號。使用 squash merge 時，只需要 PR 標題符合格式。

訊息內容本身的規則：

- 主旨行約 50 個字元，使用祈使語氣：寫「add」，不寫「added」或「adds」。它應該能完成「If applied, this commit
  will ...」這句句子。
- 空一行，然後是每行約 72 個字元的內文。
- 內文解釋**為甚麼**。diff 已經顯示了改了甚麼。
- 在 footer 中引用 issue。

```text
fix(auth): stop refresh loop when token is revoked

The client retried the refresh call on every 401, including 401s caused
by a revoked refresh token. That produced a tight loop and locked the
account after a few seconds.

A revoked token now clears the session and sends the user to sign-in.

Closes #142
```

## 用 SSH key 簽署 commit

`user.name` 和 `user.email` 只是設定檔中的字串。任何人都可以建立一個聲稱由你所作的 commit。簽署可以證明
commit 是由持有你私鑰的人建立的。

Git 2.34 加入了 SSH 簽署，所以你可以用跟 push 時同一類 key 來簽署，不需要設定 GPG。

```bash
git config --global gpg.format ssh
git config --global user.signingkey ~/.ssh/id_ed25519.pub
git config --global commit.gpgsign true
git config --global tag.gpgsign true
```

`user.signingkey` 指向**公鑰**檔案。Git 會叫 `ssh-keygen` 用對應的私鑰簽署；如果有 SSH agent 在執行，就會經由
agent 進行。

要在本機驗證簽署，Git 需要一個 allowed signers 檔案，把電郵對應到受信任的 key：

```bash
mkdir -p ~/.config/git
echo "alice@example.com namespaces=\"git\" $(cat ~/.ssh/id_ed25519.pub)" >> ~/.config/git/allowed_signers
git config --global gpg.ssh.allowedSignersFile ~/.config/git/allowed_signers

git log --show-signature -1
git verify-commit HEAD
```

沒有這個檔案，即使簽署有效，`git log --show-signature` 也會報告沒有 principal 符合。SSH 沒有信任網絡，所以每位
開發者各自維護自己的清單。團隊可以 commit 一個共用的 `allowed_signers` 檔案，然後把設定指向它。

在 GitHub 上：

1. 前往 **Settings, SSH and GPG keys, New SSH key**，key type 選 **Signing Key**。只加成 authentication key 的
   key 不會用來驗證簽署，即使是同一條 key 也一樣。
2. Commit 的電郵必須是你帳戶上已驗證的電郵。
3. 已簽署的 commit 會顯示 **Verified** 標記。如果想你未簽署的 commit 被標示為 **Unverified**，可以開啟
   **vigilant mode**，令冒充行為變得明顯。

你在 GitHub 網頁介面上建立的 commit 由 GitHub 簽署，同樣會顯示為已驗證。

## 保護分支：rulesets 與 CODEOWNERS

慣例在死線壓力下會崩潰。把重要的規則放到伺服器上。

GitHub 有傳統的 branch protection rules 和較新的 **rulesets**。新 repository 我會用 rulesets：同一條分支可以
套用多個 ruleset 並疊加，可以用 pattern 針對多條分支或 tag，可以為整個 organization 定義，而且任何有讀取權限
的人都可以看到套用了哪些規則。

`main` 的典型 ruleset：

- Merge 前必須經過 pull request，並至少有一個批准。
- 有新 commit push 時撤銷過時的批准。
- 必須由 Code Owners review。
- 必須通過 status checks（你的 CI job），可選擇加上 merge queue。
- 封鎖 force push 並限制刪除。
- 如果全隊都已設定簽署，要求已簽署的 commit。
- 如果只允許 squash 或 rebase merge，要求線性歷史。
- Bypass 清單保持簡短：一個 release bot，而不是「所有 admin」。

`CODEOWNERS` 把路徑對應到必須 review 相關改動的人或團隊。GitHub 會在 PR 的 base 分支上，於 `.github/`、
repository 根目錄或 `docs/` 中尋找它。

```text
# .github/CODEOWNERS
# The last matching pattern wins, so the catch-all goes first.
*                  @contoso/platform
/docs/             @contoso/docs-team
/infra/**/*.tf     @contoso/sre
/src/payments/     @alice @bob
```

要留意：

- 生效的是**最後**一行符合的規則，而不是最具體的那一行。放在底部的 catch-all 會靜靜地覆蓋上面所有規則。
- Owner 需要對 repository 有寫入權限，否則該行會被忽略。GitHub 會在 CODEOWNERS 檔案頁面顯示錯誤，所以修改後
  記得檢查。
- CODEOWNERS 只會邀請 review。只有當 ruleset 要求 Code Owner review 時，它才會成為關卡。

## Tag 與發佈

發佈請用 **annotated** tag。Annotated tag 是一個真正的物件，有 tagger、日期、訊息，並可加上簽署。Lightweight
tag 只是 commit 的一個名稱。`git describe` 預設會忽略 lightweight tag。

```bash
git tag -a v1.4.0 -m "Release 1.4.0"
git tag -s v1.4.0 -m "Release 1.4.0"     # signed, uses your SSH key with gpg.format ssh
git push origin v1.4.0
git describe --tags                      # v1.4.0-3-g1a2b3c4: 3 commits after v1.4.0
git tag -l "v1.*" --sort=-v:refname      # newest first, sorted as versions
```

版本號遵循 [Semantic Versioning](https://semver.org/)：`MAJOR.MINOR.PATCH`，即破壞性改動、新功能、錯誤修正。
配合 Conventional Commits，下一個版本號可以由上一個 tag 之後的 commit type 計算出來。

要留意：

- `git push` 不會 push tag。請按名稱 push，或設定 `git config --global push.followTags true`，push commit 時
  一併 push 指向這些 commit 的 annotated tag。
- 永遠不要移動或刪除已公開的 tag。其他 clone 和快取會保留舊的那個。請改為發佈 `v1.4.1`。
- 用 tag ruleset 保護 `v*` tag，只讓 release pipeline 建立它們。
- GitHub release 建基於 tag：`gh release create v1.4.0 --generate-notes`。

## 參考資料

- [git-fetch documentation](https://git-scm.com/docs/git-fetch)
- [git-pull documentation](https://git-scm.com/docs/git-pull)
- [git-push documentation](https://git-scm.com/docs/git-push)
- [Pro Git: Remote Branches](https://git-scm.com/book/en/v2/Git-Branching-Remote-Branches)
- [Pro Git: Tagging](https://git-scm.com/book/en/v2/Git-Basics-Tagging)
- [GitHub Docs: GitHub flow](https://docs.github.com/en/get-started/using-github/github-flow)
- [Trunk Based Development](https://trunkbaseddevelopment.com/)
- [A successful Git branching model (GitFlow, with the 2020 note)](https://nvie.com/posts/a-successful-git-branching-model/)
- [Conventional Commits 1.0.0](https://www.conventionalcommits.org/en/v1.0.0/)
- [Semantic Versioning 2.0.0](https://semver.org/)
- [GitHub Docs: About merge methods on GitHub](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/about-merge-methods-on-github)
- [GitHub Docs: Linking a pull request to an issue](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/linking-a-pull-request-to-an-issue)
- [GitHub Docs: About commit signature verification](https://docs.github.com/en/authentication/managing-commit-signature-verification/about-commit-signature-verification)
- [GitHub Docs: Telling Git about your signing key](https://docs.github.com/en/authentication/managing-commit-signature-verification/telling-git-about-your-signing-key)
- [GitHub Docs: About rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets)
- [GitHub Docs: About code owners](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners)
