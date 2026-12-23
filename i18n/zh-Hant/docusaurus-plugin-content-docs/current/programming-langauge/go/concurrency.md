---
sidebar_position: 3
description: Go 如何把 goroutine 排程到 OS 執行緒上，以及何時使用 WaitGroup、Mutex、atomic、Once、channel、errgroup 和 race detector，附可直接執行的範例。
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

# Go 的並行與多執行緒

Go 不會直接把執行緒交給你。你用 `go` 關鍵字啟動 goroutine，runtime 再把它們排程到一個細小的 OS 執行緒池上。這令同時執行幾千個並行任務變得很便宜，但每個共用變數仍然需要同步，和 C# 或 Rust 的執行緒完全一樣。本頁涵蓋排程器、`sync` 套件、channel、`errgroup`，以及找出 race 和洩漏的工具。

每個範例都是完整程式，已在 windows/amd64 上用 Go 1.27.5 檢查過（`go vet` 無警告，並列出真實的 `go run .` 輸出）。有幾個範例使用 `sync.WaitGroup.Go`，所以需要 Go 1.25 或以上，而 module 的 `go` 行亦應寫 1.25 或更高。`errgroup` 範例使用 `golang.org/x/sync` v0.25.0，它的 `go.mod` 要求 Go 1.26 或以上。關於 module 和工具鏈，請看 [Go 概覽](/docs/programming-langauge/go/overview)。想和其他 runtime 比較，可以看 [C# 的 async 和 await](/docs/programming-langauge/c-sharp/async-await) 以及 [用 Tokio 寫 async Rust](/docs/programming-langauge/rust/async-tokio)。

## Goroutine、OS 執行緒與 sync.WaitGroup

Runtime 使用 M:N 排程器。它的設計筆記列出三種資源：**G** 是 goroutine（起初只有一個細小的 stack，按需要增長），**M** 是 OS 執行緒，**P** 是 M 執行 Go 程式碼時必須持有的排程 context。P 的數量剛好等於 `GOMAXPROCS`，所以 `GOMAXPROCS` 限制的是*同一時間*有多少條執行緒在執行 Go 程式碼。卡在系統呼叫中的執行緒不計算在內，因此程式的 OS 執行緒數目可以多於 `GOMAXPROCS`。執行緒總數預設上限是 10,000（`runtime/debug.SetMaxThreads`），超過的話程式會崩潰。

**感知容器的預設值（Go 1.25+）。** Go 1.25 之前，`GOMAXPROCS` 預設等於 `runtime.NumCPU()`。從 Go 1.25 起，預設值亦會考慮 CPU affinity mask，以及在 Linux 上的 cgroup CPU bandwidth 限制（即 Kubernetes 的 CPU *limit*，而不是 CPU *request*）。小數的限制會向上取整，而除非機器少於 2 個 CPU，或 CPU affinity mask 容許的 CPU 少於 2 個，預設值不會低於 2。Runtime 亦會定期重新檢查這個值。如果你設定了 `GOMAXPROCS` 環境變數或呼叫 `runtime.GOMAXPROCS(n)`，這兩種行為都會關閉；而且只有當 main module 的 `go` 行是 1.25 或更新時才會生效（對 1.24 或以下，預設是 `GODEBUG=containermaxprocs=0` 和 `updatemaxprocs=0`）。

要等待一組已知的 goroutine，用 `sync.WaitGroup`。Go 1.25 新增的 `WaitGroup.Go` 會遞增計數器、啟動 goroutine，並在函式返回時遞減計數器。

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

在一部 16 執行緒手提電腦上的輸出：

```text
logical CPUs: 16
GOMAXPROCS: 16
goroutines while sleeping: 10001
goroutines after Wait: 1
result-0 result-9999
```

`goroutines after Wait: 1` 這一行很常見，但並不保證。只要每個 goroutine 都呼叫了 `Done`，`Wait` 就會返回，而這時 runtime 未必已經回收所有 goroutine，所以數字可能短暫地較高。

注意事項：
- 一萬個正在 sleep 的 goroutine 不需要一萬條執行緒。Sleep 中或卡在 channel 上的 goroutine 會 park 起來，不會佔用 M。提高 `GOMAXPROCS` 只對 CPU-bound 的工作有幫助。
- 在有 CPU 限制的容器內，如果 module 版本是 Go 1.24 或更舊，`GOMAXPROCS` 可能遠高於配額，導致 CPU throttling。把 `go` 行改為 1.25+ 就能解決，不需要第三方函式庫。
- Go 1.25 之前的寫法是在 `go` 語句*之前*呼叫 `wg.Add(1)`，並在 goroutine 內 `defer wg.Done()`。在 goroutine 內呼叫 `Add` 會和 `Wait` 產生 race。從 Go 1.25 起，`go vet` 的 `waitgroup` analyzer 會報告放錯位置的 `Add`。
- 傳給 `wg.Go` 的函式不可以 panic，而 `WaitGroup` 不會收集錯誤。任務可能失敗時請用 `errgroup`。從 Go 1.22 起，每次迴圈迭代都會得到一個新的 `i`，所以在 closure 中捕捉它是安全的。

## 共用狀態：sync.Mutex 和 sync.RWMutex

當幾個 goroutine 讀寫同一個資料結構時，例如一個 map，或一個有多個欄位而且必須一起改變的 struct，就用 mutex。`RWMutex` 容許多個讀者同時進入，但寫者會獨佔存取。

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

輸出：`hits: 100`。

注意事項：
- 包含 mutex 的 struct 在首次使用後切勿複製，要傳 pointer。`go vet`（`copylocks` 檢查）會報告這類複製。
- Go 的 mutex 不可重入。同一個 goroutine 呼叫 `Lock` 兩次會死鎖。
- 普通的 map 並不支援並行寫入，runtime 可能會以 `fatal error: concurrent map writes` 中止。只有在讀取明顯佔多數時 `RWMutex` 才划算，所以由 `Mutex` 換過去之前先量度。

## sync/atomic 型別化數值和 sync.Once

單一數值，例如計數器、旗標或指向不可變 config 的 pointer，就用 atomic。Go 1.19 新增了型別化數值 `atomic.Bool`、`Int32`、`Int64`、`Uint32`、`Uint64`、`Uintptr` 和 `Pointer[T]`，強制每次存取都經過 atomic API。一次性初始化用 `sync.Once`（`once.Do(f)`）或 `sync.OnceFunc`；如果初始化函式會返回值，就用 `OnceValue` / `OnceValues`（後三者在 Go 1.21 新增）。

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

輸出：`loading config (runs once)`，然後是 `requests: 1000` 和 `config version: 2`。

注意事項：
- 連續兩個 atomic 操作合起來並不是 atomic 的；如果某個不變條件橫跨幾個欄位，請用 mutex。`atomic.Pointer` 令交換 pointer 這個動作變成 atomic，但不包括它背後的 struct，所以要把被指向的值當作唯讀，要修改就儲存一個新的值。
- 如果 `Once` 的函式 panic，`Once` 仍然當它已完成。`OnceValue` 每次被呼叫都會用同一個值再次 panic。

## Channel、緩衝與 select

Channel 在 goroutine 之間傳遞值，同時亦令它們同步。無緩衝 channel 是一次交收：發送會等待接收者（下面的 worker pool 使用無緩衝 channel）。有緩衝 channel 則令兩邊脫鈎，直至緩衝區填滿為止。`select` 同時等待多個 channel 操作，並執行最先就緒的那一個。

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

輸出：`job 0`、`job 1`、`job 2`、`after close: 0 false`，然後是 `gave up: context deadline exceeded`。

關閉規則：
- 只有發送者會關閉 channel，而且只在不會再發送任何值時才關閉。接收者永遠不關閉。
- 向已關閉的 channel 發送、關閉已關閉的 channel、以及關閉 nil channel，全部都會 panic。
- 從已關閉的 channel 接收，會先返回剩餘的緩衝值，之後返回零值並且 `ok == false`。`for range ch` 會在這時停止。
- 對 nil channel 的操作會永遠阻塞；在 `select` 中，把 channel 變數設為 nil 就能停用那個 case。Channel 不需要關閉也能被垃圾回收，所以只在要表示不會再有值時才關閉它。

## Worker pool、fan-out 和 fan-in

Worker pool 限制並行數量：固定數目的 goroutine 從同一個 channel 讀取工作（fan-out），而它們的結果匯合到一個 channel（fan-in）。關鍵細節是誰關閉甚麼。生產者關閉 `jobs`，而另一個獨立的 goroutine 在所有 worker 返回後才關閉 `results`。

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

輸出：`sum of squares 1..10: 385`。

注意事項：
- 在 worker 內關閉 `results`，只要另一個 worker 一發送就會 panic。要在 `wg.Wait()` 之後才關閉。
- 如果消費者提早停止讀取，worker 會永遠卡在 `results <- ...`。若有可能提早退出，請傳入 `context.Context`，並在每次發送時用 `select` 同時等待 `ctx.Done()`。結果按完成次序到達，而不是輸入次序，所以如果次序重要，就要附帶索引。

## errgroup：context 取消與 SetLimit

`golang.org/x/sync/errgroup` 是一個會同時返回第一個錯誤的 `WaitGroup`。`errgroup.WithContext` 返回一個 context，當任何函式第一次返回非 nil 錯誤時（或 `Wait` 返回時）就會被取消。`SetLimit(n)` 限制同時活躍的 goroutine 數目，而 `Go` 會阻塞直至有空位。用 `go get golang.org/x/sync` 加入這個 module（撰寫本文時為 v0.25.0；它的 `go.mod` 寫的是 `go 1.26.0`，所以這個範例需要 Go 1.26 或以上）。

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

輸出：`done 0` 和 `done 1`（次序不定），然後是 `first error: id 3: item failed`。

注意事項：
- 取消是合作式的。你的函式必須留意 `ctx.Done()`，否則在兄弟 goroutine 失敗後仍會繼續執行。
- Context 被取消後，`errgroup` 仍會繼續啟動新的函式。像上面一樣在迴圈中檢查 `ctx.Err()`，才能停止派發工作。
- `Wait` 只返回第一個錯誤。如果你需要全部錯誤，就要自己收集（例如在 mutex 保護下用 `errors.Join`）。當 group 中仍有活躍的 goroutine 時，不要更改上限。

## Race detector

Data race 是指兩個 goroutine 在同一時間存取同一塊記憶體，其中最少一個是寫入，而且沒有同步。用 `-race` 建置或測試，runtime 就會為觀察到的每個 race 輸出一段 `WARNING: DATA RACE` 訊息和雙方的 stack trace。它只會在實際執行到的程式路徑上找到 race，所以要配合能觸發並行的測試。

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

這個程式能通過 `go vet`，而 `go run .` 某一次印出 `counter: 972`；結果每次執行都不同。以下要求來自 race detector 文件：
- 它需要 cgo，而除了 macOS 之外的所有平台都需要已安裝的 C 編譯器。在 Windows 上（只支援 windows/amd64），從 Go 1.21 起，C 編譯器必須附帶第 8 版或以上的 mingw-w64 runtime 函式庫。
- 在測試機上，`go run -race .` 失敗並顯示 `go: -race requires cgo; enable cgo by setting CGO_ENABLED=1`，而設定 `CGO_ENABLED=1` 後則顯示 `cgo: C compiler "gcc" not found`。請安裝 mingw-w64 GCC，或改為在 Linux CI 中執行 `-race`。它會令記憶體用量增加、執行變慢，所以應在測試和 CI 中使用，而不是用於正式版本。

## Goroutine 洩漏

當 goroutine 永遠卡在一個沒有任何東西會釋放的 channel、mutex 或條件上，它就洩漏了。它會令自己的 stack 和所有引用的東西一直存活。最常見的原因是提早返回，令發送者沒有接收者。Go 1.26 新增了實驗性的 `goroutineleak` profile，Go 1.27 則令它在 `runtime/pprof` 中正式可用，並成為 `net/http/pprof` 的 `/debug/pprof/goroutineleak` endpoint。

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

輸出（位址和檔案路徑已縮短）。只有 20 個無緩衝的發送者被報告：

```text
goroutineleak profile: total 20
20 @ 0x7ff7b8d0e6ea 0x7ff7b8ca15dc ...
#	0x7ff7b8d7ceb5	main.work.func1+0x35	.../leak/main.go:18
```

注意事項：
- 修正方法是使用大小為 1 的緩衝（發送一定能完成），或在發送時用 `select` 同時等待 `ctx.Done()`。
- 這個 profile 利用垃圾回收器，找出卡在沒有任何可執行 goroutine 能觸及的同步原語上的 goroutine。它能捕捉一大類洩漏，但不是全部。卡在全域變數所持有的 channel 上的 goroutine 可能不會被報告。

## 何時用哪個工具

| 需要 | 使用 | 原因 |
| --- | --- | --- |
| 等待 N 個 goroutine，沒有錯誤 | `sync.WaitGroup` 配合 `wg.Go` | 最簡單的 join，Go 1.25+ |
| 等待 N 個 goroutine，遇到第一個錯誤就停止 | `errgroup.WithContext` | 第一個錯誤加上取消 |
| 限制並行數量 | `errgroup` `SetLimit`，或 worker pool | 避免大量輸入時無上限地開 goroutine |
| 保護 map 或多欄位 struct | `sync.Mutex` | 令多個欄位保持一致 |
| 單一計數器、旗標或 config pointer | `sync/atomic` 型別化數值 | 不用鎖；但與 mutex 一樣，首次使用後不可複製 |
| 延遲的一次性初始化 | `sync.OnceValue` 或 `sync.Once` | 首次呼叫同時發生時仍然安全 |
| 在階段之間傳遞資料，並設定逾時 | Channel、`context.Context` 和 `select` | 轉移擁有權、停止工作、解除發送者阻塞 |
| 找出 data race | `go test -race` | 需要 cgo 和 C 編譯器 |
| 找出洩漏的 goroutine | `goroutineleak` profile（Go 1.27） | 偵測永遠不會醒來的 goroutine |

## 常見陷阱

- 啟動一個沒有退出路徑的 goroutine。每個 `go` 語句都要問：「甚麼會令它返回？」
- 由接收者那邊關閉 channel，或由多於一個發送者關閉。
- 無上限的 fan-out：一百萬行輸入，每項一個 goroutine。用 `SetLimit` 或 pool 限制它。
- 對同一個變數混用 atomic 和普通讀取。要麼每次存取都是 atomic，要麼每次存取都持有鎖。
- 持有 mutex 時做 I/O 或向 channel 發送。臨界區要保持簡短。

## 參考資料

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
