---
sidebar_position: 3
description: "Practical notes on Next.js 16 with the App Router: Server and Client Components, routing, Cache Components and use cache, Server Actions, Route Handlers, proxy.ts, testing, and self-hosting with standalone output and Docker."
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

Next.js is a React framework. It adds a file-based router, server rendering, data caching, and a build pipeline on top of React. The App Router is the current router. It is built on React Server Components, so most of your code runs on the server by default and only the interactive parts ship JavaScript to the browser.

This page is an engineering note for Next.js 16 with the App Router. It walks through one small app: a posts list, a post detail page, a form that creates posts, a JSON endpoint, and a Docker image. Each section explains why the default behaves the way it does and what tends to break.

If you are comparing frameworks, see the sibling notes on [Vue.js](/docs/programming-langauge/javascript/vuejs) and [NestJS](/docs/programming-langauge/javascript/nestjs).

## Current versions

| Item | Version | Notes |
| --- | --- | --- |
| Next.js | 16.5.3 | `latest` on npm, published 2026-12-17. Next.js 16.5 was announced on 2026-12-02. |
| create-next-app | 16.5.3 | Released together with `next`. |
| React | 19.3 | Next.js 16.4 ships React 19.3. The App Router uses React canary builds internally. `react` 19.3.1 is `latest` on npm. |
| Node.js | 20.9 or later | Minimum for Next.js 16. The official Docker example uses `node:24.13.0-slim`. |
| TypeScript | 5.1 or later | Minimum for Next.js 16. |
| Zod | 4.6.7 | Used for form validation below. `latest` on npm. |

Checked against the official docs and the npm registry in December 2026.

:::warning
Caching changed a lot between Next.js 14, 15, and 16. Many blog posts and answers online describe an older model. If a snippet uses `export const dynamic`, `fetch(url, { cache: 'force-cache' })`, or `unstable_cache`, it is written for the previous model. This page uses Cache Components, which new projects enable by default.
:::

## Create the project

```bash
npx create-next-app@latest my-app --yes
cd my-app
npm run dev
```

`--yes` accepts the defaults. In 16.5.3 the defaults are TypeScript, ESLint, Tailwind CSS, the App Router, Turbopack, the `@/*` import alias, no `src/` folder, and Cache Components turned on. The prompt also offers Biome or no linter instead of ESLint.

Two Next.js 16 changes surprise people coming from 15:

- Turbopack is the default bundler for both `next dev` and `next build`. A custom `webpack` config makes `next build` fail on purpose. Pass `--webpack` to opt out while you migrate.
- `next lint` is gone and `next build` no longer lints. The generated `lint` script calls `eslint` directly.

### Project layout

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

Only folders that contain a `page.tsx` or `route.ts` become public routes. Other files in `app/` stay private, so you can colocate components and helpers next to the route that uses them.

### Config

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

`cacheComponents` turns on the caching model described below. The docs ask you to set `partialPrefetching` alongside it. Leaving it unset logs a warning. Both flags are planned to become always on in the next major version. `output: 'standalone'` is for the Docker section and does not affect development.

## Server Components and Client Components

Every component in `app/` is a Server Component unless its module, or a module that imports it, starts with `'use client'`.

Server Components run only on the server. They can be `async`, read files, query a database, and read secrets. Their code never reaches the browser. Client Components are rendered on the server for the first HTML and then hydrated in the browser. Only they can use state, effects, event handlers, and browser APIs.

The rule of thumb: keep data fetching in Server Components and push `'use client'` down to the smallest interactive leaf. State such as [useState](/docs/react/useState) only works below that boundary.

`'use client'` marks a boundary, not a single component. Everything the marked module imports becomes part of the client bundle. A Client Component can still render Server Components if they are passed in as `children` or other props.

```tsx
// app/posts/like-button.tsx
'use client'

import { useState } from 'react'

export function LikeButton({ initialLikes }: { initialLikes: number }) {
  const [likes, setLikes] = useState(initialLikes)
  return <button onClick={() => setLikes(likes + 1)}>Likes: {likes}</button>
}
```

Two things to watch at the boundary:

- Props passed from a Server Component to a Client Component are serialized into the RSC payload and embedded in the HTML. Pass only the fields the client needs. Passing a whole user record leaks every column to the browser.
- Props must be serializable. Plain objects, arrays, strings, numbers, Dates, Promises, and Server Actions work. Class instances and ordinary functions do not.

Add `import 'server-only'` at the top of modules that must never be bundled for the client, such as your data access layer. The build then fails if a Client Component imports them by accident.

## Routing

The folder structure under `app/` is the URL structure. Special file names give a segment its behaviour.

| File | Purpose |
| --- | --- |
| `layout.tsx` | Shared UI that wraps child segments. It stays mounted across navigation. |
| `page.tsx` | Makes the segment publicly reachable. |
| `loading.tsx` | Wraps the page in a Suspense boundary with this fallback. |
| `error.tsx` | Error boundary for the segment. Must be a Client Component. |
| `not-found.tsx` | Rendered when `notFound()` is called. |
| `global-error.tsx` | Catches errors in the root layout. Must render its own html and body. |
| `route.ts` | Route Handler. Cannot sit in the same segment as `page.tsx`. |
| `default.tsx` | Fallback for parallel route slots. Required for every slot in Next.js 16. |

### Dynamic segments

| Folder | Matches | `params` |
| --- | --- | --- |
| `app/posts/[id]` | `/posts/1` | `{ id: '1' }` |
| `app/shop/[...slug]` | `/shop/a/b` | `{ slug: ['a', 'b'] }` |
| `app/shop/[[...slug]]` | `/shop` and `/shop/a/b` | `{ slug: undefined }` for `/shop` |

`params` and `searchParams` are Promises. Next.js 15 made them async with a compatibility shim. Next.js 16 removed the shim, so you must `await` them. The same applies to `cookies()`, `headers()`, and `draftMode()`. TypeScript gets global helpers `PageProps`, `LayoutProps`, and `RouteContext`, generated during `next dev`, `next build`, or `next typegen`.

### Route groups

A folder wrapped in parentheses, such as `app/(marketing)/about/page.tsx`, organizes files without adding a URL segment. The URL is still `/about`. Use groups to give sections different layouts, for example `(marketing)` and `(dashboard)` each with their own `layout.tsx`.

### Example pages

The data layer is an in-memory array so the example runs without a database. Swap it for your ORM later.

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

The detail page reads `params`, which is request data. Under Cache Components, request data must be read inside a Suspense boundary. A `loading.tsx` file in the segment does the same job for the whole page.

## Data fetching and caching

### How the defaults changed

| Version | Default |
| --- | --- |
| 14 | `fetch` results, `GET` Route Handlers, and client navigations were cached by default. You opted out. |
| 15 | All three became uncached by default. You opted in with `cache: 'force-cache'`, route segment config, or `unstable_cache`. Page segments got a client router `staleTime` of 0. |
| 16 | `cacheComponents` is a stable top-level option and new projects enable it. Everything is dynamic until you mark it with `'use cache'`. The 15 model still applies when `cacheComponents` is off. |

The direction is clear: caching moved from implicit and per-`fetch` to explicit and per-function. With Cache Components, a database call and a `fetch` are treated the same way. Neither is cached unless you say so.

### The Cache Components model

At build time Next.js prerenders each route until it reaches something it cannot know ahead of time. What it can render becomes the static shell. Everything else must sit inside a Suspense boundary and streams in at request time. If uncached or request data is read outside Suspense, the dev overlay flags it as a blocking route.

Three kinds of work:

- **Pure computation and imports.** Always part of the static shell.
- **Uncached I/O** such as database queries and `fetch`. Runs per request. Wrap it in Suspense, or cache it.
- **Request data** such as `cookies()`, `headers()`, `params`, and `searchParams`. Always per request. Must sit inside Suspense.

Mark a function, component, or file with `'use cache'` to cache its output. The arguments, including variables captured from closures, become part of the cache key. Arguments and return values must be serializable.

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

`cacheLife` takes a profile name. Each profile sets three times: `stale` is how long the client may reuse the value without asking, `revalidate` is when the server refreshes it in the background, and `expire` is when a stale value can no longer be served.

| Profile | stale | revalidate | expire |
| --- | --- | --- | --- |
| `default` | 5 minutes | 15 minutes | never |
| `seconds` | 30 seconds | 1 second | 1 minute |
| `minutes` | 5 minutes | 1 minute | 1 hour |
| `hours` | 5 minutes | 1 hour | 1 day |
| `days` | 5 minutes | 1 day | 1 week |
| `weeks` | 5 minutes | 1 week | 30 days |
| `max` | 5 minutes | 30 days | 1 year |

Very short lives, such as `seconds` or an `expire` under 5 minutes, are left out of the prerender and resolve at request time.

Rules that catch people:

- A cached scope cannot call `cookies()`, `headers()`, or read `searchParams`, even through a helper it calls. Read them outside and pass the values in as arguments. On a dynamic route this error can pass `next build` and only show up under `next start`.
- `Math.random()`, `Date.now()`, and `new Date()` stop prerendering. Call `await io()` from `next/cache`, or `await connection()` from `next/server` if the code must wait for a real request, and wrap the component in Suspense.
- The default cache handler is in memory per server instance. On serverless or multiple containers, each instance has its own copy. Use `'use cache: remote'` with a shared cache handler when that matters. `'use cache: private'` output is not stored in a server cache across requests; only the client router keeps it, per user.

### Revalidation

```ts
import { revalidatePath, revalidateTag, updateTag } from 'next/cache'

updateTag('posts')            // Server Actions only. Expires now. The next read waits for fresh data.
revalidateTag('posts', 'max') // Server Actions and Route Handlers. Serves stale while refreshing.
revalidatePath('/posts')      // Invalidates by path instead of tag.
```

Use `updateTag` after a user changes their own data, so they see the change immediately. Use `revalidateTag` with a profile for webhooks and background updates where a brief stale window is fine. Calling `revalidateTag` with only one argument is deprecated in Next.js 16.

## Server Actions and forms

A Server Action is an async function marked with `'use server'`. Next.js gives it an endpoint and calls it with a POST when a form submits. Forms work before JavaScript loads, and React updates the page when the action returns.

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

Why it is built this way:

- `useActionState` changes the action signature to `(prevState, formData)`. The returned state carries validation errors back to the form without throwing.
- React resets uncontrolled fields after an action finishes. Returning `values` and using `defaultValue` keeps what the user typed when validation fails.
- Validation runs on the server. Client-side checks are a convenience only, because anyone can call the action endpoint directly.
- `updateTag('posts')` expires the cached list, so the redirected user sees their new post.
- `redirect()` throws internally. Call it last and outside any `try` block.

Other helpers: `useFormStatus` from `react-dom` reads the pending state of the parent form, `useOptimistic` shows the result before the server confirms, and `action.bind(null, id)` passes extra arguments.

## Error handling

Treat expected errors and unexpected errors differently.

- **Expected errors**, such as validation failures, are return values. The form above does this with `useActionState`.
- **Missing resources** call `notFound()`, which renders the nearest `not-found.tsx`.
- **Unexpected errors** are thrown and caught by the nearest `error.tsx`. This is a React [error boundary](/docs/react/errorBoundary) that Next.js wires up per segment.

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

The current docs name the recovery prop `retry` and type `error` as `unknown`. Older examples use `reset`. Check the version you run.

Error boundaries do not catch errors thrown inside event handlers or async code after render. Catch those yourself and keep the message in state with [useState](/docs/react/useState). Next.js 16.3 added `catchError` from `next/error` for component-level boundaries that do not swallow `notFound()` or `redirect()`.

## Route Handlers

A `route.ts` file exports functions named after HTTP methods. They receive a Web `Request` and return a Web `Response`. Supported methods are `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`, and `OPTIONS`. Anything else gets a 405.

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

With Cache Components, a `GET` handler follows the same rules as a page. It is prerendered if it reads no uncached or request data. `'use cache'` cannot go directly in the handler body, so put it in a helper as above. Other methods are never cached. Without Cache Components, `GET` handlers are uncached by default since Next.js 15, and the `dynamic` segment export is used instead. That export is not supported when Cache Components is on.

When to use what: use Server Actions for mutations from your own UI. Use Route Handlers for webhooks, public APIs, file downloads, and anything a non-React client calls. Link to a Route Handler with a plain anchor tag, not `Link`.

## Proxy (formerly middleware)

Next.js 16 renamed `middleware.ts` to `proxy.ts` and the exported function to `proxy`. `middleware.ts` still works for the Edge runtime but is deprecated. `proxy.ts` runs on the Node.js runtime. The upgrade codemod handles the rename.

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

There is one `proxy.ts` per project, at the root or inside `src/`. It runs before routing on every matched request. Use it for redirects, rewrites, headers, and quick optimistic checks such as "is there a session cookie".

Do not use it as your only authorization layer. It sees the request, not your data rules, and a matcher mistake can skip it. Without a matcher it also runs on static files and image optimization requests. `'use cache'` and `fetch` caching have no effect inside proxy. `matcher` values must be constants, because they are read at build time.

## Rendering modes

The old labels still help, but under Cache Components they describe parts of one route rather than a whole route.

| Mode | How you get it now |
| --- | --- |
| Static | Code that reads no uncached or request data is prerendered at build time. |
| Cached, ISR style | `'use cache'` with `cacheLife` and `cacheTag`. The result is in the static shell and refreshed in the background. `generateStaticParams` prerenders known dynamic params. |
| Dynamic | Reading request data, or uncached I/O inside Suspense, renders at request time. |
| Streaming | Every Suspense boundary, including `loading.tsx`, streams its content when ready. |
| Partial Prerendering | Static shell first, dynamic holes streamed after. This is the default behaviour with Cache Components. The `experimental.ppr` flag was removed in Next.js 16. |

Release notes for 16.3 describe ISR for unknown dynamic params with Cache Components: the user gets the app shell first and the page is upgraded in the background.

Cache Components needs the Node.js runtime. Remove any `export const runtime = 'edge'` from routes before enabling it.

The request and render flow with Cache Components:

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

## Images and fonts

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

`next/image` resizes, converts to modern formats such as WebP, lazy loads, and reserves space to prevent layout shift. Static imports supply `width`, `height`, and the blur placeholder for you. Remote images need explicit sizes, or `fill`, and must match `remotePatterns`. Keep patterns narrow, because the optimizer will fetch any URL that matches.

Next.js 16 changed several image defaults: `minimumCacheTTL` went from 60 seconds to 4 hours, `qualities` defaults to `[75]`, local images with query strings need `images.localPatterns`, optimizing images from local IP addresses is blocked unless you set `dangerouslyAllowLocalIP`, and `images.domains` is deprecated in favour of `remotePatterns`.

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

`next/font` downloads Google Fonts at build time and serves them from your own domain, so the browser never calls Google. It also sets fallback metrics to avoid layout shift. Use `next/font/local` for your own font files. Prefer variable fonts. Static fonts need an explicit `weight`.

## Environment variables

Next.js loads `.env*` files into `process.env`. The lookup order, first match wins, is:

1. `process.env`
2. `.env.$(NODE_ENV).local`
3. `.env.local` (skipped when `NODE_ENV` is `test`)
4. `.env.$(NODE_ENV)`
5. `.env`

```bash
# .env.local
DATABASE_URL=postgres://app:<your-password>@db.example.com:5432/app
SESSION_SECRET=<your-session-secret>
NEXT_PUBLIC_SITE_URL=https://www.example.com
```

The `NEXT_PUBLIC_` rule: only variables with this prefix reach browser code, and they are inlined as literal strings at **build** time. After `next build`, changing them at runtime does nothing for client code. A Docker image built once and promoted from staging to production keeps the staging value. Dynamic lookups such as `process.env[name]` are never inlined.

Variables without the prefix are server-only. For a value that must be read at runtime rather than baked into a prerender, read it in a Server Component after `await connection()`.

For tests and tools outside Next.js, such as an ORM config, `loadEnvConfig` from `@next/env` loads the same files.

## Auth pattern sketch

The docs recommend an auth library for production. Their list includes NextAuth.js (Auth.js), Better Auth, and Clerk. Whatever you pick, the checks belong in three layers. The sketch below uses `jose` for the session, as the docs do. Install it with `npm install jose`.

1. **Session.** An encrypted, `httpOnly`, `secure`, `sameSite` cookie set in a Server Action after login.
2. **Optimistic check in proxy.** Redirect obvious anonymous users early. It reads only the cookie. See the proxy example above.
3. **Data Access Layer.** The real check, next to the data. Every page, Server Action, and Route Handler that touches protected data calls it.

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

React `cache` dedupes the check within one render pass, so calling it in a layout and a page costs one decrypt. Return small DTOs from the DAL, not raw database rows, so secrets never cross into Client Component props. Layouts do not re-render on every navigation, so a check in a layout alone does not protect child pages.

## Testing

Split tests by what each tool can actually run.

| Layer | Tool | What it covers |
| --- | --- | --- |
| Unit | Vitest or Jest with React Testing Library | Synchronous Server Components, Client Components, pure functions, Zod schemas. |
| End to end | Playwright | Async Server Components, Server Actions, navigation, caching, streaming. |

Vitest and Jest do not support `async` Server Components yet. The docs recommend end-to-end tests for those.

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

The Next.js guide recommends Node.js 24.15 or later on the 24 line for Vitest 5 and jsdom 31, which is newer than the Next.js minimum. On Node.js 20, or on Node.js 22 before 22.22.2, pin older Vitest and jsdom versions. The jsdom setup does not run the App Router navigation runtime, so test navigation in Playwright. Jest works too, through `next/jest`, with the same async limitation.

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

Run `npm run build`, copy the static assets into the standalone folder as shown in the next section, then `npx playwright test`. Testing the production build catches caching and prerender issues that `next dev` hides.

With Cache Components, pages you navigated away from stay in the DOM but hidden, so state is preserved. A locator can match both the visible and the hidden copy. Prefer visibility-aware assertions such as `toBeVisible()`. The `instant()` helper from `@next/playwright`, added in 16.3, asserts what is visible right after a navigation before dynamic content streams in.

## Self-hosting with standalone output and Docker

`output: 'standalone'` traces the files the server actually needs and writes a minimal server to `.next/standalone`, including a pruned `node_modules`. The image does not need the full dependency tree.

The standalone folder does **not** include `public` or `.next/static`. Copy them yourself:

```bash
npm run build
cp -r public .next/standalone/
cp -r .next/static .next/standalone/.next/
HOSTNAME=0.0.0.0 PORT=3000 node .next/standalone/server.js
```

A multi-stage Dockerfile, trimmed from the official `with-docker` example:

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

Notes for production:

- The docs recommend a reverse proxy such as nginx in front of the Next.js server instead of exposing it directly. The proxy handles malformed requests, slow connections, payload limits, and rate limiting.
- The official example sets `HOSTNAME=0.0.0.0` so the server listens on all interfaces inside the container. Without it, port mapping from the host may not reach the server.
- `.env` and `.env.production` are copied into the standalone output as defaults. `.env.local` is not. Keep secrets out of the image and inject them at runtime.
- In a monorepo, set `outputFileTracingRoot` to the repository root so tracing finds hoisted packages.
- With more than one instance, set `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` at build time so all instances share the Server Action key, and set `deploymentId` for version skew protection during rolling deploys.
- The default cache is per instance. Use a shared cache handler, through `cacheHandlers` for `'use cache: remote'`, and implement `refreshTags()` so tag invalidation reaches every instance.
- Behind nginx, disable buffering with the `X-Accel-Buffering: no` header, or streaming and the static shell arrive only after the full render. Check that load balancers pass chunked responses through.
- On shutdown, send `SIGTERM` and allow 10 to 30 seconds of drain time so in-flight requests and `after()` callbacks finish.

## Deploy

Vercel deploys Next.js without extra configuration. See [Deploying to Vercel](/docs/cloud/vercel/deploy) for the full walkthrough. For other platforms, the standalone Docker image above runs on any container service. Static export with `output: 'export'` is available if you need plain files, but it does not support features that need a server, such as Server Actions, proxy, and request-time rendering.

## Gotchas

1. `NEXT_PUBLIC_` values are frozen at build time. Rebuild the image to change them.
2. The standalone output does not copy `public` or `.next/static`. Missing CSS and images in a container usually mean this step was skipped.
3. The default `'use cache'` store is in memory per instance. Serverless and multi-container deployments need a shared handler.
4. `cookies()`, `headers()`, and `searchParams` inside `'use cache'` fail. On dynamic routes the failure can appear only at runtime.
5. `Math.random()` and `Date.now()` stop prerendering. Use `io()` or `connection()` plus Suspense.
6. `params`, `searchParams`, `cookies()`, and `headers()` must be awaited. The synchronous shim was removed in Next.js 16.
7. A proxy without a matcher runs on static assets and image requests too. A redirect there can break CSS and images.
8. Proxy is not authorization. Check the session again in the Data Access Layer and in every Server Action.
9. Server Actions are public POST endpoints. Validate input and check auth inside each one.
10. Props crossing into a Client Component are visible in the page source. Pass only what the UI needs.
11. `error.tsx` must start with `'use client'` and does not catch event handler errors.
12. React resets uncontrolled inputs after a form action. Return the submitted values and use `defaultValue`.
13. `redirect()` and `notFound()` throw internally. Do not wrap them in `try`.
14. `revalidateTag(tag)` with one argument is deprecated. Pass a profile, or use `updateTag` in Server Actions.
15. A custom `webpack` config makes `next build` fail now that Turbopack is the default. Migrate it or build with `--webpack`.
16. `next lint` no longer exists. Run ESLint or Biome directly in CI.
17. Vitest and Jest cannot render async Server Components. Cover them with Playwright.
18. Streaming through a buffering proxy or load balancer removes the benefit of the static shell.
19. Answers written for Next.js 14 or 15 caching often do not apply when `cacheComponents` is on.

## References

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
