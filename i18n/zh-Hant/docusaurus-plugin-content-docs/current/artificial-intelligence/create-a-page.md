---
sidebar_position: 1
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# 建立頁面

將 **Markdown 或 React** 檔案加入 `src/pages` 即可建立**獨立頁面**：

- `src/pages/index.js` → `localhost:3000/`
- `src/pages/foo.md` → `localhost:3000/foo`
- `src/pages/foo/bar.js` → `localhost:3000/foo/bar`

## 建立你的第一個 React 頁面

建立檔案 `src/pages/my-react-page.js`：

```jsx title="src/pages/my-react-page.js"
import React from 'react';
import Layout from '@theme/Layout';

export default function MyReactPage() {
  return (
    <Layout>
      <h1>My React page</h1>
      <p>This is a React page</p>
    </Layout>
  );
}
```

新頁面將可於 [http://localhost:3000/my-react-page](http://localhost:3000/my-react-page) 瀏覽。

## 建立你的第一個 Markdown 頁面

建立檔案 `src/pages/my-markdown-page.md`：

```mdx title="src/pages/my-markdown-page.md"
# My Markdown page

This is a Markdown page
```

新頁面將可於 [http://localhost:3000/my-markdown-page](http://localhost:3000/my-markdown-page) 瀏覽。

## 參考資料

- [Docusaurus documentation: Creating Pages](https://docusaurus.io/docs/creating-pages)
- [Docusaurus tutorial: Create a Page](https://tutorial.docusaurus.io/docs/tutorial-basics/create-a-page/)
