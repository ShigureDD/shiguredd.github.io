---
title: "修正 Docusaurus 中的 Mermaid"
slug: fix-mermaid-in-docusaurus
authors:
  - name: Tom Lam
    title: Software Developer
    url: https://github.com/ShigureDD
    image_url: https://github.com/ShigureDD.png
tags:
  - mermaid
  - docusaurus
  - blog
date: 2025-08-26 GMT+8
description: "修正 Docusaurus 中的 Mermaid"
---

## 修正方法

在 .yarnrc.yml 檔案中，把 **nodeLinker** 由 **pnpm** 改為 **node-modules**

```yml
nodeLinker: node-modules

pnpMode: strict

yarnPath: .yarn/releases/yarn-4.9.2.cjs
```

參考資料：\
[Mermaid plugin breaks the document project when Yarn v4 is used and PnP is enabled](https://github.com/facebook/docusaurus/issues/10645)
