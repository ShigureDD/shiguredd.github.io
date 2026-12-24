---
sidebar_position: 3
description: "Next.js 16 App Router 實用筆記：Server Components 與 Client Components、路由、Cache Components 與 use cache、Server Actions、Route Handlers、proxy.ts、測試，以及用 standalone 輸出和 Docker 自行託管。"
author: ShigureDD
tags: [React, Next.js, Containers, Testing]
keywords:
  - nextjs
  - nextjs 16
  - nextjs app router
  - react server components
  - use cache
  - cache components
  - server actions
  - route handlers
  - proxy.ts
  - nextjs standalone docker
last_update:
  date: 2026/12/25 GMT+8
  author: ShigureDD
---

# Next.js

Next.js 是一個 React 框架。它在 React 之上加入以檔案為基礎的路由、伺服器端渲染、資料快取及建置流程。App Router 是目前的路由器。它建基於 React Server Components，所以大部分程式碼預設在伺服器上執行，只有互動部分才會把 JavaScript 傳送到瀏覽器。

本頁是 Next.js 16 配合 App Router 的工程筆記。內容圍繞一個小程式：文章列表、文章詳細頁、建立文章的表單、一個 JSON 端點，以及一個 Docker image。每一節都會解釋預設行為背後的原因，以及常見的出錯位置。

如果你在比較不同框架，可參考同系列的 [Vue.js](/docs/programming-langauge/javascript/vuejs) 及 [NestJS](/docs/programming-langauge/javascript/nestjs) 筆記。

## 目前版本

| 項目 | 版本 | 備註 |
| --- | --- | --- |
| Next.js | 16.5.3 | npm 上的 `latest`，於 2026-12-17 發佈。Next.js 16.5 於 2026-12-02 公佈。 |
| create-next-app | 16.5.3 | 與 `next` 一同發佈。 |
| React | 19.3 | Next.js 16.4 附帶 React 19.3。App Router 內部使用 React canary 版本。npm 上 `react` 的 `latest` 是 19.3.1。 |
| Node.js | 20.9 或以上 | Next.js 16 的最低要求。官方 Docker 範例使用 `node:24.13.0-slim`。 |
| TypeScript | 5.1 或以上 | Next.js 16 的最低要求。 |
| Zod | 4.6.7 | 下文用於表單驗證。npm 上的 `latest`。 |

已於 2026 年 12 月對照官方文件及 npm registry 核實。

:::warning
快取機制在 Next.js 14、15 及 16 之間改動很大。網上很多文章和解答描述的是舊模式。如果某段程式碼使用 `export const dynamic`、`fetch(url, { cache: 'force-cache' })` 或 `unstable_cache`，它是為舊模式而寫的。本頁使用 Cache Components，新專案預設已啟用。
:::

## 建立專案

```bash
npx create-next-app@latest my-app --yes
cd my-app
npm run dev
```

`--yes` 會接受所有預設值。在 16.5.3 中，預設是 TypeScript、ESLint、Tailwind CSS、App Router、Turbopack、`@/*` import alias、不使用 `src/` 資料夾，並啟用 Cache Components。提示中亦可選擇 Biome 或不使用 linter 來代替 ESLint。

從 15 升級過來的人常會被 Next.js 16 的兩項改動嚇到：

- Turbopack 是 `next dev` 及 `next build` 的預設 bundler。自訂 `webpack` 設定會刻意令 `next build` 失敗。遷移期間可傳入 `--webpack` 改用 webpack。
- `next lint` 已移除，`next build` 亦不再執行 lint。產生出來的 `lint` script 會直接呼叫 `eslint`。

### 專案結構

```text
my-app/
  app/
    layout.tsx          # root layout, must render html and body
    page.tsx            # route /
    globals.css
    api/
      posts/
        route.ts        # Route Handler: GET /api/posts
    posts/
      page.tsx          # route /posts
      actions.ts        # Server Actions
      new/
        page.tsx        # route /posts/new
        post-form.tsx   # Client Component
      [id]/
        page.tsx        # route /posts/:id
        not-found.tsx
        error.tsx
  lib/
    db.ts               # data access
  public/               # served as-is from /
  proxy.ts              # optional, runs before routing
  next.config.ts
  .env.local            # not committed
```

只有包含 `page.tsx` 或 `route.ts` 的資料夾才會成為公開路由。`app/` 內其他檔案保持私有，所以可以把元件和輔助函式放在使用它們的路由旁邊。

### 設定

```ts
// next.config.ts
import type { NextConfig } from 'next'

const nextConfig: NextConfig = {
  output: 'standalone',
  cacheComponents: true,
  partialPrefetching: true,
}

export default nextConfig
```

`cacheComponents` 會啟用下文描述的快取模式。官方文件要求同時設定 `partialPrefetching`，不設定會輸出警告。兩個選項都計劃在下一個主要版本變成永遠啟用。`output: 'standalone'` 是為 Docker 一節而設，不影響開發。

## Server Components 與 Client Components

`app/` 內每個元件都是 Server Component，除非它的模組，或匯入它的模組，以 `'use client'` 開頭。

Server Components 只在伺服器上執行。它們可以是 `async`，可以讀取檔案、查詢資料庫及讀取密鑰。它們的程式碼永遠不會到達瀏覽器。Client Components 會先在伺服器上渲染出第一份 HTML，然後在瀏覽器中 hydrate。只有它們可以使用 state、effect、事件處理器及瀏覽器 API。

經驗法則：資料讀取留在 Server Components，並把 `'use client'` 推到最小的互動葉節點。像 [useState](/docs/react/useState) 這類 state 只在這個邊界之下才能運作。

`'use client'` 標記的是一條邊界，而不是單一元件。被標記模組所匯入的一切都會成為用戶端 bundle 的一部分。如果 Server Components 以 `children` 或其他 props 傳入，Client Component 仍然可以渲染它們。

```tsx
// app/posts/like-button.tsx
'use client'

import { useState } from 'react'

export function LikeButton({ initialLikes }: { initialLikes: number }) {
  const [likes, setLikes] = useState(initialLikes)
  return <button onClick={() => setLikes(likes + 1)}>Likes: {likes}</button>
}
```

邊界上有兩點要注意：

- 由 Server Component 傳給 Client Component 的 props 會被序列化到 RSC payload，並嵌入 HTML。只傳用戶端需要的欄位。傳入整筆用戶記錄會把每個欄位都洩漏到瀏覽器。
- Props 必須可序列化。普通物件、陣列、字串、數字、Date、Promise 及 Server Actions 都可以。Class instance 及一般函式則不行。

在絕不能被打包到用戶端的模組頂部加上 `import 'server-only'`，例如你的資料存取層。如果 Client Component 意外匯入它們，建置便會失敗。

## 路由

`app/` 下的資料夾結構就是 URL 結構。特殊檔名決定一個 segment 的行為。

| 檔案 | 用途 |
| --- | --- |
| `layout.tsx` | 包住子 segment 的共用 UI。導航時保持掛載。 |
| `page.tsx` | 令該 segment 可以公開存取。 |
| `loading.tsx` | 以此 fallback 用 Suspense 邊界包住頁面。 |
| `error.tsx` | 該 segment 的錯誤邊界。必須是 Client Component。 |
| `not-found.tsx` | 呼叫 `notFound()` 時渲染。 |
| `global-error.tsx` | 捕捉 root layout 中的錯誤。必須自行渲染 html 及 body。 |
| `route.ts` | Route Handler。不能與 `page.tsx` 放在同一個 segment。 |
| `default.tsx` | Parallel route slot 的 fallback。Next.js 16 中每個 slot 都必須有。 |

### 動態 segment

| 資料夾 | 匹配 | `params` |
| --- | --- | --- |
| `app/posts/[id]` | `/posts/1` | `{ id: '1' }` |
| `app/shop/[...slug]` | `/shop/a/b` | `{ slug: ['a', 'b'] }` |
| `app/shop/[[...slug]]` | `/shop` 及 `/shop/a/b` | `/shop` 時為 `{ slug: undefined }` |

`params` 及 `searchParams` 都是 Promise。Next.js 15 把它們改為非同步，並保留相容層。Next.js 16 移除了相容層，所以必須 `await`。`cookies()`、`headers()` 及 `draftMode()` 亦一樣。TypeScript 會得到全域輔助型別 `PageProps`、`LayoutProps` 及 `RouteContext`，於 `next dev`、`next build` 或 `next typegen` 期間產生。

### Route groups

用括號包住的資料夾，例如 `app/(marketing)/about/page.tsx`，可用來整理檔案而不會加入 URL segment。URL 仍然是 `/about`。可用 group 為不同區域提供不同 layout，例如 `(marketing)` 及 `(dashboard)` 各自有自己的 `layout.tsx`。

### 範例頁面

資料層是一個記憶體內的陣列，所以範例不需要資料庫也能執行。之後可換成你的 ORM。

```ts
// lib/db.ts
import 'server-only'

export type Post = { id: string; title: string; body: string }

const posts: Post[] = [
  { id: '1', title: 'Hello Next.js', body: 'First post.' },
  { id: '2', title: 'Cache Components', body: 'Second post.' },
]

export async function listPosts(): Promise<Post[]> {
  return posts
}

export async function findPost(id: string): Promise<Post | undefined> {
  return posts.find((p) => p.id === id)
}

export async function insertPost(title: string, body: string): Promise<Post> {
  const post = { id: String(posts.length + 1), title, body }
  posts.push(post)
  return post
}
```

```tsx
// app/posts/page.tsx
import Link from 'next/link'
import { cacheLife, cacheTag } from 'next/cache'
import { listPosts } from '@/lib/db'

async function getPosts() {
  'use cache'
  cacheLife('hours')
  cacheTag('posts')
  return listPosts()
}

export default async function PostsPage() {
  const posts = await getPosts()
  return (
    <main>
      <h1>Posts</h1>
      <Link href="/posts/new">New post</Link>
      <ul>
        {posts.map((post) => (
          <li key={post.id}>
            <Link href={`/posts/${post.id}`}>{post.title}</Link>
          </li>
        ))}
      </ul>
    </main>
  )
}
```

```tsx
// app/posts/[id]/page.tsx
import { Suspense } from 'react'
import { notFound } from 'next/navigation'
import { findPost } from '@/lib/db'

export default function PostPage({ params }: PageProps<'/posts/[id]'>) {
  return (
    <Suspense fallback={<p>Loading post...</p>}>
      <Post params={params} />
    </Suspense>
  )
}

async function Post({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const post = await findPost(id)
  if (!post) notFound()
  return (
    <article>
      <h1>{post.title}</h1>
      <p>{post.body}</p>
    </article>
  )
}
```

```tsx
// app/posts/[id]/not-found.tsx
export default function NotFound() {
  return <p>That post does not exist.</p>
}
```

詳細頁會讀取 `params`，這屬於請求資料。在 Cache Components 下，請求資料必須在 Suspense 邊界內讀取。在該 segment 放一個 `loading.tsx` 檔案，可以為整個頁面做到同樣效果。

## 資料讀取與快取

### 預設值如何改變

| 版本 | 預設 |
| --- | --- |
| 14 | `fetch` 結果、`GET` Route Handlers 及用戶端導航預設會被快取。你需要主動停用。 |
| 15 | 三者都改為預設不快取。你要用 `cache: 'force-cache'`、route segment config 或 `unstable_cache` 主動啟用。Page segment 的用戶端 router `staleTime` 變成 0。 |
| 16 | `cacheComponents` 成為穩定的頂層選項，新專案預設啟用。在你以 `'use cache'` 標記之前，一切都是動態的。關閉 `cacheComponents` 時仍然沿用 15 的模式。 |

方向很清楚：快取由隱含及以 `fetch` 為單位，轉為明確及以函式為單位。在 Cache Components 下，資料庫呼叫與 `fetch` 的處理方式相同。除非你指明，否則兩者都不會被快取。

### Cache Components 模式

建置時，Next.js 會預先渲染每個路由，直至遇到無法預先知道的東西。能渲染的部分成為靜態外殼。其餘部分必須放在 Suspense 邊界內，並於請求時串流。如果在 Suspense 之外讀取未快取或請求資料，開發模式的 overlay 會標示為 blocking route。

三類工作：

- **純計算及 import。** 永遠屬於靜態外殼。
- **未快取的 I/O**，例如資料庫查詢及 `fetch`。每次請求都會執行。用 Suspense 包住，或把它快取。
- **請求資料**，例如 `cookies()`、`headers()`、`params` 及 `searchParams`。永遠按請求處理。必須放在 Suspense 內。

用 `'use cache'` 標記函式、元件或檔案，即可快取其輸出。參數，包括從 closure 捕獲的變數，會成為快取鍵的一部分。參數及回傳值必須可序列化。

```ts
import { cacheLife, cacheTag } from 'next/cache'

export async function getProduct(id: string) {
  'use cache'
  cacheLife('days')
  cacheTag(`product-${id}`)
  const res = await fetch(`https://api.example.com/products/${id}`)
  return res.json()
}
```

`cacheLife` 接受一個 profile 名稱。每個 profile 設定三個時間：`stale` 是用戶端可不經詢問重用該值的時間，`revalidate` 是伺服器在背景更新它的時間，`expire` 是過期值不能再被提供的時間。

| Profile | stale | revalidate | expire |
| --- | --- | --- | --- |
| `default` | 5 分鐘 | 15 分鐘 | 永不 |
| `seconds` | 30 秒 | 1 秒 | 1 分鐘 |
| `minutes` | 5 分鐘 | 1 分鐘 | 1 小時 |
| `hours` | 5 分鐘 | 1 小時 | 1 日 |
| `days` | 5 分鐘 | 1 日 | 1 星期 |
| `weeks` | 5 分鐘 | 1 星期 | 30 日 |
| `max` | 5 分鐘 | 30 日 | 1 年 |

非常短的壽命，例如 `seconds` 或 `expire` 少於 5 分鐘，會被排除在預先渲染之外，並於請求時解析。

常令人中招的規則：

- 快取範圍內不能呼叫 `cookies()`、`headers()` 或讀取 `searchParams`，即使經由它呼叫的輔助函式也不行。請在外面讀取，再以參數傳入。在動態路由上，這個錯誤可能通過 `next build`，到 `next start` 才出現。
- `Math.random()`、`Date.now()` 及 `new Date()` 會中止預先渲染。呼叫 `next/cache` 的 `await io()`，或如果程式必須等待真正的請求，呼叫 `next/server` 的 `await connection()`，並用 Suspense 包住該元件。
- 預設快取處理器是每個伺服器實例各自的記憶體。在 serverless 或多個容器上，每個實例都有自己的副本。如有需要，使用 `'use cache: remote'` 配合共用快取處理器。`'use cache: private'` 的輸出不會跨請求儲存在伺服器快取中；只有用戶端路由器會按用戶保留它。

### 重新驗證

```ts
import { revalidatePath, revalidateTag, updateTag } from 'next/cache'

updateTag('posts')            // Server Actions only. Expires now. The next read waits for fresh data.
revalidateTag('posts', 'max') // Server Actions and Route Handlers. Serves stale while refreshing.
revalidatePath('/posts')      // Invalidates by path instead of tag.
```

用戶修改自己的資料後用 `updateTag`，讓他們立即看到變更。Webhook 及背景更新可接受短暫過期時，用帶 profile 的 `revalidateTag`。在 Next.js 16 中，只傳一個參數呼叫 `revalidateTag` 已被棄用。

## Server Actions 與表單

Server Action 是以 `'use server'` 標記的 async 函式。Next.js 會為它提供一個端點，並在表單提交時以 POST 呼叫它。表單在 JavaScript 載入前已可運作，action 回傳後 React 會更新頁面。

```bash
npm install zod
```

```ts
// app/posts/actions.ts
'use server'

import { updateTag } from 'next/cache'
import { redirect } from 'next/navigation'
import { z } from 'zod'
import { insertPost } from '@/lib/db'

const PostSchema = z.object({
  title: z.string().trim().min(3, 'Title needs at least 3 characters'),
  body: z.string().trim().min(1, 'Body is required'),
})

export type FormState = {
  errors?: { title?: string[]; body?: string[] }
  values?: { title: string; body: string }
}

export async function createPost(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  // Server Actions are public endpoints. Check auth here, for example:
  // const session = await verifySession()

  const values = {
    title: String(formData.get('title') ?? ''),
    body: String(formData.get('body') ?? ''),
  }
  const parsed = PostSchema.safeParse(values)
  if (!parsed.success) {
    return { errors: z.flattenError(parsed.error).fieldErrors, values }
  }

  const post = await insertPost(parsed.data.title, parsed.data.body)
  updateTag('posts')
  redirect(`/posts/${post.id}`)
}
```

```tsx
// app/posts/new/post-form.tsx
'use client'

import { useActionState } from 'react'
import { createPost, type FormState } from '../actions'

const initialState: FormState = {}

export function PostForm() {
  const [state, formAction, pending] = useActionState(createPost, initialState)

  return (
    <form action={formAction}>
      <label>
        Title
        <input name="title" defaultValue={state.values?.title} />
      </label>
      {state.errors?.title && <p>{state.errors.title[0]}</p>}

      <label>
        Body
        <textarea name="body" defaultValue={state.values?.body} />
      </label>
      {state.errors?.body && <p>{state.errors.body[0]}</p>}

      <button type="submit" disabled={pending}>
        {pending ? 'Saving...' : 'Create'}
      </button>
    </form>
  )
}
```

```tsx
// app/posts/new/page.tsx
import { PostForm } from './post-form'

export default function NewPostPage() {
  return (
    <main>
      <h1>New post</h1>
      <PostForm />
    </main>
  )
}
```

為何這樣設計：

- `useActionState` 會把 action 的簽名改為 `(prevState, formData)`。回傳的 state 會把驗證錯誤帶回表單，而不用拋出例外。
- Action 完成後，React 會重設非受控欄位。回傳 `values` 並使用 `defaultValue`，可在驗證失敗時保留用戶輸入的內容。
- 驗證在伺服器上執行。用戶端檢查只是方便用戶，因為任何人都可以直接呼叫 action 端點。
- `updateTag('posts')` 會令快取的列表過期，被重新導向的用戶便能看到新文章。
- `redirect()` 內部會拋出例外。請最後才呼叫，並且不要放在任何 `try` 區塊內。

其他輔助工具：`react-dom` 的 `useFormStatus` 可讀取父表單的 pending 狀態，`useOptimistic` 可在伺服器確認前先顯示結果，`action.bind(null, id)` 可傳入額外參數。

## 錯誤處理

預期錯誤與非預期錯誤要分開處理。

- **預期錯誤**，例如驗證失敗，是回傳值。上面的表單用 `useActionState` 做到這一點。
- **資源不存在** 時呼叫 `notFound()`，它會渲染最近的 `not-found.tsx`。
- **非預期錯誤** 會被拋出，並由最近的 `error.tsx` 捕捉。這是 Next.js 為每個 segment 接好的 React [錯誤邊界](/docs/react/errorBoundary)。

```tsx
// app/posts/[id]/error.tsx
'use client'

import { useEffect } from 'react'

export default function ErrorPage({
  error,
  retry,
}: {
  error: unknown
  retry: () => void
}) {
  useEffect(() => {
    console.error(error)
  }, [error])

  return (
    <div>
      <h2>Could not load this post.</h2>
      <button onClick={() => retry()}>Try again</button>
    </div>
  )
}
```

目前的官方文件把復原用的 prop 命名為 `retry`，並把 `error` 型別定為 `unknown`。較舊的範例使用 `reset`。請以你正在使用的版本為準。

錯誤邊界不會捕捉事件處理器內，或渲染後非同步程式碼中拋出的錯誤。請自行捕捉，並用 [useState](/docs/react/useState) 把訊息存入 state。Next.js 16.3 加入了 `next/error` 的 `catchError`，用於元件層級的邊界，而且不會吞掉 `notFound()` 或 `redirect()`。

## Route Handlers

`route.ts` 檔案匯出以 HTTP 方法命名的函式。它們接收 Web `Request` 並回傳 Web `Response`。支援的方法有 `GET`、`POST`、`PUT`、`PATCH`、`DELETE`、`HEAD` 及 `OPTIONS`。其他方法會得到 405。

```ts
// app/api/posts/route.ts
import { cacheLife, cacheTag } from 'next/cache'
import { listPosts } from '@/lib/db'

async function getPosts() {
  'use cache'
  cacheLife('hours')
  cacheTag('posts')
  return listPosts()
}

export async function GET() {
  return Response.json(await getPosts())
}
```

```ts
// app/api/posts/[id]/route.ts
import type { NextRequest } from 'next/server'
import { findPost } from '@/lib/db'

export async function GET(_req: NextRequest, ctx: RouteContext<'/api/posts/[id]'>) {
  const { id } = await ctx.params
  const post = await findPost(id)
  if (!post) return Response.json({ error: 'Not found' }, { status: 404 })
  return Response.json(post)
}
```

在 Cache Components 下，`GET` handler 遵循與頁面相同的規則。如果它不讀取未快取或請求資料，便會被預先渲染。`'use cache'` 不能直接放在 handler 主體內，所以要像上面一樣放到輔助函式。其他方法永遠不會被快取。沒有 Cache Components 時，自 Next.js 15 起 `GET` handler 預設不快取，改用 `dynamic` segment export 控制。啟用 Cache Components 時不支援該 export。

何時用哪一個：來自自己 UI 的資料變更用 Server Actions。Webhook、公開 API、檔案下載，以及任何非 React 用戶端呼叫的東西，用 Route Handlers。連結到 Route Handler 時用普通的 anchor 標籤，而不是 `Link`。

## Proxy（前稱 middleware）

Next.js 16 把 `middleware.ts` 改名為 `proxy.ts`，匯出的函式亦改名為 `proxy`。`middleware.ts` 在 Edge runtime 下仍可運作，但已被棄用。`proxy.ts` 在 Node.js runtime 上執行。升級 codemod 會處理改名。

```ts
// proxy.ts
import { NextResponse, type NextRequest } from 'next/server'

export function proxy(request: NextRequest) {
  const hasSession = request.cookies.has('session')
  if (!hasSession && request.nextUrl.pathname.startsWith('/dashboard')) {
    return NextResponse.redirect(new URL('/login', request.url))
  }
  return NextResponse.next()
}

export const config = {
  matcher: ['/((?!api|_next/static|_next/image|favicon.ico).*)'],
}
```

每個專案只有一個 `proxy.ts`，放在根目錄或 `src/` 內。它在路由之前，對每個匹配的請求執行。用它做重新導向、rewrite、header，以及快速的樂觀檢查，例如「是否有 session cookie」。

不要把它當作唯一的授權層。它看到的是請求，而不是你的資料規則，而且 matcher 寫錯便可能跳過它。沒有 matcher 時，它亦會在靜態檔案及圖片最佳化請求上執行。`'use cache'` 及 `fetch` 快取在 proxy 內沒有效果。`matcher` 的值必須是常數，因為它們在建置時讀取。

## 渲染模式

舊的名稱仍然有用，但在 Cache Components 下，它們描述的是同一路由的不同部分，而不是整個路由。

| 模式 | 現在如何做到 |
| --- | --- |
| Static | 不讀取未快取或請求資料的程式碼，會在建置時預先渲染。 |
| Cached，ISR 風格 | `'use cache'` 配合 `cacheLife` 及 `cacheTag`。結果屬於靜態外殼，並在背景更新。`generateStaticParams` 會預先渲染已知的動態參數。 |
| Dynamic | 讀取請求資料，或在 Suspense 內進行未快取 I/O，會在請求時渲染。 |
| Streaming | 每個 Suspense 邊界，包括 `loading.tsx`，都會在內容就緒時串流。 |
| Partial Prerendering | 先送出靜態外殼，再串流動態部分。這是 Cache Components 的預設行為。`experimental.ppr` 旗標已於 Next.js 16 移除。 |

16.3 的發佈說明描述了 Cache Components 下未知動態參數的 ISR：用戶先得到 app shell，頁面再在背景升級。

Cache Components 需要 Node.js runtime。啟用前請從路由中移除任何 `export const runtime = 'edge'`。

Cache Components 下的請求及渲染流程：

```mermaid
flowchart TD
  A["Browser request"] --> B["proxy.ts (optional, Node.js runtime)"]
  B -->|"redirect or rewrite"| A
  B --> C["App Router matches segments"]
  C --> D{"Static shell prerendered?"}
  D -->|"yes"| E["Send static shell: layouts, cached use cache output, Suspense fallbacks"]
  D -->|"no"| F["Render Server Components at request time"]
  E --> G["Render dynamic holes: cookies, headers, params, uncached I/O"]
  F --> G
  G --> H["Stream RSC payload and HTML into Suspense boundaries"]
  H --> I["Browser hydrates Client Components ('use client')"]
  I --> J["Client navigation prefetches and reuses cached segments"]
  J --> C
```

## 圖片與字型

### next/image

```tsx
import Image from 'next/image'
import hero from './hero.png'

export function Hero() {
  return (
    <>
      <Image src={hero} alt="Hero" placeholder="blur" />
      <Image src="https://images.example.com/team.jpg" alt="Team" width={800} height={400} />
    </>
  )
}
```

```ts
// next.config.ts, images section
images: {
  remotePatterns: [
    { protocol: 'https', hostname: 'images.example.com', pathname: '/**' },
  ],
},
```

`next/image` 會調整尺寸、轉換為 WebP 等現代格式、延遲載入，並預留空間以避免版面移位。靜態 import 會自動提供 `width`、`height` 及模糊 placeholder。遠端圖片需要明確尺寸或 `fill`，而且必須符合 `remotePatterns`。Pattern 要盡量收窄，因為最佳化器會讀取任何符合的 URL。

Next.js 16 改變了幾項圖片預設值：`minimumCacheTTL` 由 60 秒改為 4 小時，`qualities` 預設為 `[75]`，帶 query string 的本地圖片需要 `images.localPatterns`，除非設定 `dangerouslyAllowLocalIP`，否則會阻擋最佳化本地 IP 位址的圖片，而 `images.domains` 已被棄用，改用 `remotePatterns`。

### next/font

```tsx
// app/layout.tsx
import { Geist } from 'next/font/google'
import './globals.css'

const geist = Geist({ subsets: ['latin'] })

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={geist.className}>
      <body>{children}</body>
    </html>
  )
}
```

`next/font` 會在建置時下載 Google Fonts，並從你自己的網域提供，所以瀏覽器永遠不會呼叫 Google。它亦會設定 fallback 字型度量以避免版面移位。自己的字型檔案用 `next/font/local`。優先使用可變字型。靜態字型需要明確指定 `weight`。

## 環境變數

Next.js 會把 `.env*` 檔案載入 `process.env`。查找次序如下，先找到者優先：

1. `process.env`
2. `.env.$(NODE_ENV).local`
3. `.env.local`（`NODE_ENV` 為 `test` 時略過）
4. `.env.$(NODE_ENV)`
5. `.env`

```bash
# .env.local
DATABASE_URL=postgres://app:<your-password>@db.example.com:5432/app
SESSION_SECRET=<your-session-secret>
NEXT_PUBLIC_SITE_URL=https://www.example.com
```

`NEXT_PUBLIC_` 規則：只有帶此前綴的變數才會到達瀏覽器程式碼，而且它們會在**建置**時以字串字面值內嵌。`next build` 之後，在執行時更改它們對用戶端程式碼毫無作用。一個只建置一次、由 staging 推廣到 production 的 Docker image 會保留 staging 的值。`process.env[name]` 這類動態查找永遠不會被內嵌。

沒有前綴的變數只限伺服器使用。如果某個值必須在執行時讀取，而不是固定在預先渲染結果中，請在 Server Component 內 `await connection()` 之後讀取。

在 Next.js 以外的測試及工具，例如 ORM 設定，可用 `@next/env` 的 `loadEnvConfig` 載入同一批檔案。

## 身份驗證模式草圖

官方文件建議在 production 使用身份驗證函式庫，其清單包括 NextAuth.js（Auth.js）、Better Auth 及 Clerk。無論選用哪一個，檢查都應分為三層。下面的草圖與官方文件一樣，用 `jose` 處理 session。用 `npm install jose` 安裝。

1. **Session。** 登入後在 Server Action 中設定一個加密、`httpOnly`、`secure`、`sameSite` 的 cookie。
2. **Proxy 中的樂觀檢查。** 及早把明顯未登入的用戶重新導向。它只讀取 cookie。見上面的 proxy 範例。
3. **資料存取層（DAL）。** 真正的檢查，緊貼資料。每個接觸受保護資料的頁面、Server Action 及 Route Handler 都要呼叫它。

```ts
// lib/session.ts
import 'server-only'
import { SignJWT, jwtVerify } from 'jose'

const key = new TextEncoder().encode(process.env.SESSION_SECRET)

export async function encrypt(payload: { userId: string }) {
  return new SignJWT(payload)
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('7d')
    .sign(key)
}

export async function decrypt(session: string | undefined = '') {
  try {
    const { payload } = await jwtVerify(session, key, { algorithms: ['HS256'] })
    return payload as { userId?: string }
  } catch {
    return null
  }
}
```

```ts
// lib/dal.ts
import 'server-only'
import { cache } from 'react'
import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { decrypt } from '@/lib/session'

export const verifySession = cache(async () => {
  const cookie = (await cookies()).get('session')?.value
  const session = await decrypt(cookie)
  if (!session?.userId) redirect('/login')
  return { userId: session.userId }
})
```

React `cache` 會在一次渲染中去除重複的檢查，所以在 layout 和頁面都呼叫它也只會解密一次。DAL 應回傳精簡的 DTO，而不是原始資料庫記錄，這樣密鑰便不會流入 Client Component 的 props。Layout 不會在每次導航時重新渲染，所以只在 layout 檢查並不能保護子頁面。

## 測試

按每個工具實際能執行的範圍劃分測試。

| 層級 | 工具 | 涵蓋範圍 |
| --- | --- | --- |
| 單元 | Vitest 或 Jest 配合 React Testing Library | 同步 Server Components、Client Components、純函式、Zod schema。 |
| 端對端 | Playwright | Async Server Components、Server Actions、導航、快取、串流。 |

Vitest 及 Jest 暫時不支援 `async` Server Components。官方文件建議用端對端測試覆蓋它們。

### Vitest

```bash
npm install -D vitest @vitejs/plugin-react jsdom @testing-library/react @testing-library/dom vite-tsconfig-paths @types/node@24
```

```ts
// vitest.config.mts
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tsconfigPaths from 'vite-tsconfig-paths'

export default defineConfig({
  plugins: [tsconfigPaths(), react()],
  test: {
    environment: 'jsdom',
  },
})
```

```tsx
// __tests__/like-button.test.tsx
import { expect, test } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { LikeButton } from '../app/posts/like-button'

test('increments likes', () => {
  render(<LikeButton initialLikes={1} />)
  fireEvent.click(screen.getByRole('button'))
  expect(screen.getByRole('button').textContent).toBe('Likes: 2')
})
```

Next.js 指南建議 Vitest 5 及 jsdom 31 在 Node.js 24 系列使用 24.15 或以上，比 Next.js 的最低要求更新。如使用 Node.js 20，或 22.22.2 之前的 Node.js 22，請鎖定較舊的 Vitest 及 jsdom 版本。jsdom 環境不會執行 App Router 的導航 runtime，所以導航請用 Playwright 測試。Jest 亦可使用，經由 `next/jest` 設定，同樣有 async 的限制。

### Playwright

```bash
npm init playwright
```

```ts
// playwright.config.ts
import { defineConfig } from '@playwright/test'

const baseURL = 'http://localhost:3000'

export default defineConfig({
  testDir: './e2e',
  webServer: {
    command: 'node .next/standalone/server.js',
    env: { HOSTNAME: 'localhost', PORT: '3000' },
    url: baseURL,
  },
  use: { baseURL },
})
```

```ts
// e2e/posts.spec.ts
import { expect, test } from '@playwright/test'

test('creates a post', async ({ page }) => {
  await page.goto('/posts/new')
  await page.getByLabel('Title').fill('From Playwright')
  await page.getByLabel('Body').fill('Created in an end-to-end test.')
  await page.getByRole('button', { name: 'Create' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'From Playwright' })).toBeVisible()
})
```

執行 `npm run build`，按下一節所示把靜態資源複製到 standalone 資料夾，然後執行 `npx playwright test`。測試 production 建置可以發現 `next dev` 隱藏了的快取及預先渲染問題。

在 Cache Components 下，離開了的頁面會隱藏地留在 DOM 中，以保留 state。Locator 可能同時匹配可見及隱藏的副本。請優先使用 `toBeVisible()` 這類考慮可見性的斷言。16.3 加入的 `@next/playwright` `instant()` 輔助函式，可斷言導航後、動態內容串流前立即可見的內容。

## 以 standalone 輸出及 Docker 自行託管

`output: 'standalone'` 會追蹤伺服器實際需要的檔案，並把一個精簡的伺服器寫到 `.next/standalone`，當中包括已修剪的 `node_modules`。Image 不需要完整的依賴樹。

Standalone 資料夾**不包括** `public` 或 `.next/static`。請自行複製：

```bash
npm run build
cp -r public .next/standalone/
cp -r .next/static .next/standalone/.next/
HOSTNAME=0.0.0.0 PORT=3000 node .next/standalone/server.js
```

以下是從官方 `with-docker` 範例精簡而來的多階段 Dockerfile：

```docker
ARG NODE_VERSION=24.13.0-slim

FROM node:${NODE_VERSION} AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM node:${NODE_VERSION} AS builder
WORKDIR /app
COPY --from=dependencies /app/node_modules ./node_modules
COPY . .
ENV NODE_ENV=production
RUN npm run build

FROM node:${NODE_VERSION} AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"
COPY --from=builder --chown=node:node /app/public ./public
RUN mkdir .next && chown node:node .next
COPY --from=builder --chown=node:node /app/.next/standalone ./
COPY --from=builder --chown=node:node /app/.next/static ./.next/static
USER node
EXPOSE 3000
CMD ["node", "server.js"]
```

```text
# .dockerignore
node_modules
.next
.git
.env*.local
```

```bash
docker build -t my-app .
docker run --rm -p 3000:3000 -e DATABASE_URL="<your-database-url>" my-app
```

Production 注意事項：

- 官方文件建議在 Next.js 伺服器前面放 nginx 之類的反向代理，而不是直接對外公開。反向代理負責處理格式錯誤的請求、慢速連線、payload 上限及流量限制。
- 官方範例設定 `HOSTNAME=0.0.0.0`，讓伺服器在容器內監聽所有介面。沒有它，主機的連接埠對應可能無法到達伺服器。
- `.env` 及 `.env.production` 會被複製到 standalone 輸出作為預設值。`.env.local` 則不會。不要把密鑰放進 image，請在執行時注入。
- 在 monorepo 中，把 `outputFileTracingRoot` 設為 repository 根目錄，讓追蹤能找到被提升的套件。
- 多於一個實例時，在建置時設定 `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`，讓所有實例共用 Server Action 金鑰，並設定 `deploymentId`，在滾動部署期間防止版本不一致。
- 預設快取是每個實例各自一份。請經 `cacheHandlers` 為 `'use cache: remote'` 使用共用快取處理器，並實作 `refreshTags()`，讓標籤失效能傳到每個實例。
- 在 nginx 後面時，用 `X-Accel-Buffering: no` header 停用緩衝，否則串流及靜態外殼要等完整渲染後才會到達。亦要確認負載平衡器會直接傳遞 chunked 回應。
- 關機時發送 `SIGTERM`，並預留 10 至 30 秒的排空時間，讓進行中的請求及 `after()` callback 完成。

## 部署

Vercel 不需額外設定即可部署 Next.js。完整步驟見 [部署到 Vercel](/docs/cloud/vercel/deploy)。其他平台方面，上面的 standalone Docker image 可在任何容器服務上執行。如果只需要純檔案，可以用 `output: 'export'` 靜態匯出，但它不支援需要伺服器的功能，例如 Server Actions、proxy 及請求時渲染。

## 常見陷阱

1. `NEXT_PUBLIC_` 的值在建置時已固定。要更改便要重新建置 image。
2. Standalone 輸出不會複製 `public` 或 `.next/static`。容器中缺少 CSS 及圖片，通常是漏了這一步。
3. 預設的 `'use cache'` 儲存是每個實例各自的記憶體。Serverless 及多容器部署需要共用處理器。
4. 在 `'use cache'` 內使用 `cookies()`、`headers()` 及 `searchParams` 會失敗。在動態路由上，失敗可能只在執行時出現。
5. `Math.random()` 及 `Date.now()` 會中止預先渲染。使用 `io()` 或 `connection()` 加 Suspense。
6. `params`、`searchParams`、`cookies()` 及 `headers()` 必須 await。同步相容層已在 Next.js 16 移除。
7. 沒有 matcher 的 proxy 亦會在靜態資源及圖片請求上執行。在那裏重新導向可能令 CSS 及圖片失效。
8. Proxy 不是授權。請在資料存取層及每個 Server Action 中再次檢查 session。
9. Server Actions 是公開的 POST 端點。每個都要驗證輸入並檢查權限。
10. 傳入 Client Component 的 props 在頁面原始碼中可見。只傳 UI 需要的東西。
11. `error.tsx` 必須以 `'use client'` 開頭，而且不會捕捉事件處理器的錯誤。
12. React 在表單 action 後會重設非受控輸入。回傳已提交的值並使用 `defaultValue`。
13. `redirect()` 及 `notFound()` 內部會拋出例外。不要用 `try` 包住它們。
14. 只傳一個參數的 `revalidateTag(tag)` 已被棄用。請傳入 profile，或在 Server Actions 中使用 `updateTag`。
15. 現在 Turbopack 是預設，自訂 `webpack` 設定會令 `next build` 失敗。請遷移設定，或用 `--webpack` 建置。
16. `next lint` 已不存在。請在 CI 中直接執行 ESLint 或 Biome。
17. Vitest 及 Jest 無法渲染 async Server Components。請用 Playwright 覆蓋。
18. 經過會緩衝的代理或負載平衡器串流，會令靜態外殼失去好處。
19. 為 Next.js 14 或 15 快取而寫的解答，在啟用 `cacheComponents` 時往往不適用。

## 參考資料

- [Next.js installation](https://nextjs.org/docs/app/getting-started/installation)
- [Server and Client Components](https://nextjs.org/docs/app/getting-started/server-and-client-components)
- [Dynamic Route Segments](https://nextjs.org/docs/app/api-reference/file-conventions/dynamic-routes)
- [Route Groups](https://nextjs.org/docs/app/api-reference/file-conventions/route-groups)
- [Caching with Cache Components](https://nextjs.org/docs/app/getting-started/caching)
- [use cache directive](https://nextjs.org/docs/app/api-reference/directives/use-cache)
- [Caching and Revalidating (Previous Model)](https://nextjs.org/docs/app/guides/caching-without-cache-components)
- [Revalidating](https://nextjs.org/docs/app/getting-started/revalidating)
- [Forms with Server Actions](https://nextjs.org/docs/app/guides/forms)
- [Error Handling](https://nextjs.org/docs/app/getting-started/error-handling)
- [Route Handlers](https://nextjs.org/docs/app/getting-started/route-handlers)
- [proxy.js file convention](https://nextjs.org/docs/app/api-reference/file-conventions/proxy)
- [Image Optimization](https://nextjs.org/docs/app/getting-started/images)
- [Font Optimization](https://nextjs.org/docs/app/getting-started/fonts)
- [Environment Variables](https://nextjs.org/docs/app/guides/environment-variables)
- [Authentication](https://nextjs.org/docs/app/guides/authentication)
- [Testing with Vitest](https://nextjs.org/docs/app/guides/testing/vitest)
- [Testing with Playwright](https://nextjs.org/docs/app/guides/testing/playwright)
- [output: standalone](https://nextjs.org/docs/app/api-reference/config/next-config-js/output)
- [Self-Hosting](https://nextjs.org/docs/app/guides/self-hosting)
- [Official with-docker example](https://github.com/vercel/next.js/tree/canary/examples/with-docker)
- [Upgrading to Version 16](https://nextjs.org/docs/app/guides/upgrading/version-16)
- [Next.js 15 release post](https://nextjs.org/blog/next-15)
- [Next.js 16 release post](https://nextjs.org/blog/next-16)
- [Next.js 16.3 release post](https://nextjs.org/blog/next-16-3)
- [Next.js 16.5 release post](https://nextjs.org/blog/next-16-5)
- [Zod error formatting](https://zod.dev/error-formatting)
