---
sidebar_position: 1
description: 全面了解 Byte Pair Encoding（BPE）的指南。BPE 是一種子詞切分（subword tokenization）演算法，廣泛應用於現代 NLP 模型。
author: ShigureDD
tags:
  - BPE
  - Byte Pair Encoding
  - ChatGPT
keywords:
  - BPE
  - o200k_base
  - tiktoken
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# Byte Pair Encoding (BPE)

## 簡介

Byte Pair Encoding（BPE）是一種子詞切分演算法，已成為現代自然語言處理（NLP）的基本組成部分。BPE 原本是為數據壓縮而開發，後來被應用於機器翻譯，現已成為許多最先進語言模型的標準前處理步驟。

## BPE 的運作方式

BPE 演算法會反覆合併文本語料庫中出現頻率最高的一對相鄰符號（位元組或字元）。以下是逐步說明：

1. **初始化詞彙表**：由單個字元及其頻率組成的詞彙表開始。
2. **計算符號對**：計算詞彙表中所有相鄰符號對的頻率。
3. **合併最常見的符號對**：用一個新符號取代出現頻率最高的符號對。
4. **更新詞彙表**：把新符號加入詞彙表。
5. **重複**：持續進行，直至達到目標詞彙表大小，或再沒有可合併的符號對。

### 例子

考慮以下帶有詞頻的文本：

```
"low" (5), "lower" (2), "newest" (6), "widest" (3)
```

1. 初始詞彙表：`{l, o, w, e, r, n, s, i, d, t}`
2. 第一次合併後（最常見的符號對是 'e' 和 's'）：`{l, o, w, e, r, n, es, i, d, t}`
3. 繼續合併，直至達到目標詞彙表大小。

## 在 NLP 中的實作

BPE 對 NLP 特別有用，因為它：

- 把詞彙表以外的詞拆成已知的子詞單位來處理
- 縮減詞彙表大小，同時保留有意義的表示
- 在詞層面和字元層面的表示之間取得平衡

### 常見實作

1. **SentencePiece**：Google 的實作，同時支援 BPE 和 unigram 語言模型切分。
2. **Hugging Face Tokenizers**：提供 BPE 實作及其他切分演算法。
3. **Subword NMT**：用於神經機器翻譯的原始實作。

## 應用

BPE 廣泛用於：

- 預訓練語言模型（例如 GPT、RoBERTa、Llama；BERT 使用相關的 WordPiece 演算法）
- 神經機器翻譯
- 文本生成任務
- 任何需要子詞切分的 NLP 任務

## 優點與限制

### 優點

- 有效處理罕見詞
- 縮減詞彙表大小
- 保留有意義的子詞單位
- 與語言無關

### 限制

- 可能以不直觀的方式拆分詞語
- 需要在語料庫上進行前處理和訓練
- 必須預先決定固定的詞彙表大小

## 編碼

使用以下預建編碼。GPT-4o、GPT-4.1、GPT-5 和 o 系列等現代模型，建議使用 `o200k_base`。GPT-4 和 GPT-3.5 則使用 `cl100k_base`。OpenAI 的開放權重 gpt-oss 模型使用 `o200k_harmony`（即 `o200k_base` 詞彙表加上 harmony 對話格式的特殊 token）。

- [o200k_base（現代模型：GPT-4o、GPT-4.1、GPT-5、o1、o3 等）](https://unpkg.com/gpt-tokenizer/dist/o200k_base.js)
- [cl100k_base（GPT-4、GPT-3.5）](https://unpkg.com/gpt-tokenizer/dist/cl100k_base.js)
- [p50k_base](https://unpkg.com/gpt-tokenizer/dist/p50k_base.js)
- [p50k_edit](https://unpkg.com/gpt-tokenizer/dist/p50k_edit.js)
- [r50k_base](https://unpkg.com/gpt-tokenizer/dist/r50k_base.js)

### 簡體中文 Token 擴充

- [中文切分擴充（社群）](https://gist.github.com/ctlllll/4451e94f3b2ca415515f3ee369c8c374)

## 程式碼範例

### JavaScript (Node)

```bash
npm install gpt-tokenizer
```

```javascript
import { encode, decode } from "gpt-tokenizer/encoding/o200k_base";

const text = "Hello, 世界!";
const tokens = encode(text);

console.log("token count:", tokens.length);
console.log("tokens:", tokens);
console.log("decoded:", decode(tokens));

// If you need GPT-4/3.5 compatibility instead:
// import { encode as encodeCl100k } from 'gpt-tokenizer/encoding/cl100k_base';
// const tokensCl = encodeCl100k(text);
```

### Python

```bash
pip install tiktoken
```

```python
import tiktoken

enc = tiktoken.get_encoding("o200k_base")
text = "Hello, 世界!"
tokens = enc.encode(text)

print("token count:", len(tokens))
print("tokens:", tokens)
print("decoded:", enc.decode(tokens))

# For GPT-4/3.5 models:
# enc = tiktoken.get_encoding("cl100k_base")
```

> 提示：Token 數量取決於模型。請務必使用與目標模型相符的編碼。

## 結論

BPE 在字元層面和詞層面的切分之間提供了實用的折衷，既能穩健地處理罕見詞和新詞，又能把詞彙表保持在可管理的大小，令訓練和推論更有效率。

## 延伸閱讀

1. [OpenAI TikToken](https://github.com/openai/tiktoken/tree/main)
2. [Tiktokenizer](https://github.com/dqbd/tiktokenizer)
3. [Hugging Face Tokenizers 文件](https://huggingface.co/docs/tokenizers/)
4. [Hugging Face Byte-Pair Encoding tokenization](https://huggingface.co/learn/llm-course/chapter6/5?fw=pt)
5. [GPT Tokenizer](https://github.com/niieani/gpt-tokenizer)
6. [How LLMs See the World](https://blog.bytebytego.com/p/how-llms-see-the-world)

## 參考資料

- [Sennrich, Haddow and Birch (2016): Neural Machine Translation of Rare Words with Subword Units](https://arxiv.org/abs/1508.07909)
- [Hugging Face Transformers: Summary of the tokenizers](https://huggingface.co/docs/transformers/tokenizer_summary)
- [tiktoken: model-to-encoding mapping (`model.py`)](https://github.com/openai/tiktoken/blob/main/tiktoken/model.py)
- [SentencePiece on GitHub](https://github.com/google/sentencepiece)
- [subword-nmt on GitHub](https://github.com/rsennrich/subword-nmt)
