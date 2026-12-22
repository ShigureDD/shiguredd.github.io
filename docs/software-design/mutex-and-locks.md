---
sidebar_position: 4
description: Mutex, reader-writer lock, semaphore and distributed lock compared across C#, Go, Rust and Python, covering race conditions, critical sections, choosing a primitive, async locks, deadlocks and lock ordering, atomics, leases and fencing tokens.
author: ShigureDD
tags:
  - Software Design
  - Concurrency
  - C#
  - Go
  - Python
keywords:
  - mutex
  - lock
  - race condition
  - critical section
  - reader writer lock
  - rwlock
  - semaphore
  - semaphoreslim
  - system.threading.lock
  - sync.mutex
  - rust mutex
  - python threading lock
  - asyncio lock
  - deadlock
  - lock ordering
  - distributed lock
  - fencing token
last_update:
  date: 2026/12/22 GMT+8
  author: ShigureDD
---

# Mutex and Locks

Two requests reserve the last item in stock at the same moment, and both succeed. Two pods run the
same nightly job and send every invoice twice. Both bugs come from the same place: shared state
changed by more than one worker without coordination.

This page covers the locking primitives I reach for in C#, Go, Rust and Python: mutex, reader-writer
lock, semaphore, async locks, cross-process locks and distributed locks. It explains which one fits
which problem, shows the bug and the fix in each language, and covers the ways locks go wrong
(deadlocks, contention, locks that do not span processes). Language details that already have their
own page are linked rather than repeated.

:::note[Versions used on this page]

C# examples run on **.NET 10** as file-based apps (`dotnet run File.cs`). `System.Threading.Lock`
needs .NET 9 or later. Go examples use **Go 1.27** (`sync.WaitGroup.Go` needs Go 1.25 or later).
Rust examples use **Rust 1.100** stable. Python examples use **Python 3.14** (the default build with
the GIL). Every example on this page was run with these versions, and the output is shown in the
comments.

:::

## The problem: a race condition

A race condition is a bug where the result depends on the timing of two or more threads. The
classic form is a lost update. Two requests try to reserve the last unit:

| Step | Request A | Request B | Stock in memory |
| --- | --- | --- | --- |
| 1 | reads stock: 1 | | 1 |
| 2 | | reads stock: 1 | 1 |
| 3 | 1 is enough, writes 1 - 1 = 0 | | 0 |
| 4 | | 1 is enough, writes 1 - 1 = 0 | 0 |

Both requests succeed and one unit is sold twice. Nothing crashed, the final value looks plausible,
and the bug only appears under load.

Two shapes cause most of these bugs:

- **Read-modify-write**: `count++` or `balance -= amount` is a read, a calculation and a write. Another
  thread can write between the read and the write, and its update is lost.
- **Check-then-act**: `if (stock >= qty) stock -= qty;` checks a condition and then acts on it. The
  condition can stop being true between the check and the act.

The Go memory model gives a precise name to the low-level version: a **data race** is a write to a
memory location happening concurrently with another read or write to the same location, unless all
the accesses are atomic. A program can be free of data races and still have race conditions (for
example, if the check and the act each take the lock separately), so removing data races is
necessary but not sufficient.

## Mutual exclusion and critical sections

A **critical section** is the code that reads and changes shared state and must behave as one
indivisible step. A **mutex** (mutual exclusion lock) lets one thread at a time into the critical
section. Every other thread that asks for the lock waits until the holder releases it.

```mermaid
sequenceDiagram
    participant A as Request A
    participant M as Mutex
    participant B as Request B
    A->>M: lock
    M-->>A: acquired
    B->>M: lock
    Note over B,M: B waits
    A->>A: stock 1, enough, write 0
    A->>M: unlock
    M-->>B: acquired
    B->>B: stock 0, not enough
    B->>M: unlock
```

A lock only works if everyone follows the same rules:

- **Every access to the state goes through the same lock**, reads included. A reader that skips the
  lock can see a half-updated value, and the memory models do not even guarantee that it sees the
  latest write.
- **The whole check-then-act sequence is inside one critical section**, not two.
- **The lock is always released**, including on exceptions and early returns. Each language has a
  construct for this: `lock` and `try/finally` in C#, `defer` in Go, guards that unlock on drop in
  Rust, and `with` in Python.
- **The critical section is short.** While one thread holds the lock, every other thread that needs
  it is stalled.

Locks also give memory visibility, not only exclusion. In the words of the Go memory model, a call
to `Unlock` is synchronized before the next `Lock` returns, so whatever the previous holder wrote is
visible to the next holder. Locks in the other languages are designed to give the same guarantee.

## Choosing a primitive

| Primitive | Guarantee | Typical use | C# | Go | Rust | Python |
| --- | --- | --- | --- | --- | --- | --- |
| Mutex | One holder at a time | Shared in-memory state, check-then-act | `lock` with `Lock` | `sync.Mutex` | `std::sync::Mutex` | `threading.Lock` |
| Reader-writer lock | Many readers or one writer | Read-heavy data with non-trivial reads | `ReaderWriterLockSlim` | `sync.RWMutex` | `std::sync::RwLock` | none in `threading` |
| Semaphore | Up to N holders | Limit concurrent calls to a pool or API | `SemaphoreSlim` | buffered channel or `x/sync/semaphore` | `tokio::sync::Semaphore` | `threading.BoundedSemaphore` |
| Condition variable | Wait for a condition while releasing the lock | Producer and consumer, wait for state | `Monitor.Wait` and `Pulse` | `sync.Cond` | `std::sync::Condvar` | `threading.Condition` |
| Atomic | Single-variable update without a lock | Counters, flags, sequence numbers | `Interlocked` | `sync/atomic` | `std::sync::atomic` | use a `Lock` |
| Channel or queue | Hand data to one owner instead of sharing it | Pipelines, work distribution | `System.Threading.Channels` | channels | `std::sync::mpsc`, `tokio::sync::mpsc` | `queue.Queue`, `asyncio.Queue` |
| Async lock | Exclusion that can be held across `await` | Serialize async work such as a token refresh | `SemaphoreSlim(1, 1)` with `WaitAsync` | not needed (goroutines block) | `tokio::sync::Mutex` | `asyncio.Lock` |
| Cross-process lock | One holder across processes on one machine | Single-instance job, shared local file | named `Mutex` | file lock (OS-specific) | `std::fs::File::lock` (1.89+) | `multiprocessing.Lock` |
| Distributed lock or lease | One holder across machines, with expiry | One node runs a scheduled job | Redis, database locks, ZooKeeper | same | same | same |

Rules of thumb:

1. Start with a plain mutex. It is the simplest primitive and fast when it is not contended.
2. If one variable is the whole state (a counter, a flag), an atomic operation is enough.
3. If a worker can own the state and others send it messages, a channel or queue removes the
   sharing altogether.
4. Reach for a reader-writer lock only when reads clearly dominate and each read does real work.
   It does more bookkeeping than a mutex, so measure before switching.
5. If the code inside the critical section awaits, use an async lock, not a thread lock.
6. If the state lives outside the process (a database row, a file, an external API), an in-process
   lock does not protect it once a second process or instance exists.

## C#

### `lock` and `System.Threading.Lock`

The `lock` statement is the default mutex in C#. Since .NET 9 and C# 13 there is a dedicated
`System.Threading.Lock` type. When the lock object is a `Lock`, the compiler turns the statement into
`using (x.EnterScope())`. For any other reference type it falls back to `Monitor.Enter` and
`Monitor.Exit` in a `try/finally`. The new type and other C# 13 changes are described in
[Modern C#](/docs/programming-langauge/c-sharp/modern-csharp).

```csharp
// Inventory.cs: run with `dotnet run Inventory.cs` (.NET 10 file-based app)
var unsafeStock = new UnsafeStock(100_000);
var stock = new Stock(100_000);

Parallel.For(0, 100_000, _ =>
{
    unsafeStock.TryReserve(1);
    stock.TryReserve(1);
});

Console.WriteLine($"unsafe: {unsafeStock.Available}"); // often above 0: lost updates
Console.WriteLine($"locked: {stock.Available}");       // always 0

sealed class UnsafeStock(int initial)
{
    private int _available = initial;

    public int Available => _available;

    public bool TryReserve(int quantity)
    {
        if (_available < quantity) return false; // check
        _available -= quantity;                  // act: read, subtract, write
        return true;
    }
}

sealed class Stock(int initial)
{
    private readonly Lock _gate = new(); // .NET 9+; use a private object on older versions
    private int _available = initial;

    public int Available
    {
        get { lock (_gate) { return _available; } }
    }

    public bool TryReserve(int quantity)
    {
        lock (_gate) // check and act are now one atomic step
        {
            if (_available < quantity) return false;
            _available -= quantity;
            return true;
        }
    }
}
```

On one run the unsafe version still reported 1701 units available after 100,000 calls that should
have taken every unit: the count was off by 1701. The locked version printed 0 every time.

Guidance from the `lock` statement documentation:

- Lock on a private, dedicated object. Avoid `this` (callers can lock it too), `Type` instances
  (reachable through `typeof` and reflection) and strings (literals can be interned and shared).
- Do not share one lock object between unrelated resources, and hold it for as short a time as
  possible.
- Keep the field typed as `Lock`. The compiler warns (CS9216) when a `Lock` is converted to another
  type, because locking the result silently falls back to `Monitor`.
- Both `Lock` and `Monitor` are reentrant: the same thread can enter again, and must exit the same
  number of times.

`Lock` also has `TryEnter()` and `TryEnter(timeout)` for when waiting forever is not acceptable.
`Monitor.Wait`, `Pulse` and `PulseAll` provide a condition variable on top of `Monitor`, but for
producer and consumer code a channel is usually clearer (see the channels section of
[Async and await in C#](/docs/programming-langauge/c-sharp/async-await)).

### Async code: `SemaphoreSlim`

You cannot use `await` inside a `lock` block: the compiler rejects it with error CS1996. Thread locks
such as `Monitor` have thread affinity (the thread that acquired the lock must release it), and the
code after `await` may resume on a different thread. For async code use `SemaphoreSlim` with a count
of 1 and `WaitAsync`:

```csharp
// TokenCache.cs: run with `dotnet run TokenCache.cs`
int fetches = 0;
var cache = new TokenCache(async ct =>
{
    Interlocked.Increment(ref fetches);
    await Task.Delay(100, ct); // pretend to call an identity provider
    return "token-abc";
});

var tokens = await Task.WhenAll(
    Enumerable.Range(0, 20).Select(_ => cache.GetAsync(CancellationToken.None)));

Console.WriteLine($"{tokens.Distinct().Count()} token, {fetches} fetch"); // 1 token, 1 fetch

sealed class TokenCache(Func<CancellationToken, Task<string>> fetch) : IDisposable
{
    private readonly SemaphoreSlim _gate = new(initialCount: 1, maxCount: 1);
    private string? _token;

    public async Task<string> GetAsync(CancellationToken ct)
    {
        await _gate.WaitAsync(ct);
        try
        {
            // lock (_x) { await ... } would not compile (CS1996), so use SemaphoreSlim
            _token ??= await fetch(ct);
            return _token;
        }
        finally
        {
            _gate.Release();
        }
    }

    public void Dispose() => _gate.Dispose();
}
```

Twenty concurrent callers share one fetch. Real code would also check for a cached token before
waiting (a fast path) and refresh it before it expires; the example keeps only the locking. Two
details matter:

- `WaitAsync` is called **before** the `try`. If the wait is cancelled, nothing was acquired, so
  nothing must be released.
- `SemaphoreSlim` does not track which thread or task acquired it. Any code can call `Release`, so
  pairing every successful wait with exactly one release is your job.

With a count above 1 the same type throttles work instead of serializing it. That use is covered in
[Async and await in C#](/docs/programming-langauge/c-sharp/async-await) under "Throttling with
SemaphoreSlim".

### Reader-writer lock: `ReaderWriterLockSlim`

```csharp
// PriceList.cs: run with `dotnet run PriceList.cs`
using var prices = new PriceList();
prices.Set("SKU-1", 12.99m);

Parallel.For(0, 1_000, i =>
{
    if (i % 100 == 0) prices.Set("SKU-1", 12.99m + i / 100); // rare writes
    _ = prices.Get("SKU-1");                                 // frequent reads
});

Console.WriteLine(prices.Get("SKU-1"));

sealed class PriceList : IDisposable
{
    private readonly ReaderWriterLockSlim _rw = new(); // NoRecursion by default
    private readonly Dictionary<string, decimal> _prices = [];

    public decimal? Get(string sku)
    {
        _rw.EnterReadLock(); // many readers at once
        try
        {
            return _prices.TryGetValue(sku, out var price) ? price : null;
        }
        finally
        {
            _rw.ExitReadLock();
        }
    }

    public void Set(string sku, decimal price)
    {
        _rw.EnterWriteLock(); // one writer, no readers
        try
        {
            _prices[sku] = price;
        }
        finally
        {
            _rw.ExitWriteLock();
        }
    }

    public void Dispose() => _rw.Dispose();
}
```

`ReaderWriterLockSlim` defaults to `LockRecursionPolicy.NoRecursion`, so entering it twice on the same
thread throws instead of silently nesting. It has thread affinity like `Monitor`, which is why it does
not belong in async code that awaits while holding it. For a small dictionary like this one, a plain
`lock`, a `ConcurrentDictionary`, or swapping in a new immutable snapshot on each write is often
simpler and just as fast.

### Across processes: a named `Mutex`

`System.Threading.Mutex` is an operating system object. Give it a name and every process on the
machine that opens the same name shares it, which makes it a simple way to stop a scheduled job from
running twice:

```csharp
// SingleInstance.cs: run with `dotnet run SingleInstance.cs`, start it twice to see the second exit
using var mutex = new Mutex(initiallyOwned: false, name: @"Global\Demo.NightlyReport");

bool owned;
try
{
    owned = mutex.WaitOne(TimeSpan.Zero); // try-lock: do not wait
}
catch (AbandonedMutexException)
{
    owned = true; // the previous owner died while holding it: check for half-written output
}

if (!owned)
{
    Console.WriteLine("Another instance is already running.");
    return;
}

try
{
    Console.WriteLine("Generating the report...");
    Thread.Sleep(TimeSpan.FromSeconds(5));
}
finally
{
    mutex.ReleaseMutex(); // same thread that acquired it (Mutex has thread affinity)
}
```

Started twice, the second process printed "Another instance is already running." Points from the
documentation:

- On Windows, names are visible system-wide, and the `Global\` and `Local\` prefixes choose between
  all terminal server sessions and the current session. On Unix-like systems a name is scoped to the
  current user by default.
- If the owner terminates without releasing, the next thread to acquire the mutex gets an
  `AbandonedMutexException`. It does own the mutex at that point, but the data it protects may be
  half-written.
- A `Mutex` must be released by the thread that acquired it, so it is not usable across `await`
  either.
- It only coordinates processes on **one machine**. Two containers or two servers each have their
  own. See the distributed locks section near the end of this page.

## Go

### `sync.Mutex` with `defer`

```go
package main

import (
	"fmt"
	"sync"
)

// Stock is safe for concurrent use. The zero value of sync.Mutex is ready to use.
type Stock struct {
	mu        sync.Mutex
	available int
}

func (s *Stock) TryReserve(qty int) bool {
	s.mu.Lock()
	defer s.mu.Unlock() // runs on every return path, including panics

	if s.available < qty {
		return false
	}
	s.available -= qty
	return true
}

func (s *Stock) Available() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.available
}

func main() {
	s := &Stock{available: 1000}

	var wg sync.WaitGroup
	for range 1000 {
		wg.Go(func() { s.TryReserve(1) }) // WaitGroup.Go: Go 1.25+
	}
	wg.Wait()

	fmt.Println("available:", s.Available()) // available: 0
}
```

The zero value of `sync.Mutex` is an unlocked mutex, so it needs no constructor. The usual layout puts
the mutex directly above the fields it guards. A locked `Mutex` is not tied to a goroutine (one
goroutine may lock and another unlock), but unlocking a mutex that is not locked is a run-time error.

### Do not copy a mutex

A `Mutex`, `RWMutex`, `WaitGroup` or `Once` must not be copied after first use. The easiest way to copy
one by accident is a value receiver:

```go
package main

import (
	"fmt"
	"sync"
)

type Stock struct {
	mu        sync.Mutex
	available int
}

// Bug: a value receiver copies the struct, mutex included, so this
// locks a private copy and protects nothing. go vet reports it.
func (s Stock) Available() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.available
}

func main() {
	s := &Stock{available: 10}
	fmt.Println(s.Available())
}
```

`go vet` catches it with the `copylocks` check:

```text
main.go:15:9: Available passes lock by value: command-line-arguments.Stock contains sync.Mutex
```

Use pointer receivers on any type that contains a mutex, and run `go vet ./...` in CI.

### `sync.RWMutex` and `sync.OnceValue`

```go
package main

import (
	"fmt"
	"sync"
)

// PriceList is read far more often than it is written.
type PriceList struct {
	mu     sync.RWMutex
	prices map[string]int // cents
}

func (p *PriceList) Get(sku string) (int, bool) {
	p.mu.RLock() // many readers at once
	defer p.mu.RUnlock()
	cents, ok := p.prices[sku]
	return cents, ok
}

func (p *PriceList) Set(sku string, cents int) {
	p.mu.Lock() // one writer, no readers
	defer p.mu.Unlock()
	p.prices[sku] = cents
}

// loadPrices runs once, on first use, even if many goroutines call it at the same time.
var loadPrices = sync.OnceValue(func() *PriceList {
	return &PriceList{prices: map[string]int{"SKU-1": 1299}}
})

func main() {
	var wg sync.WaitGroup
	for i := range 100 {
		wg.Go(func() {
			list := loadPrices()
			if i%10 == 0 {
				list.Set("SKU-1", 1299+i)
			}
			list.Get("SKU-1")
		})
	}
	wg.Wait()

	cents, _ := loadPrices().Get("SKU-1")
	fmt.Println(cents >= 1299) // true
}
```

Two `RWMutex` rules from the package documentation: once a writer is waiting, new `RLock` calls block
until it has finished, so a goroutine must not take the read lock recursively (it can deadlock behind
the waiting writer). There is also no way to upgrade a read lock to a write lock or downgrade the
other way.

`sync.OnceValue` is the safe way to do lazy initialization: the function runs once and every caller
gets the same result, however many call it concurrently. `sync.Map` exists too, but its documentation
calls it specialized and recommends a plain map with separate locking for most code.

### The race detector

Go ships a race detector: `go test -race ./...` or `go run -race .` instruments memory accesses and
reports data races that happen during the run, with the stack traces of the conflicting accesses. It
only finds races in code paths that actually run, so it is most useful on tests that exercise
concurrency. It
needs cgo, and on systems other than macOS a C compiler (on Windows, a recent mingw-w64). I did not run
it for this page because the machine I tested on has no C compiler.

### Channels or a mutex?

Go's motto is "share memory by communicating", but the Go wiki is pragmatic about it: use channels
to pass ownership of data, distribute units of work and communicate async results, and use a mutex for
caches and state. A struct guarded by a mutex, like `Stock` above, is idiomatic Go. `Mutex.TryLock`
exists since Go 1.18, but its documentation notes that correct uses are rare. The memory model's
advice for anything cleverer is short: "Don't be clever."

## Rust

In Rust, `Mutex<T>` owns the data it protects. The only way to reach the data is through the guard
that `lock()` returns, and the lock is released when the guard is dropped. Forgetting to lock is a
compile error, not a race. Sharing across threads needs `Arc`, and the ownership side of that is
covered in [Ownership and borrowing](/docs/programming-langauge/rust/ownership-and-borrowing).

```rust
use std::sync::{Arc, Mutex};
use std::thread;

struct Stock {
    available: u32,
}

fn main() {
    // The Mutex owns the Stock: there is no way to reach `available` without locking.
    let stock = Arc::new(Mutex::new(Stock { available: 1000 }));

    let handles: Vec<_> = (0..8)
        .map(|_| {
            let stock = Arc::clone(&stock); // another owner of the same Mutex
            thread::spawn(move || {
                for _ in 0..125 {
                    let mut s = stock.lock().unwrap(); // MutexGuard<Stock>
                    if s.available > 0 {
                        s.available -= 1;
                    }
                } // guard dropped here at the end of each iteration: unlocked
            })
        })
        .collect();

    for handle in handles {
        handle.join().unwrap();
    }

    println!("available: {}", stock.lock().unwrap().available); // available: 0
}
```

`RwLock<T>` works the same way with `read()` and `write()`. `lock()` returns a `Result` because of
**poisoning**: if a thread panics while holding the guard, the lock is marked poisoned, because the
data may be half-updated.

```rust
use std::collections::HashMap;
use std::sync::{Mutex, RwLock};
use std::thread;

#[derive(Default)]
struct PriceList {
    prices: RwLock<HashMap<String, u64>>, // cents
}

impl PriceList {
    fn get(&self, sku: &str) -> Option<u64> {
        self.prices.read().unwrap().get(sku).copied() // shared: many readers
    }

    fn set(&self, sku: &str, cents: u64) {
        self.prices.write().unwrap().insert(sku.to_string(), cents); // exclusive
    }
}

fn main() {
    let list = PriceList::default();
    list.set("SKU-1", 1299);
    println!("{:?}", list.get("SKU-1")); // Some(1299)

    // Poisoning: a thread panics while holding the lock.
    let counter = Mutex::new(0);
    let _ = thread::scope(|s| {
        s.spawn(|| {
            let _guard = counter.lock().unwrap();
            panic!("worker failed mid-update");
        })
        .join()
    });

    // lock() now returns Err(PoisonError). Recover the data only if the
    // invariant still holds; here a plain counter is safe to keep using.
    let value = *counter.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    println!("poisoned: {}, value: {}", counter.is_poisoned(), value); // poisoned: true, value: 0
}
```

Points from the standard library documentation:

- `unwrap()` on `lock()` is the common choice: it propagates the panic instead of working on data that
  may be broken. `PoisonError::into_inner` recovers the guard when you know the data is still valid.
- Locking a `Mutex` again on the thread that already holds it has unspecified behaviour: it might panic
  or deadlock. Rust's `Mutex` is not reentrant.
- `RwLock` priority between readers and writers depends on the operating system, and taking a read
  lock recursively while a writer waits may deadlock, the same trap as Go's `RWMutex`.
- `try_lock()` returns immediately instead of blocking.

In async code, the choice between `std::sync::Mutex` and `tokio::sync::Mutex` is covered in
[Async Rust with Tokio](/docs/programming-langauge/rust/async-tokio). In short, the Tokio docs say the
standard mutex is fine and often preferred for plain data, and the async mutex (which can be held
across `.await`) is mainly for IO resources such as a database connection.

## Python

### `threading.Lock`

The GIL in the default CPython build does **not** make `x += 1` thread-safe. The Python FAQ states
that statements such as `i = i + 1` and `D[x] = D[x] + 1` are not atomic, and its advice is: "When in
doubt, use a mutex!" A check-then-act gap makes the race easy to see:

```python
import threading
import time


class Account:
    def __init__(self, balance: int) -> None:
        self.balance = balance
        self._lock = threading.Lock()

    def withdraw_unsafe(self, amount: int) -> bool:
        if self.balance >= amount:  # check
            time.sleep(0.001)  # any work here widens the race window
            self.balance -= amount  # act
            return True
        return False

    def withdraw(self, amount: int) -> bool:
        with self._lock:  # released on every exit path, like try/finally
            if self.balance < amount:
                return False
            self.balance -= amount
            return True


def run(method: str) -> int:
    account = Account(100)
    threads = [
        threading.Thread(target=getattr(account, method), args=(100,))
        for _ in range(5)
    ]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    return account.balance


print("unsafe:", run("withdraw_unsafe"))  # usually negative: several passed the check
print("locked:", run("withdraw"))  # 0: exactly one withdrawal succeeds
```

On my run the unsafe version printed -400: all five withdrawals passed the check.

Python since 3.13 also has a free-threaded build without the GIL (PEP 703). Under PEP 779 it is an
officially supported build from Python 3.14, but it is still a separate build, not the default. The
locking rules on this page apply to both builds. Code that was correct only because of the GIL was
never guaranteed to be correct, and the FAQ above already says so.

Other `threading` primitives:

- `threading.Lock` is not owned by a particular thread: any thread may release it. Acquiring it twice
  on the same thread blocks forever.
- `threading.RLock` is reentrant: the owning thread can acquire it again and must release it the same
  number of times. Only the owner can release it.
- `acquire(timeout=...)` gives up after a timeout and returns `False`.
- `threading.Condition` is a condition variable. For producer and consumer code `queue.Queue` is
  usually simpler, since it does the locking internally.
- The `threading` module has no reader-writer lock.

### Limiting concurrency: `BoundedSemaphore`

```python
import threading
import time
from concurrent.futures import ThreadPoolExecutor

MAX_CONNECTIONS = 3
pool = threading.BoundedSemaphore(MAX_CONNECTIONS)  # ValueError if released too often
active = 0
peak = 0
stats_lock = threading.Lock()


def export_order(order_id: int) -> None:
    global active, peak
    with pool:  # at most 3 threads inside this block
        with stats_lock:
            active += 1
            peak = max(peak, active)
        time.sleep(0.05)  # pretend to call a slow partner API
        with stats_lock:
            active -= 1


with ThreadPoolExecutor(max_workers=10) as executor:
    executor.map(export_order, range(20))

print("peak concurrent calls:", peak)  # peak concurrent calls: 3
```

Prefer `BoundedSemaphore` to `Semaphore` for resource limits: releasing it more often than it was
acquired raises `ValueError` instead of quietly raising the limit.

### `asyncio.Lock`

```python
import asyncio
from collections.abc import Awaitable, Callable


class TokenCache:
    def __init__(self, fetch: Callable[[], Awaitable[str]]) -> None:
        self._fetch = fetch
        self._token: str | None = None
        self._lock = asyncio.Lock()  # for tasks on one event loop, not for threads

    async def get(self) -> str:
        async with self._lock:
            if self._token is None:
                self._token = await self._fetch()  # awaiting while holding it is fine here
            return self._token


async def main() -> None:
    fetches = 0

    async def fetch() -> str:
        nonlocal fetches
        fetches += 1
        await asyncio.sleep(0.1)  # pretend to call an identity provider
        return "token-abc"

    cache = TokenCache(fetch)
    tokens = await asyncio.gather(*(cache.get() for _ in range(20)))
    print(len(set(tokens)), "token,", fetches, "fetch")  # 1 token, 1 fetch


asyncio.run(main())
```

This is the Python twin of the C# `SemaphoreSlim` example. The `asyncio` documentation is explicit that
its primitives are **not thread-safe**: they coordinate tasks on one event loop, not threads. Their
methods also take no `timeout` argument; wrap the call in `asyncio.wait_for()` instead.

### Across processes: `multiprocessing.Lock`

`multiprocessing` provides equivalents of all the `threading` primitives (`Lock`, `RLock`, `Semaphore`,
`Condition` and so on) for processes started through `multiprocessing`. Pass the lock to the child
processes when you create them. Unrelated processes, or processes on other machines, need a file lock
or a distributed lock instead.

## Deadlocks

A deadlock is a set of threads where each one waits for a lock that another one in the set holds, so
none of them ever proceeds. The classic example is two transfers in opposite directions:

```mermaid
flowchart LR
    T1["Transfer A to B"] -- holds --> LA["lock on account A"]
    T1 -- waits for --> LB["lock on account B"]
    T2["Transfer B to A"] -- holds --> LB
    T2 -- waits for --> LA
```

Coffman and others described four conditions (1971) that must all hold for a deadlock:

1. **Mutual exclusion**: the resource can be held by only one thread.
2. **Hold and wait**: a thread holds one lock while waiting for another.
3. **No preemption**: a lock cannot be taken away from its holder.
4. **Circular wait**: there is a cycle of threads, each waiting for the next.

Breaking any one prevents deadlock. In practice:

- **Acquire locks in a global order** (breaks circular wait). The transfer below always locks the
  account with the lower id first:

```go
package main

import (
	"errors"
	"fmt"
	"sync"
)

type Account struct {
	id      int
	mu      sync.Mutex
	balance int
}

var ErrInsufficientFunds = errors.New("insufficient funds")

// Transfer always locks the account with the lower id first. Two transfers
// in opposite directions (A to B and B to A) can no longer wait on each other.
func Transfer(from, to *Account, amount int) error {
	if from == to {
		return errors.New("same account") // sync.Mutex is not reentrant
	}
	first, second := from, to
	if to.id < from.id {
		first, second = to, from
	}
	first.mu.Lock()
	defer first.mu.Unlock()
	second.mu.Lock()
	defer second.mu.Unlock()

	if from.balance < amount {
		return ErrInsufficientFunds
	}
	from.balance -= amount
	to.balance += amount
	return nil
}

func main() {
	a := &Account{id: 1, balance: 1000}
	b := &Account{id: 2, balance: 1000}

	var wg sync.WaitGroup
	for range 500 {
		wg.Go(func() { _ = Transfer(a, b, 1) })
		wg.Go(func() { _ = Transfer(b, a, 1) })
	}
	wg.Wait()

	fmt.Println(a.balance+b.balance, "in total") // 2000 in total, and no deadlock
}
```

- **Use a timeout or try-lock** (breaks hold and wait and no preemption: the thread gives up what it
  holds instead of waiting forever): `Lock.TryEnter(timeout)` and
  `SemaphoreSlim.WaitAsync(timeout)` in C#, `try_lock()` in Rust, `acquire(timeout=...)` in Python. On
  failure, release what you hold, back off, and retry or report an error.
- **Do not hold a lock across I/O, callbacks or `await`.** Copy what you need inside the lock, release
  it, then call the database, the HTTP API or the event handler. Unknown code running under your lock
  can try to take another lock, or the same one.
- **Do not re-enter a non-reentrant lock.** Go's `sync.Mutex`, Rust's `Mutex` and Python's
  `threading.Lock` are not reentrant: locking twice on the same thread or goroutine hangs (or, in Rust,
  may panic). That is why `Transfer` rejects `from == to`.
- **Prefer one lock over two.** Many deadlocks disappear when two related pieces of state share one
  lock.

## Granularity, contention and atomics

Lock granularity is a trade-off. One coarse lock around a whole object is easy to reason about but
serializes every caller. Many fine-grained locks allow more parallelism but make lock ordering and
invariants that span several locks harder to get right. Start coarse, measure, and split only the lock
that shows up as contended.

Ways to reduce contention without clever code:

- Do the expensive work (serialization, I/O, computing a new value) outside the lock and keep only the
  final swap inside.
- Shard the state, for example one lock per customer or per bucket, when operations on different keys
  are independent.
- Use a concurrent collection (`ConcurrentDictionary` in .NET) or an immutable snapshot that readers
  load without locking and writers replace.

When the shared state is a single number, an atomic operation replaces the lock:

```csharp
// Counter.cs: run with `dotnet run Counter.cs`
long plain = 0;
long atomic = 0;

Parallel.For(0, 1_000_000, _ =>
{
    plain++;                            // read, add, write: updates get lost
    Interlocked.Increment(ref atomic);  // one atomic instruction, no lock
});

Console.WriteLine($"plain:  {plain}");  // usually below 1000000
Console.WriteLine($"atomic: {atomic}"); // 1000000
```

On one run `plain` ended at 352,319. Go has the `sync/atomic` package and Rust has `std::sync::atomic`.
Atomics stop being simpler as soon as two variables must change together: then the invariant needs a
lock again. Lock-free data structures built from atomics are hard to get right, and the Go memory
model's advice applies to every language: "Don't be clever."

## Beyond one process: distributed locks

Everything above protects memory inside one process. Once the service runs as two instances, each
instance has its own mutex, and the race is back at the level of the database row or the external API.

Options, roughly from simplest to most involved:

1. **Let the database enforce it.** A unique constraint, a conditional update
   (`UPDATE ... SET stock = stock - 1 WHERE id = ... AND stock > 0`), optimistic concurrency with a
   version column, or a row lock with `SELECT ... FOR UPDATE` inside a transaction. PostgreSQL also has
   advisory locks: locks with application-defined meanings that the database does not enforce on any
   table. If the data already lives in the database, this is usually the best answer.
2. **A lock with a lease in Redis.** `SET key token NX PX ttl`, release only if the token still matches,
   and the Redlock debate are covered in
   [Rate limiting and distributed locks with Redis](/docs/redis/rate-limiting-and-locks).
3. **A consensus system** such as ZooKeeper, which Kleppmann recommends when the lock protects
   correctness.

Any lock that can be lost needs an expiry, otherwise a crashed holder blocks everyone forever. A lock
with an expiry is a **lease**, and a lease brings a new failure: the holder can pause (a long GC pause,
a slow network, a suspended VM), lose the lease without knowing, and then write anyway. Martin
Kleppmann's answer is a **fencing token**: a number that increases every time the lock is granted,
sent with every write, so the storage rejects writes carrying an older token:

```mermaid
sequenceDiagram
    participant C1 as Client 1
    participant L as Lock service
    participant C2 as Client 2
    participant S as Storage
    C1->>L: acquire
    L-->>C1: granted, token 33
    Note over C1: long pause, lease expires
    C2->>L: acquire
    L-->>C2: granted, token 34
    C2->>S: write with token 34
    S-->>C2: ok
    C1->>S: write with token 33
    S-->>C1: rejected, 33 is older than 34
```

Kleppmann also separates two reasons for a distributed lock. If the lock is only for **efficiency**
(avoid doing the same work twice), an occasional failure costs a little extra work, and a single Redis
instance is fine. If it is for **correctness** (two holders would corrupt data), the lock alone is not
enough: the protected resource has to check a fencing token, a version, or a constraint itself.

## Common mistakes

| Mistake | What happens | Fix |
| --- | --- | --- |
| Locking writes but not reads | Readers see half-updated or stale state | Every access goes through the same lock |
| Check and act in two separate critical sections | The race is still there, just narrower | Put the whole check-then-act in one critical section |
| `lock (this)` or locking on a string or `Type` | Unrelated code can take the same lock | Lock a private `Lock` or object field |
| `await` inside `lock` in C# | Compile error CS1996 | `SemaphoreSlim(1, 1)` with `WaitAsync` and `try/finally` |
| Holding a thread lock across I/O or a callback | Contention, and deadlock if the callback locks too | Copy the data, release, then do the slow work |
| Copying a Go mutex (value receiver, struct copy) | Each copy locks independently and protects nothing | Pointer receivers, `go vet` copylocks check |
| Inconsistent lock order | Deadlock under load | One global order, or a single lock |
| Re-locking a non-reentrant lock | Hang (Go, Python `Lock`), panic or hang (Rust) | Restructure, or `RLock` in Python where truly needed |
| Using `asyncio.Lock` from several threads | Not thread-safe, undefined behaviour | `threading.Lock` for threads, `asyncio.Lock` for tasks |
| `RWMutex` or `RwLock` for tiny read sections | Slower than a plain mutex | Measure, default to a mutex |
| In-process lock in a multi-instance deployment | Each instance has its own lock: no protection | Database constraint, row lock or distributed lock |
| Distributed lock without expiry or fencing | Stuck forever after a crash, or stale writes after a pause | Lease with TTL, and fencing tokens or version checks at the resource |

## Checklist

- [ ] The shared state and the lock that guards it are documented together (same class, struct or
      module, mutex next to the fields).
- [ ] Every read and write of that state goes through the lock, and each check-then-act is one critical
      section.
- [ ] The lock is released on every path: `lock` or `try/finally`, `defer`, a guard, or `with`.
- [ ] No I/O, callbacks or unknown code run while a thread lock is held.
- [ ] Async code uses an async lock (`SemaphoreSlim`, `asyncio.Lock`, `tokio::sync::Mutex` when needed),
      never a thread lock across `await`.
- [ ] Code that takes more than one lock takes them in one documented order.
- [ ] A single counter or flag uses an atomic instead of a lock.
- [ ] Go code passes `go vet`, and concurrency tests run with `-race` in CI.
- [ ] Anything shared between instances is protected by the database or a distributed lock with a
      lease, not by an in-process mutex.
- [ ] Distributed locks used for correctness are backed by fencing tokens, version checks or
      constraints at the resource.

## References

- [lock statement (C# reference)](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/statements/lock)
- [System.Threading.Lock class](https://learn.microsoft.com/en-us/dotnet/api/system.threading.lock)
- [Overview of synchronization primitives (.NET)](https://learn.microsoft.com/en-us/dotnet/standard/threading/overview-of-synchronization-primitives)
- [System.Threading.Mutex class](https://learn.microsoft.com/en-us/dotnet/api/system.threading.mutex)
- [System.Threading.SemaphoreSlim class](https://learn.microsoft.com/en-us/dotnet/api/system.threading.semaphoreslim)
- [System.Threading.ReaderWriterLockSlim class](https://learn.microsoft.com/en-us/dotnet/api/system.threading.readerwriterlockslim)
- [System.Threading.Interlocked class](https://learn.microsoft.com/en-us/dotnet/api/system.threading.interlocked)
- [Go package sync](https://pkg.go.dev/sync)
- [The Go Memory Model](https://go.dev/ref/mem)
- [Data Race Detector (Go)](https://go.dev/doc/articles/race_detector)
- [copylock analyzer (go vet)](https://pkg.go.dev/golang.org/x/tools/go/analysis/passes/copylock)
- [Use a sync.Mutex or a channel? (Go wiki)](https://go.dev/wiki/MutexOrChannel)
- [std::sync::Mutex (Rust)](https://doc.rust-lang.org/std/sync/struct.Mutex.html)
- [std::sync::RwLock (Rust)](https://doc.rust-lang.org/std/sync/struct.RwLock.html)
- [std::fs::File (Rust), including File::lock](https://doc.rust-lang.org/std/fs/struct.File.html)
- [tokio::sync::Mutex](https://docs.rs/tokio/latest/tokio/sync/struct.Mutex.html)
- [threading: Thread-based parallelism (Python)](https://docs.python.org/3/library/threading.html)
- [asyncio synchronization primitives (Python)](https://docs.python.org/3/library/asyncio-sync.html)
- [Python Library and Extension FAQ: thread safety](https://docs.python.org/3/faq/library.html)
- [PEP 703: Making the Global Interpreter Lock Optional in CPython](https://peps.python.org/pep-0703/)
- [PEP 779: Criteria for supported status for free-threaded Python](https://peps.python.org/pep-0779/)
- [Explicit Locking (PostgreSQL documentation)](https://www.postgresql.org/docs/current/explicit-locking.html)
- [How to do distributed locking, Martin Kleppmann](https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html)
- [Deadlock (Wikipedia)](https://en.wikipedia.org/wiki/Deadlock_(computer_science))
