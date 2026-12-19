---
sidebar_position: 2
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# 翻譯你的網站

我們來將 `docs/intro.md` 翻譯成法文。

## 設定 i18n

修改 `docusaurus.config.js` 以加入對 `fr` 語系的支援：

```js title="docusaurus.config.js"
export default {
  i18n: {
    defaultLocale: 'en',
    locales: ['en', 'fr'],
  },
};
```

## 翻譯文件

將 `docs/intro.md` 檔案複製到 `i18n/fr` 資料夾：

```bash
mkdir -p i18n/fr/docusaurus-plugin-content-docs/current/

cp docs/intro.md i18n/fr/docusaurus-plugin-content-docs/current/intro.md
```

將 `i18n/fr/docusaurus-plugin-content-docs/current/intro.md` 翻譯成法文。

## 啟動本地化網站

以法文語系啟動你的網站：

```bash
npm run start -- --locale fr
```

你的本地化網站可在 [http://localhost:3000/fr/](http://localhost:3000/fr/) 瀏覽，而 `Getting Started` 頁面已被翻譯。

:::warning

在開發模式下，你一次只能使用一個語系。

:::

## 加入語系下拉選單

為了在各語言之間順暢切換，加入一個語系下拉選單。

修改 `docusaurus.config.js` 檔案：

```js title="docusaurus.config.js"
export default {
  themeConfig: {
    navbar: {
      items: [
        // highlight-start
        {
          type: 'localeDropdown',
        },
        // highlight-end
      ],
    },
  },
};
```

語系下拉選單現在會出現在你的導覽列中：

![Locale Dropdown](./img/localeDropdown.png)

## 建置本地化網站

為特定語系建置你的網站：

```bash
npm run build -- --locale fr
```

或一次建置包含所有語系的網站：

```bash
npm run build
```

## 參考資料

- [Docusaurus: i18n - Tutorial](https://docusaurus.io/docs/i18n/tutorial)
- [Docusaurus: i18n - Introduction](https://docusaurus.io/docs/i18n/introduction)
- [Docusaurus: Theme configuration](https://docusaurus.io/docs/api/themes/configuration)
- [Docusaurus: Admonitions](https://docusaurus.io/docs/markdown-features/admonitions)
