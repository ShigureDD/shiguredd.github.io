---
sidebar_position: 2
description: "Vue 3 配合 Vite 與 TypeScript 的工程筆記：create-vue、script setup、reactivity 陷阱、元件、composables、Pinia、Vue Router、測試、建置、部署、Nuxt 以及 Vue 與 React 的比較。"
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

Vue 是一個以元件建構使用者介面的前端框架。一個元件就是一個 `.vue` 檔案，包含 template、script 和 styles。Vue 會追蹤每個元件讀取了哪些 reactive 值，只重新渲染有變動的部分。這篇筆記涵蓋 Vue 3 配合 Vite 與 TypeScript，即官方 scaffolding 工具產生的技術組合。它是一份實用參考：該選甚麼、為甚麼，以及哪裏容易出事。

## 目前版本

| 項目 | 版本（npm `latest`，2026 年 12 月查核） | 備註 |
| --- | --- | --- |
| Vue | 3.5.48 | 3.6 仍是 release candidate（`rc` tag 上是 `3.6.0-rc.20`）。create-vue 以 `--vue-rc` 提供。 |
| create-vue | 3.20261210.1 | 需要 Node.js `^22.18.0` 或 `>=24.12.0`。 |
| Vite | 8.4.6 | 需要 Node.js `^20.19.0` 或 `>=22.12.0`。Vite 8 依賴 Rolldown 進行打包。 |
| Vue Router | 5.7.7 | 如果不使用 file-based routing，從 v4 升級沒有 breaking changes。 |
| Pinia | 4.1.1 | 只提供 ESM（`"type": "module"`，單一 ESM export）。 |
| Vitest | 5.1.2 | |
| Vue Test Utils | 2.6.0 | |
| vue-tsc | 3.4.4 | create-vue 把 `typescript` 固定在 `~6.0.0`，而不是 npm `latest` 的 7.1.2。 |
| Playwright | 1.66.1 | |
| Nuxt | 4.7.1 | Nuxt 5 仍在 alpha（`5.0.0-alpha.1`）。 |

版本來自 npm registry 和 create-vue 的範本。它們更新很快，請把這個表當作快照。

:::warning
TypeScript 7 是 npm 的 `latest` tag，但 create-vue 仍然把 TypeScript 6 與 vue-tsc 配對。我找不到 Vue 官方說明 vue-tsc 支援 TypeScript 7。在 Vue language tools 另有說明之前，請保留 create-vue 選定的版本。
:::

## 用 create-vue 建立專案

```bash
npm create vue@latest my-app -- --ts --router --pinia --vitest --playwright --eslint
cd my-app
npm install
npm run dev
```

保留 `@latest`。沒有它，npm 可能會執行快取中過時的 create-vue。在 PowerShell 中，雙橫線要加引號：`npm create vue@latest my-app '--' --ts`。不加任何旗標執行，則會改為互動式提問。

為甚麼選這個組合：Vite 提供快速的開發伺服器和正式建置，Vue Router 和 Pinia 是官方的 router 和 store，而 Vitest 重用 Vite 設定，所以測試編譯程式碼的方式與應用程式相同。

產生的目錄結構（已精簡）：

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

`@/` 在 `vite.config.ts`（`resolve.alias`）和 `tsconfig.app.json`（`paths`）中都對應到 `src/`。改其中一個，就要同時改另一個。

## 單檔元件與 `<script setup>`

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

- `<script setup>` 是 Composition API 的編譯期語法糖。頂層的綁定和 import 可直接在 template 使用，所以不需要 `return`，也不需要 `export default`。
- `lang="ts"` 在該區塊啟用 TypeScript。Vite 只會移除型別，不會檢查型別（見下文 TypeScript 一節）。
- `scoped` 樣式會加上 data attribute selector，所以不會洩漏到子元件。父元件的 scoped 樣式只會影響子元件的根元素。
- 在 template 中，ref 會自動解包：寫 `count`，而不是 `count.value`。在 script 中則需要 `.value`。

Options API（`data`、`methods`、`computed` 選項）仍然可用。這篇筆記的新程式碼使用 `<script setup>`，因為它的 TypeScript 推斷較好，也方便把邏輯抽出成 composables。

## Reactivity

| API | 用途 | 備註 |
| --- | --- | --- |
| `ref(value)` | 任何單一值，包括物件 | 在 script 中透過 `.value` 讀寫。 |
| `reactive(obj)` | 永遠不會被整個替換的物件 | 回傳一個 proxy。只適用於物件、陣列、`Map` 和 `Set`。 |
| `computed(fn)` | 衍生值 | 會快取，直到依賴改變。getter 不要有副作用。 |
| `watch(source, cb)` | 特定來源改變時執行副作用 | 預設為 lazy。會提供舊值和新值。 |
| `watchEffect(fn)` | 依賴於其讀取內容的副作用 | 立即執行，並自動追蹤依賴。 |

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

預設選擇：到處都用 `ref`。它適用於原始值和物件，而且整個替換值時仍保持 reactivity。對於只會修改、不會替換的表單類物件，才用 `reactive`。

### 陷阱

1. **解構 `reactive` 物件會失去 reactivity。** `const { count } = state` 只複製了當下的數字。之後 `state.count` 的變動不會傳到 `count`。

   ```ts
   import { reactive, toRef, toRefs } from 'vue'

   const state = reactive({ count: 0, name: 'demo' })

   let { count } = state          // plain number, disconnected
   const { name } = toRefs(state) // name is a Ref linked to state.name
   const countRef = toRef(state, 'count')

   count++                        // does not change state.count
   countRef.value++               // changes state.count
   ```

   當 composable 回傳 reactive 物件而呼叫者想解構時，使用 `toRefs`。

2. **替換 `reactive` 物件會斷開連結。** `state = reactive({ ... })` 會建立新的 proxy；template 和 watcher 仍然指向舊的那個。如果需要替換值，請用 `ref`。

3. **watch 屬性值而不是 getter。** `watch(state.count, cb)` 傳入的是一個數字，Vue 無法 watch。請用 `watch(() => state.count, cb)`。

4. **深層 watch。** 對 `reactive` 物件的 `watch` 預設是深層的。對持有物件的 `ref` 進行 `watch`，只有在 `.value` 被替換時才觸發，除非傳入 `{ deep: true }`。深層 watch 會走訪整個物件，所以只用於小物件。

5. **非同步 `watchEffect` 只追蹤第一個 `await` 之前的讀取。** 在 `await` 之後讀取的值都不是依賴。

6. **Pinia store 需要 `storeToRefs`。** 從 store 解構 state 或 getters 會遇到和 `reactive` 一樣的問題。actions 可以直接解構。

7. **Props 解構。** 從 Vue 3.5 起，`const { title } = defineProps<...>()` 在同一個 `<script setup>` 中保持 reactive，因為編譯器會把 `title` 改寫為 `props.title`。把 `title` 傳入一般函式或 `watch(title, ...)` 仍然只是傳值。請用 getter：`watch(() => title, ...)`。

## 元件：props、emits、v-model 與 slots

一個小型 todo 例子。父元件擁有資料；子元件接收 props、發出事件並綁定 model。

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

- `defineProps`、`defineEmits` 和 `defineModel` 是編譯器巨集。不要 import 它們。
- 只用型別的寫法（`defineProps<...>()`）讓 vue-tsc 可以在父元件的 template 中進行型別檢查。
- Props 向下流動且是唯讀的。要改變父元件的資料，請發出事件或使用 `defineModel`。修改 prop 物件的巢狀欄位在執行時可行，但會隱藏資料流；避免這樣做。
- `defineModel`（自 Vue 3.4 起穩定）會宣告一個 `modelValue` prop 和一個 `update:modelValue` 事件，並回傳一個 ref。寫入它就會發出事件。具名 model（`v-model:title`）請用 `defineModel('title')`。
- Slots 把 template 內容傳入子元件。scoped slot（`<slot :title="title">`）讓父元件可以用子元件的資料來渲染。如果想要有型別的 slots，使用 `defineSlots`。
- 對於 template ref，Vue 3.5 新增了 `useTemplateRef('name')`，對應 template 中的 `ref="name"`。

## Composables

Composable 是一個使用 Composition API 並回傳 reactive 狀態的函式。它是 Vue 分享有狀態邏輯的方式，類似 React 的 custom hooks。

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

讓 composables 行為可預測的規則：

- 命名為 `useXxx`，並在 `<script setup>` 或另一個 composable 的頂層同步呼叫。其中的 lifecycle hooks 和 watchers 會綁定到當前元件；在 `await` 之後，就沒有當前元件了。
- 回傳由 ref 組成的物件，而不是 `reactive` 物件，讓呼叫者可以解構。
- 接受 `MaybeRefOrGetter` 輸入並用 `toValue()` 讀取，讓呼叫者可以傳入值、ref 或 getter。
- 在呼叫時就存取 `window` 或 `localStorage` 的 composables 會在 SSR 中出錯。加上防護，或把存取移到 `onMounted`。

## 用 Pinia 管理狀態

Pinia 是官方的 store。用它來管理許多互不相關的元件共用的狀態：已登入的用戶、購物車、快取的列表。本地 UI 狀態（例如展開的下拉選單）留在元件內。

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

為甚麼用 setup 語法：它和元件中使用的 Composition API 相同，所以 `ref` 是 state，`computed` 是 getter，函式是 action。兩個要注意的地方：

- 從 setup 函式回傳每一項 state。沒有回傳的私有 state 對 devtools、SSR hydration 和 plugins 都是不可見的。
- Setup store 沒有內建的 `$reset()`。如果需要，請自行實作。

## 用 Vue Router 處理路由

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

auth store、`LoginView.vue` 和 `NotFound.vue` 都是佔位用的，本頁沒有定義。請換成你自己的實作。

- **Lazy routes。** `component: () => import(...)` 讓 Vite 產生一個獨立的 chunk，在首次造訪時才載入。首頁保持 eager 載入，其餘頁面用 lazy 載入。
- **Guards 回傳值。** 回傳 `false` 取消導航，回傳路由位置以重新導向，或不回傳任何值以繼續。第三個參數 `next` 已被棄用：自 Vue Router 5.0.3 起，它在開發環境會顯示警告，並將被移除。
- **在 guards 中使用 store。** 在 guard 內呼叫 `useAuthStore()`。在模組頂層，Pinia 可能尚未安裝。
- **同一元件，新參數。** 從 `/todos/1` 到 `/todos/2` 會重用元件實例。setup 不會再次執行。請 watch 參數（`watch(() => route.params.id, ...)`），或使用 `props: true` 並 watch 該 prop。
- **Vue Router 5** 把原本的 unplugin-vue-router file-based routing 併入核心套件（`vue-router/vite`）。上面的手動路由表是 create-vue 產生的寫法，從 v4 升級不需任何修改。文件指出 Vue Router 6 將只支援 ESM。

## 資料擷取

對於一般 SPA，一個小型 composable 就足夠。它必須取消過時的請求、追蹤載入和錯誤狀態，並在輸入改變時重新擷取。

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

每個部分的原因：

- `onWatcherCleanup`（Vue 3.5）會在 `id` 改變時中止上一個請求，所以較慢的舊回應不會覆蓋較新的回應。它必須在第一個 `await` 之前呼叫。
- `shallowRef` 避免對大型 JSON 資料建立深層 proxy，適用於會被整個替換而不是修改的資料。
- `VITE_API_BASE` 來自 `.env` 檔案。只有以 `VITE_` 為前綴的變數會傳到用戶端程式碼，而且它們會以純文字寫入 bundle。切勿把機密放在那裏。

當你需要快取、去重、重試或 mutations 時，請改用 query 函式庫，而不是不斷擴充這個 composable。選項包括 Pinia Colada（由 Pinia 作者開發，也是 Vue Router 5 data loaders 的可選 peer）和 TanStack Query for Vue。使用 Nuxt 時，請用它內建的 `useFetch`（見下文）。

## TypeScript 與 vue-tsc

Vite 逐個轉譯 `.ts` 和 `.vue` 檔案，不會進行型別檢查。官方文件指出型別檢查應在 IDE 和建置流程中進行。create-vue 已設定好：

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

- `vue-tsc` 包裝了 `tsc` 並理解 `.vue` 檔案，包括 template 表達式和元件 props。一般的 `tsc` 無法讀取 `.vue` 檔案。
- `vue-tsc --build` 使用 project references（`tsconfig.app.json`、`tsconfig.node.json`、`tsconfig.vitest.json`），所以應用程式碼、設定檔和測試各自取得正確的 globals。
- `npm run build` 會並行執行 type-check 和 Vite 建置。即使 bundle 本可編譯成功，型別錯誤也會令建置失敗。
- 產生的 `tsconfig.app.json` 開啟了 `noUncheckedIndexedAccess`。它能捕捉在可能為空的陣列上使用 `items[0].title`。請保留它。
- 在編輯器中，安裝官方 Vue 擴充功能（Vue - Official，前稱 Volar）。它與 vue-tsc 使用相同的 language tools。

## 測試

### 用 Vitest 和 Vue Test Utils 進行單元與元件測試

Vue 文件推薦 Vitest，因為它重用 Vite 的設定和轉換流程。create-vue 在 `vitest.config.ts` 中設定了 `environment: 'jsdom'`。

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

- `createTestingPinia` 預設會以 spy 取代所有 actions，所以你可以在不執行 store 邏輯的情況下測試元件。傳入 `stubActions: false` 以執行真正的 actions。
- 對 `trigger()` 呼叫使用 `await`。DOM 更新會在下一個 tick 套用。
- 也把 stores 和 composables 當作一般函式來測試。測試 store 時，在 `beforeEach` 中呼叫 `setActivePinia(createPinia())`，然後直接使用該 store。

### 用 Playwright 進行端對端測試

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

產生的 `playwright.config.ts` 在本地會啟動 `npm run dev`，在設定了 `CI` 時則啟動 `npm run preview`。在 CI 中對 `preview` 進行測試，可以檢查真正的正式 bundle。像上面那樣在深層連結上重新整理，是測試下一節 history-mode rewrite 的低成本方法。

## 建置與 SPA history-mode rewrite

```bash
npm run build      # type-check + vite build into dist/
npm run preview    # serve dist/ locally on http://localhost:4173
```

`createWebHistory()` 提供乾淨的 URL，例如 `/todos/1`。`dist/` 中並沒有對應該路徑的檔案。開發和預覽伺服器會自動回退到 `index.html`，所以在本地一切正常。一般的靜態主機在用戶重新整理或開啟深層連結時會回傳 404。

在主機上修正：把所有未知路徑 rewrite 到 `/index.html`，並讓 router 渲染一個 not-found 路由（即上面的 `/:pathMatch(.*)*` 路由）。主機現在對每個路徑都回傳 200，所以 404 頁面變成用戶端的責任。

```json
{
  "rewrites": [{ "source": "/(.*)", "destination": "/index.html" }]
}
```

這是 Vercel 用的 `vercel.json`。Netlify、nginx、Azure Static Web Apps 等需要各自的對應設定；Vue Router 的 history-mode 頁面有列出。如果應用程式位於子路徑下，請在 `vite.config.ts` 中設定 `base`。router 會透過 `import.meta.env.BASE_URL` 讀取它。

`createWebHashHistory()`（`/#/todos/1`）不需要 rewrite，但 URL 和 SEO 較差。只在無法設定主機時使用。

## Nuxt：需要 SSR 時

Nuxt 是 Vue 的 meta-framework，建基於 Vue、Vue Router 和 Vite，並附帶伺服器引擎（Nitro）。它提供 file-based routing、auto-imports、伺服器 API 路由和多種渲染模式。

```bash
npm create nuxt@latest my-nuxt-app
cd my-nuxt-app
npm run dev
```

在以下情況選擇 Nuxt 而不是 Vite SPA：

- 搜尋引擎或連結預覽必須在首次載入時看到真正的 HTML。
- 在慢速裝置上的首次繪製，比運行伺服器的成本更重要。
- 你想把後端 endpoints 放在同一個 repo（`server/api/*`）。
- 不同路由需要不同策略。`nuxt.config.ts` 中的 `routeRules` 可以預先渲染 `/`、以 ISR 或 SWR 快取 `/blog/**`，以及為 `/admin/**` 關閉 SSR。

預設渲染是 universal：伺服器渲染 HTML，然後用戶端進行 hydrate 並接手。SPA 中不存在的陷阱：

- setup 中的程式碼也會在伺服器上執行。那裏沒有 `window`、`document` 和 `localStorage`。請使用 `onMounted` 或 `import.meta.client` 檢查。
- 用 `useFetch` 或 `useAsyncData` 擷取資料。它們在伺服器上執行，並透過 payload 把結果傳給用戶端。在 setup 中直接使用 `fetch` 會執行兩次，兩端各一次。
- 伺服器與用戶端輸出不同的內容（日期、隨機 ID、用戶專屬資料）會導致 hydration mismatch 警告。
- Nuxt 4 預設把應用程式碼放在 `app/` 下。目前的文件要求 Node.js 22 或以上。

對於登入後才能使用的 dashboard，Vite SPA 更簡單，託管成本也更低。這個取捨與 Next.js 對比 React SPA 相同；見 [Next.js](/docs/react/nextjs)。

## Vue 與 React

| 主題 | Vue 3 | React |
| --- | --- | --- |
| 元件格式 | 單檔元件：template、script、style | 回傳 JSX 的函式元件 |
| 本地狀態 | `ref` 和 `reactive`，直接修改 | `useState` 配合 setter 呼叫，見 [useState](/docs/react/useState) |
| 重新渲染 | 每個元件的細粒度依賴追蹤 | 狀態改變時元件重新執行；手動 memoisation 或由 React Compiler 處理 |
| 衍生值 | `computed`，自動快取 | 在渲染時計算，或用 `useMemo` |
| 副作用 | `watch`、`watchEffect` | `useEffect` 配合依賴陣列 |
| 雙向綁定 | `v-model` 和 `defineModel` | Controlled inputs：value 加 onChange |
| 可重用邏輯 | Composables（`useXxx`） | Custom hooks（`useXxx`），需遵守 Rules of Hooks |
| 官方 router 和 store | Vue Router、Pinia | 沒有官方方案；React Router、TanStack Router、Zustand、Redux 等 |
| Meta-framework | Nuxt | [Next.js](/docs/react/nextjs)、React Router framework mode |
| Template 型別檢查 | vue-tsc | 一般 `tsc`（JSX 就是 TypeScript） |

簡而言之：Vue 預先替你做了更多決定（router、store、scaffolding），它的 reactivity 也省去大部分手動 memoisation。React 的生態系統和人才市場更大，而 JSX 就是 TypeScript，所以工具鏈更簡單。兩者都是好選擇；通常由團隊經驗決定。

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

## 部署

Vite SPA 的建置結果是 `dist/` 中的靜態檔案。任何靜態主機都可以：Vercel、Netlify、S3 配合 CloudFront、Azure Static Web Apps、GitHub Pages。檢查清單在哪裏都一樣：

1. 建置指令 `npm run build`，輸出目錄 `dist`。
2. 加入 history-mode rewrite，讓所有未知路徑都回傳 `/index.html`。
3. 在主機的建置環境設定 `VITE_*` 環境變數。它們在建置時讀取，所以更改後需要重新建置。
4. 為 `dist/assets/*` 設定長時間快取（檔名包含內容 hash），並讓 `index.html` 的快取時間保持很短，讓用戶取得新的部署。

逐步的 Vercel 設定，包括 preview deployments 和環境變數，請見 [Deploying to Vercel](/docs/cloud/vercel/deploy)。使用 SSR 的 Nuxt 應用程式需要伺服器或 serverless runtime；Nitro 為常見主機提供了 presets。

## 常見陷阱

- **忘記 `.value`。** 在 script 中，對 ref 寫 `if (isOpen)` 永遠為 truthy。vue-tsc 和 ESLint 能捕捉大部分情況。
- **`v-if` 與 `v-for` 放在同一元素上。** `v-if` 先執行，看不到迴圈變數。請在 `computed` 中過濾，或用 `<template v-for>` 包裹。
- **`v-for` 缺少 `:key` 或用 index 作 key。** 使用穩定的 ID。當項目移動時，index key 會重用錯誤的 DOM 和元件狀態。
- **修改 props。** Props 是唯讀的。請發出事件或使用 `defineModel`。
- **在 `await` 之後呼叫 composables。** Lifecycle hooks 和 `inject` 需要當前實例，而在 setup 中第一個 `await` 之後它就不存在了。
- **在模組頂層使用 store。** 在 setup、guard 或 action 之外呼叫 `useXxxStore()`，可能會在 `app.use(createPinia())` 之前執行。
- **以為參數改變時 setup 會重新執行。** 同一個路由元件、新的參數、同一個實例。請 watch 參數。
- **把機密放在 `VITE_*`。** 帶有這個前綴的所有內容都會傳送到瀏覽器。
- **在 `ref` 中放大型物件。** 對大型唯讀資料建立深層 proxy 很耗時。請使用 `shallowRef` 或 `markRaw`。
- **單獨把 TypeScript 升級到 7。** 請保持與 vue-tsc 支援的版本一致。

## 參考資料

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
