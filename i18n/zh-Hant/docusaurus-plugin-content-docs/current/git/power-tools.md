---
sidebar_position: 5
description: "基本功不夠用時我會用的 Git 指令：bisect、worktree、略過格式化 commit 的 blame、pickaxe 搜尋、range-diff、partial clone 與 sparse-checkout、submodule 與 subtree 比較、Git LFS、hooks、alias、背景維護與 Scalar。"
author: ShigureDD
tags:
  - Git
  - Tooling
  - Developer Productivity
keywords:
  - git bisect run
  - git worktree
  - git blame ignore revs
  - git log pickaxe -S -G
  - git range-diff
  - git partial clone blob:none
  - git sparse-checkout
  - git submodule vs subtree
  - git lfs
  - git hooks core.hooksPath
  - git maintenance scalar
last_update:
  date: 2026/12/25 GMT+8
  author: ShigureDD
---

# Git 進階工具

我平日只用十個左右的 Git 指令。這一頁講的是其餘那些：可以把兩小時的追查縮短到十分鐘，或者令一個巨大的
repository 重新變得好用的指令。每一節都會說明甚麼時候值得用，以及會在哪裏出事。

本頁假設你已掌握 [Git Fundamentals](/docs/git/git-fundamentals) 和
[Branching, Merging and Rebasing](/docs/git/branching-merging-rebasing) 的基礎。

## 找出弄壞程式的 commit：bisect

`git bisect` 在歷史中做二分搜尋。你把一個 commit 標記為好、一個標記為壞，Git 就 checkout 中間的 commit，你測試
它，然後範圍再減半。1,000 個 commit 大約只需 10 步。

```bash
git bisect start
git bisect bad                 # the current commit is broken
git bisect good v1.4.0         # this release was fine
# Git checks out a commit in the middle. Test it, then tell Git:
git bisect good                # or: git bisect bad, or: git bisect skip
# ...repeat until Git prints "<sha> is the first bad commit"
git bisect log                 # what you answered so far
git bisect reset               # go back to the branch you started on
```

### 讓 script 代你測試

如果你能寫一條指令，在 commit 好的時候以 0 結束、壞的時候以非 0 結束，Git 就可以替你跑完整個搜尋：

```bash
cp scripts/repro.sh /tmp/repro.sh          # keep the test outside the repository
git bisect start HEAD v1.4.0               # bad first, then good
git bisect run sh -c 'npm ci || exit 125; /tmp/repro.sh'
git bisect reset
```

`bisect run` 如何解讀 exit code：

- `0` 代表好。
- `1` 至 `127`（`125` 除外）代表壞。
- `125` 代表「無法測試這個 commit」，Git 會略過它。用於無法 build 的 commit。
- 其他值，例如 script 被 signal 終止，會中止 bisect。

實戰中遇過的陷阱：

- 先把測試 script 複製到工作目錄以外。舊的 commit 沒有這個檔案，而 Git 會逐個 checkout 它們。
- `npm test` 遇到 build 失敗時通常也以 `1` 結束，Git 會當成「壞」。所以例子把安裝失敗轉成 `125`。
- 如果 `main` 上有 merge commit，`git bisect start --first-parent` 只會測試主線上的 commit。你會先找到帶入
  bug 的那個 merge，這通常正是你首先想知道的。
- Bisect 的效果取決於你的歷史。用 squash merge 的話，每一步都是一個經過 review 的改動，這也是我用 squash 的
  另一個原因（見 [Team Workflows](/docs/git/team-workflows)）。
- 如果要找的是「甚麼時候變快了」而不是「甚麼時候壞了」，可以改名：
  `git bisect start --term-old=slow --term-new=fast`。

## 同時打開多條分支：worktree

`git worktree` 讓一個 repository 擁有多個工作目錄，每個 checkout 各自的分支。當 hotfix 打斷了 feature 開發，
或者我想在一條分支上跑很長的測試、同時在另一條分支繼續寫程式碼時，我就會用它。不用 stash，也不用第二個 clone。

```bash
git worktree add ../app-hotfix hotfix/1.4.1                 # existing branch
git worktree add -b feat/143-export ../app-export origin/main   # new branch from origin/main
git worktree list
git worktree remove ../app-hotfix
```

所有 worktree 共用同一個物件資料庫、同一份設定，以及相同的分支和 stash。每個 worktree 有自己的 `HEAD`、index
和工作檔案。

陷阱：

- **一條分支只能在一個 worktree 中 checkout。** 再 checkout 一次會失敗，錯誤訊息會說該分支已被另一個 worktree
  使用（舊版 Git 會說 already checked out）。這是為了避免兩個工作目錄同時移動同一條分支。如果只是想看同一份
  程式碼，可以用 detached 方式 checkout：`git worktree add --detach ../app-review origin/main`。
- 未追蹤的檔案屬於各自的 worktree。新目錄中不會有 `node_modules`、`.env` 檔案和 build 輸出，需要重新安裝和設定。
- 用 `git worktree remove` 移除 worktree。如果你手動刪除了資料夾，Git 仍然以為那條分支在那裏被 checkout 了。
  `git worktree prune` 會清理這些過時紀錄。
- 當 worktree 有未 commit 的改動時，`git worktree remove` 會拒絕執行。這是特性而不是問題。檢查過後才用 `--force`。
- 把 worktree 放在主 clone 旁邊而不是裏面，免得工具和 `git status` 把它們當成未追蹤的資料夾。

版面配置、每個 worktree 的獨立設定、依賴套件，以及每個 AI agent 一個 worktree 的做法，見 [Git Worktrees](/docs/git/worktrees)。

## 略過雜訊的 blame

普通的 `git blame` 會停在最後一個改動該行的 commit，而那往往是一次格式化或檔案搬移。三個 flag 可以令它指向
真正寫下那段程式碼的 commit：

```bash
git blame -w -C -C -- src/auth/session.ts
git blame -w -C -C -L 120,160 -- src/auth/session.ts
```

- `-w` 忽略空白改動，所以重新縮排不會被追究。
- `-C` 追蹤從同一個 commit 中其他被修改檔案搬移或複製過來的行。
- `-C -C` 還會查看建立該檔案的 commit 中的其他檔案。第三個 `-C` 會搜尋所有 commit，在大型 repository 上會很慢。

### 為所有人忽略格式化 commit

當團隊對整個程式碼庫執行格式化工具時，那個 commit 會擁有每一行。把這類 commit 列在 repository 根目錄的
`.git-blame-ignore-revs` 檔案中，每行一個完整的 commit hash：

```text
# .git-blame-ignore-revs
# Apply Prettier to the whole repository
8f3c2a1b9d0e7f6a5b4c3d2e1f0a9b8c7d6e5f4a
# Convert tabs to spaces in src/
1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e
```

- Git 2.98 或以上，只要工作目錄頂層有這個檔案就會自動使用。
- 較舊的版本，包括目前的 Git for Windows 2.56 系列，每個 clone 都需要一個設定：
  `git config blame.ignoreRevsFile .git-blame-ignore-revs`。
- GitHub 的 blame 檢視也會讀取 repository 根目錄中的同一個檔案。

要留意：使用 squash merge 時，`main` 上的 commit hash 並不是你分支上的 hash。等 squash commit 合併後，再用一個
跟進 PR 加入它的 hash。任何 rebase 之後也一樣。

## 搜尋歷史：pickaxe、follow 與行歷史

`git log` 可以搜尋改動的內容，而不只是訊息：

```bash
git log -S "MAX_RETRIES" --oneline                 # commits that changed how often the string appears
git log -G "retry\(.*\)" --oneline -p              # commits with an added or removed line matching a regex
git log --follow --oneline -- src/auth/session.ts  # history of one file across renames
git log -L 40,60:src/auth/session.ts               # history of a line range
git log -L :refreshToken:src/auth/session.ts       # history of one function
```

- `-S`（即「pickaxe」）找出字串出現次數有變化的 commit。這是回答「這個常數何時加入」或「誰刪了這個 function」
  最快的方法。只在檔案內搬移該行的 commit 不會改變次數，所以 `-S` 不會顯示它。
- `-G` 用正規表示式比對每一行新增或刪除的內容，所以也能找到被搬移和修改的行。它較慢，結果也較雜。
- `--follow` 只能配合一個路徑使用。改名偵測靠相似度估算，所以在同一個 commit 中改名又大幅改寫的檔案可能會
  失去歷史。請把改名放在獨立的 commit。
- `-L :name:file` 按 Git 的 function 名稱規則尋找 function。對於 Git 預設不認識的語言，在 `.gitattributes`
  加入 diff driver，例如 `*.cs diff=csharp`，比對會準確得多。

## 比較同一條分支的兩個版本：range-diff

Rebase 之後，直接 diff 新舊分支沒有用，因為 base 已經移動了。`git range-diff` 會逐個 commit 比較兩組系列。
每次 force push 已被 review 的分支前，我都會執行它：

```bash
git fetch
# reviewers saw origin/feat/142-login-rate-limit; I am about to push HEAD
git range-diff origin/main origin/feat/142-login-rate-limit HEAD

# right after a local rebase: compare with the branch tip before the rebase
git range-diff origin/main ORIG_HEAD HEAD
```

閱讀輸出：

- `=` 該 commit 沒有改變。
- `!` 該 commit 有改變。內嵌的 diff 顯示 patch 本身如何改變。
- `<` 該 commit 只存在於舊系列。`>` 只存在於新系列。

要留意：`ORIG_HEAD` 會被下一次 reset、merge 或 rebase 覆寫。要即時使用，否則改用 reflog。Force push 的規則見
[Team Workflows](/docs/git/team-workflows#force-push)。

## 大型 repository：partial、shallow 與 sparse

### Partial clone 與 shallow clone 的比較

```bash
git clone --filter=blob:none https://github.com/contoso/app.git   # blobless
git clone --filter=tree:0 https://github.com/contoso/app.git      # treeless
git clone --depth 1 https://github.com/contoso/app.git            # shallow
git fetch --unshallow                                             # make a shallow clone complete
```

| | Blobless（`--filter=blob:none`） | Treeless（`--filter=tree:0`） | Shallow（`--depth 1`） |
| --- | --- | --- | --- |
| 一開始下載的內容 | 所有 commit 和 tree，檔案內容只限 checkout 所需 | 所有 commit，tree 和內容只限 checkout 所需 | 只有最新的 commit |
| `git log` 有完整歷史 | 有 | 有 | 沒有 |
| 之後的下載 | 按需下載檔案內容：`blame`、`log -p`、checkout 舊 commit | 按需下載 tree 和內容，往往要來回很多次 | 沒有，歷史就是不存在 |
| 最適合 | 在大型 repository 中日常開發 | 用完即棄的一次性 CI build | 用完即棄的一次性 CI build |
| 主要代價 | 部分指令需要網絡 | 正常開發會變慢 | `merge-base`、`describe`、`blame` 和 changelog 工具會給出錯誤結果 |

我的規則：開發者用 blobless，shallow 或 treeless 只用於用完即棄的 build。Partial clone 也需要伺服器支援。GitHub
和 GitLab 都支援。

我最常見的 shallow 陷阱出現在 CI。`actions/checkout` 預設只 fetch 一個 commit，所以 `git describe` 找不到
tag，changelog 工具也只看到一個 commit。當 job 需要時，請要求完整歷史：

```yaml
- uses: actions/checkout@v7
  with:
    fetch-depth: 0   # full history, needed for git describe and changelog generators
```

### Sparse-checkout

Partial clone 減少下載的內容，sparse-checkout 減少工作目錄中的內容。在 monorepo 中可以兩者合用：

```bash
git clone --filter=blob:none --sparse https://github.com/contoso/monorepo.git
cd monorepo
git sparse-checkout set services/api libs/shared
git sparse-checkout add tools/scripts
git sparse-checkout list
git sparse-checkout disable        # back to a full working tree
```

預設是 cone mode。你列出資料夾，頂層資料夾中的檔案則一定會包括在內。舊的 pattern mode 已被棄用。

陷阱：IDE 搜尋和 `git grep` 看不到被排除的資料夾；如果 build 需要讀取 sparse 範圍以外的檔案，就會出現令人
困惑的「file not found」錯誤。請把資料夾加進範圍，不要手動複製檔案進來。

## Submodule 與 subtree 的比較

兩者都是把另一個 repository 放進你的 repository，但取捨正好相反。

| | Submodule | Subtree |
| --- | --- | --- |
| 你的 repository 儲存甚麼 | 一個指向另一個 repository 某個 commit 的指標，加上 `.gitmodules` | 另一個項目的檔案，直接 commit 進你的 tree |
| Clone | 需要 `--recurse-submodules` 或 `git submodule update --init --recursive` | 普通 clone 已包含一切 |
| 更新 | `git submodule update --remote`，然後 commit 新指標 | `git subtree pull --prefix=vendor/lib <url> main --squash` |
| 把改動送回去 | 在 submodule 內 commit 並 push，然後 commit 指標 | `git subtree push`，歷史長時會很慢 |
| 常見失誤 | Clone 後資料夾是空的、內部是 detached `HEAD`、忘記更新指標 | 沒有人記得指令；不用 `--squash` 歷史會不斷膨脹 |
| 適合 | 需要鎖定到精確 commit、獨立管理版本的元件 | Vendor 一個很少更新的小型函式庫 |

如果套件管理工具（npm、NuGet、Maven、Go modules）可以提供該依賴，兩者都不要用，改用套件管理工具。當我真的用
submodule 時，我會設定 `git config --global submodule.recurse true`，令 checkout、pull 和 switch 保持
submodule 同步。`git subtree` 位於 Git 的 `contrib` 資料夾。Git for Windows 有包含它，但部分 Linux 發行版會把它
作為獨立套件提供。

## 大型二進位檔案：Git LFS

Git 會儲存每個檔案的每個版本。一段 200 MB 的影片修改十次，每個 clone 就永遠多了 2 GB。GitHub 會在普通 Git 中
封鎖超過 100 MiB 的檔案。[Git LFS](https://git-lfs.com/) 在 Git 中儲存一個細小的指標，真正的內容則放在 LFS
伺服器上。

```bash
git lfs install                    # once per machine, adds the LFS filters to your global config
git lfs track "*.psd" "*.mp4"      # writes rules to .gitattributes
git add .gitattributes design/logo.psd
git commit -m "chore: store design files in LFS"
git lfs ls-files                   # what is stored in LFS
```

`git lfs track` 寫入 `.gitattributes` 的規則：

```text
*.psd filter=lfs diff=lfs merge=lfs -text
*.mp4 filter=lfs diff=lfs merge=lfs -text
```

陷阱：

- 要在二進位檔案**之前**或與它們一起 commit `.gitattributes`。`track` 不會轉換已經 commit 的檔案。
- 要把現有歷史搬進 LFS，`git lfs migrate import --include="*.psd" --everything` 會改寫每一個 commit。這需要
  force push，而且每個人都要重新 clone。請當作一次遷移來計劃。
- 沒有安裝 Git LFS 的電腦會 checkout 細小的指標文字檔，而不是真正的內容。Build 會因此以奇怪的方式失敗。
- GitHub 會計算 LFS 的儲存量和頻寬。在 CI 中，只在需要的 job 中 fetch LFS 內容（`actions/checkout` 有一個預設
  關閉的 `lfs` 輸入），或者設定 `GIT_LFS_SKIP_SMUDGE=1`。

## Hooks

Hooks 是 Git 在特定時刻執行的 script。我實際會用的用戶端 hooks：

- `pre-commit`：對已 stage 的檔案執行格式化工具和 linter。
- `commit-msg`：檢查訊息格式，例如
  [Conventional Commits](/docs/git/team-workflows#conventional-commits)。
- `pre-push`：push 前執行快速測試。

**Hooks 不會被 clone。** `.git/hooks` 是刻意不受版本控制的：如果 clone 可以安裝 hooks，clone 一個 repository
就等於在你的電腦上執行它的程式碼。要共用 hooks，把它們 commit 到一個資料夾，再把 Git 指向它：

```bash
mkdir .githooks
# create .githooks/commit-msg (below), then:
git add --chmod=+x .githooks/commit-msg   # executable bit for macOS and Linux teammates
git config core.hooksPath .githooks       # every developer runs this once per clone
```

```bash
#!/bin/sh
# .githooks/commit-msg: reject subjects that are not Conventional Commits
subject=$(head -n 1 "$1")
case "$subject" in
  Merge\ *|Revert\ *|fixup!\ *|squash!\ *) exit 0 ;;
esac
pattern='^(feat|fix|docs|refactor|perf|test|build|ci|chore|revert)(\([a-z0-9-]+\))?!?: .+'
if ! printf '%s\n' "$subject" | grep -Eq "$pattern"; then
  echo "commit-msg: use Conventional Commits, for example 'fix(auth): handle revoked token'" >&2
  exit 1
fi
```

陷阱：

- `git commit --no-verify` 會略過 `pre-commit` 和 `commit-msg`。Hooks 只是提供快速回饋的便利工具，真正的關卡是
  CI 和分支規則。
- 設定 `core.hooksPath` 後，Git 會完全忽略 `.git/hooks`。安裝到 `.git/hooks` 的工具，例如 pre-commit
  framework，在設定了它時會拒絕安裝或靜靜地停止運作。每個 repository 只揀一種機制。例如 Husky 就是透過自行設定
  `core.hooksPath` 運作的。
- 在 Windows 上，Git 用它附帶的 shell 執行 hooks，所以 `#!/bin/sh` script 一樣可以運作。保持使用 POSIX `sh`，
  不要用只限 Bash 的語法。

## 值得設定的 alias

把以下內容放進 `~/.gitconfig`。以 `!` 開頭的 alias 會作為 shell 指令，在工作目錄頂層執行。

```ini
[alias]
  st = status -sb
  lg = log --oneline --graph --decorate
  last = log -1 --stat
  recent = branch --sort=-committerdate --format='%(committerdate:relative)%09%(refname:short)'
  amend = commit --amend --no-edit
  unstage = restore --staged
  undo = reset --soft HEAD~1
  pushf = push --force-with-lease --force-if-includes
  gone = "!git fetch --prune && git branch -vv | awk '/: gone]/{print $1}'"
```

- `undo` 收回最後一個 commit，但保留它的改動在 stage 中。更大的復原需要，請看
  [Undo and Recovery](/docs/git/undo-and-recovery)。
- `gone` 列出 upstream 已被刪除的本機分支。在 squash merge 之後，這就是可以用 `git branch -D` 刪除的分支清單。
- 不要用 alias 覆蓋真正的指令名稱。Git 會忽略與內建指令同名的 alias。

## 保持大型 repository 快速：maintenance 與 Scalar

`git maintenance start` 會登記目前的 repository 並排程背景工作：每小時、每日和每週執行，在 Linux 上經 cron
或 systemd timer，在 macOS 上經 launchd，在 Windows 上經 Task Scheduler。

```bash
git maintenance start      # register this repository and create the schedule
git maintenance run --task=commit-graph
git maintenance stop       # remove the schedule for all repositories
git maintenance unregister # stop maintaining this repository
```

你會得到：

- **prefetch** 每小時把新物件下載到 `refs/prefetch/`。它不會移動 `origin/*`，所以不會像 IDE 的背景 fetch 那樣
  干擾 `--force-with-lease`。你下一次 `git fetch` 只是會更快。
- **commit-graph** 和漸進式 repack 令 `log`、`merge-base` 和 `status` 保持快速，而不需要一次長時間的 `git gc`。
- 它會關閉該 repository 的前景自動維護（`maintenance.auto = false`），指令不會再停下來執行 `gc`。

`scalar` 隨 Git 附帶，一步套用大型 repository 的建議設定。`scalar clone` 會建立一個啟用了 sparse-checkout 的
blobless clone，把工作目錄放在 `src` 資料夾，並開始背景維護。`scalar register` 把同樣的設定套用到你已有的
repository。在 Windows 和 macOS 上，它還會開啟 Git 內建的檔案系統監察器，令大型工作目錄中的 `git status` 快
得多。不用 Scalar 的話，可以按 repository 用 `git config core.fsmonitor true` 開啟。

```bash
scalar clone https://github.com/contoso/monorepo.git   # creates monorepo/src
scalar register                                        # inside an existing clone
```

一般大小的 repository 完全不需要這些。我會在 `git status` 需要超過一秒時才開始使用。

## 參考資料

- [git-bisect documentation](https://git-scm.com/docs/git-bisect)
- [git-worktree documentation](https://git-scm.com/docs/git-worktree)
- [git-blame documentation](https://git-scm.com/docs/git-blame)
- [Git 2.98.0 release notes](https://github.com/git/git/blob/master/Documentation/RelNotes/2.98.0.adoc)
- [GitHub Docs: Viewing and understanding files (ignore revisions in blame)](https://docs.github.com/en/repositories/working-with-files/using-files/viewing-and-understanding-files)
- [git-log documentation](https://git-scm.com/docs/git-log)
- [git-range-diff documentation](https://git-scm.com/docs/git-range-diff)
- [Partial clone design notes](https://git-scm.com/docs/partial-clone)
- [git-clone documentation](https://git-scm.com/docs/git-clone)
- [GitHub Blog: Get up to speed with partial clone and shallow clone](https://blog.github.com/open-source/git/get-up-to-speed-with-partial-clone-and-shallow-clone/)
- [git-sparse-checkout documentation](https://git-scm.com/docs/git-sparse-checkout)
- [Pro Git: Submodules](https://git-scm.com/book/en/v2/Git-Tools-Submodules)
- [git-subtree documentation](https://github.com/git/git/blob/master/contrib/subtree/git-subtree.adoc)
- [Git LFS](https://git-lfs.com/)
- [GitHub Docs: About Git Large File Storage](https://docs.github.com/en/repositories/working-with-files/managing-large-files/about-git-large-file-storage)
- [githooks documentation](https://git-scm.com/docs/githooks)
- [Pro Git: Git Configuration](https://git-scm.com/book/en/v2/Customizing-Git-Git-Configuration)
- [git-maintenance documentation](https://git-scm.com/docs/git-maintenance)
- [scalar documentation](https://git-scm.com/docs/scalar)
