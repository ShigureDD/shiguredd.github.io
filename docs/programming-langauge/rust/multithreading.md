---
sidebar_position: 6
description: Multithreading in Rust with std::thread, Send and Sync, Arc with Mutex, RwLock and atomics, mpsc channels, scoped threads, OnceLock and LazyLock, and data parallelism with Rayon, plus when to use Tokio instead.
author: ShigureDD
tags:
  - Rust
  - Memory Safety
  - Performance
keywords:
  - rust multithreading
  - std thread spawn joinhandle
  - send and sync
  - arc mutex rwlock
  - rust atomics ordering
  - mutex poisoning
  - mpsc channel
  - thread scope
  - oncelock lazylock
  - rayon par_iter
last_update:
  date: 2026/12/24 GMT+8
  author: ShigureDD
---

# Multithreading in Rust

Rust gives you OS threads from the standard library and a type system that refuses to compile most data races. This page walks through the tools in the order you usually reach for them: plain threads, the `Send` and `Sync` rules, shared state, channels, scoped threads, one-time initialisation and finally data parallelism with the [Rayon](https://docs.rs/rayon/latest/rayon/) crate.

It builds on [Ownership, borrowing and lifetimes](/docs/programming-langauge/rust/ownership-and-borrowing). For I/O-bound work with many connections, read [Async Rust with Tokio](/docs/programming-langauge/rust/async-tokio) instead.

Checked against the official docs in December 2026 (Rust 1.100, edition 2024, rayon 1.12). All examples ran on the Rust Playground (stable 1.100.1, edition 2024).

## When threads are the right tool

Use threads for **CPU-bound work** that can be split (parsing many files, hashing, image processing), for **a few long-running background jobs** (a metrics flusher, a queue worker) and for **blocking APIs** you cannot make async (some database drivers, FFI calls). Threads are a poor fit for thousands of mostly idle network connections. Each OS thread has its own stack and a scheduling cost; async tasks are much cheaper there.

## Spawning threads

`std::thread::spawn` starts an OS thread and returns a `JoinHandle<T>`. Calling `join()` waits for the thread and returns its result. The closure must be `Send + 'static`, so it cannot borrow local variables. Use a `move` closure to transfer ownership into the thread.

`thread::available_parallelism()` (stable since Rust 1.59) estimates how many threads can usefully run at once. On Linux it respects cgroup CPU quotas (cgroup v2 since Rust 1.61, cgroup v1 since 1.64), which matters in containers.

```rust
use std::thread;

fn main() {
    let workers = thread::available_parallelism().map(|n| n.get()).unwrap_or(1);
    println!("available parallelism: {workers}");

    // A thread that takes ownership of `name` and returns a value.
    let name = String::from("report");
    let handle = thread::spawn(move || format!("{name} done"));
    println!("{}", handle.join().expect("worker thread panicked"));

    // Several named threads, each summing its own chunk.
    let handles: Vec<thread::JoinHandle<u64>> = (0..4u64)
        .map(|i| {
            thread::Builder::new()
                .name(format!("worker-{i}"))
                .spawn(move || {
                    println!("{} sums chunk {i}", thread::current().name().unwrap_or("unnamed"));
                    (i * 1_000..(i + 1) * 1_000).sum::<u64>()
                })
                .expect("failed to spawn thread")
        })
        .collect();

    let total: u64 = handles.into_iter().map(|h| h.join().expect("worker panicked")).sum();
    println!("total = {total}"); // 7998000
}
```

Gotchas:

- Without `move`, the compiler rejects the closure with E0373 ("closure may outlive the current function"), because the thread could outlive the local it borrows.
- Dropping a `JoinHandle` detaches the thread. When `main` returns, the process exits and detached threads are killed mid-work. Join what matters.
- With the default `panic = "unwind"`, a panic inside a thread does not crash the process. It surfaces as `Err` from `join()`. Calling `expect` on that result re-raises it in the caller. With `panic = "abort"` in the Cargo profile, the whole process aborts instead.
- `available_parallelism` is an estimate. The docs warn it can overcount or undercount (affinity masks, sandboxing) and it ignores thread limits set by `ulimit`. Always have a fallback.

## Send and Sync: how the compiler stops data races

Two marker traits, implemented automatically, decide what may cross a thread boundary:

- **`Send`**: ownership of the value can move to another thread.
- **`Sync`**: a shared reference `&T` can be used from several threads at once.

`thread::spawn` requires `F: FnOnce() -> T + Send + 'static` and `T: Send + 'static`. If a closure captures something that is not `Send`, such as `Rc<T>` (non-atomic reference count) or a `MutexGuard`, the program does not compile. The full table of common types is on the [ownership and borrowing page](/docs/programming-langauge/rust/ownership-and-borrowing).

```rust
use std::sync::{Arc, Mutex};

fn assert_send<T: Send>() {}
fn assert_sync<T: Sync>() {}

fn main() {
    // Compile-time checks: these lines only compile because the types are thread-safe.
    assert_send::<Arc<String>>();
    assert_sync::<Arc<String>>();
    assert_send::<Mutex<Vec<u8>>>();
    assert_sync::<Mutex<Vec<u8>>>();
    // assert_send::<std::rc::Rc<String>>(); // uncomment to see E0277
    println!("all thread-safety checks passed at compile time");
}
```

Pass an `Rc` to `thread::spawn` (or uncomment the line above) and the build fails with E0277: "`Rc<String>` cannot be sent between threads safely". The fix is `Arc`, never `unsafe impl Send`.

## Shared state

### `Arc<Mutex<T>>`

`Arc` gives several threads ownership of the same value. `Mutex` makes sure only one of them touches the inside at a time. `lock()` returns a guard; the lock is released when the guard is dropped.

```rust
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::thread;

fn main() {
    let counts: Arc<Mutex<HashMap<String, u32>>> = Arc::new(Mutex::new(HashMap::new()));
    let words = ["apple", "pear", "apple", "fig", "pear", "apple"];

    let handles: Vec<_> = words.iter()
        .map(|&word| {
            let counts = Arc::clone(&counts);
            thread::spawn(move || {
                let mut map = counts.lock().unwrap();
                *map.entry(word.to_string()).or_insert(0) += 1;
            }) // `map` (the guard) is dropped here, so the lock is released
        })
        .collect();

    for h in handles {
        h.join().unwrap();
    }

    let map = counts.lock().unwrap();
    let mut entries: Vec<_> = map.iter().collect();
    entries.sort();
    println!("{entries:?}"); // [("apple", 3), ("fig", 1), ("pear", 2)]
}
```

Gotchas:

- Keep the guard's scope short. Do slow work (I/O, heavy computation) before taking the lock or after dropping it.
- Locking two mutexes in different orders in different threads deadlocks. Pick one global order.
- Never hold a `std::sync::MutexGuard` across `.await`. See [Async Rust with Tokio](/docs/programming-langauge/rust/async-tokio).

### Mutex poisoning

If a thread panics while holding a lock, the mutex becomes **poisoned**: later `lock()` calls return `Err(PoisonError)`, because the data may be half-updated. The `unwrap()` in most code deliberately propagates that panic. When you can repair or ignore the state, `PoisonError::into_inner` gives you the guard anyway, and `Mutex::clear_poison` (stable since Rust 1.77) resets the flag.

```rust
use std::sync::{Arc, Mutex};
use std::thread;

fn main() {
    let balance = Arc::new(Mutex::new(100_i64));

    let b = Arc::clone(&balance);
    let result = thread::spawn(move || {
        let mut guard = b.lock().unwrap();
        *guard -= 30;
        if *guard < 100 {
            panic!("crash while holding the lock"); // poisons the mutex
        }
    })
    .join();
    assert!(result.is_err()); // the panic surfaces here

    // lock() now returns Err(PoisonError); into_inner recovers the guard anyway.
    let value = *balance.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    println!("poisoned: {}, balance = {value}", balance.is_poisoned()); // true, 70

    balance.clear_poison();
    println!("still poisoned: {}", balance.is_poisoned()); // false
}
```

The panic message from the worker thread is printed to stderr; that is expected. Poisoning is advisory: it tells you an invariant might be broken, it does not fix anything. An `RwLock` is poisoned only if a thread panics while holding the write lock; a panicking reader does not poison it.

### `RwLock` and atomics

`RwLock` allows many readers or one writer. It helps when reads dominate and each read holds the lock for a while; for tiny critical sections a `Mutex` is often just as fast. Atomics such as `AtomicUsize` and `AtomicBool` handle a single integer or flag without any lock.

```rust
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, RwLock};
use std::thread;
use std::time::Duration;

static READY: AtomicBool = AtomicBool::new(false);
static DATA: AtomicUsize = AtomicUsize::new(0);

fn main() {
    // RwLock: many readers at once, writers get exclusive access.
    let config = Arc::new(RwLock::new(String::from("v1")));
    let reads = Arc::new(AtomicUsize::new(0));

    let mut handles = Vec::new();
    for _ in 0..4 {
        let (config, reads) = (Arc::clone(&config), Arc::clone(&reads));
        handles.push(thread::spawn(move || {
            for _ in 0..1_000 {
                assert!(config.read().unwrap().starts_with('v')); // shared read lock
                reads.fetch_add(1, Ordering::Relaxed); // a counter needs no ordering
            }
        }));
    }
    *config.write().unwrap() = String::from("v2"); // exclusive, released at end of statement
    for h in handles {
        h.join().unwrap();
    }
    println!("config = {}, reads = {}", config.read().unwrap(), reads.load(Ordering::Relaxed));

    // Release/Acquire: publish DATA, then signal READY.
    let producer = thread::spawn(|| {
        DATA.store(42, Ordering::Relaxed);
        READY.store(true, Ordering::Release); // writes above become visible to an Acquire load
    });
    let consumer = thread::spawn(|| {
        while !READY.load(Ordering::Acquire) {
            thread::sleep(Duration::from_millis(1));
        }
        println!("data = {}", DATA.load(Ordering::Relaxed)); // guaranteed 42
    });
    producer.join().unwrap();
    consumer.join().unwrap();
}
```

| `Ordering` | Use it for |
| --- | --- |
| `Relaxed` | Counters and statistics where only the value itself matters |
| `Release` (store) with `Acquire` (load) | Publishing data: everything written before the `Release` store is visible after the matching `Acquire` load |
| `AcqRel` | Read-modify-write operations (`fetch_add`, `compare_exchange`) that both consume and publish |
| `SeqCst` | One global order for all `SeqCst` operations. The strongest choice; start here when unsure, then move to the weakest `Ordering` that is still correct |

Gotchas:

- Atomics protect one value. Two atomics updated separately are not one consistent snapshot; use a `Mutex` for multi-field invariants.
- Writer starvation with `RwLock` depends on the OS implementation. The docs make no fairness guarantee.

## Message passing with `mpsc`

The Book quotes a slogan from the Go documentation: "Do not communicate by sharing memory; instead, share memory by communicating." `std::sync::mpsc` is a multi-producer, single-consumer channel. Clone the `Sender` once per producer. `mpsc::channel()` is unbounded; `mpsc::sync_channel(n)` is bounded and blocks senders when full, which gives you backpressure. `Sender` is also `Sync` since Rust 1.72.

```rust
use std::sync::mpsc;
use std::thread;

fn main() {
    let (tx, rx) = mpsc::channel::<String>();

    let mut producers = Vec::new();
    for id in 0..3 {
        let tx = tx.clone(); // one Sender per producer
        producers.push(thread::spawn(move || {
            for n in 0..2 {
                tx.send(format!("producer {id} message {n}")).unwrap();
            }
        })); // this clone is dropped when the thread finishes
    }
    drop(tx); // drop the original, or the loop below never ends

    for msg in rx {
        println!("{msg}"); // six messages, order varies between runs
    }

    for p in producers {
        p.join().unwrap();
    }
}
```

Gotchas:

- Iterating the `Receiver` ends only when **every** `Sender` is dropped. Forgetting `drop(tx)` on the original is the classic hang.
- `send` returns `Err` once the receiver is gone. Decide whether that means "stop" or "bug".
- An unbounded channel with a slow consumer grows without limit. Prefer `sync_channel` for pipelines.
- For multiple consumers, use a crate such as `crossbeam-channel`, or share a `Receiver` behind a `Mutex`.

## Scoped threads

`std::thread::scope` (stable since Rust 1.63) joins every thread spawned inside it before it returns. Because of that guarantee, scoped threads can borrow local data: no `Arc`, no `'static` requirement, no cloning.

```rust
use std::thread;

fn main() {
    let mut scores = vec![3, 1, 4, 1, 5, 9, 2, 6];
    let label = String::from("scores");

    let (left, right) = scores.split_at_mut(4);
    let label_len = thread::scope(|s| {
        s.spawn(move || left.sort()); // each thread gets its own &mut half
        s.spawn(move || right.sort());
        let len = s.spawn(|| label.len()); // shared borrow of a local
        len.join().unwrap()
    }); // all threads spawned in the scope are joined here

    println!("{label_len} {scores:?}"); // 6 [1, 1, 3, 4, 2, 5, 6, 9]
}
```

Gotchas:

- If an automatically joined thread panicked, `scope` itself panics. Join the handle yourself inside the scope to handle the error.
- The borrow rules still apply: two threads cannot both get `&mut` to the same data. Split it first (`split_at_mut`, `chunks_mut`).

## One-time initialisation: `OnceLock` and `LazyLock`

Global state that is computed once and then only read is common: a lookup table, a compiled regex, a config value. The standard library now covers what `lazy_static` and `once_cell` used to:

- `OnceLock<T>` (stable since Rust 1.70): an empty cell you fill once at run time with `set` or `get_or_init`.
- `LazyLock<T>` (stable since Rust 1.80): a value built by a closure on first access.

Both are thread-safe. If several threads race to initialise, only one closure runs and the others wait.

```rust
use std::collections::HashMap;
use std::sync::{LazyLock, OnceLock};
use std::thread;

// Built on first access, exactly once, from whichever thread gets there first.
static COUNTRY_CODES: LazyLock<HashMap<&'static str, &'static str>> = LazyLock::new(|| {
    println!("building lookup table");
    HashMap::from([("HK", "Hong Kong"), ("SG", "Singapore"), ("JP", "Japan")])
});

// Set once at run time, for values only known after startup.
static APP_NAME: OnceLock<String> = OnceLock::new();

fn main() {
    APP_NAME.set(String::from("order-service")).expect("APP_NAME already set");

    let handles: Vec<_> = ["HK", "SG", "JP"]
        .into_iter()
        .map(|code| {
            thread::spawn(move || {
                let app = APP_NAME.get().expect("APP_NAME not set");
                println!("[{app}] {code} = {}", COUNTRY_CODES[code]);
            })
        })
        .collect();

    for h in handles {
        h.join().unwrap();
    }
}
```

Gotchas:

- If the `LazyLock` closure panics, the lock is poisoned and every later access panics too. Unlike a `Mutex`, there is no `into_inner` style recovery. Keep initialisers simple and infallible.
- Static items never run `Drop` at program exit, so do not rely on a static's destructor to flush files or close connections.
- Global mutable state is still global state. Prefer passing values explicitly; use these for read-mostly data.

## Data parallelism with Rayon

Rayon turns a sequential iterator into a parallel one, usually by changing `iter()` to `par_iter()`. It runs a global work-stealing thread pool and splits the work for you. Add it to `Cargo.toml` (rayon 1.12 needs Rust 1.80 or newer):

```toml
[dependencies]
rayon = "1.12"
```

```rust
use rayon::prelude::*;

fn is_prime(n: u64) -> bool {
    if n < 2 {
        return false;
    }
    (2u64..).take_while(|d| d * d <= n).all(|d| n % d != 0)
}

fn main() {
    let numbers: Vec<u64> = (1..=200_000).collect();

    let parallel = numbers.par_iter().filter(|&&n| is_prime(n)).count();
    let sum_of_squares: u64 = numbers.par_iter().map(|&n| n * n).sum();

    println!("threads in pool: {}", rayon::current_num_threads());
    println!("primes up to 200000: {parallel}");
    println!("sum of squares: {sum_of_squares}");
}
```

Gotchas:

- The pool size comes from the `RAYON_NUM_THREADS` environment variable, otherwise the number of logical CPUs. The docs say this default may change; call `rayon::ThreadPoolBuilder::new().num_threads(n).build_global()` once at startup if you need a fixed number.
- Parallelism has overhead. For small inputs or cheap per-item work, the sequential version can be faster. Measure.
- Do not lock a shared `Mutex` inside `par_iter`; the threads will queue on it. Use `map` then `sum`, `reduce`, `fold` or `collect`.
- Do not block (network, sleep) inside Rayon tasks. It starves the pool.

### Rayon or Tokio?

They solve different problems. Rayon is for **CPU-bound** work: keep every core busy until the job is done. Tokio is for **I/O-bound** work: thousands of tasks that mostly wait on sockets and timers. Inside a Tokio service, do not run heavy computation on the async worker threads. Use `tokio::task::spawn_blocking` for short blocking calls, or hand CPU-heavy work to Rayon and send the result back over a `tokio::sync::oneshot` channel. Details are on the [Tokio page](/docs/programming-langauge/rust/async-tokio).

## Which tool when

| Need | Use | Why |
| --- | --- | --- |
| Run a background job and get its result | `thread::spawn` and `JoinHandle` | Simplest; owns its data |
| Borrow local data from worker threads | `thread::scope` | Threads are joined before the borrow ends |
| Many threads update one structure | `Arc<Mutex<T>>` | One writer at a time, easy to reason about |
| Mostly reads, rare writes, longer reads | `Arc<RwLock<T>>` | Readers run in parallel |
| One counter or flag | `AtomicUsize`, `AtomicBool` | No lock; pick the weakest correct `Ordering` |
| Pipeline of stages, producers and one consumer | `mpsc::channel` or `mpsc::sync_channel` | Ownership moves with the message; no shared state |
| Read-only global built once | `LazyLock` or `OnceLock` | Thread-safe one-time initialisation in std |
| Split a big CPU-bound collection job | Rayon `par_iter` | Work stealing, minimal code change |
| Many concurrent network connections | Tokio | Cheap tasks instead of OS threads |

## Common pitfalls

| Pitfall | Symptom | Fix |
| --- | --- | --- |
| Forgetting `move` on a spawned closure | E0373, closure may outlive the current function | Add `move`, or use `thread::scope` to borrow |
| `Rc` sent to a thread | E0277, cannot be sent between threads safely | `Arc`, or a channel |
| `RefCell` shared between threads, for example `Arc<RefCell<T>>` | E0277, cannot be shared between threads safely (`RefCell<T>` is `Send` when `T: Send`, so moving it is fine, but it is not `Sync`) | `Arc<Mutex<T>>` or `Arc<RwLock<T>>` |
| Inconsistent lock order | Program hangs with no error | One global lock order, or a single lock |
| Original `Sender` never dropped | Receiver loop never ends | `drop(tx)` after cloning for producers |
| `Relaxed` used to publish data | Rare, platform-dependent wrong reads | `Release` store with `Acquire` load |
| `unsafe impl Send` to silence the compiler | Data races, undefined behaviour | Fix the type instead: `Arc`, `Mutex`, channel |

## References

- [The Book: Using threads to run code simultaneously](https://doc.rust-lang.org/book/ch16-01-threads.html)
- [The Book: Using message passing to transfer data between threads](https://doc.rust-lang.org/book/ch16-02-message-passing.html)
- [The Book: Shared-state concurrency](https://doc.rust-lang.org/book/ch16-03-shared-state.html)
- [The Book: Extensible concurrency with Send and Sync](https://doc.rust-lang.org/book/ch16-04-extensible-concurrency-sync-and-send.html)
- [std::thread::spawn](https://doc.rust-lang.org/std/thread/fn.spawn.html)
- [std::thread::available_parallelism](https://doc.rust-lang.org/std/thread/fn.available_parallelism.html)
- [std::thread::scope](https://doc.rust-lang.org/std/thread/fn.scope.html)
- [std::sync::Mutex (poisoning)](https://doc.rust-lang.org/std/sync/struct.Mutex.html)
- [std::sync::RwLock](https://doc.rust-lang.org/std/sync/struct.RwLock.html)
- [std::sync::atomic::Ordering](https://doc.rust-lang.org/std/sync/atomic/enum.Ordering.html)
- [std::sync::mpsc](https://doc.rust-lang.org/std/sync/mpsc/index.html)
- [std::sync::OnceLock](https://doc.rust-lang.org/std/sync/struct.OnceLock.html)
- [std::sync::LazyLock](https://doc.rust-lang.org/std/sync/struct.LazyLock.html)
- [The Rustonomicon: Send and Sync](https://doc.rust-lang.org/nomicon/send-and-sync.html)
- [Announcing Rust 1.63.0 (scoped threads)](https://blog.rust-lang.org/2022/08/11/Rust-1.63.0/)
- [Announcing Rust 1.70.0 (OnceLock)](https://blog.rust-lang.org/2023/06/01/Rust-1.70.0/)
- [Announcing Rust 1.77.0 (Mutex::clear_poison)](https://blog.rust-lang.org/2024/03/21/Rust-1.77.0/)
- [Announcing Rust 1.80.0 (LazyLock)](https://blog.rust-lang.org/2024/07/25/Rust-1.80.0/)
- [Rust release notes (RELEASES.md)](https://github.com/rust-lang/rust/blob/main/RELEASES.md)
- [rayon crate documentation](https://docs.rs/rayon/latest/rayon/)
- [rayon::ThreadPoolBuilder](https://docs.rs/rayon/latest/rayon/struct.ThreadPoolBuilder.html)
- [tokio::task::spawn_blocking](https://docs.rs/tokio/latest/tokio/task/fn.spawn_blocking.html)
