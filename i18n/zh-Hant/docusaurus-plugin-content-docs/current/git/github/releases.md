---
sidebar_position: 4
description: "我怎樣發佈 GitHub Release：tag 與 release 的分別、UI、gh release create 與 REST API、draft、pre-release 與 latest、用 release.yml 自動產生 release notes、assets 與 checksum、immutable releases、artifact attestations、tag ruleset，以及 GitHub Actions 的 release workflow。"
author: ShigureDD
tags:
  - GitHub
  - GitHub Actions
  - Security
  - DevOps
keywords:
  - github releases
  - gh release create
  - release.yml generated release notes
  - immutable releases
  - artifact attestations
  - release-please semantic-release changesets
last_update:
  date: 2026/12/26 GMT+8
  author: ShigureDD
---

# GitHub Releases

Git tag 標記一個 commit。GitHub Release 是建立在 tag 之上的一個頁面：標題、release notes、二進位
assets，以及 pre-release、latest 之類的標記。這一頁講 GitHub 那一邊：怎樣建立 release、各個標記的意思、
自動產生的 notes、可以信任的 assets，以及怎樣把整個流程自動化。

Annotated tag、語義化版本（semver），以及為甚麼我從不移動 tag，已經在
[Team Workflows](/docs/git/team-workflows) 講過，本頁不再重複。

## Tag 與 release 的分別

| | Git tag | GitHub Release |
| --- | --- | --- |
| 存放位置 | Repository 裏面，隨 `git clone` 和 `git fetch` 一起傳送 | 只在 GitHub，不屬於 Git 資料 |
| 內容 | 一個指向 commit 的名稱，annotated tag 另加一段訊息 | 標題、Markdown notes、最多 1000 個 assets、各種標記 |
| 建立方式 | `git tag` 和 `git push` | UI、`gh release create`、REST API |
| 原始碼壓縮檔 | 沒有 | GitHub 自動加上 "Source code" zip 和 tar.gz 下載 |

每個 release 剛好對應一個 tag，但 tag 不一定要有 release。我只為用戶會安裝的版本建立 release。
每個 asset 必須小於 2 GiB；整個 release 的總大小沒有上限。

## 建立 release

### 使用 UI

Repository 主頁，**Releases**，**Draft a new release**：

1. 選擇現有的 tag，或輸入新的 tag 名稱並選擇它的 **Target** 分支。
2. 可選擇 **Previous tag**，決定自動產生 notes 的範圍。
3. 輸入標題，按 **Generate release notes**，然後再修改。
4. 把二進位檔拖進 assets 區。
5. 有需要時勾選 **Set as a pre-release** 或 **Set as the latest release**。
6. **Publish release**，或 **Save draft** 稍後再完成。

### 使用 GitHub CLI

```bash
# Tag already pushed; fail instead of creating a tag by accident
gh release create v1.4.0 --verify-tag --generate-notes

# Notes from the annotated tag message
gh release create v1.4.0 --verify-tag --notes-from-tag

# Generated notes with a hand-written intro on top
gh release create v1.4.0 --verify-tag --generate-notes --notes "Highlights: CSV export."

# Pre-release, kept out of "latest"
gh release create v1.5.0-rc.1 --verify-tag --prerelease --generate-notes

# Backport release that must not become latest
gh release create v1.3.5 --verify-tag --latest=false --generate-notes

# Draft with assets; "#" sets the display label of an asset
gh release create v1.4.0 --draft --generate-notes \
  dist/app-linux-x64.tar.gz dist/app-win-x64.zip "dist/SHA256SUMS.txt#Checksums"

gh release edit v1.4.0 --draft=false      # publish the draft
gh release upload v1.4.0 dist/app-macos-arm64.tar.gz
gh release view v1.4.0
```

我常用的 flag 及其作用：

| Flag | 作用 |
| --- | --- |
| `--verify-tag` | 如果 remote 上還沒有該 tag 便中止 |
| `--target` | Tag 不存在時，用來建立 tag 的分支或 commit（預設：default branch） |
| `--generate-notes` | 請 GitHub 自動產生 notes；`--notes` 的文字會放在最前面 |
| `--notes-start-tag` | 從這個 tag 開始計算產生範圍，而不是上一個 release |
| `--notes-from-tag` | 使用 annotated tag 的訊息；lightweight tag 則使用 commit 訊息 |
| `--draft` | 儲存為 draft，讀者看不到 |
| `--prerelease` | 標記為 pre-release |
| `--latest`、`--latest=false` | 強制設定或避免 latest 標記；預設為自動，根據日期和版本決定 |
| `--fail-on-no-commits` | 自上一個 release 以來沒有新 commit 時失敗 |
| `--discussion-category` | 在指定分類為這個 release 開一個 Discussion |

傳入 assets 時，`gh` 會先建立 draft，上載檔案，然後才發佈。這些是數個獨立的 API 呼叫，不是一個
原子操作，所以上載失敗可能會留下一個 draft。

### 使用 REST API

```bash
gh api --method POST /repos/contoso/app/releases \
  -H "X-GitHub-Api-Version: 2026-03-10" \
  -f tag_name=v1.4.0 \
  -f name="v1.4.0" \
  -F draft=true \
  -F prerelease=false \
  -F generate_release_notes=true \
  -f make_latest=false
```

Assets 需要另外上載，目標是 response 中 `upload_url` 的 host。兩個相關的 endpoint：

- `POST /repos/{owner}/{repo}/releases/generate-notes` 只回傳自動產生的 notes，不會建立 release。
  它接受 `tag_name`、`target_commitish`、`previous_tag_name` 和 `configuration_file_path`。
- `GET /repos/{owner}/{repo}/releases/latest` 回傳目前的 latest release。

## Draft、pre-release 與 latest

- **Draft**：未發佈。只有擁有 push 權限的人在 UI 和 API 列表中看得到。啟用 immutable releases 後，
  draft 是唯一還應該加入 assets 的狀態。
- **Pre-release**：已發佈、可見，但標明尚未適合生產環境。Pre-release 不能成為 latest release。
- **Latest**：在 repository 主頁顯示的 release，也是 `/releases/latest` 和
  `/releases/latest/download/<asset>` 連結的目標。Draft 和 pre-release 永遠不會是 latest。

不同工具選擇 latest 的方式不一樣，很多人在這裏出錯：

- UI 和 `gh release create` 在你沒有指定時，會根據日期和版本自動選擇。
- REST API 的 `make_latest` 對新發佈的 release **預設為 `true`**。`legacy` 表示「按建立日期和較高的
  語義化版本決定」；`false` 則不改動目前的 latest。
- 排序所用的 `created_at` 是 release 對應 commit 的日期，而不是你發佈的日期。

所以經 API 發佈一個 `v1.3.5` backport 而沒有加上 `make_latest=false`，它就會成為 latest，指向
`/releases/latest/` 的下載連結便會提供舊的版本線。

## 自動產生的 release notes 與 release.yml

自動產生的 notes 會列出自上一個 release 以來已 merge 的 pull request、新貢獻者，以及一條完整 changelog
的 compare 連結。沒有設定時，所有項目放在同一個列表。有 `.github/release.yml` 時，pull request 會按
label 分組：

```yaml
# .github/release.yml
changelog:
  exclude:
    labels:
      - ignore-for-release
      - skip-changelog
    authors:
      - dependabot
      - renovate
  categories:
    - title: Breaking changes
      labels:
        - breaking-change
    - title: Features
      labels:
        - enhancement
        - feature
    - title: Bug fixes
      labels:
        - bug
    - title: Dependencies
      labels:
        - dependencies
      exclude:
        authors:
          - octo-org-release-bot
    - title: Other changes
      labels:
        - "*"
```

來自文件和實際使用的規則：

- 每個分類都需要 `title` 和 `labels`。Pull request 會放進第一個符合的分類。
- `"*"` 是兜底分類，收集之前所有分類都不符合的項目。沒有它的話，沒有 label 的 pull request 會從
  notes 中消失。
- 頂層的 `exclude` 會完全移除 pull request。分類內的 `exclude` 只會把它們排除在該分類之外。
- 以 login 排除 bot 作者可以隱藏依賴更新的雜訊。請使用 pull request 上顯示的準確 login。
- 只有已 merge 的 pull request 會出現。直接 push 到 `main` 的 commit 不會列出，這也是採用
  [Team Workflows](/docs/git/team-workflows) 中 pull request 流程的另一個原因。
- Notes 只會產生一次。之後修改 pull request 的 label 不會更新已發佈的 release；需要重新產生再貼上，
  或手動修改。

如果 label 來自 pull request 標題的 [Conventional Commits](/docs/git/team-workflows#conventional-commits)
類型，並由 labeler workflow 設定，便最容易保持一致。

## Release assets 與 checksum

原始碼壓縮檔由 GitHub 產生。其他檔案，例如編譯好的二進位檔、安裝程式或 SBOM，都必須以 asset 形式上載。
我一定會在旁邊附上 checksum 檔：

```bash
cd dist
sha256sum app-*.tar.gz app-*.zip > SHA256SUMS.txt
```

用戶這樣驗證：

```bash
sha256sum -c SHA256SUMS.txt --ignore-missing
```

```powershell
(Get-FileHash .\app-win-x64.zip -Algorithm SHA256).Hash.ToLower()
```

REST API 也會為每個 asset 回傳一個 `digest` 欄位（`sha256:...`）。Checksum 檔只能證明下載沒有損壞。
如果攻擊者可以替換 asset，也可以替換 checksum 檔。Immutable releases 和 attestations 正是為了解決
這個問題。

## Immutable releases

Immutable releases 在 2025-10-28 正式推出（GA），可在 repository 或 organization 設定中啟用。啟用後，
每個新發佈的 release 都會被鎖定：

- **Assets** 不能新增、修改或刪除。
- **Tag** 在 release 存在期間不能移動或刪除。刪除 release 後可以刪除 tag，但該 tag 名稱永遠不能再
  使用，即使在同名的新 repository 中也不行（防止 repository resurrection 攻擊）。
- 會自動產生一個 **release attestation**，格式為 Sigstore bundle。
- 標題和 notes 仍然可以修改。

現有的 release 會保持可修改，除非你重新發佈。之後停用這個設定，也不會解鎖設定啟用期間發佈的 release。

由此得出的流程：**先建立 draft，加入所有 assets，然後才發佈。** 帶 asset 參數的 `gh release create`
本身就是按這個次序執行。先發佈後上載的 release workflow，一啟用這個設定就會失敗。

用 release attestation 驗證 release 及其 assets：

```bash
gh release verify v1.4.0 --repo contoso/app
gh release verify-asset v1.4.0 ./app-linux-x64.tar.gz --repo contoso/app
```

## Artifact attestations

Artifact attestation 是在 workflow run 中建立的一份簽署聲明，內容是「這個 digest 的檔案由這個
workflow 從這個 commit 建置」。它使用 SLSA build provenance 和短效的 Sigstore 證書。公開
repository 使用 public-good Sigstore instance；私人 repository 使用 GitHub 自己的 instance。

- Action 是 `actions/attest`（撰寫時為 v4.2.2）。`actions/attest-build-provenance` 仍然可用，但自 v4
  起只是 `actions/attest` 外面的一層 wrapper。
- Job 需要 `id-token: write`、`attestations: write` 和 `contents: read`。
- 適用範圍：所有現行方案的公開 repository。私人和 internal repository 需要 GitHub Enterprise Cloud。

```yaml
- name: Attest build provenance
  uses: actions/attest@1e69f48acb82d1966a394da916b4c1698aa569d6 # v4.2.2
  with:
    subject-path: dist/app-*
```

`subject-path` 接受 glob 或列表，最多 1024 個 subject。用戶這樣驗證下載的檔案：

```bash
gh attestation verify ./app-linux-x64.tar.gz --repo contoso/app
gh attestation verify ./app-linux-x64.tar.gz --repo contoso/app \
  --signer-workflow contoso/app/.github/workflows/release.yml
```

`--signer-workflow` 把檢查鎖定在 release workflow，所以同一個 repository 中任何其他 workflow
建置出來的 artifact 都會驗證失敗。

Immutable releases 和 attestations 回答不同的問題。Release attestation 說「這個 asset 就是 release
v1.4.0 發佈的那一個」。Build attestation 說「這個 asset 由這個 workflow 從這個 commit 建置」。
兩者我都會使用。

## 用 ruleset 保護 release tag

預設情況下，任何有 write 權限的人都可以 push 或刪除 tag。Team Workflows 已經建議使用 tag ruleset；
以下是我使用的設定：

1. **Settings**，**Rules**，**Rulesets**，**New ruleset**，**New tag ruleset**。
2. 目標 tag：按 pattern `v*` 包含（fnmatch 語法）。
3. 啟用 **Restrict updates** 和 **Restrict deletions**（deletions 預設已啟用）。
4. 可再啟用 **Restrict creations**，令只有 bypass actor 才能建立 `v*` tag。
5. 把 maintainer 角色，或負責發佈 release 的 GitHub App，加入 bypass 列表。
6. 如果你的方案支援，先使用 **Evaluate** enforcement，之後才轉為 **Active**。

啟用 **Restrict creations** 後，不在 bypass 列表中的人用 `gh release create` 建立不存在的 tag 也會
失敗。這是刻意的：先有意識地建立 tag，然後才建立 release。

## 用 GitHub Actions 自動發佈 release

這個 workflow 在 push `v*` tag 時執行。Build job 對 repository 沒有 write 權限；只有 release job 可以寫入，
而它不會執行 repository 中的任何程式碼。所有 action 都 pin 在 commit SHA，版本寫在註解中（2026 年 12 月的最新版本）。

```yaml
# .github/workflows/release.yml
name: Release

on:
  push:
    tags:
      - "v*"

permissions: {}

jobs:
  build:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      id-token: write
      attestations: write
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false

      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version: 24
          cache: npm

      - run: npm ci
      - run: npm run build

      - name: Package
        run: |
          mkdir -p dist
          tar -czf "dist/app-${GITHUB_REF_NAME}-linux-x64.tar.gz" -C build .
          cd dist
          sha256sum app-* > SHA256SUMS.txt

      - name: Attest build provenance
        uses: actions/attest@1e69f48acb82d1966a394da916b4c1698aa569d6 # v4.2.2
        with:
          subject-path: dist/app-*

      - uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2
        with:
          name: release-assets
          path: dist/
          if-no-files-found: error

  release:
    needs: build
    runs-on: ubuntu-latest
    permissions:
      contents: write
    steps:
      - uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2
        with:
          name: release-assets
          path: dist

      - name: Create release
        env:
          GH_TOKEN: ${{ github.token }}
          GH_REPO: ${{ github.repository }}
          TAG: ${{ github.ref_name }}
        run: |
          flags=(--verify-tag --generate-notes --title "$TAG")
          if [[ "$TAG" == *-* ]]; then
            flags+=(--prerelease)
          fi
          gh release create "$TAG" "${flags[@]}" dist/*
```

為甚麼這樣寫：

- 頂層的 `permissions: {}` 移除所有預設權限，每個 job 再只要求自己需要的權限。`contents: write`
  只在 release job 中，所以即使 build 依賴被入侵，也不能建立或修改 release。
- Release job 沒有 checkout。`GH_REPO` 告訴 `gh` 使用哪個 repository。
- `--verify-tag` 確保 release 使用觸發這次 run 的 tag，永遠不會建立新 tag。
- 帶連字號的 tag，例如 `v1.5.0-rc.1`，會成為 pre-release，對應 semver 的 pre-release 語法。
- 把 assets 傳給 `gh release create`，便得到 immutable releases 所需的 draft、上載、發佈次序。

注意：用 `GITHUB_TOKEN` 建立的 release 和 tag 不會觸發其他 workflow（只有 `workflow_dispatch` 和
`repository_dispatch` 例外）。如果另一個 workflow 監聽 `release: published`，便要在這個 workflow
中完成那些工作，或改用 GitHub App token 建立 release。

## release-please、semantic-release 與 changesets 比較

這些工具會替你決定下一個版本號並撰寫 changelog。三者最後都會產生一個 tag 和一個 GitHub Release；
分別在於由誰決定版本，以及何時發佈。

| | release-please | semantic-release | changesets |
| --- | --- | --- | --- |
| 版本來源 | Conventional Commit 訊息 | Conventional Commit 訊息 | 貢獻者撰寫的 changeset 檔（`npx changeset`） |
| 何時發佈 | Merge 由 bot 持續更新的 Release PR 時 | 每次 push 到 release 分支時，沒有 PR | Merge "Version Packages" PR 時 |
| 人手把關 | 有，Release PR | 沒有，全自動 | 有，version PR |
| 語言 | 多種 release type（Node、Python、Java、Go、Rust、純 "simple" 等） | 任何語言，但在 Node.js 上執行，每個生態系統使用相應 plugin | JavaScript 和 TypeScript 套件 |
| Monorepo | 支援，使用 manifest 設定 | 沒有內置；需要社群 plugin | 支援，是它的主要用途 |
| GitHub Action | `googleapis/release-please-action`（v5.0.4） | 以 `npx semantic-release` 執行（v26.0.3） | `changesets/action`（v2.2.0） |
| 適用情況 | 想要一個可以 review 的發佈步驟，並且使用 Conventional Commits | 每次 merge 到 `main` 都應該發佈，沒有人手步驟 | JS monorepo，希望由作者為用戶描述改動 |

我的選擇：大部分 repository 使用 release-please，因為 Release PR 在發佈之前已經顯示下一個版本和
changelog，而且非 JS 專案也適用。有很多已發佈套件的 JS monorepo 使用 changesets。只有真正每次 merge
都要發佈時才使用 semantic-release。

備註：

- release-please README 的例子仍然寫 `@v4`，但最新 release 是 v5.0.4。升級前請閱讀 v5 的 release notes。
- 三個工具都用你提供的 token 建立 release。使用預設的 `GITHUB_TOKEN` 時，上面「不會觸發新 workflow
  run」的規則同樣適用，所以它們的文件建議在其他 workflow 需要因 release 而執行時，使用 GitHub App 或
  personal access token。

## 常見陷阱

- **Tag 不存在時，release 會自行建立 tag。** UI、`gh release create` 和 API 都會從 target 建立，預設
  是 default branch 的最新 commit，而不是你測試過的那個 commit。請使用 `--verify-tag`，或先 push tag。
- **Tag 已存在時，`target_commitish` 會被忽略。** 傳入分支不會移動現有的 tag。
- **刪除 release 不會刪除 tag。** 使用 `gh release delete v1.4.0 --cleanup-tag`，或另外刪除 tag。啟用
  immutable releases 時，之後該 tag 名稱不能再使用。
- **修改 notes 沒問題；重新打 tag 則不行。** Notes 的錯字隨時可以修改。如果是程式碼有錯，便發佈
  `v1.4.1`。移動 tag 會影響所有已經 fetch 過的人，而且 immutable releases 本身也禁止這樣做。
- **`gh release upload --clobber` 會先刪除舊 asset。** 如果新的上載失敗，該 asset 便沒有了。在 immutable
  release 上，上載會直接失敗。
- **API 預設會設為 latest。** 經 REST API 發佈的 backport 會成為 latest，除非你傳入 `make_latest=false`。
- **自動產生 notes 需要上一個 release。** 第一個 release 的 notes 會涵蓋整段歷史。選擇一個
  **Previous tag** 或使用 `--notes-start-tag` 限制範圍。

## 參考資料

- [About releases](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases)
- [Managing releases in a repository](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository)
- [Automatically generated release notes](https://docs.github.com/en/repositories/releasing-projects-on-github/automatically-generated-release-notes)
- [Linking to releases](https://docs.github.com/en/repositories/releasing-projects-on-github/linking-to-releases)
- [REST API endpoints for releases](https://docs.github.com/en/rest/releases/releases)
- [Immutable releases](https://docs.github.com/en/code-security/concepts/supply-chain-security/immutable-releases)
- [Immutable releases are now generally available (changelog)](https://github.blog/changelog/2025-10-28-immutable-releases-are-now-generally-available/)
- [Using artifact attestations](https://docs.github.com/en/actions/how-tos/secure-your-work/use-artifact-attestations/use-artifact-attestations)
- [Available rules for rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets)
- [Creating rulesets for a repository](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/creating-rulesets-for-a-repository)
- [Use GITHUB_TOKEN for authentication in workflows](https://docs.github.com/en/actions/tutorials/authenticate-with-github_token)
- [Triggering a workflow](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow)
- [gh release create](https://cli.github.com/manual/gh_release_create)
- [gh release verify](https://cli.github.com/manual/gh_release_verify)
- [gh attestation verify](https://cli.github.com/manual/gh_attestation_verify)
- [actions/attest](https://github.com/actions/attest)
- [release-please-action](https://github.com/googleapis/release-please-action)
- [semantic-release](https://github.com/semantic-release/semantic-release)
- [changesets](https://github.com/changesets/changesets) and [changesets/action](https://github.com/changesets/action)
