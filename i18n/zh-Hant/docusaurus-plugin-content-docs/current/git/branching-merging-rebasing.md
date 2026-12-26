---
sidebar_position: 2
description: "分支是可移動的指標、switch 與 restore、fast-forward 與三方合併、squash merge、配合 autosquash 和 update-refs 的互動式 rebase、cherry-pick、用 zdiff3 和 rerere 解決衝突，以及何時用 merge、rebase 或 squash。"
author: ShigureDD
tags:
  - Git
  - Tooling
  - Developer Productivity
keywords:
  - git merge vs rebase
  - git fast-forward merge
  - git ort merge strategy
  - git interactive rebase autosquash
  - git rebase update-refs
  - git cherry-pick -x
  - git zdiff3
  - git rerere
last_update:
  date: 2026/12/25 GMT+8
  author: ShigureDD
---

# 分支、合併與 Rebase

在 Git 開分支的成本很低。真正花時間的是整合分支：混亂的歷史、重複出現的衝突，還有偶爾一次 force push
把別人的工作覆蓋掉。這一頁講解每種整合方式如何運作，讓你有意識地選擇。

如果你對物件模型和 ref 還不熟悉，請先閱讀 [Git 基礎](/docs/git/git-fundamentals)。

## 分支是一個可移動的指標

分支就是一個存放一個 commit hash 的 ref，僅此而已。在分支上 commit 時，Git 會寫入一個新 commit，
它的 parent 是舊的分支末端，然後把分支移到新 commit。建立分支不會複製檔案。刪除分支只會刪除指標，
不會刪除 commit（它們會保留到 garbage collection 為止，而 reflog 可以找回它們）。

```bash
git branch                       # local branches
git branch -vv                   # with upstream and ahead/behind counts
git branch --merged main         # branches already contained in main, safe to delete
git branch -d feature/login      # delete, refuses if not merged
git branch -D feature/login      # force delete
```

## switch 和 restore 對比 checkout

`git checkout` 做兩件互不相關的事：切換分支，以及用 index 或某個 commit 的內容覆蓋檔案。第二件事會
靜靜地丟棄未 commit 的修改，而且同一條指令可以代表任何一件事，取決於有沒有同名的分支或檔案。

Git 2.23 把這兩件事拆成兩個指令，Git 2.51 宣布它們不再是實驗性功能：

| 工作 | 舊寫法 | 新寫法 |
| --- | --- | --- |
| 切換分支 | `git checkout main` | `git switch main` |
| 建立並切換 | `git checkout -b feature/x` | `git switch -c feature/x` |
| 回到上一個分支 | `git checkout -` | `git switch -` |
| 檢視某個 commit | `git checkout v1.0` | `git switch --detach v1.0` |
| 丟棄某個檔案的修改 | `git checkout -- app.ts` | `git restore app.ts` |
| 取消暫存某個檔案 | `git reset HEAD app.ts` | `git restore --staged app.ts` |
| 從另一個 commit 取回檔案 | `git checkout main~2 -- app.ts` | `git restore --source=main~2 app.ts` |

我在腳本和教學時都用 `switch` 和 `restore`，因為每個指令只能造成一種損害。`git checkout` 沒有被棄用，
Git 專案也表示會保留它。如果你用它處理檔案，一定要在路徑前加上 `--`，避免和分支同名的檔案被誤讀。

## Fast-forward 對比三方合併

當你在 `main` 上執行 `git merge feature`，會有兩種情況。

**Fast-forward。** 自從 `feature` 分出來後，`main` 沒有新的 commit。Git 只需把 `main` 指標向前移到
`feature` 的末端。不會產生新 commit，歷史保持一條直線。

**三方合併。** 兩個分支都有新 commit。Git 找出 merge base（最佳共同祖先），把兩個末端分別和它比較，
然後建立一個有兩個 parent 的 **merge commit**。

```mermaid
flowchart LR
  subgraph FF["Fast-forward"]
    direction LR
    A1["A"] --> B1["B (main before)"] --> C1["C"] --> D1["D (feature, main after)"]
  end
  subgraph TW["Three-way merge"]
    direction LR
    A2["A"] --> B2["B (merge base)"]
    B2 --> C2["C (main)"]
    B2 --> D2["D (feature)"]
    C2 --> M2["M (merge commit)"]
    D2 --> M2
  end
```

### ort 策略

預設的合併策略是 `ort`（"Ostensibly Recursive's Twin"）。它在 Git 2.34 取代 `recursive` 成為預設。
它在大型 repository 上快得多，處理改名也更好。自 Git 2.50 起，指定 `-s recursive` 實際上會執行 `ort`。
你幾乎不需要手動揀選策略。策略**選項**反而更有用：

```bash
# Resolve conflicting hunks in favour of our side, but still merge their non-conflicting changes
git merge -X ours feature

# Ignore whitespace-only differences when matching lines
git merge -X ignore-space-change feature
```

不要把 `-X ours`（`ort` 的一個選項）和 `-s ours`（一個完全丟棄另一個分支的修改、只記錄合併的策略）混淆。

### --no-ff、--ff-only 與 squash merge

| 指令 | 結果 | 我何時使用 |
| --- | --- | --- |
| `git merge feature` | 可以的話 fast-forward，否則建立 merge commit | 預設；本機工作沒問題 |
| `git merge --no-ff feature` | 一定建立 merge commit | 保留一個清楚的「功能在這裏合併」位置，並可用一個 commit revert 整個功能 |
| `git merge --ff-only feature` | Fast-forward，否則失敗 | 從 upstream 更新本機分支；不會產生意料之外的合併 |
| `git merge --squash feature` | 把所有修改暫存為一個 diff，不 commit，不記錄合併 | 分支歷史凌亂，沒有人需要保留 |

我在每個 global config 都會加的兩個設定：

```bash
# git pull should never create a merge commit by accident
git config --global pull.ff only
# Or, if your team rebases local work on pull:
# git config --global pull.rebase true
```

Squash merge 的陷阱：

- 執行 `git merge --squash feature` 之後，你仍然需要 `git commit`。Git 會準備一段列出被 squash 的
  commit 的訊息。
- Git 不會記錄 `feature` 已被合併。`git branch -d feature` 會拒絕，`git branch --merged` 也不會列出它。
  確認 diff 真的已在 `main` 裏，再用 `-D`。
- 如果另一個分支是建立在 `feature` 之上，squash 之後把它 rebase 到 `main`，會重播那些修改已經存在的
  commit，經常引起衝突。用 `git rebase --onto main feature child-branch` 只重播子分支自己的 commit。

## Rebase

`git rebase main` 會取出你的分支上不在 `main` 裏的 commit，逐個在目前的 `main` 之上重播。每個重播的
commit 都是一個**新** commit，有新的 hash。舊的 commit 會保留到 garbage collection 為止，`ORIG_HEAD`
和 reflog 都指向它們。

```bash
git switch feature/login
git fetch origin
git rebase origin/main

# On conflict: fix files, then
git add src/app.ts
git rebase --continue
# Or give up and return to exactly where you started
git rebase --abort
```

為何 rebase：線性的歷史更容易閱讀、bisect 和審閱。每個 commit 都能乾淨地套用在目前的基礎上。

為何不 rebase：它會改寫 commit。任何已經拿到舊 commit 的人，現在手上都是一份分叉了的副本。

### 互動式 rebase

`git rebase -i` 會打開一個 commit 的待辦清單，最舊的在最上面。你修改動詞、儲存，Git 就會執行清單。

```bash
git rebase -i origin/main     # everything on this branch
git rebase -i HEAD~4          # the last 4 commits
```

```text
pick 1a2b3c4 Add login form
pick 5d6e7f8 Fix typo in login form
pick 9a0b1c2 Add password rules
pick 3d4e5f6 WIP debug logging

# Edit to:
pick 1a2b3c4 Add login form
fixup 5d6e7f8 Fix typo in login form
reword 9a0b1c2 Add password rules
drop 3d4e5f6 WIP debug logging
```

| 指令 | 效果 |
| --- | --- |
| `pick` | 原樣保留 commit |
| `reword` | 保留修改，編輯訊息 |
| `edit` | 在這個 commit 之後停下，讓你 amend 或拆分它 |
| `squash` | 併入上一個 commit，並合併兩段訊息 |
| `fixup` | 併入上一個 commit，並丟棄這個 commit 的訊息 |
| `drop` | 移除 commit（刪除該行效果相同） |
| `exec` | 執行一個 shell 指令，例如測試，失敗時停下 |

`git rebase -i --exec "npm test" origin/main` 會在每個 commit 之後執行測試。這是確保每個 commit 都能
獨立 build 的便宜方法，日後用 `git bisect` 時就會受惠。

### Fixup commit 與 --autosquash

與其手動改寫待辦清單，不如在修正時就標記好：

```bash
# Review comment on commit 1a2b3c4: fix it in a new commit that targets that commit
git add src/login.ts
git commit --fixup=1a2b3c4

# Later, fold every fixup into its target automatically
git rebase -i --autosquash origin/main
```

`--autosquash` 會把每個 `fixup! ...` commit 移到它的目標之後，並標記為 `fixup`。自 Git 2.44 起，
不加 `-i` 也能使用。把它設為互動式 rebase 的預設：

```bash
git config --global rebase.autoSquash true
```

`git commit --fixup=amend:1a2b3c4` 還會取代目標的訊息，而 `git commit --fixup=reword:1a2b3c4` 只會修改訊息。

### 堆疊分支與 --update-refs

使用堆疊分支時（`part-1`，再在它之上建 `part-2`，再建 `part-3`），以往 rebase 最上層的分支後，下層的
分支仍然指向舊 commit。`--update-refs`（Git 2.38+）會移動所有末端位於被 rebase 範圍內的本機分支：

```bash
git switch part-3
git rebase -i --update-refs origin/main
# part-1 and part-2 are moved too; push all three
git push --force-with-lease origin part-1 part-2 part-3
```

```bash
git config --global rebase.updateRefs true
```

### 黃金法則

**不要 rebase 其他人已經在其上工作的 commit。** Rebase 你自己的本機或個人分支沒問題。Rebase 像 `main`
或 `release/*` 這類共用分支，會迫使其他所有人手動修復，而一次隨意的 `git pull` 更會把舊 commit 以重複
的形式帶回來。

如果你必須更新一個已經 push 的分支（例如你自己的 PR 分支），請用 lease 來 push：

```bash
git push --force-with-lease --force-if-includes
```

`--force-with-lease` 在遠端分支自你上次 fetch 之後有變動時會拒絕，你就不會靜靜地覆蓋隊友的 push。
`--force-if-includes` 還會檢查你是否真的整合了 fetch 回來的內容。相關的分支保護和團隊規則見
[團隊工作流程](/docs/git/team-workflows)。

## Cherry-pick

`git cherry-pick` 會把某個 commit 引入的修改，以新 commit 的形式複製到目前的分支。

```bash
git switch release/2.4
git cherry-pick -x 9a0b1c2          # one commit
git cherry-pick -x 1a2b3c4..9a0b1c2 # range: excludes 1a2b3c4, includes 9a0b1c2
git cherry-pick -x 1a2b3c4^..9a0b1c2 # include 1a2b3c4 too
```

在長期分支之間 cherry-pick 時一定要用 `-x`。它會在訊息末尾加上 `(cherry picked from commit ...)`，
日後你就能把 hotfix 追溯到原本的 commit。沒有它，兩個 commit 看起來毫無關係。

陷阱：

- Cherry-pick 是複製。如果你之後合併來源分支，Git 通常會發現修改已經套用，但並非每次都會。如果工作
  流程容許，寧可在最舊的分支修正，然後向前合併。
- Cherry-pick 一個 merge commit 需要 `-m 1` 來指明哪個 parent 是主線。
- 遇到衝突：解決後 `git add`，再 `git cherry-pick --continue`，或者 `git cherry-pick --abort`。

## 解決衝突

衝突代表兩邊都修改了同一些行（或一邊修改了另一邊刪除的檔案）。Git 會停下，把衝突標記寫入檔案，並在
index 裏以 stage 1、2 和 3 保存所有版本。

```bash
git status                 # lists "both modified" paths
git diff                   # shows only the conflicted hunks
git ls-files -u            # the stage 1/2/3 entries per path
```

### 使用 zdiff3 衝突樣式

預設的標記只顯示 "ours" 和 "theirs"。`zdiff3`（Git 2.35+）還會顯示共同祖先，並把兩邊相同的行移出
衝突區塊。看到原本的內容，你才知道每一邊的意圖。

```bash
git config --global merge.conflictStyle zdiff3
```

```text
<<<<<<< HEAD
const timeout = 30;
||||||| base
const timeout = 10;
=======
const timeoutMs = 10_000;
>>>>>>> feature/login
```

這裏 base 顯示一邊把數值調高了，另一邊把它改名為毫秒。正確答案是 `const timeoutMs = 30_000;`，
兩邊都沒有這個寫法。

### 工具與揀選一邊

```bash
# Graphical or terminal merge tool
git config --global merge.tool vscode
git config --global mergetool.vscode.cmd 'code --wait --merge $REMOTE $LOCAL $BASE $MERGED'
git config --global mergetool.keepBackup false
git mergetool

# Take one side for a whole file
git checkout --ours -- package-lock.json
git checkout --theirs -- docs/changelog.md
git add package-lock.json docs/changelog.md
```

`git restore --ours path` 和 `git restore --theirs path` 的作用和 `checkout` 的寫法相同。

:::warning
在 **rebase** 期間，"ours" 是你 rebase 到的分支（例如 `main`），而 "theirs" 是正在重播的你自己的
commit。這和大部分人預期的相反。揀選一邊之後要檢查檔案。
:::

對於 lock file 這類自動產生的檔案，不要手動合併。揀選一邊，然後重新產生（`npm install`、
`dotnet restore`）並 commit 結果。

所有檔案都解決後，`git add` 它們，然後用 `git merge --continue`、`git rebase --continue` 或
`git cherry-pick --continue` 繼續。Git 2.98 把 `git status` 在這個時候的提示由 `git commit` 改為
`git merge --continue`。

### rerere：重用已記錄的解決方法

`rerere`（"reuse recorded resolution"）會記住你如何解決一個衝突，下次出現完全相同的衝突時自動套用
同樣的解決方法。當你反覆 rebase 一個長期分支，或者試合併後再 abort 時，它就很有用。

```bash
git config --global rerere.enabled true
# Optional: also stage files that rerere resolved completely
git config --global rerere.autoUpdate true

# Recorded a wrong resolution? Forget it for one path
git rerere forget src/app.ts
```

即使開啟了 `autoUpdate`，繼續之前也要檢查 rerere 套用了甚麼。它重播的是你過去的決定，在新的情況下
未必正確。

## Merge、rebase 還是 squash

| 情況 | 使用 | 原因 |
| --- | --- | --- |
| 用最新的 `main` 更新你的本機 feature 分支 | Rebase | 保持分支線性；其他人還沒有這些 commit |
| Feature 分支和隊友共用 | 把 `main` merge 進去 | 改寫歷史會弄壞他們的 clone |
| 合併一個 commit 乾淨而有意義的 PR | Rebase and merge，或用 `--no-ff` merge | 保留有用的 commit；`--no-ff` 還提供一個 commit 就能 revert 的位置 |
| 合併一個充滿 "fix typo"、"WIP" commit 的 PR | Squash merge | `main` 上只有一個乾淨的 commit；細節留在 PR 裏 |
| 長期 release 分支接收修正 | 向前合併，或用 `-x` cherry-pick | 可追溯；不改寫共用歷史 |
| 從 upstream pull 到沒有本機 commit 的本機分支 | `--ff-only` | 清楚地失敗，而不是產生意料之外的合併 |
| 審閱前整理你自己的 commit | 配合 `--autosquash` 的互動式 rebase | 審閱者讀到的是一個故事，而不是你的除錯過程 |

不論你選擇哪一種，都要以團隊為單位決定，並在 hosting 服務的合併設定中強制執行，讓歷史不會取決於誰按了
按鈕。見 [團隊工作流程](/docs/git/team-workflows)。

如果 merge 或 rebase 出錯，`git merge --abort` 和 `git rebase --abort` 可以讓你回到原點。如果已經
完成，請看 [復原與救回](/docs/git/undo-and-recovery)。讓歷史更容易檢視的工具，見
[進階工具](/docs/git/power-tools)。

## 參考資料

- [Basic Branching and Merging (Pro Git)](https://git-scm.com/book/en/v2/Git-Branching-Basic-Branching-and-Merging)
- [Rebasing (Pro Git)](https://git-scm.com/book/en/v2/Git-Branching-Rebasing)
- [git-switch](https://git-scm.com/docs/git-switch)
- [git-restore](https://git-scm.com/docs/git-restore)
- [git-merge](https://git-scm.com/docs/git-merge)
- [Merge strategies](https://git-scm.com/docs/merge-strategies)
- [git-rebase](https://git-scm.com/docs/git-rebase)
- [git-cherry-pick](https://git-scm.com/docs/git-cherry-pick)
- [git-mergetool](https://git-scm.com/docs/git-mergetool)
- [git-rerere](https://git-scm.com/docs/git-rerere)
- [Rerere (Pro Git)](https://git-scm.com/book/en/v2/Git-Tools-Rerere)
- [Upcoming breaking changes (BreakingChanges)](https://git-scm.com/docs/BreakingChanges)
- [Git 2.34 release notes (ort becomes the default)](https://github.com/git/git/blob/master/Documentation/RelNotes/2.34.0.adoc)
- [Git 2.35 release notes (zdiff3)](https://github.com/git/git/blob/master/Documentation/RelNotes/2.35.0.adoc)
- [Git 2.38 release notes (rebase --update-refs)](https://github.com/git/git/blob/master/Documentation/RelNotes/2.38.0.adoc)
- [Git 2.44 release notes (autosquash without -i)](https://github.com/git/git/blob/master/Documentation/RelNotes/2.44.0.adoc)
- [Git 2.98 release notes](https://github.com/git/git/blob/master/Documentation/RelNotes/2.98.0.adoc)
