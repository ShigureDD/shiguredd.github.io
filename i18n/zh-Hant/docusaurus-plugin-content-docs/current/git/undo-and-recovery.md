---
sidebar_position: 3
description: "Git 復原實用指南：restore、amend、reset soft/mixed/hard、revert（包括 merge commit）、用 reflog 救回、stash、fsck、安全地使用 git clean，以及從歷史中移除外洩的密鑰。"
author: ShigureDD
tags:
  - Git
  - Security
  - Tooling
keywords:
  - git undo last commit
  - git reset soft mixed hard
  - git revert merge commit
  - git reflog recover deleted branch
  - git stash apply vs pop
  - git fsck lost-found
  - git clean dry run
  - git filter-repo remove secret
last_update:
  date: 2026/12/25 GMT+8
  author: ShigureDD
---

# 復原與救回

Git 幾乎不會遺失已 commit 的工作。一旦內容被 commit，甚至只是被暫存，它就以物件的形式存在，而 reflog
會在數星期內記住你的分支曾經指向哪裏。真正的危險，是少數會動到**未 commit** 檔案的指令，以及改寫其他人
已經拿到的歷史。

開始之前的兩條規則：

1. **執行有風險的指令前，先建一個安全分支。** `git branch backup/before-reset` 沒有任何成本。
2. **它是否已被 push，而且已被其他人 pull？** 如果是，優先使用新增 commit 的指令（`git revert`），
   而不是改寫歷史的指令（`reset`、`rebase`、`--amend`）。

## 我想復原……

| 情況 | 指令 | 對已 push 的 commit 安全嗎？ |
| --- | --- | --- |
| 未暫存的檔案修改 | `git restore path` | 安全（只影響本機），但修改會永久消失 |
| 誤暫存的檔案 | `git restore --staged path` | 安全 |
| 上一個 commit 的訊息或內容 | `git commit --amend` | 不安全，會改寫 commit |
| 上一個 commit，保留修改為已暫存 | `git reset --soft HEAD~1` | 不安全 |
| 上一個 commit，保留修改為未暫存 | `git reset HEAD~1` | 不安全 |
| 上一個 commit 及其所有修改 | `git reset --hard HEAD~1` | 不安全，還會刪除未 commit 的工作 |
| 已在共用分支上的 commit | `git revert <commit>` | 安全，會新增一個 commit |
| 已在共用分支上的 merge | `git revert -m 1 <merge-commit>` | 安全 |
| 剛剛做的 reset、rebase 或 amend | `git reset --hard ORIG_HEAD` 或使用 reflog | 本機修復 |
| 我刪除了的分支 | `git branch <name> <hash-from-reflog>` | 本機修復 |
| 進行中的工作，讓我可以切換工作 | `git stash push -u -m "message"` | 不涉及歷史 |
| 堆滿工作目錄的未追蹤檔案 | `git clean -n`，然後 `git clean -f` | 檔案會永久刪除 |
| 我 commit 了的密鑰 | 先輪換密鑰，再用 `git filter-repo` | 會改寫歷史；見下文 |

## 用 restore 丟棄修改和取消暫存

```bash
# Throw away unstaged edits in one file (cannot be undone)
git restore src/app.ts

# Unstage, keep the edits in the working tree
git restore --staged src/app.ts

# Both at once: back to the committed version
git restore --staged --worktree src/app.ts

# Bring back a file as it was two commits ago
git restore --source=HEAD~2 src/app.ts
```

`git restore path` 是少數會銷毀 Git 從未見過的資料的指令之一。如果不肯定，改為執行
`git stash push -- path`；之後可以再丟棄那個 stash。

## 用 --amend 修正上一個 commit

```bash
# Forgot a file
git add src/forgotten.ts
git commit --amend --no-edit

# Fix only the message
git commit --amend -m "Add login timeout"

# Committed with the wrong identity: fix user.email first, then
git commit --amend --reset-author --no-edit
```

`--amend` 不會編輯舊 commit。它會建立一個新 commit，並把分支移過去。如果舊 commit 已經 push，你現在
就需要 force push，注意事項和 rebase 相同（見 [分支、合併與 Rebase](/docs/git/branching-merging-rebasing)）。
較舊的 commit 則用 `git commit --fixup` 配合互動式 rebase。

## reset：soft、mixed、hard

`git reset <commit>` 會把目前的分支移到 `<commit>`。模式決定它還會動到甚麼。

| 模式 | 移動分支（及 HEAD） | 重設 index | 重設工作目錄 | 你的修改最後會 |
| --- | --- | --- | --- | --- |
| `--soft` | 是 | 否 | 否 | 處於已暫存狀態，可以再次 commit |
| `--mixed`（預設） | 是 | 是 | 否 | 成為檔案中未暫存的修改 |
| `--hard` | 是 | 是 | 是 | 從檔案中消失；舊 commit 仍在 reflog |
| `--keep` | 是 | 是 | 只限兩個 commit 之間有差異的檔案 | 如果會覆蓋你的本機修改就中止 |

```mermaid
flowchart LR
  R["git reset target"] --> S["--soft: move branch"]
  S --> M["--mixed: also reset index"]
  M --> H["--hard: also reset working tree"]
```

常見用途：

```bash
# Squash the last 3 commits into one
git reset --soft HEAD~3
git commit -m "Add login timeout"

# Split the last commit into smaller ones
git reset HEAD~1
git add -p
git commit

# Make my branch match the remote exactly (discards local commits and edits)
git fetch origin
git branch backup/before-reset
git reset --hard origin/main
```

:::danger
`git reset --hard` 會刪除已追蹤檔案中未 commit 的修改，而且無法挽回。已 commit 的工作可以透過 reflog
救回；未 commit 的修改則不能。先執行 `git status`，如果你只想移動分支，優先使用 `git reset --keep`。
:::

## revert：不改寫歷史的復原

`git revert <commit>` 會建立一個新 commit，套用 `<commit>` 的反向修改。歷史不會被改寫，所以它是處理
已在共用分支上的內容的正確工具。

```bash
git revert 9a0b1c2
git revert --no-edit 1a2b3c4..9a0b1c2   # several commits, one revert commit each
git revert --no-commit 1a2b3c4..9a0b1c2 # stage all reverts, then make one commit
git commit -m "Revert login timeout feature"
```

### Revert 一個 merge commit

Merge commit 有兩個 parent，所以 Git 需要知道保留哪一邊。`-m 1` 代表「保留第一個 parent」，即你合併
進去的分支（通常是 `main`），並撤銷被合併分支帶進來的內容。

```bash
git log --oneline --merges -5
git revert -m 1 4e5f6a7
```

陷阱：revert 一個 merge 之後，Git 仍然認為那個分支已被合併。如果你修正了分支再合併一次，只有**新的**
commit 會進來；被 revert 的部分仍然維持被 revert。解決方法是先 revert 那個 revert，再合併新的工作。
Git 專案的 "revert a faulty merge" how-to 有詳細說明。

## 用 reflog 救回遺失的 commit {#recover-lost-commits-with-the-reflog}

每當 HEAD 或某個分支移動（commit、reset、rebase、checkout、merge、amend），Git 都會在 **reflog** 加入
一筆記錄。它只存在於你的 clone 裏，永遠不會被 push 或 fetch。

```bash
git reflog                       # HEAD's history
git reflog show feature/login    # one branch's history
git log -g --oneline             # the same, in log format
```

```text
9a0b1c2 HEAD@{0}: reset: moving to HEAD~3
f3e2d1c HEAD@{1}: commit: Add password rules
b4a5c6d HEAD@{2}: commit: Add login form
```

要取回 commit，把分支指向出錯之前的那筆記錄：

```bash
# Look before you jump
git show f3e2d1c
git log --oneline f3e2d1c -5

# Restore the branch
git reset --hard f3e2d1c
# Or keep the current state and put the old one on a new branch
git branch rescue/login f3e2d1c
```

`ORIG_HEAD` 是一個捷徑：reset、rebase 和 merge 會把之前的分支末端存放在那裏，所以
`git reset --hard ORIG_HEAD` 可以復原最近一次這類操作（前提是你之後沒有再執行另一次）。

### 救回已刪除的分支

刪除分支時，它自己的 reflog 也會一併刪除。仍有兩個地方保存着 hash：

- 刪除指令的輸出：`Deleted branch feature/login (was f3e2d1c).`
- HEAD 的 reflog，如果你曾經 checkout 過那個分支：找 `checkout: moving from feature/login`，或你在
  那個分支上最後一次 commit。

```bash
git reflog | grep "feature/login"
git branch feature/login f3e2d1c
```

```powershell
git reflog | Select-String "feature/login"
git branch feature/login f3e2d1c
```

### reflog 會保留多久

預設情況下，仍可到達的 commit 的 reflog 記錄在 90 日後過期（`gc.reflogExpire`），不可到達的 commit
的記錄則在 30 日後過期（`gc.reflogExpireUnreachable`）。之後 `git gc` 就可以清除那些物件。實際上你有
數星期而不是數分鐘的時間，但救回期間不要執行 `git gc --prune=now`。

## Stash：把工作暫時放一邊

```bash
git stash push -m "login: half-done validation"   # tracked changes only
git stash push -u -m "login: with new files"      # include untracked files
git stash push --staged -m "only what is staged"  # Git 2.35+
git stash push -- src/app.ts                      # only some paths

git stash list
git stash show -p stash@{1}
```

`apply` 對比 `pop`：

- `git stash apply stash@{1}` 會套用修改並**保留** stash。當你不肯定能否順利套用，或想把它套用到多個
  分支時使用。
- `git stash pop` 會套用然後丟棄 stash。如果套用時有衝突，stash **不會**被丟棄；解決衝突後，自己執行
  `git stash drop`。
- 加上 `--index` 可同時還原已暫存的內容。

如果分支已經前進太多，令 stash 產生衝突，就從你 stash 時的 commit 建立一個分支：

```bash
git stash branch login-validation stash@{0}
```

陷阱：不加 `-u` 的 `git stash` 會留下新檔案，它們會跟着你到下一個分支。Stash 只存在於本機，而且很容易
被遺忘；明天還需要的東西，應該放在某個分支上的 WIP commit。

## 用 fsck 找出懸空物件

被丟棄的 stash，或從未在任何分支上的 commit，不會出現在 reflog。它仍然以不可到達物件的形式存在，直到
被清除為止。

```bash
# List unreachable commits (a dropped stash shows up here)
git fsck --no-reflogs --unreachable | grep commit

# Or write every dangling object to .git/lost-found/ for inspection
git fsck --lost-found
git show 7c8d9e0
git branch rescue/stash 7c8d9e0
```

懸空的 blob 也有用：如果你對一個檔案執行過 `git add`，之後用 `git restore` 或 `reset --hard` 弄丟了
修改，已暫存的內容可能仍然是一個懸空 blob。`git cat-file -p <blob-hash>` 可以把它印出來。為何單是
暫存就已經保存了內容，見 [Git 基礎](/docs/git/git-fundamentals)。

## 用 clean 安全地刪除未追蹤檔案

`git clean` 會刪除 Git 沒有追蹤的檔案。它們從未進入 Git，所以沒有任何方法可以救回。

```bash
git clean -n          # dry run: what would be deleted
git clean -nd         # include untracked directories
git clean -f          # delete untracked files
git clean -fd         # files and directories
git clean -fdx        # also ignored files (build output, .env, node_modules)
git clean -i          # interactive menu
```

一定要先執行 `-n`。使用 `-x` 時要特別小心：它會刪除被忽略的檔案，例如本機的 `.env` 檔案和編輯器設定，
而這些正正是在其他地方都不存在的檔案。

## 從歷史中移除外洩的密鑰 {#remove-a-leaked-secret-from-history}

如果密碼、API key 或 token 被 commit 並 push 了，就當它已經外洩。自動掃描器會監察公開的 repository，
而每個 clone、fork 和 CI cache 都有一份副本。

**步驟 1：輪換密鑰。** 在動 Git 之前，先撤銷它並發出新的密鑰。這是唯一真正消除風險的步驟。如果
repository 是私有的，而且團隊以外沒有人能讀取，單是輪換可能已經足夠，可以略過改寫歷史。

**步驟 2：從目前的程式碼中移除。** 把值搬到密鑰儲存庫或環境變數，並把檔案加入 `.gitignore`。然後 commit。

**步驟 3：用 git filter-repo 改寫歷史。** `git filter-repo` 是 Git 專案推薦用來取代 `git filter-branch`
的工具。GitHub 的指南要求 2.47 或以上版本，才能使用 `--sensitive-data-removal` 旗標。

```bash
# Work in a fresh clone
git clone https://github.com/contoso/webapp.git
cd webapp

# Remove a whole file from every commit (use its full path; repeat --path for old paths it had)
git filter-repo --sensitive-data-removal --invert-paths --path config/secrets.json

# Or replace the secret text everywhere, keeping the files
# replacements.txt holds one line per value, for example:  OLD-TOKEN-VALUE==>REMOVED
git filter-repo --sensitive-data-removal --replace-text ../replacements.txt
```

把 `replacements.txt` 放在 repository 以外，完成後刪除它。

**步驟 4：Force push 每個分支和 tag。**

```bash
git push --force --mirror origin
```

阻擋 force push 的分支保護需要為這次 push 放寬。在 GitHub 上，`refs/pull/` 下的 ref 是唯讀的，push 會
失敗；GitHub 的指南說明了如何處理受影響的 pull request。

**步驟 5：清理你無法控制的副本。**

- 每位隊友都必須重新 clone，或按照清理步驟操作。只要有一個舊 clone 執行 `git pull` 再 `git push`，
  密鑰就會回來。
- **Fork 會保留舊 commit。** 你必須要求 fork 的擁有者清理或刪除它們。
- **快取的檢視和 pull request ref** 仍可透過 hash 顯示舊 commit。在 GitHub 上，只有 GitHub Support
  能清除這些，而且只限輪換無法減輕風險的情況。
- CI cache、build artifact、mirror 和備份也可能保存着舊歷史。

**步驟 6：防止下一次。** 開啟 **secret scanning**（對已在 repository 中的密鑰發出警示）和
**push protection**（在含有可識別密鑰的 push 進入之前把它擋下）。另外加上本機的 pre-commit 掃描器，
讓密鑰永遠不會離開你的電腦。[團隊工作流程](/docs/git/team-workflows) 講解 hook 和 repository 設定，
[進階工具](/docs/git/power-tools) 講解其他改寫歷史的工具。

:::warning
改寫歷史會改變外洩之後每一個 commit 的 hash。進行中的 pull request 會出問題，已簽署的 commit 會失去
簽署，任何釘選了 commit hash 的地方都會對不上。輪換既快又確定；改寫歷史既慢又永遠不完整。一定要輪換密鑰。
:::

## 參考資料

- [Undoing Things (Pro Git)](https://git-scm.com/book/en/v2/Git-Basics-Undoing-Things)
- [Reset Demystified (Pro Git)](https://git-scm.com/book/en/v2/Git-Tools-Reset-Demystified)
- [git-restore](https://git-scm.com/docs/git-restore)
- [git-commit](https://git-scm.com/docs/git-commit)
- [git-reset](https://git-scm.com/docs/git-reset)
- [git-revert](https://git-scm.com/docs/git-revert)
- [How to revert a faulty merge](https://git-scm.com/docs/howto/revert-a-faulty-merge)
- [git-reflog](https://git-scm.com/docs/git-reflog)
- [git-stash](https://git-scm.com/docs/git-stash)
- [git-fsck](https://git-scm.com/docs/git-fsck)
- [git-clean](https://git-scm.com/docs/git-clean)
- [git-gc](https://git-scm.com/docs/git-gc)
- [git-filter-repo](https://github.com/newren/git-filter-repo)
- [Removing sensitive data from a repository (GitHub Docs)](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository)
- [About secret scanning (GitHub Docs)](https://docs.github.com/en/code-security/concepts/secret-security/secret-scanning)
- [About push protection (GitHub Docs)](https://docs.github.com/en/code-security/concepts/secret-security/push-protection)
