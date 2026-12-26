---
sidebar_position: 1
description: "Vercel 如何建置及提供應用程式、Git 預覽與正式環境如何運作，以及如何用 vercel.json、CLI 和 GitHub Actions 部署 Next.js、Vue、Nuxt、Express 和 NestJS。"
author: ShigureDD
tags:
  - Vercel
  - Deployment
  - GitHub Actions
  - Next.js
keywords:
  - vercel deploy
  - vercel.json
  - vercel cli
  - vercel github actions
  - vercel hkg1
  - vercel environment variables
  - fluid compute
  - vercel preview deployment
last_update:
  date: 2026/12/25 GMT+8
  author: ShigureDD
---

# 部署到 Vercel

Vercel 接收一個 Git repository，執行框架的建置，把靜態輸出放到它的 CDN，並把伺服器程式變成 Vercel Functions。對前端或全端 JavaScript 應用程式來說，這省去了大部分平台工作：不用 load balancer，不用 container image，也不用輪換 TLS 憑證。

這篇筆記講解平台底層如何運作、重要的設定、我常用框架的做法，以及我會選擇其他方案的情況。所有功能名稱、flag 和限制都在 2026 年 12 月對照過 Vercel 官方文件。Vercel 變化很快，複製任何數字前請先查看連結的頁面。

相關框架筆記：[Next.js](/docs/react/nextjs)、[Vue.js](/docs/programming-langauge/javascript/vuejs) 和 [NestJS](/docs/programming-langauge/javascript/nestjs)。

## Vercel 如何建置及提供服務

一次部署分兩個階段。

**建置。** Vercel clone 該 commit，執行 install 指令，執行 build 指令，然後收集輸出目錄。使用框架 preset（Next.js、Vite、Nuxt 等）時，Vercel 已經知道這些指令，所以大部分專案不需要任何設定。使用 "Other" preset 時，Vercel 會提供 `public` 資料夾；如果沒有 `public` 資料夾，就提供根目錄。

**提供服務。** 建置輸出會變成三類東西：

- **靜態檔案**（HTML、JS、CSS、圖片）放到 Vercel CDN。CDN 在全球設有 PoP，在接近用戶的地方快取內容。
- **Vercel Functions** 執行你的伺服器程式：API route、伺服器端渲染、server action，或者整個 Express 應用程式。Functions 在你選擇的運算區域執行。
- **路由規則**（rewrite、redirect、header、Routing Middleware）在請求到達 function 之前，於 CDN 層執行。

**Fluid compute。** 由 2025 年 4 月 23 日起，新專案預設使用 Fluid compute。舊的 serverless 模型讓每個請求使用獨立的 instance。Fluid compute 讓一個 instance 同時處理多個請求，重用已預熱的 instance，並讓你用 `waitUntil` 在回應之後繼續執行工作。CPU 以 Active CPU 計費，所以等待 I/O 的時間不會增加 CPU 費用。已配置的記憶體和調用次數另外計費。這對 AI 呼叫和慢速資料庫很重要，因為大部分時間都花在等待。Fluid compute 支援 Node.js、Python、Bun 和 Rust runtime。

有兩個值得知道的後果：

- 模組層級的狀態會在同一個 instance 的並行請求之間共用。不要把每個請求的資料放在全域變數。
- 獨立的 Edge runtime functions 已被棄用，改用 Node.js runtime。Routing Middleware 仍然在每個區域的 edge 執行。

:::note
Vercel 在 [regions 頁面](https://vercel.com/docs/regions)公佈 CDN PoP 數量和運算區域列表。2026 年 12 月時 Vercel 表示有 126 個 PoP 和 19 個運算區域，中國內地沒有任何區域。
:::

## Git 整合流程

預設工作流程是 Git 整合。連接 GitHub、GitLab 或 Bitbucket repository 後，Vercel 會部署每一次 push。Azure DevOps Pipelines 亦有支援。

```mermaid
flowchart LR
  dev["Developer pushes branch"] --> pr["Open pull request"]
  pr --> preview["Preview deployment (unique URL)"]
  preview --> review["Review and test on preview URL"]
  review --> merge["Merge to production branch (main)"]
  merge --> prod["Production deployment"]
  prod --> domain["Custom domains point to new deployment"]
  prod -.->|"problem found"| rollback["Instant Rollback to previous deployment"]
```

- **Production branch。** 通常是 `main`。push 到這個 branch 會建立正式環境部署，並把你的正式網域指向它。
- **Preview 部署。** 其他每個 branch 和每個 pull request 都有自己的部署和 URL。Vercel 會把 URL 以留言形式貼到 pull request。
- **Fork pull request。** 來自 fork 的 pull request 需要團隊成員授權才會部署。這可以防止陌生人用你的環境變數執行建置。
- **不可變的部署。** 每次部署都是一個凍結的快照。Rollback 只是把網域指回較舊的快照，所以可以即時完成。

每個 pull request 都有 preview，是我使用 Vercel 的主要原因。審查者點一下連結就能看到真實的改動，並且使用 Preview 環境真正的後端設定。

## 專案設定與 vercel.json

你可以在兩個地方設定專案。

- **Dashboard 的專案設定**：框架 preset、build 和 install 指令、輸出目錄、root directory、Node.js 版本、環境變數、網域、function 記憶體。
- **Repository 內的 `vercel.json`**：路由（rewrite、redirect、header、clean URL）、function 設定、區域、cron job，以及 Git 部署設定。

我的規則：任何會改變應用程式行為的東西都放在 `vercel.json`，這樣它會在 pull request 中被審查，並跟隨 branch。Secret 和各環境的值留在 dashboard。`vercel.json` 內的設定會覆蓋 dashboard 中對應的設定。

Vercel 亦接受用 `vercel.ts` 或 `vercel.toml` 代替 `vercel.json`。每個專案只用一個設定檔。

`vercel.json` 範例：

```json
{
  "$schema": "https://openapi.vercel.sh/vercel.json",
  "regions": ["hkg1"],
  "cleanUrls": true,
  "redirects": [
    { "source": "/blog/:slug", "destination": "/posts/:slug", "permanent": true }
  ],
  "rewrites": [
    { "source": "/api/legacy/:path*", "destination": "https://legacy.example.com/:path*" }
  ],
  "headers": [
    {
      "source": "/assets/(.*)",
      "headers": [
        { "key": "Cache-Control", "value": "public, max-age=31536000, immutable" }
      ]
    }
  ],
  "functions": {
    "api/**/*.ts": {
      "maxDuration": 60
    }
  }
}
```

每個部分的作用和原因：

- **`$schema`** 讓編輯器提供自動完成和驗證。
- **`redirects`** 把瀏覽器導向新的 URL。`permanent: true` 回傳 308，`false` 回傳 307。Vercel 建議用 307 和 308 代替 301 和 302，因為它們會保留 HTTP method。
- **`rewrites`** 在不改變瀏覽器 URL 的情況下提供另一個路徑的內容。第一條符合的規則生效。Rewrite 到外部 URL 時會充當 reverse proxy，方便把舊後端搬到你的網域後面。
- **`headers`** 按路徑 pattern 加入回應 header。長時間快取的 header 只適合有 hash 的資源檔案。
- **`functions`** 設定個別 function 的選項，例如 `maxDuration`（秒數，或 `"max"`）。啟用 Fluid compute 後，function 記憶體要在 dashboard 設定，不能在 `vercel.json` 設定。

### 選擇 Function 區域

Functions 預設在 `iad1`（華盛頓特區）執行。如果你的用戶和資料庫都在香港，這個預設值會令每次查詢都多一趟橫越太平洋的來回。

Vercel 有香港區域 `hkg1`，對應 AWS `ap-east-1`。新加坡是 `sin1`。你可以用三種方式設定區域：

- Dashboard：**Settings > Functions > Function Regions**。
- `vercel.json`：用 `"regions": ["hkg1"]` 設定整個專案，或在 `functions` 項目內加 `regions` 設定單一 function。
- CLI：用 `vercel --regions hkg1` 設定單次部署。

選擇最接近你**資料庫**的區域，而不是最接近用戶的區域。靜態內容已經由最近的 PoP 提供。一個 function 做五次資料庫查詢，就要付出五次延遲。

方案限制適用：Hobby 只能在一個區域執行 functions，Pro 最多三個，Enterprise 可用所有區域，並可用 `functionFailoverRegions` 自動 failover。最新規則請查看 [function 區域文件](https://vercel.com/docs/functions/configuring-functions/region)。

## 框架做法

### Next.js

Next.js 不需要任何設定。Vercel 會偵測到它，執行 `next build`，並把每個 Next.js 功能對應到平台：靜態頁面放到 CDN，server component 和 route handler 變成 functions，ISR 使用 Vercel 快取，圖片最佳化無需額外設定即可運作。

```bash
npx create-next-app@latest my-app
cd my-app
vercel
```

我通常只會在 `vercel.json` 加上 function 區域。框架本身請看 [Next.js 筆記](/docs/react/nextjs)。

### Vue 配合 Vite 作為 SPA

Vercel 會偵測到 Vite 並提供 `dist` 輸出。問題在於用戶端路由。Vue Router 使用 history mode 時，在 `/users/42` 強制重新整理會向 CDN 請求一個不存在的檔案，結果得到 404。

解決方法是加一條 rewrite，把每個路徑都送到 `index.html`：

```json
{
  "rewrites": [{ "source": "/(.*)", "destination": "/index.html" }]
}
```

存在的靜態檔案，例如 `/assets/index-abc123.js`，會在 rewrite 生效前先被提供，所以資源仍然可以載入。如果你同時設定了 `cleanUrls: true`，就 rewrite 到 `/` 而不是 `/index.html`。Vue Router 的設定請看 [Vue.js 筆記](/docs/programming-langauge/javascript/vuejs)。

### Nuxt

Vercel 會偵測到 Nuxt 並使用它的 Vercel preset，所以不需要 `vercel.json`。

- `nuxt build` 支援 SSR、ISR 和逐條路由規則。Server route 會變成 Vercel Functions。
- `nuxt generate` 只產生靜態網站。不需要伺服器時才用它。

路由規則讓你在同一個應用程式混用不同的渲染模式：

```ts
// nuxt.config.ts
export default defineNuxtConfig({
  routeRules: {
    '/': { prerender: true },
    '/blog/**': { isr: 3600 },
    '/dashboard/**': { ssr: false },
  },
})
```

### Express 和 NestJS 後端

較舊的教學會叫你把 Express 包在 serverless handler 裏，並在 `vercel.json` 加入 `builds` 和 `routes`。這個做法已經不需要了。Vercel 現在對 Express 和 NestJS 都提供零設定支援。整個應用程式會變成單一個 Vercel Function。

**Express。** Vercel 會在專案根目錄或 `src/` 尋找名為 `app`、`index` 或 `server` 的入口檔案（副檔名為 `.js`、`.ts`、`.mjs` 等）。`export default app` 或一般的 `app.listen()` 都可以。

```ts
// src/index.ts
import express from 'express'

const app = express()

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', region: process.env.VERCEL_REGION ?? 'local' })
})

export default app
```

```bash
npm install express
npm install --save-dev typescript @types/express
vercel dev
```

用 `vercel dev` 在本機開發 Express 需要 Vercel CLI 47.0.5 或以上。

要注意：`express.static()` 在 Vercel 上會被忽略。把靜態檔案放在 `public/`，讓 CDN 提供。

**NestJS。** Vercel 會偵測 `src/main.ts`。保留標準的 `bootstrap()`，並監聽 `PORT`：

```ts
// src/main.ts
import { NestFactory } from '@nestjs/core'
import { AppModule } from './app.module'

async function bootstrap() {
  const app = await NestFactory.create(AppModule)
  await app.listen(process.env.PORT ?? 3000)
}
bootstrap()
```

在本機開發 NestJS 需要 Vercel CLI 48.4.0 或以上。以實際經驗來說，模組眾多的 NestJS 應用程式，cold start 可能比小型 Express 應用程式慢，而且 function bundle 限制（未壓縮 250 MB）同樣適用。更多細節請看 [NestJS 筆記](/docs/programming-langauge/javascript/nestjs)。

## 環境變數

Vercel 有三個預設環境。Pro 和 Enterprise 團隊可以加入自訂環境，例如 `staging`。

| 環境 | 使用者 | 常見的值 |
| --- | --- | --- |
| Production | 來自 production branch 的部署 | 正式資料庫、正式 API key |
| Preview | 所有其他 branch 和 pull request | Staging 資料庫、測試 key |
| Development | 你電腦上的 `vercel dev` 和 `vercel env pull` | 本機或 staging 的值 |

主要行為：

- **修改後需要重新部署。** 環境變數在建置時讀取，並附加到該次部署。在 dashboard 修改值不會影響正在運行的部署。
- **針對 branch 的 preview 值。** Preview 變數可以只針對一個 Git branch，例如為 `staging` 使用另一個資料庫。
- **變數類型。** Vercel 現在使用 **Config** 和 **Secret**。Secret 的值只能寫入：任何人都無法在 dashboard 或 CLI 讀回。這個類型以前叫 "Sensitive"。API key 和資料庫密碼請用 Secret。
- **大小限制。** 一次部署的所有變數合共上限為 64 KB。

把 Development 的值拉到本機的 `.env.local` 檔案：

```bash
vercel link
vercel env pull
```

如果變數是 Secret，`vercel env pull` 無法取得它的值，會改為寫入一個佔位值。你亦可以不寫檔案，直接把變數注入單一指令：`vercel env run -- npm run dev`。

用 CLI 加入變數：

```bash
vercel env add DATABASE_URL --environment production --type secret
```

`--environment` 和 `--git-branch` 選項需要 Vercel CLI 64.6.0 或以上。如果省略 `--type`，CLI 會為 Production 和 Preview 選 Secret，為 Development 或帶公開前綴的名稱選 Config。

**瀏覽器曝光。** 框架前綴決定哪些變數會在建置時內嵌到用戶端 JavaScript：

- Next.js：`NEXT_PUBLIC_*`。只有像 `process.env.NEXT_PUBLIC_API_URL` 這樣的字面引用會被內嵌。像 `process.env[name]` 這樣的動態查找不會。
- Vite 和 Vue：`VITE_*`，透過 `import.meta.env` 讀取。
- Nuxt：`runtimeConfig.public` 下的值。

任何帶這些前綴的值都會出現在每位訪客下載的 bundle 中。永遠不要把 secret 放在公開前綴後面。

## Vercel CLI 工作流程

用 `npm i -g vercel` 安裝 CLI。2026 年 12 月 npm 上的最新版本是 69.10.0，而這個 npm 套件需要 Node.js 22 或以上。

| 指令 | 作用 |
| --- | --- |
| `vercel link` | 把本機資料夾連結到 Vercel 專案，並寫入 `.vercel/project.json` |
| `vercel` | 把目前資料夾部署為 preview 部署 |
| `vercel --prod` | 部署到正式環境 |
| `vercel pull` | 把專案設定和環境變數下載到 `.vercel/` |
| `vercel build` | 在本機執行建置，並寫入 `.vercel/output` |
| `vercel deploy --prebuilt` | 上載現有的 `.vercel/output`，不在 Vercel 上建置 |
| `vercel env pull` | 把 Development 變數寫入 `.env.local` |
| `vercel promote <url>` | 把正式網域指向一個現有的部署 |
| `vercel rollback` | 把正式環境 rollback 到之前的部署 |

把 `.vercel` 加入 `.gitignore`。它保存專案 ID 和拉下來的環境變數值。

`vercel pull`、`vercel build` 加 `vercel deploy --prebuilt` 這三個指令是最重要的組合。建置在你的電腦或 CI runner 上進行，所以你的原始碼和建置用的 secret 都不需要上載到 Vercel 的建置步驟。

## 使用 GitHub Actions 做 CI

大部分專案用 Git 整合已經足夠。當你需要測試、掃描或審批來把關部署，或者你的 Git 平台不受支援時，才用自己的 CI。

**步驟 1. 建立憑證。** 在你的 Vercel 帳戶設定建立 access token。在本機執行一次 `vercel link`，然後從 `.vercel/project.json` 讀取 `orgId` 和 `projectId`。把它們存為 GitHub secret `VERCEL_TOKEN`、`VERCEL_ORG_ID` 和 `VERCEL_PROJECT_ID`。用環境變數傳入 token，不要用 `--token`，這樣它就不會出現在 process 列表或 log 中。

**步驟 2. 避免重複部署。** 如果由 CI 部署，就停用 Git 部署，以免 Vercel 再建置同一個 commit：

```json
{
  "git": {
    "deploymentEnabled": false
  }
}
```

**步驟 3. Preview 工作流程。**

```yaml
# .github/workflows/preview.yml
name: Deploy preview to Vercel
on:
  push:
    branches-ignore: [main]
permissions:
  contents: read
jobs:
  deploy-preview:
    if: github.event.deleted == false
    runs-on: ubuntu-latest
    environment: preview
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: actions/setup-node@48b55a011bda9f5d6aeb4c2d9c7362e8dae4041e # v6.4.0
        with:
          node-version: 24
          cache: npm
      - run: npm install --global vercel@latest
      - name: Build and deploy preview
        env:
          VERCEL_TOKEN: ${{ secrets.VERCEL_TOKEN }}
          VERCEL_ORG_ID: ${{ secrets.VERCEL_ORG_ID }}
          VERCEL_PROJECT_ID: ${{ secrets.VERCEL_PROJECT_ID }}
        run: |
          vercel pull --yes --environment=preview --git-branch="$GITHUB_REF_NAME"
          vercel build
          vercel deploy --prebuilt --meta githubDeployment=1 --meta githubCommitRef="$GITHUB_REF_NAME"
```

**步驟 4. 正式環境工作流程。**

```yaml
# .github/workflows/production.yml
name: Deploy production to Vercel
on:
  push:
    branches: [main]
permissions:
  contents: read
jobs:
  deploy-production:
    if: github.event.deleted == false
    runs-on: ubuntu-latest
    environment: production
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: actions/setup-node@48b55a011bda9f5d6aeb4c2d9c7362e8dae4041e # v6.4.0
        with:
          node-version: 24
          cache: npm
      - run: npm install --global vercel@latest
      - name: Build and deploy production
        env:
          VERCEL_TOKEN: ${{ secrets.VERCEL_TOKEN }}
          VERCEL_ORG_ID: ${{ secrets.VERCEL_ORG_ID }}
          VERCEL_PROJECT_ID: ${{ secrets.VERCEL_PROJECT_ID }}
        run: |
          vercel pull --yes --environment=production
          vercel build --prod
          vercel deploy --prebuilt --prod
```

以上 action 的版本和 SHA 來自 Vercel 的 external pipelines 指南。照示範用 SHA 鎖定版本，再讓 Dependabot 更新。

注意事項：

- `vercel build` 和 `vercel deploy` 兩者都必須加 `--prod`。沒有加 `--prod` 的建置會使用 Preview 變數。
- 全新專案的第一次部署總是會去正式環境，即使沒有加 `--prod`。
- Ignored Build Step 設定只適用於 Git 整合的建置。在 CI 中，請改為在工作流程內跳過該 job。
- 如果開啟了 Deployment Protection，而你的端對端測試要存取 preview URL，就使用 Protection Bypass for Automation，並在 `x-vercel-protection-bypass` header 中傳送它的 secret。

## 自訂網域與 DNS

在 **Project Settings > Domains** 或用 `vercel domains add example.com` 加入網域。然後把 DNS 指向 Vercel。做法取決於網域的類型：

| 網域 | 記錄 | 原因 |
| --- | --- | --- |
| Apex，例如 `example.com` | `A` 記錄指向 Vercel 顯示的 IP | DNS 不容許在 zone apex 使用 CNAME |
| 子網域，例如 `app.example.com` | `CNAME` 指向 Vercel 顯示的專案專屬目標 | Vercel 可以在 CNAME 背後更換 IP，而你不用改 DNS |
| 兩者皆可 | 使用 Vercel nameserver | Vercel 管理所有記錄，包括 wildcard 憑證 |

從 dashboard 複製準確的記錄值。Vercel 現在會發出專案專屬的 CNAME 目標，所以不要重用舊網誌文章中的目標。

加入 apex 網域時，Vercel 會建議同時加入 `www`，並把其中一個 redirect 到另一個。選定一個標準主機名稱，讓搜尋引擎只看到一個網站。

如果該網域已被另一個 Vercel 帳戶使用，Vercel 會要求你加入一條 `TXT` 記錄來證明擁有權。DNS 解析成功後，TLS 憑證會自動發出。

## Deployment Protection 與 Preview 存取

如果 preview URL 連接到含有逼真資料的 staging 資料庫，就不要讓它們公開。這些 URL 會經 pull request 留言、聊天訊息和瀏覽器歷史紀錄外洩。

**範圍：**

- **Standard Protection** 保護正式網域以外的所有部署。這是建議的預設值，所有方案都可用。
- **All Deployments** 連正式 URL 也一併保護，適用於內部應用程式。

**方法：**

- **Vercel Authentication**：訪客必須用有你團隊存取權的帳戶登入 Vercel。所有方案。
- **Password Protection**：共用密碼。Pro 上是按專案收費的附加功能，Enterprise 已包含。
- **Trusted IPs** 和 **Passport**：Enterprise。

要注意：使用 Standard Protection 時，`VERCEL_URL` 中產生的部署 URL 也會受保護。伺服器程式如果透過 `https://$VERCEL_URL/api/...` 呼叫自己的 API，會得到登入頁面而不是 JSON。請用相對 URL，或直接呼叫 function 的程式碼。

## Instant Rollback 與 Promote

因為部署是不可變的，rollback 不會重新建置任何東西。它只是把正式網域移到較舊的部署。

```bash
# Roll back to the previous production deployment
vercel rollback

# Put a specific deployment back into production
vercel promote https://my-app-abc123.vercel.app
```

Rollback 之後，Vercel 會關閉正式環境的自動網域指派。新的 push 到 `main` 仍然會建置，但在你 promote 其中一個之前不會上線。這可以防止有問題的修正意外取代你安全的 rollback。準備好恢復時，就 promote 一個部署。

Hobby 只能 rollback 到緊接的上一個正式部署。在 Pro 和 Enterprise，任何曾經在正式網域上的部署都可以選擇。

要分階段發佈，可以先建置到正式環境但不移動網域，測試後再 promote：

```bash
vercel --prod --skip-domain
vercel promote https://my-app-def456.vercel.app
```

Vercel 亦提供 Rolling Releases，先把一小部分流量送到新部署，再 promote 給所有人。Pro（一個專案）和 Enterprise 可用。

## Monorepo

在 monorepo 中，為每個應用程式建立一個 Vercel 專案，並把 **Root Directory** 設為該應用程式的資料夾，例如 `apps/web`。每個專案獨立建置。

- Vercel 會自動跳過 commit 沒有改動的專案的建置。
- 執行 `vercel link` 後，在 repository 根目錄執行 CLI 指令，讓 CLI 找到正確的專案。
- 配合 Turborepo，Vercel 上的 remote caching 可以在不同專案和 CI 執行之間重用建置輸出。

## Log 與可觀測性

- **Build log** 在每個部署頁面上。部署失敗時先看它。
- **Runtime log** 顯示 function 輸出和請求詳情。保留時間很短：Hobby 1 小時，Pro 1 日，Enterprise 3 日，使用 Observability Plus 則為 30 日。
- **Observability 分頁** 提供 Vercel Functions、CDN 請求、middleware、外部 API 和 ISR 的視圖。
- **Drains** 把 log 和其他遙測資料轉送到你自己的工具或端點作長期保存。Drains 在 Pro 和 Enterprise 可用。

由於保留時間短，我把 Vercel log 當作即時除錯工具，需要保留的都送到 drain。

## 限制與費用

不要根據網誌文章（包括這篇）中的數字來設計系統。請查看這些頁面：

- [Limits](https://vercel.com/docs/limits)：每日部署次數、建置時間、function 執行時間、bundle 大小等。
- [Function limits](https://vercel.com/docs/functions/limitations)：記憶體、執行時間、payload 大小。
- [Pricing](https://vercel.com/docs/pricing)：按用量計費，包括 active CPU、記憶體、數據傳輸和請求。

以下幾項會影響架構，數字以 2026 年 12 月列出的為準：

- 使用 Fluid compute 時，function 預設的最長執行時間是 300 秒。Pro 和 Enterprise 可以提高到 800 秒。
- 一個 function bundle 最大可以是未壓縮 250 MB。
- Hobby 是給個人專案的免費方案。Hobby 團隊超出包含的用量時，Vercel 可以暫停它。在 Hobby 上運行商業專案之前，請先閱讀 [Hobby 方案頁面](https://vercel.com/docs/plans/hobby)和 Vercel 的條款。

在 Pro 上，用 Spend Management 設定預算。它可以通知你、呼叫 webhook 或暫停部署，讓流量高峰或重試迴圈不會變成意外的帳單。

## 何時不應使用 Vercel

Vercel 很適合請求與回應式的 web 應用程式。當工作負載像一個長時間運行的伺服器時，它就不太適合：

- **長時間運行的程序**，例如 queue consumer、執行數小時的排程器，或影片編碼。Functions 有最長執行時間。
- **長時間的連線。** Vercel Functions 現在在所有方案中配合 Fluid compute 支援 WebSocket，但當 function 到達最長執行時間時連線會關閉。你需要重新連線的邏輯，而有數千個閒置 socket 的聊天伺服器放在真正的伺服器上會更容易。
- **繁重的背景工作。** `waitUntil` 只適合簡短的後續工作。多步驟的工作可以考慮 Vercel Workflows，或把 worker 放到其他地方運行。
- **資料駐留或私有網絡需求**，而可用區域或方案無法滿足。中國內地沒有任何區域。
- **可預測的大流量**，此時預留的 container 會比按用量計費便宜。

我常用的分工：前端和輕量 API 放在 Vercel，長時間運行的服務放在 container。Container 方面請看 [EKS vs ECS](/docs/cloud/aws/compute/eks-vs-ecs)。

## 常見陷阱

- **預設區域是 `iad1`。** 設定 `hkg1` 或靠近你資料庫的區域，否則每次查詢都要橫越大洋。
- **SPA 重新整理時出現 404。** 為 history mode 路由加入 `index.html` rewrite。
- **修改環境變數後，重新部署前不會生效。**
- **Preview 使用 Preview 變數。** 讓 preview 指向正式資料庫是常見而且痛苦的錯誤。
- **`NEXT_PUBLIC_` 和 `VITE_` 的值是公開的。** 它們在建置時被寫入 bundle。
- **Fluid compute 下的共用狀態。** 一個 instance 服務並行請求，所以全域變數會在用戶之間洩漏。
- **`express.static()` 會被忽略。** 請用 `public/`。
- **重複部署。** 如果由 CI 部署，把 `git.deploymentEnabled` 設為 `false`。
- **Rollback 會暫停自動 promote。** 修正後記得再 promote。
- **`VERCEL_URL` 受保護。** 在 Standard Protection 下，呼叫自己的請求會失敗。
- **Node.js 版本。** Vercel 支援 Node.js 26.x（預設）、24.x 和 22.x。在 `package.json` 用 `engines.node` 鎖定版本，以免平台預設值改變時措手不及。
- **Log 保留時間短。** 在需要之前先加入 drain。

## 參考資料

- [Vercel Docs: Builds](https://vercel.com/docs/builds)
- [Vercel Docs: Fluid compute](https://vercel.com/docs/fluid-compute)
- [Vercel Docs: Regions](https://vercel.com/docs/regions)
- [Vercel Docs: Configuring regions for Vercel Functions](https://vercel.com/docs/functions/configuring-functions/region)
- [Vercel Docs: Git deployments](https://vercel.com/docs/git)
- [Vercel Docs: Static configuration with vercel.json](https://vercel.com/docs/project-configuration/vercel-json)
- [Vercel Docs: Rewrites](https://vercel.com/docs/routing/rewrites)
- [Vercel Docs: Redirects](https://vercel.com/docs/routing/redirects)
- [Vercel Docs: Next.js on Vercel](https://vercel.com/docs/frameworks/full-stack/nextjs)
- [Vercel Docs: Vite on Vercel](https://vercel.com/docs/frameworks/frontend/vite)
- [Vercel Docs: Nuxt on Vercel](https://vercel.com/docs/frameworks/full-stack/nuxt)
- [Vercel Docs: Express on Vercel](https://vercel.com/docs/frameworks/backend/express)
- [Vercel Docs: NestJS on Vercel](https://vercel.com/docs/frameworks/backend/nestjs)
- [Vercel Docs: Environment variables](https://vercel.com/docs/environment-variables)
- [Vercel Docs: Sensitive environment variables](https://vercel.com/docs/environment-variables/sensitive-environment-variables)
- [Vercel Docs: Framework environment variables](https://vercel.com/docs/environment-variables/framework-environment-variables)
- [Vercel Docs: Vercel CLI](https://vercel.com/docs/cli)
- [Vercel Docs: Using Vercel with external CI/CD pipelines](https://vercel.com/docs/git/external-pipelines)
- [Vercel Docs: Adding and configuring a custom domain](https://vercel.com/docs/domains/working-with-domains/add-a-domain)
- [Vercel Docs: Deployment Protection](https://vercel.com/docs/deployment-protection)
- [Vercel Docs: Instant Rollback](https://vercel.com/docs/instant-rollback)
- [Vercel Docs: Promoting a deployment](https://vercel.com/docs/deployments/promoting-a-deployment)
- [Vercel Docs: Monorepos](https://vercel.com/docs/monorepos)
- [Vercel Docs: Runtime logs](https://vercel.com/docs/logs/runtime)
- [Vercel Docs: Limits](https://vercel.com/docs/limits)
- [Vercel Docs: Vercel Functions limitations](https://vercel.com/docs/functions/limitations)
- [Vercel Docs: Pricing](https://vercel.com/docs/pricing)
- [Vercel Docs: Hobby plan](https://vercel.com/docs/plans/hobby)
- [Vercel Docs: Spend Management](https://vercel.com/docs/spend-management)
- [Vercel Docs: Drains](https://vercel.com/docs/drains)
- [Vercel Docs: Rolling Releases](https://vercel.com/docs/rolling-releases)
- [Vercel Docs: WebSockets](https://vercel.com/docs/functions/websockets)
- [Vercel Docs: Supported Node.js versions](https://vercel.com/docs/functions/runtimes/node-js/node-js-versions)
- [npm registry: vercel latest version](https://registry.npmjs.org/vercel/latest)
