---
sidebar_position: 5
description: What Anthropic's Rattle research preview is, how its contracts, proofs and trusted base work, how it relates to Rust, and when (if ever) to consider it over Rust with tests, Miri, Kani, Prusti, Creusot or Verus.
author: ShigureDD
tags: [Rust, Rattle, Formal Verification]
keywords: [Rattle, AnTT, formal verification, Rust, contracts, proof assistant, MIR, Kani, Verus, Prusti, Creusot, Miri]
last_update:
  date: 2026/12/20 GMT+8
  author: ShigureDD
---

# Rattle: formally verified Rust-style programs

Rattle is a programming language and compiler from Anthropic that borrows Rust's syntax and type system and adds machine-checked proofs that a program meets its contracts. This page summarises what the [anthropics/rattle](https://github.com/anthropics/rattle) repository says about it, as of December 2026.

:::warning Research preview
The repository describes itself as "Research preview. Not maintained and not accepting contributions." It also states: "Rattle is not security audited, so it should not be used for deployment or verification of untrusted or malicious code." and "AnTT and Rattle both have known holes, and there may be more. Please do not use either for production use cases."
:::

Everything below is taken from the repository's own documents unless another source is linked. Performance figures are the repository's own, mostly labelled "preliminary", and have not been reproduced here.

## What Rattle is and why it exists

The top-level README lists three goals:

| Goal | What the README says |
| --- | --- |
| Correctness | End-to-end verification down to the bytes of the executable running on the target processor |
| Fast compilation | It "aims for 10x faster debug builds than Rust", with "less than 100ms from an edit to a binary in incremental mode" |
| Fast binaries | A "fully verified, self-hosted O3 backend that is competitive with LLVM O3" |

The stated motivation: "We believe formal verification of programs is a critical technology for enabling the correct and secure development of software when LLMs write most code."

The repository holds three artifacts:

- `rattle/`: the compiler, program logic, standard library and examples.
- `antt/`: AnTT, a dependent type theory and proof assistant in which proofs are written and checked.
- `x86-model/`: a formal model of x86 processors and Linux processes, in Lean and AnTT.

The code is Apache-2.0 licensed ("Copyright 2026 Anthropic PBC").

## How it relates to Rust, and what it is not

The README's acknowledgments say Rattle's syntax, type system, MIR and standard library follow Rust's, its borrow checker follows [Polonius](https://rust-lang.github.io/polonius/), its pinning design follows withoutboats' "Pinned Places" (2024), and its program logic builds on Iris and RustBelt.

What Rattle is **not**:

- **Not a Rust compiler.** Source files use the `.rt` extension and a different language, although a Rust dialect exists (see [Getting started](#getting-started)).
- **Not a crate or Cargo plugin.** There is no package manager and no registry; projects build with Bazel.
- **Not a production tool.** See the warnings above and [Limits and security](#limits-and-security).

:::tip Coming from Rust
Most of the syntax will look familiar. The main changes are contract clauses on functions, proof files in AnTT next to the source, and the differences in the table below. The rest of the Rust series ([overview](/docs/programming-langauge/rust/overview), [ownership and borrowing](/docs/programming-langauge/rust/ownership-and-borrowing)) is useful background.
:::

Differences from Rust listed in the guide:

| Area | Rattle |
| --- | --- |
| Drop | Types are linear unless they implement `Drop` |
| Panics | Abort with SIGILL; no unwinding. A stack overflow kills the process with SIGTRAP |
| Generics | Monomorphization is optional (Swift-like) |
| Unsized types | `str`, `[T]` and `dyn Trait` are not types |
| Locks | `Mutex<T, Leveled>` gives deadlock freedom |
| Pinning | Part of the language through `&pin mut` |
| Async | Async closures are limited |

Features the guide says are missing: `static mut`, `union`, `asm!`, `include_bytes!`, procedural macros, build scripts and a package manager. The standard library is incomplete, most library code lacks functional contracts, and FFI is not verified.

## Contracts and proofs

### The `Vec::at` example

The README's headline example is an indexing method with no bounds check:

```rust
#[total]
pub fn at(&self, index: usize) -> &T
    requires { index < length self.now }
    ensures { specs.IsAt self.now index result.now }
{
    unsafe { &*self.buffer.as_ptr().add(index) }
}
```

The `requires` clause moves the bounds check to compile time: every verified caller must prove that `index` is in range, so the `unsafe` pointer arithmetic is safe. Contract expressions are written in AnTT.

### Contract clauses

From the guide:

| Clause or attribute | Meaning |
| --- | --- |
| No contract | No UB, and no IO except through its arguments or a static; it may panic or never return |
| `requires { P }` | Each verified caller must prove P; nothing checks it at run time |
| `ensures { Q }` | Q holds if the function returns |
| `#[never_panics]` | The function does not panic |
| `#[total]` | Does not panic, and terminates if no thread is starved; total code does no IO |
| `#[unconfined]` | The function may exit and do any IO |

References in contracts use `x.now` for a shared reference, and `x.old` and `x.new` for the value before and after a call through `&mut`. The guide's `push` example uses `ensures { self.new ≡ self.old ++ [ value ] }`.

### Proof obligations over MIR

Rattle's MIR has fully defined formal semantics. The compiler lifts each function's contract to proof obligations over MIR, discharges the routine ones using facts from the borrow checker, and leaves the rest to a tactic or a handwritten proof. `unsafe` blocks are verified too, so the README says a verified program without foreign code has no UB.

Rattle does not check for overflow or out-of-bounds indices at run time. Instead, ordinary operators create obligations (from the guide):

| You write | You prove |
| --- | --- |
| `a + b`, `a - b`, `a * b`, `-a` | It does not overflow |
| `a / b`, `a % b` | `b` is not zero and the quotient does not overflow |
| `a << n`, `a >> n` | `n` is not negative and is less than the number of bits in `a` |
| `a[i]` | `i` is in bounds |
| `&a[i..j]` | The range is in bounds and, for strings, falls on character boundaries |
| `n as u8` | The number fits |
| Arithmetic on `f32` or `f64` | The result is not NaN |

Methods such as `wrapping_add` give wrapping arithmetic, and `std::num::MaybeNan<f64>` allows NaNs.

### Writing a proof

The guide walks through `max`:

```rust
#[total]
pub fn max(x: u8, y: u8) -> u8
    ensures { result ≡ specs.larger x y }
{
    if x < y { y } else { x }
}
```

The specification lives in an AnTT file under `specs/`:

```text
abbrev pub larger : ℕ → ℕ → ℕ
larger x y = cond (ltb x y) y x
```

The proof, under `proofs/`, refers to the generated obligation (`needs.max-needs`) and uses AnTT tactics such as `elim` and `grind_qf`. Other tools the guide describes:

- `?` marks an unfinished part of a proof, and the build prints what is needed there.
- A default tactic, set in `proofs/Lib.antt` with `pub from Rattle.core.specs.Lemmas.Auto use auto as default_tactic`, tries every goal you have not proven yourself.
- `prove!` states a fact once in a function body so later goals can use it; it never runs and is not part of the contract.
- Loop invariants and measures go in `proofs/Invariants.antt`.
- Code using raw pointers needs a handwritten separation-logic proof.
- Proofs can use no axioms by default; excluded middle and choice (`Prim.Axiom.lem`, `Prim.Axiom.ac`) can be allowed in the crate's Bazel file, and every dependent crate must list the same axioms.

The following sketch applies the same pattern to a money-style addition. It is an **illustrative sketch, not compiled**, based on the guide's `max` example and operator table:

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

The `requires` clause discharges the overflow obligation for `+`; each caller then has to prove the sum fits.

## Architecture: what is trusted and what is proved

```mermaid
flowchart TD
    SRC["Rattle source (.rt) plus contracts"] --> FE["Frontend (trusted, proven memory safe)"]
    FE --> MIR["MIR with formal semantics"]
    MIR --> BC["Borrow checker and proof generator (not trusted)"]
    BC --> OBL["Proof obligations"]
    PRF["Handwritten proofs and tactics in AnTT"] --> KER
    OBL --> KER["AnTT kernel (trusted)"]
    MIR --> BE["Verified backends (each proves it preserves semantics)"]
    BE --> EXE["x86-64 Linux executable"]
    X86["x86 and Linux model (trusted, tested not proved)"] --> KER
```

The README explains why the frontend is trusted: "Because the surface language does not currently have defined semantics, the frontend's compilation of Rattle source to MIR is trusted." It is proven memory safe apart from its calls into AnTT, "but we trust it to be correct".

| Component | Status (per README and threat model) |
| --- | --- |
| AnTT kernel, elaborator and cache | Trusted ("no person has read the kernel line by line") |
| Frontend (source to MIR) | Trusted |
| Definitions and specifications | Trusted; you must read them |
| x86 and Linux machine model | Trusted; tested, not proven |
| Driver, `rattle` executable, build (Bazel, caches, SHA-256) | Trusted |
| Borrow checker and proof generator | Not trusted; AnTT checks their output |
| Backends (MIR to machine code) | Proved to preserve semantics |
| Your program against its contracts | Proved, given the trusted base |

### Bootstrapping

The compiler is written in Rattle. Cargo builds AnTT; AnTT runs a small Rattle compiler written in AnTT; the compiler then self-hosts, and the last two O3 builds must match byte for byte. The final `rattle` executable is not itself verified, because it statically links AnTT and musl, but the backend proofs can be rechecked with AnTT alone.

## AnTT and the x86 model

AnTT is "a proof assistant implementing predicative Cartesian cubical type theory", inspired by Cubical Agda and cooltt, and "designed for large-scale verification projects consisting primarily of agent-authored code". Points from its README:

- It has a small kernel and is packaged as a Rust library.
- It has a fast kernel and a slow kernel. The slow kernel was verified via Aeneas: "We have not published the proof itself."
- Building it uses the Rust 1.99 nightly pinned in `rust-toolchain.toml` and takes about 15 minutes and 9 GiB.
- A translation of Mathlib ("over 230,000 theorems, translated and checked") checks in about six minutes on 16 cores (preliminary).
- A Lean proof of the Generalized Riemann Hypothesis, based on Levent Alpöge's proof and produced with Claude, was translated into 1.4 GB of AnTT proof terms. "Note that this proof has not been peer-reviewed yet."

The x86 model boots Linux from reset to a shell on four processors, and GCC, Python, Java, nginx and Doom run on it. It is executable in Lean and uses an x86-TSO memory model. Its agreement with real hardware "is tested, not proved".

## Demos

| Demo | What is claimed | Qualifiers stated in its README |
| --- | --- | --- |
| `exprc` | A compiler from an expression language to x86 executables. Theorem: "when Linux loads and runs the bytes it emits, they print what the interpreter returns" | The trusted reading is `src/lib.rt`, `src/expr.rt` and `specs/Process.antt` |
| `zlib` | Three implementations meet one 500-line specification; the AVX-512 assembly is proved. It "decompresses whole files about 1.5x as fast as libdeflate, the fastest unverified library in our preliminary benchmark" | Tuned on one AMD Zen 5 processor; held-out set of 42 public files; no streaming or preset dictionaries; the aim is "not to release a better zlib"; the reference decoder is tested against zlib, not proven |
| Ray tracer | Proved "from the physics over real numbers down to floating point, SIMD and threads"; the spec converges to the rendering equation; "competitive with industry ray tracers on millions of shapes (preliminary)" | `fast` took 0.9x to 1.0x the time of Embree 4.4 on scenes with millions of shapes and 1.2x to 1.6x on small scenes, measured with an earlier compiler; the benchmark is not in the repository; the theorems do not bound the error of an individual image |

## Getting started

### Requirements

- x86-64 Linux with AVX2, 16 GiB of memory, about 10 GB of disk, network access, gcc, and [Bazelisk](https://bazel.build/install/bazelisk) installed as `bazel`.
- Building the compiler from source takes four to six hours on 12 cores with 32 GiB, and also needs rustup, Bash 4.4+, coreutils 8.31+ and the `x86-model` checkout next to `rattle`.

```bash
(cd ../antt && rustup target add x86_64-unknown-linux-musl)
./bootstrap.sh                 # produces build/rattle
./bootstrap.sh build/rattle    # rebuild, about 45 minutes
```

First run, from the "Getting started" section of rattle/README.md:

```bash
echo hello | bazel run //tests/programs/cat
bazel test //tests/runner/stack:stack_test
```

The same README says the first build checks the logic and standard library, "which takes about 5 minutes on 12 cores". The full test suites run unverified programs, so the README recommends a sandbox; they take about 90 and 45 minutes on 12 cores and need 32 GiB of memory and 100 GB of disk.

### Crate layout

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

- `bazel run //PACKAGE:NAME.dev` is the iteration loop.
- `rattle build --unproved` skips all proofs. rattle/README.md warns: "Rattle makes no guarantees for these builds, and even safe code can corrupt memory." The guide says the same of `proved = False` and `--unproved`: "Rattle makes no guarantees for these builds, even for safe code."

### Starting from Rust code: the Rust dialect

rattle/README.md describes a Rust dialect, "similar to how Rust handles editions": "You can start from ordinary Rust without contracts and get memory safety proofs, often without manual proof effort." The guide enables it with `#![dialect(Rust)]` or a `.rs` file; in the dialect, overflows and out-of-bounds indices panic, floats can be NaN, and every type can be dropped. The guide's `normalize(word: &str) -> String` example is proven safe with no contracts. Missing features (procedural macros, build scripts, crates from a registry) still apply.

### Agent Skills

The repository ships `skills/rattle/SKILL.md` and `skills/antt/SKILL.md` (Apache-2.0) in the [Agent Skills](https://agentskills.io/home) format; copy them into your tool's skills folder. The Rattle skill tells the agent: "Never get a pass by weakening a contract, strengthening a `requires`, or adding `proved = False`, `unproved` or `axioms`, unless you were asked to." It also warns to "expect twenty runs or more" for proof work.

## Limits and security

### What is guaranteed

Assuming the trusted base is correct, the threat model guarantees, for any input and any thread schedule:

- no undefined behavior;
- `main`'s contract holds;
- termination, if `main` is total, no thread is starved, and Linux answers the runtime's calls ("A system call may block, so a total program does no IO.").

A verified program can still abort by running out of a resource, such as stack, heap or threads, and the backend's theorem allows a stack overflow at any call. The threat model spells out the consequence: "a program that overflows its stack immediately satisfies any contract, so you still need to run it to know that it makes progress." It makes no claims about time, memory usage or side channels.

### Machine and platform assumptions

- x86-64-v3 and Linux 6.18; no debugger attached; no writes to process memory through `/proc`; file descriptors 0, 1 and 2 open.
- From the README's open questions: "We currently only support x86-64 Linux with no glibc".

### FFI

Each foreign function's contract becomes an axiom. The threat model: "one false axiom voids every guarantee".

### Known holes

The threat model lists, among others:

- stale AnTT caches;
- custom axioms;
- editing files during a build;
- misleading contracts: "`Some LIMIT` in a pattern binds a new variable and matches any `Some`";
- libraries that are not linked.

It also says the frontend "silently miscompiles some programs".

### How it was tested

According to the threat model (in `rattle/docs/`), AI agents attacked and audited "nearly all of this folder". The audit, which "didn't cover AnTT or the machine model", found no miscompilations in the verified backend for programs without foreign code, but dozens of bugs in the front end, foreign code support and contracts, and the threat model adds "you should expect more".

### Open questions

The README lists ten open questions: effects; contract legibility; abort-freedom under stack and heap overflow; liveness and constant time; FFI; kernel development; more targets; scaling verification; incremental adoption (an existing Rust crate graph, and JS, JVM and .NET); and toolchain and package management (currently a Bazel monorepo with no registry).

## When to consider it, and when not

Reasonable reasons to look at Rattle today:

- Research or learning about end-to-end verified compilation, proof-carrying code written with AI agents, or cubical type theory in practice.
- Experiments on small, self-contained Linux x86-64 programs where the specification is short enough to read in full.

Reasons not to use it:

- Any production, deployment or untrusted-input use; the repository says not to.
- Code that needs crates.io, Cargo, procedural macros, build scripts, Windows, macOS, ARM, or glibc.
- Teams that need maintenance or support; the project is "Not maintained and not accepting contributions".

### Rust ecosystem alternatives

These tools work on ordinary Rust code. Descriptions are from their own documentation:

| Tool | Self-description | Notes from its documentation |
| --- | --- | --- |
| [Miri](https://github.com/rust-lang/miri) | "an Undefined Behavior detection tool for Rust" | Tests one of many possible executions and can miss bugs that only occur in another |
| [Kani](https://model-checking.github.io/kani/) | "a bit-precise model checker for Rust" | Harnesses check "all possible values" from `kani::any()`; function contracts are experimental |
| [Prusti](https://github.com/prusti/prusti) | "a prototype verifier for Rust" | Built on the Viper infrastructure |
| [Creusot](https://github.com/creusot-rs/creusot) | "a deductive verifier for Rust" | Translates to Coma and uses Why3 |
| [Verus](https://verus-lang.github.io/verus/guide/) | Verifies Rust code against specifications using solvers | "currently supports a subset of Rust" |

Rattle's own [RELATED_WORK.md](https://github.com/anthropics/rattle/blob/main/rattle/RELATED_WORK.md) is a per-component bibliography of ideas Rattle builds on. It cites the Miri paper in connection with its interpreter and mentions Verus and Creusot only for one `LinkedList` idea. It does not compare Rattle head to head with these tools, so this page does not either; the table below only restates what each project documents.

## Comparison

| Aspect | Rust + tests (and Miri) | Rust + Kani or Verus | Rattle |
| --- | --- | --- | --- |
| Language | Standard Rust | Standard Rust (Verus: a subset with spec syntax) | Rust-like `.rt` language, plus a Rust dialect |
| What is checked | Behavior on tested inputs; Miri detects UB in the executions it runs | Kani checks harnesses over "all possible values" from `kani::any()`; Verus proves specifications "for all possible executions" | Contracts over all inputs and schedules, down to machine code |
| Compiler trusted | rustc and LLVM | rustc and LLVM | Frontend, AnTT kernel and machine model; backends proved |
| Toolchain | Cargo, crates.io | Cargo plus the tool | Bazel monorepo, no registry |
| Platforms | All Rust targets | Per tool | x86-64 Linux without glibc |
| Status per own docs | Standard toolchain | Kani function contracts are experimental; Verus supports a subset of Rust | Research preview, not maintained, known holes |

## Pitfalls

| Pitfall | Why it matters | What to do |
| --- | --- | --- |
| Treating "verified" as "secure" | The trusted base (frontend, kernel, model, specs) is unproven and has known holes | Read the threat model before relying on any result |
| Misleading contracts | A pattern like `Some LIMIT` binds a new variable and matches any `Some`, so the contract says less than it appears to | Review every `requires` and `ensures` as carefully as code |
| False FFI axioms | "one false axiom voids every guarantee" | Keep foreign calls few and their contracts minimal |
| Shipping `--unproved` builds | "even safe code can corrupt memory" | Use them only for local iteration |
| Letting an agent weaken specs | A proof passes trivially if the contract is weakened | Follow the skill's rule and review diffs to `specs/` |
| Stale caches or editing mid-build | Listed as known holes | Rebuild cleanly before trusting a result |
| Quoting benchmarks as settled | Figures are preliminary and some benchmarks are not in the repository | Cite them with their qualifiers |

## Checklist

- [ ] You accept the research preview status and the "do not use for production" warning.
- [ ] Your target is x86-64 Linux with AVX2, without glibc dependencies.
- [ ] You have the memory, disk and build time the guide lists.
- [ ] Your program needs no procedural macros, build scripts or registry crates.
- [ ] You have read the trusted files (specs and contracts) of anything you rely on.
- [ ] Every FFI contract has been reviewed as an axiom.
- [ ] No `--unproved`, custom axioms or `proved = False` in what you report as verified.
- [ ] For production Rust, you have considered tests, Miri, Kani, Prusti, Creusot or Verus instead ([testing and tooling](/docs/programming-langauge/rust/testing-and-tooling), [test-driven development](/docs/software-design/test-driven-development)).

## Related pages

- [Rust overview](/docs/programming-langauge/rust/overview)
- [Ownership and borrowing](/docs/programming-langauge/rust/ownership-and-borrowing)
- [Async Rust with Tokio](/docs/programming-langauge/rust/async-tokio)
- [Testing and tooling](/docs/programming-langauge/rust/testing-and-tooling)
- [Test-driven development](/docs/software-design/test-driven-development)

## References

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
