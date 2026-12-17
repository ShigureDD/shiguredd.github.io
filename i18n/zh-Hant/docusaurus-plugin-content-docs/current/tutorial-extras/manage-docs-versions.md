---
sidebar_position: 1
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# 管理文件版本

Docusaurus 可以管理你的文件的多個版本。

## 建立文件版本

為你的專案發佈 1.0 版本：

```bash
npm run docusaurus docs:version 1.0
```

`docs` 資料夾會被複製到 `versioned_docs/version-1.0`，並會建立 `versions.json`。

你的文件現在有 2 個版本：

- `1.0` 位於 `http://localhost:3000/docs/`，是 1.0 版本的文件
- `current` 位於 `http://localhost:3000/docs/next/`，是**即將推出、尚未發佈的文件**

## 加入版本下拉選單

為了在各版本之間順暢切換，加入一個版本下拉選單。

修改 `docusaurus.config.js` 檔案：

```js title="docusaurus.config.js"
export default {
  themeConfig: {
    navbar: {
      items: [
        // highlight-start
        {
          type: 'docsVersionDropdown',
        },
        // highlight-end
      ],
    },
  },
};
```

文件版本下拉選單會出現在你的導覽列中：

![Docs Version Dropdown](./img/docsVersionDropdown.png)

## 更新現有版本

你可以在各版本對應的資料夾中編輯版本化文件：

- `versioned_docs/version-1.0/hello.md` 會更新 `http://localhost:3000/docs/hello`
- `docs/hello.md` 會更新 `http://localhost:3000/docs/next/hello`

## 參考資料

- [Docusaurus: Versioning](https://docusaurus.io/docs/versioning)
- [Docusaurus: Theme configuration](https://docusaurus.io/docs/api/themes/configuration)
- [Docusaurus: CLI](https://docusaurus.io/docs/cli)
