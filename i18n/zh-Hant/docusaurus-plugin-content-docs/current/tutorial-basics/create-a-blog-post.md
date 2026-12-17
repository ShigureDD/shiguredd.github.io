---
sidebar_position: 3
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# 建立網誌文章

Docusaurus 會為**每篇網誌文章建立一個頁面**，同時亦會建立**網誌索引頁**、**標籤系統**、**RSS** 訂閱源……

## 建立你的第一篇文章

在 `blog/2021-02-28-greetings.md` 建立一個檔案：

```md title="blog/2021-02-28-greetings.md"
---
slug: greetings
title: Greetings!
authors:
  - name: Joel Marcey
    title: Co-creator of Docusaurus 1
    url: https://github.com/JoelMarcey
    image_url: https://github.com/JoelMarcey.png
  - name: Sébastien Lorber
    title: Docusaurus maintainer
    url: https://sebastienlorber.com
    image_url: https://github.com/slorber.png
tags: [greetings]
---

Congratulations, you have made your first post!

Feel free to play around and edit this post as much as you like.
```

新的網誌文章現在可在 [http://localhost:3000/blog/greetings](http://localhost:3000/blog/greetings) 瀏覽。

## 參考資料

- [Docusaurus: Blog](https://docusaurus.io/docs/blog)
- [Docusaurus: plugin-content-blog](https://docusaurus.io/docs/api/plugins/@docusaurus/plugin-content-blog)
