---
sidebar_position: 5
description: 介紹 Anthropic 的 Rattle 研究預覽版：它是甚麼、契約、證明與受信任基礎如何運作、與 Rust 的關係，以及何時（如有）應考慮用它取代 Rust 加測試、Miri、Kani、Prusti、Creusot 或 Verus。
author: ShigureDD
tags: [Rust, Rattle, Formal Verification]
keywords: [Rattle, AnTT, formal verification, Rust, contracts, proof assistant, MIR, Kani, Verus, Prusti, Creusot, Miri]
last_update:
  date: 2026/12/20 GMT+8
  author: ShigureDD
---

# Rattle：經形式化驗證的 Rust 風格程式

Rattle 是 Anthropic 推出的程式語言及編譯器，沿用 Rust 的語法和型別系統，並加入由機器檢查的證明，確保程式符合其契約（contract）。本頁根據 [anthropics/rattle](https://github.com/anthropics/rattle) 儲存庫的內容整理，資料截至 2026 年 12 月。

:::warning 研究預覽版
儲存庫自述為 "Research preview. Not maintained and not accepting contributions."（研究預覽版，未有維護，亦不接受貢獻。）它亦表明："Rattle is not security audited, so it should not be used for deployment or verification of untrusted or malicious code."（Rattle 未經安全審計，不應用於部署或驗證不受信任或惡意的程式碼。）以及 "AnTT and Rattle both have known holes, and there may be more. Please do not use either for production use cases."（AnTT 和 Rattle 都有已知漏洞，而且可能還有更多，請勿用於生產環境。）
:::

除非另附連結，以下內容均取自儲存庫本身的文件。效能數字是儲存庫自行公佈的，大多標明為 "preliminary"（初步），本頁並未重現。

## Rattle 是甚麼，為何存在

頂層 README 列出三個目標：

| 目標 | README 的說法 |
| --- | --- |
| 正確性 | 端到端驗證，直至在目標處理器上執行的可執行檔位元組 |
| 快速編譯 | "aims for 10x faster debug builds than Rust"（除錯建置目標比 Rust 快 10 倍），以及 "less than 100ms from an edit to a binary in incremental mode"（增量模式下由修改到產生二進位檔少於 100 毫秒） |
| 快速二進位檔 | "fully verified, self-hosted O3 backend that is competitive with LLVM O3"（完全驗證、自我託管、可與 LLVM O3 匹敵的 O3 後端） |

其動機是："We believe formal verification of programs is a critical technology for enabling the correct and secure development of software when LLMs write most code."（我們相信，當大部分程式碼由 LLM 撰寫時，程式的形式化驗證（formal verification）是令軟件開發正確而安全的關鍵技術。）

儲存庫包含三個部分：

- `rattle/`：編譯器、程式邏輯、標準函式庫及範例。
- `antt/`：AnTT，一套依值型別論（dependent type theory）及證明助手，用來撰寫和檢查證明。
- `x86-model/`：以 Lean 和 AnTT 撰寫的 x86 處理器及 Linux 行程形式化模型。

程式碼採用 Apache-2.0 授權（"Copyright 2026 Anthropic PBC"）。

## 與 Rust 的關係，以及它不是甚麼

README 的致謝部分指出，Rattle 的語法、型別系統、MIR 和標準函式庫沿用 Rust；借用檢查器（borrow checker）沿用 [Polonius](https://rust-lang.github.io/polonius/)；釘選（pinning）設計沿用 withoutboats 的 "Pinned Places"（2024）；程式邏輯則建基於 Iris 和 RustBelt。

Rattle **不是**：

- **不是 Rust 編譯器。** 原始檔使用 `.rt` 副檔名，是另一種語言，雖然它提供 Rust 方言（見[入門](#getting-started)）。
- **不是 crate 或 Cargo 外掛。** 沒有套件管理器，也沒有套件登錄庫；專案以 Bazel 建置。
- **不是生產工具。** 見上方警告及[限制與安全](#limits-and-security)。

:::tip 由 Rust 過來
大部分語法看起來都很熟悉。主要改變是函式上的契約子句、與原始碼並列的 AnTT 證明檔，以及下表列出的差異。本系列其他 Rust 文章（[概覽](/docs/programming-langauge/rust/overview)、[所有權與借用](/docs/programming-langauge/rust/ownership-and-borrowing)）是有用的背景知識。
:::

指南列出與 Rust 的差異：

| 範疇 | Rattle |
| --- | --- |
| Drop | 除非型別實作 `Drop`，否則為線性型別 |
| Panic | 以 SIGILL 中止，不會展開（unwinding）。堆疊溢位會以 SIGTRAP 終止行程 |
| 泛型 | 單態化（monomorphization）是可選的（類似 Swift） |
| 非定長型別 | `str`、`[T]` 和 `dyn Trait` 不是型別 |
| 鎖 | `Mutex<T, Leveled>` 保證不會死鎖 |
| 釘選 | 透過 `&pin mut` 成為語言的一部分 |
| 非同步 | 非同步閉包有限制 |

指南表示缺少的功能：`static mut`、`union`、`asm!`、`include_bytes!`、程序巨集、建置腳本及套件管理器。標準函式庫並不完整，大部分函式庫程式碼缺乏功能性契約，而 FFI 未經驗證。

## 契約與證明

### `Vec::at` 範例

README 的主要範例是一個沒有邊界檢查的索引方法：

```rust
#[total]
pub fn at(&self, index: usize) -> &T
    requires { index < length self.now }
    ensures { specs.IsAt self.now index result.now }
{
    unsafe { &*self.buffer.as_ptr().add(index) }
}
```

`requires` 子句把邊界檢查移到編譯時：每個經驗證的呼叫者都必須證明 `index` 在範圍內，因此 `unsafe` 的指標運算是安全的。契約表達式以 AnTT 撰寫。

### 契約子句

取自指南：

| 子句或屬性 | 意思 |
| --- | --- |
| 沒有契約 | 沒有 UB，除透過其引數或 static 外不做 IO；可能 panic 或永不返回 |
| `requires { P }` | 每個經驗證的呼叫者都必須證明 P；執行時不作任何檢查 |
| `ensures { Q }` | 若函式返回，則 Q 成立 |
| `#[never_panics]` | 函式不會 panic |
| `#[total]` | 不會 panic，且在沒有執行緒被餓死的情況下會終止；total 程式碼不做 IO |
| `#[unconfined]` | 函式可以結束行程及做任何 IO |

契約中的參照：共享參照用 `x.now`；經 `&mut` 呼叫前後的值分別用 `x.old` 和 `x.new`。指南的 `push` 範例使用 `ensures { self.new ≡ self.old ++ [ value ] }`。

### 建基於 MIR 的證明義務

Rattle 的 MIR 具有完整定義的形式語義。編譯器把每個函式的契約提升為 MIR 上的證明義務（proof obligation），利用借用檢查器提供的事實解決常規義務，其餘交給策略（tactic）或手寫證明。`unsafe` 區塊同樣會被驗證，因此 README 表示，沒有外部程式碼的已驗證程式不會有 UB。

Rattle 不會在執行時檢查溢位或越界索引，而是由一般運算子產生義務（取自指南）：

| 你寫 | 你要證明 |
| --- | --- |
| `a + b`、`a - b`、`a * b`、`-a` | 不會溢位 |
| `a / b`、`a % b` | `b` 不是零，且商不會溢位 |
| `a << n`、`a >> n` | `n` 不是負數，且小於 `a` 的位元數 |
| `a[i]` | `i` 在邊界內 |
| `&a[i..j]` | 範圍在邊界內；如為字串，須落在字元邊界上 |
| `n as u8` | 數值放得下 |
| `f32` 或 `f64` 的算術 | 結果不是 NaN |

`wrapping_add` 等方法提供環繞算術，`std::num::MaybeNan<f64>` 則容許 NaN。

### 撰寫證明

指南以 `max` 作示範：

```rust
#[total]
pub fn max(x: u8, y: u8) -> u8
    ensures { result ≡ specs.larger x y }
{
    if x < y { y } else { x }
}
```

規格放在 `specs/` 下的 AnTT 檔案：

```text
abbrev pub larger : ℕ → ℕ → ℕ
larger x y = cond (ltb x y) y x
```

`proofs/` 下的證明引用編譯器產生的義務（`needs.max-needs`），並使用 `elim` 和 `grind_qf` 等 AnTT 策略。指南描述的其他工具：

- `?` 標示證明中未完成的部分，建置時會印出該處所需的內容。
- 在 `proofs/Lib.antt` 以 `pub from Rattle.core.specs.Lemmas.Auto use auto as default_tactic` 設定預設策略，它會嘗試所有你未自行證明的目標。
- `prove!` 在函式主體中陳述一次事實，供之後的目標使用；它永不執行，也不屬於契約。
- 迴圈不變式和度量放在 `proofs/Invariants.antt`。
- 使用原始指標的程式碼需要手寫分離邏輯（separation logic）證明。
- 證明預設不能使用公理；可在 crate 的 Bazel 檔案中允許排中律和選擇公理（`Prim.Axiom.lem`、`Prim.Axiom.ac`），而每個依賴它的 crate 都必須列出相同公理。

以下草圖把同一模式套用到金額加法。這是**說明用草圖，未經編譯**，根據指南的 `max` 範例和運算子表：

```rust
// Illustrative sketch, not compiled.
#[total]
pub fn add(a: u64, b: u64) -> u64
    requires { a + b < 2 ^ 64 }
    ensures { result ≡ a + b }
{
    a + b
}
```

`requires` 子句解決了 `+` 的溢位義務；之後每個呼叫者都要證明總和放得下。

## 架構：哪些受信任，哪些經證明

```mermaid
flowchart TD
    SRC["Rattle 原始碼 (.rt) 及契約"] --> FE["前端 (受信任，已證明記憶體安全)"]
    FE --> MIR["具形式語義的 MIR"]
    MIR --> BC["借用檢查器及證明產生器 (不受信任)"]
    BC --> OBL["證明義務"]
    PRF["AnTT 手寫證明及策略"] --> KER
    OBL --> KER["AnTT 核心 (受信任)"]
    MIR --> BE["已驗證後端 (各自證明保留語義)"]
    BE --> EXE["x86-64 Linux 可執行檔"]
    X86["x86 及 Linux 模型 (受信任，經測試未經證明)"] --> KER
```

README 解釋了前端為何受信任："Because the surface language does not currently have defined semantics, the frontend's compilation of Rattle source to MIR is trusted."（由於表層語言目前沒有定義好的語義，前端把 Rattle 原始碼編譯成 MIR 的過程是受信任的。）除了呼叫 AnTT 的部分外，前端已證明記憶體安全，"but we trust it to be correct"（但其正確性是靠信任）。

| 元件 | 狀態（根據 README 及威脅模型） |
| --- | --- |
| AnTT 核心、精化器（elaborator）及快取 | 受信任（"no person has read the kernel line by line"，沒有人逐行讀過核心） |
| 前端（原始碼到 MIR） | 受信任 |
| 定義及規格 | 受信任；你必須親自閱讀 |
| x86 及 Linux 機器模型 | 受信任；經測試，未經證明 |
| 驅動程式、`rattle` 可執行檔、建置（Bazel、快取、SHA-256） | 受信任 |
| 借用檢查器及證明產生器 | 不受信任；由 AnTT 檢查其輸出 |
| 後端（MIR 到機器碼） | 已證明保留語義 |
| 你的程式是否符合契約 | 在受信任基礎正確的前提下已證明 |

### 自舉

編譯器以 Rattle 撰寫。Cargo 建置 AnTT；AnTT 執行一個以 AnTT 撰寫的小型 Rattle 編譯器；之後編譯器自我託管，最後兩次 O3 建置必須逐位元組相同。最終的 `rattle` 可執行檔本身未經驗證，因為它靜態連結了 AnTT 和 musl，但後端證明可單憑 AnTT 重新檢查。

## AnTT 與 x86 模型

AnTT 是 "a proof assistant implementing predicative Cartesian cubical type theory"（實作直謂笛卡兒立方型別論的證明助手），靈感來自 Cubical Agda 和 cooltt，並 "designed for large-scale verification projects consisting primarily of agent-authored code"（為主要由代理撰寫程式碼的大型驗證專案而設計）。其 README 的要點：

- 核心很小，並以 Rust 函式庫形式封裝。
- 有快速核心和慢速核心。慢速核心經 Aeneas 驗證："We have not published the proof itself."（我們尚未公佈該證明本身。）
- 建置使用 `rust-toolchain.toml` 中固定的 Rust 1.99 nightly，約需 15 分鐘及 9 GiB 記憶體。
- Mathlib 的翻譯（"over 230,000 theorems, translated and checked"，超過 230,000 條定理已翻譯並檢查）在 16 核心上約六分鐘檢查完畢（初步數字）。
- 一份廣義黎曼猜想的 Lean 證明，基於 Levent Alpöge 的證明並借助 Claude 完成，翻譯成 1.4 GB 的 AnTT 證明項。"Note that this proof has not been peer-reviewed yet."（注意此證明尚未經同行評審。）

x86 模型可由重設開始啟動 Linux 至四處理器上的 shell，GCC、Python、Java、nginx 和 Doom 都能在上面執行。它可在 Lean 中執行，並採用 x86-TSO 記憶體模型。它與真實硬件是否一致 "is tested, not proved"（經測試，未經證明）。

## 示範

| 示範 | 聲稱內容 | 其 README 所述的限定條件 |
| --- | --- | --- |
| `exprc` | 由表達式語言編譯到 x86 可執行檔的編譯器。定理："when Linux loads and runs the bytes it emits, they print what the interpreter returns"（當 Linux 載入並執行它產生的位元組時，輸出與直譯器的返回值相同） | 需信任閱讀的檔案是 `src/lib.rt`、`src/expr.rt` 和 `specs/Process.antt` |
| `zlib` | 三個實作符合同一份 500 行規格；AVX-512 組合語言經證明。它 "decompresses whole files about 1.5x as fast as libdeflate, the fastest unverified library in our preliminary benchmark"（在初步基準測試中，解壓整個檔案的速度約為最快的未驗證函式庫 libdeflate 的 1.5 倍） | 只在一部 AMD Zen 5 處理器上調校；保留測試集為 42 個公開檔案；不支援串流及預設字典；目的 "not to release a better zlib"（並非推出更好的 zlib）；參考解碼器只與 zlib 對照測試，未經證明 |
| 光線追蹤器 | 證明 "from the physics over real numbers down to floating point, SIMD and threads"（由實數上的物理一直到浮點、SIMD 及執行緒）；規格收斂至渲染方程；"competitive with industry ray tracers on millions of shapes (preliminary)"（在數百萬形狀上可與業界光線追蹤器匹敵，初步） | `fast` 在數百萬形狀的場景耗時為 Embree 4.4 的 0.9 至 1.0 倍，小場景為 1.2 至 1.6 倍，以較早版本的編譯器量度；基準測試不在儲存庫內；定理並不限制單張影像的誤差 |

## 入門 {#getting-started}

### 需求

- 具 AVX2 的 x86-64 Linux、16 GiB 記憶體、約 10 GB 磁碟空間、網絡連線、gcc，以及安裝為 `bazel` 的 [Bazelisk](https://bazel.build/install/bazelisk)。
- 由原始碼建置編譯器在 12 核心、32 GiB 記憶體上需時四至六小時，並另需 rustup、Bash 4.4+、coreutils 8.31+，以及放在 `rattle` 旁邊的 `x86-model`。

```bash
(cd ../antt && rustup target add x86_64-unknown-linux-musl)
./bootstrap.sh                 # produces build/rattle
./bootstrap.sh build/rattle    # rebuild, about 45 minutes
```

首次執行，取自 rattle/README.md 的 "Getting started" 一節：

```bash
echo hello | bazel run //tests/programs/cat
bazel test //tests/runner/stack:stack_test
```

同一份 README 指出，首次建置會檢查程式邏輯及標準函式庫，"which takes about 5 minutes on 12 cores"（在 12 核心上約需 5 分鐘）。完整測試套件會執行未經驗證的程式，因此 README 建議使用沙盒；它們在 12 核心上分別約需 90 和 45 分鐘，並需要 32 GiB 記憶體及 100 GB 磁碟空間。

### Crate 結構

```text
src/          .rt source files
specs/        AnTT specifications
proofs/       AnTT proofs
lemmas/       supporting lemmas
BUILD.bazel
```

```python
load("@rattle//bazel:rules.bzl", "rattle_binary")

rattle_binary(name = "program", deps = ["@rattle//library/std"])
```

- `bazel run //PACKAGE:NAME.dev` 是日常迭代方式。
- `rattle build --unproved` 會略過所有證明。rattle/README.md 警告："Rattle makes no guarantees for these builds, and even safe code can corrupt memory."（Rattle 對這些建置不作任何保證，即使安全程式碼也可能破壞記憶體。）指南對 `proved = False` 和 `--unproved` 亦有相同說法："Rattle makes no guarantees for these builds, even for safe code."（Rattle 對這些建置不作任何保證，即使是安全程式碼。）

### 由 Rust 程式碼開始：Rust 方言

rattle/README.md 描述了一種 Rust 方言，"similar to how Rust handles editions"（類似 Rust 處理版本的方式）："You can start from ordinary Rust without contracts and get memory safety proofs, often without manual proof effort."（你可以由沒有契約的普通 Rust 開始，並獲得記憶體安全證明，而且往往無需手動證明。）指南說明以 `#![dialect(Rust)]` 或 `.rs` 檔案啟用；在此方言中，溢位和越界索引會 panic，浮點數可以是 NaN，而每個型別都可被 drop。指南中的 `normalize(word: &str) -> String` 範例無需任何契約即被證明安全。上述缺少的功能（程序巨集、建置腳本、登錄庫中的 crate）仍然適用。

### Agent Skills

儲存庫附有 `skills/rattle/SKILL.md` 和 `skills/antt/SKILL.md`（Apache-2.0），採用 [Agent Skills](https://agentskills.io/home) 格式；把它們複製到你所用工具的 skills 資料夾即可。Rattle skill 指示代理："Never get a pass by weakening a contract, strengthening a `requires`, or adding `proved = False`, `unproved` or `axioms`, unless you were asked to."（除非被要求，否則絕不以削弱契約、加強 `requires`，或加入 `proved = False`、`unproved` 或 `axioms` 來取得通過。）它亦提醒證明工作要 "expect twenty runs or more"（預計要跑二十次或以上）。

## 限制與安全 {#limits-and-security}

### 保證了甚麼

在受信任基礎正確的前提下，威脅模型保證對任何輸入及任何執行緒排程：

- 沒有未定義行為；
- `main` 的契約成立；
- 若 `main` 是 total、沒有執行緒被餓死，而且 Linux 會回應執行時期環境的呼叫，則程式會終止（"A system call may block, so a total program does no IO."，系統呼叫可能會阻塞，因此 total 程式不做 IO）。

已驗證的程式仍可能因耗盡資源（例如堆疊、堆積或執行緒）而中止，而後端的定理容許在任何呼叫處發生堆疊溢位。威脅模型說明其後果："a program that overflows its stack immediately satisfies any contract, so you still need to run it to know that it makes progress."（一個立即堆疊溢位的程式滿足任何契約，所以你仍需實際執行它，才知道它是否有進展。）它不對時間、記憶體用量或旁路通道作任何聲稱。

### 機器及平台假設

- x86-64-v3 及 Linux 6.18；沒有附加除錯器；沒有經 `/proc` 寫入行程記憶體；檔案描述符 0、1、2 已開啟。
- 取自 README 的開放問題："We currently only support x86-64 Linux with no glibc"（目前只支援不使用 glibc 的 x86-64 Linux）。

### FFI

每個外部函式的契約都會成為公理。威脅模型指出："one false axiom voids every guarantee"（一條錯誤的公理會令所有保證失效）。

### 已知漏洞

威脅模型列出（包括但不限於）：

- 過時的 AnTT 快取；
- 自訂公理；
- 建置期間修改檔案；
- 誤導性契約："`Some LIMIT` in a pattern binds a new variable and matches any `Some`"（模式中的 `Some LIMIT` 會綁定新變數並匹配任何 `Some`）；
- 未連結的函式庫。

它亦指出前端 "silently miscompiles some programs"（會靜默地錯誤編譯某些程式）。

### 如何測試

根據威脅模型（位於 `rattle/docs/`），AI 代理曾攻擊及審計 "nearly all of this folder"（此資料夾的幾乎全部內容）。這次審計 "didn't cover AnTT or the machine model"（並未涵蓋 AnTT 或機器模型）；對於沒有外部程式碼的程式，它在已驗證後端中沒有發現錯誤編譯，但在前端、外部程式碼支援及契約中發現了數十個錯誤，威脅模型並補充 "you should expect more"（應預期還有更多）。

### 開放問題

README 列出十個開放問題：效應（effects）；契約可讀性；在堆疊及堆積溢位下不中止；活性及常數時間；FFI；核心開發；更多目標平台；擴展驗證規模；漸進採用（現有 Rust crate 依賴圖，以及 JS、JVM 和 .NET）；工具鏈及套件管理（目前是沒有登錄庫的 Bazel 單一儲存庫）。

## 何時考慮使用，何時不應

現階段值得研究 Rattle 的合理原因：

- 研究或學習端到端已驗證編譯、由 AI 代理撰寫的附證明程式碼，或立方型別論的實際應用。
- 在小型、自成一體的 Linux x86-64 程式上做實驗，而規格短得可以完整閱讀。

不應使用的原因：

- 任何生產、部署或處理不受信任輸入的用途；儲存庫明言不應如此。
- 需要 crates.io、Cargo、程序巨集、建置腳本、Windows、macOS、ARM 或 glibc 的程式碼。
- 需要維護或支援的團隊；專案 "Not maintained and not accepting contributions"（未有維護，亦不接受貢獻）。

### Rust 生態系的替代方案

以下工具處理普通 Rust 程式碼。描述取自各自的文件：

| 工具 | 自我描述 | 其文件中的備註 |
| --- | --- | --- |
| [Miri](https://github.com/rust-lang/miri) | "an Undefined Behavior detection tool for Rust" | 只測試眾多可能執行中的一種，可能遺漏只在其他執行中出現的錯誤 |
| [Kani](https://model-checking.github.io/kani/) | "a bit-precise model checker for Rust" | Harness 透過 `kani::any()` 檢查 "all possible values"（所有可能值）；函式契約屬實驗性質 |
| [Prusti](https://github.com/prusti/prusti) | "a prototype verifier for Rust" | 建基於 Viper 基礎設施 |
| [Creusot](https://github.com/creusot-rs/creusot) | "a deductive verifier for Rust" | 翻譯成 Coma 並使用 Why3 |
| [Verus](https://verus-lang.github.io/verus/guide/) | 使用求解器按規格驗證 Rust 程式碼 | "currently supports a subset of Rust"（目前支援 Rust 的子集） |

Rattle 自己的 [RELATED_WORK.md](https://github.com/anthropics/rattle/blob/main/rattle/RELATED_WORK.md) 是按元件整理、列出 Rattle 所借鑑想法的參考書目。它在直譯器部分引用 Miri 的論文，並只就一個 `LinkedList` 想法提及 Verus 和 Creusot。它沒有把 Rattle 與這些工具直接比較，因此本頁亦不作比較；下表只重述各專案自己的文件內容。

## 比較

| 範疇 | Rust + 測試（及 Miri） | Rust + Kani 或 Verus | Rattle |
| --- | --- | --- | --- |
| 語言 | 標準 Rust | 標準 Rust（Verus：子集加規格語法） | 類 Rust 的 `.rt` 語言，另有 Rust 方言 |
| 檢查內容 | 已測試輸入的行為；Miri 在其執行過程中偵測 UB | Kani 以 `kani::any()` 檢查 harness 的 "all possible values"；Verus 證明規格 "for all possible executions" | 對所有輸入及排程證明契約，直至機器碼 |
| 受信任的編譯器 | rustc 及 LLVM | rustc 及 LLVM | 前端、AnTT 核心及機器模型；後端經證明 |
| 工具鏈 | Cargo、crates.io | Cargo 加相關工具 | Bazel 單一儲存庫，無登錄庫 |
| 平台 | 所有 Rust 目標 | 視乎工具 | 不使用 glibc 的 x86-64 Linux |
| 各自文件所述狀態 | 標準工具鏈 | Kani 函式契約屬實驗性質；Verus 支援 Rust 子集 | 研究預覽版、未有維護、有已知漏洞 |

## 常見陷阱

| 陷阱 | 為何重要 | 應對方法 |
| --- | --- | --- |
| 把「已驗證」當成「安全」 | 受信任基礎（前端、核心、模型、規格）未經證明，且有已知漏洞 | 依賴任何結果前先閱讀威脅模型 |
| 誤導性契約 | `Some LIMIT` 之類的模式會綁定新變數並匹配任何 `Some`，令契約所說的比表面少 | 像審查程式碼一樣仔細審查每個 `requires` 和 `ensures` |
| 錯誤的 FFI 公理 | "one false axiom voids every guarantee" | 盡量減少外部呼叫，並保持其契約精簡 |
| 發佈 `--unproved` 建置 | "even safe code can corrupt memory" | 只用於本機迭代 |
| 讓代理削弱規格 | 削弱契約後證明會輕易通過 | 遵守 skill 的規則，並審查 `specs/` 的差異 |
| 過時快取或建置中途修改 | 列為已知漏洞 | 信任結果前先乾淨重建 |
| 把基準數字當成定論 | 數字屬初步，部分基準測試不在儲存庫內 | 引用時附上其限定條件 |

## 檢查清單

- [ ] 你接受研究預覽版的狀態，以及「請勿用於生產」的警告。
- [ ] 你的目標是具 AVX2、不依賴 glibc 的 x86-64 Linux。
- [ ] 你具備指南所列的記憶體、磁碟空間及建置時間。
- [ ] 你的程式不需要程序巨集、建置腳本或登錄庫中的 crate。
- [ ] 你已閱讀所依賴內容中受信任的檔案（規格及契約）。
- [ ] 每個 FFI 契約都已作為公理審查過。
- [ ] 你聲稱已驗證的內容中沒有 `--unproved`、自訂公理或 `proved = False`。
- [ ] 對於生產用的 Rust，你已考慮改用測試、Miri、Kani、Prusti、Creusot 或 Verus（[測試與工具](/docs/programming-langauge/rust/testing-and-tooling)、[測試驅動開發](/docs/software-design/test-driven-development)）。

## 相關頁面

- [Rust 概覽](/docs/programming-langauge/rust/overview)
- [所有權與借用](/docs/programming-langauge/rust/ownership-and-borrowing)
- [以 Tokio 撰寫非同步 Rust](/docs/programming-langauge/rust/async-tokio)
- [測試與工具](/docs/programming-langauge/rust/testing-and-tooling)
- [測試驅動開發](/docs/software-design/test-driven-development)

## 參考資料

- [anthropics/rattle repository](https://github.com/anthropics/rattle)
- [Rattle README (top level)](https://github.com/anthropics/rattle/blob/main/README.md)
- [rattle/README.md](https://github.com/anthropics/rattle/blob/main/rattle/README.md)
- [Rattle guide (rattle/docs/GUIDE.md)](https://github.com/anthropics/rattle/blob/main/rattle/docs/GUIDE.md)
- [Rattle threat model (rattle/docs/THREAT_MODEL.md)](https://github.com/anthropics/rattle/blob/main/rattle/docs/THREAT_MODEL.md)
- [Rattle related work (rattle/RELATED_WORK.md)](https://github.com/anthropics/rattle/blob/main/rattle/RELATED_WORK.md)
- [AnTT README](https://github.com/anthropics/rattle/blob/main/antt/README.md)
- [AnTT primer](https://github.com/anthropics/rattle/blob/main/antt/docs/primer.md)
- [AnTT Mathlib translation](https://github.com/anthropics/rattle/blob/main/antt/mathlib/README.md)
- [exprc demo](https://github.com/anthropics/rattle/blob/main/rattle/examples/exprc/README.md)
- [zlib demo](https://github.com/anthropics/rattle/blob/main/rattle/examples/zlib/README.md)
- [Ray tracer demo](https://github.com/anthropics/rattle/blob/main/rattle/examples/ray_tracer/README.md)
- [Rust dialect tests](https://github.com/anthropics/rattle/blob/main/rattle/tests/dialect/README.md)
- [Rattle and AnTT Agent Skills](https://github.com/anthropics/rattle/tree/main/skills)
- [Rattle LICENSE (Apache-2.0)](https://github.com/anthropics/rattle/blob/main/LICENSE)
- [Agent Skills overview](https://agentskills.io/home)
- [Bazelisk installation](https://bazel.build/install/bazelisk)
- [Polonius](https://rust-lang.github.io/polonius/)
- [Miri](https://github.com/rust-lang/miri)
- [Kani documentation](https://model-checking.github.io/kani/)
- [Kani repository](https://github.com/model-checking/kani)
- [Prusti repository](https://github.com/prusti/prusti)
- [Prusti project page (ETH Zurich)](https://www.pm.inf.ethz.ch/research/prusti.html)
- [Creusot repository](https://github.com/creusot-rs/creusot)
- [Verus guide](https://verus-lang.github.io/verus/guide/)
- [Verus repository](https://github.com/verus-lang/verus)
