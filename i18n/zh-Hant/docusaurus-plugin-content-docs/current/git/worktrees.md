---
sidebar_position: 7
description: "Git worktree 的內部運作，以及我日常怎樣用它：每個 git worktree 子指令、資料夾版面、每個 worktree 的獨立設定、node_modules 與 build 輸出、每個 AI coding agent 一個 worktree，以及在 Windows 上的陷阱。"
author: ShigureDD
tags:
  - Git
  - Tooling
  - Developer Productivity
keywords:
  - git worktree
  - git worktree add
  - git worktree prune
  - bare repository worktree layout
  - extensions.worktreeConfig
  - worktree per ai agent
last_update:
  date: 2026/12/26 GMT+8
  author: ShigureDD
---

# Git Worktrees

[Git Power Tools](/docs/git/power-tools) 有簡短版本：`git worktree add`、`list`、`remove`，以及一條分支同一時間
只能在一個 worktree 的規則。這一頁是詳細版本，內容包括 worktree 在磁碟上是甚麼、每一個子指令、我怎樣安排資料夾，
以及依賴套件、設定和 Windows 上會出的問題。

本頁所有內容都對照過 `git-worktree` 手冊（在 Git 2.98.0 更新），並在 Git for Windows 2.56 上實際試過。

## Linked worktree 是甚麼

一個普通的 clone 只有一個 working tree：你編輯的資料夾，加上旁邊的 `.git` 目錄。這第一個就是
**main worktree**。`git worktree add` 會建立 **linked worktree**：更多資料夾，各自有自己的 checkout，全部由
同一個 repository 支撐。

哪些共用、哪些不共用：

| 所有 worktree 共用 | 每個 worktree 各自獨立 |
| --- | --- |
| 物件資料庫（`objects/`），所以不用再下載一次 | `HEAD`，所以每個都有自己的分支或 detached commit |
| 分支、tag、remote-tracking ref、stash | Index（暫存區） |
| Repository 設定（`config`），除非你啟用每個 worktree 的獨立設定 | 工作檔案，包括未追蹤和被忽略的檔案 |
| Hooks、`info/exclude`、`packed-refs` | `ORIG_HEAD`、`MERGE_HEAD`、rebase 和 bisect 的狀態 |

Ref 是共用的，只有三個例外是每個 worktree 各自擁有：`refs/bisect/`、`refs/rewritten/`（`rebase` 會用到）和
`refs/worktree/`。你仍然可以用 `main-worktree/HEAD` 或 `worktrees/<name>/HEAD` 讀取另一個 worktree 的 `HEAD`。

在磁碟上，linked worktree 的 `.git` 是一個**檔案**而不是目錄。它指向 main repository 裏面的一個管理資料夾：

```bash
cat ../app-hotfix/.git
# gitdir: C:/src/app/.git/worktrees/app-hotfix

ls C:/src/app/.git/worktrees/app-hotfix
# HEAD  ORIG_HEAD  commondir  gitdir  index  logs  refs

git -C ../app-hotfix rev-parse --git-dir --git-common-dir
# C:/src/app/.git/worktrees/app-hotfix
# C:/src/app/.git
```

`commondir` 指回共用的 `.git`，`gitdir` 則指向 worktree 的 `.git` 檔案。資料夾被手動搬走之後，
`git worktree repair` 修復的就是這條雙向連結。

```mermaid
flowchart LR
    subgraph repo["C:/src/app/.git (shared)"]
        objects["objects/ and packed-refs"]
        refs["refs/heads, refs/tags, refs/stash"]
        config["config and hooks/"]
        admin1["worktrees/app-hotfix/ (HEAD, index)"]
        admin2["worktrees/app-review/ (HEAD, index)"]
    end
    main["C:/src/app (main worktree, feat/143-export)"]
    hotfix["C:/src/app-hotfix (hotfix/1.4.1)"]
    review["C:/src/app-review (detached at origin/main)"]
    main --> repo
    hotfix -->|".git file"| admin1
    review -->|".git file"| admin2
    admin1 --> objects
    admin2 --> objects
```

## 建立 worktree：add 的每一種寫法

```bash
# Existing local branch
git worktree add ../app-hotfix hotfix/1.4.1

# New branch from a start point (-B resets the branch if it already exists)
git worktree add -b feat/143-export ../app-export origin/main

# Only a path: creates a branch named after the folder ("app-spike") from HEAD
git worktree add ../app-spike

# Branch that exists only on the remote: Git creates a local tracking branch
git worktree add ../app-feat-150 feat/150-csv
# same as: git worktree add --track -b feat/150-csv ../app-feat-150 origin/feat/150-csv

# Explicit tracking setup
git worktree add --track -b feat/151-pdf ../app-feat-151 origin/feat/151-pdf

# Detached HEAD: look at code without taking a branch
git worktree add --detach ../app-review origin/main

# New unborn branch with an empty index (Git 2.42 and later)
git worktree add --orphan -b gh-pages ../app-pages

# Create it locked, for a folder on removable or network storage
git worktree add --lock --reason "on USB drive" E:/app-usb main
```

較不明顯的寫法：

- 猜測 remote 分支只在剛好一個 remote 有同名分支時才有效。有多個 remote 的話，設定 `checkout.defaultRemote=origin`。
  `--guess-remote`（或 `worktree.guessRemote=true`）會把這個猜測也套用到「只給路徑」的寫法。
- `--orphan` 會給你一條沒有歷史的分支，我用它來建立 `gh-pages` 一類的分支。在第一個 commit 之前，
  `git worktree list` 會把它的 `HEAD` 顯示為 `0000000`。
- `--no-checkout` 建立一個沒有檔案的 worktree，適合在裏面先設定 sparse checkout。

## 一條分支，一個 worktree

Git 拒絕 checkout 一條已經被另一個 worktree 使用的分支：

```text
$ git worktree add ../app-main2 main
fatal: 'main' is already used by worktree at 'C:/src/app'

$ git switch hotfix/1.4.1
fatal: 'hotfix/1.4.1' is already used by worktree at 'C:/src/app-hotfix'

$ git branch -d hotfix/1.4.1
error: cannot delete branch 'hotfix/1.4.1' used by worktree at 'C:/src/app-hotfix'
```

Git 2.42 之前，訊息寫的是「is already checked out at」。這條規則存在，是因為兩個 working tree 同時移動一條分支，
會令其中一個的 index 過時。如果你需要同一份程式碼兩次，用 `--detach`。`-f` 可以略過這個檢查，我從來沒需要用過。

## 列出、搬移、鎖定、移除

```bash
git worktree list
# C:/src/app          3f2a9c1 [feat/143-export]
# C:/src/app-hotfix   8d41b07 [hotfix/1.4.1]
# C:/src/app-review   5c0e2aa (detached HEAD)

git worktree list -v              # adds "locked: <reason>" and "prunable: <reason>" lines
git worktree list --porcelain -z  # stable format for scripts, NUL-terminated

git worktree move ../app-review ../review
git worktree lock --reason "on USB drive" E:/app-usb
git worktree unlock E:/app-usb
git worktree remove ../review
git worktree remove --force ../app-spike    # discards uncommitted and untracked files
git worktree prune -n -v                    # show stale entries, delete nothing
git worktree prune
git worktree repair
```

Porcelain 格式每行一個屬性，以空行（用 `-z` 時則是 NUL）結束每筆紀錄：

```text
worktree C:/src/app
HEAD 3f2a9c1d0e...
branch refs/heads/feat/143-export

worktree C:/src/app-review
HEAD 5c0e2aa7b1...
detached

worktree E:/app-usb
HEAD 9b7d3e2f40...
branch refs/heads/main
locked on USB drive
```

每個指令會拒絕做甚麼，以及原因：

- `remove` 會拒絕有修改或未追蹤檔案的 worktree：
  `fatal: '../app-spike' contains modified or untracked files, use --force to delete it`。被忽略的檔案，例如
  `node_modules`，不計算在內；它們會跟資料夾一起被刪除。
- 對於**已鎖定**的 worktree，`remove`、`move` 和 `add` 都會拒絕，除非你給兩次 `--force`。鎖定可以防止 `prune`
  刪除一個只是暫時離線的 worktree（例如放在 USB 手指上的）的管理資料夾。
- `move` 不能搬移 main worktree，也不能搬移包含 submodule 的 worktree。
- Main worktree 完全不能被移除。

`repair` 用於沒有經 `git worktree move` 而被搬走的資料夾：

- Main repository 搬走了：在 main worktree 中執行 `git worktree repair`，並傳入不在 Git 預期位置的 linked worktree
  的新路徑。
- 某個 linked worktree 搬走了：在它裏面執行 `git worktree repair`。
- 兩者都搬走了：在 main worktree 中執行，並以 linked worktree 的新路徑作為參數。

### 相對路徑（Git 2.48 及以後）

預設情況下，`.git` 檔案和管理資料夾儲存的是絕對路徑。如果整個資料夾被搬走，或者 container 把它掛載到另一個路徑，
所有連結都會斷掉。Git 2.48 加入了相對連結：

```bash
git worktree add --relative-paths ../app-x feat/x
git config worktree.useRelativePaths true   # default for new worktrees
```

這會在 repository 中啟用 `extensions.relativeWorktrees`。舊版 Git 會拒絕打開帶有它不認識的 extension 的
repository，所以只有在每個會接觸這個 repository 的工具（IDE、CI image、container）都有 Git 2.48 或以上時才這樣做。
`git worktree repair --relative-paths` 可以轉換現有的連結。

## 我甚麼時候會用 worktree

- **在 feature 做到一半時 review pull request。** `gh pr checkout` 會切換我目前的資料夾。我改為：
  `git fetch origin pull/152/head:pr-152` 再 `git worktree add ../app-pr-152 pr-152`。我做到一半的 feature
  原封不動，連已暫存的改動都在。
- **不用 stash 的 hotfix。** `git worktree add -b hotfix/1.4.2 ../app-hotfix v1.4.1`。修正、push、開 PR，然後
  `git worktree remove`。事後不會有 `git stash pop` 衝突。
- **長時間的測試。** End-to-end 測試在 `../app-e2e` 跑 20 分鐘，我同時在 main worktree 繼續編輯。兩者各有自己的
  build 輸出，不會互相覆蓋。
- **比較行為。** 新舊版本並排同時運行，不用每次切換都重新 build。
- **每個 AI coding agent 一個 worktree。** 見下一節。

## 每個 AI coding agent 一個 worktree

當我同時運行幾個 coding agent 時，每個都有自己的 worktree 和自己的分支。兩個 agent 在同一個資料夾工作，會互相
覆蓋檔案、暫存對方的改動，並對兩者混合的結果跑測試。用 worktree 的話，每個 agent 都看到乾淨的 checkout，而我把
每條分支當作普通的 pull request 來 review。

```bash
git fetch origin
git worktree add -b agent/154-docs ../app-agent-docs origin/main
git worktree add -b agent/155-tests ../app-agent-tests origin/main
```

吃過虧才學到的事：

- **仍然共用的東西：** 分支、tag 和 stash。一個 agent 執行 `git stash`，另一個執行 `git stash pop`，就可能交換了
  工作。一個 agent 刪除或 force push 分支，會影響所有 agent。叫 agent 留在自己的分支上，永遠不要碰
  `git worktree prune`、`git gc` 或其他分支。
- **Port 和服務。** 兩個 agent 同時啟動 `npm run dev`，都想用 port 3000。給每個 worktree 一個獨立的 `.env`，用不同的
  port、資料庫名稱或 container 名稱。
- **依賴套件。** 每個 worktree 都需要自己安裝一次。見
  [依賴套件與 build 輸出](#dependencies-and-build-output)。
- **身份。** 配合每個 worktree 的獨立設定（見下文），每個 agent 的 worktree 可以用自己的 `user.name` 和
  `user.email` commit，在 `git log` 中很容易認出 agent 的 commit。
- **清理。** Agent 會留下 worktree。我每星期執行一次本頁最後的清理步驟。

## 資料夾版面

### 並排的資料夾

Main clone 保持為普通的 clone，worktree 放在它旁邊：

```text
C:/src/
  app/              main worktree, .git directory lives here
  app-hotfix/       linked worktree
  app-review/       linked worktree
```

我大部分 repository 都是這樣用。不用特別設定，每個工具都認得 main clone，而放在 main clone 裏面的 worktree 會被當成
未追蹤的資料夾。

缺點是 main worktree 比較特別：你不能移除或 `move` 它，它的分支也「困」在那裏。

### Bare repository 加上裏面的 worktree

對於我總是同時打開幾條分支的 repository，我會用一個容器資料夾，裏面放一個 bare repository，每條分支都是一個
worktree：

```text
C:/src/app/
  .bare/            bare repository (objects, refs, config)
  .git              file containing "gitdir: ./.bare"
  main/             worktree
  hotfix-1.4.2/     worktree
  agent-docs/       worktree
```

```bash
mkdir app
cd app
git clone --bare https://github.com/contoso/app.git .bare
echo "gitdir: ./.bare" > .git
# clone --bare does not set up remote-tracking branches; add the fetch refspec
git config remote.origin.fetch "+refs/heads/*:refs/remotes/origin/*"
git fetch origin
git worktree add main main
git worktree add -b hotfix/1.4.2 hotfix-1.4.2 origin/main
```

請在 Git Bash 中執行。在 Windows PowerShell 5.1 中，`>` 會寫出 UTF-16，Git 讀不到這個 `.git` 檔案；在那裏請改用
`Set-Content -Path .git -Value 'gitdir: ./.bare' -Encoding ascii`。

之後 `git worktree list` 會把 `.bare` 顯示為 `(bare)`，每個分支資料夾都是平等的。在 `C:/src/app` 本身執行 Git 指令
會作用於 bare repository，用來執行 `git fetch` 和 `git worktree` 指令很方便。

取捨：

| | 並排的資料夾 | Bare repository 容器 |
| --- | --- | --- |
| 設定 | 不用額外設定 | 四條指令，加上 fetch refspec |
| 每條分支地位平等 | 否，main worktree 比較特別 | 是 |
| 同一個專案的所有資料夾集中一處 | 否，會和其他 repository 混在一起 | 是 |
| 工具支援 | 全部正常 | 有些工具假設最上層有 `.git` 目錄 |
| 在編輯器打開上層資料夾 | 不是問題 | 會一次過索引所有 worktree；應改為只打開一個 worktree |

:::warning
在 bare 版面中，`core.bare=true` 放在共用設定裏。如果之後啟用 `extensions.worktreeConfig`，每個 worktree 都會停止
運作，並顯示 `fatal: this operation must be run in a work tree`。請先把這個設定搬到 bare repository 自己的
`config.worktree`，做法見下一節。
:::

## 每個 worktree 的獨立設定

預設情況下，所有 worktree 讀取同一份 `config`。要給某個 worktree 自己的設定，先啟用一次 extension，然後用
`--worktree` 寫入：

```bash
git config extensions.worktreeConfig true

# in the agent worktree only
git config --worktree user.name "Docs Agent"
git config --worktree user.email "docs-agent@contoso.com"

git config --show-origin --show-scope user.email
```

這些值會寫到 `.git/worktrees/<name>/config.worktree`（main worktree 則是 `.git/config.worktree`）。沒有啟用
extension 的話，`git config --worktree` 會失敗並顯示
「--worktree cannot be used with multiple working trees unless the config extension worktreeConfig is
enabled」。

手冊中的規則：

- 舊版 Git 會拒絕帶有這個 extension 的 repository，和相對路徑的注意事項一樣。
- 啟用 extension 之後，`core.bare` 和 `core.worktree` 絕不能留在共用設定中。如果 main repository 是 bare 的，
  要把它搬走：

```bash
git config --unset core.bare
git config --file .bare/config.worktree core.bare true
```

- `git sparse-checkout set` 會自動啟用這個 extension，並把 `core.sparseCheckout` 存為每個 worktree 的設定。
  從 sparse worktree 新增的 worktree 會以相同的 sparse pattern 開始。

## 依賴套件與 build 輸出 {#dependencies-and-build-output}

未追蹤和被忽略的檔案屬於單一 worktree。新的 worktree 沒有 `node_modules`、沒有 `.env`、沒有 `bin/` 或 `obj/`、
沒有 `.venv`。這大致上是好事：每條分支都按自己的 lockfile build，兩個 build 永遠不會寫入同一個資料夾。代價是磁碟
空間和安裝時間。

我的做法，按優先次序：

1. **讓套件管理工具共用檔案。** pnpm 在每個磁碟保留一個 content-addressable store，並把檔案以 hard link（或
   reflink）連結到每個 `node_modules`，所以第二個 worktree 只多用很少空間。這只在 store 和 worktree 位於同一個磁碟
   時有效；跨磁碟的話 pnpm 會複製檔案。npm 和 NuGet 的 cache 可以免去下載，但仍然會把檔案複製到每個 worktree。
2. **每個 worktree 各自安裝，接受這個代價。** 對大部分 repository 來說，重新跑一次 `npm ci` 比除錯一個共用資料夾
   便宜。
3. **用連結共用資料夾，只限唯讀資料。** 沒有分支會修改的大型測試 fixture 或 model cache 是合適的對象。

在 Windows 上，directory junction 不需要管理員權限，也不需要 Developer Mode，這點和 symlink 不同（見
[Git on Windows](/docs/git/git-on-windows)）：

```powershell
New-Item -ItemType Junction -Path C:\src\app-review\fixtures -Target C:\src\app\fixtures
cmd /c rmdir C:\src\app-review\fixtures   # removes the link only
```

為甚麼我不用這個方法共用 `node_modules`：

- 兩條分支有不同的 lockfile，就需要不同的套件。一個共用資料夾最多只對其中一條是正確的。
- Node.js 預設會把 symlink 和 junction 解析為真實路徑，所以共用資料夾內的套件會從 main worktree 解析它們自己的
  import，而不是從你正在運行的 worktree。
- 刪除 worktree，或者 script 執行 `rm -rf node_modules`，都可能跟隨連結並清空目標。在 Windows PowerShell 5.1 中，
  有報告指對 junction 執行 `Remove-Item -Recurse` 會刪除目標的內容（未在現行版本驗證）。`cmd /c rmdir` 只會移除
  連結本身。
- Native module、file watcher 和 TypeScript 可能會看到同一個檔案有兩個路徑，報告重複的型別或過時的結果。

## 陷阱

- **手動刪除 worktree 資料夾。** 管理資料夾會留下來，Git 仍然以為那條分支正在使用中。`git worktree list -v` 會顯示
  `prunable: gitdir file points to non-existent location`。再次新增同一個路徑會失敗，並顯示
  `is a missing but already registered worktree`。用 `git worktree prune` 修正。Git 也會在 `git gc` 期間，於
  `gc.worktreePruneExpire`（預設三個月）之後自行清理過時紀錄。
- **Submodule。** 手冊仍然寫明「NOT recommended」對 superproject 做多個 checkout，因為 submodule 的支援並不完整。
  每個 worktree 都需要自己執行 `git submodule update --init`，`move` 會拒絕，`remove` 需要 `--force`。在有 submodule
  的 repository 中，我寧願用第二個 clone。
- **Hooks 是共用的。** Hooks 放在共用的 `.git/hooks`，所以修改一個 hook 會影響每個 worktree。Git 會在觸發 hook 的
  worktree 根目錄執行 hook，所以像 `.husky` 這種相對的 `core.hooksPath` 會在每個 worktree 內解析，執行該分支版本的
  script。寫死了 repository 絕對路徑的 hook 會出錯；請改用 `git rev-parse --show-toplevel`。
- **IDE 混淆。** 每個 worktree 用獨立的視窗打開。在包含幾個 worktree 的上層資料夾打開編輯器，它會索引和監察全部
  worktree，搜尋結果會混雜不同分支。有些 Git 整合會在同一個面板顯示所有 worktree 的改動；捨棄任何改動之前，先確認
  那個 diff 屬於哪個資料夾。
- **Windows 上的長路徑。** Worktree 資料夾會增加路徑長度。保持名稱簡短（用 `C:\src\app-hf` 而不是
  `C:\Users\alice\source\repos\app-hotfix-1.4.2`），並設定 `core.longpaths`，詳見
  [Git on Windows](/docs/git/git-on-windows)。
- **「Dubious ownership」。** Git 會檢查每個 worktree 資料夾的擁有者。如果某個 worktree 是在以管理員身份運行的
  terminal 或由另一個帳戶建立的，即使 main clone 正常，那個資料夾也會出現 `safe.directory` 錯誤。修正擁有者，或者
  只信任那個路徑；詳情見 [Git on Windows](/docs/git/git-on-windows)。
- **`git clean` 與 stash。** `git clean -fdx` 只清理目前的 worktree。`git stash` 是共用的，所以在一個 worktree 建立的
  stash 會在每個地方的 `git stash list` 出現。

## 分支合併後的清理

Pull request 合併之後：

```bash
git fetch --prune origin
git worktree list
git worktree remove ../app-feat-150
git branch -d feat/150-csv        # use -D after a squash merge: Git cannot see it as merged
git worktree prune
```

用 squash merge 的話，`git branch -d` 會拒絕，因為分支上的 commit 不在 `main` 裏面。確認 pull request 已經合併，
然後用 `-D`。Upstream 已被刪除的分支，在 `git branch -vv` 中會顯示 `[gone]`：

```bash
git branch -vv | grep ': gone]'
```

先移除 worktree，再刪除分支。當某個 worktree 仍然 checkout 着那條分支時，`git branch -d` 會以前面提到的
「used by worktree」錯誤拒絕。

## 參考資料

- [git-worktree documentation](https://git-scm.com/docs/git-worktree)
- [gitrepository-layout documentation](https://git-scm.com/docs/gitrepository-layout)
- [git-config documentation](https://git-scm.com/docs/git-config)
- [git-sparse-checkout documentation](https://git-scm.com/docs/git-sparse-checkout)
- [Git 2.42 release notes](https://github.com/git/git/blob/master/Documentation/RelNotes/2.42.0.adoc)
- [Git 2.48 release notes](https://github.com/git/git/blob/master/Documentation/RelNotes/2.48.0.adoc)
