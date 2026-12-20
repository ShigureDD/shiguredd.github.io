---
sidebar_position: 1
description: Rust overview for working engineers covering the toolchain, editions, Cargo project layout, a language tour, error handling and a comparison with C#, Go and Python.
author: ShigureDD
tags:
  - Rust
  - Cargo
keywords:
  - rust overview
  - rust 1.100
  - rust 2024 edition
  - rustup cargo
  - rust-toolchain.toml
  - cargo workspaces features
  - thiserror anyhow
  - rust vs go vs c#
last_update:
  date: 2026/12/20 GMT+8
  author: ShigureDD
---

# Rust overview

Rust is a statically typed, compiled systems language that gives you memory safety without a garbage collector. The compiler tracks who owns each value and how it is borrowed, so whole classes of bugs (use after free, double free, data races, null dereferences) are rejected at compile time instead of showing up in production. Abstractions such as iterators, generics and closures compile down to the same machine code you would write by hand ("zero-cost abstractions"), and the type system extends the same checks to threads ("fearless concurrency").

The price is a steeper learning curve and longer compile times than Go or C#. This page is the entry point for a small set of notes that share one running example, a tiny order service:

- [Ownership, borrowing and lifetimes](/docs/programming-langauge/rust/ownership-and-borrowing): the model that makes Rust different.
- [Async Rust with Tokio](/docs/programming-langauge/rust/async-tokio): futures, Tokio and an Axum HTTP endpoint.
- [Testing and tooling in Rust](/docs/programming-langauge/rust/testing-and-tooling): tests, clippy, CI and release builds.
- [Rattle](/docs/programming-langauge/rust/rattle): a research language derived from Rust with machine-checked contracts.

Checked against the official docs in December 2026.

## When to use Rust and when not to

| Good fit | Why |
| --- | --- |
| CLIs and developer tools | Single static-ish binary, fast start-up, excellent argument parsing and terminal crates |
| Network services with tight latency or memory budgets | No GC pauses, predictable memory use, Tokio and Axum for async I/O |
| Systems code: drivers, kernels, databases, proxies, runtimes | Low-level control with compile-time safety; used in the Linux kernel and Android |
| WebAssembly | First-class `wasm32` targets and small output |
| Embedded (`no_std`) | Runs without an OS or allocator; strong typing for hardware registers |
| Replacing a hot C or C++ component | C ABI interop lets you rewrite one module at a time |

| Poor fit | Prefer |
| --- | --- |
| Quick scripts, notebooks, data exploration | Python |
| Typical CRUD line-of-business apps where a GC is fine and the team knows .NET or Go | C# or Go: faster to hire for and to iterate on |
| Rapid UI prototyping | TypeScript, C# (MAUI, WPF), Swift or Kotlin |
| A team with no time to learn ownership before a hard deadline | The language you already ship |

Coming from C# or Go: the first weeks feel slow because the compiler rejects code that would "work" in a GC language. That friction is the point; it front-loads bugs you would otherwise debug in production. Expect it to fade after you internalise [ownership and borrowing](/docs/programming-langauge/rust/ownership-and-borrowing).

### Who uses it (publicly documented)

- **Linux kernel**: Rust is supported for kernel code and drivers ([kernel docs](https://docs.kernel.org/rust/index.html)). At the December 2025 Maintainers Summit the consensus was that Rust in the kernel is no longer experimental ([LWN](https://lwn.net/Articles/1049831/)).
- **Android**: Google reports that memory safety vulnerabilities fell below 20% of Android's total for the first time in 2025, with a 1000x lower memory safety vulnerability density in Rust than in its C and C++ code ([Google, November 2025](https://blog.google/security/rust-in-android-move-fast-fix-things/)). Android's build system supports Rust modules natively ([AOSP docs](https://source.android.com/docs/setup/build/rust/building-rust-modules/overview)).
- **Windows**: Microsoft publishes crates for writing Windows drivers in Rust ([windows-drivers-rs](https://github.com/microsoft/windows-drivers-rs)) and documents Rust development on Windows ([Microsoft Learn](https://learn.microsoft.com/en-us/windows/dev-environment/rust/overview)).

## Toolchain

### rustup, channels and the release train

Install Rust with [rustup](https://rustup.rs/), which manages compilers, components and targets. On Windows the default toolchain uses the MSVC ABI and needs the Visual Studio C++ build tools ([rustup on Windows](https://rust-lang.github.io/rustup/installation/windows-msvc.html)).

```bash
rustup update stable          # or install from https://rustup.rs
rustc --version
cargo --version
rustup component add clippy rustfmt
rustup target add wasm32-unknown-unknown
```

| Channel | What it is | Use it for |
| --- | --- | --- |
| stable | A new release every six weeks | Everything in production |
| beta | The next stable, six weeks ahead | Testing your crate against the upcoming release in CI |
| nightly | Built every night, allows unstable `#![feature(...)]` | Tools that require it (Miri, `cargo fuzz`), experiments |

As of December 2026 the latest stable is **Rust 1.100.1** (1.100.0 shipped on 12 November 2026; 1.100.1 on 27 November). 1.101 is on the beta channel. The Rust project only ships bug fixes and security updates for the latest stable, so plan to upgrade every six weeks or at least on a fixed cadence ([Cargo book: Rust version](https://doc.rust-lang.org/cargo/reference/rust-version.html)).

Highlights of 1.100 worth knowing ([announcement](https://blog.rust-lang.org/2026/11/12/Rust-1.100.0/)):

- The never type `!` can be named anywhere (for example `Result<T, !>`), and `Infallible` is now an alias for it.
- The core of the allocator API (`Allocator`, `Box::new_in`, `Vec::new_in`) is stable.
- `core::mem::DropGuard` runs a closure on every exit path (see [Drop and RAII](/docs/programming-langauge/rust/ownership-and-borrowing#drop-and-raii)).
- Cargo warns about unused dependencies and supports dependency cooldowns (`global-min-publish-age` under `[registry]` in `.cargo/config.toml`).

### Editions

Editions let Rust make opt-in breaking changes without splitting the ecosystem. Each crate picks an edition in `Cargo.toml`; crates on different editions link together freely, and `cargo fix --edition` automates most migrations.

| Edition | Shipped in | Notes |
| --- | --- | --- |
| 2015 | 1.0 | Original |
| 2018 | 1.31 | Module path changes, `async` keyword reserved |
| 2021 | 1.56 | Disjoint closure captures, feature resolver v2 |
| 2024 | 1.85 (February 2025) | Current edition: RPIT lifetime capture rules, `let` chains, `unsafe extern`, Rust-version aware resolver (v3), `gen` keyword reserved |

Rust 2024 is still the newest edition in December 2026; no later edition has been released. Use `edition = "2024"` for new code.

### Pinning the toolchain

Commit a `rust-toolchain.toml` so every developer and CI job uses the same compiler ([rustup overrides](https://rust-lang.github.io/rustup/overrides.html)):

```toml
# rust-toolchain.toml
[toolchain]
channel = "1.100.1"
components = ["clippy", "rustfmt"]
profile = "minimal"
```

Separately, `rust-version` in `Cargo.toml` declares your minimum supported Rust version (MSRV). Cargo refuses to build on an older compiler, and with resolver v3 (the edition 2024 default) it prefers dependency versions compatible with that MSRV. A common library policy is "latest stable minus two" (N-2); applications can simply track the pinned toolchain.

### Cargo, crates.io and docs.rs

- **Cargo** builds, tests, documents and publishes. You rarely call `rustc` directly.
- **crates.io** is the public package registry (the NuGet, npm or PyPI equivalent). A package there is a "crate".
- **[docs.rs](https://docs.rs/)** builds and hosts API docs for every published crate. Check it before adding a dependency.

```bash
cargo new orders            # binary crate (src/main.rs)
cargo new --lib orders-core # library crate (src/lib.rs)
cargo add serde --features derive
cargo add thiserror anyhow
cargo build                 # debug build in target/debug
cargo build --release       # optimised build in target/release
cargo run -- --port 8080    # arguments after -- go to your program
cargo check                 # type and borrow check only, much faster than build
cargo doc --open
```

### From source to binary

```mermaid
flowchart LR
    A["Cargo.toml and src/*.rs"] --> B["cargo: resolve deps, Cargo.lock"]
    B --> C["rustc: parse, expand macros"]
    C --> D["HIR: type check, traits"]
    D --> E["MIR: borrow check, optimise"]
    E --> F["LLVM IR"]
    F --> G["LLVM: optimise, codegen"]
    G --> H["Linker"]
    H --> I["Native binary or library"]
```

Borrow checking runs on MIR, a simplified control-flow representation of your code ([rustc dev guide](https://rustc-dev-guide.rust-lang.org/overview.html)). Release builds spend most of their time in LLVM; `cargo check` stops before code generation, which is why it is the fastest feedback loop.

## Project layout

### Packages, crates and modules

- A **package** is a directory with a `Cargo.toml`.
- A **crate** is a compilation unit: a library (`src/lib.rs`) or a binary (`src/main.rs`, or each file in `src/bin/`). A package has at most one library crate and any number of binaries.
- A **module** is a namespace inside a crate. Items are private by default.

A layout that scales for a service:

```text
orders/
  Cargo.toml
  Cargo.lock
  rust-toolchain.toml
  src/
    main.rs          # thin: parse config, build dependencies, start the server
    lib.rs           # crate root: declares modules, re-exports the public API
    domain.rs        # mod domain; (or domain/mod.rs, the older style)
    domain/
      money.rs
      order.rs
    storage.rs
  tests/             # integration tests, compiled as separate crates
    place_order.rs
  benches/
  examples/
```

```rust
// src/lib.rs
pub mod domain;          // public module, loaded from src/domain.rs
mod storage;             // private to this crate

pub use domain::order::{Order, OrderId}; // flatten the public API
```

```rust
// src/domain.rs
pub mod money;
pub mod order;
```

| Visibility | Visible to |
| --- | --- |
| (none) | The current module and its children |
| `pub(super)` | The parent module |
| `pub(crate)` | The whole crate, but not other crates |
| `pub` | Anyone who can reach the module |

Keep `main.rs` thin and put logic in `lib.rs`: integration tests, benchmarks and examples can only use the library crate. See [Testing and tooling](/docs/programming-langauge/rust/testing-and-tooling).

### Workspaces

A workspace builds several packages with one `Cargo.lock` and one `target/` directory ([Cargo workspaces](https://doc.rust-lang.org/cargo/reference/workspaces.html)):

```toml
# Cargo.toml at the repository root (a "virtual" workspace, no [package])
[workspace]
members = ["crates/*"]
resolver = "3"           # a virtual workspace has no edition, so set it explicitly

[workspace.package]
edition = "2024"
rust-version = "1.85"
license = "MIT"

[workspace.dependencies]
serde = { version = "1", features = ["derive"] }
thiserror = "2"
anyhow = "1"
```

```toml
# crates/orders-core/Cargo.toml
[package]
name = "orders-core"
version = "0.1.0"
edition.workspace = true
rust-version.workspace = true

[dependencies]
serde.workspace = true
thiserror.workspace = true
```

### Features

Features are named compile-time switches ([Cargo features](https://doc.rust-lang.org/cargo/reference/features.html)). Cargo unifies them across the dependency graph, so features must be **additive**: enabling one must never remove an API or break another.

```toml
[features]
default = []
postgres = ["dep:sqlx"]

[dependencies]
sqlx = { version = "0.9", optional = true, default-features = false, features = ["postgres", "runtime-tokio"] }
```

```rust
#[cfg(feature = "postgres")]
pub mod postgres_repo;
```

### Cargo.lock policy

`cargo new` tracks `Cargo.lock` in version control by default, for both binaries and libraries. The [Cargo FAQ](https://doc.rust-lang.org/cargo/faq.html) frames it as "depends on the needs of your package": a committed lockfile gives reproducible builds, `git bisect` and stable CI, but it does not affect people who depend on your library (only `Cargo.toml` does). Practical rule:

- Applications and services: always commit it and build with `--locked` in CI.
- Libraries: commit it too, and add a scheduled CI job that runs `cargo update` and tests against the latest compatible dependencies.

## Language tour

The snippets below form the domain layer of the order service. They are illustrative and assume `serde` and `thiserror` as dependencies.

### Structs and newtypes

```rust
use std::fmt;

/// Money in the smallest currency unit (cents). A newtype stops you
/// passing a quantity where a price is expected.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default)]
pub struct Money(u64);

impl Money {
    pub const ZERO: Money = Money(0);

    pub fn from_cents(cents: u64) -> Self {
        Money(cents)
    }

    pub fn cents(self) -> u64 {
        self.0
    }

    pub fn checked_add(self, other: Money) -> Option<Money> {
        self.0.checked_add(other.0).map(Money)
    }

    pub fn checked_mul(self, quantity: u32) -> Option<Money> {
        self.0.checked_mul(u64::from(quantity)).map(Money)
    }
}

impl fmt::Display for Money {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}.{:02}", self.0 / 100, self.0 % 100)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct OrderId(pub u64);

impl fmt::Display for OrderId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "ORD-{}", self.0)
    }
}

#[derive(Debug, Clone)]
pub struct OrderLine {
    pub sku: String,
    pub quantity: u32,
    pub unit_price: Money,
}
```

There are no classes and no inheritance. Behaviour lives in `impl` blocks and traits; `#[derive]` generates common trait implementations.

### Enums and pattern matching

Rust enums are sum types (discriminated unions): each variant can carry its own data.

```rust
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OrderStatus {
    Pending,
    Paid,
    Shipped { tracking: String },
    Cancelled { reason: String },
}

#[derive(Debug, Clone)]
pub struct Order {
    pub id: OrderId,
    pub lines: Vec<OrderLine>,
    pub status: OrderStatus,
}

pub fn describe(status: &OrderStatus) -> String {
    match status {
        OrderStatus::Pending => "waiting for payment".to_string(),
        OrderStatus::Paid => "paid".to_string(),
        OrderStatus::Shipped { tracking } => format!("shipped, tracking {tracking}"),
        OrderStatus::Cancelled { reason } if reason.is_empty() => "cancelled".to_string(),
        OrderStatus::Cancelled { reason } => format!("cancelled: {reason}"),
    }
}
```

`match` is exhaustive: add a variant and every `match` that does not handle it stops compiling. Avoid a catch-all `_ =>` arm on your own enums so you keep that safety net.

### Option, Result and the ? operator

There is no `null` and there are no exceptions for expected failures. Absence is `Option<T>` (`Some(value)` or `None`) and failure is `Result<T, E>` (`Ok(value)` or `Err(error)`). The `?` operator returns early with the error (or `None`), converting the error type with `From` if needed.

```rust
impl Order {
    /// None if the total overflows u64.
    pub fn total(&self) -> Option<Money> {
        self.lines.iter().try_fold(Money::ZERO, |acc, line| {
            let line_total = line.unit_price.checked_mul(line.quantity)?;
            acc.checked_add(line_total)
        })
    }
}

#[derive(Debug, thiserror::Error)]
pub enum OrderError {
    #[error("order {0} not found")]
    NotFound(OrderId),
    #[error("order has no lines")]
    Empty,
    #[error("order line has zero quantity")]
    ZeroQuantity,
    #[error("order total overflowed")]
    Overflow,
    #[error("storage failure")]
    Storage(#[from] std::io::Error),
}

pub fn validate(order: &Order) -> Result<Money, OrderError> {
    if order.lines.is_empty() {
        return Err(OrderError::Empty);
    }
    order.total().ok_or(OrderError::Overflow)
}
```

### Traits, generics and trait objects

A trait is an interface. The repository port of the order service:

```rust
use std::collections::HashMap;

pub trait OrderRepository {
    fn find(&self, id: OrderId) -> Result<Option<Order>, OrderError>;
    fn save(&mut self, order: Order) -> Result<(), OrderError>;
}

#[derive(Default)]
pub struct InMemoryOrders {
    orders: HashMap<OrderId, Order>,
}

impl OrderRepository for InMemoryOrders {
    fn find(&self, id: OrderId) -> Result<Option<Order>, OrderError> {
        Ok(self.orders.get(&id).cloned())
    }

    fn save(&mut self, order: Order) -> Result<(), OrderError> {
        self.orders.insert(order.id, order);
        Ok(())
    }
}

/// Generic: monomorphised per repository type (static dispatch, inlinable).
pub fn place_order<R: OrderRepository>(repo: &mut R, order: Order) -> Result<Money, OrderError> {
    let total = validate(&order)?;
    repo.save(order)?;
    Ok(total)
}

/// Trait object: one compiled function, chosen at run time (dynamic dispatch).
pub fn make_repository() -> Box<dyn OrderRepository> {
    Box::new(InMemoryOrders::default())
}
```

| Use | When |
| --- | --- |
| Generics (`impl Trait` or `T: Trait`) | The default. Zero overhead; the concrete type is known at compile time |
| Trait objects (`Box<dyn Trait>`, `&dyn Trait`) | Heterogeneous collections, plugin-style wiring chosen at run time, or to cut compile time and binary size |

Not every trait can be used as `dyn Trait` (it must be "dyn compatible", formerly "object safe"); traits with generic methods or `async fn` are the usual surprises. The async version of this trait is covered in [Async Rust with Tokio](/docs/programming-langauge/rust/async-tokio).

Coming from C#: traits are closer to interfaces with default methods plus extension methods, and you can implement your trait for types you do not own (`impl OrderRepository for MyType`). Coming from Go: implementation is explicit (`impl Trait for Type`), not structural.

### Iterators and closures

Iterator chains are lazy and compile to tight loops.

```rust
pub fn bulk_skus(order: &Order) -> Vec<&str> {
    order
        .lines
        .iter()
        .filter(|line| line.quantity >= 10)
        .map(|line| line.sku.as_str())
        .collect()
}

pub fn revenue_by_sku(orders: &[Order]) -> HashMap<String, u64> {
    let mut totals = HashMap::new();
    for line in orders.iter().flat_map(|o| o.lines.iter()) {
        *totals.entry(line.sku.clone()).or_insert(0) += line.unit_price.cents() * u64::from(line.quantity);
    }
    totals
}
```

Closures capture variables by reference, by mutable reference or by value (`move`), and implement `Fn`, `FnMut` or `FnOnce` accordingly. Capture rules follow the [ownership model](/docs/programming-langauge/rust/ownership-and-borrowing).

### Macros, briefly

Names ending in `!` are macros: `println!`, `format!`, `vec!`, `assert_eq!`. They expand at compile time and can take variable arguments. `#[derive(...)]` and attributes such as `#[tokio::main]` are procedural macros provided by crates. Write your own `macro_rules!` only when a function or generic cannot express the pattern; macros are harder to read and to debug.

```rust
macro_rules! money {
    ($cents:expr) => {
        Money::from_cents($cents)
    };
}

fn example() {
    let price = money!(1_999); // 19.99
    println!("{price}");
}
```

## Error handling

| Code | Crate | Why |
| --- | --- | --- |
| Libraries and domain layers | [`thiserror`](https://docs.rs/thiserror/latest/thiserror/) (2.0.21 in December 2026) | Callers can `match` on a typed enum; `#[from]` gives you `?` conversions; no extra public dependency in your API |
| Binaries, CLIs, top-level handlers | [`anyhow`](https://docs.rs/anyhow/latest/anyhow/) (1.0.105 in December 2026) | One `anyhow::Result<T>` type, `.context(...)` to add meaning, backtraces |

```rust
// src/main.rs (application code): illustrative, assumes Order derives serde::Deserialize
use anyhow::{Context, Result};
use orders::{InMemoryOrders, place_order};

fn main() -> Result<()> {
    let raw = std::fs::read_to_string("order.json").context("reading order.json")?;
    let order = serde_json::from_str(&raw).context("parsing order.json")?;

    let mut repo = InMemoryOrders::default();
    let total = place_order(&mut repo, order).context("placing order")?;
    println!("order placed, total {total}");
    Ok(())
}
```

Rules that hold up in production:

- Return `Result` for anything that can fail for reasons outside your control (I/O, input, network). Reserve `panic!`, `unwrap()` and `expect()` for broken invariants, tests and start-up code that cannot continue.
- Never let a panic cross a boundary you do not control: an FFI call, a thread that holds a lock (it poisons the `Mutex`), or a request handler. Convert to an error at the boundary.
- Prefer `expect("why this cannot fail")` over `unwrap()` when a panic is genuinely impossible, so the message explains the invariant.
- Do not use `anyhow::Error` in a library's public API; callers lose the ability to match on failure cases.

## Comparison with C#, Go and Python

| Topic | Rust | C# (.NET) | Go | Python |
| --- | --- | --- | --- | --- |
| Memory model | Ownership and borrowing checked at compile time, deterministic `Drop`, no GC | Tracing GC, `IDisposable` for resources | Tracing GC, `defer` for resources | Reference counting plus cycle GC |
| Null | None: `Option<T>` | Nullable reference types (warnings) | `nil` pointers, maps, interfaces | `None`, checked at run time |
| Concurrency | Threads plus `Send`/`Sync` checks; async with a runtime such as Tokio | `async`/`await` on the thread pool | Goroutines and channels | GIL by default (free-threaded builds exist), `asyncio` |
| Data races | Compile-time error in safe code | Possible | Possible (`-race` detects at run time) | Possible with threads |
| Errors | `Result<T, E>` and `?`; panics for bugs | Exceptions | Returned `error` values | Exceptions |
| Generics | Monomorphised, trait bounds | Reified generics | Generics with constraints (since 1.18) | Type hints only |
| Package manager | Cargo and crates.io | NuGet | Go modules | pip, uv, PyPI |
| Build output | Native binary per target, static by default for Rust code | IL plus runtime, or Native AOT | Native static binary | Interpreted source or bytecode |
| Compile speed | Slow for large crates | Fast | Very fast | No compile step |

For the C# side see the [C# overview](/docs/programming-langauge/c-sharp/overview); for Go see the [Go overview](/docs/programming-langauge/go/overview).

## Common pitfalls

| Pitfall | Symptom | Fix |
| --- | --- | --- |
| Fighting the borrow checker with lifetimes everywhere | Structs full of `'a` parameters, errors that spread through the codebase | Own the data (`String`, `Vec<T>`) in long-lived structs; borrow in function parameters. See [ownership](/docs/programming-langauge/rust/ownership-and-borrowing) |
| `.clone()` and `unwrap()` sprinkled to "make it compile" | Hidden allocations; panics in production | Restructure ownership; return `Result` and use `?` |
| Building with `cargo build` (debug) and benchmarking it | Code looks far slower than expected (debug builds skip optimisation) | Measure `--release` builds only |
| One giant crate | Slow incremental builds | Split into a workspace of focused crates |
| Non-additive features (`no-std` style switches that remove APIs) | Dependency graph breaks when two crates enable different features | Make features additive; use `dep:` for optional dependencies |
| `anyhow::Error` in a library API | Callers cannot handle specific failures | `thiserror` enum in libraries, `anyhow` at the top |
| Catch-all `_ =>` arms on your own enums | New variants silently fall into the default branch | Match every variant explicitly |
| Unpinned toolchain | "Works on my machine" lint and MSRV differences | Commit `rust-toolchain.toml`; set `rust-version` |
| Ignoring `cargo clippy` | Non-idiomatic code, missed bugs | Run clippy with `-D warnings` in CI |

## Checklist

- [ ] Toolchain pinned in `rust-toolchain.toml`; `edition = "2024"` and `rust-version` set in `Cargo.toml`.
- [ ] `Cargo.lock` committed; CI builds with `--locked`.
- [ ] Logic in `lib.rs`, thin `main.rs`; modules private by default, public API re-exported deliberately.
- [ ] Workspace with shared `[workspace.dependencies]` once you have more than one crate.
- [ ] Features are additive; optional dependencies use `dep:`.
- [ ] Domain types use newtypes (`Money`, `OrderId`) instead of bare integers and strings.
- [ ] `thiserror` in libraries, `anyhow` in binaries; no panics across boundaries.
- [ ] `cargo fmt`, `cargo clippy -- -D warnings` and `cargo test` run in CI ([Testing and tooling](/docs/programming-langauge/rust/testing-and-tooling)).
- [ ] The team has read [Ownership, borrowing and lifetimes](/docs/programming-langauge/rust/ownership-and-borrowing) before the first code review.

## References

- [The Rust Programming Language (the Book)](https://doc.rust-lang.org/book/)
- [Announcing Rust 1.100.0](https://blog.rust-lang.org/2026/11/12/Rust-1.100.0/)
- [Rust release announcements](https://blog.rust-lang.org/releases/)
- [Announcing Rust 1.85.0 and Rust 2024](https://blog.rust-lang.org/2025/02/20/Rust-1.85.0/)
- [The Rust Edition Guide: Rust 2024](https://doc.rust-lang.org/edition-guide/rust-2024/index.html)
- [rustup: channels](https://rust-lang.github.io/rustup/concepts/channels.html)
- [rustup: overrides and rust-toolchain.toml](https://rust-lang.github.io/rustup/overrides.html)
- [The Cargo Book: Rust version (MSRV)](https://doc.rust-lang.org/cargo/reference/rust-version.html)
- [The Cargo Book: workspaces](https://doc.rust-lang.org/cargo/reference/workspaces.html)
- [The Cargo Book: features](https://doc.rust-lang.org/cargo/reference/features.html)
- [The Cargo Book: FAQ (Cargo.lock)](https://doc.rust-lang.org/cargo/faq.html)
- [The Book: packages, crates and modules](https://doc.rust-lang.org/book/ch07-00-managing-growing-projects-with-packages-crates-and-modules.html)
- [The Book: error handling](https://doc.rust-lang.org/book/ch09-00-error-handling.html)
- [The Book: trait objects](https://doc.rust-lang.org/book/ch18-02-trait-objects.html)
- [Rust compiler development guide: overview](https://rustc-dev-guide.rust-lang.org/overview.html)
- [Rust API Guidelines](https://rust-lang.github.io/api-guidelines/)
- [thiserror on docs.rs](https://docs.rs/thiserror/latest/thiserror/)
- [anyhow on docs.rs](https://docs.rs/anyhow/latest/anyhow/)
- [Linux kernel documentation: Rust](https://docs.kernel.org/rust/index.html)
- [LWN: The (successful) end of the kernel Rust experiment](https://lwn.net/Articles/1049831/)
- [Google: Rust in Android, move fast and fix things](https://blog.google/security/rust-in-android-move-fast-fix-things/)
- [microsoft/windows-drivers-rs](https://github.com/microsoft/windows-drivers-rs)
