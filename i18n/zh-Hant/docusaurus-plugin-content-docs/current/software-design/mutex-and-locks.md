---
sidebar_position: 4
description: 比較 C#、Go、Rust 和 Python 中的 mutex、讀寫鎖（reader-writer lock）、semaphore 和分散式鎖，涵蓋 race condition、critical section、如何選擇同步原語、async 鎖、死鎖與鎖的次序、atomic 操作、lease 和 fencing token。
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

# Mutex 與鎖

兩個請求在同一刻預留庫存中最後一件貨品，結果兩個都成功。兩個 pod 同時執行同一個夜間工作，每張發票都寄出了兩次。兩個 bug 的根源相同：共享狀態被多於一個 worker 在沒有協調的情況下修改。

這一頁整理我在 C#、Go、Rust 和 Python 中會用到的鎖：mutex、讀寫鎖、semaphore、async 鎖、跨進程鎖和分散式鎖。內容包括哪一種適合哪一類問題、每種語言中 bug 與修正的寫法，以及鎖出錯的幾種方式（死鎖、爭用、鎖跨不過進程邊界）。已經有專頁的語言細節會直接連結，不再重複。

:::note[本頁使用的版本]

C# 範例在 **.NET 10** 以 file-based app 形式執行（`dotnet run File.cs`）。`System.Threading.Lock` 需要 .NET 9 或以上。Go 範例使用 **Go 1.27**（`sync.WaitGroup.Go` 需要 Go 1.25 或以上）。Rust 範例使用 **Rust 1.100** stable。Python 範例使用 **Python 3.14**（預設、帶 GIL 的版本）。本頁每個範例都以上述版本執行過，輸出寫在註解中。

:::

## 問題所在：race condition

Race condition（競爭條件）是指結果取決於兩個或以上執行緒時序的 bug。最典型的形式是 lost update（更新遺失）。兩個請求嘗試預留最後一件貨品：

| 步驟 | 請求 A | 請求 B | 記憶體中的庫存 |
| --- | --- | --- | --- |
| 1 | 讀取庫存：1 | | 1 |
| 2 | | 讀取庫存：1 | 1 |
| 3 | 1 足夠，寫入 1 - 1 = 0 | | 0 |
| 4 | | 1 足夠，寫入 1 - 1 = 0 | 0 |

兩個請求都成功，同一件貨品賣了兩次。沒有任何東西崩潰，最終數值看起來也合理，而這個 bug 只會在高負載時出現。

大部分這類 bug 都屬於以下兩種形態：

- **Read-modify-write（讀取、修改、寫回）**：`count++` 或 `balance -= amount` 其實是一次讀取、一次計算和一次寫入。另一個執行緒可以在讀取與寫入之間寫入，令它的更新遺失。
- **Check-then-act（先檢查後行動）**：`if (stock >= qty) stock -= qty;` 先檢查條件再據此行動。條件可以在檢查與行動之間變得不再成立。

Go memory model 為底層的版本給了一個精確的名稱：**data race** 是指對某個記憶體位置的寫入，與對同一位置的另一次讀取或寫入同時發生，除非所有存取都是 atomic。一個程式可以沒有 data race 但仍然有 race condition（例如檢查和行動各自分開取鎖），所以消除 data race 是必要條件，但並不足夠。

## 互斥與 critical section

**Critical section（臨界區）** 是讀取並修改共享狀態、必須表現為一個不可分割步驟的程式碼。**Mutex**（mutual exclusion lock，互斥鎖）每次只讓一個執行緒進入 critical section。其他要求這個鎖的執行緒都要等，直至持有者釋放它。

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

鎖只有在所有人都遵守同一套規則時才有效：

- **所有對該狀態的存取都經過同一個鎖**，讀取也不例外。略過鎖的讀取者可能看到更新了一半的數值，而 memory model 甚至不保證它會看到最新的寫入。
- **整個 check-then-act 序列放在同一個 critical section 之內**，而不是兩個。
- **鎖一定會被釋放**，包括拋出例外和提早 return 的情況。每種語言都有對應的寫法：C# 的 `lock` 和 `try/finally`、Go 的 `defer`、Rust 中 drop 時自動解鎖的 guard，以及 Python 的 `with`。
- **Critical section 要短。** 一個執行緒持有鎖期間，所有需要這個鎖的執行緒都會停下來。

鎖除了提供互斥，還提供記憶體可見性。用 Go memory model 的說法，`Unlock` 的呼叫 synchronized before 下一次 `Lock` 返回，所以上一個持有者寫入的內容，下一個持有者都看得到。其他語言的鎖在設計上也提供同樣的保證。

## 選擇同步原語

| 原語 | 保證 | 典型用途 | C# | Go | Rust | Python |
| --- | --- | --- | --- | --- | --- | --- |
| Mutex | 每次一個持有者 | 共享的記憶體內狀態、check-then-act | `lock` 配合 `Lock` | `sync.Mutex` | `std::sync::Mutex` | `threading.Lock` |
| 讀寫鎖 | 多個讀取者或一個寫入者 | 讀多寫少、而且讀取有一定工作量的資料 | `ReaderWriterLockSlim` | `sync.RWMutex` | `std::sync::RwLock` | `threading` 沒有提供 |
| Semaphore | 最多 N 個持有者 | 限制對連線池或 API 的並行呼叫數 | `SemaphoreSlim` | buffered channel 或 `x/sync/semaphore` | `tokio::sync::Semaphore` | `threading.BoundedSemaphore` |
| Condition variable | 等待條件成立，等待期間釋放鎖 | 生產者與消費者、等待某個狀態 | `Monitor.Wait` 和 `Pulse` | `sync.Cond` | `std::sync::Condvar` | `threading.Condition` |
| Atomic | 不用鎖更新單一變數 | 計數器、旗標、序號 | `Interlocked` | `sync/atomic` | `std::sync::atomic` | 用 `Lock` |
| Channel 或 queue | 把資料交給單一擁有者，而不是共享 | Pipeline、分派工作 | `System.Threading.Channels` | channel | `std::sync::mpsc`、`tokio::sync::mpsc` | `queue.Queue`、`asyncio.Queue` |
| Async 鎖 | 可以跨越 `await` 持有的互斥 | 序列化 async 工作，例如刷新 token | `SemaphoreSlim(1, 1)` 配合 `WaitAsync` | 不需要（goroutine 會阻塞） | `tokio::sync::Mutex` | `asyncio.Lock` |
| 跨進程鎖 | 同一部機器上跨進程只有一個持有者 | 單一實例工作、共享本機檔案 | 具名 `Mutex` | 檔案鎖（視乎作業系統） | `std::fs::File::lock`（1.89+） | `multiprocessing.Lock` |
| 分散式鎖或 lease | 跨機器只有一個持有者，並會過期 | 只由一個節點執行排程工作 | Redis、資料庫鎖、ZooKeeper | 同左 | 同左 | 同左 |

經驗法則：

1. 先用普通的 mutex。它是最簡單的原語，在沒有爭用時也很快。
2. 如果整個狀態只是一個變數（計數器、旗標），atomic 操作已經足夠。
3. 如果可以由一個 worker 擁有狀態，其他人傳訊息給它，channel 或 queue 能完全消除共享。
4. 只有在讀取明顯佔多數、而且每次讀取都有實際工作量時，才考慮讀寫鎖。它的簿記工作比 mutex 多，轉用之前先量度。
5. 如果 critical section 內的程式碼會 await，用 async 鎖，不要用執行緒鎖。
6. 如果狀態存在於進程之外（資料庫的一行、檔案、外部 API），一旦出現第二個進程或實例，進程內的鎖就保護不了它。

## C#

### `lock` 與 `System.Threading.Lock`

`lock` 陳述式是 C# 預設的 mutex。自 .NET 9 和 C# 13 起，有專用的 `System.Threading.Lock` 類型。當鎖物件是 `Lock` 時，編譯器會把陳述式轉成 `using (x.EnterScope())`；其他參考類型則沿用 `try/finally` 中的 `Monitor.Enter` 和 `Monitor.Exit`。這個新類型和 C# 13 的其他改動在 [Modern C#](/docs/programming-langauge/c-sharp/modern-csharp) 中有介紹。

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

在一次執行中，unsafe 版本在 100,000 次本應取走所有貨品的呼叫之後，仍然顯示有 1701 件可用：數字差了 1701。加鎖的版本每次都印出 0。

`lock` 陳述式文件中的建議：

- 鎖定一個私有、專用的物件。避免 `this`（呼叫者也可以鎖它）、`Type` 實例（可經 `typeof` 和反射取得）和字串（字面值可能被 intern 而共用）。
- 不要讓不相關的資源共用同一個鎖物件，持有時間要盡量短。
- 欄位類型保持為 `Lock`。如果把 `Lock` 轉換為其他類型，編譯器會發出警告（CS9216），因為鎖定轉換後的結果會默默退回使用 `Monitor`。
- `Lock` 和 `Monitor` 都是可重入的：同一個執行緒可以再次進入，但必須退出相同次數。

`Lock` 也有 `TryEnter()` 和 `TryEnter(timeout)`，適用於不能無限期等待的情況。`Monitor.Wait`、`Pulse` 和 `PulseAll` 在 `Monitor` 之上提供 condition variable，不過生產者與消費者的程式碼通常用 channel 會更清晰（見 [C# 的 async 與 await](/docs/programming-langauge/c-sharp/async-await) 中關於 channel 的一節）。

### Async 程式碼：`SemaphoreSlim`

`lock` 區塊內不能使用 `await`：編譯器會以錯誤 CS1996 拒絕。`Monitor` 這類執行緒鎖有 thread affinity（取得鎖的執行緒必須自己釋放它），而 `await` 之後的程式碼可能在另一個執行緒上繼續執行。Async 程式碼應該用計數為 1 的 `SemaphoreSlim` 配合 `WaitAsync`：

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

二十個並行呼叫者共用一次取得。實際的程式碼還會在等待之前先檢查是否已有快取的 token（fast path），並在 token 過期之前刷新它；這個例子只保留了鎖的部分。有兩個細節要注意：

- `WaitAsync` 在 `try` **之前**呼叫。如果等待被取消，就甚麼都沒有取得，所以也不應釋放任何東西。
- `SemaphoreSlim` 不會記錄是哪個執行緒或 task 取得它。任何程式碼都可以呼叫 `Release`，所以每次成功等待都配對剛好一次釋放，是你自己的責任。

計數大於 1 時，同一個類型就變成限流而不是序列化。這種用法在 [C# 的 async 與 await](/docs/programming-langauge/c-sharp/async-await) 的「用 SemaphoreSlim 節流」一節中介紹。

### 讀寫鎖：`ReaderWriterLockSlim`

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

`ReaderWriterLockSlim` 預設為 `LockRecursionPolicy.NoRecursion`，所以同一個執行緒再次進入會拋出例外，而不是默默巢狀。它和 `Monitor` 一樣有 thread affinity，所以不適合用在持有期間會 await 的 async 程式碼中。像這樣的小型 dictionary，用普通的 `lock`、`ConcurrentDictionary`，或者每次寫入時換上一個新的 immutable snapshot，往往更簡單而且一樣快。

### 跨進程：具名 `Mutex`

`System.Threading.Mutex` 是作業系統物件。給它一個名稱，機器上每個打開同一名稱的進程都會共用它，這是防止排程工作重複執行的簡單方法：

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

執行兩次時，第二個進程印出 "Another instance is already running."。文件中的重點：

- 在 Windows 上，名稱在整個系統可見，`Global\` 和 `Local\` 前綴用來選擇所有 terminal server session 或只限目前 session。在類 Unix 系統上，名稱預設只限目前使用者。
- 如果擁有者在未釋放前終止，下一個取得 mutex 的執行緒會收到 `AbandonedMutexException`。這時它確實擁有該 mutex，但受保護的資料可能只寫了一半。
- `Mutex` 必須由取得它的執行緒釋放，所以同樣不能跨越 `await` 使用。
- 它只協調**同一部機器**上的進程。兩個容器或兩部伺服器各有各的 mutex。見本頁末段關於分散式鎖的一節。

## Go

### `sync.Mutex` 配合 `defer`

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

`sync.Mutex` 的零值就是未鎖定的 mutex，所以不需要建構函式。慣常的寫法是把 mutex 放在它所保護的欄位正上方。已鎖定的 `Mutex` 不綁定某個 goroutine（一個 goroutine 可以鎖定，另一個解鎖），但解鎖一個未鎖定的 mutex 會引發 run-time error。

### 不要複製 mutex

`Mutex`、`RWMutex`、`WaitGroup` 或 `Once` 在首次使用後都不可以被複製。最容易意外複製的方式是 value receiver：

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

`go vet` 的 `copylocks` 檢查會抓到它：

```text
main.go:15:9: Available passes lock by value: command-line-arguments.Stock contains sync.Mutex
```

任何包含 mutex 的類型都用 pointer receiver，並在 CI 中執行 `go vet ./...`。

### `sync.RWMutex` 與 `sync.OnceValue`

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

套件文件中關於 `RWMutex` 的兩條規則：一旦有寫入者在等待，新的 `RLock` 呼叫會阻塞直至它完成，所以 goroutine 不可以遞迴地取得讀鎖（可能會卡在等待中的寫入者後面而死鎖）。另外也沒有辦法把讀鎖升級為寫鎖，或者反過來降級。

`sync.OnceValue` 是做 lazy initialization 的安全方法：函式只執行一次，無論有多少個呼叫者並行呼叫，都會得到相同的結果。`sync.Map` 也存在，但它的文件形容它是特化的類型，並建議大部分程式碼使用普通 map 加上獨立的鎖。

### Race detector

Go 內置 race detector：`go test -race ./...` 或 `go run -race .` 會為記憶體存取加入檢測，並報告執行期間發生的 data race，附上衝突存取的 stack trace。它只能找到實際執行到的程式碼路徑中的 race，所以最適合用在會測試並行行為的測試上。它需要 cgo，而在 macOS 以外的系統上還需要 C 編譯器（Windows 上是較新版本的 mingw-w64）。撰寫本頁時我沒有執行它，因為測試用的機器上沒有 C 編譯器。

### 用 channel 還是 mutex？

Go 的格言是 "share memory by communicating"，但 Go wiki 的態度很務實：用 channel 來轉移資料的擁有權、分派工作單位和傳遞 async 結果；用 mutex 來保護 cache 和狀態。像上面 `Stock` 這樣由 mutex 保護的 struct 是地道的 Go 寫法。`Mutex.TryLock` 自 Go 1.18 起存在，但文件指出正確的用法很少見。至於更花巧的做法，memory model 的建議很簡短："Don't be clever."

## Rust

在 Rust 中，`Mutex<T>` 擁有它所保護的資料。存取資料的唯一途徑是 `lock()` 返回的 guard，guard 被 drop 時鎖就會釋放。忘記加鎖是編譯錯誤，而不是 race。跨執行緒共享需要 `Arc`，擁有權方面的內容在 [擁有權與借用](/docs/programming-langauge/rust/ownership-and-borrowing) 中有介紹。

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

`RwLock<T>` 的用法相同，改用 `read()` 和 `write()`。`lock()` 返回 `Result` 是因為 **poisoning**：如果執行緒在持有 guard 時 panic，鎖會被標記為 poisoned，因為資料可能只更新了一半。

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

標準函式庫文件中的重點：

- 對 `lock()` 呼叫 `unwrap()` 是常見做法：它把 panic 傳播出去，而不是在可能已損壞的資料上繼續工作。當你知道資料仍然有效時，可以用 `PoisonError::into_inner` 取回 guard。
- 在已持有 `Mutex` 的執行緒上再次鎖定，行為是未指定的：可能 panic，也可能死鎖。Rust 的 `Mutex` 不可重入。
- `RwLock` 在讀取者與寫入者之間的優先次序取決於作業系統，而在有寫入者等待時遞迴取得讀鎖可能會死鎖，和 Go 的 `RWMutex` 是同一個陷阱。
- `try_lock()` 會立即返回，而不是阻塞。

在 async 程式碼中如何在 `std::sync::Mutex` 和 `tokio::sync::Mutex` 之間選擇，請見 [Rust 非同步與 Tokio](/docs/programming-langauge/rust/async-tokio)。簡而言之，Tokio 文件指出，對普通資料而言標準 mutex 沒有問題而且往往更好；async mutex（可以跨越 `.await` 持有）主要用於 IO 資源，例如資料庫連線。

## Python

### `threading.Lock`

預設 CPython 版本中的 GIL **不會**令 `x += 1` 變成執行緒安全。Python FAQ 指出 `i = i + 1` 和 `D[x] = D[x] + 1` 這類陳述式並非 atomic，它的建議是："When in doubt, use a mutex!" 用 check-then-act 的空隙可以很容易看到這個 race：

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

在我的一次執行中，unsafe 版本印出 -400：五次提款全部通過了檢查。

Python 自 3.13 起也有不帶 GIL 的 free-threaded 版本（PEP 703）。根據 PEP 779，它自 Python 3.14 起是官方支援的版本，但仍然是獨立的 build，並非預設。本頁的加鎖規則同時適用於兩種版本。只因為有 GIL 才正確的程式碼，從來都沒有被保證正確，上面的 FAQ 已經這樣說了。

`threading` 的其他原語：

- `threading.Lock` 不屬於某個特定執行緒：任何執行緒都可以釋放它。在同一個執行緒上取得它兩次會永遠阻塞。
- `threading.RLock` 是可重入的：擁有它的執行緒可以再次取得，並必須釋放相同次數。只有擁有者可以釋放它。
- `acquire(timeout=...)` 在逾時後放棄並返回 `False`。
- `threading.Condition` 是 condition variable。生產者與消費者的程式碼通常用 `queue.Queue` 更簡單，因為它在內部處理好加鎖。
- `threading` 模組沒有讀寫鎖。

### 限制並行數量：`BoundedSemaphore`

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

限制資源用量時，`BoundedSemaphore` 比 `Semaphore` 好：釋放次數多於取得次數時，它會拋出 `ValueError`，而不是默默提高上限。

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

這是 C# `SemaphoreSlim` 範例的 Python 版本。`asyncio` 文件明確指出它的原語**不是執行緒安全的**：它們協調的是同一個 event loop 上的 task，而不是執行緒。它們的方法也不接受 `timeout` 參數，需要改用 `asyncio.wait_for()` 包住呼叫。

### 跨進程：`multiprocessing.Lock`

`multiprocessing` 為經由 `multiprocessing` 啟動的進程提供所有 `threading` 原語的對應版本（`Lock`、`RLock`、`Semaphore`、`Condition` 等）。建立子進程時把鎖傳給它們。互不相關的進程，或者其他機器上的進程，則需要檔案鎖或分散式鎖。

## 死鎖

死鎖（deadlock）是指一組執行緒中，每一個都在等待另一個持有的鎖，結果全部都無法繼續。經典例子是兩筆方向相反的轉帳：

```mermaid
flowchart LR
    T1["Transfer A to B"] -- holds --> LA["lock on account A"]
    T1 -- waits for --> LB["lock on account B"]
    T2["Transfer B to A"] -- holds --> LB
    T2 -- waits for --> LA
```

Coffman 等人在 1971 年描述了死鎖必須同時成立的四個條件：

1. **互斥（mutual exclusion）**：資源每次只能由一個執行緒持有。
2. **持有並等待（hold and wait）**：執行緒持有一個鎖的同時等待另一個。
3. **不可搶佔（no preemption）**：鎖不能從持有者手上奪走。
4. **循環等待（circular wait）**：存在一個執行緒的循環，每一個都在等下一個。

打破其中任何一個就能防止死鎖。實際做法：

- **按全域統一的次序取鎖**（打破循環等待）。下面的轉帳永遠先鎖 id 較小的帳戶：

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

- **使用逾時或 try-lock**（打破持有並等待和不可搶佔：執行緒放棄已持有的鎖，而不是無限期等待）：C# 的 `Lock.TryEnter(timeout)` 和 `SemaphoreSlim.WaitAsync(timeout)`、Rust 的 `try_lock()`、Python 的 `acquire(timeout=...)`。失敗時釋放已持有的鎖，退避一下，然後重試或回報錯誤。
- **不要在持有鎖期間做 I/O、呼叫 callback 或 `await`。** 在鎖內複製所需的資料，釋放鎖，然後才呼叫資料庫、HTTP API 或事件處理器。在你的鎖之下執行的未知程式碼，可能會嘗試取得另一個鎖，甚至同一個鎖。
- **不要重入不可重入的鎖。** Go 的 `sync.Mutex`、Rust 的 `Mutex` 和 Python 的 `threading.Lock` 都不可重入：在同一個執行緒或 goroutine 上鎖兩次會卡死（Rust 則可能 panic）。這就是 `Transfer` 拒絕 `from == to` 的原因。
- **能用一個鎖就不要用兩個。** 當兩組相關的狀態共用一個鎖，很多死鎖就會消失。

## 粒度、爭用與 atomic

鎖的粒度是一種取捨。一個粗粒度的鎖包住整個物件，容易推理，但會把所有呼叫者序列化。多個細粒度的鎖容許更多並行，但鎖的次序和橫跨多個鎖的不變式都更難做對。先用粗粒度，量度之後，只拆分確實出現爭用的那個鎖。

不用花巧程式碼也能減少爭用的方法：

- 把昂貴的工作（序列化、I/O、計算新數值）放在鎖外完成，鎖內只做最後的替換。
- 當不同 key 上的操作互相獨立時，把狀態分片，例如每個客戶或每個 bucket 一個鎖。
- 使用並行集合（.NET 的 `ConcurrentDictionary`），或者 immutable snapshot：讀取者不用加鎖就能讀取，寫入者則整個替換。

當共享狀態只是一個數字時，atomic 操作可以取代鎖：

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

在一次執行中，`plain` 最後只有 352,319。Go 有 `sync/atomic` 套件，Rust 有 `std::sync::atomic`。一旦有兩個變數必須一起改變，atomic 就不再簡單：這時不變式又需要鎖。以 atomic 構建的 lock-free 資料結構很難做對，Go memory model 的建議適用於所有語言："Don't be clever."

## 超出單一進程：分散式鎖

以上所有內容保護的都是單一進程內的記憶體。一旦服務以兩個實例運行，每個實例都有自己的 mutex，race 就會在資料庫的那一行或外部 API 的層面重新出現。

可選方案，大致由簡單到複雜：

1. **讓資料庫負責。** Unique constraint、條件式更新（`UPDATE ... SET stock = stock - 1 WHERE id = ... AND stock > 0`）、以版本欄位做 optimistic concurrency，或者在 transaction 內用 `SELECT ... FOR UPDATE` 鎖定行。PostgreSQL 還有 advisory lock：意義由應用程式定義、資料庫不會在任何資料表上強制執行的鎖。如果資料本來就在資料庫中，這通常是最好的答案。
2. **在 Redis 中使用帶 lease 的鎖。** `SET key token NX PX ttl`、只在 token 仍然相符時才釋放，以及 Redlock 的爭論，都在 [使用 Redis 實現限流與分散式鎖](/docs/redis/rate-limiting-and-locks) 中有介紹。
3. **共識系統**，例如 ZooKeeper。當鎖用來保證正確性時，Kleppmann 建議使用這類系統。

任何可能遺失的鎖都需要過期時間，否則崩潰了的持有者會永遠擋住所有人。帶過期時間的鎖就是 **lease（租約）**，而 lease 帶來新的故障模式：持有者可能暫停（長時間的 GC 停頓、緩慢的網絡、被暫停的 VM），在不知情下失去 lease，然後照樣寫入。Martin Kleppmann 的答案是 **fencing token**：每次授予鎖時遞增的數字，隨每次寫入一併送出，讓儲存系統拒絕帶有較舊 token 的寫入：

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

Kleppmann 也區分了使用分散式鎖的兩個原因。如果鎖只是為了**效率**（避免重複做同一件工作），偶爾失效只會多花一點工夫，單一 Redis 實例已經足夠。如果是為了**正確性**（兩個持有者會破壞資料），單靠鎖並不足夠：受保護的資源本身必須檢查 fencing token、版本或 constraint。

## 常見錯誤

| 錯誤 | 後果 | 修正 |
| --- | --- | --- |
| 寫入有加鎖，讀取沒有 | 讀取者看到更新了一半或過時的狀態 | 每次存取都經過同一個鎖 |
| 檢查和行動分在兩個 critical section | Race 仍然存在，只是窗口變窄 | 整個 check-then-act 放在同一個 critical section |
| `lock (this)`，或鎖定字串或 `Type` | 不相關的程式碼可以取得同一個鎖 | 鎖定私有的 `Lock` 或 object 欄位 |
| C# 中在 `lock` 內 `await` | 編譯錯誤 CS1996 | `SemaphoreSlim(1, 1)` 配合 `WaitAsync` 和 `try/finally` |
| 持有執行緒鎖期間做 I/O 或呼叫 callback | 爭用，而如果 callback 也取鎖就會死鎖 | 複製資料、釋放鎖，再做慢的工作 |
| 複製 Go 的 mutex（value receiver、複製 struct） | 每個副本各自鎖定，甚麼都保護不了 | Pointer receiver、`go vet` 的 copylocks 檢查 |
| 取鎖次序不一致 | 高負載下死鎖 | 統一的全域次序，或者只用一個鎖 |
| 重入不可重入的鎖 | 卡死（Go、Python `Lock`），panic 或卡死（Rust） | 重構，或在 Python 中真正需要時用 `RLock` |
| 在多個執行緒中使用 `asyncio.Lock` | 不是執行緒安全，行為未定義 | 執行緒用 `threading.Lock`，task 用 `asyncio.Lock` |
| 為很短的讀取區段使用 `RWMutex` 或 `RwLock` | 比普通 mutex 更慢 | 先量度，預設用 mutex |
| 多實例部署中使用進程內的鎖 | 每個實例有自己的鎖：完全沒有保護 | 資料庫 constraint、行鎖或分散式鎖 |
| 分散式鎖沒有過期時間或 fencing | 崩潰後永遠卡住，或暫停後寫入過時資料 | 帶 TTL 的 lease，並在資源端檢查 fencing token 或版本 |

## 檢查清單

- [ ] 共享狀態和保護它的鎖寫在一起並有記錄（同一個 class、struct 或模組，mutex 放在欄位旁邊）。
- [ ] 每次讀寫該狀態都經過鎖，而每個 check-then-act 都是一個 critical section。
- [ ] 每條路徑都會釋放鎖：`lock` 或 `try/finally`、`defer`、guard，或 `with`。
- [ ] 持有執行緒鎖期間不做 I/O、不呼叫 callback 或未知程式碼。
- [ ] Async 程式碼使用 async 鎖（`SemaphoreSlim`、`asyncio.Lock`，需要時用 `tokio::sync::Mutex`），永遠不會跨越 `await` 持有執行緒鎖。
- [ ] 取得多於一個鎖的程式碼，按照一個有記錄的次序取鎖。
- [ ] 單一計數器或旗標用 atomic 而不是鎖。
- [ ] Go 程式碼通過 `go vet`，並在 CI 中以 `-race` 執行並行測試。
- [ ] 實例之間共享的任何東西，都由資料庫或帶 lease 的分散式鎖保護，而不是進程內的 mutex。
- [ ] 用於保證正確性的分散式鎖，在資源端有 fencing token、版本檢查或 constraint 作後盾。

## 參考資料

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
