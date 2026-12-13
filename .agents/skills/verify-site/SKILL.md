---
name: verify-site
description: Build ShigureDD's Blog and verify layout and CSS in Google Chrome through the Chrome DevTools MCP (desktop and mobile, light and dark mode, console errors, overflow). Use before committing any change, and always for UI or CSS changes.
---

# Verify the site before committing

## 1. Build (required for every commit)

```powershell
$env:ALGOLIA_APP_ID='local'; $env:ALGOLIA_API_KEY='local'
node node_modules/@docusaurus/core/bin/docusaurus.mjs build
```

- Must print `[SUCCESS] Generated static files in "build"`.
- Needs network (Redocusaurus fetches a remote spec). In a sandbox, run the build outside it.
- Compare warnings with `master`. Do not introduce new ones: broken anchors, undefined blog tags, `@import rules must precede all rules`.
- For `.ts`/`.tsx` changes also run `node node_modules/typescript/bin/tsc` (exit code 0).

Then run the site tests against the fresh build:

```powershell
yarn test   # or: node --test tests/site.test.mjs
```

All tests must pass. A failure in "owner's full name does not appear" lists the files to fix; replace the name with "Tom Lam", "Tom" or "ShigureDD".

## 2. Serve the build

```powershell
node node_modules/@docusaurus/core/bin/docusaurus.mjs serve --port 3210 --no-open
```

Run it as a background/daemon task. The browser must be able to reach the port, so in a sandboxed agent start the server outside the sandbox. Stop it when done.

## 3. Check in Chrome with the Chrome DevTools MCP

Read the tool schemas first (`new_page`, `navigate_page`, `emulate`, `take_screenshot`, `evaluate_script`, `list_console_messages`).

For every changed page:

1. `new_page` / `navigate_page` to `http://localhost:3210/<path>`.
2. Desktop: `emulate` with `viewport: "1440x900x1"`, `colorScheme: "dark"`. Full-page `take_screenshot` (jpeg, quality 60) and look at it.
3. Mobile: `emulate` with `viewport: "390x844x2,mobile,touch"`.
4. Both themes. The site defaults to dark; switch with:
   `() => { localStorage.setItem('theme','light'); location.reload(); }`
5. Overflow and theme check with `evaluate_script`:

   ```js
   () => ({
     theme: document.documentElement.dataset.theme,
     overflowX: document.documentElement.scrollWidth > innerWidth,
     wide: [...document.querySelectorAll('main *')]
       .filter(e => e.getBoundingClientRect().right > innerWidth + 1)
       .slice(0, 5).map(e => e.tagName + '.' + e.className),
   })
   ```

6. `list_console_messages`: no errors from our code. The TradingView ticker in the footer is third-party; ignore its noise.
7. For a specific element, read computed styles with `evaluate_script` (`getComputedStyle(el).border`, `.color`, `.fontFamily`) instead of guessing.

## 4. What to look for

- Text contrast in both themes (headings, links, buttons, code).
- Buttons have visible borders and hover states.
- Grids collapse to one column on mobile; cards keep readable text width.
- Tables and code blocks scroll inside their container, not the page.
- Mermaid diagrams render (no raw code, no "Syntax error" box).
- Sidebar, breadcrumbs and "Next/Previous" links point to the right pages.

## 5. Report

In the PR body, give the build and `yarn test` results, then list the pages checked, the viewports and themes, and any problem found and fixed.
