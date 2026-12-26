---
sidebar_position: 1
description: LLVM overview for engineers covering LLVM IR, the optimizer, clang, opt and llc, a tiny compiler front end, and LLVM from Rust, C, Go, C# and Python.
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

# LLVM overview

LLVM is the compiler infrastructure behind Clang, rustc, Swift, Julia and many other languages. You rarely call it directly, but it decides how fast your Rust binary runs, why a C loop turns into SIMD instructions, and what "undefined behavior" really costs you. This page is a working engineer's tour: what LLVM is, how its pieces fit together, how to read LLVM IR, which tools to reach for, and how to emit IR from a small front end of your own.

Every IR listing and assembly snippet on this page is real output, checked in December 2026 with:

| Tool | Version | Where it ran |
| --- | --- | --- |
| LLVM (latest stable release) | 23.1.8, published 2026-12-15 | GitHub releases page |
| clang | 23.1.8 | Compiler Explorer (godbolt.org), x86-64 Linux |
| opt, llc, clang for `.ll` input | 23.1.0 | Compiler Explorer |
| rustc | 1.100.1 (stable), built on LLVM 23.1.5 (`rustc -vV` run from a Playground program) | Rust Playground, release mode |
| llvmlite | 0.50.0, bundles LLVM 22.1.0 (`llvm.llvm_version_info`) | Python 3.14.6 on Windows x86-64 |

There was no local LLVM installation on the machine that wrote this page, so the command blocks in the toolchain section show the standard flags, and the outputs come from the same flags run on Compiler Explorer.

Listings are trimmed for length: attribute groups, most metadata (such as `!llvm.loop` and `!dbg`), `; preds` comments and some source-location prefixes are cut where they add nothing. `<source>` and `/app/example.c` are Compiler Explorer's names for the input file, and numbers such as `#0` or `!4` depend on what else is in the module, so yours will differ.

## What LLVM is, and what it is not

- **A set of compiler libraries.** LLVM provides a typed intermediate representation (LLVM IR), a large library of optimization passes, code generators for many CPUs, and tools built on those libraries (clang, opt, llc, lld, lldb and more). A language front end produces IR and LLVM does the rest.
- **Not a virtual machine.** The name started as "Low Level Virtual Machine", but LLVM has nothing in common with the JVM or the .NET CLR. There is no bytecode interpreter, no garbage collector and no runtime you ship with your program. The name is now just a name.
- **Not a single compiler.** `clang` is the C family compiler from the LLVM project. `rustc` is a different compiler that links the LLVM libraries as its code generator.
- **A project, not only a library.** The `llvm-project` monorepo also contains Clang, lld (linker), lldb (debugger), libc++, compiler-rt (sanitizer runtimes, builtins), MLIR, Flang (Fortran) and more.

### A short history

LLVM began in 2000 as a research project by Chris Lattner and Vikram Adve at the University of Illinois. Lattner's 2002 master's thesis described the core idea: a low-level, typed, SSA-based representation that keeps enough information for optimization at compile time, link time and run time. Apple hired Lattner in 2005, Clang was started as a C, C++ and Objective-C front end, and LLVM became the default toolchain on Apple platforms. Rust, Swift, Julia and many others followed because writing a front end that emits LLVM IR is far cheaper than writing an optimizer and a set of back ends from scratch. The AOSA book chapter on LLVM (see References) is still the best short explanation of why this design won.

### Release line

| Release | Date | Notes |
| --- | --- | --- |
| 23.1.8 | 2026-12-15 | Latest stable at the time of writing |
| 23.1.0 | 2026-08-25 | First release of the 23 series |
| 22.1.8 | 2026-06-16 | Last patch release of the 22 series |

A new major version ships roughly every six months. The first release of a series is `N.1.0`, followed by patch releases about every two weeks (23.1.1 on 2026-09-08 through 23.1.8 on 2026-12-15). Tools that embed LLVM lag behind: rustc 1.100.1 uses LLVM 23.1.5, and llvmlite 0.50.0 still bundles LLVM 22.1.0. Always check which LLVM your toolchain actually contains (`clang --version`, `rustc -vV`).

## Architecture

LLVM uses the classic three-phase compiler design. Front ends know about source languages, back ends know about CPUs, and LLVM IR sits in the middle so that neither side needs to know about the other.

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

- **Front end**: parses and type checks the source language, then lowers it to IR. Clang does this for C and C++, rustc for Rust (via its own MIR first).
- **Middle end**: target-independent optimization passes that read IR and write better IR, for example inlining, constant propagation, loop vectorization. `opt` runs them by hand.
- **Back end**: turns IR into machine code for one target: instruction selection, register allocation, scheduling, then assembly or an object file. `llc` runs it by hand.
- **Linker**: lld (or the platform linker) combines object files. With LTO, the linker sees IR instead of machine code and can optimize across files.

Because the IR is the contract, M languages and N targets cost roughly M + N pieces of work instead of M x N.

### Who builds on LLVM

| Project | How it uses LLVM |
| --- | --- |
| Clang (C, C++, Objective-C) | Part of the LLVM project; the reference front end |
| rustc | LLVM is the default code generator; rustc 1.100.1 reports LLVM 23.1.5. Cranelift and GCC backends exist as alternatives |
| Swift | Lowers its own SIL to LLVM IR |
| Zig | Uses LLVM for release builds. Since Zig 0.15, its self-hosted x86_64 backend is the default for Debug builds, except on NetBSD, OpenBSD and Windows. Zig 0.17 uses LLVM 22.1.8 |
| Julia | JIT compiles every method specialization through LLVM |
| Kotlin/Native | Compiles Kotlin to native binaries through LLVM |
| Flang and MLIR | Fortran front end and multi-level IR framework, both inside `llvm-project` |
| TinyGo | Go for microcontrollers and WebAssembly; v0.44.0 builds against LLVM 23 |
| Numba (Python) | JIT compiles numeric Python through llvmlite |
| .NET | RyuJIT and CoreCLR NativeAOT do not use LLVM. Mono's AOT compiler has an LLVM backend: Blazor WebAssembly AOT goes through it, and Mono-based iOS and Android builds can opt in. The NativeAOT-LLVM branch in `dotnet/runtimelab` is an experimental LLVM-based NativeAOT for WebAssembly |

## LLVM IR tour

### Three forms of the same thing

LLVM IR exists in three equivalent forms:

1. **In memory**: C++ objects (`llvm::Module`, `llvm::Function`, `llvm::BasicBlock`, `llvm::Instruction`) that passes read and mutate.
2. **Text (`.ll`)**: human-readable assembly, what you see on this page. `clang -S -emit-llvm` writes it.
3. **Bitcode (`.bc`)**: a compact binary encoding of the same module. `clang -c -emit-llvm` writes it. `llvm-as` converts text to bitcode and `llvm-dis` converts back.

### The structure

- A **module** is one translation unit: target triple, data layout, global variables, function declarations and function definitions.
- A **function** is a list of **basic blocks**. A basic block is a straight-line list of instructions that ends with exactly one **terminator** (`br`, `ret`, `switch`, `unreachable`).
- IR is in **SSA form** (static single assignment): every `%value` is assigned exactly once. When control flow merges, a **`phi`** instruction picks a value depending on which block you came from.
- Names: `@name` is global (functions, globals), `%name` is local (registers, blocks). Unnamed values are numbered `%0`, `%1`, and so on.
- Types: integers of any width (`i1`, `i32`, `i64`, even `i33`), `float`, `double`, vectors such as `<4 x i32>`, arrays such as `[6 x i8]`, structs such as `{ i32, i1 }`, and a single opaque pointer type `ptr`. Since LLVM 15 pointers carry no pointee type; the type lives on the `load`, `store` or `getelementptr` instead.
- Metadata starts with `!` (debug info, loop hints) and attributes such as `noundef`, `nsw` or `memory(none)` record facts the optimizer may rely on.

### A C function at -O0

```c
int sum_to(int n) {
    int s = 0;
    for (int i = 1; i <= n; i++)
        s += i;
    return s;
}
```

`clang -O0 -g0 -S -emit-llvm sum_to.c` (clang 23.1.8, metadata and the attribute group trimmed):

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

Reading it line by line:

- `target datalayout` and `target triple`: sizes, alignments and endianness for x86-64 Linux. IR is not fully target independent; the front end already baked in the ABI.
- `define dso_local i32 @sum_to(i32 noundef %0)`: a function returning `i32`. `noundef` promises the argument is never an undefined value. The entry block has the implicit name `%1`, which is why the first instruction is `%2`.
- `alloca` reserves a stack slot for `n`, `s` and `i`. At `-O0` clang keeps every variable in memory and goes through `load` and `store`, which is easy to generate and easy to debug.
- Block `5` is the loop header (`i <= n` becomes `icmp sle`, signed less or equal), block `9` the body, block `13` the increment, block `16` the exit.
- `add nsw` means "no signed wrap": signed overflow in C is undefined, so clang tells LLVM it may assume the add does not overflow.
- `optnone` and `noinline` in the attributes stop `opt` from touching the function. That matters later.

### The same function at -O2

`clang -O2 -g0 -S -emit-llvm sum_to.c`:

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

The loop is gone. Scalar evolution recognized the sum `1 + 2 + ... + n` and replaced it with a closed form: `(n - 1)(n - 2) / 2 + 2n - 1`, which equals `n(n + 1) / 2`. The multiplication happens in a 33-bit integer (`i33`). The product can still wrap, and that is fine: the result is the product shifted right by one and truncated to 32 bits, and those 32 bits depend only on the low 33 bits of the product, so 33-bit arithmetic is exactly enough. The `phi` at the end returns `0` when coming from the entry block (`n < 1`) and the formula otherwise. The attribute group for this version says `memory(none)` and `willreturn`: the optimizer proved the function reads no memory and always terminates.

### The same idea in Rust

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

Release build, `--emit=llvm-ir` (rustc 1.100.1, LLVM 23.1.5). Excerpt of `sum`, the signature and the vector loop:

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

What Rust gives LLVM that C usually cannot:

- A slice `&[i32]` becomes two arguments: a pointer `%a.0` and a length `%a.1`.
- `noalias` (nothing else writes this memory while the borrow lives), `nonnull`, `align 4` and `readonly` come straight from the borrow checker's guarantees. `range(i64 0, 2305843009213693952)` encodes that a slice of `i32` can never be longer than `isize::MAX` bytes.
- The loop body processes 8 elements per iteration in two `<4 x i32>` accumulators, then `@llvm.vector.reduce.add.v4i32` folds them into one number and a scalar loop handles the remainder.

Two surprises worth knowing. First, Rust's `sum_to` with `1..=n` did **not** get the closed form that clang found for C: the IR keeps a vectorized loop plus a scalar loop that calls `@llvm.sadd.with.overflow.i32`, because `RangeInclusive` has to stop correctly when `n == i32::MAX`. The same function written with an exclusive range gives LLVM a simpler loop, and the result is the same closed form as C:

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

The two versions are not equivalent, which is exactly why the IR differs: `n + 1` wraps to `i32::MIN` in a release build when `n == i32::MAX` (look at the plain `add i32 %n, 1` with no `nsw`), so the exclusive loop runs zero times there, while `1..=n` must visit every value. Second, Rust integer overflow is not undefined behavior (it panics in debug builds and wraps in release), so rustc emits plain `add` where clang is allowed to emit `add nsw`. For more on Rust itself see the [Rust overview](/docs/programming-langauge/rust/overview).

## The toolchain

| Tool | What it does |
| --- | --- |
| `clang` | C, C++ and Objective-C compiler driver; also compiles `.ll` and `.bc` files |
| `opt` | Runs middle-end passes on IR (`-passes=...`) |
| `llc` | Back end: IR to assembly or object file for one target |
| `llvm-as`, `llvm-dis` | Text IR to bitcode and back |
| `llvm-link` | Merges several IR modules into one |
| `lld` | Fast linker for ELF, COFF (`lld-link`), Mach-O and WebAssembly (`wasm-ld`) |
| `llvm-objdump`, `llvm-readobj`, `llvm-nm` | Inspect object files and executables |
| `llvm-mc` | Machine code playground: assemble and disassemble single instructions |
| `llvm-ar` | Static library archiver |
| `lldb` | Debugger |
| `clang-format`, `clang-tidy`, `clangd` | Formatter, linter and language server for C and C++ |
| compiler-rt | Runtimes for sanitizers, profiling and libFuzzer |

### Looking at IR and machine code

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

The middle end uses the new pass manager. The legacy pass manager has been removed from the optimization pipeline and only still drives the code generator inside `llc`, so `opt -passes=...` is the syntax to learn. Old `opt -instcombine` style flags from blog posts now stop with an error that points you to `-passes`.

### Sanitizers and fuzzing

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

Sanitizers instrument the IR at compile time and link a runtime from compiler-rt. They are mainly a Linux and macOS story; on Windows, clang-cl and MSVC support ASan but not every sanitizer. These commands were not executed for this page.

### LTO, ThinLTO and PGO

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

Full LTO (`-flto`) merges all modules into one and optimizes it serially. ThinLTO keeps most of the benefit with parallel, incremental builds and is the usual choice for large projects. PGO feeds real branch and call counts back into inlining, block layout and register allocation; the gain depends heavily on the workload, so measure it on your own code. These builds were not executed for this page.

## Optimization walk-through

The examples below run single passes with `opt` 23.1.0 so you can see what each one does. One gotcha first: IR from `clang -O0` carries `optnone`, and `opt` silently skips such functions. Generate experiment input with:

```bash
clang -O0 -Xclang -disable-O0-optnone -S -emit-llvm sum_to.c -o sum_to.ll
```

### mem2reg and SROA: from memory to SSA registers

`opt -passes=mem2reg -S sum_to.ll` on the `-O0` function above:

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

All `alloca`, `load` and `store` instructions disappeared. `s` became `%.01` and `i` became `%.0`, each defined by a `phi` in the loop header: "0 or 1 on entry, the updated value when coming back from the latch". This is why front ends are allowed to be lazy and put every variable on the stack; mem2reg (and its bigger sibling SROA, which also splits structs and arrays into scalars) builds proper SSA for them. The default pipelines run SROA early.

### instcombine: peephole algebra

```text
define i32 @f(i32 %x) {
  %a = mul i32 %x, 8
  %b = add i32 %a, 0
  %c = sub i32 %b, %x
  ret i32 %c
}
```

`opt -passes=instcombine -print-after-all -S f.ll`, with the dump printed to stderr:

```text
; *** IR Dump After InstCombinePass on f ***
define i32 @f(i32 %x) {
  %c = mul i32 %x, 7
  ret i32 %c
}
```

`x * 8 + 0 - x` became `x * 7`. instcombine runs many times in the default pipeline and cleans up after other passes. Use `-print-after=instcombine` to dump only after that pass, or `-print-changed` to print only when IR actually changes.

### Inlining

```c
static int square(int x) { return x * x; }

int sum_squares(int a, int b) {
    return square(a) + square(b);
}
```

`clang -O2 -Rpass=inline -S -emit-llvm inline.c` prints one optimization remark per call site to stderr:

```text
<source>:4:12: remark: 'square' inlined into 'sum_squares' with (cost=-30, threshold=337) at callsite sum_squares:1:12; [-Rpass=inline]
<source>:4:24: remark: 'square' inlined into 'sum_squares' with (cost=-15030, threshold=337) at callsite sum_squares:1:24; [-Rpass=inline]
```

The second call looks 15000 cheaper because it is the last call to a `static` function: once it is inlined, `square` has no callers left and can be deleted, and the inliner rewards that. The function body becomes:

```text
  %3 = mul nsw i32 %0, %0
  %4 = mul nsw i32 %1, %1
  %5 = add nuw nsw i32 %4, %3
  ret i32 %5
```

The inliner compares an estimated cost with a threshold. A negative cost means inlining makes the code smaller, which is typical for tiny `static` helpers. After inlining, the optimizer even proved the sum of two squares is non-negative (`nuw`).

### Loop vectorization

```c
int sum(const int *a, int n) {
    int s = 0;
    for (int i = 0; i < n; i++)
        s += a[i];
    return s;
}
```

`clang -O2 -Rpass=loop-vectorize -S -emit-llvm sum.c`:

```text
<source>:3:5: remark: vectorized loop (vectorization width: 4, interleaved count: 2) [-Rpass=loop-vectorize]
```

The vector loop (`, !dbg !N` suffixes removed; `-Rpass` turns on line tables):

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

"Width 4" is four `i32` lanes in one 128-bit SSE register (the default x86-64 target only guarantees SSE2). "Interleaved count 2" means two independent accumulators to hide add latency. Compare it with the Rust `sum` above: the same vector body, because both front ends produce IR that the same LoopVectorize pass understands. Try `-march=x86-64-v3` (or `-C target-cpu=x86-64-v3` in Rust) to get 256-bit AVX2 vectors.

Remark flags worth knowing:

| Flag | Shows |
| --- | --- |
| `-Rpass=<regex>` | Optimizations that happened, for passes matching the regex |
| `-Rpass-missed=<regex>` | Optimizations that were attempted but did not happen |
| `-Rpass-analysis=<regex>` | Why a decision was made (for example, why a loop was not vectorized) |
| `-fsave-optimization-record` | All remarks as a YAML file next to the object file |
| `-mllvm -print-after=<pass>` | IR dumps from inside clang |

In Rust, `-C remark=loop-vectorize` prints the same remarks and `-C llvm-args=...` passes flags straight to LLVM.

### The back end with llc

The same three-instruction function compiled for three targets with `llc` 23.1.0:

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

Each back end picks its own idioms: x86 uses `lea` as a three-operand add, AArch64 fuses multiply and add into `madd`, and WebAssembly is a stack machine.

## Hands-on: a tiny expression language

The fastest way to understand LLVM IR is to generate some. The front end below is about 180 lines of standard-library Python. It compiles a language with integer functions, `+ - * /`, comparisons, `if then else` and `print`, and writes textual IR. No LLVM bindings are needed to emit text; clang turns the `.ll` file into an executable.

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

Design notes:

- The parser is a classic recursive descent with one function per precedence level (`expr`, `additive`, `term`, `factor`). Unary minus is desugared to `0 - x`.
- `FunctionGen` never reuses a name, so the output is valid SSA without any analysis. Parameters are already SSA values (`%x`), so there are no `alloca` instructions at all.
- `if` emits three blocks and a `phi`. The generator records the block that each branch **ends** in, because a nested `if` inside a branch moves the insertion point to a new block, and the `phi` must name the real predecessor.
- `main` calls `printf` through a varargs declaration, `declare i32 @printf(ptr, ...)`, and a private string constant.

`python calc.py demo.calc > demo.ll` (Python 3.14.6) produced:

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

Compile and run it:

```bash
python calc.py demo.calc > demo.ll
clang -O2 demo.ll -o demo
./demo
```

On Compiler Explorer (clang 23.1.0 with `.ll` input, `-O2`, x86-64 Linux) the program printed:

```text
13
94
10
```

`calc(3, 4)` is `max(9, 16) - 7 / 2 = 16 - 3 = 13`. clang also warned `overriding the module target triple with x86_64-unknown-linux-gnu [-Woverride-module]` because the module has no `target triple`; a real front end should write one. Now look at what `-O2 -S -emit-llvm` did to the naive IR:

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

The three-block `if` with a `phi` collapsed into the `llvm.smax` intrinsic, `sq` and `max` were inlined into `calc` (the `.i` suffixes mark inlined values), `a - b / 2` was rewritten as `a + b / -2`, and `main` was evaluated at compile time down to three `printf` calls with constants. The x86-64 assembly for `max` is a compare and a conditional move:

```text
max:
        mov     rax, rsi
        cmp     rdi, rsi
        cmovg   rax, rdi
        ret
```

Your front end only had to produce correct, simple SSA. Everything clever came from LLVM. This is the deal LLVM offers every language.

### The same IR, JIT compiled with llvmlite

To run the code inside a Python process instead of producing an executable, hand the same text to llvmlite, the LLVM binding used by Numba:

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

Output with llvmlite 0.50.0 on Windows:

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

LLVM 22.1.0 on Windows produced exactly the same optimized `calc` as clang 23.1.0 on Linux, and the JIT-compiled machine code was called directly through `ctypes`. Note the `main` function and `printf` are still in the module but never run; only `calc` is called. The official Kaleidoscope tutorial walks through the same journey in C++ with the LLVM API, adding mutable variables, control flow, a JIT and debug info.

## Using LLVM from the languages on this site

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

`-C target-cpu=native` makes the binary use every instruction your build machine has, so do not ship it to unknown hardware; pick a level such as `x86-64-v3` instead. Mixing Rust and C in one LTO build (cross-language LTO) only works when both compilers use a compatible LLVM version. See the [Rust overview](/docs/programming-langauge/rust/overview) for the rest of the toolchain.

### C and C++

Clang is the native front end. `clang` on Linux and macOS, `clang-cl` on Windows (MSVC-compatible flags), and the extra tools (`clang-format`, `clang-tidy`, `clangd`) are worth using even if your release build uses GCC or MSVC.

### Go

The standard `gc` Go toolchain has its own back end and does not use LLVM. TinyGo is the LLVM-based Go compiler for microcontrollers and WebAssembly; v0.44.0 (2026-10-28) builds against LLVM 23 and v0.45.0 shipped on 2026-12-01. There is also gollvm, an LLVM-based Go front end from the Go team; check its repository for current status before you depend on it.

### C# and .NET

RyuJIT generates machine code for both the JIT and NativeAOT, so a typical server or desktop app on CoreCLR does not touch LLVM. Three places where they meet:

- **Mono AOT with LLVM**: Blazor WebAssembly AOT compilation (`RunAOTCompilation` set to `true`, with the `wasm-tools` workload installed) compiles IL to WebAssembly with Mono's AOT compiler and its LLVM backend: per the Mono design doc, that backend emits one LLVM bitcode `.bc` file per assembly, and Emscripten, itself built on clang and LLVM, compiles and links them into the app. Apps that use the Mono runtime on iOS and Android can also ask Mono's AOT compiler to use LLVM (`MtouchUseLlvm`, `EnableLLVM`).
- **NativeAOT-LLVM** in `dotnet/runtimelab`: an experimental branch that compiles .NET to WebAssembly through LLVM. It is not a supported product.
- **LLVMSharp**: .NET bindings to the LLVM C API, for writing your own compiler or JIT in C#.

### Python

- **llvmlite**: a thin binding for parsing IR, running pass pipelines and JIT compiling, as shown above. It bundles its own LLVM, which lags behind upstream.
- **Numba**: a JIT for numeric Python that uses llvmlite underneath. `@njit` on a NumPy loop produces LLVM IR and machine code at first call.

## Cross-compiling and targets

LLVM is a cross compiler by design: one `clang` binary usually contains every back end. A target is named by a **triple**, `arch-vendor-os-environment`:

| Triple | Meaning |
| --- | --- |
| `x86_64-unknown-linux-gnu` | 64-bit Linux with glibc |
| `x86_64-pc-windows-msvc` | 64-bit Windows with the MSVC ABI (what llvmlite reported above) |
| `aarch64-linux-gnu` | 64-bit ARM Linux |
| `aarch64-apple-darwin` | Apple silicon macOS |
| `wasm32-unknown-unknown` | Bare WebAssembly, no OS |
| `wasm32-wasip1` | WebAssembly with WASI preview 1 system calls |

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

`clang --target=wasm32-unknown-unknown -O2 -g0 -S inline.c` (clang 23.1.8) produced:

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

Generating code for another target is the easy half. Linking needs a sysroot for that target (headers, libc, startup files), which is why projects such as Zig and the Rust target system ship or download them for you. Cross linking was not exercised for this page.

## Pitfalls

| Pitfall | Symptom | Fix |
| --- | --- | --- |
| Treating textual IR as a stable format | A `.ll` file from an old tutorial or another LLVM version fails to parse | Generate IR with the LLVM version that consumes it; textual IR is not backwards compatible |
| Assuming bitcode works in both directions | Older tools reject newer bitcode | Current LLVM reads bitcode back to 3.0, but never forward; keep producer and consumer versions aligned, especially for cross-language LTO |
| Old tutorials with typed pointers (`i32*`) | The parser quietly turns `i32*` into `ptr` (typed-pointer support was removed in LLVM 17), but pre-3.7 forms such as `load i32* %p` fail with `expected comma after load's type` | Write opaque `ptr`; put the element type on `load`, `store` and `getelementptr` |
| Running `opt` on `clang -O0` output | Nothing changes | Add `-Xclang -disable-O0-optnone` or start from `-O1` IR |
| Emitting `nsw`, `nuw`, `noundef` or `inbounds` too freely | Optimizer "miscompiles" code that actually violated the promise | Only emit a flag when the source language guarantees it; violations create `poison`, which turns into undefined behavior |
| Confusing `undef` and `poison` | Subtle wrong code in your front end | Prefer `poison` and `freeze` in new code; LangRef explains both |
| Benchmarking `-O0` builds | Code looks many times slower than expected | Measure `-O2` or release builds only |
| Expecting the same output from C and Rust | Different IR for "the same" loop (see `sum_to`) | Check the semantics: overflow rules, ranges and aliasing differ by language |
| No `target triple` in hand-written IR | `-Woverride-module` warnings, wrong data layout | Emit `target triple` and `target datalayout` from your front end |
| Debug info lost or misleading at `-O2` | Variables "optimized out" in the debugger | Debug with `-O0 -g` or `-Og`; accept that optimized code reorders and removes values |

## Checklist

- [ ] You know which LLVM version each toolchain embeds (`clang --version`, `rustc -vV`, `llvmlite.binding.llvm_version_info`).
- [ ] Release builds use `-O2` or `-O3` (or `--release`), and benchmarks never measure debug builds.
- [ ] Hot loops were checked with `-Rpass=loop-vectorize` and `-Rpass-missed=loop-vectorize`, or with Compiler Explorer.
- [ ] Target CPU is chosen deliberately (`x86-64-v2`, `x86-64-v3`, or `native` only for local builds).
- [ ] ASan and UBSan run in CI for C and C++ code, and fuzz targets exist for parsers.
- [ ] ThinLTO and PGO were measured before being enabled, and the build cost is acceptable.
- [ ] Generated IR (your own front end) passes `opt -passes=verify` and includes a target triple and data layout.
- [ ] Your front end emits only the `nsw`, `noundef` and aliasing facts the language really guarantees.
- [ ] IR and bitcode are never stored as long-lived artifacts across LLVM upgrades.

## References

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
