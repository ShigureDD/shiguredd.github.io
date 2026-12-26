---
sidebar_position: 2
description: "Vue 3 engineering notes with Vite and TypeScript: create-vue, script setup, reactivity pitfalls, components, composables, Pinia, Vue Router, testing, build, deploy, Nuxt and a Vue vs React comparison."
author: ShigureDD
tags:
  - JavaScript
  - TypeScript
  - Vue
  - Testing
keywords:
  - vue 3 tutorial
  - vue script setup typescript
  - vue reactivity pitfalls
  - pinia vue router
  - vitest vue test utils
  - vue vs react
last_update:
  date: 2026/12/25 GMT+8
  author: ShigureDD
---

# Vue.js

Vue is a front-end framework for building user interfaces from components. A component is one `.vue` file with a template, a script and styles. Vue tracks which reactive values each component reads, and re-renders only what changed. This note covers Vue 3 with Vite and TypeScript, the stack that the official scaffolding tool generates. It is written as a working reference: what to pick, why, and what bites.

## Current versions

| Item | Version (npm `latest`, checked December 2026) | Notes |
| --- | --- | --- |
| Vue | 3.5.48 | 3.6 is still a release candidate (`3.6.0-rc.20` on the `rc` tag). create-vue offers it behind `--vue-rc`. |
| create-vue | 3.20261210.1 | Needs Node.js `^22.18.0` or `>=24.12.0`. |
| Vite | 8.4.6 | Needs Node.js `^20.19.0` or `>=22.12.0`. Vite 8 depends on Rolldown for bundling. |
| Vue Router | 5.7.7 | No breaking changes from v4 if you do not use file-based routing. |
| Pinia | 4.1.1 | Ships as ESM only (`"type": "module"`, a single ESM export). |
| Vitest | 5.1.2 | |
| Vue Test Utils | 2.6.0 | |
| vue-tsc | 3.4.4 | create-vue pins `typescript` to `~6.0.0`, not the npm `latest` 7.1.2. |
| Playwright | 1.66.1 | |
| Nuxt | 4.7.1 | Nuxt 5 is in alpha (`5.0.0-alpha.1`). |

Versions come from the npm registry and the create-vue templates. They move fast, so treat the table as a snapshot.

:::warning
TypeScript 7 is the npm `latest` tag, but create-vue still pins TypeScript 6 next to vue-tsc. I could not find an official Vue statement that vue-tsc supports TypeScript 7. Keep the version that create-vue picks until the Vue language tools say otherwise.
:::

## Scaffold a project with create-vue

```bash
npm create vue@latest my-app -- --ts --router --pinia --vitest --playwright --eslint
cd my-app
npm install
npm run dev
```

Keep `@latest`. Without it npm can run a cached, outdated create-vue. In PowerShell, quote the double dash: `npm create vue@latest my-app '--' --ts`. Run it with no flags to get interactive prompts instead.

Why this stack: Vite gives a fast dev server and a production build, Vue Router and Pinia are the official router and store, and Vitest reuses the Vite config, so tests compile code the same way the app does.

The generated layout, trimmed:

```text
my-app/
  index.html              # Vite entry HTML, loads /src/main.ts
  vite.config.ts          # plugins (vue, devtools) and the @ alias
  vitest.config.ts        # merges vite.config and sets environment: 'jsdom'
  playwright.config.ts    # E2E config, starts the dev or preview server
  tsconfig.json           # references the files below
  tsconfig.app.json       # app code, extends @vue/tsconfig
  tsconfig.node.json      # config files that run in Node.js
  tsconfig.vitest.json    # test files
  env.d.ts                # /// reference types="vite/client"
  e2e/                    # Playwright specs
  src/
    main.ts               # createApp, app.use(createPinia()), app.use(router)
    App.vue
    router/index.ts
    stores/counter.ts
    views/                # one component per route
    components/
      __tests__/          # Vitest specs
```

`@/` maps to `src/` in both `vite.config.ts` (`resolve.alias`) and `tsconfig.app.json` (`paths`). If you change one, change the other.

## Single-file components and `<script setup>`

```vue
<!-- src/components/HelloCounter.vue -->
<script setup lang="ts">
import { ref } from 'vue'

const count = ref(0)
</script>

<template>
  <button type="button" @click="count++">Clicked {{ count }} times</button>
</template>

<style scoped>
button {
  font-weight: 600;
}
</style>
```

- `<script setup>` is compile-time sugar for the Composition API. Top-level bindings and imports are available in the template, so there is no `return` and no `export default`.
- `lang="ts"` enables TypeScript in the block. Vite only strips types; it does not check them (see TypeScript below).
- `scoped` styles get a data attribute selector, so they do not leak into child components. Only the child root element is affected by the parent's scoped styles.
- In templates, refs are unwrapped: write `count`, not `count.value`. In script, you need `.value`.

The Options API (`data`, `methods`, `computed` options) still works. New code in this note uses `<script setup>` because it has better TypeScript inference and lets you extract logic into composables.

## Reactivity

| API | Use it for | Notes |
| --- | --- | --- |
| `ref(value)` | Any single value, including objects | Read and write through `.value` in script. |
| `reactive(obj)` | An object you never replace | Returns a proxy. Only works for objects, arrays, `Map` and `Set`. |
| `computed(fn)` | Derived values | Cached until a dependency changes. Keep getters free of side effects. |
| `watch(source, cb)` | Side effects when a specific source changes | Lazy by default. Gives old and new values. |
| `watchEffect(fn)` | Side effects that depend on whatever they read | Runs immediately and tracks dependencies automatically. |

```ts
import { computed, reactive, ref, watch, watchEffect } from 'vue'

const query = ref('')
const filters = reactive({ done: false, tag: 'all' })
const label = computed(() => `${query.value} (${filters.tag})`)

// Runs when query changes. Not on first run unless { immediate: true }.
watch(query, (next, prev) => {
  console.log(`query: ${prev} -> ${next}`)
})

// Watch one property of a reactive object with a getter, not the value itself.
watch(
  () => filters.tag,
  (tag) => console.log('tag changed', tag),
)

// Tracks query.value and filters.done because it reads them.
watchEffect(() => {
  console.log(label.value, filters.done)
})
```

Default choice: use `ref` everywhere. It works for primitives and objects, and replacing the whole value keeps reactivity. Use `reactive` for a form-like object that you only mutate.

### Pitfalls

1. **Destructuring a `reactive` object loses reactivity.** `const { count } = state` copies the current number. Later changes to `state.count` do not reach `count`.

   ```ts
   import { reactive, toRef, toRefs } from 'vue'

   const state = reactive({ count: 0, name: 'demo' })

   let { count } = state          // plain number, disconnected
   const { name } = toRefs(state) // name is a Ref linked to state.name
   const countRef = toRef(state, 'count')

   count++                        // does not change state.count
   countRef.value++               // changes state.count
   ```

   Use `toRefs` when a composable returns a reactive object and callers want to destructure it.

2. **Replacing a `reactive` object breaks the link.** `state = reactive({ ... })` creates a new proxy; templates and watchers still point to the old one. Use a `ref` if you need to replace the value.

3. **Watching a property value instead of a getter.** `watch(state.count, cb)` passes a number, which Vue cannot watch. Use `watch(() => state.count, cb)`.

4. **Deep watching.** `watch` on a `reactive` object is deep by default. `watch` on a `ref` that holds an object only fires when `.value` is replaced, unless you pass `{ deep: true }`. Deep watching walks the whole object, so keep it for small objects.

5. **Async `watchEffect` only tracks reads before the first `await`.** Anything read after an `await` is not a dependency.

6. **Pinia stores need `storeToRefs`.** Destructuring state or getters from a store has the same problem as `reactive`. Actions can be destructured directly.

7. **Props destructure.** Since Vue 3.5, `const { title } = defineProps<...>()` stays reactive inside the same `<script setup>` because the compiler rewrites `title` to `props.title`. Passing `title` into a plain function or `watch(title, ...)` still passes a value. Use a getter: `watch(() => title, ...)`.

## Components: props, emits, v-model and slots

A small todo example. The parent owns the data; the child receives props, emits events and binds a model.

```vue
<!-- src/components/TodoItem.vue -->
<script setup lang="ts">
const { id, title, done = false } = defineProps<{
  id: number
  title: string
  done?: boolean
}>()

const emit = defineEmits<{
  toggle: [id: number]
  remove: [id: number]
}>()
</script>

<template>
  <li :class="{ done }">
    <label>
      <input type="checkbox" :checked="done" @change="emit('toggle', id)" />
      <slot :title="title">{{ title }}</slot>
    </label>
    <button type="button" @click="emit('remove', id)">Remove</button>
  </li>
</template>
```

```vue
<!-- src/components/SearchBox.vue -->
<script setup lang="ts">
// Two-way binding: the parent uses v-model="query".
const model = defineModel<string>({ required: true })
</script>

<template>
  <input v-model="model" type="search" placeholder="Filter todos" />
</template>
```

```vue
<!-- usage in a parent component -->
<script setup lang="ts">
import { ref } from 'vue'
import SearchBox from '@/components/SearchBox.vue'
import TodoItem from '@/components/TodoItem.vue'

const query = ref('')
</script>

<template>
  <SearchBox v-model="query" />
  <TodoItem :id="1" title="Write docs" @toggle="(id) => console.log(id)">
    <template #default="{ title }">
      <strong>{{ title }}</strong>
    </template>
  </TodoItem>
</template>
```

- `defineProps`, `defineEmits` and `defineModel` are compiler macros. Do not import them.
- The type-only form (`defineProps<...>()`) gives you type checking in the parent template through vue-tsc.
- Props flow down and are read-only. To change parent data, emit an event or use `defineModel`. Mutating a prop object's nested fields works at runtime but hides data flow; avoid it.
- `defineModel` (stable since Vue 3.4) declares a `modelValue` prop and an `update:modelValue` event and returns a ref. Writing to it emits the event. Use `defineModel('title')` for a named model (`v-model:title`).
- Slots pass template content into a child. A scoped slot (`<slot :title="title">`) lets the parent render with child data. Use `defineSlots` if you want typed slots.
- For template refs, Vue 3.5 added `useTemplateRef('name')`, which matches `ref="name"` in the template.

## Composables

A composable is a function that uses Composition API calls and returns reactive state. It is the Vue way to share stateful logic, similar to custom hooks in React.

```ts
// src/composables/useLocalStorage.ts
import { ref, watch, type Ref } from 'vue'

export function useLocalStorage<T>(key: string, initial: T): Ref<T> {
  const raw = localStorage.getItem(key)
  const value = ref(raw ? (JSON.parse(raw) as T) : initial) as Ref<T>

  watch(
    value,
    (next) => localStorage.setItem(key, JSON.stringify(next)),
    { deep: true },
  )

  return value
}
```

Rules that keep composables predictable:

- Name them `useXxx` and call them synchronously at the top of `<script setup>` or another composable. Lifecycle hooks and watchers inside them bind to the current component; after an `await`, there is no current component.
- Return an object of refs, not a `reactive` object, so callers can destructure.
- Accept `MaybeRefOrGetter` inputs and read them with `toValue()`, so callers can pass a value, a ref or a getter.
- Composables that touch `window` or `localStorage` at call time break in SSR. Guard them or move the access into `onMounted`.

## State with Pinia

Pinia is the official store. Use it for state that many unrelated components share: the signed-in user, a cart, cached lists. Keep local UI state (an open dropdown) in the component.

```ts
// src/stores/todos.ts
import { computed, ref } from 'vue'
import { acceptHMRUpdate, defineStore } from 'pinia'

export interface Todo {
  id: number
  title: string
  done: boolean
}

export const useTodoStore = defineStore('todos', () => {
  const items = ref<Todo[]>([])
  const remaining = computed(() => items.value.filter((t) => !t.done).length)

  function add(title: string) {
    items.value.push({ id: Date.now(), title, done: false })
  }

  function toggle(id: number) {
    const todo = items.value.find((t) => t.id === id)
    if (todo) todo.done = !todo.done
  }

  return { items, remaining, add, toggle }
})

if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(useTodoStore, import.meta.hot))
}
```

```vue
<!-- src/components/TodoList.vue -->
<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { useTodoStore } from '@/stores/todos'

const store = useTodoStore()
const { items, remaining } = storeToRefs(store) // keep reactivity
</script>

<template>
  <p>{{ remaining }} left</p>
  <ul>
    <li
      v-for="todo in items"
      :key="todo.id"
      :data-testid="`todo-${todo.id}`"
      @click="store.toggle(todo.id)"
    >
      {{ todo.title }}
    </li>
  </ul>
</template>
```

Why the setup syntax: it is the same Composition API you use in components, so `ref` is state, `computed` is a getter and a function is an action. Two catches:

- Return every piece of state from the setup function. Private state that is not returned is invisible to devtools, SSR hydration and plugins.
- Setup stores have no built-in `$reset()`. Write your own if you need it.

## Routing with Vue Router

```ts
// src/router/index.ts
import { createRouter, createWebHistory } from 'vue-router'
import HomeView from '@/views/HomeView.vue'
import { useAuthStore } from '@/stores/auth' // assumes a setup store exposing isLoggedIn

declare module 'vue-router' {
  interface RouteMeta {
    requiresAuth?: boolean
  }
}

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    { path: '/', name: 'home', component: HomeView },
    {
      path: '/todos/:id',
      name: 'todo',
      component: () => import('@/views/TodoView.vue'), // lazy, own chunk
      props: true,
      meta: { requiresAuth: true },
    },
    { path: '/login', name: 'login', component: () => import('@/views/LoginView.vue') },
    { path: '/:pathMatch(.*)*', name: 'not-found', component: () => import('@/views/NotFound.vue') },
  ],
})

router.beforeEach((to) => {
  const auth = useAuthStore() // call inside the guard, after Pinia is installed
  if (to.meta.requiresAuth && !auth.isLoggedIn) {
    return { name: 'login', query: { redirect: to.fullPath } }
  }
  // returning nothing (or true) allows the navigation
})

export default router
```

The auth store, `LoginView.vue` and `NotFound.vue` are placeholders that this page does not define. Replace them with your own.

- **Lazy routes.** `component: () => import(...)` makes Vite emit a separate chunk that loads on first visit. Keep the landing page eager and lazy-load the rest.
- **Guards return a value.** Return `false` to cancel, a route location to redirect, or nothing to continue. The third `next` argument is deprecated: since Vue Router 5.0.3 it logs a warning in development and will be removed.
- **Stores in guards.** Call `useAuthStore()` inside the guard. At module top level, Pinia may not be installed yet.
- **Same component, new params.** Going from `/todos/1` to `/todos/2` reuses the component instance. Setup does not run again. Watch the param (`watch(() => route.params.id, ...)`) or use `props: true` and watch the prop.
- **Vue Router 5** merges the former unplugin-vue-router file-based routing into the core package (`vue-router/vite`). The manual route table above is what create-vue generates and needs no changes from v4. The docs say Vue Router 6 will be ESM only.

## Data fetching

For a plain SPA, a small composable is enough. It must cancel stale requests, track loading and errors, and refetch when its input changes.

```ts
// src/composables/useFetchJson.ts
import {
  onWatcherCleanup,
  ref,
  shallowRef,
  toValue,
  watchEffect,
  type MaybeRefOrGetter,
} from 'vue'

export function useFetchJson<T>(url: MaybeRefOrGetter<string>) {
  const data = shallowRef<T | null>(null)
  const error = shallowRef<Error | null>(null)
  const loading = ref(false)

  watchEffect(async () => {
    const controller = new AbortController()
    onWatcherCleanup(() => controller.abort()) // register before any await
    loading.value = true
    error.value = null
    try {
      // toValue(url) runs before the first await, so url is tracked
      const res = await fetch(toValue(url), { signal: controller.signal })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      data.value = (await res.json()) as T
    } catch (e) {
      if (!controller.signal.aborted) error.value = e as Error
    } finally {
      if (!controller.signal.aborted) loading.value = false
    }
  })

  return { data, error, loading }
}
```

```vue
<!-- src/views/TodoView.vue -->
<script setup lang="ts">
import { useFetchJson } from '@/composables/useFetchJson'
import type { Todo } from '@/stores/todos'

const { id } = defineProps<{ id: string }>()
const { data, error, loading } = useFetchJson<Todo>(
  () => `${import.meta.env.VITE_API_BASE}/todos/${id}`,
)
</script>

<template>
  <p v-if="loading">Loading...</p>
  <p v-else-if="error">Failed: {{ error.message }}</p>
  <h1 v-else-if="data">{{ data.title }}</h1>
</template>
```

Why each piece:

- `onWatcherCleanup` (Vue 3.5) aborts the previous request when `id` changes, so a slow old response cannot overwrite a newer one. It must be called before the first `await`.
- `shallowRef` avoids deep proxies on large JSON payloads that you replace, not mutate.
- `VITE_API_BASE` comes from `.env` files. Only variables prefixed with `VITE_` reach client code, and they are baked into the bundle in plain text. Never put secrets there.

Once you need caching, deduplication, retries or mutations, use a query library instead of growing this composable. Options include Pinia Colada (by the Pinia author, and an optional peer of Vue Router 5 data loaders) and TanStack Query for Vue. With Nuxt, use its built-in `useFetch` (see below).

## TypeScript and vue-tsc

Vite transpiles `.ts` and `.vue` files one by one and does not type-check them. The official docs say type checking belongs in the IDE and the build. create-vue wires that up:

```json
{
  "scripts": {
    "dev": "vite",
    "build": "run-p type-check \"build-only {@}\" --",
    "build-only": "vite build",
    "type-check": "vue-tsc --build",
    "test:unit": "vitest",
    "test:e2e": "playwright test"
  }
}
```

- `vue-tsc` wraps `tsc` and understands `.vue` files, including template expressions and component props. Plain `tsc` cannot read `.vue` files.
- `vue-tsc --build` uses project references (`tsconfig.app.json`, `tsconfig.node.json`, `tsconfig.vitest.json`), so app code, config files and tests each get the right globals.
- `npm run build` runs type-check and the Vite build in parallel. A type error fails the build even though the bundle would have compiled.
- The generated `tsconfig.app.json` turns on `noUncheckedIndexedAccess`. It catches `items[0].title` on a possibly empty array. Keep it.
- In the editor, install the official Vue extension (Vue - Official, formerly Volar). It uses the same language tools as vue-tsc.

## Testing

### Unit and component tests with Vitest and Vue Test Utils

The Vue docs recommend Vitest because it reuses the Vite config and transform pipeline. create-vue sets `environment: 'jsdom'` in `vitest.config.ts`.

```bash
npm install -D @pinia/testing
```

```ts
// src/components/__tests__/TodoList.spec.ts
import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createTestingPinia } from '@pinia/testing'
import TodoList from '../TodoList.vue'
import { useTodoStore } from '@/stores/todos'

describe('TodoList', () => {
  it('renders todos and calls toggle on click', async () => {
    const wrapper = mount(TodoList, {
      global: {
        plugins: [
          createTestingPinia({
            createSpy: vi.fn, // needed when Vitest globals are off
            initialState: {
              todos: { items: [{ id: 1, title: 'Write docs', done: false }] },
            },
          }),
        ],
      },
    })

    const store = useTodoStore()
    expect(wrapper.text()).toContain('Write docs')

    await wrapper.get('[data-testid="todo-1"]').trigger('click')
    expect(store.toggle).toHaveBeenCalledWith(1)
  })
})
```

- `createTestingPinia` stubs all actions with spies by default, so you test the component without the store logic. Pass `stubActions: false` to run real actions.
- `await` the `trigger()` call. DOM updates are applied on the next tick.
- Test stores and composables as plain functions too. For a store, call `setActivePinia(createPinia())` in `beforeEach` and use the store directly.

### End-to-end tests with Playwright

```ts
// e2e/todos.spec.ts
import { expect, test } from '@playwright/test'

test('deep link to a todo renders after a refresh', async ({ page }) => {
  await page.goto('/todos/1')
  await page.reload()
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
})
```

```bash
npx playwright install
npm run test:e2e
```

The generated `playwright.config.ts` starts `npm run dev` locally and `npm run preview` when `CI` is set. Testing against `preview` in CI checks the real production bundle. A refresh on a deep link, as above, is a cheap test for the history-mode rewrite described next.

## Build and the SPA history-mode rewrite

```bash
npm run build      # type-check + vite build into dist/
npm run preview    # serve dist/ locally on http://localhost:4173
```

`createWebHistory()` gives clean URLs such as `/todos/1`. There is no file at that path in `dist/`. The dev and preview servers fall back to `index.html` for you, so everything works locally. A plain static host returns 404 when a user refreshes or opens a deep link.

Fix it on the host: rewrite every unknown path to `/index.html`, and let the router render a not-found route (the `/:pathMatch(.*)*` route above). The host now returns 200 for every path, so the 404 page is a client-side concern.

```json
{
  "rewrites": [{ "source": "/(.*)", "destination": "/index.html" }]
}
```

That is a `vercel.json` for Vercel. Netlify, nginx, Azure Static Web Apps and others need their own equivalent; the Vue Router history-mode page lists them. If the app lives under a sub-path, set `base` in `vite.config.ts`. The router reads it through `import.meta.env.BASE_URL`.

`createWebHashHistory()` (`/#/todos/1`) needs no rewrite but gives worse URLs and SEO. Use it only when you cannot configure the host.

## Nuxt: when you need SSR

Nuxt is the Vue meta-framework, built on Vue, Vue Router and Vite, with a server engine (Nitro). It gives file-based routing, auto-imports, server API routes and several rendering modes.

```bash
npm create nuxt@latest my-nuxt-app
cd my-nuxt-app
npm run dev
```

Pick Nuxt over a Vite SPA when:

- Search engines or link previews must see real HTML on first load.
- First paint on slow devices matters more than the cost of running a server.
- You want backend endpoints in the same repo (`server/api/*`).
- Different routes need different strategies. `routeRules` in `nuxt.config.ts` can prerender `/`, cache `/blog/**` with ISR or SWR, and turn off SSR for `/admin/**`.

Default rendering is universal: the server renders HTML, then the client hydrates it and takes over. Gotchas that do not exist in an SPA:

- Code in setup runs on the server too. `window`, `document` and `localStorage` do not exist there. Use `onMounted` or `import.meta.client` checks.
- Fetch with `useFetch` or `useAsyncData`. They run on the server and pass the result to the client in the payload. A raw `fetch` in setup runs twice, once on each side.
- Output that differs between server and client (dates, random IDs, user-specific data) causes hydration mismatch warnings.
- Nuxt 4 puts application code under `app/` by default. The current docs require Node.js 22 or newer.

For a dashboard behind a login, a Vite SPA is simpler and cheaper to host. The trade-off mirrors Next.js versus a React SPA; see [Next.js](/docs/react/nextjs).

## Vue vs React

| Topic | Vue 3 | React |
| --- | --- | --- |
| Component format | Single-file component: template, script, style | Function component returning JSX |
| Local state | `ref` and `reactive`, mutated directly | `useState` with setter calls, see [useState](/docs/react/useState) |
| Re-rendering | Fine-grained dependency tracking per component | Component re-runs on state change; memoisation by hand or by the React Compiler |
| Derived values | `computed`, cached automatically | Compute during render, or `useMemo` |
| Side effects | `watch`, `watchEffect` | `useEffect` with a dependency array |
| Two-way binding | `v-model` and `defineModel` | Controlled inputs: value plus onChange |
| Reusable logic | Composables (`useXxx`) | Custom hooks (`useXxx`), with Rules of Hooks |
| Official router and store | Vue Router, Pinia | None official; React Router, TanStack Router, Zustand, Redux and others |
| Meta-framework | Nuxt | [Next.js](/docs/react/nextjs), React Router framework mode |
| Type checking templates | vue-tsc | Plain `tsc` (JSX is TypeScript) |

Short version: Vue ships more decisions (router, store, scaffolding) and its reactivity removes most manual memoisation. React has the bigger ecosystem and hiring pool, and JSX is just TypeScript, so tooling is simpler. Both are fine choices; team experience usually decides.

```mermaid
flowchart LR
  URL["Browser URL"] --> Router["Vue Router: routes and guards"]
  Router -->|"beforeEach reads"| Auth["Pinia auth store"]
  Router -->|"lazy import"| View["Route view component"]
  View -->|"props"| Child["Child component"]
  Child -->|"emit / v-model"| View
  View -->|"call actions"| Store["Pinia todo store"]
  Store -->|"reactive state via storeToRefs"| View
  Store -->|"fetch"| API["HTTP API"]
```

## Deploy

A Vite SPA build is static files in `dist/`. Any static host works: Vercel, Netlify, S3 with CloudFront, Azure Static Web Apps, GitHub Pages. The checklist is the same everywhere:

1. Build command `npm run build`, output directory `dist`.
2. Add the history-mode rewrite so every unknown path serves `/index.html`.
3. Set `VITE_*` variables in the host's build environment. They are read at build time, so changing one needs a rebuild.
4. Cache `dist/assets/*` for a long time (file names contain a content hash) and keep `index.html` short-lived, so users get new deploys.

For a step-by-step Vercel setup, including preview deployments and environment variables, see [Deploying to Vercel](/docs/cloud/vercel/deploy). Nuxt apps that use SSR need a server or serverless runtime; Nitro has presets for the common hosts.

## Gotchas

- **Forgetting `.value`.** In script, `if (isOpen)` on a ref is always truthy. vue-tsc and ESLint catch most cases.
- **`v-if` with `v-for` on the same element.** `v-if` runs first and cannot see the loop variable. Filter in a `computed` or wrap with `<template v-for>`.
- **Missing or index `:key` in `v-for`.** Use a stable ID. Index keys reuse the wrong DOM and component state when items move.
- **Mutating props.** Props are read-only. Emit an event or use `defineModel`.
- **Calling composables after `await`.** Lifecycle hooks and `inject` need the current instance, which is gone after the first `await` in setup.
- **Store at module top level.** `useXxxStore()` outside setup, a guard or an action may run before `app.use(createPinia())`.
- **Expecting setup to re-run on param change.** Same route component, new params, same instance. Watch the param.
- **Secrets in `VITE_*`.** Everything with that prefix ships to the browser.
- **Large objects in `ref`.** Deep proxies cost time on big, read-only data. Use `shallowRef` or `markRaw`.
- **Bumping TypeScript to 7 alone.** Keep it aligned with what vue-tsc supports.

## References

- [Vue.js Quick Start](https://vuejs.org/guide/quick-start.html)
- [Vue.js: `<script setup>`](https://vuejs.org/api/sfc-script-setup.html)
- [Vue.js: Reactivity Fundamentals](https://vuejs.org/guide/essentials/reactivity-fundamentals.html)
- [Vue.js: Watchers](https://vuejs.org/guide/essentials/watchers.html)
- [Vue.js: Props (reactive props destructure)](https://vuejs.org/guide/components/props.html)
- [Vue.js: Component v-model (defineModel)](https://vuejs.org/guide/components/v-model.html)
- [Vue.js: Composables](https://vuejs.org/guide/reusability/composables.html)
- [Vue.js: Using Vue with TypeScript](https://vuejs.org/guide/typescript/overview.html)
- [Vue.js: Testing](https://vuejs.org/guide/scaling-up/testing.html)
- [Announcing Vue 3.5](https://blog.vuejs.org/posts/vue-3-5)
- [Vue core changelog](https://github.com/vuejs/core/blob/main/CHANGELOG.md)
- [create-vue](https://github.com/vuejs/create-vue)
- [Vite: Features (TypeScript transpile only)](https://vite.dev/guide/features)
- [Vite: Env Variables and Modes](https://vite.dev/guide/env-and-mode)
- [Pinia: Defining a Store](https://pinia.vuejs.org/core-concepts/)
- [Pinia: Testing stores](https://pinia.vuejs.org/cookbook/testing.html)
- [Vue Router: Navigation Guards](https://router.vuejs.org/guide/advanced/navigation-guards.html)
- [Vue Router: Lazy Loading Routes](https://router.vuejs.org/guide/advanced/lazy-loading.html)
- [Vue Router: Different History modes](https://router.vuejs.org/guide/essentials/history-mode.html)
- [Vue Router: Migrating to v5](https://router.vuejs.org/guide/migration/v4-to-v5.html)
- [Vitest Guide](https://vitest.dev/guide/)
- [Vue Test Utils Guide](https://test-utils.vuejs.org/guide/)
- [Playwright: Installation](https://playwright.dev/docs/intro)
- [Nuxt: Installation](https://nuxt.com/docs/4.x/getting-started/installation)
- [Nuxt: Rendering Modes](https://nuxt.com/docs/4.x/guide/concepts/rendering)
- [Nuxt: Data Fetching](https://nuxt.com/docs/4.x/getting-started/data-fetching)
- [Vercel: Vite on Vercel](https://vercel.com/docs/frameworks/frontend/vite)
