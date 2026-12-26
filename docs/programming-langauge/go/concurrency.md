---
sidebar_position: 3
description: How Go runs goroutines on OS threads, and when to use WaitGroup, Mutex, atomics, Once, channels, errgroup and the race detector, with runnable examples.
author: ShigureDD
tags:
  - Go
  - Performance
keywords:
  - go concurrency
  - goroutines os threads gomaxprocs
  - sync.WaitGroup Go method
  - golang errgroup setlimit
  - go race detector
last_update:
  date: 2026/12/24 GMT+8
  author: ShigureDD
---

# Concurrency and Multithreading in Go

Go does not give you threads directly. You start goroutines with the `go` keyword, and the runtime schedules them onto a small pool of OS threads. That makes it cheap to run thousands of concurrent tasks, but every shared variable still needs synchronisation, exactly like threads in C# or Rust. This page covers the scheduler, the `sync` package, channels, `errgroup`, and the tools that find races and leaks.

Every example is a complete program, checked with Go 1.27.5 on windows/amd64 (`go vet` clean, real `go run .` output shown). Several examples use `sync.WaitGroup.Go`, so they need Go 1.25 or newer, and the module's `go` line should say 1.25 or higher. The `errgroup` example uses `golang.org/x/sync` v0.25.0, whose `go.mod` requires Go 1.26 or newer. For modules and the toolchain, see the [Go overview](/docs/programming-langauge/go/overview). For comparison with other runtimes, see [async and await in C#](/docs/programming-langauge/c-sharp/async-await) and [async Rust with Tokio](/docs/programming-langauge/rust/async-tokio).

## Goroutines, OS threads and sync.WaitGroup

The runtime uses an M:N scheduler. Its design notes name three resources: a **G** is a goroutine (it starts with a small stack that grows on demand), an **M** is an OS thread, and a **P** is the scheduling context an M must hold to run Go code. There are exactly `GOMAXPROCS` Ps, so `GOMAXPROCS` limits how many threads execute Go code *at the same time*. Threads blocked in system calls do not count against it, which is why a program can have more OS threads than `GOMAXPROCS`. The total thread count is capped at 10,000 by default (`runtime/debug.SetMaxThreads`), and the program crashes if it goes over.

**Container-aware default (Go 1.25+).** Before Go 1.25, `GOMAXPROCS` defaulted to `runtime.NumCPU()`. Since Go 1.25, the default also respects the CPU affinity mask and, on Linux, the cgroup CPU bandwidth limit (the Kubernetes CPU *limit*, not the CPU *request*). A fractional limit is rounded up, and the default never drops below 2 unless the machine has fewer than 2 CPUs or the CPU affinity mask allows fewer than 2. The runtime also re-checks the value periodically. Both behaviours are switched off if you set the `GOMAXPROCS` environment variable or call `runtime.GOMAXPROCS(n)`, and they only apply when the main module's `go` line is 1.25 or newer (`GODEBUG=containermaxprocs=0` and `updatemaxprocs=0` are the defaults for 1.24 and below).

To wait for a known set of goroutines, use `sync.WaitGroup`. `WaitGroup.Go`, added in Go 1.25, increments the counter, starts the goroutine and decrements the counter when the function returns.

```go
package main

import (
	"fmt"
	"runtime"
	"sync"
	"time"
)

func main() {
	fmt.Println("logical CPUs:", runtime.NumCPU())
	fmt.Println("GOMAXPROCS:", runtime.GOMAXPROCS(0)) // 0 = query, do not change

	results := make([]string, 10_000)
	var wg sync.WaitGroup
	for i := range results {
		wg.Go(func() { // Go 1.25+: Add(1), go, and Done when f returns
			time.Sleep(100 * time.Millisecond)       // stand-in for I/O
			results[i] = fmt.Sprintf("result-%d", i) // each goroutine owns one index
		})
	}
	fmt.Println("goroutines while sleeping:", runtime.NumGoroutine())
	wg.Wait()
	fmt.Println("goroutines after Wait:", runtime.NumGoroutine())
	fmt.Println(results[0], results[len(results)-1])
}
```

Output on a 16-thread laptop:

```text
logical CPUs: 16
GOMAXPROCS: 16
goroutines while sleeping: 10001
goroutines after Wait: 1
result-0 result-9999
```

The `goroutines after Wait: 1` line is typical but not guaranteed. `Wait` returns as soon as every goroutine has called `Done`, and the runtime may not have reaped all of them yet, so the count can briefly be higher.

Gotchas:
- Ten thousand sleeping goroutines do not need ten thousand threads. A sleeping or channel-blocked goroutine parks without holding an M. Raising `GOMAXPROCS` only helps CPU-bound work.
- On Go 1.24 and older module versions inside a container with a CPU limit, `GOMAXPROCS` can be far above the quota, which causes CPU throttling. A `go` line of 1.25+ fixes this without a third-party library.
- Before Go 1.25 the pattern is `wg.Add(1)` *before* the `go` statement and `defer wg.Done()` inside it. Calling `Add` inside the goroutine races with `Wait`. Since Go 1.25, the `go vet` `waitgroup` analyzer reports a misplaced `Add`.
- The function passed to `wg.Go` must not panic, and `WaitGroup` does not collect errors. Use `errgroup` when tasks can fail. Since Go 1.22 each loop iteration gets a fresh `i`, so capturing it in a closure is safe.

## Shared state: sync.Mutex and sync.RWMutex

Use a mutex when several goroutines read and write the same data structure, such as a map or a struct with several fields that must change together. `RWMutex` lets many readers in at once but gives a writer exclusive access.

```go
package main

import (
	"fmt"
	"sync"
)

type Cache struct {
	mu   sync.RWMutex // guards data; keep it next to the fields it protects
	data map[string]int
}

func (c *Cache) Get(key string) int {
	c.mu.RLock() // many readers can hold the read lock at once
	defer c.mu.RUnlock()
	return c.data[key]
}

func (c *Cache) Incr(key string) {
	c.mu.Lock() // a writer gets exclusive access
	defer c.mu.Unlock()
	c.data[key]++
}

func main() {
	c := &Cache{data: make(map[string]int)}
	var wg sync.WaitGroup
	for range 100 {
		wg.Go(func() { c.Incr("hits") })
		wg.Go(func() { c.Get("hits") })
	}
	wg.Wait()
	fmt.Println("hits:", c.Get("hits"))
}
```

Output: `hits: 100`.

Gotchas:
- Never copy a struct that contains a mutex after first use. Pass a pointer. `go vet` (the `copylocks` check) reports copies.
- Go mutexes are not re-entrant. Calling `Lock` twice from the same goroutine deadlocks.
- A plain map is not safe for concurrent writes. The runtime may abort with `fatal error: concurrent map writes`. `RWMutex` only pays off when reads clearly dominate, so measure before switching from `Mutex`.

## sync/atomic typed values and sync.Once

Use atomics for a single value, such as a counter, a flag or a pointer to an immutable config. Go 1.19 added the typed values `atomic.Bool`, `Int32`, `Int64`, `Uint32`, `Uint64`, `Uintptr` and `Pointer[T]`, which force every access through the atomic API. Use `sync.Once` (`once.Do(f)`) or `sync.OnceFunc` for one-time initialisation, or `OnceValue` / `OnceValues` when the initialiser returns a value (the last three were added in Go 1.21).

```go
package main

import (
	"fmt"
	"sync"
	"sync/atomic"
)

type Config struct{ Version int }

// OnceValue (Go 1.21+) runs the function once, even under concurrent calls.
var defaultConfig = sync.OnceValue(func() *Config {
	fmt.Println("loading config (runs once)")
	return &Config{Version: 1}
})

func main() {
	var requests atomic.Int64
	var current atomic.Pointer[Config]
	current.Store(defaultConfig())

	var wg sync.WaitGroup
	for i := range 1000 {
		wg.Go(func() {
			requests.Add(1)
			_ = defaultConfig() // cached after the first call
			if i == 500 {
				current.Store(&Config{Version: 2}) // swap the whole value, never mutate in place
			}
			_ = current.Load().Version
		})
	}
	wg.Wait()
	fmt.Println("requests:", requests.Load())
	fmt.Println("config version:", current.Load().Version)
}
```

Output: `loading config (runs once)`, then `requests: 1000` and `config version: 2`.

Gotchas:
- Two atomic operations in a row are not atomic together; if an invariant spans several fields, use a mutex. `atomic.Pointer` makes the pointer swap atomic, not the struct behind it, so treat the pointed-to value as read-only and store a new one to change it.
- If the `Once` function panics, `Once` still counts it as done. `OnceValue` re-panics with the same value on every call.

## Channels, buffering and select

Channels move values between goroutines and synchronise them at the same time. An unbuffered channel is a hand-off: the send waits for a receiver (the worker pool below uses unbuffered channels). A buffered channel decouples the two sides until the buffer fills. `select` waits on several channel operations and runs whichever is ready first.

```go
package main

import (
	"context"
	"fmt"
	"time"
)

func main() {
	// Buffered: a send only blocks when the buffer is full.
	jobs := make(chan int, 3)
	for i := range 3 {
		jobs <- i // does not block, capacity is 3
	}
	close(jobs) // the sender closes; receivers still drain what is left
	for j := range jobs {
		fmt.Println("job", j)
	}
	v, ok := <-jobs
	fmt.Println("after close:", v, ok)

	// select: wait on several channels with a deadline.
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	slow := make(chan string, 1) // buffer of 1: the late send never blocks
	go func() {
		time.Sleep(time.Second)
		slow <- "slow result"
	}()
	select {
	case r := <-slow:
		fmt.Println(r)
	case <-ctx.Done():
		fmt.Println("gave up:", ctx.Err())
	}
}
```

Output: `job 0`, `job 1`, `job 2`, `after close: 0 false`, then `gave up: context deadline exceeded`.

Closing rules:
- Only the sender closes a channel, and only when no more values will be sent. Receivers never close.
- Sending on a closed channel, closing a closed channel and closing a nil channel all panic.
- Receiving from a closed channel returns the remaining buffered values, then the zero value with `ok == false`. `for range ch` stops at that point.
- Operations on a nil channel block forever; in a `select`, setting a channel variable to nil disables that case. A channel does not need closing to be garbage collected, so close it only to signal that no more values are coming.

## Worker pool, fan-out and fan-in

A worker pool bounds concurrency: a fixed number of goroutines read jobs from one channel (fan-out), and their results merge into one channel (fan-in). The key detail is who closes what. The producer closes `jobs`, and a separate goroutine closes `results` after every worker has returned.

```go
package main

import (
	"fmt"
	"sync"
)

func main() {
	jobs := make(chan int)    // unbuffered: each send is a hand-off to a worker
	results := make(chan int) // unbuffered as well

	// Fan-out: a fixed number of workers read from one jobs channel.
	var wg sync.WaitGroup
	for range 4 {
		wg.Go(func() {
			for n := range jobs {
				results <- n * n
			}
		})
	}

	// Close results only after every worker has stopped sending.
	go func() {
		wg.Wait()
		close(results)
	}()

	// Producer: the only sender on jobs, so it is the one that closes it.
	go func() {
		defer close(jobs)
		for i := 1; i <= 10; i++ {
			jobs <- i
		}
	}()

	// Fan-in: one loop collects every result.
	sum := 0
	for r := range results {
		sum += r
	}
	fmt.Println("sum of squares 1..10:", sum)
}
```

Output: `sum of squares 1..10: 385`.

Gotchas:
- Closing `results` from inside a worker panics as soon as another worker sends. Close it after `wg.Wait()`.
- If the consumer stops reading early, workers block on `results <- ...` forever. Pass a `context.Context` and `select` on `ctx.Done()` around every send when early exit is possible. Results arrive in completion order, not input order, so carry an index if order matters.

## errgroup with context cancellation and SetLimit

`golang.org/x/sync/errgroup` is a `WaitGroup` that also returns the first error. `errgroup.WithContext` returns a context that is cancelled the first time a function returns a non-nil error (or when `Wait` returns). `SetLimit(n)` caps active goroutines, and `Go` blocks until a slot is free. Add the module with `go get golang.org/x/sync` (v0.25.0 at the time of writing; its `go.mod` says `go 1.26.0`, so this example needs Go 1.26 or newer).

```go
package main

import (
	"context"
	"fmt"
	"time"

	"golang.org/x/sync/errgroup"
)

func main() {
	g, ctx := errgroup.WithContext(context.Background())
	g.SetLimit(2) // at most 2 active goroutines; Go blocks until a slot frees up

	for id := range 6 {
		if ctx.Err() != nil {
			break // errgroup does not stop you from starting more work
		}
		g.Go(func() error {
			if id == 3 {
				return fmt.Errorf("id %d: item failed", id)
			}
			select {
			case <-time.After(100 * time.Millisecond): // pretend to do work
				fmt.Println("done", id)
				return nil
			case <-ctx.Done():
				return ctx.Err() // a sibling failed, stop early
			}
		})
	}
	if err := g.Wait(); err != nil {
		fmt.Println("first error:", err)
	}
}
```

Output: `done 0` and `done 1` (in either order), then `first error: id 3: item failed`.

Gotchas:
- Cancellation is cooperative. Your functions must watch `ctx.Done()`, otherwise they keep running after a sibling fails.
- `errgroup` keeps starting new functions after the context is cancelled. Check `ctx.Err()` in the loop, as above, to stop launching work.
- `Wait` returns only the first error. Collect the others yourself (for example `errors.Join` behind a mutex) if you need them all. Do not change the limit while goroutines in the group are active.

## Race detector

A data race is two goroutines accessing the same memory at the same time, with at least one write and no synchronisation. Build or test with `-race` and the runtime reports each race it observes with a `WARNING: DATA RACE` message and both stack traces. It only finds races on code paths that actually run, so pair it with tests that exercise concurrency.

```go
package main

import (
	"fmt"
	"sync"
)

func main() {
	counter := 0
	var wg sync.WaitGroup
	for range 1000 {
		wg.Go(func() {
			counter++ // DATA RACE: unsynchronised read-modify-write
		})
	}
	wg.Wait()
	fmt.Println("counter:", counter) // can be less than 1000
}
```

`go vet` passes on this program, and `go run .` printed `counter: 972` on one run; the result changes from run to run. Requirements, from the race detector documentation:
- It requires cgo, and on every platform except macOS it needs an installed C compiler. On Windows (only windows/amd64 is supported), the C compiler must ship version 8 or later of the mingw-w64 runtime libraries as of Go 1.21.
- On the test machine, `go run -race .` failed with `go: -race requires cgo; enable cgo by setting CGO_ENABLED=1`, and with `CGO_ENABLED=1` it failed with `cgo: C compiler "gcc" not found`. Install a mingw-w64 GCC, or run `-race` in Linux CI instead. Expect higher memory use and slower execution, so use it in tests and CI, not in production builds.

## Goroutine leaks

A goroutine leaks when it blocks forever on a channel, mutex or condition that nothing will ever release. It keeps its stack and everything it references alive. The usual cause is an early return that leaves a sender with no receiver. Go 1.26 added an experimental `goroutineleak` profile, and Go 1.27 made it generally available in `runtime/pprof` and as the `/debug/pprof/goroutineleak` endpoint of `net/http/pprof`.

```go
package main

import (
	"context"
	"os"
	"runtime/pprof"
	"time"
)

// work gives up after 10ms. With buffer 0 the sender then blocks forever,
// because nobody is left to receive.
func work(buffer int) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Millisecond)
	defer cancel()
	ch := make(chan int, buffer)
	go func() {
		time.Sleep(50 * time.Millisecond)
		ch <- 42
	}()
	select {
	case <-ch:
	case <-ctx.Done():
	}
}

func main() {
	for range 20 {
		work(0) // leaks one goroutine per call
		work(1) // fixed: the buffered send always completes
	}
	time.Sleep(100 * time.Millisecond) // let the fixed senders finish
	pprof.Lookup("goroutineleak").WriteTo(os.Stdout, 1)
}
```

Output (addresses and file path shortened). Only the 20 unbuffered senders are reported:

```text
goroutineleak profile: total 20
20 @ 0x7ff7b8d0e6ea 0x7ff7b8ca15dc ...
#	0x7ff7b8d7ceb5	main.work.func1+0x35	.../leak/main.go:18
```

Gotchas:
- The fix is a buffer of 1 (the send always completes) or a `select` on `ctx.Done()` around the send.
- The profile uses the garbage collector to find goroutines blocked on primitives that no runnable goroutine can reach. It catches a large class of leaks, not all of them. A goroutine blocked on a channel held in a global variable may not be reported.

## Which tool when

| Need | Use | Why |
| --- | --- | --- |
| Wait for N goroutines, no errors | `sync.WaitGroup` with `wg.Go` | Simplest join, Go 1.25+ |
| Wait for N goroutines, stop on first error | `errgroup.WithContext` | First error plus cancellation |
| Bound concurrency | `errgroup` `SetLimit`, or a worker pool | Avoid unbounded goroutines on large inputs |
| Protect a map or multi-field struct | `sync.Mutex` | Keeps several fields consistent |
| Single counter, flag or config pointer | `sync/atomic` typed values | No lock; like a mutex, must not be copied after first use |
| Lazy one-time initialisation | `sync.OnceValue` or `sync.Once` | Safe under concurrent first calls |
| Hand data between stages, with timeouts | Channels, `context.Context` and `select` | Transfer ownership, stop work, unblock senders |
| Find data races | `go test -race` | Needs cgo and a C compiler |
| Find leaked goroutines | `goroutineleak` profile (Go 1.27) | Detects goroutines that can never wake |

## Common pitfalls

- Starting a goroutine with no exit path. Ask "what makes this return?" for every `go` statement.
- Closing a channel from the receiver side, or from more than one sender.
- Unbounded fan-out: one goroutine per item of a million-row input. Bound it with `SetLimit` or a pool.
- Mixing atomics and plain reads on the same variable. Every access must be atomic, or every access must hold the lock.
- Holding a mutex while doing I/O or sending on a channel. Keep critical sections short.

## References

- [The Go Programming Language Specification](https://go.dev/ref/spec)
- [The Go Memory Model](https://go.dev/ref/mem)
- [runtime package (GOMAXPROCS)](https://pkg.go.dev/runtime)
- [Go runtime design notes: Gs, Ms and Ps](https://go.dev/src/runtime/HACKING)
- [Container-aware GOMAXPROCS (Go blog)](https://go.dev/blog/container-aware-gomaxprocs)
- [sync package](https://pkg.go.dev/sync)
- [errgroup package](https://pkg.go.dev/golang.org/x/sync/errgroup)
- [Data Race Detector](https://go.dev/doc/articles/race_detector)
- [Go 1.19 release notes (typed atomics)](https://go.dev/doc/go1.19)
- [Go 1.21 release notes (OnceFunc, OnceValue)](https://go.dev/doc/go1.21)
- [Go 1.22 release notes (per-iteration loop variables)](https://go.dev/doc/go1.22)
- [Go 1.25 release notes (container-aware GOMAXPROCS, WaitGroup.Go)](https://go.dev/doc/go1.25)
- [Go 1.27 release notes (goroutine leak profile)](https://go.dev/doc/go1.27)
