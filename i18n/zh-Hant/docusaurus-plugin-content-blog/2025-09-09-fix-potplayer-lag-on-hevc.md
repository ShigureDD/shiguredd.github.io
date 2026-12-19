---
title: "如何修正 PotPlayer 播放 HEVC/H.265 檔案時卡頓"
slug: potplayer-lag-on-hevc
authors:
  - name: Tom Lam
    title: Software Developer
    url: https://github.com/ShigureDD
    image_url: https://github.com/ShigureDD.png
tags:
  - PotPlayer
  - hevc
  - decoding
  - lag
  - lavfilters
date: 2025-09-09 GMT+8
description: "看看如何修正 PotPlayer 播放 HEVC/H.265 檔案時卡頓。"
---

## 1. 下載 [OpenCodec](https://potplayer.org/en/opencodec.html)

![2025-09-09-fix-potplayer-lag-on-hevc](../../../static/img/blog/2025-09-09-fix-potplayer-lag-on-hevc.png)

## 2. 安裝 OpenCodec

![2025-09-09-open-codec-for-potplayer](../../../static/img/blog/2025-09-09-open-codec-for-potplayer.png)

## 2.1 LavFilters

下載 [LavFilters](https://github.com/nevcairiel/lavfilters/releases)

在 PotPlayer 中加入 LavFilters
![2025-09-09-add-lavfilters](../../../static/img/blog/2025-09-09-potplayer-add-lavfilters.png)

## 3. 更改 PotPlayer 解碼器

開啟 PotPlayer > 設定（Settings）> 效能（Performance）> 濾鏡控制（Filters control）> 影像解碼器（Video Decoder）
![2025-09-09-change-decoder](../../../static/img/blog/2025-09-09-change-decoder.png)
參考資料：\
[OpenCodec for PotPlayer](https://potplayer.org/en/opencodec.html)\
[Lavfilters](https://github.com/nevcairiel/lavfilters/releases)\
[how-to-play-hevc-h265-files-with-potplayer](https://www.free-codecs.com/guides/how-to-play-hevc-h265-files-with-potplayer.htm)
