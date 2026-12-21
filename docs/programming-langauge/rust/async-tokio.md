---
sidebar_position: 3
description: Async Rust with Tokio for production services, covering lazy futures and polling, the Tokio runtime, tasks and JoinSet, select!, channels, choosing a mutex, spawn_blocking, timeouts, graceful shutdown, cancellation safety, async fn in traits and a small Axum order service.
author: ShigureDD
tags:
  - Rust
  - Async
  - Tokio
  - Axum
keywords:
  - async rust
  - tokio
  - tokio spawn joinhandle
  - tokio joinset
  - tokio select cancellation safety
  - tokio mutex vs std mutex
  - spawn_blocking
  - cancellationtoken
  - async fn in traits
  - async closures
  - axum 0.8
last_update:
  date: 2026/12/20 GMT+8
  author: ShigureDD
---

# Async Rust with Tokio

Async Rust lets one thread juggle thousands of in-flight I/O operations (sockets, database queries, timers) without a thread per operation. You write sequential-looking code with `async` and `.await`; the compiler turns it into a state machine, and a runtime such as Tokio drives those state machines on a small pool of threads.

This page builds on the [Rust overview](/docs/programming-langauge/rust/overview) and [Ownership, borrowing and lifetimes](/docs/programming-langauge/rust/ownership-and-borrowing). It uses the same running example as the rest of the set: a small order service with an `Order` struct, a `Money` newtype, a repository trait and an HTTP endpoint. This page and the testing page use a simplified model, `Order { id, customer, total }` and `Money(pub i64)` in cents, which is separate from the richer `Order` and `Money` types on the overview page. Testing it is covered in [Testing and tooling](/docs/programming-langauge/rust/testing-and-tooling).

Checked against the official docs and crates.io in December 2026:

| Item | Version used on this page |
| --- | --- |
| Rust | 1.100 stable (November 2026), edition 2024 |
| `tokio` | 1.54 (MSRV 1.85; LTS lines 1.51.x and 1.53.x) |
| `tokio-util` | 0.7 |
| `axum` | 0.8 (0.8.9) |
| `serde` / `serde_json` | 1 |
| `thiserror` / `anyhow` | 2 / 1 |
| `tracing` / `tracing-subscriber` | 0.1 / 0.3 |
| `tower-http` | 0.7 |

The samples target edition 2024 but were not compiled for this page. Longer samples are labelled illustrative.

## When to use async, and when not to

Use async Rust when:

- The program is **I/O-bound with high concurrency**: HTTP APIs, gRPC services, proxies, WebSocket servers, message consumers, crawlers.
- You need **timeouts, cancellation and fan-out** across many network calls; async makes these composable.
- The ecosystem you depend on is async already (Axum, `sqlx`, `reqwest`, `tonic`).

Do not reach for async when:

- The work is **CPU-bound** (parsing large files, image processing, compression). Use threads or `rayon`; async adds overhead and does not make computation faster.
- The program makes **a handful of sequential calls**, such as a small CLI. A blocking client (for example `reqwest::blocking` or `ureq`) is simpler, compiles faster and needs no runtime.
- You are writing a **library** whose core logic does no I/O. Keep it synchronous and runtime-agnostic, and let callers decide.

## Futures are lazy

An `async fn` returns a value that implements `Future`. Calling it does **nothing** until something awaits or polls it.

```rust
async fn load_order(id: u64) -> Option<Order> {
    // ... talk to the database ...
    None
}

async fn handler() {
    let fut = load_order(42); // nothing has happened yet
    let order = fut.await;    // now the body runs
    println!("{order:?}");
}
```

:::note Coming from C# or Go
A C# `Task` is **hot**: the method starts running the moment you call it. A Go `go f()` starts a goroutine immediately. A Rust future is **cold**: if you build one and drop it without awaiting it, the body never runs. The compiler warns about this (`unused_must_use`), so read that warning as an error.
:::

## The Future trait and polling

The standard library defines the trait, but not who calls it:

```rust
pub trait Future {
    type Output;
    fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output>;
}
```

- `poll` returns `Poll::Ready(value)` when finished, or `Poll::Pending` when it is waiting for something.
- Before returning `Pending`, the future arranges for the **waker** in `cx` to be called when progress is possible (a socket became readable, a timer fired).
- The executor then polls it again. Nothing busy-waits.

The compiler turns each `async fn` into an enum-like state machine with one state per `.await` point. Local variables that live across an `.await` become fields of that state machine, which is why their types matter for `Send` (see [Pitfalls](#pitfalls)).

```mermaid
flowchart LR
    E["Executor"] -->|"poll()"| F["Future (state machine)"]
    F -->|"Ready(value)"| D["Done: return value"]
    F -->|"Pending + register waker"| R["Reactor: epoll / kqueue / IOCP, timers"]
    R -->|"wake()"| E
```

## Why Rust needs a runtime

The standard library ships the `Future` trait and the `async` / `.await` syntax, but **no executor, no async I/O and no timers**. That is a deliberate choice: an embedded board, a browser (WebAssembly) and a server need very different executors.

A runtime provides:

| Piece | What it does |
| --- | --- |
| Scheduler | Polls tasks; Tokio's multi-thread scheduler uses work stealing across worker threads |
| I/O driver (reactor) | Registers sockets with the OS (epoll, kqueue, IOCP) and wakes tasks when they are ready |
| Timer | `sleep`, `timeout`, `interval` |
| Async primitives | Channels, mutexes, semaphores that yield instead of blocking the thread |

Tokio is the default choice for servers and what Axum, `tonic`, `hyper` and `sqlx` build on. Alternatives exist for other niches, for example `smol` (small, general purpose) and `embassy` (embedded). `async-std` has been discontinued; its README points users to `smol`.

## Pin at a high level

A future's state machine may hold a reference to one of its own fields across an `.await` (for example, a buffer and a slice into it). Moving that value in memory would leave the reference dangling. `Pin<&mut Self>` is a promise that the future will not move again once it has been polled.

In application code you rarely write `Pin` yourself. You meet it in three places:

- Storing different futures behind one type: `Pin<Box<dyn Future<Output = T> + Send>>`.
- Polling the same future repeatedly inside a loop with `select!`: pin it first with `std::pin::pin!` or `tokio::pin!`.
- Implementing `Future` or `Stream` by hand, which is library territory.

```rust
use std::pin::pin;
use tokio::time::{Duration, sleep};

let mut deadline = pin!(sleep(Duration::from_secs(30)));
loop {
    tokio::select! {
        _ = &mut deadline => break,          // the same sleep future, polled again each loop
        msg = rx.recv() => match msg {
            Some(m) => handle(m).await,
            None => break,                   // channel closed
        },
    }
}
```

## Tokio basics

### Dependencies

```toml title="Cargo.toml"
[package]
name = "orders"
version = "0.1.0"
edition = "2024"
rust-version = "1.85"

[dependencies]
tokio = { version = "1", features = ["full"] }
tokio-util = "0.7"
```

`features = ["full"]` is fine for applications. Libraries should enable only what they use (for example `rt`, `macros`, `sync`, `time`, `net`) so they do not force features on their users.

### `#[tokio::main]` and runtime flavours

```rust
#[tokio::main]
async fn main() {
    println!("running inside the Tokio runtime");
}
```

The macro builds a runtime and calls `block_on` on your `async fn main`. The explicit form is useful when you want to tune it:

```rust
fn main() -> std::io::Result<()> {
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(4)
        .thread_name("orders-worker")
        .enable_all() // I/O and time drivers
        .build()?;

    runtime.block_on(async {
        // the whole application runs here
    });
    Ok(())
}
```

| Flavour | How to select | Threads | Use for |
| --- | --- | --- | --- |
| Multi-thread (default for `#[tokio::main]`) | `#[tokio::main]` or `Builder::new_multi_thread()` | One worker per CPU core by default, work stealing | Servers and most applications |
| Current-thread | `#[tokio::main(flavor = "current_thread")]` or `Builder::new_current_thread()` | Everything on the calling thread | CLIs, tests, embedding Tokio in a sync program, `!Send` futures |

`#[tokio::test]` uses the current-thread flavour by default, which matters when a test depends on real parallelism.

### Tasks: `tokio::spawn` and `JoinHandle`

A **task** is a future handed to the scheduler. It runs concurrently with the code that spawned it.

```rust
use tokio::task::JoinHandle;

let handle: JoinHandle<Money> = tokio::spawn(async move {
    pricing::quote(order_id).await
});

// ... do other work ...

let total = handle.await?; // Err(JoinError) if the task panicked or was aborted
```

Rules worth memorising:

- On the multi-thread runtime, the future must be `Send + 'static`: it may move between threads and may outlive the caller. Move owned data in (`async move`), and share with `Arc`.
- Dropping a `JoinHandle` **detaches** the task; it keeps running. Call `handle.abort()` to cancel it.
- A panic inside a task does not crash the process. It comes back as a `JoinError` when you await the handle, so always await or otherwise observe handles you care about.

:::note Coming from Go
`tokio::spawn` is the closest thing to `go f()`, but it returns a handle that carries the result and any panic. Go's scheduler can preempt a goroutine; Tokio is cooperative, so a task only yields at `.await`.
:::

### Many tasks: `JoinSet` and a concurrency limit

`JoinSet` owns a group of tasks and yields results as they complete. When the set is dropped, every task still in it is aborted, which gives you structured clean-up for free.

```rust
use std::sync::Arc;
use tokio::{sync::Semaphore, task::JoinSet};

/// Fetches prices for many SKUs with at most 8 requests in flight.
async fn fetch_prices(skus: Vec<String>) -> Vec<(String, Money)> {
    let limit = Arc::new(Semaphore::new(8));
    let mut set = JoinSet::new();

    for sku in skus {
        let limit = Arc::clone(&limit);
        set.spawn(async move {
            let _permit = limit.acquire_owned().await.expect("semaphore closed");
            let price = pricing::price_for(&sku).await;
            (sku, price)
        });
    }

    let mut prices = Vec::new();
    while let Some(result) = set.join_next().await {
        match result {
            Ok(pair) => prices.push(pair),
            Err(e) => tracing::warn!(error = %e, "price task failed"),
        }
    }
    prices
}
```

The permit is held until the task finishes, because `_permit` (unlike a bare `_`) keeps the value alive to the end of the scope.

### `select!`: wait for the first of several futures

`tokio::select!` polls several futures and runs the branch of the first one to finish. **The other futures are dropped**, which cancels them.

```rust
use tokio::time::{Duration, sleep};

tokio::select! {
    result = repo.get(id) => handle_result(result),
    _ = sleep(Duration::from_secs(2)) => tracing::warn!("lookup took too long"),
    _ = shutdown.cancelled() => tracing::info!("shutting down"),
}
```

- Branches are polled in random order for fairness; add `biased;` as the first line to poll them top to bottom.
- A pattern such as `Some(msg) = rx.recv()` disables the branch when the pattern does not match. If every branch is disabled and there is no `else` branch, `select!` panics, so add `else => break` in loops.
- Dropping the losing futures is exactly why [cancellation safety](#cancellation-safety) matters.

### Channels

| Channel | Shape | Typical use | Backpressure |
| --- | --- | --- | --- |
| `mpsc::channel(n)` | Many senders, one receiver | Work queues, the actor pattern | Yes: `send().await` waits when full |
| `mpsc::unbounded_channel()` | Many senders, one receiver | Rarely; only when the producer is naturally limited | None: memory grows without limit |
| `oneshot::channel()` | One value, once | A reply to a request, a completion signal | Not applicable |
| `broadcast::channel(n)` | Many senders, many receivers, each sees every message | Fan-out events, cache invalidation | Slow receivers lag and lose old messages (`RecvError::Lagged`) |
| `watch::channel(v)` | One latest value, many receivers | Configuration, health status, a shutdown flag | Only the newest value is kept |

A common shape combines `mpsc` and `oneshot` into an **actor**: one task owns the state and processes commands one at a time, so no lock is needed.

```rust
use std::collections::HashMap;
use tokio::sync::{mpsc, oneshot};

#[derive(Debug, thiserror::Error)]
pub enum StockError {
    #[error("insufficient stock")]
    Insufficient,
}

pub enum Command {
    Reserve {
        sku: String,
        qty: u32,
        reply: oneshot::Sender<Result<(), StockError>>,
    },
}

pub async fn inventory_actor(mut rx: mpsc::Receiver<Command>, mut stock: HashMap<String, u32>) {
    while let Some(cmd) = rx.recv().await {
        match cmd {
            Command::Reserve { sku, qty, reply } => {
                let available = stock.entry(sku).or_insert(0);
                let result = if *available >= qty {
                    *available -= qty;
                    Ok(())
                } else {
                    Err(StockError::Insufficient)
                };
                let _ = reply.send(result); // the caller may have given up; that is fine
            }
        }
    }
    // all senders dropped: the actor stops on its own
}
```

```rust
let (tx, rx) = mpsc::channel(64); // bounded
tokio::spawn(inventory_actor(rx, initial_stock));

let (reply_tx, reply_rx) = oneshot::channel();
tx.send(Command::Reserve { sku: "SKU-1".into(), qty: 2, reply: reply_tx }).await?;
reply_rx.await??; // outer ?: actor gone; inner ?: business error
```

### Shared state: `std::sync::Mutex` or `tokio::sync::Mutex`

Tokio's own documentation is direct about this: "Contrary to popular belief, it is ok and often preferred to use the ordinary Mutex from the standard library in asynchronous code." It adds that the primary use case for the async mutex is shared mutable access to I/O resources such as a database connection.

| Situation | Use |
| --- | --- |
| Plain data, short critical section, no `.await` while locked | `std::sync::Mutex` (or `RwLock`) inside an `Arc` |
| You must hold the lock across an `.await` (for example, one shared connection) | `tokio::sync::Mutex` |
| Many tasks updating the same state with complex logic | An actor task with a channel (above) |
| Read-mostly configuration that changes occasionally | `tokio::sync::watch` |

```rust
use std::{collections::HashMap, sync::{Arc, Mutex}};

/// A cache shared by request handlers. The lock is never held across .await.
#[derive(Clone, Default)]
pub struct OrderCache {
    inner: Arc<Mutex<HashMap<OrderId, Order>>>,
}

impl OrderCache {
    pub fn get(&self, id: OrderId) -> Option<Order> {
        self.inner.lock().expect("cache lock poisoned").get(&id).cloned()
    }

    pub fn put(&self, order: Order) {
        self.inner.lock().expect("cache lock poisoned").insert(order.id, order);
    }
}
```

Wrapping the lock in small synchronous methods is the simplest way to guarantee the guard is dropped before any `.await`.

### `spawn_blocking` for blocking code

A Tokio worker thread that blocks (a synchronous file read, a CPU-heavy hash, a blocking driver) stops every other task scheduled on it. A rule of thumb from a Tokio maintainer is no more than 10 to 100 microseconds between `.await` points.

```rust
// CPU-heavy or blocking work goes to Tokio's dedicated blocking pool.
let pdf: Vec<u8> = tokio::task::spawn_blocking(move || invoices::render_pdf(&order)).await?;
```

| Work | Tool |
| --- | --- |
| A blocking call to a synchronous library, occasional CPU work | `tokio::task::spawn_blocking` |
| Heavy parallel computation over data | `rayon`, bridged back with a `oneshot` channel |
| A long-running blocking loop (for example, a hardware poller) | A dedicated `std::thread::spawn` |
| File I/O | `tokio::fs` (it uses `spawn_blocking` internally), or batch the work into one `spawn_blocking` call |

### Timeouts

```rust
use tokio::time::{Duration, timeout};

let found: Result<Option<Order>, RepoError> = match timeout(Duration::from_secs(2), repo.get(id)).await {
    Ok(result) => result,                          // the repository answered in time
    Err(_elapsed) => Err(RepoError::Unavailable),  // treat a slow store as unavailable
};
```

When the deadline passes, `timeout` drops the inner future, which cancels it at its current `.await`. There is no separate token to pass around.

## Cancellation and graceful shutdown

### Dropping a future cancels it

In Rust, cancelling async work means **dropping its future**. The future stops at the `.await` where it was suspended, its local variables are dropped in order, and destructors run. There is no exception and no token check. `select!`, `timeout`, `JoinHandle::abort` and dropping a `JoinSet` all cancel this way.

The consequence: any `.await` is a point where your function may stop forever. If a function updates two things with an `.await` in between, cancellation can leave the first update done and the second not.

### `CancellationToken` for cooperative shutdown

Dropping works for one future. To tell many long-lived tasks to stop, use `CancellationToken` from `tokio-util`:

```rust
use tokio_util::sync::CancellationToken;

let shutdown = CancellationToken::new();

let worker = tokio::spawn({
    let token = shutdown.child_token();
    async move {
        loop {
            tokio::select! {
                biased;                              // check cancellation first
                _ = token.cancelled() => break,
                job = queue.recv() => match job {
                    Some(job) => process(job).await,
                    None => break,                   // queue closed
                },
            }
        }
        tracing::info!("worker stopped");
    }
});

// later, for example on SIGTERM
shutdown.cancel();
worker.await?;
```

`child_token()` gives a token that is cancelled when its parent is, but can also be cancelled on its own, which suits per-request or per-subsystem scopes. Cancelling here stops the worker without draining `queue`: jobs still buffered in the channel are dropped. To drain, stop the producers first and let the loop run until `recv()` returns `None`.

### Graceful shutdown flow

```mermaid
flowchart TD
    S["SIGTERM or Ctrl+C"] --> T["shutdown_signal() resolves"]
    T --> A["axum::serve stops accepting connections"]
    T --> C["CancellationToken::cancel()"]
    A --> W["In-flight requests finish"]
    C --> B["Background workers leave their loops"]
    W --> X["Await worker JoinHandles"]
    B --> X
    X --> E["Flush telemetry, exit 0"]
```

The signal future, as used in Axum's graceful shutdown example:

```rust
async fn shutdown_signal() {
    let ctrl_c = async {
        tokio::signal::ctrl_c().await.expect("install Ctrl+C handler");
    };

    #[cfg(unix)]
    let terminate = async {
        tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
            .expect("install SIGTERM handler")
            .recv()
            .await;
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        () = ctrl_c => {},
        () = terminate => {},
    }
}
```

Kubernetes sends SIGTERM and waits for the termination grace period (30 seconds by default) before SIGKILL, so keep the drain shorter than that.

### Cancellation safety

Tokio's definition: a future is cancellation safe if dropping it before completion and creating it again is a no-op, so no data is lost. It matters whenever a future is a branch in a `select!` inside a loop, because the losing branch is dropped on every iteration.

| Cancellation safe (from the Tokio `select!` docs) | Not cancellation safe |
| --- | --- |
| `mpsc::Receiver::recv`, `broadcast::Receiver::recv` | `AsyncReadExt::read_exact`, `read_to_end`, `read_to_string` (partial data is lost) |
| `watch::Receiver::changed` | `AsyncWriteExt::write_all` (you do not know how much was written) |
| `TcpListener::accept` | `tokio::sync::Mutex::lock`, `RwLock::read` / `write`, `Semaphore::acquire`, `Notify::notified` (you lose your place in the fair queue) |
| `AsyncReadExt::read`, `AsyncWriteExt::write` | Your own `async fn` with state changes between `.await` points, unless you designed for it |
| `StreamExt::next` on any stream | |

The fix for an unsafe operation is usually to create the future once, pin it outside the loop and poll `&mut fut` in each iteration, so it is never dropped halfway:

```rust
let mut write = std::pin::pin!(socket.write_all(&frame));
loop {
    tokio::select! {
        res = &mut write => { res?; break; }
        _ = ticker.tick() => tracing::debug!("still writing"),
    }
}
```

## Async fn in traits and async closures

### Async fn in traits (stable since Rust 1.75)

Since Rust 1.75 (December 2023) you can write `async fn` in a trait, and `-> impl Trait` in trait methods, without the `async-trait` crate. For a **public** trait, the compiler warns (`async_fn_in_trait`) because callers cannot require the returned future to be `Send`, which `tokio::spawn` and Axum handlers need. The recommended pattern is to declare the `Send` bound in the trait and still write `async fn` in implementations:

```rust
pub trait OrderRepository: Send + Sync + 'static {
    fn get(&self, id: OrderId) -> impl Future<Output = Result<Option<Order>, RepoError>> + Send;
    fn insert(&self, new: NewOrder) -> impl Future<Output = Result<Order, RepoError>> + Send;
}

impl OrderRepository for PgOrderRepository {
    async fn get(&self, id: OrderId) -> Result<Option<Order>, RepoError> {
        // the compiler checks that this future is Send
        todo!()
    }

    async fn insert(&self, new: NewOrder) -> Result<Order, RepoError> {
        todo!()
    }
}
```

`Future` is in the edition 2024 prelude, so no import is needed.

Limits to know:

- Traits with `async fn` or `-> impl Future` methods are **not dyn compatible**, so `Box<dyn OrderRepository>` does not compile. Use generics (as in the Axum example below), the `async-trait` crate (which boxes each returned future), or write `-> Pin<Box<dyn Future<Output = T> + Send + '_>>` by hand when you truly need `dyn`.
- The `trait-variant` crate can generate a `Send` version of a trait from one written with plain `async fn`.
- Return type notation, a syntax for adding `Send` bounds at the use site, was not available on stable Rust when this page was checked.

### Async closures (stable since Rust 1.85)

Rust 1.85 (February 2025, together with the 2024 edition) stabilised async closures, `async || { ... }`, and the `AsyncFn`, `AsyncFnMut` and `AsyncFnOnce` traits. Unlike a closure that returns an `async` block, an async closure can lend its captured state to the future it returns.

```rust
use tokio::time::{Duration, sleep};

/// Retries an async operation with linear backoff.
pub async fn with_retry<T, E>(attempts: u32, op: impl AsyncFn() -> Result<T, E>) -> Result<T, E> {
    let mut attempt = 1;
    loop {
        match op().await {
            Ok(value) => return Ok(value),
            Err(e) if attempt >= attempts => return Err(e),
            Err(_) => {
                sleep(Duration::from_millis(100 * u64::from(attempt))).await;
                attempt += 1;
            }
        }
    }
}

// usage
let order = with_retry(3, async || repo.get(id).await).await?;
```

The `AsyncFn` traits cannot yet express "the returned future is `Send`". If the caller must `tokio::spawn` the result, keep the older shape: a generic `F: Fn() -> Fut` with `Fut: Future<Output = T> + Send`.

## Worked example: the order service with Axum

Axum 0.8 is the current major version. Two changes from 0.7 that trip up older tutorials: path parameters use `/{id}` and `/{*rest}` instead of `/:id` and `/*rest`, and custom extractors no longer need `#[async_trait]` because Axum now uses native async fn in traits.

```toml title="Cargo.toml (dependencies)"
[dependencies]
anyhow = "1"
axum = "0.8"
serde = { version = "1", features = ["derive"] }
serde_json = "1"
thiserror = "2"
tokio = { version = "1", features = ["full"] }
tower-http = { version = "0.7", features = ["trace"] }
tracing = "0.1"
tracing-subscriber = { version = "0.3", features = ["env-filter"] }
```

```mermaid
sequenceDiagram
    participant Client
    participant Router as Axum Router
    participant Trace as TraceLayer
    participant Handler as create_order
    participant Repo as OrderRepository
    Client->>Router: POST /orders (JSON)
    Router->>Trace: request span starts
    Trace->>Handler: State + Json extractors
    Handler->>Repo: insert(new).await
    Repo-->>Handler: Ok(Order)
    Handler-->>Trace: 201 Created + JSON
    Trace-->>Client: response, span closes
```

```rust title="src/main.rs (illustrative)"
use std::{collections::HashMap, sync::{Arc, Mutex}};

use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use tokio::net::TcpListener;
use tower_http::trace::TraceLayer;

// ---- domain ----

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct OrderId(pub u64);

/// Money in minor units (cents), never floating point.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Money(pub i64);

#[derive(Debug, Clone, Serialize)]
pub struct Order {
    pub id: OrderId,
    pub customer: String,
    pub total: Money,
}

#[derive(Debug, Deserialize)]
pub struct NewOrder {
    pub customer: String,
    pub total: Money,
}

// ---- repository ----

#[derive(Debug, thiserror::Error)]
pub enum RepoError {
    #[error("storage unavailable")]
    Unavailable,
}

pub trait OrderRepository: Send + Sync + 'static {
    fn get(&self, id: OrderId) -> impl Future<Output = Result<Option<Order>, RepoError>> + Send;
    fn insert(&self, new: NewOrder) -> impl Future<Output = Result<Order, RepoError>> + Send;
}

#[derive(Default)]
pub struct InMemoryRepo {
    orders: Mutex<HashMap<OrderId, Order>>,
}

impl OrderRepository for InMemoryRepo {
    async fn get(&self, id: OrderId) -> Result<Option<Order>, RepoError> {
        Ok(self.orders.lock().expect("lock poisoned").get(&id).cloned())
    }

    async fn insert(&self, new: NewOrder) -> Result<Order, RepoError> {
        let mut orders = self.orders.lock().expect("lock poisoned");
        let id = OrderId(orders.len() as u64 + 1);
        let order = Order { id, customer: new.customer, total: new.total };
        orders.insert(id, order.clone());
        Ok(order)
    }
}

// ---- HTTP layer ----

pub struct AppState<R> {
    repo: Arc<R>,
}

// Manual impl: derive(Clone) would wrongly require R: Clone.
impl<R> Clone for AppState<R> {
    fn clone(&self) -> Self {
        Self { repo: Arc::clone(&self.repo) }
    }
}

#[derive(Debug, thiserror::Error)]
pub enum ApiError {
    #[error("order {0} not found")]
    NotFound(u64),
    #[error("{0}")]
    Validation(&'static str),
    #[error(transparent)]
    Repo(#[from] RepoError),
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let status = match &self {
            ApiError::NotFound(_) => StatusCode::NOT_FOUND,
            ApiError::Validation(_) => StatusCode::UNPROCESSABLE_ENTITY,
            ApiError::Repo(_) => StatusCode::INTERNAL_SERVER_ERROR,
        };
        // Log server errors in full, but do not leak internals to the client.
        let message = if status.is_server_error() {
            tracing::error!(error = %self, "request failed");
            "internal error".to_owned()
        } else {
            self.to_string()
        };
        (status, Json(serde_json::json!({ "error": message }))).into_response()
    }
}

async fn get_order<R: OrderRepository>(
    State(state): State<AppState<R>>,
    Path(id): Path<u64>,
) -> Result<Json<Order>, ApiError> {
    state.repo.get(OrderId(id)).await?.map(Json).ok_or(ApiError::NotFound(id))
}

async fn create_order<R: OrderRepository>(
    State(state): State<AppState<R>>,
    Json(new): Json<NewOrder>,
) -> Result<(StatusCode, Json<Order>), ApiError> {
    if new.total.0 <= 0 {
        return Err(ApiError::Validation("total must be positive"));
    }
    let order = state.repo.insert(new).await?;
    Ok((StatusCode::CREATED, Json(order)))
}

pub fn router<R: OrderRepository>(repo: Arc<R>) -> Router {
    Router::new()
        .route("/orders", post(create_order::<R>))
        .route("/orders/{id}", get(get_order::<R>))
        .layer(TraceLayer::new_for_http())
        .with_state(AppState { repo })
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "info,tower_http=debug".into()),
        )
        .init();

    let app = router(Arc::new(InMemoryRepo::default()));
    let listener = TcpListener::bind("0.0.0.0:3000").await?;
    tracing::info!(addr = %listener.local_addr()?, "listening");

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal()) // defined in the shutdown section above
        .await?;
    Ok(())
}
```

What to notice:

- **State with `Arc`**: the router clones `AppState` for every request, so it holds an `Arc` and clones are cheap. Handlers are generic over `R`, which keeps the trait free of `dyn` and lets tests plug in a fake (see [Testing and tooling](/docs/programming-langauge/rust/testing-and-tooling)).
- **Extractors** (`State`, `Path`, `Json`) parse the request before your code runs. A body that fails to deserialise is rejected with a 4xx response automatically. The body-consuming extractor (`Json`) must be the last argument.
- **Errors**: handlers return `Result<_, ApiError>`, and `ApiError: IntoResponse` maps each variant to a status code in one place. `?` converts `RepoError` through `#[from]`.
- **Tracing**: `TraceLayer` opens a span per request; `RUST_LOG=debug` changes verbosity without a rebuild.
- **The std `Mutex` in `InMemoryRepo`** is fine because no `.await` happens while the guard is alive. A real implementation would use a connection pool such as `sqlx::PgPool`, which is already `Clone` and `Send + Sync`.

Try it:

```bash
cargo run
curl -s -X POST localhost:3000/orders -H 'content-type: application/json' \
  -d '{"customer":"contoso","total":4200}'
curl -s localhost:3000/orders/1
```

## Rust async compared with C# and Go

| Aspect | C# `async` / `await` | Go goroutines | Rust with Tokio |
| --- | --- | --- | --- |
| Start | Hot: runs when called | Starts at `go f()` | Lazy: runs only when awaited or spawned |
| Scheduling | Thread pool with continuations | Go runtime, M:N, preemptive | Cooperative tasks, yield only at `.await`; work stealing |
| Runtime | Built into .NET | Built into Go | A library you choose (Tokio for servers) |
| Cancellation | Cooperative `CancellationToken` passed down | `context.Context` passed down | Drop the future; `CancellationToken` for long-lived tasks |
| Blocking call inside async code | Starves the thread pool | Runtime adds threads for blocking syscalls | Stalls a worker; use `spawn_blocking` |
| Function colouring | Async all the way | None: any function can block | Async all the way |
| Data races | Possible; you add locks | Possible; the race detector helps at run time | Rejected at compile time through `Send` and `Sync` |
| Unhandled failure in background work | Unobserved task exception | A panic crashes the process | Panic captured in `JoinError` |

See [Async and await in C#](/docs/programming-langauge/c-sharp/async-await) and the [Go overview](/docs/programming-langauge/go/overview) for the other side of the comparison.

## Pitfalls

| Pitfall | Symptom | Fix |
| --- | --- | --- |
| Blocking in async code (`std::thread::sleep`, sync I/O, heavy CPU) | Latency spikes for unrelated requests; timers fire late | `tokio::time::sleep`, async APIs, `spawn_blocking` or `rayon` |
| Holding a `std::sync::MutexGuard` across `.await` | "future cannot be sent between threads safely" on `tokio::spawn`, or a deadlock on the current-thread runtime | Drop the guard before awaiting (scope it in a small sync method); Clippy's `await_holding_lock` catches it |
| Using `tokio::sync::Mutex` everywhere | Slower, and lock waits are not cancellation safe | `std::sync::Mutex` for plain data; async mutex only across `.await` |
| Unbounded channels | Memory grows until the process is killed when consumers fall behind | Bounded `mpsc::channel(n)` so producers feel backpressure |
| Non cancellation safe futures in a `select!` loop | Lost bytes or messages, duplicated writes | Pin the future outside the loop and poll `&mut fut`; check the docs' list |
| `select!` loop without `else` when all channels close | Panic: "all branches are disabled and there is no else branch" | Add `else => break` |
| Creating a future and never awaiting it | Work silently never happens | Treat `unused_must_use` warnings as errors |
| Dropping a `JoinHandle` and assuming the task stops | Background work continues after the request ends | `abort()`, a `JoinSet`, or a `CancellationToken` |
| Ignoring `JoinError` | Panics in tasks vanish | Await handles and log or propagate errors |
| Calling `block_on` inside async code (for example in a handler) | Panic: "Cannot start a runtime from within a runtime" | One runtime at the entry point; `.await` everywhere else |
| Copying Axum 0.7 examples | Panic at startup when the router is built: 0.8 rejects the old `/:id` syntax instead of silently changing behaviour | Use `/{id}` and `/{*rest}` |

## Checklist

- [ ] Async is used for I/O-bound concurrency, not to speed up CPU work.
- [ ] One runtime, created at the entry point with `#[tokio::main]` or a `Builder`.
- [ ] Libraries enable only the Tokio features they use.
- [ ] No blocking calls on worker threads; blocking work goes through `spawn_blocking` or `rayon`.
- [ ] No `std::sync::MutexGuard` lives across an `.await`; Clippy's `await_holding_lock` is enabled.
- [ ] Every channel is bounded unless there is a written reason.
- [ ] Every spawned task is joined, tracked in a `JoinSet`, or tied to a `CancellationToken`.
- [ ] Every outbound call has a timeout.
- [ ] Futures used in `select!` loops are cancellation safe, or pinned outside the loop.
- [ ] Shutdown handles SIGTERM and Ctrl+C, stops accepting work, drains, and finishes within the orchestrator's grace period.
- [ ] Public async traits declare `-> impl Future<Output = T> + Send` (or use `trait-variant`).
- [ ] HTTP errors go through one `IntoResponse` type that does not leak internal details.
- [ ] Request tracing is on, and log levels are controlled by `RUST_LOG`.

## References

- [Asynchronous Programming in Rust (the Async Book)](https://rust-lang.github.io/async-book/)
- [The Rust Programming Language, chapter 17: Async and await](https://doc.rust-lang.org/book/ch17-00-async-await.html)
- [`std::future::Future` API reference](https://doc.rust-lang.org/std/future/trait.Future.html)
- [`std::pin` module documentation](https://doc.rust-lang.org/std/pin/index.html)
- [Announcing `async fn` and return-position `impl Trait` in traits (Rust Blog)](https://blog.rust-lang.org/2023/12/21/async-fn-rpit-in-traits/)
- [Announcing Rust 1.85.0 and Rust 2024 (Rust Blog)](https://blog.rust-lang.org/2025/02/20/Rust-1.85.0/)
- [Announcing Rust 1.100.0 (Rust Blog)](https://blog.rust-lang.org/2026/11/12/Rust-1.100.0/)
- [Tokio tutorial](https://tokio.rs/tokio/tutorial)
- [Tokio: graceful shutdown](https://tokio.rs/tokio/topics/shutdown)
- [Tokio repository README (MSRV and LTS policy)](https://github.com/tokio-rs/tokio)
- [`tokio::select!` documentation, including cancellation safety](https://docs.rs/tokio/latest/tokio/macro.select.html)
- [`tokio::sync::Mutex` documentation](https://docs.rs/tokio/latest/tokio/sync/struct.Mutex.html)
- [`tokio::task::JoinSet` documentation](https://docs.rs/tokio/latest/tokio/task/struct.JoinSet.html)
- [`tokio::task::spawn_blocking` documentation](https://docs.rs/tokio/latest/tokio/task/fn.spawn_blocking.html)
- [`tokio_util::sync::CancellationToken` documentation](https://docs.rs/tokio-util/latest/tokio_util/sync/struct.CancellationToken.html)
- [Announcing axum 0.8.0 (Tokio Blog)](https://tokio.rs/blog/2025-01-01-announcing-axum-0-8-0)
- [axum CHANGELOG (0.8.0: the old path syntax panics, #2645)](https://github.com/tokio-rs/axum/blob/main/axum/CHANGELOG.md)
- [axum documentation](https://docs.rs/axum/latest/axum/)
- [axum graceful shutdown example](https://github.com/tokio-rs/axum/tree/main/examples/graceful-shutdown)
- [Clippy lint list (see `await_holding_lock`)](https://clippy.rust-lang.org/master/index.html)
- [async-std repository (discontinued notice)](https://github.com/async-rs/async-std)
- [Async: What is blocking? (Alice Ryhl, Tokio maintainer)](https://ryhl.io/blog/async-what-is-blocking/)
