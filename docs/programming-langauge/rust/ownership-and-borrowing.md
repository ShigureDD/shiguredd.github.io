---
sidebar_position: 2
description: Ownership, borrowing and lifetimes in Rust for engineers coming from GC languages, with smart pointers, Send and Sync, fixes for common borrow checker errors and safe use of unsafe.
author: ShigureDD
tags:
  - Rust
  - Memory Safety
keywords:
  - rust ownership
  - rust borrowing
  - rust lifetimes
  - borrow checker errors
  - E0382 E0499 E0502 E0505 E0597 E0716
  - rc refcell arc mutex
  - send and sync
  - unsafe rust miri
last_update:
  date: 2026/12/20 GMT+8
  author: ShigureDD
---

# Ownership, borrowing and lifetimes

Ownership is how Rust manages memory without a garbage collector. Every value has exactly one owner; when the owner goes out of scope the value is freed, deterministically. Code that wants to use a value without owning it **borrows** it through a reference, and the compiler's **borrow checker** proves at compile time that no reference outlives the value or aliases a mutation.

This is the part of Rust that feels foreign coming from C#, Go, Python or TypeScript, and the part that pays for itself: use after free, double free, iterator invalidation and data races become compile errors. The examples continue the order service from the [Rust overview](/docs/programming-langauge/rust/overview) (`Order`, `OrderLine`, `Money`, `OrderId`).

Checked against the official docs in December 2026 (Rust 1.100, edition 2024).

## When this matters and when it does not

- **It matters** whenever you design a struct, a function signature or an API boundary: decide who owns the data and who only looks at it. Getting this right early is what makes Rust code pleasant later.
- **It matters less** inside a function body. Non-lexical lifetimes make most local borrowing "just work".
- **Do not** reach for explicit lifetimes, `Rc<RefCell<T>>` or `unsafe` as a first move. Most borrow checker errors are fixed by reordering code, borrowing for a shorter time, or owning the data.

## The three ownership rules

From [the Book](https://doc.rust-lang.org/book/ch04-01-what-is-ownership.html):

1. Each value in Rust has an owner.
2. There can only be one owner at a time.
3. When the owner goes out of scope, the value will be dropped.

```rust
fn main() {
    let sku = String::from("SKU-001"); // `sku` owns a heap buffer
    let moved = sku;                   // ownership moves to `moved`; `sku` is now unusable
    println!("{moved}");
} // `moved` goes out of scope: the String's buffer is freed here, exactly once
```

### Stack and heap

A `String` is three words on the stack (pointer, length, capacity) that point to a buffer on the heap. Assigning or passing it by value copies those three words and **invalidates the source**, so only one variable can free the buffer. That is a move: cheap, and no deep copy.

| Kind | Examples | On assignment or pass by value |
| --- | --- | --- |
| `Copy` types | Integers, `bool`, `char`, `f64`, shared references `&T`, tuples and arrays of `Copy` types, your own `#[derive(Clone, Copy)]` types like `Money` | Bitwise copy; the source stays usable |
| Move-only types | `String`, `Vec<T>`, `Box<T>`, `HashMap<K, V>`, `Order` | Move; the source becomes unusable |
| Explicit `.clone()` | Any `Clone` type | Deep (or reference-counted) copy that you can see in the code |

A type can be `Copy` only if all its fields are `Copy` and it has no `Drop` implementation. That is why `Money(u64)` derives `Copy` and `Order` (which holds a `Vec`) does not.

Coming from C# or Go: assignment of a struct that owns heap data does not create a second reference to the same object (C# class) or a shallow copy that shares the backing array (Go slice). It transfers responsibility.

### Ownership across function calls

```mermaid
sequenceDiagram
    participant main
    participant validate
    participant save
    main->>validate: shared borrow of order
    validate-->>main: Result, borrow ends
    main->>save: order moved
    Note over main: order is no longer usable here
    save-->>main: Ok
    Note over save: order is stored or dropped inside save
```

```rust
fn validate(order: &Order) -> Result<Money, OrderError> { /* reads only */ todo!() }
fn save(order: Order) -> Result<(), OrderError> { /* takes ownership */ todo!() }

fn place(order: Order) -> Result<Money, OrderError> {
    let total = validate(&order)?; // lend it
    save(order)?;                  // give it away
    Ok(total)                      // using `order` here would be E0382
}
```

Choose parameter types by what the function needs:

| Parameter | Meaning | Use when |
| --- | --- | --- |
| `order: &Order` | Read-only borrow | The function only reads (most functions) |
| `order: &mut Order` | Exclusive, mutable borrow | The function modifies in place |
| `order: Order` | Takes ownership | The function stores, consumes or sends the value elsewhere |
| `sku: &str` instead of `&String` | Borrow of string data | Accepts `String`, literals and slices alike |
| `lines: &[OrderLine]` instead of `&Vec<OrderLine>` | Borrow of a slice | Accepts vectors, arrays and sub-slices |

## Drop and RAII

When a value goes out of scope Rust calls its destructor (`Drop::drop`) and then drops its fields. Files, sockets, locks and database connections release themselves this way, so there is no `using`, `defer` or `finally` to forget. Local variables are dropped in reverse order of declaration; struct fields are dropped in declaration order ([Reference: destructors](https://doc.rust-lang.org/reference/destructors.html)).

```rust
struct Timer {
    name: &'static str,
    started: std::time::Instant,
}

impl Drop for Timer {
    fn drop(&mut self) {
        println!("{} took {:?}", self.name, self.started.elapsed());
    }
}

fn place_order_timed(order: Order) -> Result<Money, OrderError> {
    let _timer = Timer { name: "place_order", started: std::time::Instant::now() };
    place(order) // the timer prints on every exit path, including `?` and panics that unwind
}
```

Note `_timer`, not `_`: `let _ = value;` drops the value immediately.

For one-off cleanup without a new type, Rust 1.100 stabilised `std::mem::DropGuard`, which runs a closure when dropped unless you call `DropGuard::dismiss`. This makes all-or-nothing updates easy (requires Rust 1.100 or later):

```rust
use std::mem::DropGuard;

/// Append all lines, or none of them if any line is invalid.
fn add_lines(order: &mut Order, new_lines: Vec<OrderLine>) -> Result<(), OrderError> {
    let before = order.lines.len();
    let mut lines = DropGuard::new(&mut order.lines, move |lines| lines.truncate(before));
    for line in new_lines {
        if line.quantity == 0 {
            return Err(OrderError::ZeroQuantity); // guard drops here and rolls back
        }
        lines.push(line);
    }
    DropGuard::dismiss(lines); // success: keep the new lines
    Ok(())
}
```

## Borrowing

A reference borrows a value without taking ownership ([the Book: references and borrowing](https://doc.rust-lang.org/book/ch04-02-references-and-borrowing.html)).

| | Shared reference `&T` | Exclusive reference `&mut T` |
| --- | --- | --- |
| How many at once | Any number | Exactly one |
| Can mutate through it | No (except interior mutability, below) | Yes |
| Coexists with the other kind | No | No |
| Is `Copy` | Yes | No (it is moved or reborrowed) |

This is the **aliasing XOR mutability** rule: at any point a value can be aliased (many readers) or mutated (one writer), never both. It is what rules out iterator invalidation and data races.

```mermaid
flowchart TD
    Q{"Does the code need to mutate the value?"}
    Q -->|No| S["Take any number of shared borrows"]
    Q -->|Yes| X["Take one exclusive borrow, and no shared borrows may be live"]
    S --> E["Borrows end after their last use (NLL)"]
    X --> E
```

### Non-lexical lifetimes

Since Rust 2018 (and for all editions since Rust 1.63), the borrow checker uses non-lexical lifetimes (NLL): a borrow lasts until its **last use**, not until the end of the enclosing block ([Rust blog](https://blog.rust-lang.org/2022/08/05/nll-by-default/)).

```rust
let mut order = sample_order();
let first = &order.lines[0];   // shared borrow starts
println!("{}", first.sku);     // last use: shared borrow ends here
order.lines.push(extra_line()); // fine: no live shared borrow
```

## Lifetimes

A lifetime is the compiler's name for the region of code where a reference is valid. Lifetimes never change how long a value lives; they only describe relationships so the compiler can check them.

### Elision rules

Most signatures need no annotations because of three elision rules ([Reference: lifetime elision](https://doc.rust-lang.org/reference/lifetime-elision.html)):

1. Each elided lifetime in the parameters becomes a distinct lifetime parameter.
2. If there is exactly one input lifetime, it is assigned to all elided output lifetimes.
3. If there are multiple input lifetimes but one of them is `&self` or `&mut self`, the lifetime of `self` is assigned to all elided output lifetimes.

```rust
// Rule 2: the returned &str borrows from `order`.
fn first_sku(order: &Order) -> Option<&str> {
    order.lines.first().map(|line| line.sku.as_str())
}

impl Order {
    // Rule 3: the result borrows from `self`, not from `prefix`.
    fn line_with_prefix(&self, prefix: &str) -> Option<&OrderLine> {
        self.lines.iter().find(|line| line.sku.starts_with(prefix))
    }
}
```

### Explicit annotations

When the output could borrow from more than one input, you must say which. This does not compile (E0106, missing lifetime specifier):

```rust
fn larger_order(a: &Order, b: &Order) -> &Order { /* ... */ }
```

The fix ties both inputs and the output to one lifetime `'a`: the result is valid only while both arguments are.

```rust
fn larger_order<'a>(a: &'a Order, b: &'a Order) -> &'a Order {
    if a.lines.len() >= b.lines.len() { a } else { b }
}
```

### Structs that hold references

A struct that stores a reference needs a lifetime parameter, and it cannot outlive the data it points to.

```rust
/// A cheap, read-only view used while rendering a response.
pub struct OrderSummary<'a> {
    pub id: OrderId,
    pub top_sku: &'a str,
}

pub fn summarise(order: &Order) -> Option<OrderSummary<'_>> {
    let top = order.lines.iter().max_by_key(|line| line.quantity)?;
    Some(OrderSummary { id: order.id, top_sku: &top.sku })
}
```

This is fine for short-lived views (parsers, iterators, render helpers). For anything long-lived, such as application state, caches, or values sent across threads or `.await` points, **own the data** (`String`, `Vec<T>`, `Arc<T>`). Lifetimes in long-lived structs spread to every type that contains them.

### 'static misconceptions

- `&'static str` is a reference valid for the whole program, such as a string literal.
- The bound `T: 'static` means "`T` contains no non-static borrows". Every type that holds no non-`'static` references satisfies it: `String`, `Vec<Order>` and `Order` are all `'static`, but a struct holding a `&'a str` with a shorter `'a` is not. It does **not** mean the value lives forever.
- `thread::spawn` and `tokio::spawn` require `'static` because the new task may outlive the caller. Pass owned data (`move` closures, `Arc`), not references to locals.

```rust
fn audit_in_background<T: std::fmt::Debug + Send + 'static>(value: T) {
    std::thread::spawn(move || println!("audit: {value:?}"));
}

let order = sample_order();
audit_in_background(order.clone()); // fine: Order owns its data
// audit_in_background(&order);     // does not compile: `order` does not live long enough
```

See [Rust by Example: static](https://doc.rust-lang.org/rust-by-example/scope/lifetime/static_lifetime.html).

## Smart pointers

Smart pointers own their data and add a capability ([the Book: smart pointers](https://doc.rust-lang.org/book/ch15-00-smart-pointers.html)).

| Type | Gives you | Thread-safe | Typical use |
| --- | --- | --- | --- |
| `Box<T>` | Single owner, value on the heap | If `T` is | Recursive types, large values, `Box<dyn Trait>` |
| `Rc<T>` | Shared ownership, reference counted | No | Graphs and trees inside one thread |
| `Arc<T>` | Shared ownership, atomic reference count | Yes | Shared state across threads and async tasks |
| `Cell<T>` | Mutation through `&self` by copying values in and out | No | Counters, flags (`Copy` data) |
| `RefCell<T>` | Mutation through `&self`, borrow rules checked at run time | No | Test fakes, caches inside one thread |
| `Mutex<T>` | Exclusive access through a lock | Yes | Shared mutable state across threads |
| `RwLock<T>` | Many readers or one writer | Yes | Read-heavy shared state |
| `Cow<'a, T>` | Borrow when possible, clone only when needed | If `T` is | Functions that usually return their input unchanged |

Decision guide:

| You need | Reach for |
| --- | --- |
| One owner, nothing special | A plain value or `Box<T>` |
| Many owners in one thread, read-only | `Rc<T>` |
| Many owners across threads or tasks, read-only | `Arc<T>` |
| Many owners across threads, with mutation | `Arc<Mutex<T>>` or `Arc<RwLock<T>>` (in async code see [Tokio's guidance](/docs/programming-langauge/rust/async-tokio)) |
| Mutation through `&self` in one thread | `Cell<T>` for `Copy` data, `RefCell<T>` otherwise |
| Avoid an allocation on the common path | `Cow<'_, str>` or `Cow<'_, [T]>` |

### Arc and Mutex: a shared in-memory repository

```rust
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::thread;

fn main() {
    let repo: Arc<Mutex<HashMap<OrderId, Order>>> = Arc::new(Mutex::new(HashMap::new()));

    let handles: Vec<_> = (1..=4)
        .map(|n| {
            let repo = Arc::clone(&repo); // bump the count, do not deep-copy
            thread::spawn(move || {
                let order = Order { id: OrderId(n), lines: Vec::new(), status: OrderStatus::Pending };
                repo.lock().expect("repo mutex poisoned").insert(order.id, order);
            }) // guard dropped at the end of the statement: lock released
        })
        .collect();

    for handle in handles {
        handle.join().expect("worker panicked");
    }
    println!("{} orders", repo.lock().expect("repo mutex poisoned").len());
}
```

Keep lock scopes short and never hold a `std::sync::MutexGuard` across `.await`; the [async page](/docs/programming-langauge/rust/async-tokio) explains why.

### Scoped threads: borrowing without Arc

`std::thread::scope` (stable since Rust 1.63) guarantees that all spawned threads finish before the scope returns, so they can borrow local data:

```rust
fn total_cents(orders: &[Order]) -> u64 {
    orders.iter().filter_map(|o| o.total()).map(|m| m.cents()).sum()
}

fn parallel_total(orders: &[Order]) -> u64 {
    let (left, right) = orders.split_at(orders.len() / 2);
    std::thread::scope(|s| {
        let a = s.spawn(|| total_cents(left));
        let b = s.spawn(|| total_cents(right));
        a.join().unwrap() + b.join().unwrap()
    })
}
```

### RefCell and Cell: interior mutability in a test fake

```rust
use std::cell::{Cell, RefCell};

#[derive(Default)]
struct RecordingOrders {
    lookups: RefCell<Vec<OrderId>>, // mutated through &self
    saves: Cell<u32>,
}

impl RecordingOrders {
    fn find(&self, id: OrderId) -> Option<Order> {
        self.lookups.borrow_mut().push(id); // panics if already borrowed elsewhere
        None
    }

    fn record_save(&self) {
        self.saves.set(self.saves.get() + 1);
    }
}
```

`RefCell` moves the borrow check to run time: two overlapping `borrow_mut()` calls panic with `BorrowMutError`. Use it for small, well-contained cases, not as a way to opt out of the borrow checker across a whole design.

### Cow: clone only when you must

```rust
use std::borrow::Cow;

fn normalise_sku(raw: &str) -> Cow<'_, str> {
    let clean = raw.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '-');
    if clean {
        Cow::Borrowed(raw) // no allocation on the common path
    } else {
        Cow::Owned(raw.trim().to_ascii_uppercase())
    }
}
```

## Thread safety: Send and Sync

Two marker traits, implemented automatically by the compiler, make data races a compile error ([the Book](https://doc.rust-lang.org/book/ch16-04-extensible-concurrency-sync-and-send.html)):

- **`Send`**: a value of this type can be moved to another thread.
- **`Sync`**: a shared reference `&T` can be used from several threads at once (`T` is `Sync` if `&T` is `Send`).

| Type | `Send` | `Sync` | Why |
| --- | --- | --- | --- |
| `String`, `Vec<T>`, `Order` | Yes | Yes | Plain owned data |
| `Rc<T>` | No | No | Non-atomic reference count |
| `Arc<T>` (with `T: Send + Sync`) | Yes | Yes | Atomic reference count |
| `RefCell<T>`, `Cell<T>` (with `T: Send`) | Yes | No | Unsynchronised interior mutability |
| `Mutex<T>` (with `T: Send`) | Yes | Yes | The lock serialises access |
| `MutexGuard<'_, T>` | No | If `T: Sync` | Must be unlocked on the thread that locked it |
| Raw pointers `*const T`, `*mut T` | No | No | The compiler cannot reason about them |

Passing an `Rc` to `thread::spawn` fails with E0277 ("`Rc<...>` cannot be sent between threads safely"). The fix is `Arc`, not `unsafe impl Send`. The same `Send` bound appears on futures passed to `tokio::spawn` (see [Async Rust with Tokio](/docs/programming-langauge/rust/async-tokio)).

## Reading and fixing common borrow checker errors

Read the whole error: rustc labels where the value was moved or borrowed, and where it is used later. `rustc --explain E0502` prints the long explanation; the [error index](https://doc.rust-lang.org/error_codes/error-index.html) has all codes.

### E0382: use of a moved value

```rust
fn ship(order: Order) { /* takes ownership */ }

let order = sample_order();
ship(order);
println!("{:?}", order.status); // E0382: borrow of moved value: `order`
```

Fix: borrow if `ship` only reads (`fn ship(order: &Order)`), read what you need before the move, or clone when two owners are really needed.

```rust
let status = order.status.clone();
ship(order);
println!("{status:?}");
```

### E0499: two mutable borrows at once

```rust
let mut lines = sample_order().lines;
let first = &mut lines[0];
let second = &mut lines[1]; // E0499: cannot borrow `lines` as mutable more than once at a time
first.quantity += 1;
second.quantity += 1;
```

The compiler cannot prove index 0 and 1 differ. Fix with an API that splits the borrow: `split_at_mut`, or `get_disjoint_mut` (stable since Rust 1.86), which checks the indices at run time:

```rust
if let Ok([first, second]) = lines.get_disjoint_mut([0, 1]) {
    first.quantity += 1;
    second.quantity += 1;
}
```

### E0502: mutable borrow while a shared borrow is live

```rust
let mut order = sample_order();
let first = &order.lines[0];      // shared borrow
order.lines.push(extra_line());   // E0502: cannot borrow `order.lines` as mutable
println!("{}", first.sku);        // shared borrow still used here
```

This is iterator invalidation: `push` may reallocate and leave `first` dangling. Fix by finishing with the shared borrow first, or by copying out what you need:

```rust
let first_sku = order.lines[0].sku.clone();
order.lines.push(extra_line());
println!("{first_sku}");
```

### E0505: moving out while borrowed

```rust
fn archive(order: Order) { /* consumes */ }

let order = sample_order();
let lines = &order.lines;
archive(order);                // E0505: cannot move out of `order` because it is borrowed
println!("{}", lines.len());
```

Fix: use the borrow before the move (`let count = order.lines.len();` then `archive(order)`), or restructure so the consumer returns what you still need.

### E0597: borrowed value does not live long enough

```rust
let sku_ref: &str;
{
    let sku = String::from("SKU-001");
    sku_ref = &sku;            // E0597: `sku` does not live long enough
}                              // `sku` dropped here
println!("{sku_ref}");
```

Fix: declare the owner in the outer scope, or store an owned `String` instead of a reference.

### E0716: temporary value dropped while borrowed

```rust
fn make_sku(n: u32) -> String { format!("SKU-{n:03}") }

let sku: &str = make_sku(1).as_str(); // E0716: temporary value dropped while borrowed
println!("{sku}");
```

The `String` returned by `make_sku` is a temporary freed at the end of the statement. Fix by binding it to a variable first:

```rust
let owned = make_sku(1);
let sku: &str = owned.as_str();
println!("{sku}");
```

| Code | Meaning | Usual fix |
| --- | --- | --- |
| E0382 | Value used after it was moved | Borrow instead, read before the move, or `.clone()` deliberately |
| E0499 | Two `&mut` to the same value | Shorten one borrow, `split_at_mut`, `get_disjoint_mut` |
| E0502 | `&mut` while a `&` is live (or the reverse) | Finish the shared borrow first; copy out the data |
| E0505 | Move while a borrow is live | Use the borrow before the move |
| E0597 | Reference outlives its owner | Move the owner to a longer-lived scope; own the data |
| E0716 | Reference to a temporary | Bind the temporary to a `let` first |
| E0106 | Missing lifetime specifier | Add `'a` to tie output to inputs, or return owned data |
| E0277 (for `Send`) | Non-thread-safe type crosses threads | `Arc` instead of `Rc`, `Mutex` instead of `RefCell` |

## unsafe

`unsafe` does not turn off the borrow checker. It unlocks five extra abilities ([the Book: unsafe Rust](https://doc.rust-lang.org/book/ch20-01-unsafe-rust.html)):

1. Dereference a raw pointer.
2. Call an unsafe function or method (including FFI).
3. Access or modify a mutable static variable.
4. Implement an unsafe trait (such as `Send` or `Sync` by hand).
5. Access fields of a `union`.

Inside an `unsafe` block **you** promise the invariants the compiler cannot check. If you break them the result is undefined behaviour, not a panic.

Practical rules:

- Application and service crates rarely need `unsafe` at all. Add `#![forbid(unsafe_code)]` to the crate root (or `unsafe_code = "forbid"` under `[lints.rust]` in `Cargo.toml`).
- When you need it (FFI, a hand-written data structure, SIMD), wrap it in a small module with a **safe** API, and document each block with a `// SAFETY:` comment that states why the invariants hold.
- In edition 2024, the `unsafe_op_in_unsafe_fn` lint warns by default: unsafe operations inside an `unsafe fn` still need their own `unsafe { }` block.
- Read [the Rustonomicon](https://doc.rust-lang.org/nomicon/) before writing non-trivial unsafe code.

```rust
/// Returns the first byte of a non-empty slice without a bounds check.
///
/// # Safety
/// `bytes` must not be empty.
unsafe fn first_byte_unchecked(bytes: &[u8]) -> u8 {
    // SAFETY: the caller guarantees `bytes.len() > 0`, so index 0 is in bounds.
    unsafe { *bytes.get_unchecked(0) }
}
```

### Miri

[Miri](https://github.com/rust-lang/miri) is an interpreter that detects many kinds of undefined behaviour (out-of-bounds access, use after free, invalid aliasing, data races) while running your tests. It needs nightly:

```bash
rustup +nightly component add miri
cargo +nightly miri test
```

Run it in CI for any crate that contains `unsafe`. It is much slower than native tests, so run a focused subset. More in [Testing and tooling](/docs/programming-langauge/rust/testing-and-tooling). For a research take on proving properties rather than testing for them, see [Rattle](/docs/programming-langauge/rust/rattle).

## Common pitfalls

| Pitfall | Symptom | Fix |
| --- | --- | --- |
| Cloning everything to silence errors | Hidden allocations and copies on hot paths; stale copies that diverge | Pass `&T` to readers; move when transferring; clone only at deliberate boundaries |
| `Rc<RefCell<T>>` (or `Arc<Mutex<T>>`) everywhere | Run-time `BorrowMutError` panics, lock contention, object graphs that are hard to reason about | Give data a clear owner; pass `&mut` down the call stack; use IDs or indices instead of pointers between objects |
| Lifetimes in long-lived structs | `'a` spreads through every type; cannot store the struct in state or send it to a task | Own the data in long-lived structs; keep borrowed views short-lived |
| Returning a reference to a local | E0106 or E0515 | Return an owned value (`String`, `Vec<T>`) |
| Taking `&String` or `&Vec<T>` parameters | Callers forced to allocate | Take `&str` and `&[T]` |
| Holding a lock or `RefCell` borrow too long | Deadlocks, `BorrowMutError`, slow throughput | Limit the guard's scope with a block or `drop(guard)` |
| `let _ = guard;` | The lock or guard is released immediately | Bind to a named variable such as `_guard` |
| `unsafe impl Send` to fix E0277 | Data races and undefined behaviour | Use `Arc`, `Mutex` or a channel |
| Large `unsafe` blocks without `// SAFETY:` comments | Unreviewable code, latent undefined behaviour | Keep blocks tiny, document invariants, run Miri |

## Checklist

- [ ] Each struct field and function parameter has a deliberate choice: owned, `&T` or `&mut T`.
- [ ] Parameters use `&str` and `&[T]` rather than `&String` and `&Vec<T>`.
- [ ] Long-lived state owns its data; borrowed views (`OrderSummary<'a>`) stay short-lived.
- [ ] Shared state across threads or tasks uses `Arc` plus `Mutex`/`RwLock`, or a channel; no `Rc` or `RefCell` crosses threads.
- [ ] Lock guards are scoped tightly and never held across `.await`.
- [ ] `.clone()` calls are intentional and visible at boundaries, not scattered to silence errors.
- [ ] Resources are released by `Drop` (RAII); cleanup that must run on every path uses a guard.
- [ ] `#![forbid(unsafe_code)]` in crates that do not need `unsafe`; every `unsafe` block has a `// SAFETY:` comment and is covered by Miri in CI.
- [ ] Borrow checker errors are read in full (`rustc --explain`) before reaching for lifetimes or `unsafe`.

## References

- [The Book: What is ownership?](https://doc.rust-lang.org/book/ch04-01-what-is-ownership.html)
- [The Book: References and borrowing](https://doc.rust-lang.org/book/ch04-02-references-and-borrowing.html)
- [The Book: Validating references with lifetimes](https://doc.rust-lang.org/book/ch10-03-lifetime-syntax.html)
- [The Book: Smart pointers](https://doc.rust-lang.org/book/ch15-00-smart-pointers.html)
- [The Book: Send and Sync](https://doc.rust-lang.org/book/ch16-04-extensible-concurrency-sync-and-send.html)
- [The Book: Unsafe Rust](https://doc.rust-lang.org/book/ch20-01-unsafe-rust.html)
- [The Rust Reference: lifetime elision](https://doc.rust-lang.org/reference/lifetime-elision.html)
- [The Rust Reference: destructors](https://doc.rust-lang.org/reference/destructors.html)
- [Rust compiler error index](https://doc.rust-lang.org/error_codes/error-index.html)
- [Rust blog: Non-lexical lifetimes (NLL) fully stable](https://blog.rust-lang.org/2022/08/05/nll-by-default/)
- [Announcing Rust 1.100.0 (DropGuard)](https://blog.rust-lang.org/2026/11/12/Rust-1.100.0/)
- [std::marker::Send](https://doc.rust-lang.org/std/marker/trait.Send.html)
- [std::marker::Sync](https://doc.rust-lang.org/std/marker/trait.Sync.html)
- [std::cell (Cell and RefCell)](https://doc.rust-lang.org/std/cell/index.html)
- [std::borrow::Cow](https://doc.rust-lang.org/std/borrow/enum.Cow.html)
- [std::thread::scope](https://doc.rust-lang.org/std/thread/fn.scope.html)
- [Rust by Example: static lifetime](https://doc.rust-lang.org/rust-by-example/scope/lifetime/static_lifetime.html)
- [The Rustonomicon](https://doc.rust-lang.org/nomicon/)
- [Miri](https://github.com/rust-lang/miri)
