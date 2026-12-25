---
sidebar_position: 1
description: "Git 實際上如何儲存歷史：快照、物件模型、雜湊、refs 與 HEAD、三個區域、設定層級、忽略檔案和 packfile，以及檢查每一項的指令。"
author: ShigureDD
tags:
  - Git
  - Tooling
  - Developer Productivity
keywords:
  - git object model
  - git blob tree commit
  - git sha-256
  - git detached head
  - git index staging area
  - git config show-origin
  - git init.defaultBranch
  - gitignore vs info exclude
last_update:
  date: 2026/12/25 GMT+8
  author: ShigureDD
---

# Git 基礎

只要知道 Git 實際上儲存了甚麼，大部分關於 Git 的困惑就會消失。它是一個細小的物件鍵值儲存庫，加上幾個指向其中的具名指標。每個指令不是加入物件，就是移動指標。當某些東西「壞掉」時，你幾乎總是只差一次指標移動就能修好。

## 是快照，不是差異

每個 commit 儲存的是整個專案樹的完整快照，而不是一份變更清單。Git 不會複製沒有改動的檔案：如果某個檔案與上一個 commit 相同，新的 tree 只會再次指向同一個已儲存的物件。差異是在你執行 `git diff` 或 `git log -p` 時才即時計算出來的。

這在實務上為何重要：

- 切換分支和簽出舊 commit 很快，因為 Git 讀取的是一個 tree，而不是一串 patch。
- 重新命名不會被記錄。Git 事後透過比較內容來偵測，所以在同一個 commit 裏重新命名再大幅修改，可能會顯示成「刪除 + 新增」。先在一個 commit 重新命名，下一個 commit 再修改。
- 建立分支的成本很低。一個分支只是一個細小的檔案（或一筆 reftable 記錄），而不是一份副本。

## 物件模型

Git 有四種物件類型。每個物件都以其內容的雜湊值儲存。

| 物件 | 內容 | 由誰建立 |
| --- | --- | --- |
| blob | 原始檔案內容。沒有檔名，沒有權限。 | `git add` |
| tree | 資料夾清單：名稱、模式，以及 blob 和子 tree 的雜湊值 | `git commit`（從 index 建立） |
| commit | 一個根 tree、零個或多個 parent、author、committer、訊息 | `git commit`、`git merge` |
| annotated tag | 指向另一個物件的指標，加上 tagger、日期、訊息和可選的簽署 | `git tag -a` |

輕量 tag（不加 `-a` 的 `git tag v1.0`）不是物件，只是一個 ref。發佈版本請用 annotated tag，因為它會記錄誰打的 tag、何時、為何，而且可以簽署。

```mermaid
flowchart LR
  C2["commit B (HEAD of main)"] -->|parent| C1["commit A"]
  C2 --> T2["tree (root)"]
  C1 --> T1["tree (root)"]
  T2 --> R["blob: README.md"]
  T2 --> S["tree: src/"]
  S --> AP["blob: app.ts (new version)"]
  T1 --> R
  T1 --> S1["tree: src/"]
  S1 --> AO["blob: app.ts (old version)"]
  TAG["annotated tag v1.0"] --> C1
```

在這個例子中，commit A 與 commit B 之間只有 `app.ts` 改變了。兩個根 tree 都指向同一個 `README.md` blob。快照能保持細小，就是靠這種共用。

## 內容定址與雜湊函數

物件的名稱是其類型、大小和內容的雜湊值。內容相同，名稱就相同，在每部機器上都一樣。這帶來：

- **完整性。** commit 的雜湊涵蓋它的 tree（tree 又涵蓋每個 blob），也涵蓋它的 parent（parent 又涵蓋所有更早的歷史）。任何地方改動一個 byte，其上的所有雜湊都會改變。
- **去重複。** 同一個檔案出現在一千個 commit 中也只儲存一次。
- **比較成本低。** 兩個雜湊相同的 tree 必定完全相同；Git 不需要查看內部。

大部分儲存庫仍然使用 **SHA-1**（40 個十六進位字元）。自 Git 2.29 起，Git 已支援 **SHA-256** 儲存庫（64 個十六進位字元），以 `git init --object-format=sha256` 建立。Git 2.42 移除了措辭強烈的「實驗性」警告，因為項目不再計劃對該格式作破壞性改動。仍然有兩個限制：

- **尚未能互通。** SHA-256 儲存庫不能從 SHA-1 儲存庫 fetch，也不能 push 到 SHA-1 儲存庫。SHA-1/SHA-256 互通的工作在 Git 2.45 開始，至今仍未完成：Git 2.52 的發佈說明指出，`compatObjectFormat` 擴充功能除了用於開發該功能本身之外，暫時不能用於任何用途。
- **託管服務支援。** 你的 Git 伺服器、CI 系統和工具都必須理解 SHA-256。我未能從官方文件確認目前哪些主要託管服務接受 SHA-256 儲存庫，所以選用前請先確認你所用的服務。

截至 2026 年 12 月，最新的 Git 版本是 **2.98.0**（於 2026-12-21 打 tag）。其發佈說明稱它為 Git 3.0 之前的倒數第三個版本，所以 **Git 3.0 尚未推出**。Git 項目的 `BreakingChanges` 文件列出了 3.0 對新建立的儲存庫會改變甚麼：預設雜湊改為 SHA-256、預設 ref 儲存格式改為 `reftable`、預設分支名稱改為 `main`。現有儲存庫不會被轉換。

:::note
即使使用 SHA-1，Git 用的也是強化版 SHA-1 實作，能偵測已知的碰撞攻擊（SHAttered）。轉用 SHA-256 是為了長遠的安全，而不是緊急情況。
:::

## Refs、HEAD 與 detached HEAD

**ref** 是一個指向物件（通常是 commit）的名稱：

- `refs/heads/main` 是本地分支 `main`。
- `refs/remotes/origin/main` 是你最後一次得知的 `origin` 上 `main` 的副本。它只會在 `git fetch` 或 `git pull` 時移動。
- `refs/tags/v1.0` 是一個 tag。

**HEAD** 是代表「我現在在哪裏」的 ref。通常它是一個指向分支的符號 ref（`ref: refs/heads/main`）。當你 commit 時，Git 會寫入 commit，然後移動 HEAD 所指向的分支。HEAD 本身不變。

**Detached HEAD** 表示 HEAD 直接指向一個 commit，而不是一個分支。你會在 `git switch --detach v1.0`、`git checkout <commit>`，或者 rebase 和 bisect 進行期間遇到它。你可以四處查看，甚至 commit。風險在於：這些 commit 不屬於任何分支，一旦你切換離開，就只有 reflog 記得它們。

```bash
# Detached on purpose to test an old release
git switch --detach v1.0

# Decided to keep the work? Give it a branch before you leave
git switch -c hotfix/login-timeout
```

如果你已經離開了，請參閱[復原與救回](/docs/git/undo-and-recovery#recover-lost-commits-with-the-reflog)。

:::tip
不要直接讀取或編輯 `.git/refs` 底下的檔案。Refs 可能存放在 `.git/packed-refs` 中，而在使用 `reftable` 格式的儲存庫裏，根本沒有每個分支各自的檔案。請改用 `git rev-parse`、`git for-each-ref` 和 `git update-ref`；它們適用於所有後端。
:::

## 三個區域

| 區域 | 別稱 | 是甚麼 |
| --- | --- | --- |
| Working tree | 工作目錄 | 你在磁碟上編輯的普通檔案 |
| Index | 暫存區、cache | 一個二進位檔案（`.git/index`），列出下一個 commit 將包含的確切 blob |
| Repository | 物件資料庫、`.git` | 所有已 commit 的物件和 refs |

流程是：在 working tree 中編輯，`git add` 把內容複製到物件儲存並記錄在 index 中，`git commit` 把 index 轉成 tree 並寫入 commit。

重點是：**index 是一個完整快照，不是一份變更清單。** `git diff` 比較的是 working tree 與 index。`git diff --staged` 比較的是 index 與 HEAD。如果你在 `git add` 之後再編輯檔案，commit 得到的是已暫存的版本，而不是磁碟上的版本。發生這種情況時，`git status` 會在兩個區段都顯示該檔案。

## 檢查內部結構

三個指令幾乎能回答所有「Git 實際上有甚麼」的問題。

```bash
# What is this object? (-t type, -s size, -p pretty-print)
git cat-file -t HEAD
git cat-file -p HEAD
git cat-file -p 'HEAD^{tree}'
git cat-file -p HEAD:README.md

# Turn any name into a full hash
git rev-parse HEAD
git rev-parse --abbrev-ref HEAD      # current branch name, or "HEAD" if detached
git rev-parse --show-toplevel        # repository root
git rev-parse --show-object-format   # sha1 or sha256

# What is in the index right now?
git ls-files -s
```

輸出範例（雜湊已縮短）：

```text
$ git cat-file -p HEAD
tree 8c3c7fb...
parent 3d1e0f5...
author alice <alice@example.com> 1798160400 +0800
committer alice <alice@example.com> 1798160400 +0800

Add login timeout

$ git ls-files -s
100644 a1b2c3d... 0	README.md
100644 9f8e7d6... 0	src/app.ts
```

在 `git ls-files -s` 中，第三欄是 **stage 編號**。正常情況下是 `0`。在合併衝突期間，同一個路徑會以 stage `1`（共同祖先）、`2`（ours）和 `3`（theirs）出現。Git 就是這樣在你解決衝突時記住全部三個版本；請參閱[分支、合併與 Rebase](/docs/git/branching-merging-rebasing)。

## 設定層級

Git 會從幾個檔案讀取設定。較後的層級會覆蓋較前的層級。

| 層級 | 旗標 | 常見檔案 | 用途 |
| --- | --- | --- | --- |
| System | `--system` | `/etc/gitconfig`，或 Windows 上的 Git 安裝資料夾 | 由管理員或安裝程式設定的整部機器預設值 |
| Global | `--global` | `~/.gitconfig` 或 `~/.config/git/config` | 你的身份和個人偏好 |
| Local | `--local` | `.git/config` | Remote、分支追蹤、儲存庫專屬設定 |
| Worktree | `--worktree` | `.git/config.worktree` | 單一 linked worktree 的設定；需要 `extensions.worktreeConfig` |
| Command line | `-c key=value` | 無 | 一次性覆蓋 |

當某個設定的行為不如預期時，問 Git 它從哪裏來：

```bash
git config --list --show-origin --show-scope
git config --show-origin --get user.email
```

這是找出被遺忘的 system 層級 `core.autocrlf`，或儲存庫 `.git/config` 裏過時的 `user.email` 最快的方法。Windows 專屬設定請參閱 [Windows 上的 Git](/docs/git/git-on-windows)。

### 身份

```bash
git config --global user.name "alice"
git config --global user.email "alice@example.com"

# Refuse to commit until an email is configured, instead of guessing one from the host name
git config --global user.useConfigOnly true
```

如果你在同一部機器上做工作和個人項目，可以用 `includeIf` 為每個資料夾設定不同身份，這樣就永遠不會用個人電郵 push 工作 commit：

```ini
# ~/.gitconfig
[user]
    name = alice
    email = alice@example.com
[includeIf "gitdir:~/work/"]
    path = ~/.gitconfig-work
```

```ini
# ~/.gitconfig-work
[user]
    email = alice@contoso.com
```

`gitdir:~/work/` 結尾的 `/` 很重要：它令該模式匹配這個資料夾下的所有儲存庫。

### 預設分支名稱

在目前的 Git 2.x 版本中，除非你設定了 `init.defaultBranch`，否則 `git init` 仍然把第一個分支命名為 `master`，並顯示相關提示。設定一次，令新的本地儲存庫與你的託管服務所建立的一致：

```bash
git config --global init.defaultBranch main
```

Git 3.0 計劃把 `main` 設為預設，但在它推出之前，這個設定是唯一可靠的方法。

## 忽略檔案

有三個地方可以列出忽略模式。按規則是給誰用的來選擇。

| 檔案 | 與團隊共用？ | 用途 |
| --- | --- | --- |
| `.gitignore`（已 commit） | 是 | 建置輸出、相依套件、每個 clone 都會產生的檔案 |
| `.git/info/exclude` | 否，只限這個 clone | 你在某個儲存庫中自己的臨時檔案 |
| `core.excludesFile`（預設 `~/.config/git/ignore`） | 否，你所有的儲存庫 | 編輯器和作業系統檔案：`.idea/`、`.vscode/`、`.DS_Store`、`Thumbs.db` |

不要把個人編輯器的雜物放進項目的 `.gitignore`。否則它會為每個曾經有人用過的 IDE 多加一行。

注意事項：

- 忽略規則只適用於**未追蹤**的檔案。如果檔案已經 commit 了，把它加入 `.gitignore` 不會有任何作用。用 `git rm --cached path` 停止追蹤，然後 commit。
- 要找出是哪條規則忽略了某個檔案，執行 `git check-ignore -v path/to/file`。它會印出匹配模式所在的檔案和行號。
- 永遠不要依賴 `.gitignore` 保護密鑰。一次 `git add -f` 或一個改了名的檔案就能繞過它。密鑰被 commit 後應該怎樣做，請參閱[復原與救回](/docs/git/undo-and-recovery#remove-a-leaked-secret-from-history)。

```bash
git check-ignore -v dist/app.js
git rm --cached .env
```

## Packfile、gc 與 maintenance

新物件首先會以**鬆散物件**寫入：每個物件一個壓縮檔案，位於 `.git/objects/ab/cdef...`。這樣簡單但浪費空間。Git 會不時把它們打包成 **packfile**（`.git/objects/pack/*.pack`，連同 `.idx` 索引）。在 pack 內，相似的物件會以彼此之間的差異（delta）儲存，所以 Git 在這裏確實儲存了差異，但純粹是儲存上的最佳化。上面的物件模型不會改變。

```bash
git count-objects -vH    # loose objects, packs, total size
git gc                   # pack objects, prune old unreachable ones, pack refs
git maintenance start    # register this repository for scheduled background maintenance
```

我的建議：

- 你很少需要手動執行 `git gc`。很多指令在完成後已經會執行 `git maintenance run --auto`。
- 對於你每天都在用的大型儲存庫，執行一次 `git maintenance start`。它會透過作業系統的排程器安排每小時、每日和每週的工作（例如預先 fetch、更新 commit-graph 和重新打包），令前台指令保持快速。
- `git gc` 只會刪除比 `gc.pruneExpire`（預設兩星期）更舊的不可達物件，而 reflog 記錄會令 commit 保持可達更長時間。這個安全窗口正是復原之所以可行的原因。當你正在嘗試救回某些東西時，不要執行 `git gc --prune=now` 或 `git reflog expire --expire=now`。

## 延伸閱讀

- [分支、合併與 Rebase](/docs/git/branching-merging-rebasing)
- [復原與救回](/docs/git/undo-and-recovery)
- [團隊工作流程](/docs/git/team-workflows)
- [進階工具](/docs/git/power-tools)
- [Windows 上的 Git](/docs/git/git-on-windows)

## 參考資料

- [Git Internals - Git Objects (Pro Git)](https://git-scm.com/book/en/v2/Git-Internals-Git-Objects)
- [Git Internals - Git References (Pro Git)](https://git-scm.com/book/en/v2/Git-Internals-Git-References)
- [Git Internals - Packfiles (Pro Git)](https://git-scm.com/book/en/v2/Git-Internals-Packfiles)
- [git-cat-file](https://git-scm.com/docs/git-cat-file)
- [git-rev-parse](https://git-scm.com/docs/git-rev-parse)
- [git-ls-files](https://git-scm.com/docs/git-ls-files)
- [git-config](https://git-scm.com/docs/git-config)
- [git-init](https://git-scm.com/docs/git-init)
- [gitignore](https://git-scm.com/docs/gitignore)
- [git-maintenance](https://git-scm.com/docs/git-maintenance)
- [git-gc](https://git-scm.com/docs/git-gc)
- [hash-function-transition](https://git-scm.com/docs/hash-function-transition)
- [Upcoming breaking changes (BreakingChanges)](https://git-scm.com/docs/BreakingChanges)
- [Git 2.98 release notes](https://github.com/git/git/blob/master/Documentation/RelNotes/2.98.0.adoc)
- [Git 2.42 release notes](https://github.com/git/git/blob/master/Documentation/RelNotes/2.42.0.adoc)
- [Git 2.52 release notes](https://github.com/git/git/blob/master/Documentation/RelNotes/2.52.0.adoc)
