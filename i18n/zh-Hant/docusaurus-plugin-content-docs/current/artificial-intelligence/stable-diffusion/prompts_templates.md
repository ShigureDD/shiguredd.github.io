---
sidebar_position: 1
description: Stable Diffusion 的提示詞範本
author: ShigureDD
tags:
  - prompt
  - stable-diffusion

keywords:
  - prompt
  - stable-diffusion
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# 提示詞範本

提示詞範本有兩種：

1. NLP
2. Tags

## NLP 提示詞

例子：

```
A girl with long hair running in the forest.
```

## Tags 提示詞

- 角色
  - 常見特徵：1 girl
  - 角色名稱（可選）：saber
    - 出處：/(fate)/
  - 畫師風格：@artist_name
  - 角色細節：
    - 基本資訊：solo , long hair,
    - 頭髮：black hair, brown hair, gradient hair color
    - 眼睛：blue eyes, green eyes, brown eyes, half eyes closed, gaze
    - 情緒：happy, sad, angry
    - 臉部細節：wavy_mouth, open_mouth, smile
    - 身形：slim body, normal body, fat body
    - 身體細節：collarbone, breast, armpits
    - 皮膚：light skin, dark skin, shiny skin, shiny
  - 服裝
    - 衣著：school uniform, dress, open clothes
    - 細節：
      - 袖：short sleeve, long sleeve
      - 褲：short pants, long pants
      - 裙：short skirt, long skirt
      - 風格：transparent, see through
  - 動作
    - 動作：walk, run, jump, dance
    - 姿勢：sitting, standing, lying, squeezing, one leg up, kneeling
- 背景
  - 天空：day, night, sun set
  - 光暈：glowing, non-glowing
  - 光線：soft light, hard light
  - 細節：glowing particles, sparkles
  - 天氣：sunny, cloudy, rainy
  - 地點：city, countryside, forest
- 鏡頭
  - 角度：top view, side view, front view
  - 景別：close shot, medium shot, wide shot
  - 身體範圍：full body, half body, cowboy shot
- 風格
  - 風格：realistic, cartoon, anime,anime screenshot, pixel art
  - 主題：japan styles, western styles, ghibli style, midjourney style
- 畫質
  - 畫質：masterpiece, high quality, absurdres, best quality, very aesthetic, newest, ultra detailed, stunning illustration, high resolution
  - 評分：score_9, score_8_up, score_7_up

## Tags 提示詞 + NLP 提示詞

例子：

```
A girl with long hair running in the forest, lake|reflection, full body, front view, best quality .
```

## 負面提示詞

負面提示詞應保持精簡。社群指南通常建議不多於大約 40 個 tag；這只是經驗法則，並非有文件記載的限制。

<details>
  <summary>按我展開</summary>
  ```
  worst quality, low quality, lowres, bad quality, bad hands, text, error, missing fingers, extra digits, fewer digits, cropped, jpeg artifacts, signature, watermark, username, blurry, artist name, old, early, lowres, logo, mutated hands, mammal, anthropomorphism, furry, ambiguous form, feral, semi-Anthro, realistic, photorealistic, 3d, ((nsfw))
  ```
</details>

## 提示詞權重

經典權重調整（[AUTOMATIC1111 WebUI 語法](https://github.com/AUTOMATIC1111/stable-diffusion-webui/wiki/Features#attentionemphasis)：每個 `()` 把權重乘以 1.1，每個 `[]` 把權重除以 1.1）：

圓括號：(a rainy day) <span class="success">⇡ **10%**</span>

圓括號：(((((a rainy day))))) <span class="success">⇡ **61%**</span>

方括號：[a rainy day] <span class="danger">⇣ **9%**</span>

方括號：[[[[[a rainy day]]]]] <span class="danger">⇣ **38%**</span>

明確權重：(token:1.5) <span class="success">⇡ **50%**</span>

## 管道符號

管道符號 `|` 用於在提示詞中分隔不同的選項。在 AUTOMATIC1111 WebUI 中，有文件記載的寫法是
[Alternating Words](https://github.com/AUTOMATIC1111/stable-diffusion-webui/wiki/Features#alternating-words)：
`[lake|reflection]`（放在方括號內）會在每個取樣步驟之間交替使用這兩個詞。沒有方括號的
`lake|reflection` 在該文件中並無記載，因此效果取決於所用的介面和模型；依賴它之前請先測試。

例子（沒有方括號的管道符號，效果視乎介面而定）：

```
A girl with long hair running in the forest, lake|reflection, full body, front view, best quality .
```

例子（AUTOMATIC1111 Alternating Words）：

```
A girl with long hair running in the forest, [lake|reflection], full body, front view, best quality .
```

## 參考資料

- [AUTOMATIC1111 Stable Diffusion WebUI wiki: Features](https://github.com/AUTOMATIC1111/stable-diffusion-webui/wiki/Features)
- [Hugging Face Diffusers: Prompt weighting](https://huggingface.co/docs/diffusers/using-diffusers/weighted_prompts)
- [Hugging Face Diffusers: Stable Diffusion pipelines](https://huggingface.co/docs/diffusers/api/pipelines/stable_diffusion/overview)
- [CivitAI Articles - Making Images Great Again Remastered](https://civitai.com/articles/4808/making-images-great-again-remastered)
- [CivitAI Articles - Neta Anime Lumina2 Drawing Model Prompt Guide](https://civitai.com/articles/16274/neta-anime-lumina2-drawing-model-prompt-guide)
- [CivitAI Articles - Illustrious Prompt Guide Optimized and Complete](https://civitai.com/articles/16016/illustrious-prompt-guide-optimized-and-complete)
