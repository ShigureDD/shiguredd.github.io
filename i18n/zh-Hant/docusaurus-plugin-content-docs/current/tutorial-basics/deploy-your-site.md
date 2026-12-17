---
sidebar_position: 5
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# 部署你的網站

Docusaurus 是一個**靜態網站產生器**（亦稱為 **[Jamstack](https://jamstack.org/)**）。

它會將你的網站建置成簡單的**靜態 HTML、JavaScript 和 CSS 檔案**。

## 建置你的網站

建置**正式環境**版本的網站：

```bash
npm run build
```

靜態檔案會產生在 `build` 資料夾中。

## 部署你的網站

在本機測試正式環境建置：

```bash
npm run serve
```

`build` 資料夾現在會在 [http://localhost:3000/](http://localhost:3000/) 提供服務。

你現在可以輕鬆將 `build` 資料夾部署到**幾乎任何地方**，**免費**或只需極少費用（請閱讀 **[部署指南](https://docusaurus.io/docs/deployment)**）。

## 參考資料

- [Docusaurus: Deployment](https://docusaurus.io/docs/deployment)
- [Docusaurus: CLI](https://docusaurus.io/docs/cli)
- [Jamstack](https://jamstack.org/)
