---
sidebar_position: 6
description: 以 std::thread、Send 與 Sync、Arc 配合 Mutex、RwLock 與原子型別、mpsc 通道、scoped threads、OnceLock 與 LazyLock，以及 Rayon 資料平行處理，講解 Rust 多執行緒程式設計，並說明何時應改用 Tokio。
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

# Rust 多執行緒

Rust 的標準函式庫提供作業系統執行緒，而它的型別系統會拒絕編譯大部分資料競爭（data race）。本頁按你通常會用到的次序介紹各種工具：普通執行緒、`Send` 與 `Sync` 規則、共享狀態、通道、scoped threads（作用域執行緒）、一次性初始化，最後是使用 [Rayon](https://docs.rs/rayon/latest/rayon/) crate 的資料平行處理。

本頁建基於 [所有權、借用與生命週期](/docs/programming-langauge/rust/ownership-and-borrowing)。如果是有大量連線的 I/O 密集型工作，請改讀 [Async Rust 與 Tokio](/docs/programming-langauge/rust/async-tokio)。

已於 2026 年 12 月對照官方文件核實（Rust 1.100，edition 2024，rayon 1.12）。所有範例都已在 Rust Playground 上執行（stable 1.100.1，edition 2024）。

## 何時適合使用執行緒

以下情況適合使用執行緒：可以拆分的 **CPU 密集型工作**（解析大量檔案、雜湊、影像處理）、**少數長時間運行的背景工作**（指標上傳器、佇列 worker），以及無法改成 async 的**阻塞式 API**（部分資料庫驅動程式、FFI 呼叫）。執行緒不適合處理數以千計、大部分時間閒置的網絡連線。每條作業系統執行緒都有自己的堆疊和排程成本，在這種情況下 async 任務便宜得多。

## 產生執行緒

`std::thread::spawn` 會啟動一條作業系統執行緒，並回傳 `JoinHandle<T>`。呼叫 `join()` 會等待該執行緒完成並取得它的結果。閉包必須是 `Send + 'static`，所以不能借用局部變數。請用 `move` 閉包把所有權轉移到執行緒內。

`thread::available_parallelism()`（自 Rust 1.59 起穩定）估算同時可以有效運行多少條執行緒。在 Linux 上它會考慮 cgroup 的 CPU 配額（cgroup v2 自 Rust 1.61 起，cgroup v1 自 1.64 起），這在容器中很重要。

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

陷阱：

- 沒有 `move` 的話，編譯器會以 E0373（"closure may outlive the current function"）拒絕該閉包，因為執行緒可能比它借用的局部變數活得更久。
- 丟棄 `JoinHandle` 會令執行緒變成分離（detached）狀態。當 `main` 返回時，進程會結束，分離的執行緒會在工作途中被終止。重要的工作要 join。
- 在預設的 `panic = "unwind"` 下，執行緒內的 panic 不會令整個進程崩潰，而是在 `join()` 時以 `Err` 形式出現。對該結果呼叫 `expect` 會在呼叫端再次引發 panic。如果 Cargo profile 設定了 `panic = "abort"`，整個進程會直接中止。
- `available_parallelism` 只是估算。文件警告它可能高估或低估（affinity mask、沙盒環境），而且不會考慮 `ulimit` 設定的執行緒上限。必須準備後備值。

## Send 與 Sync：編譯器如何阻止資料競爭

兩個由編譯器自動實作的標記特徵（marker trait），決定甚麼可以跨越執行緒邊界：

- **`Send`**：值的所有權可以移動到另一條執行緒。
- **`Sync`**：共享參考 `&T` 可以同時在多條執行緒中使用。

`thread::spawn` 要求 `F: FnOnce() -> T + Send + 'static` 以及 `T: Send + 'static`。如果閉包捕獲了不是 `Send` 的東西，例如 `Rc<T>`（非原子的參考計數）或 `MutexGuard`，程式就無法編譯。常見型別的完整表格見 [所有權與借用一頁](/docs/programming-langauge/rust/ownership-and-borrowing)。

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

把 `Rc` 傳給 `thread::spawn`（或取消上面那行的註解），建置就會以 E0277 失敗："`Rc<String>` cannot be sent between threads safely"。正確的修正是改用 `Arc`，絕不是 `unsafe impl Send`。

## 共享狀態

### `Arc<Mutex<T>>`

`Arc` 讓多條執行緒共同擁有同一個值。`Mutex` 確保同一時間只有其中一條執行緒能存取內部資料。`lock()` 會回傳一個 guard；guard 被丟棄時鎖便會釋放。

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

陷阱：

- guard 的作用域要盡量短。慢的工作（I/O、繁重運算）應在取鎖之前或釋放鎖之後進行。
- 不同執行緒以不同次序鎖住兩個 mutex 會造成死鎖。請定下一個全域的上鎖次序。
- 絕不要跨越 `.await` 持有 `std::sync::MutexGuard`。見 [Async Rust 與 Tokio](/docs/programming-langauge/rust/async-tokio)。

### Mutex poisoning

如果執行緒在持有鎖時 panic，該 mutex 就會變成 **poisoned（中毒）**：之後的 `lock()` 呼叫會回傳 `Err(PoisonError)`，因為資料可能只更新了一半。大部分程式碼中的 `unwrap()` 會刻意把這個 panic 傳播出去。如果你能修復或忽略該狀態，`PoisonError::into_inner` 仍然可以取得 guard，而 `Mutex::clear_poison`（自 Rust 1.77 起穩定）會重設該旗標。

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

worker 執行緒的 panic 訊息會輸出到 stderr，這是預期之內的。Poisoning 只屬提示性質：它告訴你某個不變式可能已被破壞，但不會修正任何東西。`RwLock` 只會在執行緒持有寫入鎖時 panic 才會中毒；讀取者 panic 不會令它中毒。

### `RwLock` 與原子型別

`RwLock` 容許多個讀取者或一個寫入者。當讀取佔多數、而且每次讀取會持有鎖一段時間時，它才有幫助；如果臨界區很細小，`Mutex` 通常一樣快。`AtomicUsize`、`AtomicBool` 等原子型別可以在不用鎖的情況下處理單一整數或旗標。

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

| `Ordering` | 用途 |
| --- | --- |
| `Relaxed` | 只關心數值本身的計數器與統計數字 |
| `Release`（store）配合 `Acquire`（load） | 發佈資料：在 `Release` store 之前寫入的一切，在對應的 `Acquire` load 之後都可見 |
| `AcqRel` | 同時消費與發佈的讀取、修改、寫入操作（`fetch_add`、`compare_exchange`） |
| `SeqCst` | 所有 `SeqCst` 操作共享一個全域次序。最強的選擇；不肯定時由此開始，之後改用仍然正確的最弱 `Ordering` |

陷阱：

- 原子型別只保護一個值。分開更新的兩個原子變數並不構成一致的快照；涉及多個欄位的不變式請用 `Mutex`。
- `RwLock` 的寫入者會否被餓死，取決於作業系統的實作。文件沒有保證任何公平性。

## 以 `mpsc` 傳遞訊息

The Book 引用了 Go 文件中的一句口號："Do not communicate by sharing memory; instead, share memory by communicating."（不要以共享記憶體來溝通，而要以溝通來共享記憶體。）`std::sync::mpsc` 是多生產者、單消費者的通道。每個生產者 clone 一個 `Sender`。`mpsc::channel()` 沒有容量上限；`mpsc::sync_channel(n)` 有容量上限，滿了便會阻塞傳送者，從而提供背壓（backpressure）。自 Rust 1.72 起，`Sender` 亦是 `Sync`。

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

陷阱：

- 迭代 `Receiver` 只會在**所有** `Sender` 都被丟棄後才結束。忘記對原本的 `tx` 呼叫 `drop(tx)` 是典型的卡死原因。
- 接收者消失後，`send` 會回傳 `Err`。要決定這代表「停止」還是「程式錯誤」。
- 沒有上限的通道配上慢的消費者，會無限制地增長。管線（pipeline）應優先使用 `sync_channel`。
- 需要多個消費者時，可使用 `crossbeam-channel` 之類的 crate，或把 `Receiver` 放在 `Mutex` 後共享。

## Scoped threads

`std::thread::scope`（自 Rust 1.63 起穩定）會在返回前 join 所有在其中產生的執行緒。由於有這個保證，scoped threads 可以借用局部資料：不需要 `Arc`，不需要 `'static`，也不需要 clone。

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

陷阱：

- 如果某條被自動 join 的執行緒 panic 了，`scope` 本身也會 panic。要處理錯誤，請在 scope 內自行 join 該 handle。
- 借用規則仍然適用：兩條執行緒不能同時取得同一份資料的 `&mut`。請先拆分（`split_at_mut`、`chunks_mut`）。

## 一次性初始化：`OnceLock` 與 `LazyLock`

只計算一次、之後只會讀取的全域狀態很常見：查找表、已編譯的 regex、設定值。標準函式庫現在已涵蓋以往 `lazy_static` 與 `once_cell` 的用途：

- `OnceLock<T>`（自 Rust 1.70 起穩定）：一個空的儲存格，在執行期以 `set` 或 `get_or_init` 填入一次。
- `LazyLock<T>`（自 Rust 1.80 起穩定）：在首次存取時由閉包建立的值。

兩者都是執行緒安全的。如果多條執行緒競相初始化，只有一個閉包會執行，其餘會等待。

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

陷阱：

- 如果 `LazyLock` 的閉包 panic，該鎖會中毒，之後每次存取都會 panic。與 `Mutex` 不同，它沒有類似 `into_inner` 的復原方法。初始化邏輯應保持簡單、不會失敗。
- static 項目在程式結束時永遠不會執行 `Drop`，所以不要依賴 static 的解構函式去 flush 檔案或關閉連線。
- 全域可變狀態始終是全域狀態。應優先明確傳遞值；這兩者用於以讀取為主的資料。

## 以 Rayon 進行資料平行處理

Rayon 能把循序的迭代器變成平行的迭代器，通常只需把 `iter()` 改成 `par_iter()`。它運行一個全域的 work-stealing（工作竊取）執行緒池，並替你拆分工作。把它加到 `Cargo.toml`（rayon 1.12 需要 Rust 1.80 或更新版本）：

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

陷阱：

- 執行緒池的大小取自 `RAYON_NUM_THREADS` 環境變數，否則是邏輯 CPU 的數目。文件指出這個預設行為將來可能會改變；如果需要固定數目，請在啟動時呼叫一次 `rayon::ThreadPoolBuilder::new().num_threads(n).build_global()`。
- 平行處理有額外開銷。輸入很少或每個項目的工作很輕時，循序版本可能更快。請實際量度。
- 不要在 `par_iter` 內鎖住共享的 `Mutex`；執行緒會在它前面排隊。請用 `map` 再配合 `sum`、`reduce`、`fold` 或 `collect`。
- 不要在 Rayon 任務內阻塞（網絡、sleep），否則會令執行緒池資源枯竭。

### Rayon 還是 Tokio？

兩者解決不同的問題。Rayon 用於 **CPU 密集型**工作：讓每個核心保持忙碌直至工作完成。Tokio 用於 **I/O 密集型**工作：數以千計、大部分時間在等待 socket 與計時器的任務。在 Tokio 服務內，不要在 async worker 執行緒上進行繁重運算。短暫的阻塞呼叫可用 `tokio::task::spawn_blocking`，CPU 密集的工作則可交給 Rayon，再經 `tokio::sync::oneshot` 通道把結果送回。詳情見 [Tokio 一頁](/docs/programming-langauge/rust/async-tokio)。

## 甚麼情況用甚麼工具

| 需要 | 使用 | 原因 |
| --- | --- | --- |
| 執行背景工作並取得結果 | `thread::spawn` 與 `JoinHandle` | 最簡單；自行擁有資料 |
| 在 worker 執行緒中借用局部資料 | `thread::scope` | 執行緒會在借用結束前被 join |
| 多條執行緒更新同一個結構 | `Arc<Mutex<T>>` | 同一時間只有一個寫入者，容易推理 |
| 讀取為主、寫入稀少、讀取時間較長 | `Arc<RwLock<T>>` | 讀取者可以平行運行 |
| 單一計數器或旗標 | `AtomicUsize`、`AtomicBool` | 不用鎖；選擇最弱但正確的 `Ordering` |
| 多階段管線、多個生產者配一個消費者 | `mpsc::channel` 或 `mpsc::sync_channel` | 所有權隨訊息移動；沒有共享狀態 |
| 只建立一次的唯讀全域值 | `LazyLock` 或 `OnceLock` | std 內建、執行緒安全的一次性初始化 |
| 拆分大型 CPU 密集的集合處理工作 | Rayon `par_iter` | 工作竊取，程式碼改動極少 |
| 大量並行網絡連線 | Tokio | 以低成本任務取代作業系統執行緒 |

## 常見陷阱

| 陷阱 | 症狀 | 修正 |
| --- | --- | --- |
| 產生執行緒的閉包忘了 `move` | E0373，閉包可能比目前函式活得更久 | 加上 `move`，或用 `thread::scope` 來借用 |
| 把 `Rc` 傳到執行緒 | E0277，無法安全地在執行緒之間傳送 | 改用 `Arc`，或使用通道 |
| 在執行緒之間共享 `RefCell`，例如 `Arc<RefCell<T>>` | E0277，無法安全地在執行緒之間共享（當 `T: Send` 時 `RefCell<T>` 是 `Send`，所以移動它沒有問題，但它不是 `Sync`） | 改用 `Arc<Mutex<T>>` 或 `Arc<RwLock<T>>` |
| 上鎖次序不一致 | 程式卡死而且沒有錯誤訊息 | 定下一個全域上鎖次序，或只用一個鎖 |
| 原本的 `Sender` 從未被丟棄 | 接收迴圈永遠不會結束 | 為生產者 clone 之後呼叫 `drop(tx)` |
| 以 `Relaxed` 發佈資料 | 罕見、視乎平台的錯誤讀取 | `Release` store 配合 `Acquire` load |
| 以 `unsafe impl Send` 令編譯器閉嘴 | 資料競爭、未定義行為 | 改正型別：`Arc`、`Mutex`、通道 |

## 參考資料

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
