---
sidebar_position: 1
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# Create a Page

Add **Markdown or React** files to `src/pages` to create a **standalone page**:

- `src/pages/index.js` → `localhost:3000/`
- `src/pages/foo.md` → `localhost:3000/foo`
- `src/pages/foo/bar.js` → `localhost:3000/foo/bar`

## Create your first React Page

Create a file at `src/pages/my-react-page.js`:

```jsx title="src/pages/my-react-page.js"
import React from "react";
import Layout from "@theme/Layout";

export default function MyReactPage() {
  return (
    <Layout>
      <h1>My React page</h1>
      <p>This is a React page</p>
    </Layout>
  );
}
```

A new page is now available at [http://localhost:3000/my-react-page](http://localhost:3000/my-react-page).

## Create your first Markdown Page

Create a file at `src/pages/my-markdown-page.md`:

```mdx title="src/pages/my-markdown-page.md"
# My Markdown page

This is a Markdown page
```

```jsx live
function Counter() {
  const [count, setCount] = React.useState(0);
  return (
    <button onClick={() => setCount((c) => c + 1)}>
      Clicked {count} times
    </button>
  );
}
```

A new page is now available at [http://localhost:3000/my-markdown-page](http://localhost:3000/my-markdown-page).

## References

- [Creating Pages - Docusaurus](https://docusaurus.io/docs/creating-pages)
- [Create a Page - Docusaurus tutorial](https://tutorial.docusaurus.io/docs/tutorial-basics/create-a-page/)
- [Code blocks: Interactive code editor - Docusaurus](https://docusaurus.io/docs/markdown-features/code-blocks#interactive-code-editor)
- [useState - React](https://react.dev/reference/react/useState)
