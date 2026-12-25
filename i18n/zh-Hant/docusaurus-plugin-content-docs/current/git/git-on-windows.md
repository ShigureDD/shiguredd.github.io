---
sidebar_position: 6
description: "在 Windows 上使用 Git 的實用筆記：Git for Windows 與 Git Credential Manager、行尾與 .gitattributes、dubious ownership 錯誤與 safe.directory、長路徑、不分大小寫的檔案名稱、執行權限、symlink、PowerShell 引號陷阱，以及 Windows OpenSSH agent。"
author: ShigureDD
tags:
  - Git
  - Tooling
  - Security
keywords:
  - git for windows
  - git credential manager
  - core.autocrlf gitattributes line endings
  - lf will be replaced by crlf
  - git dubious ownership safe.directory
  - cve-2022-24765
  - core.longpaths filename too long
  - git powershell quoting
  - windows openssh ssh-agent git
last_update:
  date: 2026/12/25 GMT+8
  author: ShigureDD
---

# 在 Windows 上使用 Git

Git 是為 Linux 而設計的。它在 Windows 上運作良好，但檔案系統、shell 和保安模型都不同，而每一個差異遲早都會
以奇怪的錯誤出現。以下是我遇過的問題、它們發生的原因，以及我現在用的解決方法。

Git 的概念本身見 [Git Fundamentals](/docs/git/git-fundamentals)。共用 hooks 和 blame 設定見
[Power Tools](/docs/git/power-tools)。

## Git for Windows 與 Git Credential Manager

[Git for Windows](https://gitforwindows.org/) 是標準的版本。它附帶 Git、Bash shell、SSH 用戶端和
[Git Credential Manager](https://github.com/git-ecosystem/git-credential-manager)（GCM）。

```powershell
winget install --id Git.Git -e --source winget
git version
git update-git-for-windows      # built-in updater
```

Git for Windows 會延遲跟進上游 Git。截至 2026 年 12 月 25 日，最新的上游版本是 Git 2.98.0（2026 年 12 月 21 日），
最新的 Git for Windows 是 2.56.1(2)（2026 年 11 月 30 日）。依賴上游發佈說明中的功能前，先檢查版本。例如自動使用
`.git-blame-ignore-revs` 是 Git 2.98 才加入的，Git for Windows 暫時還沒有。

GCM 處理 HTTPS 登入。第一次 push 時會打開瀏覽器，以 OAuth 登入 GitHub、Azure Repos、GitLab 或 Bitbucket，token
會儲存在 Windows Credential Manager 中。在開發者電腦上你不需要 personal access token。

```powershell
git config --show-origin --get-all credential.helper   # should show "manager"
```

陷阱：

- 快取了錯誤帳戶的 token，會出現 `403` 或「repository not found」。在 **Control Panel, Credential Manager,
  Windows Credentials** 中刪除 `git:https://...` 項目，然後再 push 一次重新登入。
- 有兩個 GitHub 帳戶時，把用戶名稱放進 remote URL，例如 `https://alice@github.com/contoso/app.git`。GCM 就會按
  帳戶分別儲存和揀選憑證。
- 舊的教學會用 `credential.helper manager-core`。現在的名稱是 `manager`。

## 行尾

Windows 的行尾用 CRLF，Linux 和 macOS 用 LF。沒有規則的話，同一個檔案會隨最後儲存它的人在兩者之間切換，diff
中每一行都會顯示為已改動。

### core.autocrlf

| 值 | Commit 時 | Checkout 時 | 典型用途 |
| --- | --- | --- | --- |
| `true` | CRLF 轉 LF | LF 轉 CRLF | Git for Windows 安裝程式的預設值（「Checkout Windows-style, commit Unix-style」） |
| `input` | CRLF 轉 LF | 不變 | macOS 和 Linux |
| `false` | 不變 | 不變 | 由 `.gitattributes` 處理一切時 |

`core.autocrlf` 的問題是它是每部電腦各自的設定。只要一個開發者設錯了值，就足以 commit CRLF 檔案。

### 把規則放進 .gitattributes

Repository 中的 `.gitattributes` 檔案對所有人生效，並會覆蓋它所符合檔案的 `core.autocrlf`。以下是我在新
repository 中 commit 的內容：

```text
# .gitattributes
* text=auto eol=lf

# Windows-only scripts need CRLF
*.bat text eol=crlf
*.cmd text eol=crlf

# Never touch binary files
*.png binary
*.jpg binary
*.ico binary
*.pdf binary
*.zip binary
```

- `text=auto` 讓 Git 偵測文字檔，並以 LF 儲存在 repository 中。
- `eol=lf` 在每部電腦上都以 LF checkout。現時的編輯器，包括 Visual Studio 和 VS Code，在 Windows 上處理 LF
  都沒有問題。
- `binary` 是 `-diff -merge -text` 的簡寫：不轉換、不做文字 diff、不做逐行 merge。

在現有 repository 中，加入檔案，並在一個獨立 commit 中把已 commit 的內容正規化：

```bash
git add .gitattributes
git add --renormalize .
git status                     # files whose stored line endings change are listed
git commit -m "chore: normalize line endings"
git ls-files --eol             # line endings in the index and the working tree, per file
```

這個 commit 會改動很多行但不改變行為。把它的 hash 加進 `.git-blame-ignore-revs`（見
[Power Tools](/docs/git/power-tools)），讓 blame 略過它。

### 「LF will be replaced by CRLF」

```text
warning: in the working copy of 'src/app.ts', LF will be replaced by CRLF the next time Git touches it
```

這是資訊，不是錯誤。你工作目錄中的檔案用 LF，而你的設定（通常是 `core.autocrlf=true`）表示 Git 下次 checkout
該檔案時會以 CRLF 寫入。Repository 中的內容不會改變。在 `.gitattributes` 中加上 `* text=auto eol=lf` 後，
checkout 會保留 LF，警告就會消失。

## 「Dubious ownership」與 safe.directory

```text
fatal: detected dubious ownership in repository at 'C:/src/app'
'C:/src/app/.git' is owned by:
	BUILTIN/Administrators (S-1-5-32-544)
but the current user is:
	CONTOSO/alice (S-1-5-21-1111111111-2222222222-3333333333-1001)
To add an exception for this directory, call:

	git config --global --add safe.directory C:/src/app
```

### 為甚麼會有這個檢查

Repository 的 `.git/config` 可以令 Git 執行程式，例如經由 `core.fsmonitor` 或 `core.sshCommand`。Git 也會向上
搜尋父資料夾來尋找 repository。在 2022 年 4 月之前，共用電腦上的用戶可以建立 `C:\.git`，其他用戶只要在 `C:\`
之下一個沒有自己 repository 的資料夾工作，就會讀取那份設定。即使只是一個顯示 Git 狀態的 shell prompt，也會執行
攻擊者的指令。這就是 [CVE-2022-24765](https://msrc.microsoft.com/update-guide/vulnerability/CVE-2022-24765)，
在 Git 2.35.2 修正。從此 Git 會拒絕使用由其他人擁有的 repository。

### 為甚麼在自己的電腦上也會看到

- Repository 是在以系統管理員身分（elevated）執行的終端機中 clone 的，所以擁有者是 Administrators 群組而不是你。
  這是最常見的情況。
- 資料夾是從其他用戶、其他電腦或備份複製過來的。
- Repository 位於網絡共用資料夾、FAT32 或 exFAT 磁碟（完全沒有擁有權資料），或者從 WSL 或 container 中打開。
- CI agent 或服務以跟 clone 時不同的帳戶執行。

### 只放寬必要的範圍

1. 最好的做法：把自己設為擁有者，或者在普通（非系統管理員）終端機中重新 clone。
2. 否則只信任那一個路徑。從錯誤訊息複製指令，因為 Git 會印出它期望的確實格式（網絡共用資料夾會有一個看起來
   不尋常的前綴）。
3. 要信任你控制的某個資料夾之下所有 repository，在後面加上 `/*`。

```powershell
git config --global --add safe.directory C:/src/app
git config --global --add safe.directory 'C:/src/*'
git config --global --get-all safe.directory
```

避免使用 `safe.directory '*'`。它會關閉電腦上所有路徑的檢查，包括被人放置的 `C:\.git`。Git 只會從 system、
global 和命令列設定讀取 `safe.directory`，永遠不會從 repository 自己的設定讀取，否則惡意 repository 就可以信任
它自己。

Git 3.0 計劃進一步加強保安，例如把 `safe.bareRepository` 的預設值改為 `explicit`。截至撰寫本文時，Git 3.0 尚未
發佈。

## 長路徑：「Filename too long」

傳統的 Windows API 把路徑限制在 260 個字元。很深的 `node_modules` 目錄和很長的 Java package 名稱很快就會超出，
而 Git for Windows 預設會拒絕這些路徑。

```powershell
git config --global core.longpaths true
git clone -c core.longpaths=true https://github.com/contoso/app.git   # for a single clone
```

Git 的設定可以獨立生效。其他工具（Node.js、PowerShell、部分 build 工具）還需要 Windows 的長路徑選項，由系統
管理員啟用一次即可：

```powershell
New-ItemProperty -Path 'HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem' -Name LongPathsEnabled -Value 1 -PropertyType DWORD -Force
```

即使這樣，File Explorer 和較舊的工具仍然會在長路徑上出錯。最便宜的解決方法是用較短的 clone 位置，例如
`C:\src\app`，而不是用戶設定檔深處的資料夾。

## 不分大小寫的檔案名稱

NTFS 不分大小寫，但會保留大小寫：`Readme.md` 和 `README.md` 是同一個檔案。Git 在 clone 時會偵測到這一點，並
設定 `core.ignorecase=true`。不要改動這個設定；手動更改會令 Git 報告不存在的改動。

在 Explorer 或編輯器中只改大小寫的改名，Git 是看不到的。請用 `git mv`：

```bash
git mv readme.md README.md
git commit -m "docs: rename readme to README"

# if the one-step rename fails, go through a temporary name
git mv src/components/button.tsx src/components/Button.tmp
git mv src/components/Button.tmp src/components/Button.tsx
```

陷阱：

- 即使檔案是 `Button.tsx`，`import Button from './button'` 在 Windows 上也能運作，然後在 Linux CI 中失敗。請開啟
  編譯器或 linter 的大小寫檢查。
- 在 Linux 上建立的 repository 可能有兩個只差大小寫的檔案。在 Windows 上只有其中一個會寫到磁碟，clone 時會警告
  路徑有衝突。請在分大小寫的系統上把其中一個改名。

## 執行權限

NTFS 沒有執行權限，所以 Git for Windows 會設定 `core.fileMode=false` 並忽略權限改動。在 Windows 上加入的 shell
script 會以普通檔案儲存，Linux CI job 就會以 `Permission denied` 失敗。直接在 index 中設定執行權限：

```bash
git update-index --chmod=+x scripts/build.sh   # file already tracked
git add --chmod=+x scripts/deploy.sh           # new file
git ls-files -s scripts/                       # 100755 means executable
git commit -m "build: mark scripts as executable"
```

不要在 Windows 上設定 `core.fileMode=true`，否則每個檔案都會看似有改動。

## Symlink

在 Windows 上建立 symlink 需要一項特別權限，系統管理員擁有它，普通用戶則要開啟開發人員模式（Developer Mode）
才有。因此 Git for Windows 預設停用 symlink 支援。Repository 中的 symlink 會被 checkout 成一個包含目標路徑的
細小文字檔，期望它是連結的工具就會失敗。

1. 在 Windows 設定中開啟開發人員模式（System, For developers）。
2. 以啟用 symlink 的方式 clone，或者在 Git for Windows 安裝程式中勾選 **Enable symbolic links**：

```powershell
git clone -c core.symlinks=true https://github.com/contoso/app.git
git config core.symlinks           # check an existing clone
```

對於現有的 clone，設定 `git config core.symlinks true`，然後重新 checkout 受影響的檔案。Windows 把檔案 symlink
和資料夾 symlink 分開，Git 會查看目標來決定類型。如果 checkout 時目標還未存在，連結可能會被建立成錯誤的類型。
如果 repository 由你控制，避免使用 symlink 往往更簡單。

## PowerShell 陷阱

### 有大括號的東西都要加引號

在 PowerShell 中，`@{` 會開始一個 hash table，而 `{ }` 是 script block。`@{u}`、`HEAD@{1}` 和 `stash@{0}`
這類 Git 版本語法會跟兩者衝突。

- 沒有引號的 `@{u}` 是解析錯誤：「Missing '=' operator after key in hash literal」。
- 沒有引號的 `HEAD@{1}` 更糟，它不會失敗。PowerShell 會把大括號部分當作編碼後的 script block 傳給 Git，於是 Git
  收到以下參數，並做出你沒有要求的事：

```text
'HEAD@' '-encodedCommand' 'MQA=' '-inputFormat' 'xml' '-outputFormat' 'text'
```

用單引號就可以解決：

```powershell
git log --oneline 'HEAD..@{u}'
git reset --hard 'HEAD@{1}'
git stash show -p 'stash@{0}'
```

Git 自己的提示是為 POSIX shell 而寫的，會印出沒有引號的版本語法。複製到 PowerShell 時請自行加上引號。

### HEAD^ 與 cmd.exe

`HEAD^` 和 `HEAD~1` 在 PowerShell 中都沒有問題。在 cmd.exe 中 `^` 是跳脫字元：`HEAD^^` 會變成 `HEAD^`，而結尾的
`^` 會令 cmd 問你「More?」。我到處都用 `HEAD~1`，因為它在每個 shell 中都能運作。在 `.bat` 檔案中，格式字串裏的
每個 `%` 也要寫兩次，例如 `--format=%%h`。

### 字面文字用單引號

雙引號字串會展開變數，所以如果 `$count` 是空的，`git commit -m "Fix $count bug"` 會 commit「Fix  bug」。訊息和
格式字串請用單引號。

### Git 把進度寫到 stderr

Git 會把進度和狀態訊息，例如「Cloning into ...」或「Switched to branch ...」，寫到 stderr，即使指令成功也一樣。
在 Windows PowerShell 5.1 中用 `2>&1` 重新導向，每一行都會變成 error record。配合 `$ErrorActionPreference = 'Stop'`，
script 會在一個成功指令的第一行進度訊息上以 `NativeCommandError` 停止。由 PowerShell 7.2 起，重新導向的原生
stderr 不再觸發 `$ErrorActionPreference`，但很多 build agent 仍然在用 5.1。

改為檢查 exit code，而不是 error stream：

```powershell
$ErrorActionPreference = 'Stop'

git fetch --quiet origin
if ($LASTEXITCODE -ne 0) { throw "git fetch failed with exit code $LASTEXITCODE" }
```

## 配合 Windows OpenSSH agent 使用 SSH key

Windows 附帶 OpenSSH 用戶端和 `ssh-agent` 服務，但服務預設是停用的。在以系統管理員身分執行的 PowerShell 中
開啟一次，然後以普通用戶身分加入你的 key：

```powershell
# elevated
Get-Service ssh-agent | Set-Service -StartupType Automatic
Start-Service ssh-agent

# normal user
ssh-keygen -t ed25519 -C "alice@example.com"
ssh-add $env:USERPROFILE\.ssh\id_ed25519
ssh -T git@github.com
```

Git for Windows 附帶自己的 `ssh.exe`，它不會跟 Windows agent 溝通。把 Git 指向 Windows 的用戶端，或者在安裝
程式中選擇 **Use external OpenSSH**：

```powershell
git config --global core.sshCommand C:/Windows/System32/OpenSSH/ssh.exe
```

如果你用 SSH key 簽署 commit（見 [Team Workflows](/docs/git/team-workflows)），也要把簽署指向 Windows 的
`ssh-keygen`，否則它無法使用 agent 中的 key：

```powershell
git config --global gpg.ssh.program C:/Windows/System32/OpenSSH/ssh-keygen.exe
```

升級 Git for Windows 後，檢查你的 SSH 選擇是否仍然保留。曾經有一個 2.55 安裝程式版本，為部分用戶把「external
OpenSSH」選項重設為附帶的用戶端。

## 參考資料

- [Git for Windows](https://gitforwindows.org/)
- [Git for Windows releases](https://github.com/git-for-windows/git/releases)
- [Git Credential Manager](https://github.com/git-ecosystem/git-credential-manager)
- [Git 2.98.0 release notes](https://github.com/git/git/blob/master/Documentation/RelNotes/2.98.0.adoc)
- [GitHub Docs: Configuring Git to handle line endings](https://docs.github.com/en/get-started/git-basics/configuring-git-to-handle-line-endings)
- [gitattributes documentation](https://git-scm.com/docs/gitattributes)
- [git-config documentation](https://git-scm.com/docs/git-config)
- [MSRC: CVE-2022-24765](https://msrc.microsoft.com/update-guide/vulnerability/CVE-2022-24765)
- [NVD: CVE-2022-24765](https://nvd.nist.gov/vuln/detail/cve-2022-24765)
- [GitHub Blog: Git security vulnerability announced](https://blog.github.com/open-source/git/git-security-vulnerability-announced/)
- [Microsoft Learn: Maximum path length limitation](https://learn.microsoft.com/en-us/windows/win32/fileio/maximum-file-path-limitation)
- [git-mv documentation](https://git-scm.com/docs/git-mv)
- [git-update-index documentation](https://git-scm.com/docs/git-update-index)
- [Git for Windows: Symbolic links](https://gitforwindows.org/symbolic-links)
- [Microsoft Learn: Enable Developer Mode](https://learn.microsoft.com/en-us/windows/advanced-settings/developer-mode)
- [Microsoft Learn: about_Parsing](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_parsing?view=powershell-7.6)
- [Microsoft Learn: about_Preference_Variables](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_preference_variables?view=powershell-7.6)
- [Microsoft Learn: Key-based authentication in OpenSSH for Windows](https://learn.microsoft.com/en-us/windows-server/administration/openssh/openssh_keymanagement)
