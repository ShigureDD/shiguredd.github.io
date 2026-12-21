---
sidebar_position: 4
description: Testing and tooling for production Rust, covering unit, integration, doc and async tests, fakes and mockall, proptest, insta, benchmarks, fuzzing, Miri, coverage, nextest, rustfmt, Clippy lints, cargo-deny, release profiles, small Docker images and a GitHub Actions pipeline.
author: ShigureDD
tags:
  - Rust
  - Testing
  - Tooling
  - CI
keywords:
  - cargo test
  - rust unit tests
  - rust integration tests
  - rust doc tests
  - tokio test
  - mockall
  - proptest
  - insta snapshot
  - criterion benchmark
  - cargo fuzz
  - miri
  - cargo-llvm-cov
  - cargo-nextest
  - clippy lints
  - cargo-deny
  - rust docker distroless
  - github actions rust
last_update:
  date: 2026/12/20 GMT+8
  author: ShigureDD
---

# Testing and tooling in Rust

Rust ships with a test runner, a formatter, a linter, a documentation generator and a package manager in one toolchain. That removes most of the "which framework?" debates you see in other ecosystems: `cargo test` works in every project, and the rest of the tools on this page add depth where the defaults stop.

This page continues the order service from [Async Rust with Tokio](/docs/programming-langauge/rust/async-tokio): an `Order`, a `Money` newtype, an `OrderRepository` trait and an Axum HTTP endpoint. Like the async page, it uses a simplified model, `Order { id, customer, total }` and `Money(pub i64)` in cents, which is separate from the richer `Order` and `Money` types on the overview page. For the language basics see the [Rust overview](/docs/programming-langauge/rust/overview) and [Ownership, borrowing and lifetimes](/docs/programming-langauge/rust/ownership-and-borrowing). For the test-first workflow itself see [Test-driven development](/docs/software-design/test-driven-development).

Checked against the official docs and crates.io in December 2026:

| Item | Version used on this page |
| --- | --- |
| Rust | 1.100 stable, edition 2024 |
| `tokio` | 1.54 (MSRV 1.85) |
| `mockall` | 0.15 |
| `proptest` | 1.12 |
| `insta` | 1.49 |
| `criterion` / `divan` | 0.8 / 0.1 |
| `cargo-nextest` | 0.9 |
| `cargo-deny` / `cargo-audit` | 0.22 / 0.23 |
| `cargo-llvm-cov` | 0.9 |
| `cargo-semver-checks` | 0.52 |

The samples target edition 2024 but were not compiled for this page. Longer samples are labelled illustrative.

## What Rust gives you out of the box

| Need | Built-in tool | Add-on when the built-in is not enough |
| --- | --- | --- |
| Run tests | `cargo test` | `cargo-nextest` (faster, process per test, retries) |
| Format | `rustfmt` (`cargo fmt`) | none needed |
| Lint | `clippy` (`cargo clippy`) | `[lints]` table to share settings |
| Docs | `rustdoc` (`cargo doc`) | doc tests run as tests |
| Editor support | `rust-analyzer` | none needed |
| Dependency policy | none | `cargo-deny`, `cargo-audit` |
| Coverage | none (stable) | `cargo-llvm-cov` |
| Undefined behaviour checks | none (stable) | Miri (nightly) |

:::note Coming from C# or Go
`cargo test` plays the role of `dotnet test` or `go test`, but there is no separate test project: unit tests live in the same file as the code, behind `#[cfg(test)]`. Integration tests in `tests/` are closer to a separate xUnit project, because they only see the public API. Clippy is roughly Roslyn analyzers plus `go vet` and `staticcheck`, shipped with the compiler.
:::

## When to use which kind of test

| Kind | Where it lives | Sees | Use it for | Avoid it for |
| --- | --- | --- | --- | --- |
| Unit test | `#[cfg(test)] mod tests` in the same file | private items | pure logic, edge cases, error paths | wiring many modules together |
| Integration test | `tests/*.rs` | public API only | HTTP routes, the crate as a user sees it | private helpers |
| Doc test | `///` comments | public API only | examples that must stay correct | exhaustive edge cases |
| Async test | `#[tokio::test]` | as above | code that awaits | CPU-only logic |
| Property test | `proptest!` | as above | invariants over many inputs | exact expected outputs |
| Snapshot test | `insta` | as above | large outputs such as JSON shapes | tiny values (use `assert_eq!`) |
| Benchmark | `benches/` | public API | performance regressions | correctness |
| Fuzz target | `fuzz/` (nightly) | public API | parsers, untrusted input | business rules |

```mermaid
flowchart TB
    subgraph SRC["src/ (one crate)"]
        LIB["lib.rs and modules"]
        UNIT["cfg(test) mod tests"]
        DOCT["/// doc tests"]
    end
    INTEG["tests/*.rs integration tests"]
    BENCH["benches/*.rs"]
    FUZZ["fuzz/ targets (nightly)"]
    UNIT -->|"private access"| LIB
    DOCT -->|"public API"| LIB
    INTEG -->|"public API"| LIB
    BENCH -->|"public API"| LIB
    FUZZ -->|"public API"| LIB
```

## Project layout for testable code

Integration tests, benchmarks and fuzz targets can only reach a **library** crate. Move the domain types, the repository and `router()` from the async page into `src/lib.rs`, and keep `src/main.rs` as a thin wrapper that sets up tracing, binds the listener and calls `axum::serve`.

```text
order-service/
├── Cargo.toml
├── deny.toml
├── src/
│   ├── lib.rs        # pub mod money; pub mod pricing; Order, OrderRepository, router()
│   ├── money.rs
│   ├── pricing.rs
│   └── main.rs       # thin: tracing, TcpListener, axum::serve
├── tests/
│   ├── common/mod.rs # shared helpers, not a test binary
│   └── orders_api.rs
└── benches/
    └── money.rs
```

The package is called `order-service`, so tests import it as `order_service`.

## Unit tests and doc tests

Here `Money` gains two methods. `split` divides an amount into near-equal shares without losing a cent, which is exactly the kind of logic that needs tests.

````rust title="src/money.rs"
use serde::{Deserialize, Serialize};

/// Money in minor units (cents), never floating point.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct Money(pub i64);

impl Money {
    /// Adds two amounts, returning `None` on overflow.
    pub fn checked_add(self, other: Money) -> Option<Money> {
        self.0.checked_add(other.0).map(Money)
    }

    /// Splits the amount into `parts` shares that differ by at most one cent.
    /// The first shares receive the remainder.
    ///
    /// ```
    /// use order_service::money::Money;
    ///
    /// let shares = Money(1000).split(3);
    /// assert_eq!(shares, vec![Money(334), Money(333), Money(333)]);
    /// ```
    ///
    /// # Panics
    ///
    /// Panics if `parts` is zero.
    pub fn split(self, parts: u32) -> Vec<Money> {
        assert!(parts > 0, "parts must be greater than zero");
        let n = i64::from(parts);
        let base = self.0.div_euclid(n);
        let remainder = self.0.rem_euclid(n);
        (0..n).map(|i| Money(base + i64::from(i < remainder))).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn split_keeps_every_cent() {
        let shares = Money(1001).split(4);
        assert_eq!(shares.iter().map(|m| m.0).sum::<i64>(), 1001);
    }

    #[test]
    #[should_panic(expected = "parts must be greater than zero")]
    fn split_into_zero_parts_panics() {
        Money(100).split(0);
    }

    // Returning Result lets you use `?` instead of unwrap().
    #[test]
    fn checked_add_sums_small_amounts() -> Result<(), String> {
        let total = Money(250).checked_add(Money(750)).ok_or("overflow")?;
        assert_eq!(total, Money(1000));
        Ok(())
    }

    #[test]
    fn checked_add_detects_overflow() {
        assert_eq!(Money(i64::MAX).checked_add(Money(1)), None);
    }

    #[test]
    #[ignore = "slow: run with cargo test -- --ignored"]
    fn split_large_counts() {
        assert_eq!(Money(1).split(1_000_000).len(), 1_000_000);
    }
}
````

Points worth knowing:

- `#[cfg(test)]` means the module is compiled only for `cargo test`, so test helpers never reach the release binary.
- `use super::*;` gives the tests access to private items in the parent module. Rust does not force you to make things public just to test them.
- `#[should_panic(expected = "...")]` checks that the panic message **contains** the given text. Always pass `expected`, otherwise any panic passes.
- A test that returns `Result` fails when it returns `Err`. You cannot combine this with `#[should_panic]`.
- The fenced block in the `///` comment is a doc test. `cargo test` compiles and runs it as a separate small crate, so it must import the item through the public path.

Useful commands:

```bash
cargo test                          # unit, integration and doc tests
cargo test split                    # only tests whose name contains "split"
cargo test --lib                    # only unit tests in the library
cargo test --doc                    # only doc tests
cargo test -- --ignored             # run the #[ignore] tests
cargo test -- --nocapture           # show println! output from passing tests
cargo test -- --test-threads=1      # run serially (tests share global state)
```

Arguments before `--` go to Cargo; arguments after it go to the test binary.

## Integration tests for the HTTP layer

Each file in `tests/` is compiled as its own crate that depends on your library. Axum routers implement Tower's `Service`, so you can call them in memory with `oneshot`, without binding a port.

```toml title="Cargo.toml (dev-dependencies)"
[dev-dependencies]
http-body-util = "0.1"
serde_json = "1"
tokio = { version = "1", features = ["macros", "rt-multi-thread", "test-util"] }
tower = { version = "0.5", features = ["util"] }
```

```rust title="tests/orders_api.rs (illustrative)"
use std::sync::Arc;

use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use http_body_util::BodyExt; // for .collect()
use order_service::{InMemoryRepo, router};
use tower::ServiceExt; // for .oneshot()

#[tokio::test]
async fn create_then_fetch_order() {
    let app = router(Arc::new(InMemoryRepo::default()));

    let created = app
        .clone()
        .oneshot(
            Request::post("/orders")
                .header("content-type", "application/json")
                .body(Body::from(r#"{"customer":"contoso","total":4200}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(created.status(), StatusCode::CREATED);

    let fetched = app
        .oneshot(Request::get("/orders/1").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(fetched.status(), StatusCode::OK);

    let bytes = fetched.into_body().collect().await.unwrap().to_bytes();
    let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(json["customer"], "contoso");
    assert_eq!(json["total"], 4200);
}

#[tokio::test]
async fn rejects_non_positive_total() {
    let app = router(Arc::new(InMemoryRepo::default()));
    let response = app
        .oneshot(
            Request::post("/orders")
                .header("content-type", "application/json")
                .body(Body::from(r#"{"customer":"contoso","total":0}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
}
```

Shared setup goes in `tests/common/mod.rs` and is pulled in with `mod common;` at the top of each test file. Cargo does not treat files in subdirectories of `tests/` as separate test binaries, so `common` does not show up as an empty test suite.

`unwrap()` is acceptable in tests: a panic is exactly how a test reports failure. The lint section below shows how to allow it in tests while warning on it elsewhere.

## Async tests with `#[tokio::test]`

`#[tokio::test]` builds a fresh runtime for every test, so tests cannot leak tasks into each other. By default the runtime is current-thread; ask for more threads when the code under test relies on parallelism.

```rust
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn handles_parallel_inserts() {
    // ...
}
```

Tests that involve timeouts or retries should not really sleep. With the `test-util` feature, `start_paused = true` starts the test with Tokio's clock paused; when every task is waiting on a timer, Tokio jumps the clock forward instantly. The `with_retry` helper from the async page sleeps 100 ms and then 200 ms between attempts, yet this test finishes in microseconds:

```rust title="src/retry.rs (tests)"
#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicU32, Ordering};

    use tokio::time::{Duration, Instant};

    use super::with_retry;

    #[tokio::test(start_paused = true)]
    async fn retries_until_success() {
        let calls = AtomicU32::new(0);
        let started = Instant::now();

        let result: Result<u32, &str> = with_retry(3, async || {
            let n = calls.fetch_add(1, Ordering::SeqCst) + 1;
            if n < 3 { Err("transient") } else { Ok(n) }
        })
        .await;

        assert_eq!(result, Ok(3));
        assert_eq!(calls.load(Ordering::SeqCst), 3);
        // 100 ms + 200 ms of virtual backoff, no real waiting.
        assert!(started.elapsed() >= Duration::from_millis(300));
    }
}
```

`tokio::time::pause()` and `advance()` give finer control when you need to assert on what happens halfway through a delay. Paused time works only with the current-thread runtime.

## Test doubles: fakes first, mocks when interactions matter

Because `router()` is generic over `OrderRepository`, any type that implements the trait can stand in for the real database. A **fake** is a small working implementation; a **mock** records calls and checks expectations.

| | Fake (hand-written) | Mock (`mockall`) |
| --- | --- | --- |
| What it checks | outcomes (state, responses) | interactions (which calls, how often, with what) |
| Effort | a few lines per trait | generated by a macro |
| Survives refactoring | well | breaks when call patterns change |
| Good for | repositories, clocks, queues | external gateways where the call itself is the behaviour |

A fake that simulates an outage checks the error path of the HTTP layer:

```rust title="tests/orders_api.rs (continued)"
use order_service::{NewOrder, Order, OrderId, OrderRepository, RepoError};

struct FailingRepo;

impl OrderRepository for FailingRepo {
    async fn get(&self, _id: OrderId) -> Result<Option<Order>, RepoError> {
        Err(RepoError::Unavailable)
    }

    async fn insert(&self, _new: NewOrder) -> Result<Order, RepoError> {
        Err(RepoError::Unavailable)
    }
}

#[tokio::test]
async fn storage_outage_returns_500_without_leaking_details() {
    let app = router(Arc::new(FailingRepo));
    let response = app
        .oneshot(Request::get("/orders/1").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::INTERNAL_SERVER_ERROR);

    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(json["error"], "internal error");
}
```

When the interaction is what you want to verify, `mockall` generates a mock from the trait. `#[automock]` creates a `MockPriceList` type with an `expect_price()` method:

```rust title="src/pricing.rs"
use crate::money::Money;

#[cfg_attr(test, mockall::automock)]
pub trait PriceList {
    fn price(&self, sku: &str) -> Option<Money>;
}

/// Totals quantity times unit price. Returns `None` for an unknown SKU or on overflow.
pub fn quote(prices: &dyn PriceList, lines: &[(&str, u32)]) -> Option<Money> {
    lines.iter().try_fold(Money(0), |total, (sku, qty)| {
        let unit = prices.price(sku)?;
        let line = unit.0.checked_mul(i64::from(*qty))?;
        total.checked_add(Money(line))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quote_multiplies_unit_price_by_quantity() {
        let mut prices = MockPriceList::new();
        prices
            .expect_price()
            .withf(|sku: &str| sku == "SKU-1")
            .times(1)
            .return_const(Some(Money(250)));

        assert_eq!(quote(&prices, &[("SKU-1", 4)]), Some(Money(1000)));
    }

    #[test]
    fn unknown_sku_gives_none() {
        let mut prices = MockPriceList::new();
        prices.expect_price().return_const(None);
        assert_eq!(quote(&prices, &[("SKU-404", 1)]), None);
    }
}
```

Add `mockall = "0.15"` under `[dev-dependencies]`. Notes:

- `cfg_attr(test, ...)` keeps the mock out of production builds, but it also means integration tests in `tests/` cannot see `MockPriceList`, because they link the non-test build of the library. Use a fake there, or put the mock behind a Cargo feature.
- For reference arguments such as `&str`, `withf` receives the argument itself (`&str`, not `&&str`).
- The mockall docs say it works with native `async fn` in traits as well as with the `async_trait` and `trait_variant` crates. The example above uses a synchronous trait to keep it short.
- If you need more than a couple of expectations per test, that is often a sign the code under test talks to its dependency too much. Consider a fake.

## Property tests with proptest

A property test states something that must hold for **all** inputs, then lets the library generate hundreds of cases. When one fails, proptest shrinks it to a minimal counterexample.

```rust title="src/money.rs (more tests)"
#[cfg(test)]
mod properties {
    use proptest::prelude::*;

    use super::Money;

    proptest! {
        #[test]
        fn split_preserves_total_and_fairness(
            cents in -1_000_000_000i64..1_000_000_000,
            parts in 1u32..1_000,
        ) {
            let shares = Money(cents).split(parts);

            prop_assert_eq!(shares.len(), parts as usize);
            prop_assert_eq!(shares.iter().map(|m| m.0).sum::<i64>(), cents);

            let max = shares.iter().max().unwrap().0;
            let min = shares.iter().min().unwrap().0;
            prop_assert!(max - min <= 1);
        }
    }
}
```

Add `proptest = "1"` under `[dev-dependencies]`. When a case fails, proptest writes the seed to a `proptest-regressions/` file next to the source. Commit that file so the failing case is replayed on every run.

## Snapshot tests with insta

For large outputs, such as the JSON shape of an API response, writing the expected value by hand is tedious and brittle. `insta` stores the output in a reviewed snapshot file and fails when it changes.

```rust
#[test]
fn order_json_shape_is_stable() {
    let order = Order { id: OrderId(1), customer: "contoso".into(), total: Money(4200) };
    insta::assert_json_snapshot!(order);
}
```

```toml
[dev-dependencies]
insta = { version = "1", features = ["json"] }
```

The first run writes a pending snapshot. Install the companion tool with `cargo install cargo-insta`, then run `cargo insta review` to accept or reject changes. Commit the `snapshots/` directory; in CI, insta fails instead of writing new snapshots. Snapshot tests are a good guard against accidental API contract changes, but a snapshot nobody reads is just a slower `assert!(true)`, so review the diffs.

## Benchmarks with criterion or divan

The built-in `#[bench]` attribute is still nightly-only, so stable projects use a crate. `criterion` is the long-standing choice and does statistical analysis between runs. `divan` has a lighter attribute-based API; its last release was in April 2025, so check its activity before adopting it.

```toml title="Cargo.toml"
[dev-dependencies]
criterion = "0.8"

[[bench]]
name = "money"
harness = false
```

```rust title="benches/money.rs"
use std::hint::black_box;

use criterion::{Criterion, criterion_group, criterion_main};
use order_service::money::Money;

fn bench_split(c: &mut Criterion) {
    c.bench_function("split 1000 cents into 7", |b| {
        b.iter(|| black_box(Money(1000)).split(black_box(7)))
    });
}

criterion_group!(benches, bench_split);
criterion_main!(benches);
```

Run with `cargo bench`. `harness = false` tells Cargo to use criterion's `main` instead of the default test harness, and `black_box` stops the optimiser from deleting the work you are measuring. Shared CI runners are noisy; treat benchmark numbers from CI as a smoke test and compare on dedicated hardware.

## Fuzzing with cargo-fuzz

Fuzzing feeds random, mutated bytes into a function and watches for panics, crashes and hangs. It is most valuable for code that parses untrusted input.

```bash
cargo install cargo-fuzz
cargo fuzz init                     # creates fuzz/ with its own Cargo.toml
cargo fuzz add parse_new_order
cargo +nightly fuzz run parse_new_order
```

```rust title="fuzz/fuzz_targets/parse_new_order.rs"
#![no_main]

use libfuzzer_sys::fuzz_target;

fuzz_target!(|data: &[u8]| {
    // Whatever the bytes are, parsing must return Ok or Err, never panic.
    let _ = serde_json::from_slice::<order_service::NewOrder>(data);
});
```

cargo-fuzz uses libFuzzer and needs a nightly toolchain. Its book states that it works only on x86-64 and AArch64 and only on Unix-like systems, so on Windows run it in WSL or a Linux container. Commit interesting inputs from `fuzz/corpus/` and turn every crash into a normal regression test.

## Undefined behaviour checks with Miri

Safe Rust rules out data races and use-after-free at compile time, but `unsafe` blocks (yours or a dependency's) can still cause undefined behaviour. Miri interprets your tests and reports invalid memory access, misaligned pointers, data races and leaks.

```bash
rustup +nightly component add miri
cargo +nightly miri test
```

Miri is slow and cannot call most platform-specific APIs or FFI, so it will not run a Tokio server. Point it at the crates or modules that contain `unsafe`, and skip tests that cannot run under it:

```rust
#[test]
#[cfg_attr(miri, ignore)] // touches the network
fn talks_to_a_real_socket() { /* ... */ }
```

If your project has no `unsafe` at all, enforce that with `unsafe_code = "forbid"` (see the lints section) and Miri becomes much less important.

## Coverage with cargo-llvm-cov

`cargo-llvm-cov` wraps the compiler's LLVM source-based coverage.

```bash
cargo install cargo-llvm-cov --locked
cargo llvm-cov --html                          # report in target/llvm-cov/html
cargo llvm-cov --lcov --output-path lcov.info  # for Codecov, SonarQube and similar
cargo llvm-cov nextest                         # collect coverage while running nextest
```

Use coverage to find untested branches, not as a target to hit. A line counted as covered by a test with no assertions has not been verified.

## Faster test runs with cargo-nextest

`cargo-nextest` runs each test in its own process, in parallel, with clearer output, per-test timeouts and retries for flaky tests. Projects with many integration tests often see shorter CI times.

```bash
cargo nextest run
cargo nextest run --retries 2
```

```toml title=".config/nextest.toml"
[profile.ci]
retries = 2
fail-fast = false
```

Run it with `cargo nextest run --profile ci`. By default nextest still treats a test that passes on retry as a success, but it marks it **flaky** in the output; track those rather than hiding them. Nextest does not run doc tests, so CI needs a separate `cargo test --doc` step.

## Code quality tools

| Tool | Command | What it does |
| --- | --- | --- |
| rustfmt | `cargo fmt --all` / `cargo fmt --all --check` | formats code; `--check` fails CI on unformatted code |
| Clippy | `cargo clippy --all-targets --all-features` | more than 800 lints for correctness, style and performance |
| rust-analyzer | editor extension | completion, inline type hints, refactorings |
| rustdoc | `cargo doc --no-deps --open` | builds HTML docs and runs doc tests via `cargo test` |
| cargo-deny | `cargo deny check` | licences, bans, duplicate versions, sources, advisories |
| cargo-audit | `cargo audit` | checks `Cargo.lock` against the RustSec advisory database |
| cargo-machete | `cargo machete` | finds unused dependencies quickly, on stable, with some false positives |
| cargo-udeps | `cargo +nightly udeps` | finds unused dependencies more precisely, needs nightly |
| cargo-semver-checks | `cargo semver-checks` | detects breaking API changes before you publish a library |

### Clippy lint groups

Clippy groups its lints. Per its README, `clippy::all` covers the `correctness`, `suspicious`, `style`, `complexity` and `perf` groups and is on by default; `correctness` lints are errors, the rest are warnings. The `pedantic`, `restriction`, `nursery` and `cargo` groups are off by default. `restriction` is not meant to be enabled as a whole: pick individual lints from it.

You can set levels in code with crate attributes such as `#![deny(clippy::all)]`, but the better option today is the `[lints]` table in `Cargo.toml` (respected since Rust 1.74), because it applies to every target in the package and keeps settings in one place.

```toml title="Cargo.toml"
[lints.rust]
unsafe_code = "forbid"

[lints.clippy]
# Groups first, at a lower priority, so individual lints below can override them.
all = { level = "warn", priority = -1 }
pedantic = { level = "warn", priority = -1 }
# Individual lints.
unwrap_used = "warn"          # from the restriction group
await_holding_lock = "deny"   # holding a std MutexGuard across .await
missing_errors_doc = "allow"  # pedantic lint that is noisy for application code
```

Lower `priority` values are applied first, so the specific lints win over the groups. In a workspace, put the table under `[workspace.lints]` in the root manifest and add `lints.workspace = true` to each member. To keep `unwrap()` allowed in tests, add a `clippy.toml` with `allow-unwrap-in-tests = true`, or put `#[allow(clippy::unwrap_used)]` on the test module.

In CI, run Clippy with `-- -D warnings` so that every warning fails the build. Locally, warnings stay warnings and do not block you while you experiment.

### rust-analyzer and docs

rust-analyzer runs `cargo check` on save by default. Switching it to Clippy shows lint warnings in the editor as you type; in VS Code set `"rust-analyzer.check.command": "clippy"`. Run `cargo doc --no-deps --open` to read your own crate's API the way a consumer would; missing or confusing docs show up quickly.

### Supply chain: cargo-deny and cargo-audit

`cargo deny init` writes a commented `deny.toml`. A trimmed version for a service:

```toml title="deny.toml"
[advisories]
ignore = []   # add advisory IDs here only with a comment and an expiry plan

[licenses]
allow = ["MIT", "Apache-2.0", "BSD-3-Clause", "ISC", "Unicode-3.0"]
confidence-threshold = 0.8

[bans]
multiple-versions = "warn"
wildcards = "deny"

[sources]
unknown-registry = "deny"
unknown-git = "deny"
allow-registry = ["https://github.com/rust-lang/crates.io-index"]
```

`cargo deny check` covers advisories too, so many teams run only cargo-deny. `cargo audit` is the RustSec project's own tool; it is handy for a quick local check of a `Cargo.lock` and can run on a schedule to catch advisories published after you merged.

### Unused dependencies and semver

Every dependency adds compile time and attack surface. Run `cargo machete` regularly; it is fast and works on stable, but it reads source text, so confirm its findings (and use `--with-metadata` for a slower, more precise pass). `cargo +nightly udeps` builds the project and is more accurate.

If you publish a library, `cargo semver-checks` compares your public API with the last release on crates.io and reports changes that require a major version bump, such as removing a public function or adding a required trait method.

## Release builds

```toml title="Cargo.toml"
[profile.release]
lto = "thin"          # or true ("fat") for maximum optimisation at a higher build cost
codegen-units = 1     # better optimisation, slower builds (default is 16 for release)
strip = "symbols"     # smaller binary; keep debug info elsewhere if you need symbolised crashes
panic = "abort"       # smaller and slightly faster; see the caveat below
```

| Setting | Effect | Trade-off |
| --- | --- | --- |
| `lto` | optimises across crate boundaries | longer link times |
| `codegen-units = 1` | lets LLVM see the whole crate at once | slower, less parallel compilation |
| `strip` | removes symbols or debug info from the binary | stack traces lose function names when set to `"symbols"` |
| `panic = "abort"` | no unwinding tables | a panic in any Tokio task kills the whole process instead of surfacing as a `JoinError`; `catch_unwind` stops working |

Measure before and after. For most services the default release profile is already fine, and `panic = "abort"` changes failure behaviour, so only use it when you want a crash-and-restart model.

### Cross compilation

Rust compiles for many targets from one machine. Adding the standard library for a target is one command, but you also need a linker and a C toolchain for that target:

```bash
rustup target add aarch64-unknown-linux-gnu
cargo build --release --target aarch64-unknown-linux-gnu   # needs an aarch64 linker configured
```

Two tools remove the linker setup:

- `cross` runs the build inside a container image that already has the right toolchain: `cross build --release --target aarch64-unknown-linux-gnu`. It needs Docker or Podman.
- `cargo-zigbuild` uses Zig as the linker: `cargo zigbuild --release --target aarch64-unknown-linux-gnu`. It can also target an older glibc with a suffix such as `aarch64-unknown-linux-gnu.2.17`.

### Small container images

A multi-stage build compiles in the full Rust image and copies only the binary into a minimal runtime image. Match the glibc of the build and runtime images: `rust:1.100-slim-trixie` is Debian 13, and so is `distroless/cc-debian13`.

```dockerfile title="Dockerfile (glibc, distroless)"
# syntax=docker/dockerfile:1
FROM rust:1.100-slim-trixie AS build
WORKDIR /app
COPY . .
# Cache the registry and target dir between builds (BuildKit).
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/app/target \
    cargo build --release --locked && \
    cp target/release/order-service /order-service

FROM gcr.io/distroless/cc-debian13:nonroot
COPY --from=build /order-service /usr/local/bin/order-service
EXPOSE 3000
ENTRYPOINT ["/usr/local/bin/order-service"]
```

The `cp` step is needed because a cache mount is not part of the image layer. The `:nonroot` tag runs as an unprivileged user, and distroless images have no shell or package manager, which shrinks the attack surface.

For the smallest image, link statically against musl and use `scratch`:

```dockerfile title="Dockerfile (musl, scratch)"
FROM rust:1.100-alpine AS build
RUN apk add --no-cache musl-dev
WORKDIR /app
COPY . .
RUN cargo build --release --locked

FROM scratch
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY --from=build /app/target/release/order-service /order-service
USER 65534:65534
EXPOSE 3000
ENTRYPOINT ["/order-service"]
```

Caveats for `scratch`: there is no shell for debugging, you must copy CA certificates yourself if the service makes TLS calls, and time zone data is missing. musl's memory allocator can be noticeably slower under multi-threaded, allocation-heavy load; many teams swap in a different global allocator or stay on the distroless image.

## A GitHub Actions pipeline

```mermaid
flowchart LR
    PR["Push or pull request"] --> FMT["cargo fmt --check"]
    FMT --> CLIPPY["cargo clippy -D warnings"]
    CLIPPY --> TEST["cargo nextest run"]
    TEST --> DOC["cargo test --doc"]
    PR --> DENY["cargo deny check"]
    PR --> MSRV["MSRV: cargo check"]
    DOC --> GATE{"All jobs green?"}
    DENY --> GATE
    MSRV --> GATE
    GATE -->|yes| MERGE["Merge, then release build and image"]
    GATE -->|no| FIX["Fix and push again"]
```

```yaml title=".github/workflows/ci.yml"
name: ci

on:
  push:
    branches: [main]
  pull_request:

permissions:
  contents: read

env:
  CARGO_TERM_COLOR: always

jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: dtolnay/rust-toolchain@stable
        with:
          components: rustfmt, clippy
      - uses: Swatinem/rust-cache@v2
      - run: cargo fmt --all --check
      - run: cargo clippy --all-targets --all-features --locked -- -D warnings
      - uses: taiki-e/install-action@v2
        with:
          tool: cargo-nextest
      - run: cargo nextest run --all-features --locked
      - run: cargo test --doc --all-features --locked

  deny:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: EmbarkStudios/cargo-deny-action@v2

  msrv:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: dtolnay/rust-toolchain@1.85.0
      - uses: Swatinem/rust-cache@v2
      - run: cargo check --locked
```

Notes on the workflow:

- `--locked` makes Cargo fail if `Cargo.lock` is out of date instead of silently updating it. Commit `Cargo.lock` for applications.
- `permissions: contents: read` keeps the default token read-only.
- The MSRV job checks that the crate still builds with the oldest Rust version you promise, declared as `rust-version = "1.85"` in `Cargo.toml`. It runs `cargo check` without `--all-targets` because dev-dependencies often need a newer compiler than the code itself.
- Pin action versions to a major tag as shown, or to a commit SHA if your security policy requires it.
- Add `cargo llvm-cov` or a scheduled `cargo audit` as separate jobs once the basics are green.

## Pitfalls

| Pitfall | Symptom | Fix |
| --- | --- | --- |
| Logic only in `main.rs` | integration tests and benches cannot import anything | move code to `src/lib.rs`, keep `main.rs` thin |
| `#[should_panic]` without `expected` | the test passes on any panic, including the wrong one | always pass `expected = "..."` |
| Real sleeps in async tests | slow, flaky tests around timeouts and retries | `#[tokio::test(start_paused = true)]` with the `test-util` feature |
| Tests sharing global state (env vars, files, ports) | tests fail randomly when run in parallel | isolate state, use temporary directories, or use nextest's process-per-test model |
| Mock behind `cfg(test)` used from `tests/` | `MockPriceList` not found in integration tests | use a fake there, or expose the mock behind a Cargo feature |
| Switching to nextest only | doc tests silently stop running | add `cargo test --doc` as a separate step |
| Clippy warnings ignored in CI | warnings pile up until nobody reads them | `cargo clippy ... -- -D warnings` in CI |
| Lint groups and single lints at the same priority in `[lints]` | Clippy's `lint_groups_priority` lint fires, or a single lint does not take effect | give groups `priority = -1` |
| Unreviewed snapshots | snapshot tests pass but assert nothing useful | review every `cargo insta review` diff in the PR |
| `panic = "abort"` added for size | one panicking task brings down the whole server | keep unwinding for services unless crash-and-restart is intended |
| Build and runtime images with different glibc | "GLIBC version not found" when the container starts | match Debian releases, or build a static musl binary |
| `scratch` image calling HTTPS endpoints | TLS errors about unknown issuers | copy CA certificates into the image, or use distroless |
| Coverage percentage as a goal | tests without assertions inflate the number | review what the tests check, not just what they execute |

## Checklist

- [ ] Domain logic and `router()` live in `src/lib.rs`; `main.rs` only wires things together.
- [ ] Every module with logic has a `#[cfg(test)] mod tests` covering edge cases and error paths.
- [ ] HTTP routes have integration tests using `oneshot`, including failure paths with a fake repository.
- [ ] Public functions have doc examples that run as doc tests.
- [ ] Time-dependent async code is tested with a paused clock.
- [ ] Invariants such as "splitting money never loses a cent" have property tests, and `proptest-regressions/` is committed.
- [ ] `[lints]` in `Cargo.toml` sets the Clippy policy, and CI runs Clippy with `-D warnings`.
- [ ] `cargo fmt --all --check` runs in CI.
- [ ] `cargo deny check` (or `cargo audit`) runs in CI and on a schedule.
- [ ] CI runs `cargo test --doc` if tests run through nextest.
- [ ] `rust-version` is declared and an MSRV job checks it.
- [ ] Release profile settings were measured, not copied.
- [ ] The container image is multi-stage, runs as non-root and contains only the binary and what it needs at runtime.
- [ ] Parsers of untrusted input have a fuzz target; crates with `unsafe` are checked with Miri.

## References

- [The Rust Programming Language, chapter 11: Writing automated tests](https://doc.rust-lang.org/book/ch11-00-testing.html)
- [The rustdoc book: Documentation tests](https://doc.rust-lang.org/rustdoc/write-documentation/documentation-tests.html)
- [The Cargo book: cargo test](https://doc.rust-lang.org/cargo/commands/cargo-test.html)
- [The Cargo book: Profiles](https://doc.rust-lang.org/cargo/reference/profiles.html)
- [The Cargo book: The manifest format, lints section](https://doc.rust-lang.org/cargo/reference/manifest.html#the-lints-section)
- [The Cargo book: The rust-version field](https://doc.rust-lang.org/cargo/reference/rust-version.html)
- [Clippy documentation](https://doc.rust-lang.org/clippy/)
- [Clippy repository and lint groups](https://github.com/rust-lang/rust-clippy)
- [rustfmt repository](https://github.com/rust-lang/rustfmt)
- [rust-analyzer manual](https://rust-analyzer.github.io/)
- [Miri repository](https://github.com/rust-lang/miri)
- [rustc book: Platform support](https://doc.rust-lang.org/rustc/platform-support.html)
- [Tokio docs: tokio::test attribute](https://docs.rs/tokio/latest/tokio/attr.test.html)
- [Tokio docs: tokio::time::pause](https://docs.rs/tokio/latest/tokio/time/fn.pause.html)
- [cargo-nextest documentation](https://nexte.st/)
- [mockall documentation](https://docs.rs/mockall/latest/mockall/)
- [proptest book](https://proptest-rs.github.io/proptest/intro.html)
- [insta documentation](https://insta.rs/docs/)
- [criterion documentation](https://docs.rs/criterion/latest/criterion/)
- [divan repository](https://github.com/nvzqz/divan)
- [Rust Fuzz Book: cargo-fuzz](https://rust-fuzz.github.io/book/cargo-fuzz.html)
- [cargo-llvm-cov repository](https://github.com/taiki-e/cargo-llvm-cov)
- [cargo-deny book](https://embarkstudios.github.io/cargo-deny/)
- [RustSec advisory database and cargo-audit](https://rustsec.org/)
- [cargo-machete repository](https://github.com/bnjbvr/cargo-machete)
- [cargo-udeps repository](https://github.com/est31/cargo-udeps)
- [cargo-semver-checks repository](https://github.com/obi1kenobi/cargo-semver-checks)
- [cross repository](https://github.com/cross-rs/cross)
- [cargo-zigbuild repository](https://github.com/rust-cross/cargo-zigbuild)
- [Docker Official Image: rust](https://hub.docker.com/_/rust)
- [Distroless container images](https://github.com/GoogleContainerTools/distroless)
- [dtolnay/rust-toolchain action](https://github.com/dtolnay/rust-toolchain)
- [Swatinem/rust-cache action](https://github.com/Swatinem/rust-cache)
- [EmbarkStudios/cargo-deny-action](https://github.com/EmbarkStudios/cargo-deny-action)
