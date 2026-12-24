---
sidebar_position: 1
description: "How Vercel builds and serves an app, how Git previews and production work, and how to deploy Next.js, Vue, Nuxt, Express and NestJS with vercel.json, the CLI and GitHub Actions."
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

# Deploying to Vercel

Vercel takes a Git repository, runs your framework build, puts the static output on its CDN and turns server code into Vercel Functions. For a frontend or a full stack JavaScript app, that removes most of the platform work: no load balancer, no container image, no TLS certificate to rotate.

This note covers how the platform works under the hood, the settings that matter, recipes for the frameworks I use, and the cases where I would pick something else. Every feature name, flag and limit was checked against the Vercel docs in December 2026. Vercel changes fast, so check the linked pages before you copy a number.

Related framework notes: [Next.js](/docs/react/nextjs), [Vue.js](/docs/programming-langauge/javascript/vuejs) and [NestJS](/docs/programming-langauge/javascript/nestjs).

## How Vercel Builds and Serves

A deployment has two phases.

**Build.** Vercel clones the commit, runs the install command, runs the build command and collects the output directory. With a framework preset (Next.js, Vite, Nuxt and so on), Vercel already knows these commands, so most projects need no configuration. With the "Other" preset, Vercel serves the `public` folder, or the root if there is no `public` folder.

**Serve.** The build output becomes three kinds of things:

- **Static files** (HTML, JS, CSS, images) go to the Vercel CDN. The CDN has PoPs around the world and caches content close to users.
- **Vercel Functions** run your server code: API routes, server side rendering, server actions, or a whole Express app. Functions run in a compute region that you choose.
- **Routing rules** (rewrites, redirects, headers, Routing Middleware) run at the CDN layer before a request reaches a function.

**Fluid compute.** Since April 23, 2025, new projects use Fluid compute by default. The old serverless model gave each request its own instance. Fluid compute lets one instance handle many requests at the same time, reuses warm instances, and lets you run work after the response with `waitUntil`. CPU is billed as Active CPU, so time spent waiting on I/O does not add CPU cost. Provisioned memory and invocations are billed separately. That matters for AI calls and slow databases, where most of the time is spent waiting. Fluid compute supports the Node.js, Python, Bun and Rust runtimes.

Two consequences worth knowing:

- Module level state is shared across concurrent requests in one instance. Do not keep per request data in a global variable.
- Standalone Edge runtime functions are deprecated in favour of the Node.js runtime. Routing Middleware still runs at the edge in every region.

:::note
Vercel publishes the CDN PoP count and the list of compute regions on the [regions page](https://vercel.com/docs/regions). In December 2026 Vercel stated 126 PoPs and 19 compute regions, with no region in mainland China.
:::

## Git Integration Flow

The default workflow is the Git integration. Connect a GitHub, GitLab or Bitbucket repository, and Vercel deploys every push. Azure DevOps Pipelines is supported too.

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

- **Production branch.** Usually `main`. A push to it creates a production deployment and moves your production domains to it.
- **Preview deployments.** Every other branch and every pull request gets its own deployment with its own URL. Vercel posts the URL as a comment on the pull request.
- **Fork pull requests.** Pull requests from forks need a team member to authorize the deployment. This stops strangers from running builds with your environment variables.
- **Immutable deployments.** Each deployment is a frozen snapshot. Rollback is just pointing the domain back at an older snapshot, which is why it is instant.

The preview per pull request is the main reason I use Vercel. Reviewers click a link and see the real change, with the real backend config for the Preview environment.

## Project Settings vs vercel.json

You can configure a project in two places.

- **Project settings in the dashboard**: framework preset, build and install commands, output directory, root directory, Node.js version, environment variables, domains, function memory.
- **`vercel.json` in the repository**: routing (rewrites, redirects, headers, clean URLs), function settings, regions, cron jobs, and Git deployment settings.

My rule: anything that changes app behaviour goes in `vercel.json`, so it is reviewed in pull requests and follows the branch. Secrets and per environment values stay in the dashboard. A setting in `vercel.json` overrides the matching dashboard setting.

Vercel also accepts `vercel.ts` or `vercel.toml` instead of `vercel.json`. Use only one config file per project.

Example `vercel.json`:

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

What each part does and why:

- **`$schema`** gives you autocomplete and validation in the editor.
- **`redirects`** send the browser to a new URL. `permanent: true` returns 308 and `false` returns 307. Vercel recommends 307 and 308 over 301 and 302 because they keep the HTTP method.
- **`rewrites`** serve a different path without changing the URL in the browser. The first matching rule wins. A rewrite to an external URL acts as a reverse proxy, which is handy for moving an old backend behind your domain.
- **`headers`** add response headers by path pattern. Long cache headers suit hashed asset files only.
- **`functions`** sets per function options such as `maxDuration` (seconds, or `"max"`). With Fluid compute enabled, set function memory in the dashboard, not in `vercel.json`.

### Choosing a Function Region

Functions run in `iad1` (Washington, D.C.) by default. If your users and database are in Hong Kong, that default adds a trans-Pacific round trip to every query.

Vercel has a Hong Kong region, `hkg1`, which maps to AWS `ap-east-1`. Singapore is `sin1`. You can set the region in three ways:

- Dashboard: **Settings > Functions > Function Regions**.
- `vercel.json`: `"regions": ["hkg1"]` for the whole project, or `regions` inside a `functions` entry for one function.
- CLI: `vercel --regions hkg1` for a single deployment.

Pick the region closest to your **database**, not to your users. Static content is already served from the nearest PoP. A function that makes five database queries pays the latency five times.

Plan limits apply: Hobby runs functions in one region, Pro allows up to three, and Enterprise allows all regions plus automatic failover with `functionFailoverRegions`. Check the [function region docs](https://vercel.com/docs/functions/configuring-functions/region) for the current rules.

## Framework Recipes

### Next.js

Next.js needs zero configuration. Vercel detects it, runs `next build`, and maps every Next.js feature to the platform: static pages go to the CDN, server components and route handlers become functions, ISR uses the Vercel cache, and image optimization works without extra setup.

```bash
npx create-next-app@latest my-app
cd my-app
vercel
```

The only thing I usually add is the function region in `vercel.json`. See the [Next.js note](/docs/react/nextjs) for the framework itself.

### Vue with Vite as an SPA

Vercel detects Vite and serves the `dist` output. The catch is client side routing. With Vue Router in history mode, a hard refresh on `/users/42` asks the CDN for a file that does not exist, and you get a 404.

The fix is a rewrite that sends every path to `index.html`:

```json
{
  "rewrites": [{ "source": "/(.*)", "destination": "/index.html" }]
}
```

Static files that exist, such as `/assets/index-abc123.js`, are served before the rewrite applies, so assets still load. If you also set `cleanUrls: true`, rewrite to `/` instead of `/index.html`. Vue Router setup is in the [Vue.js note](/docs/programming-langauge/javascript/vuejs).

### Nuxt

Vercel detects Nuxt and uses its Vercel preset, so there is no `vercel.json` needed.

- `nuxt build` supports SSR, ISR and per route rules. Server routes become Vercel Functions.
- `nuxt generate` produces a static site only. Use it when you do not need a server.

Route rules let you mix rendering modes in one app:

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

### Express and NestJS Backends

Older guides tell you to wrap Express in a serverless handler and add `builds` and `routes` entries to `vercel.json`. That pattern is no longer needed. Vercel now has zero configuration support for both Express and NestJS. The whole app becomes a single Vercel Function.

**Express.** Vercel looks for an entry file named `app`, `index` or `server` (with a `.js`, `.ts`, `.mjs` and similar extension) at the project root or in `src/`. Either `export default app` or a normal `app.listen()` works.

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

Local development with `vercel dev` needs Vercel CLI 47.0.5 or later for Express.

Gotcha: `express.static()` is ignored on Vercel. Put static files in `public/` so the CDN serves them.

**NestJS.** Vercel detects `src/main.ts`. Keep the standard `bootstrap()` and listen on `PORT`:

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

Local development needs Vercel CLI 48.4.0 or later for NestJS. In practice, a NestJS app with many modules can have a slower cold start than a small Express app, and the function bundle limit (250 MB uncompressed) applies. More detail in the [NestJS note](/docs/programming-langauge/javascript/nestjs).

## Environment Variables

Vercel has three default environments. Pro and Enterprise teams can add custom environments such as `staging`.

| Environment | Used by | Typical values |
| --- | --- | --- |
| Production | Deployments from the production branch | Live database, live API keys |
| Preview | All other branches and pull requests | Staging database, test keys |
| Development | `vercel dev` and `vercel env pull` on your machine | Local or staging values |

Key behaviours:

- **Changes need a redeploy.** Environment variables are read at build time and attached to the deployment. Editing a value in the dashboard does not change running deployments.
- **Branch specific preview values.** A Preview variable can target one Git branch, for example a separate database for `staging`.
- **Variable types.** Vercel now uses **Config** and **Secret**. A Secret value is write only: nobody can read it back in the dashboard or the CLI. This type used to be called "Sensitive". Use Secret for API keys and database passwords.
- **Size limit.** All variables for one deployment share a 64 KB total.

Pull Development values to a local `.env.local` file:

```bash
vercel link
vercel env pull
```

If a variable is a Secret, `vercel env pull` cannot return its value and writes a placeholder instead. You can also inject variables into one command without writing a file: `vercel env run -- npm run dev`.

Add a variable from the CLI:

```bash
vercel env add DATABASE_URL --environment production --type secret
```

The `--environment` and `--git-branch` options need Vercel CLI 64.6.0 or later. If you omit `--type`, the CLI picks Secret for Production and Preview, and Config for Development or names with a public prefix.

**Browser exposure.** Framework prefixes decide which variables are inlined into client JavaScript at build time:

- Next.js: `NEXT_PUBLIC_*`. Only literal references such as `process.env.NEXT_PUBLIC_API_URL` are inlined. A dynamic lookup like `process.env[name]` is not.
- Vite and Vue: `VITE_*`, read through `import.meta.env`.
- Nuxt: values under `runtimeConfig.public`.

Anything with these prefixes ends up in the bundle that every visitor downloads. Never put a secret behind a public prefix.

## Vercel CLI Workflow

Install the CLI with `npm i -g vercel`. The latest version on npm in December 2026 was 69.10.0, and the npm package needs Node.js 22 or later.

| Command | What it does |
| --- | --- |
| `vercel link` | Links the local folder to a Vercel project and writes `.vercel/project.json` |
| `vercel` | Deploys the current folder as a preview deployment |
| `vercel --prod` | Deploys to production |
| `vercel pull` | Downloads project settings and environment variables into `.vercel/` |
| `vercel build` | Runs the build locally and writes `.vercel/output` |
| `vercel deploy --prebuilt` | Uploads an existing `.vercel/output` without building on Vercel |
| `vercel env pull` | Writes Development variables to `.env.local` |
| `vercel promote <url>` | Points production domains at an existing deployment |
| `vercel rollback` | Rolls production back to a previous deployment |

Add `.vercel` to `.gitignore`. It holds project IDs and pulled environment values.

The `vercel pull` plus `vercel build` plus `vercel deploy --prebuilt` trio is the important one. It builds on your machine or CI runner, so your source code and build secrets never need to be uploaded to Vercel's build step.

## CI with GitHub Actions

The Git integration is enough for most projects. Use your own CI when you need tests, scans or approvals to gate the deployment, or when your Git host is not supported.

**Step 1. Create credentials.** Create an access token in your Vercel account settings. Run `vercel link` once locally and read `orgId` and `projectId` from `.vercel/project.json`. Store them as GitHub secrets `VERCEL_TOKEN`, `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID`. Pass the token as an environment variable, not with `--token`, so it does not appear in the process list or logs.

**Step 2. Stop double deployments.** If CI deploys, disable Git deployments so Vercel does not build the same commit a second time:

```json
{
  "git": {
    "deploymentEnabled": false
  }
}
```

**Step 3. Preview workflow.**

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

**Step 4. Production workflow.**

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

The action versions and SHAs above come from the Vercel external pipelines guide. Pin by SHA as shown, and let Dependabot update them.

Notes:

- `--prod` must be on both `vercel build` and `vercel deploy`. A build made without `--prod` uses Preview variables.
- The first deployment of a brand new project always goes to production, even without `--prod`.
- The Ignored Build Step setting only applies to Git integration builds. In CI, skip the job in the workflow instead.
- If Deployment Protection is on and your end to end tests hit the preview URL, use Protection Bypass for Automation and send its secret in the `x-vercel-protection-bypass` header.

## Custom Domains and DNS

Add a domain in **Project Settings > Domains**, or with `vercel domains add example.com`. Then point DNS at Vercel. The choice depends on the type of domain:

| Domain | Record | Why |
| --- | --- | --- |
| Apex, for example `example.com` | `A` record to the IP that Vercel shows | DNS does not allow a CNAME at the zone apex |
| Subdomain, for example `app.example.com` | `CNAME` to the project specific target Vercel shows | Vercel can change IPs behind the CNAME without you touching DNS |
| Either | Use Vercel nameservers | Vercel manages all records, including wildcard certificates |

Copy the exact record values from the dashboard. Vercel now issues project specific CNAME targets, so do not reuse a target from an old blog post.

When you add an apex domain, Vercel suggests adding `www` too and redirecting one to the other. Pick one canonical host so search engines see one site.

If the domain is already used by another Vercel account, Vercel asks you to add a `TXT` record to prove ownership. TLS certificates are issued automatically once DNS resolves.

## Deployment Protection and Preview Access

Do not leave preview URLs open if they talk to a staging database with real looking data. The URLs leak through pull request comments, chat messages and browser history.

**Scopes:**

- **Standard Protection** protects every deployment except your production domains. This is the recommended default and is available on all plans.
- **All Deployments** also protects production URLs, for internal apps.

**Methods:**

- **Vercel Authentication**: visitors must log in to Vercel with access to your team. All plans.
- **Password Protection**: a shared password. A paid add-on per project on Pro, included on Enterprise.
- **Trusted IPs** and **Passport**: Enterprise.

Gotcha: with Standard Protection, the generated deployment URL in `VERCEL_URL` is protected too. Server code that fetches its own API through `https://$VERCEL_URL/api/...` gets a login page instead of JSON. Use relative URLs or call the function code directly.

## Instant Rollback and Promote

Because deployments are immutable, rolling back does not rebuild anything. It moves the production domains to an older deployment.

```bash
# Roll back to the previous production deployment
vercel rollback

# Put a specific deployment back into production
vercel promote https://my-app-abc123.vercel.app
```

After a rollback, Vercel turns off automatic domain assignment for production. New pushes to `main` still build, but they do not go live until you promote one. This stops a broken fix from replacing your safe rollback by accident. Promote a deployment when you are ready to resume.

Hobby can only roll back to the immediately previous production deployment. On Pro and Enterprise, any deployment that was previously on a production domain is eligible.

For a staged release, build to production without moving the domains, test, then promote:

```bash
vercel --prod --skip-domain
vercel promote https://my-app-def456.vercel.app
```

Vercel also offers Rolling Releases, which send a small share of traffic to a new deployment before promoting it to everyone. They are available on Pro (one project) and Enterprise.

## Monorepos

For a monorepo, create one Vercel project per app and set **Root Directory** to the app folder, for example `apps/web`. Each project builds independently.

- Vercel automatically skips builds for projects that the commit did not change.
- Run CLI commands from the repository root after `vercel link`, so the CLI picks up the correct project.
- With Turborepo, remote caching on Vercel reuses build outputs across projects and CI runs.

## Logs and Observability

- **Build logs** are on each deployment page. Read them first when a deployment fails.
- **Runtime logs** show function output and request details. Retention is short: 1 hour on Hobby, 1 day on Pro and 3 days on Enterprise, or 30 days with Observability Plus.
- **Observability tab** shows views for Vercel Functions, CDN requests, middleware, external APIs and ISR.
- **Drains** forward logs and other telemetry to your own tool or endpoint for long term retention. Drains are available on Pro and Enterprise.

Given the short retention, I treat Vercel logs as a live debugging tool and send anything I need to keep to a drain.

## Limits and Cost

Do not design around numbers from a blog post, including this one. Check these pages:

- [Limits](https://vercel.com/docs/limits): deployments per day, build time, function duration, bundle size and more.
- [Function limits](https://vercel.com/docs/functions/limitations): memory, duration, payload size.
- [Pricing](https://vercel.com/docs/pricing): usage based billing for active CPU, memory, data transfer and requests.

A few that shape architecture, as listed in December 2026:

- With Fluid compute, the default maximum function duration is 300 seconds. Pro and Enterprise can raise it to 800 seconds.
- A function bundle can be up to 250 MB uncompressed.
- Hobby is the free plan for personal projects. Vercel can pause a Hobby team that exceeds its included usage. Read the [Hobby plan page](https://vercel.com/docs/plans/hobby) and Vercel's terms before you run a commercial project on it.

On Pro, set a budget with Spend Management. It can notify you, call a webhook or pause deployments, so a traffic spike or a retry loop does not become a surprise bill.

## When Not to Use Vercel

Vercel is great for request and response web apps. It is a poor fit when the workload looks like a long running server:

- **Long running processes**, such as queue consumers, schedulers that run for hours, or video encoding. Functions have a maximum duration.
- **Long lived connections.** Vercel Functions now support WebSockets on all plans with Fluid compute, but the connection closes when the function hits its maximum duration. You need reconnect logic, and a chat server with thousands of idle sockets is easier on a real server.
- **Heavy background jobs.** `waitUntil` is for short follow up work. For multi step jobs, look at Vercel Workflows, or run workers elsewhere.
- **Data residency or private networking needs** that the available regions or plan do not meet. There is no region in mainland China.
- **Predictable heavy traffic**, where reserved containers cost less than usage based billing.

The usual split I use: frontend and light APIs on Vercel, long running services on containers. See [EKS vs ECS](/docs/cloud/aws/compute/eks-vs-ecs) for the container side.

## Gotchas

- **Default region is `iad1`.** Set `hkg1` or the region next to your database, or every query crosses an ocean.
- **SPA 404 on refresh.** Add the `index.html` rewrite for history mode routing.
- **Environment variable edits do nothing until a redeploy.**
- **Preview uses Preview variables.** A preview pointing at the production database is a common and painful mistake.
- **`NEXT_PUBLIC_` and `VITE_` values are public.** They are baked into the bundle at build time.
- **Shared state under Fluid compute.** One instance serves concurrent requests, so global variables leak between users.
- **`express.static()` is ignored.** Use `public/`.
- **Double deployments.** If CI deploys, set `git.deploymentEnabled` to `false`.
- **Rollback pauses auto promotion.** Remember to promote again after the fix.
- **`VERCEL_URL` is protected.** Self fetches fail under Standard Protection.
- **Node.js version.** Vercel supports Node.js 26.x (default), 24.x and 22.x. Pin it with `engines.node` in `package.json` so a platform default change does not surprise you.
- **Short log retention.** Add a drain before you need it.

## References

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
