---
sidebar_position: 1
description: 為工程師而寫的 LLVM 概覽，涵蓋 LLVM IR、最佳化器、clang、opt 與 llc、一個迷你編譯器前端，以及如何在 Rust、C、Go、C# 和 Python 中使用 LLVM。
author: ShigureDD
tags:
  - LLVM
  - Rust
  - Python
  - Tooling
keywords:
  - llvm overview
  - llvm 23
  - llvm ir
  - clang opt llc
  - new pass manager
  - llvmlite
  - thinlto pgo sanitizers
  - rust emit llvm-ir
last_update:
  date: 2026/12/24 GMT+8
  author: ShigureDD
---

# LLVM 概覽

LLVM 是 Clang、rustc、Swift、Julia 以及眾多其他語言背後的編譯器基礎設施。你很少直接呼叫它，但它決定了你的 Rust 二進位檔跑得多快、為何一個 C 迴圈會變成 SIMD 指令，以及「未定義行為」實際上會讓你付出甚麼代價。本頁是寫給在職工程師的導覽：LLVM 是甚麼、各部分如何配合、如何閱讀 LLVM IR、該用哪些工具，以及如何從你自己寫的小型前端產生 IR。

本頁每一段 IR 和組合語言都是真實輸出，於 2026 年 12 月以下列工具檢查：

| 工具 | 版本 | 執行位置 |
| --- | --- | --- |
| LLVM（最新穩定版） | 23.1.8，2026-12-15 發佈 | GitHub releases 頁面 |
| clang | 23.1.8 | Compiler Explorer（godbolt.org），x86-64 Linux |
| opt、llc、處理 `.ll` 輸入的 clang | 23.1.0 | Compiler Explorer |
| rustc | 1.100.1（stable），基於 LLVM 23.1.5（在 Playground 程式中執行 `rustc -vV` 得知） | Rust Playground，release 模式 |
| llvmlite | 0.50.0，內附 LLVM 22.1.0（`llvm.llvm_version_info`） | Windows x86-64 上的 Python 3.14.6 |

撰寫本頁的機器上沒有安裝 LLVM，所以工具鏈一節的指令區塊展示的是標準旗標，而輸出則來自在 Compiler Explorer 上以相同旗標執行的結果。

為節省篇幅，列出的輸出經過刪減：屬性群組、大部分 metadata（例如 `!llvm.loop` 和 `!dbg`）、`; preds` 註解和部分原始碼位置前綴，在沒有幫助時都會刪去。`<source>` 和 `/app/example.c` 是 Compiler Explorer 為輸入檔案起的名稱，而 `#0` 或 `!4` 這類編號取決於模組中還有甚麼，所以你看到的會有所不同。

## LLVM 是甚麼，不是甚麼

- **一組編譯器函式庫。** LLVM 提供有型別的中介表示（LLVM IR）、龐大的最佳化 pass 函式庫、多種 CPU 的程式碼產生器，以及建基於這些函式庫的工具（clang、opt、llc、lld、lldb 等）。語言前端產生 IR，其餘交給 LLVM。
- **不是虛擬機器。** 這個名字最初是「Low Level Virtual Machine」的縮寫，但 LLVM 與 JVM 或 .NET CLR 毫無共通之處。它沒有 bytecode 直譯器、沒有垃圾回收器，也沒有需要隨程式一起發佈的 runtime。現在這個名字就只是一個名字。
- **不是單一編譯器。** `clang` 是 LLVM 專案中的 C 系列編譯器。`rustc` 是另一個編譯器，它連結 LLVM 函式庫作為程式碼產生器。
- **是一個專案，不只是一個函式庫。** `llvm-project` monorepo 亦包含 Clang、lld（連結器）、lldb（除錯器）、libc++、compiler-rt（sanitizer runtime、builtins）、MLIR、Flang（Fortran）等。

### 簡史

LLVM 於 2000 年由 Chris Lattner 和 Vikram Adve 在伊利諾大學作為研究專案展開。Lattner 2002 年的碩士論文描述了核心概念：一種低階、有型別、基於 SSA 的表示法，保留足夠資訊讓編譯時、連結時和執行時都能進行最佳化。Apple 於 2005 年聘請 Lattner，隨後展開了作為 C、C++ 和 Objective-C 前端的 Clang，LLVM 也成為 Apple 平台的預設工具鏈。Rust、Swift、Julia 等語言相繼採用，因為寫一個輸出 LLVM IR 的前端，遠比從零開始寫最佳化器和一系列後端便宜。AOSA 一書中關於 LLVM 的章節（見參考資料）至今仍是解釋這種設計為何勝出的最佳短文。

### 發佈節奏

| 版本 | 日期 | 備註 |
| --- | --- | --- |
| 23.1.8 | 2026-12-15 | 撰寫本文時的最新穩定版 |
| 23.1.0 | 2026-08-25 | 23 系列的首個版本 |
| 22.1.8 | 2026-06-16 | 22 系列的最後一個修補版本 |

新的主要版本大約每六個月發佈一次。每個系列的首個版本是 `N.1.0`，之後約每兩星期發佈一個修補版本（2026-09-08 的 23.1.1 至 2026-12-15 的 23.1.8）。內嵌 LLVM 的工具會落後：rustc 1.100.1 使用 LLVM 23.1.5，llvmlite 0.50.0 仍內附 LLVM 22.1.0。務必檢查你的工具鏈實際包含哪個 LLVM（`clang --version`、`rustc -vV`）。

## 架構

LLVM 採用經典的三階段編譯器設計。前端了解原始語言，後端了解 CPU，LLVM IR 位於中間，讓兩邊都不需要知道對方。

```mermaid
flowchart LR
  C["C and C++ (Clang)"] --> IR
  R["Rust (rustc)"] --> IR
  O["Swift, Zig, Julia, your language"] --> IR
  IR["LLVM IR (.ll text or .bc bitcode)"] --> OPT["Middle end (opt passes)"]
  OPT --> BE["Back end (instruction selection, register allocation)"]
  BE --> OBJ["Object file (.o or .obj)"]
  OBJ --> LD["Linker (lld, ld, link.exe)"]
  LD --> EXE["Executable or library"]
```

- **前端**：解析並檢查原始語言的型別，然後降低（lower）為 IR。Clang 負責 C 和 C++，rustc 負責 Rust（先經過它自己的 MIR）。
- **中端**：與目標無關的最佳化 pass，讀入 IR 並寫出更好的 IR，例如內聯、常數傳播、迴圈向量化。`opt` 可以手動執行它們。
- **後端**：把 IR 轉為某一目標的機器碼：指令選擇、暫存器分配、指令排程，然後輸出組合語言或目的檔。`llc` 可以手動執行它。
- **連結器**：lld（或平台的連結器）合併目的檔。使用 LTO 時，連結器看到的是 IR 而不是機器碼，因此能跨檔案最佳化。

由於 IR 就是契約，M 種語言和 N 個目標大約只需 M + N 份工作，而不是 M x N。

### 誰建基於 LLVM

| 專案 | 如何使用 LLVM |
| --- | --- |
| Clang（C、C++、Objective-C） | LLVM 專案的一部分；參考前端 |
| rustc | LLVM 是預設程式碼產生器；rustc 1.100.1 回報 LLVM 23.1.5。另有 Cranelift 和 GCC 後端作為替代 |
| Swift | 把自己的 SIL 降低為 LLVM IR |
| Zig | release 建置使用 LLVM。自 Zig 0.15 起，自家的 x86_64 後端是 Debug 建置的預設，NetBSD、OpenBSD 和 Windows 除外。Zig 0.17 使用 LLVM 22.1.8 |
| Julia | 透過 LLVM JIT 編譯每一個方法特化版本 |
| Kotlin/Native | 透過 LLVM 把 Kotlin 編譯為原生二進位檔 |
| Flang 與 MLIR | Fortran 前端與多層級 IR 框架，兩者都在 `llvm-project` 內 |
| TinyGo | 用於微控制器和 WebAssembly 的 Go；v0.44.0 以 LLVM 23 建置 |
| Numba（Python） | 透過 llvmlite JIT 編譯數值運算的 Python |
| .NET | RyuJIT 和 CoreCLR NativeAOT 不使用 LLVM。Mono 的 AOT 編譯器有 LLVM 後端：Blazor WebAssembly AOT 經由它編譯，以 Mono 為基礎的 iOS 和 Android 建置亦可選擇啟用。`dotnet/runtimelab` 中的 NativeAOT-LLVM 分支是實驗性、以 LLVM 為基礎、面向 WebAssembly 的 NativeAOT |

## LLVM IR 導覽

### 同一樣東西的三種形式

LLVM IR 以三種等價形式存在：

1. **記憶體中**：C++ 物件（`llvm::Module`、`llvm::Function`、`llvm::BasicBlock`、`llvm::Instruction`），供 pass 讀取和修改。
2. **文字（`.ll`）**：人類可讀的組合語言，即本頁所見的內容。`clang -S -emit-llvm` 會寫出它。
3. **Bitcode（`.bc`）**：同一模組的精簡二進位編碼。`clang -c -emit-llvm` 會寫出它。`llvm-as` 把文字轉為 bitcode，`llvm-dis` 則轉回來。

### 結構

- **模組（module）** 是一個編譯單元：target triple、data layout、全域變數、函式宣告和函式定義。
- **函式** 是一串 **基本區塊（basic block）**。基本區塊是一串直線執行的指令，並以恰好一個 **終結指令（terminator）** 結束（`br`、`ret`、`switch`、`unreachable`）。
- IR 採用 **SSA 形式**（static single assignment，靜態單一賦值）：每個 `%value` 只被賦值一次。當控制流程匯合時，**`phi`** 指令會依據你從哪個區塊而來選取一個值。
- 命名：`@name` 是全域（函式、全域變數），`%name` 是區域（暫存器、區塊）。未命名的值依次編號為 `%0`、`%1` 等。
- 型別：任意寬度的整數（`i1`、`i32`、`i64`，甚至 `i33`）、`float`、`double`、向量如 `<4 x i32>`、陣列如 `[6 x i8]`、結構如 `{ i32, i1 }`，以及單一的不透明指標型別 `ptr`。自 LLVM 15 起，指標不再帶有被指向的型別；型別改為寫在 `load`、`store` 或 `getelementptr` 上。
- Metadata 以 `!` 開頭（除錯資訊、迴圈提示），而 `noundef`、`nsw` 或 `memory(none)` 等屬性記錄了最佳化器可以依賴的事實。

### -O0 下的 C 函式

```c
int sum_to(int n) {
    int s = 0;
    for (int i = 1; i <= n; i++)
        s += i;
    return s;
}
```

`clang -O0 -g0 -S -emit-llvm sum_to.c`（clang 23.1.8，已刪去 metadata 和屬性群組）：

```text
; ModuleID = '/app/example.c'
source_filename = "/app/example.c"
target datalayout = "e-m:e-p270:32:32-p271:32:32-p272:64:64-i64:64-i128:128-f80:128-n8:16:32:64-S128"
target triple = "x86_64-unknown-linux-gnu"

; Function Attrs: noinline nounwind optnone uwtable
define dso_local i32 @sum_to(i32 noundef %0) #0 {
  %2 = alloca i32, align 4
  %3 = alloca i32, align 4
  %4 = alloca i32, align 4
  store i32 %0, ptr %2, align 4
  store i32 0, ptr %3, align 4
  store i32 1, ptr %4, align 4
  br label %5

5:                                                ; preds = %13, %1
  %6 = load i32, ptr %4, align 4
  %7 = load i32, ptr %2, align 4
  %8 = icmp sle i32 %6, %7
  br i1 %8, label %9, label %16

9:                                                ; preds = %5
  %10 = load i32, ptr %4, align 4
  %11 = load i32, ptr %3, align 4
  %12 = add nsw i32 %11, %10
  store i32 %12, ptr %3, align 4
  br label %13

13:                                               ; preds = %9
  %14 = load i32, ptr %4, align 4
  %15 = add nsw i32 %14, 1
  store i32 %15, ptr %4, align 4
  br label %5, !llvm.loop !5

16:                                               ; preds = %5
  %17 = load i32, ptr %3, align 4
  ret i32 %17
}
```

逐行解讀：

- `target datalayout` 和 `target triple`：x86-64 Linux 的大小、對齊和位元組序。IR 並非完全與目標無關；前端已經把 ABI 寫進去了。
- `define dso_local i32 @sum_to(i32 noundef %0)`：一個回傳 `i32` 的函式。`noundef` 保證參數永遠不是未定義值。入口區塊隱含名稱 `%1`，所以第一條指令是 `%2`。
- `alloca` 為 `n`、`s` 和 `i` 保留堆疊位置。在 `-O0` 下，clang 把每個變數都放在記憶體中，並透過 `load` 和 `store` 存取，這樣容易產生，也容易除錯。
- 區塊 `5` 是迴圈標頭（`i <= n` 變成 `icmp sle`，即有號小於或等於），區塊 `9` 是迴圈主體，區塊 `13` 是遞增，區塊 `16` 是出口。
- `add nsw` 代表「no signed wrap」：C 的有號溢位是未定義的，所以 clang 告訴 LLVM 可以假設這個加法不會溢位。
- 屬性中的 `optnone` 和 `noinline` 會阻止 `opt` 處理這個函式。這一點稍後很重要。

### -O2 下的同一函式

`clang -O2 -g0 -S -emit-llvm sum_to.c`：

```text
define dso_local i32 @sum_to(i32 noundef %0) local_unnamed_addr #0 {
  %2 = icmp slt i32 %0, 1
  br i1 %2, label %14, label %3

3:
  %4 = shl nuw i32 %0, 1
  %5 = add nsw i32 %0, -1
  %6 = zext nneg i32 %5 to i33
  %7 = add nsw i32 %0, -2
  %8 = zext i32 %7 to i33
  %9 = mul i33 %6, %8
  %10 = lshr i33 %9, 1
  %11 = trunc nuw i33 %10 to i32
  %12 = add i32 %4, %11
  %13 = add i32 %12, -1
  br label %14

14:
  %15 = phi i32 [ 0, %1 ], [ %13, %3 ]
  ret i32 %15
}
```

迴圈不見了。Scalar evolution 認出了總和 `1 + 2 + ... + n`，並以封閉形式取代：`(n - 1)(n - 2) / 2 + 2n - 1`，等於 `n(n + 1) / 2`。乘法在 33 位元整數（`i33`）中進行。乘積仍然可能繞回，但這沒有問題：結果是乘積右移一位再截斷為 32 位元，而這 32 位元只取決於乘積的低 33 位元，所以 33 位元的運算剛好足夠。最後的 `phi` 在從入口區塊而來時（`n < 1`）回傳 `0`，否則回傳公式結果。這個版本的屬性群組寫着 `memory(none)` 和 `willreturn`：最佳化器證明了函式不讀取任何記憶體，而且一定會結束。

### Rust 中的同一概念

```rust
#[unsafe(no_mangle)]
pub fn sum_to(n: i32) -> i32 {
    let mut s = 0;
    for i in 1..=n {
        s += i;
    }
    s
}

#[unsafe(no_mangle)]
pub fn sum(a: &[i32]) -> i32 {
    a.iter().sum()
}
```

Release 建置，`--emit=llvm-ir`（rustc 1.100.1，LLVM 23.1.5）。`sum` 的節錄，包括函式簽名和向量迴圈：

```text
define noundef i32 @sum(ptr noalias nofree noundef nonnull readonly align 4 captures(none) %a.0, i64 noundef range(i64 0, 2305843009213693952) %a.1) unnamed_addr #0 personality ptr @rust_eh_personality !guid !4 {

vector.body:                                      ; preds = %vector.body, %vector.ph
  %index = phi i64 [ 0, %vector.ph ], [ %index.next, %vector.body ]
  %vec.phi = phi <4 x i32> [ zeroinitializer, %vector.ph ], [ %3, %vector.body ]
  %vec.phi1 = phi <4 x i32> [ zeroinitializer, %vector.ph ], [ %4, %vector.body ]
  %1 = getelementptr inbounds nuw [4 x i8], ptr %a.0, i64 %index
  %2 = getelementptr inbounds nuw i8, ptr %1, i64 16
  %wide.load = load <4 x i32>, ptr %1, align 4
  %wide.load2 = load <4 x i32>, ptr %2, align 4
  %3 = add <4 x i32> %wide.load, %vec.phi
  %4 = add <4 x i32> %wide.load2, %vec.phi1
  %index.next = add nuw i64 %index, 8
  %5 = icmp eq i64 %index.next, %n.vec
  br i1 %5, label %middle.block, label %vector.body, !llvm.loop !5
```

Rust 能給 LLVM、而 C 通常給不了的資訊：

- 切片 `&[i32]` 變成兩個參數：指標 `%a.0` 和長度 `%a.1`。
- `noalias`（在借用存活期間沒有其他東西寫入這塊記憶體）、`nonnull`、`align 4` 和 `readonly` 直接來自 borrow checker 的保證。`range(i64 0, 2305843009213693952)` 表示 `i32` 切片的長度永遠不會超過 `isize::MAX` 位元組。
- 迴圈主體每次迭代以兩個 `<4 x i32>` 累加器處理 8 個元素，然後 `@llvm.vector.reduce.add.v4i32` 把它們合併成一個數字，再由一個純量迴圈處理餘下的元素。

有兩個值得知道的意外。第一，使用 `1..=n` 的 Rust `sum_to` **並沒有** 得到 clang 為 C 找到的封閉形式：IR 保留了一個向量化迴圈，加上一個呼叫 `@llvm.sadd.with.overflow.i32` 的純量迴圈，因為 `RangeInclusive` 必須在 `n == i32::MAX` 時正確停止。同一函式改用不包含終點的範圍，LLVM 會得到一個更簡單的迴圈，結果就是與 C 相同的封閉形式：

```rust
#[unsafe(no_mangle)]
pub fn sum_to_excl(n: i32) -> i32 {
    let mut s = 0;
    for i in 1..n + 1 {
        s += i;
    }
    s
}
```

```text
define noundef i32 @sum_to_excl(i32 noundef %n) unnamed_addr #0 !guid !4 {
start:
  %iter1 = add i32 %n, 1
  %_54 = icmp sgt i32 %iter1, 1
  br i1 %_54, label %bb2.preheader, label %bb3

bb2.preheader:                                    ; preds = %start
  %0 = shl nuw i32 %n, 1
  %1 = add nsw i32 %n, -1
  %2 = zext nneg i32 %1 to i33
  %3 = add nsw i32 %n, -2
  %4 = zext i32 %3 to i33
  %5 = mul i33 %2, %4
  %6 = lshr i33 %5, 1
  %7 = trunc nuw i33 %6 to i32
  %8 = add i32 %0, %7
  %9 = add i32 %8, -1
  br label %bb3

bb3:                                              ; preds = %bb2.preheader, %start
  %s.sroa.0.0.lcssa = phi i32 [ 0, %start ], [ %9, %bb2.preheader ]
  ret i32 %s.sroa.0.0.lcssa
}
```

兩個版本並不等價，這正是 IR 不同的原因：在 release 建置中，當 `n == i32::MAX` 時 `n + 1` 會繞回 `i32::MIN`（留意那個沒有 `nsw` 的普通 `add i32 %n, 1`），所以不包含終點的迴圈在這情況下執行零次，而 `1..=n` 必須走過每一個值。第二，Rust 的整數溢位不是未定義行為（debug 建置會 panic，release 建置會繞回），所以 rustc 輸出普通的 `add`，而 clang 可以輸出 `add nsw`。關於 Rust 本身，請參閱 [Rust 概覽](/docs/programming-langauge/rust/overview)。

## 工具鏈

| 工具 | 用途 |
| --- | --- |
| `clang` | C、C++ 和 Objective-C 編譯器驅動程式；也能編譯 `.ll` 和 `.bc` 檔案 |
| `opt` | 對 IR 執行中端 pass（`-passes=...`） |
| `llc` | 後端：把 IR 轉為某一目標的組合語言或目的檔 |
| `llvm-as`、`llvm-dis` | 文字 IR 與 bitcode 互相轉換 |
| `llvm-link` | 把多個 IR 模組合併為一個 |
| `lld` | 支援 ELF、COFF（`lld-link`）、Mach-O 和 WebAssembly（`wasm-ld`）的快速連結器 |
| `llvm-objdump`、`llvm-readobj`、`llvm-nm` | 檢查目的檔和執行檔 |
| `llvm-mc` | 機器碼實驗場：組譯和反組譯單一指令 |
| `llvm-ar` | 靜態函式庫封存工具 |
| `lldb` | 除錯器 |
| `clang-format`、`clang-tidy`、`clangd` | C 和 C++ 的格式化工具、lint 工具和語言伺服器 |
| compiler-rt | sanitizer、profiling 和 libFuzzer 的 runtime |

### 查看 IR 和機器碼

```bash
# C source to text IR (add -O2 to see optimized IR)
clang -O0 -S -emit-llvm sum_to.c -o sum_to.ll

# Text IR to bitcode and back
llvm-as sum_to.ll -o sum_to.bc
llvm-dis sum_to.bc -o roundtrip.ll

# Run passes with the new pass manager syntax
opt -passes='default<O2>' -S sum_to.ll -o sum_to.opt.ll
opt -passes='mem2reg,instcombine' -S sum_to.ll
opt -passes='default<O2>' -print-pipeline-passes -disable-output sum_to.ll

# IR to assembly or object file
llc -O2 sum_to.opt.ll -o sum_to.s
llc -O2 -filetype=obj sum_to.opt.ll -o sum_to.o

# Inspect the result
llvm-objdump -d --no-show-raw-insn sum_to.o
echo "imul edi, edi" | llvm-mc -triple=x86_64 -x86-asm-syntax=intel -show-encoding

# Link with lld through the clang driver
clang -fuse-ld=lld sum_to.o main.c -o app
```

中端使用新的 pass manager。舊的 pass manager 已從最佳化流水線中移除，只在 `llc` 內仍驅動程式碼產生器，所以要學的是 `opt -passes=...` 語法。網誌文章中舊式的 `opt -instcombine` 旗標現在會直接報錯，並提示你改用 `-passes`。

### Sanitizer 與 fuzzing

```bash
# AddressSanitizer + UndefinedBehaviorSanitizer: out-of-bounds, use after free, signed overflow
clang -g -O1 -fno-omit-frame-pointer -fsanitize=address,undefined bug.c -o bug
./bug

# ThreadSanitizer: data races (cannot be combined with ASan)
clang -g -O1 -fsanitize=thread race.c -o race

# libFuzzer: coverage-guided fuzzing of one entry point
clang -g -O1 -fsanitize=fuzzer,address fuzz_target.c -o fuzz
./fuzz -max_total_time=60 corpus/
```

```c
#include <stddef.h>
#include <stdint.h>

int parse_header(const uint8_t *data, size_t size);

int LLVMFuzzerTestOneInput(const uint8_t *data, size_t size) {
    parse_header(data, size);
    return 0;
}
```

Sanitizer 在編譯時對 IR 插樁，並連結 compiler-rt 中的 runtime。它們主要用於 Linux 和 macOS；在 Windows 上，clang-cl 和 MSVC 支援 ASan，但並非每一種 sanitizer 都支援。本頁沒有執行這些指令。

### LTO、ThinLTO 與 PGO

```bash
# ThinLTO: object files contain bitcode plus a summary; the linker optimizes across files in parallel
clang -O2 -flto=thin -c a.c b.c
clang -O2 -flto=thin -fuse-ld=lld a.o b.o -o app

# PGO with instrumentation: build, run a typical workload, rebuild with the profile
clang -O2 -fprofile-instr-generate app.c -o app
LLVM_PROFILE_FILE=app.profraw ./app typical-input
llvm-profdata merge -o app.profdata app.profraw
clang -O2 -fprofile-instr-use=app.profdata app.c -o app
```

完整 LTO（`-flto`）把所有模組合併為一個，然後依序最佳化。ThinLTO 以平行、增量的建置保留大部分效益，是大型專案的常見選擇。PGO 把真實的分支和呼叫次數回饋給內聯、區塊佈局和暫存器分配；效益很視乎工作負載，所以請在你自己的程式碼上量度。本頁沒有執行這些建置。

## 最佳化逐步解說

以下例子以 `opt` 23.1.0 執行單一 pass，讓你看到每個 pass 做了甚麼。先講一個陷阱：`clang -O0` 產生的 IR 帶有 `optnone`，`opt` 會靜靜地略過這類函式。請用以下指令產生實驗用的輸入：

```bash
clang -O0 -Xclang -disable-O0-optnone -S -emit-llvm sum_to.c -o sum_to.ll
```

### mem2reg 與 SROA：從記憶體到 SSA 暫存器

對上面 `-O0` 的函式執行 `opt -passes=mem2reg -S sum_to.ll`：

```text
define dso_local i32 @sum_to(i32 noundef %0) #0 {
  br label %2

2:
  %.01 = phi i32 [ 0, %1 ], [ %5, %6 ]
  %.0 = phi i32 [ 1, %1 ], [ %7, %6 ]
  %3 = icmp sle i32 %.0, %0
  br i1 %3, label %4, label %8

4:
  %5 = add nsw i32 %.01, %.0
  br label %6

6:
  %7 = add nsw i32 %.0, 1
  br label %2

8:
  ret i32 %.01
}
```

所有 `alloca`、`load` 和 `store` 指令都消失了。`s` 變成 `%.01`，`i` 變成 `%.0`，兩者都由迴圈標頭中的 `phi` 定義：「進入時是 0 或 1，從迴圈尾端回來時是更新後的值」。這就是為何前端可以偷懶，把每個變數都放在堆疊上；mem2reg（以及它更強大的兄弟 SROA，還會把結構和陣列拆成純量）會為它們建立正確的 SSA。預設流水線很早就會執行 SROA。

### instcombine：窺孔式代數化簡

```text
define i32 @f(i32 %x) {
  %a = mul i32 %x, 8
  %b = add i32 %a, 0
  %c = sub i32 %b, %x
  ret i32 %c
}
```

`opt -passes=instcombine -print-after-all -S f.ll`，傾印內容輸出到 stderr：

```text
; *** IR Dump After InstCombinePass on f ***
define i32 @f(i32 %x) {
  %c = mul i32 %x, 7
  ret i32 %c
}
```

`x * 8 + 0 - x` 變成了 `x * 7`。instcombine 在預設流水線中會執行很多次，負責在其他 pass 之後清理。使用 `-print-after=instcombine` 只在該 pass 之後傾印，或用 `-print-changed` 只在 IR 真的改變時才輸出。

### 內聯

```c
static int square(int x) { return x * x; }

int sum_squares(int a, int b) {
    return square(a) + square(b);
}
```

`clang -O2 -Rpass=inline -S -emit-llvm inline.c` 會為每個呼叫點輸出一條最佳化備註到 stderr：

```text
<source>:4:12: remark: 'square' inlined into 'sum_squares' with (cost=-30, threshold=337) at callsite sum_squares:1:12; [-Rpass=inline]
<source>:4:24: remark: 'square' inlined into 'sum_squares' with (cost=-15030, threshold=337) at callsite sum_squares:1:24; [-Rpass=inline]
```

第二個呼叫看來便宜了 15000，因為它是對 `static` 函式的最後一次呼叫：內聯之後 `square` 再沒有呼叫者，可以刪除，內聯器會為此給予獎勵。函式主體變成：

```text
  %3 = mul nsw i32 %0, %0
  %4 = mul nsw i32 %1, %1
  %5 = add nuw nsw i32 %4, %3
  ret i32 %5
```

內聯器會把估算的成本與門檻比較。負數成本表示內聯會令程式碼變小，這對細小的 `static` 輔助函式很常見。內聯之後，最佳化器甚至證明了兩個平方之和不會是負數（`nuw`）。

### 迴圈向量化

```c
int sum(const int *a, int n) {
    int s = 0;
    for (int i = 0; i < n; i++)
        s += a[i];
    return s;
}
```

`clang -O2 -Rpass=loop-vectorize -S -emit-llvm sum.c`：

```text
<source>:3:5: remark: vectorized loop (vectorization width: 4, interleaved count: 2) [-Rpass=loop-vectorize]
```

向量迴圈（已移除 `, !dbg !N` 後綴；`-Rpass` 會開啟行號表）：

```text
9:
  %10 = phi i64 [ 0, %7 ], [ %19, %9 ]
  %11 = phi <4 x i32> [ zeroinitializer, %7 ], [ %17, %9 ]
  %12 = phi <4 x i32> [ zeroinitializer, %7 ], [ %18, %9 ]
  %13 = getelementptr inbounds nuw [4 x i8], ptr %0, i64 %10
  %14 = getelementptr inbounds nuw i8, ptr %13, i64 16
  %15 = load <4 x i32>, ptr %13, align 4
  %16 = load <4 x i32>, ptr %14, align 4
  %17 = add <4 x i32> %15, %11
  %18 = add <4 x i32> %16, %12
  %19 = add nuw i64 %10, 8
  %20 = icmp eq i64 %19, %8
  br i1 %20, label %21, label %9

21:
  %22 = add <4 x i32> %18, %17
  %23 = tail call i32 @llvm.vector.reduce.add.v4i32(<4 x i32> %22)
```

「Width 4」是一個 128 位元 SSE 暫存器中的四個 `i32` 通道（預設的 x86-64 目標只保證有 SSE2）。「Interleaved count 2」表示使用兩個獨立的累加器來隱藏加法延遲。與上面 Rust 的 `sum` 比較：向量主體一模一樣，因為兩個前端產生的 IR 都能被同一個 LoopVectorize pass 理解。試試 `-march=x86-64-v3`（Rust 則用 `-C target-cpu=x86-64-v3`）以取得 256 位元的 AVX2 向量。

值得知道的備註旗標：

| 旗標 | 顯示 |
| --- | --- |
| `-Rpass=<regex>` | 符合 regex 的 pass 所完成的最佳化 |
| `-Rpass-missed=<regex>` | 嘗試過但沒有成功的最佳化 |
| `-Rpass-analysis=<regex>` | 作出某個決定的原因（例如為何某個迴圈沒有被向量化） |
| `-fsave-optimization-record` | 把所有備註存成目的檔旁邊的 YAML 檔案 |
| `-mllvm -print-after=<pass>` | 在 clang 內部傾印 IR |

在 Rust 中，`-C remark=loop-vectorize` 會輸出相同的備註，而 `-C llvm-args=...` 會把旗標直接傳給 LLVM。

### 用 llc 執行後端

同一個三指令函式，以 `llc` 23.1.0 為三個目標編譯：

```text
define i32 @sum_squares(i32 %a, i32 %b) {
  %1 = mul nsw i32 %a, %a
  %2 = mul nsw i32 %b, %b
  %3 = add nsw i32 %1, %2
  ret i32 %3
}
```

```text
# llc -O2 -mtriple=x86_64-linux-gnu -x86-asm-syntax=intel
sum_squares:                            # @sum_squares
        imul    edi, edi
        imul    esi, esi
        lea     eax, [rsi + rdi]
        ret

# llc -O2 -mtriple=aarch64-linux-gnu
sum_squares:                            // @sum_squares
        mul     w8, w1, w1
        madd    w0, w0, w0, w8
        ret

# llc -O2 -mtriple=wasm32-unknown-unknown
sum_squares:                            # @sum_squares
        local.get       0
        local.get       0
        i32.mul
        local.get       1
        local.get       1
        i32.mul
        i32.add
        end_function
```

每個後端都有自己的慣用寫法：x86 用 `lea` 作為三運算元加法，AArch64 把乘法和加法融合成 `madd`，而 WebAssembly 是堆疊機器。

## 動手做：一個迷你運算式語言

理解 LLVM IR 最快的方法，就是親手產生一些。下面的前端是約 180 行只用標準函式庫的 Python。它編譯一種支援整數函式、`+ - * /`、比較、`if then else` 和 `print` 的語言，並寫出文字 IR。輸出文字不需要任何 LLVM 綁定；由 clang 把 `.ll` 檔案變成執行檔。

```text
fn sq(x) = x * x
fn max(a, b) = if a < b then b else a
fn calc(x, y) = max(sq(x), sq(y)) - (x + y) / 2

print calc(3, 4)
print calc(10, 2)
print max(10, -7)
```

```python
"""calc.py: compile a tiny expression language to textual LLVM IR."""
import re
import sys

TOKEN = re.compile(r"\s*(?:(\d+)|([A-Za-z_]\w*)|(\S))")
KEYWORDS = {"fn", "print", "if", "then", "else"}


def tokenize(src):
    toks = []
    for num, name, op in TOKEN.findall(src):
        if num:
            toks.append(("num", int(num)))
        elif name:
            toks.append(("kw" if name in KEYWORDS else "name", name))
        else:
            toks.append(("op", op))
    toks.append(("eof", None))
    return toks


class Parser:
    def __init__(self, src):
        self.toks, self.i = tokenize(src), 0

    def peek(self):
        return self.toks[self.i]

    def next(self):
        tok = self.toks[self.i]
        self.i += 1
        return tok

    def expect(self, value):
        tok = self.next()
        if tok[1] != value:
            raise SyntaxError(f"expected {value!r}, got {tok[1]!r}")

    def program(self):
        funcs, prints = [], []
        while self.peek()[0] != "eof":
            if self.peek() == ("kw", "fn"):
                self.next()
                name = self.next()[1]
                self.expect("(")
                params = []
                while self.peek()[1] != ")":
                    params.append(self.next()[1])
                    if self.peek()[1] == ",":
                        self.next()
                self.expect(")")
                self.expect("=")
                funcs.append((name, params, self.expr()))
            else:
                self.expect("print")
                prints.append(self.expr())
        return funcs, prints

    def expr(self):
        if self.peek() == ("kw", "if"):
            self.next()
            left = self.additive()
            op = self.next()[1]  # "<" or ">"
            cond = ("cmp", op, left, self.additive())
            self.expect("then")
            then_e = self.expr()
            self.expect("else")
            return ("if", cond, then_e, self.expr())
        return self.additive()

    def additive(self):
        node = self.term()
        while self.peek()[1] in ("+", "-"):
            node = ("bin", self.next()[1], node, self.term())
        return node

    def term(self):
        node = self.factor()
        while self.peek()[1] in ("*", "/"):
            node = ("bin", self.next()[1], node, self.factor())
        return node

    def factor(self):
        kind, value = self.next()
        if kind == "num":
            return ("num", value)
        if value == "-":
            return ("bin", "-", ("num", 0), self.factor())
        if value == "(":
            node = self.expr()
            self.expect(")")
            return node
        if kind == "name":
            if self.peek()[1] != "(":
                return ("var", value)
            self.next()
            args = []
            while self.peek()[1] != ")":
                args.append(self.expr())
                if self.peek()[1] == ",":
                    self.next()
            self.expect(")")
            return ("call", value, args)
        raise SyntaxError(f"unexpected {value!r}")


class FunctionGen:
    """Emits one function in SSA form: every value is assigned exactly once."""

    def __init__(self, params):
        self.lines, self.n, self.block = [], 0, "entry"
        self.env = {p: f"%{p}" for p in params}

    def fresh(self, prefix="t"):
        self.n += 1
        return f"{prefix}.{self.n}"  # the dot keeps it apart from user names

    def emit(self, text):
        self.lines.append("  " + text)

    def start_block(self, label):
        self.lines.append(f"{label}:")
        self.block = label

    def expr(self, e):
        kind = e[0]
        if kind == "num":
            return str(e[1])
        if kind == "var":
            return self.env[e[1]]
        if kind == "bin":
            op = {"+": "add", "-": "sub", "*": "mul", "/": "sdiv"}[e[1]]
            left, right = self.expr(e[2]), self.expr(e[3])
            t = "%" + self.fresh()
            self.emit(f"{t} = {op} i64 {left}, {right}")
            return t
        if kind == "call":
            args = ", ".join(f"i64 {self.expr(a)}" for a in e[2])
            t = "%" + self.fresh()
            self.emit(f"{t} = call i64 @{e[1]}({args})")
            return t
        if kind == "if":
            _, (_, op, cl, cr), then_e, else_e = e
            left, right = self.expr(cl), self.expr(cr)
            c = "%" + self.fresh()
            self.emit(f"{c} = icmp {'slt' if op == '<' else 'sgt'} i64 {left}, {right}")
            then_l, else_l, end_l = self.fresh("then"), self.fresh("else"), self.fresh("end")
            self.emit(f"br i1 {c}, label %{then_l}, label %{else_l}")
            self.start_block(then_l)
            then_v = self.expr(then_e)
            then_from = self.block  # nested ifs may have moved us to a new block
            self.emit(f"br label %{end_l}")
            self.start_block(else_l)
            else_v = self.expr(else_e)
            else_from = self.block
            self.emit(f"br label %{end_l}")
            self.start_block(end_l)
            t = "%" + self.fresh()
            self.emit(f"{t} = phi i64 [ {then_v}, %{then_from} ], [ {else_v}, %{else_from} ]")
            return t
        raise ValueError(kind)


def compile_program(src):
    funcs, prints = Parser(src).program()
    out = ['@fmt = private unnamed_addr constant [6 x i8] c"%lld\\0A\\00"',
           "declare i32 @printf(ptr, ...)", ""]
    for name, params, body in funcs:
        g = FunctionGen(params)
        result = g.expr(body)
        sig = ", ".join(f"i64 %{p}" for p in params)
        out += [f"define i64 @{name}({sig}) {{", "entry:", *g.lines, f"  ret i64 {result}", "}", ""]
    g = FunctionGen([])
    for e in prints:
        v = g.expr(e)
        g.emit(f"call i32 (ptr, ...) @printf(ptr @fmt, i64 {v})")
    out += ["define i32 @main() {", "entry:", *g.lines, "  ret i32 0", "}"]
    return "\n".join(out) + "\n"


if __name__ == "__main__":
    sys.stdout.write(compile_program(open(sys.argv[1]).read()))
```

設計要點：

- 解析器是經典的遞迴下降解析器，每個優先級一個函式（`expr`、`additive`、`term`、`factor`）。一元負號被改寫為 `0 - x`。
- `FunctionGen` 從不重用名稱，所以不需任何分析，輸出就是有效的 SSA。參數本身已是 SSA 值（`%x`），所以完全沒有 `alloca` 指令。
- `if` 會輸出三個區塊和一個 `phi`。產生器會記錄每個分支 **結束** 時所在的區塊，因為分支內的巢狀 `if` 會把插入點移到新的區塊，而 `phi` 必須寫出真正的前驅區塊。
- `main` 透過可變參數宣告 `declare i32 @printf(ptr, ...)` 和一個私有字串常數呼叫 `printf`。

`python calc.py demo.calc > demo.ll`（Python 3.14.6）產生了：

```text
@fmt = private unnamed_addr constant [6 x i8] c"%lld\0A\00"
declare i32 @printf(ptr, ...)

define i64 @sq(i64 %x) {
entry:
  %t.1 = mul i64 %x, %x
  ret i64 %t.1
}

define i64 @max(i64 %a, i64 %b) {
entry:
  %t.1 = icmp slt i64 %a, %b
  br i1 %t.1, label %then.2, label %else.3
then.2:
  br label %end.4
else.3:
  br label %end.4
end.4:
  %t.5 = phi i64 [ %b, %then.2 ], [ %a, %else.3 ]
  ret i64 %t.5
}

define i64 @calc(i64 %x, i64 %y) {
entry:
  %t.1 = call i64 @sq(i64 %x)
  %t.2 = call i64 @sq(i64 %y)
  %t.3 = call i64 @max(i64 %t.1, i64 %t.2)
  %t.4 = add i64 %x, %y
  %t.5 = sdiv i64 %t.4, 2
  %t.6 = sub i64 %t.3, %t.5
  ret i64 %t.6
}

define i32 @main() {
entry:
  %t.1 = call i64 @calc(i64 3, i64 4)
  call i32 (ptr, ...) @printf(ptr @fmt, i64 %t.1)
  %t.2 = call i64 @calc(i64 10, i64 2)
  call i32 (ptr, ...) @printf(ptr @fmt, i64 %t.2)
  %t.3 = sub i64 0, 7
  %t.4 = call i64 @max(i64 10, i64 %t.3)
  call i32 (ptr, ...) @printf(ptr @fmt, i64 %t.4)
  ret i32 0
}
```

編譯並執行：

```bash
python calc.py demo.calc > demo.ll
clang -O2 demo.ll -o demo
./demo
```

在 Compiler Explorer 上（處理 `.ll` 輸入的 clang 23.1.0，`-O2`，x86-64 Linux），程式輸出：

```text
13
94
10
```

`calc(3, 4)` 是 `max(9, 16) - 7 / 2 = 16 - 3 = 13`。clang 亦發出警告 `overriding the module target triple with x86_64-unknown-linux-gnu [-Woverride-module]`，因為模組沒有 `target triple`；真正的前端應該寫出它。現在看看 `-O2 -S -emit-llvm` 對這段樸素的 IR 做了甚麼：

```text
define i64 @max(i64 %a, i64 %b) local_unnamed_addr #1 {
entry:
  %b.a = tail call i64 @llvm.smax.i64(i64 %a, i64 %b)
  ret i64 %b.a
}

define i64 @calc(i64 %x, i64 %y) local_unnamed_addr #1 {
entry:
  %t.1.i = mul i64 %x, %x
  %t.1.i1 = mul i64 %y, %y
  %b.a.i = tail call i64 @llvm.smax.i64(i64 %t.1.i, i64 %t.1.i1)
  %t.4 = add i64 %y, %x
  %t.5.neg = sdiv i64 %t.4, -2
  %t.6 = add i64 %t.5.neg, %b.a.i
  ret i64 %t.6
}

define noundef i32 @main() local_unnamed_addr #0 {
entry:
  %0 = tail call i32 (ptr, ...) @printf(ptr nonnull dereferenceable(1) @fmt, i64 13)
  %1 = tail call i32 (ptr, ...) @printf(ptr nonnull dereferenceable(1) @fmt, i64 94)
  %2 = tail call i32 (ptr, ...) @printf(ptr nonnull dereferenceable(1) @fmt, i64 10)
  ret i32 0
}
```

帶 `phi` 的三區塊 `if` 縮成了 `llvm.smax` intrinsic，`sq` 和 `max` 被內聯到 `calc`（`.i` 後綴標示內聯而來的值），`a - b / 2` 被改寫為 `a + b / -2`，而 `main` 在編譯時已被計算成三個帶常數的 `printf` 呼叫。`max` 的 x86-64 組合語言只是一個比較加一個條件搬移：

```text
max:
        mov     rax, rsi
        cmp     rdi, rsi
        cmovg   rax, rdi
        ret
```

你的前端只需產生正確、簡單的 SSA。所有聰明的工作都來自 LLVM。這就是 LLVM 給每一種語言的交易。

### 同一段 IR，用 llvmlite 做 JIT 編譯

若要在 Python 程序內執行程式碼，而不是產生執行檔，可以把同一段文字交給 llvmlite，即 Numba 使用的 LLVM 綁定：

```bash
pip install llvmlite
```

```python
import ctypes

import llvmlite.binding as llvm

from calc import compile_program

llvm.initialize_native_target()
llvm.initialize_native_asmprinter()

src = """
fn sq(x) = x * x
fn max(a, b) = if a < b then b else a
fn calc(x, y) = max(sq(x), sq(y)) - (x + y) / 2
"""

mod = llvm.parse_assembly(compile_program(src))  # text IR -> in-memory module
mod.verify()

tm = llvm.Target.from_default_triple().create_target_machine(opt=2)
pto = llvm.create_pipeline_tuning_options(speed_level=2)
pb = llvm.create_pass_builder(tm, pto)
pb.getModulePassManager().run(mod, pb)  # the same default<O2> pipeline as clang -O2

engine = llvm.create_mcjit_compiler(mod, tm)
engine.finalize_object()
addr = engine.get_function_address("calc")
calc = ctypes.CFUNCTYPE(ctypes.c_int64, ctypes.c_int64, ctypes.c_int64)(addr)

print(llvm.get_default_triple(), llvm.llvm_version_info)
print(calc(3, 4), calc(10, 2))
print(mod.get_function("calc"))
```

在 Windows 上以 llvmlite 0.50.0 執行的輸出：

```text
x86_64-pc-windows-msvc (22, 1, 0)
13 94
; Function Attrs: mustprogress nofree norecurse nosync nounwind willreturn memory(none)
define i64 @calc(i64 %x, i64 %y) local_unnamed_addr #0 {
entry:
  %t.1.i = mul i64 %x, %x
  %t.1.i1 = mul i64 %y, %y
  %b.a.i = tail call i64 @llvm.smax.i64(i64 %t.1.i, i64 %t.1.i1)
  %t.4 = add i64 %y, %x
  %t.5.neg = sdiv i64 %t.4, -2
  %t.6 = add i64 %t.5.neg, %b.a.i
  ret i64 %t.6
}
```

Windows 上的 LLVM 22.1.0 產生的最佳化 `calc`，與 Linux 上的 clang 23.1.0 完全相同，而 JIT 編譯出來的機器碼經 `ctypes` 直接被呼叫。留意 `main` 函式和 `printf` 仍在模組中，但從未執行；只有 `calc` 被呼叫。官方的 Kaleidoscope 教學以 C++ 和 LLVM API 走過同樣的旅程，並加入可變變數、控制流程、JIT 和除錯資訊。

## 在本站涉及的語言中使用 LLVM

### Rust

```bash
# Which LLVM does my rustc use?
rustc -vV

# Emit IR or assembly for one crate (files land in target/release/deps/)
cargo rustc --release -- --emit=llvm-ir
cargo rustc --release -- --emit=asm -C llvm-args=-x86-asm-syntax=intel

# Per-function view with cargo-show-asm
cargo install cargo-show-asm
cargo asm --llvm mycrate::sum
cargo asm mycrate::sum

# Tune code generation
RUSTFLAGS="-C target-cpu=native" cargo build --release
RUSTFLAGS="-C remark=loop-vectorize -C debuginfo=1" cargo build --release
```

```toml
# Cargo.toml
[profile.release]
lto = "thin"        # or "fat" for full LTO
codegen-units = 1   # fewer, larger LLVM modules: better optimization, slower builds
```

`-C target-cpu=native` 會令二進位檔使用建置機器擁有的所有指令，所以不要把它發佈到未知的硬件上；改為選擇一個等級，例如 `x86-64-v3`。在同一個 LTO 建置中混合 Rust 和 C（跨語言 LTO），只有在兩個編譯器使用相容的 LLVM 版本時才可行。工具鏈的其餘部分請參閱 [Rust 概覽](/docs/programming-langauge/rust/overview)。

### C 與 C++

Clang 是原生前端。Linux 和 macOS 上用 `clang`，Windows 上用 `clang-cl`（與 MSVC 相容的旗標），而額外的工具（`clang-format`、`clang-tidy`、`clangd`）即使你的 release 建置使用 GCC 或 MSVC 也值得使用。

### Go

標準的 `gc` Go 工具鏈有自己的後端，並不使用 LLVM。TinyGo 是以 LLVM 為基礎、面向微控制器和 WebAssembly 的 Go 編譯器；v0.44.0（2026-10-28）以 LLVM 23 建置，v0.45.0 於 2026-12-01 發佈。另外還有 gollvm，一個由 Go 團隊開發、以 LLVM 為基礎的 Go 前端；依賴它之前，請先查看其儲存庫了解目前狀態。

### C# 與 .NET

RyuJIT 同時為 JIT 和 NativeAOT 產生機器碼，所以在 CoreCLR 上運行的一般伺服器或桌面應用程式不會接觸 LLVM。兩者交會的地方有三處：

- **使用 LLVM 的 Mono AOT**：Blazor WebAssembly 的 AOT 編譯（把 `RunAOTCompilation` 設為 `true`，並安裝 `wasm-tools` workload）以 Mono 的 AOT 編譯器及其 LLVM 後端把 IL 編譯為 WebAssembly：根據 Mono 的設計文件，該後端為每個組件輸出一個 LLVM bitcode `.bc` 檔案，再由本身建基於 clang 和 LLVM 的 Emscripten 編譯並連結到應用程式中。在 iOS 和 Android 上使用 Mono runtime 的應用程式，亦可要求 Mono 的 AOT 編譯器使用 LLVM（`MtouchUseLlvm`、`EnableLLVM`）。
- **NativeAOT-LLVM**（位於 `dotnet/runtimelab`）：一個實驗性分支，透過 LLVM 把 .NET 編譯為 WebAssembly。它不是受支援的產品。
- **LLVMSharp**：LLVM C API 的 .NET 綁定，可用來以 C# 編寫自己的編譯器或 JIT。

### Python

- **llvmlite**：一個輕量綁定，用於解析 IR、執行 pass 流水線和 JIT 編譯，如上文所示。它內附自己的 LLVM，版本落後於上游。
- **Numba**：一個面向數值運算 Python 的 JIT，底層使用 llvmlite。在 NumPy 迴圈上加上 `@njit`，會在首次呼叫時產生 LLVM IR 和機器碼。

## 交叉編譯與目標

LLVM 天生就是交叉編譯器：一個 `clang` 二進位檔通常包含所有後端。目標以 **triple** 命名，格式為 `arch-vendor-os-environment`：

| Triple | 意思 |
| --- | --- |
| `x86_64-unknown-linux-gnu` | 使用 glibc 的 64 位元 Linux |
| `x86_64-pc-windows-msvc` | 使用 MSVC ABI 的 64 位元 Windows（即上文 llvmlite 回報的值） |
| `aarch64-linux-gnu` | 64 位元 ARM Linux |
| `aarch64-apple-darwin` | Apple silicon macOS |
| `wasm32-unknown-unknown` | 沒有作業系統的純 WebAssembly |
| `wasm32-wasip1` | 使用 WASI preview 1 系統呼叫的 WebAssembly |

```bash
# clang: pick the target with --target
clang --target=aarch64-linux-gnu -O2 -c inline.c -o inline.o
clang --target=wasm32-unknown-unknown -O2 -S inline.c -o inline.s

# llc: -mtriple for the full triple, -march for just the architecture
llc -mtriple=aarch64-linux-gnu -O2 sum_squares.ll
llc --version          # lists the registered targets

# Rust
rustup target add wasm32-unknown-unknown
cargo build --release --target wasm32-unknown-unknown
```

`clang --target=wasm32-unknown-unknown -O2 -g0 -S inline.c`（clang 23.1.8）產生了：

```text
sum_squares:
        local.get       1
        local.get       1
        i32.mul
        local.get       0
        local.get       0
        i32.mul
        i32.add
        end_function
```

為另一個目標產生程式碼只是容易的一半。連結需要該目標的 sysroot（標頭檔、libc、啟動檔），這就是為何 Zig 和 Rust 的目標系統等專案會替你附帶或下載它們。本頁沒有測試交叉連結。

## 常見陷阱

| 陷阱 | 症狀 | 修正 |
| --- | --- | --- |
| 把文字 IR 當作穩定格式 | 來自舊教學或另一個 LLVM 版本的 `.ll` 檔案無法解析 | 用將會讀取 IR 的那個 LLVM 版本產生 IR；文字 IR 不向後相容 |
| 以為 bitcode 雙向相容 | 舊工具拒絕較新的 bitcode | 目前的 LLVM 能讀取回溯至 3.0 的 bitcode，但永遠不能向前讀取；保持產生者和讀取者版本一致，跨語言 LTO 尤其如此 |
| 使用有型別指標（`i32*`）的舊教學 | 解析器會默默把 `i32*` 轉成 `ptr`（LLVM 17 已移除有型別指標的支援），但 3.7 之前的寫法如 `load i32* %p` 會報錯 `expected comma after load's type` | 使用不透明的 `ptr`；把元素型別寫在 `load`、`store` 和 `getelementptr` 上 |
| 對 `clang -O0` 的輸出執行 `opt` | 甚麼都沒有改變 | 加上 `-Xclang -disable-O0-optnone`，或從 `-O1` 的 IR 開始 |
| 過於隨意地輸出 `nsw`、`nuw`、`noundef` 或 `inbounds` | 最佳化器「錯誤編譯」了其實違反承諾的程式碼 | 只在原始語言保證時才輸出旗標；違反承諾會產生 `poison`，進而變成未定義行為 |
| 混淆 `undef` 和 `poison` | 你的前端產生難以察覺的錯誤程式碼 | 新程式碼優先使用 `poison` 和 `freeze`；LangRef 解釋了兩者 |
| 量度 `-O0` 建置的效能 | 程式碼看起來比預期慢好幾倍 | 只量度 `-O2` 或 release 建置 |
| 期望 C 和 Rust 輸出相同 | 「同一個」迴圈產生不同的 IR（見 `sum_to`） | 檢查語意：溢位規則、範圍和別名在不同語言中各有不同 |
| 手寫 IR 沒有 `target triple` | `-Woverride-module` 警告、錯誤的 data layout | 從你的前端輸出 `target triple` 和 `target datalayout` |
| 除錯資訊在 `-O2` 下遺失或具誤導性 | 除錯器中的變數顯示為「optimized out」 | 以 `-O0 -g` 或 `-Og` 除錯；接受最佳化後的程式碼會重新排列和移除值 |

## 檢查清單

- [ ] 你知道每個工具鏈內嵌哪個 LLVM 版本（`clang --version`、`rustc -vV`、`llvmlite.binding.llvm_version_info`）。
- [ ] Release 建置使用 `-O2` 或 `-O3`（或 `--release`），效能基準從不量度 debug 建置。
- [ ] 熱點迴圈已用 `-Rpass=loop-vectorize` 和 `-Rpass-missed=loop-vectorize`，或 Compiler Explorer 檢查過。
- [ ] 目標 CPU 是刻意選擇的（`x86-64-v2`、`x86-64-v3`，`native` 只用於本機建置）。
- [ ] C 和 C++ 程式碼在 CI 中執行 ASan 和 UBSan，解析器有對應的 fuzz target。
- [ ] 啟用 ThinLTO 和 PGO 之前已量度效果，而且建置成本可以接受。
- [ ] 產生的 IR（你自己的前端）能通過 `opt -passes=verify`，並包含 target triple 和 data layout。
- [ ] 你的前端只輸出語言真正保證的 `nsw`、`noundef` 和別名資訊。
- [ ] IR 和 bitcode 從不作為跨越 LLVM 升級的長期產物保存。

## 參考資料

- [LLVM project home](https://llvm.org/)
- [LLVM releases on GitHub](https://github.com/llvm/llvm-project/releases)
- [LLVM release archive](https://releases.llvm.org/)
- [LLVM Language Reference Manual](https://llvm.org/docs/LangRef.html)
- [Using the New Pass Manager](https://llvm.org/docs/NewPassManager.html)
- [opt command guide](https://llvm.org/docs/CommandGuide/opt.html)
- [llc command guide](https://llvm.org/docs/CommandGuide/llc.html)
- [LLVM's Analysis and Transform Passes](https://llvm.org/docs/Passes.html)
- [Auto-Vectorization in LLVM](https://llvm.org/docs/Vectorizers.html)
- [LLVM Developer Policy (IR backwards compatibility)](https://llvm.org/docs/DeveloperPolicy.html)
- [Opaque Pointers](https://llvm.org/docs/OpaquePointers.html)
- [Kaleidoscope: implementing a language with LLVM](https://llvm.org/docs/tutorial/MyFirstLanguageFrontend/index.html)
- [Clang Compiler User's Manual](https://clang.llvm.org/docs/UsersManual.html)
- [AddressSanitizer](https://clang.llvm.org/docs/AddressSanitizer.html)
- [UndefinedBehaviorSanitizer](https://clang.llvm.org/docs/UndefinedBehaviorSanitizer.html)
- [ThreadSanitizer](https://clang.llvm.org/docs/ThreadSanitizer.html)
- [libFuzzer](https://llvm.org/docs/LibFuzzer.html)
- [ThinLTO](https://clang.llvm.org/docs/ThinLTO.html)
- [Cross-compilation using Clang](https://clang.llvm.org/docs/CrossCompilation.html)
- [LLD linker](https://lld.llvm.org/)
- [LLDB debugger](https://lldb.llvm.org/)
- [MLIR](https://mlir.llvm.org/)
- [Flang](https://flang.llvm.org/)
- [The Architecture of Open Source Applications: LLVM](https://aosabook.org/en/v1/llvm.html)
- [The rustc book: codegen options](https://doc.rust-lang.org/rustc/codegen-options/index.html)
- [The rustc book: profile-guided optimization](https://doc.rust-lang.org/rustc/profile-guided-optimization.html)
- [cargo-show-asm](https://github.com/pacak/cargo-show-asm)
- [llvmlite documentation](https://llvmlite.readthedocs.io/)
- [Numba](https://numba.pydata.org/)
- [Zig 0.15.1 release notes (self-hosted x86_64 backend)](https://ziglang.org/download/0.15.1/release-notes.html)
- [Zig 0.17.0 release notes](https://ziglang.org/download/0.17.0/release-notes.html)
- [TinyGo](https://tinygo.org/)
- [TinyGo releases](https://github.com/tinygo-org/tinygo/releases)
- [gollvm](https://go.googlesource.com/gollvm/)
- [dotnet/runtimelab: NativeAOT-LLVM branch](https://github.com/dotnet/runtimelab/tree/feature/NativeAOT-LLVM)
- [LLVMSharp](https://github.com/dotnet/LLVMSharp)
- [ASP.NET Core Blazor WebAssembly build tools and ahead-of-time (AOT) compilation](https://learn.microsoft.com/en-us/aspnet/core/blazor/webassembly-build-tools-and-aot)
- [.NET for Android build properties](https://learn.microsoft.com/en-us/dotnet/android/building-apps/build-properties)
- [.NET for iOS build properties](https://learn.microsoft.com/en-us/dotnet/ios/building-apps/build-properties)
- [dotnet/runtime: WebAssembly AOT code generation (Mono design doc, release/10.0)](https://github.com/dotnet/runtime/blob/release/10.0/docs/design/mono/wasm-aot.md)
- [Compiler Explorer](https://godbolt.org/)
- [Rust Playground](https://play.rust-lang.org/)
