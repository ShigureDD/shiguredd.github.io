---
sidebar_position: 3
description: 以 Tokio 編寫用於生產環境服務的非同步 Rust，涵蓋惰性 future 與輪詢、Tokio 執行環境、任務與 JoinSet、select!、通道、如何選擇互斥鎖、spawn_blocking、逾時、優雅關閉、取消安全、特徵中的 async fn，以及一個以 Axum 編寫的小型訂單服務。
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

# 以 Tokio 編寫非同步 Rust

非同步 Rust 讓一條執行緒同時處理數以千計進行中的 I/O 操作（socket、資料庫查詢、計時器），而毋須為每個操作各開一條執行緒。你以 `async` 與 `.await` 寫出看似循序的程式碼；編譯器會把它轉換成狀態機，再由 Tokio 之類的 runtime（執行環境）在一個小型執行緒池上驅動這些狀態機。

本頁建基於 [Rust 概覽](/docs/programming-langauge/rust/overview) 及 [所有權、借用與生命週期](/docs/programming-langauge/rust/ownership-and-borrowing)。它沿用整個系列的同一個貫穿範例：一個小型訂單服務，包含 `Order` 結構、`Money` newtype、一個 repository 特徵及一個 HTTP 端點。本頁及測試頁採用簡化模型，即 `Order { id, customer, total }` 及以仙為單位的 `Money(pub i64)`，與概覽頁中較完整的 `Order` 及 `Money` 型別互相獨立。相關測試見 [測試與工具](/docs/programming-langauge/rust/testing-and-tooling)。

於 2026 年 12 月對照官方文件及 crates.io 核實：

| 項目 | 本頁所用版本 |
| --- | --- |
| Rust | 1.100 stable（2026 年 11 月），edition 2024 |
| `tokio` | 1.54（MSRV 1.85；LTS 版本線 1.51.x 及 1.53.x） |
| `tokio-util` | 0.7 |
| `axum` | 0.8（0.8.9） |
| `serde` / `serde_json` | 1 |
| `thiserror` / `anyhow` | 2 / 1 |
| `tracing` / `tracing-subscriber` | 0.1 / 0.3 |
| `tower-http` | 0.7 |

範例以 edition 2024 為目標，但並未為本頁實際編譯。較長的範例標示為示意用途（illustrative）。

## 何時使用 async，何時不應使用

以下情況適合使用非同步 Rust：

- 程式屬於 **I/O 密集且高並行**：HTTP API、gRPC 服務、代理伺服器、WebSocket 伺服器、訊息消費者、網絡爬蟲。
- 你需要在大量網絡呼叫之間進行 **逾時、取消及扇出（fan-out）**；async 令這些操作可以組合。
- 你所依賴的生態系統本身已是非同步（Axum、`sqlx`、`reqwest`、`tonic`）。

以下情況不應選用 async：

- 工作屬於 **CPU 密集**（解析大型檔案、影像處理、壓縮）。請使用執行緒或 `rayon`；async 會增加開銷，亦不會令運算加快。
- 程式只作 **少量循序呼叫**，例如小型 CLI。阻塞式客戶端（例如 `reqwest::blocking` 或 `ureq`）較簡單、編譯較快，而且毋須 runtime。
- 你正在編寫一個核心邏輯不涉及 I/O 的 **函式庫**。請保持同步及不綁定任何 runtime，讓呼叫者自行決定。

## Future 是惰性的

`async fn` 會回傳一個實作 `Future` 的值。呼叫它時 **甚麼也不會發生**，直至有程式碼 await 或輪詢（poll）它為止。

```rust
async fn load_order(id: u64) -> Option<Order> {
    // ... 與資料庫溝通 ...
    None
}

async fn handler() {
    let fut = load_order(42); // 此時仍未發生任何事
    let order = fut.await;    // 函式主體現在才執行
    println!("{order:?}");
}
```

:::note 如果你來自 C# 或 Go
C# 的 `Task` 是 **熱的（hot）**：你一呼叫方法，它便開始執行。Go 的 `go f()` 會立即啟動一個 goroutine。Rust 的 future（未來值）是 **冷的（cold）**：如果你建立一個 future 卻在未 await 之前將其丟棄，函式主體永遠不會執行。編譯器會就此發出警告（`unused_must_use`），請把這個警告視作錯誤。
:::

## Future 特徵與輪詢

標準函式庫定義了這個 trait（特徵），但沒有規定由誰去呼叫它：

```rust
pub trait Future {
    type Output;
    fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output>;
}
```

- 完成時 `poll` 回傳 `Poll::Ready(value)`；仍在等待某些事情時則回傳 `Poll::Pending`。
- 在回傳 `Pending` 之前，future 會安排在可以繼續推進時（socket 變得可讀、計時器觸發）呼叫 `cx` 中的 **waker（喚醒器）**。
- 然後 executor（執行器）會再次輪詢它。過程中沒有任何忙碌等待（busy-wait）。

編譯器會把每個 `async fn` 轉換成類似 enum 的狀態機，每個 `.await` 位置對應一個狀態。跨越 `.await` 仍然存活的區域變數會成為該狀態機的欄位，這正是它們的型別會影響 `Send` 的原因（見 [常見陷阱](#pitfalls)）。

```mermaid
flowchart LR
    E["Executor"] -->|"poll()"| F["Future (state machine)"]
    F -->|"Ready(value)"| D["Done: return value"]
    F -->|"Pending + register waker"| R["Reactor: epoll / kqueue / IOCP, timers"]
    R -->|"wake()"| E
```

## 為何 Rust 需要 runtime

標準函式庫提供 `Future` 特徵及 `async` / `.await` 語法，但 **沒有 executor、沒有非同步 I/O，亦沒有計時器**。這是刻意的取捨：嵌入式開發板、瀏覽器（WebAssembly）與伺服器所需的 executor 截然不同。

runtime 提供：

| 組件 | 作用 |
| --- | --- |
| 排程器 | 輪詢任務；Tokio 的多執行緒排程器在各工作執行緒之間使用工作竊取（work stealing） |
| I/O 驅動程式（reactor） | 向作業系統註冊 socket（epoll、kqueue、IOCP），並在其就緒時喚醒任務 |
| 計時器 | `sleep`、`timeout`、`interval` |
| 非同步基本元件 | 以讓出（yield）代替阻塞執行緒的通道、互斥鎖、信號量 |

Tokio 是伺服器的預設之選，亦是 Axum、`tonic`、`hyper` 及 `sqlx` 的基礎。其他領域亦有替代方案，例如 `smol`（小巧、通用）及 `embassy`（嵌入式）。`async-std` 已停止開發；其 README 引導使用者改用 `smol`。

## Pin 的概要

future 的狀態機可能在跨越 `.await` 時持有指向其自身欄位的參考（例如一個緩衝區及指向它的切片）。若在記憶體中移動該值，參考便會懸空。`Pin<&mut Self>` 是一項承諾：future 一旦被輪詢過，便不會再被移動。

在應用程式程式碼中，你甚少需要親自寫 `Pin`。你會在三個地方遇到它：

- 以同一型別儲存不同的 future：`Pin<Box<dyn Future<Output = T> + Send>>`。
- 在迴圈中以 `select!` 反覆輪詢同一個 future：先以 `std::pin::pin!` 或 `tokio::pin!` 將其固定（pin）。
- 手動實作 `Future` 或 `Stream`，這屬於函式庫層面的工作。

```rust
use std::pin::pin;
use tokio::time::{Duration, sleep};

let mut deadline = pin!(sleep(Duration::from_secs(30)));
loop {
    tokio::select! {
        _ = &mut deadline => break,          // 同一個 sleep future，每次迴圈再次輪詢
        msg = rx.recv() => match msg {
            Some(m) => handle(m).await,
            None => break,                   // 通道已關閉
        },
    }
}
```

## Tokio 基礎

### 依賴項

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

應用程式使用 `features = ["full"]` 並無問題。函式庫則應只啟用實際用到的功能（例如 `rt`、`macros`、`sync`、`time`、`net`），以免把功能強加於使用者。

### `#[tokio::main]` 與 runtime 類型

```rust
#[tokio::main]
async fn main() {
    println!("running inside the Tokio runtime");
}
```

此巨集會建立一個 runtime，並對你的 `async fn main` 呼叫 `block_on`。需要調校時，明確寫法會較有用：

```rust
fn main() -> std::io::Result<()> {
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(4)
        .thread_name("orders-worker")
        .enable_all() // I/O 及時間驅動程式
        .build()?;

    runtime.block_on(async {
        // 整個應用程式在此執行
    });
    Ok(())
}
```

| 類型 | 如何選擇 | 執行緒 | 適用於 |
| --- | --- | --- | --- |
| 多執行緒（`#[tokio::main]` 的預設） | `#[tokio::main]` 或 `Builder::new_multi_thread()` | 預設每個 CPU 核心一個工作執行緒，使用工作竊取 | 伺服器及大部分應用程式 |
| 當前執行緒 | `#[tokio::main(flavor = "current_thread")]` 或 `Builder::new_current_thread()` | 一切都在呼叫端執行緒上執行 | CLI、測試、在同步程式中嵌入 Tokio、`!Send` future |

`#[tokio::test]` 預設使用當前執行緒類型；當測試依賴真正的並行執行時，這點便很重要。

### 任務：`tokio::spawn` 與 `JoinHandle`

**task（任務）** 是交給排程器的 future。它與產生（spawn）它的程式碼並行執行。

```rust
use tokio::task::JoinHandle;

let handle: JoinHandle<Money> = tokio::spawn(async move {
    pricing::quote(order_id).await
});

// ... 處理其他工作 ...

let total = handle.await?; // 若任務 panic 或被中止，則得到 Err(JoinError)
```

值得記住的規則：

- 在多執行緒 runtime 上，future 必須是 `Send + 'static`：它可能在執行緒之間移動，亦可能比呼叫者存活得更久。把擁有所有權的資料移入（`async move`），並以 `Arc` 共享。
- 丟棄 `JoinHandle` 會令任務 **脫離（detach）**；任務會繼續執行。呼叫 `handle.abort()` 才能取消它。
- 任務內的 panic 不會令整個行程崩潰。它會在你 await 該 handle 時以 `JoinError` 傳回，因此對於你在意的 handle，務必 await 或以其他方式觀察其結果。

:::note 如果你來自 Go
`tokio::spawn` 是最接近 `go f()` 的東西，但它會回傳一個攜帶結果及任何 panic 的 handle。Go 的排程器可以搶佔 goroutine；Tokio 則是協作式的，任務只會在 `.await` 處讓出。
:::

### 大量任務：`JoinSet` 與並行上限

`JoinSet` 擁有一組任務，並按完成先後交出結果。當這個集合被丟棄時，仍在其中的每個任務都會被中止，讓你免費獲得結構化的清理。

```rust
use std::sync::Arc;
use tokio::{sync::Semaphore, task::JoinSet};

/// 為多個 SKU 取得價格，同時進行中的請求最多 8 個。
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

許可（permit）會一直持有至任務完成，因為 `_permit`（與單獨的 `_` 不同）會令該值存活至作用域結束。

### `select!`：等待多個 future 中最先完成的一個

`tokio::select!` 會輪詢多個 future，並執行最先完成者所對應的分支。**其他 future 會被丟棄**，即是被取消。

```rust
use tokio::time::{Duration, sleep};

tokio::select! {
    result = repo.get(id) => handle_result(result),
    _ = sleep(Duration::from_secs(2)) => tracing::warn!("lookup took too long"),
    _ = shutdown.cancelled() => tracing::info!("shutting down"),
}
```

- 為求公平，各分支以隨機次序輪詢；在第一行加上 `biased;` 便會由上而下輪詢。
- 像 `Some(msg) = rx.recv()` 這樣的模式，在不匹配時會停用該分支。若所有分支都被停用而又沒有 `else` 分支，`select!` 便會 panic，因此在迴圈中請加上 `else => break`。
- 丟棄落敗的 future，正是 [取消安全](#cancellation-safety) 之所以重要的原因。

### 通道

| 通道 | 形態 | 典型用途 | Backpressure（背壓） |
| --- | --- | --- | --- |
| `mpsc::channel(n)` | 多個發送者，一個接收者 | 工作佇列、actor 模式 | 有：滿載時 `send().await` 會等待 |
| `mpsc::unbounded_channel()` | 多個發送者，一個接收者 | 甚少使用；僅限生產者本身自然受限時 | 無：記憶體會無限增長 |
| `oneshot::channel()` | 一個值，僅一次 | 請求的回覆、完成訊號 | 不適用 |
| `broadcast::channel(n)` | 多個發送者，多個接收者，每個都收到每則訊息 | 扇出事件、快取失效 | 慢速接收者會落後並遺失舊訊息（`RecvError::Lagged`） |
| `watch::channel(v)` | 一個最新值，多個接收者 | 設定、健康狀態、關閉旗標 | 只保留最新的值 |

一個常見形態是把 `mpsc` 與 `oneshot` 組合成 **actor**：由一個任務擁有狀態，並逐一處理指令，因此毋須任何鎖。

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
                let _ = reply.send(result); // 呼叫者可能已放棄等待；這並無問題
            }
        }
    }
    // 所有發送者都已丟棄：actor 會自行停止
}
```

```rust
let (tx, rx) = mpsc::channel(64); // 有界
tokio::spawn(inventory_actor(rx, initial_stock));

let (reply_tx, reply_rx) = oneshot::channel();
tx.send(Command::Reserve { sku: "SKU-1".into(), qty: 2, reply: reply_tx }).await?;
reply_rx.await??; // 外層 ?：actor 已消失；內層 ?：業務錯誤
```

### 共享狀態：`std::sync::Mutex` 還是 `tokio::sync::Mutex`

Tokio 自己的文件對此說得很直接：「與一般看法相反，在非同步程式碼中使用標準函式庫的普通 Mutex 是可以的，而且往往是較佳的選擇。」（"Contrary to popular belief, it is ok and often preferred to use the ordinary Mutex from the standard library in asynchronous code."）文件又補充，非同步互斥鎖的主要用途是對 I/O 資源（例如資料庫連線）進行共享的可變存取。

| 情況 | 使用 |
| --- | --- |
| 普通資料、臨界區短、上鎖期間沒有 `.await` | 放在 `Arc` 內的 `std::sync::Mutex`（或 `RwLock`） |
| 必須在跨越 `.await` 期間持有鎖（例如一條共享連線） | `tokio::sync::Mutex` |
| 多個任務以複雜邏輯更新同一狀態 | 搭配通道的 actor 任務（見上文） |
| 以讀取為主、偶爾才改變的設定 | `tokio::sync::watch` |

```rust
use std::{collections::HashMap, sync::{Arc, Mutex}};

/// 由各請求處理函式共享的快取。鎖永遠不會在跨越 .await 期間持有。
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

把鎖包裝在細小的同步方法之中，是確保 guard 在任何 `.await` 之前被丟棄的最簡單方法。

### 以 `spawn_blocking` 處理阻塞式程式碼

一條被阻塞的 Tokio 工作執行緒（同步讀取檔案、耗用大量 CPU 的雜湊運算、阻塞式驅動程式）會令排程在它上面的所有其他任務停頓。一位 Tokio 維護者提出的經驗法則是：兩個 `.await` 位置之間不應超過 10 至 100 微秒。

```rust
// 耗用大量 CPU 或阻塞式的工作交給 Tokio 專用的阻塞執行緒池。
let pdf: Vec<u8> = tokio::task::spawn_blocking(move || invoices::render_pdf(&order)).await?;
```

| 工作 | 工具 |
| --- | --- |
| 對同步函式庫的阻塞呼叫、偶發的 CPU 工作 | `tokio::task::spawn_blocking` |
| 針對資料的大量平行運算 | `rayon`，並以 `oneshot` 通道橋接回來 |
| 長時間運行的阻塞迴圈（例如硬件輪詢器） | 專用的 `std::thread::spawn` |
| 檔案 I/O | `tokio::fs`（內部使用 `spawn_blocking`），或把工作批次合併成一次 `spawn_blocking` 呼叫 |

### 逾時

```rust
use tokio::time::{Duration, timeout};

let found: Result<Option<Order>, RepoError> = match timeout(Duration::from_secs(2), repo.get(id)).await {
    Ok(result) => result,                          // repository 及時回應
    Err(_elapsed) => Err(RepoError::Unavailable),  // 把緩慢的儲存視為不可用
};
```

期限一過，`timeout` 便會丟棄內層 future，令其在當前的 `.await` 處被取消。毋須另外傳遞任何 token。

## 取消與優雅關閉

### 丟棄 future 即是取消它

在 Rust 中，取消非同步工作就是 **丟棄它的 future**。future 會停在它暫停時所在的 `.await`，其區域變數按次序被丟棄，解構函式隨之執行。過程中沒有例外，亦沒有 token 檢查。`select!`、`timeout`、`JoinHandle::abort` 以及丟棄 `JoinSet`，全都以這種方式取消。

其後果是：任何 `.await` 都是你的函式可能永遠停下的位置。若某函式在兩項更新之間有一個 `.await`，取消便可能導致第一項更新已完成而第二項未完成。

### 以 `CancellationToken` 進行協作式關閉

丟棄適用於單一 future。要通知大量長期運行的任務停止，請使用 `tokio-util` 的 `CancellationToken`：

```rust
use tokio_util::sync::CancellationToken;

let shutdown = CancellationToken::new();

let worker = tokio::spawn({
    let token = shutdown.child_token();
    async move {
        loop {
            tokio::select! {
                biased;                              // 先檢查是否已取消
                _ = token.cancelled() => break,
                job = queue.recv() => match job {
                    Some(job) => process(job).await,
                    None => break,                   // 佇列已關閉
                },
            }
        }
        tracing::info!("worker stopped");
    }
});

// 稍後，例如收到 SIGTERM 時
shutdown.cancel();
worker.await?;
```

`child_token()` 會給你一個在父 token 被取消時一併取消、但亦可獨立取消的 token，適合以每個請求或每個子系統為範圍的情況。這裏的取消會直接停止 worker，而不會清空 `queue`：仍緩存在通道中的工作會被丟棄。如需清空，請先停止生產者，再讓迴圈一直執行至 `recv()` 回傳 `None` 為止。

### 優雅關閉流程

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

訊號 future，與 Axum 優雅關閉範例中的用法相同：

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

Kubernetes 會發送 SIGTERM，並在發送 SIGKILL 之前等待終止寬限期（預設 30 秒），因此排清（drain）時間應比這個短。

### 取消安全 {#cancellation-safety}

Tokio 的定義：若一個 future 在完成前被丟棄、再重新建立是一個無副作用的操作（no-op），即不會遺失資料，它便是 cancellation safe（取消安全）的。每當 future 作為迴圈內 `select!` 的一個分支時，這點便很重要，因為落敗的分支在每次迭代都會被丟棄。

| 取消安全（取自 Tokio `select!` 文件） | 非取消安全 |
| --- | --- |
| `mpsc::Receiver::recv`、`broadcast::Receiver::recv` | `AsyncReadExt::read_exact`、`read_to_end`、`read_to_string`（部分資料會遺失） |
| `watch::Receiver::changed` | `AsyncWriteExt::write_all`（你不知道已寫入多少） |
| `TcpListener::accept` | `tokio::sync::Mutex::lock`、`RwLock::read` / `write`、`Semaphore::acquire`、`Notify::notified`（你會失去在公平佇列中的位置） |
| `AsyncReadExt::read`、`AsyncWriteExt::write` | 你自己在 `.await` 位置之間改變狀態的 `async fn`，除非你特意為此設計 |
| 任何 stream 上的 `StreamExt::next` | |

修正非安全操作的方法，通常是只建立一次 future，在迴圈外將其固定，並在每次迭代輪詢 `&mut fut`，使它永遠不會中途被丟棄：

```rust
let mut write = std::pin::pin!(socket.write_all(&frame));
loop {
    tokio::select! {
        res = &mut write => { res?; break; }
        _ = ticker.tick() => tracing::debug!("still writing"),
    }
}
```

## 特徵中的 async fn 與非同步閉包

### 特徵中的 async fn（自 Rust 1.75 起穩定）

自 Rust 1.75（2023 年 12 月）起，你可以在特徵中寫 `async fn`，以及在特徵方法中使用 `-> impl Trait`，而毋須 `async-trait` crate。對於 **公開** 特徵，編譯器會發出警告（`async_fn_in_trait`），因為呼叫者無法要求回傳的 future 是 `Send`，而 `tokio::spawn` 及 Axum 處理函式都需要這一點。建議的模式是在特徵中宣告 `Send` 約束，而在實作中照樣寫 `async fn`：

```rust
pub trait OrderRepository: Send + Sync + 'static {
    fn get(&self, id: OrderId) -> impl Future<Output = Result<Option<Order>, RepoError>> + Send;
    fn insert(&self, new: NewOrder) -> impl Future<Output = Result<Order, RepoError>> + Send;
}

impl OrderRepository for PgOrderRepository {
    async fn get(&self, id: OrderId) -> Result<Option<Order>, RepoError> {
        // 編譯器會檢查這個 future 是否為 Send
        todo!()
    }

    async fn insert(&self, new: NewOrder) -> Result<Order, RepoError> {
        todo!()
    }
}
```

`Future` 已包含在 edition 2024 的 prelude 中，因此毋須匯入。

需要知道的限制：

- 含有 `async fn` 或 `-> impl Future` 方法的特徵 **並非 dyn 相容**，因此 `Box<dyn OrderRepository>` 無法編譯。請改用泛型（如下文 Axum 範例）、`async-trait` crate（它會把每個回傳的 future 裝箱），或在真正需要 `dyn` 時手寫 `-> Pin<Box<dyn Future<Output = T> + Send + '_>>`。
- `trait-variant` crate 可以從以普通 `async fn` 寫成的特徵，產生一個 `Send` 版本。
- Return type notation（回傳型別標記，一種在使用處加上 `Send` 約束的語法）在核實本頁時尚未於 stable Rust 中提供。

### 非同步閉包（自 Rust 1.85 起穩定）

Rust 1.85（2025 年 2 月，與 2024 edition 一同推出）穩定了非同步閉包 `async || { ... }`，以及 `AsyncFn`、`AsyncFnMut` 和 `AsyncFnOnce` 特徵。與回傳 `async` 區塊的閉包不同，非同步閉包可以把其捕獲的狀態借給它所回傳的 future。

```rust
use tokio::time::{Duration, sleep};

/// 以線性退避重試一個非同步操作。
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

// 用法
let order = with_retry(3, async || repo.get(id).await).await?;
```

`AsyncFn` 特徵目前仍無法表達「回傳的 future 是 `Send`」。若呼叫者必須以 `tokio::spawn` 執行結果，請沿用舊有形態：泛型 `F: Fn() -> Fut` 配合 `Fut: Future<Output = T> + Send`。

## 實作範例：以 Axum 編寫訂單服務

Axum 0.8 是目前的主要版本。相對 0.7 有兩項變更常令舊教學出錯：路徑參數改用 `/{id}` 及 `/{*rest}`，取代 `/:id` 及 `/*rest`；自訂 extractor 亦不再需要 `#[async_trait]`，因為 Axum 現已使用特徵中的原生 async fn。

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

// ---- 領域 ----

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct OrderId(pub u64);

/// 以最小貨幣單位（仙）表示金額，絕不使用浮點數。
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

// ---- HTTP 層 ----

pub struct AppState<R> {
    repo: Arc<R>,
}

// 手動實作：derive(Clone) 會錯誤地要求 R: Clone。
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
        // 完整記錄伺服器錯誤，但不要向客戶端洩露內部細節。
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
        .with_graceful_shutdown(shutdown_signal()) // 定義於上文的關閉章節
        .await?;
    Ok(())
}
```

值得留意之處：

- **以 `Arc` 保存狀態**：router 會為每個請求複製 `AppState`，所以它持有一個 `Arc`，複製成本低廉。處理函式以 `R` 為泛型，令特徵毋須 `dyn`，亦讓測試可以換上假實作（見 [測試與工具](/docs/programming-langauge/rust/testing-and-tooling)）。
- **Extractor**（`State`、`Path`、`Json`）會在你的程式碼執行前解析請求。無法反序列化的請求主體會自動以 4xx 回應拒絕。消耗請求主體的 extractor（`Json`）必須是最後一個參數。
- **錯誤**：處理函式回傳 `Result<_, ApiError>`，而 `ApiError: IntoResponse` 在同一處把每個變體對應到狀態碼。`?` 透過 `#[from]` 轉換 `RepoError`。
- **Tracing**：`TraceLayer` 為每個請求開啟一個 span；`RUST_LOG=debug` 可在毋須重新建置的情況下改變詳細程度。
- **`InMemoryRepo` 中的 std `Mutex`** 並無問題，因為 guard 存活期間沒有任何 `.await`。真正的實作會使用連線池，例如 `sqlx::PgPool`，它本身已是 `Clone` 及 `Send + Sync`。

試試看：

```bash
cargo run
curl -s -X POST localhost:3000/orders -H 'content-type: application/json' \
  -d '{"customer":"contoso","total":4200}'
curl -s localhost:3000/orders/1
```

## Rust async 與 C# 及 Go 的比較

| 面向 | C# `async` / `await` | Go goroutine | Rust 配合 Tokio |
| --- | --- | --- | --- |
| 啟動 | 熱的：呼叫即執行 | 於 `go f()` 時啟動 | 惰性：只有被 await 或 spawn 時才執行 |
| 排程 | 以延續（continuation）配合執行緒池 | Go runtime，M:N，搶佔式 | 協作式任務，只在 `.await` 讓出；工作竊取 |
| Runtime | 內建於 .NET | 內建於 Go | 由你選擇的函式庫（伺服器用 Tokio） |
| 取消 | 向下傳遞協作式 `CancellationToken` | 向下傳遞 `context.Context` | 丟棄 future；長期任務使用 `CancellationToken` |
| 在非同步程式碼內的阻塞呼叫 | 令執行緒池資源枯竭 | Runtime 會為阻塞式系統呼叫增加執行緒 | 令一條工作執行緒停頓；請使用 `spawn_blocking` |
| 函式著色（function colouring） | 由上至下全部 async | 沒有：任何函式都可以阻塞 | 由上至下全部 async |
| 資料競爭 | 有可能；需自行加鎖 | 有可能；競爭偵測器可在執行期協助 | 透過 `Send` 與 `Sync` 在編譯期拒絕 |
| 背景工作中未處理的失敗 | 未被觀察的任務例外 | panic 令行程崩潰 | panic 被捕獲於 `JoinError` |

比較的另一方，請參閱 [C# 中的 async 與 await](/docs/programming-langauge/c-sharp/async-await) 及 [Go 概覽](/docs/programming-langauge/go/overview)。

## 常見陷阱 {#pitfalls}

| 陷阱 | 徵狀 | 修正 |
| --- | --- | --- |
| 在非同步程式碼中阻塞（`std::thread::sleep`、同步 I/O、大量 CPU 運算） | 無關請求的延遲急升；計時器延遲觸發 | `tokio::time::sleep`、非同步 API、`spawn_blocking` 或 `rayon` |
| 跨越 `.await` 持有 `std::sync::MutexGuard` | `tokio::spawn` 時出現 "future cannot be sent between threads safely"，或在當前執行緒 runtime 上死鎖 | 在 await 之前丟棄 guard（將其限制在細小的同步方法內）；Clippy 的 `await_holding_lock` 可以捕捉此問題 |
| 處處使用 `tokio::sync::Mutex` | 較慢，而且等待鎖並非取消安全 | 普通資料用 `std::sync::Mutex`；只在跨越 `.await` 時才用非同步互斥鎖 |
| 無界通道 | 消費者跟不上時，記憶體持續增長直至行程被終止 | 使用有界的 `mpsc::channel(n)`，讓生產者感受到背壓 |
| 在 `select!` 迴圈中使用非取消安全的 future | 遺失位元組或訊息、重複寫入 | 在迴圈外固定 future 並輪詢 `&mut fut`；查閱文件中的清單 |
| 所有通道關閉時，`select!` 迴圈沒有 `else` | Panic："all branches are disabled and there is no else branch" | 加上 `else => break` |
| 建立 future 卻從不 await | 工作靜悄悄地從未發生 | 把 `unused_must_use` 警告視作錯誤 |
| 丟棄 `JoinHandle` 並以為任務會停止 | 請求結束後背景工作仍在繼續 | `abort()`、`JoinSet` 或 `CancellationToken` |
| 忽略 `JoinError` | 任務中的 panic 無聲無息地消失 | await 各個 handle，並記錄或傳遞錯誤 |
| 在非同步程式碼內（例如在處理函式中）呼叫 `block_on` | Panic："Cannot start a runtime from within a runtime" | 在進入點只建立一個 runtime；其他地方一律使用 `.await` |
| 照抄 Axum 0.7 範例 | 建立路由器時於啟動階段 panic：0.8 會拒絕舊的 `/:id` 語法，而非靜悄悄地改變行為 | 使用 `/{id}` 及 `/{*rest}` |

## 檢查清單

- [ ] async 用於 I/O 密集的並行處理，而非用來加速 CPU 工作。
- [ ] 只有一個 runtime，於進入點以 `#[tokio::main]` 或 `Builder` 建立。
- [ ] 函式庫只啟用其用到的 Tokio 功能。
- [ ] 工作執行緒上沒有阻塞呼叫；阻塞式工作經由 `spawn_blocking` 或 `rayon` 處理。
- [ ] 沒有任何 `std::sync::MutexGuard` 跨越 `.await` 存活；已啟用 Clippy 的 `await_holding_lock`。
- [ ] 每條通道都是有界的，除非有書面理由。
- [ ] 每個 spawn 出來的任務都會被 join、在 `JoinSet` 中追蹤，或與 `CancellationToken` 綁定。
- [ ] 每個對外呼叫都設有逾時。
- [ ] 用於 `select!` 迴圈的 future 是取消安全的，或已在迴圈外固定。
- [ ] 關閉流程會處理 SIGTERM 及 Ctrl+C，停止接收工作、排清，並在編排器的寬限期內完成。
- [ ] 公開的非同步特徵宣告 `-> impl Future<Output = T> + Send`（或使用 `trait-variant`）。
- [ ] HTTP 錯誤經由單一個不會洩露內部細節的 `IntoResponse` 型別處理。
- [ ] 已開啟請求追蹤，而日誌等級由 `RUST_LOG` 控制。

## 參考資料

- [Rust 非同步程式設計（Async Book）](https://rust-lang.github.io/async-book/)
- [The Rust Programming Language 第 17 章：Async 與 await](https://doc.rust-lang.org/book/ch17-00-async-await.html)
- [`std::future::Future` API 參考](https://doc.rust-lang.org/std/future/trait.Future.html)
- [`std::pin` 模組文件](https://doc.rust-lang.org/std/pin/index.html)
- [宣佈特徵中的 `async fn` 與回傳位置 `impl Trait`（Rust Blog）](https://blog.rust-lang.org/2023/12/21/async-fn-rpit-in-traits/)
- [宣佈 Rust 1.85.0 及 Rust 2024（Rust Blog）](https://blog.rust-lang.org/2025/02/20/Rust-1.85.0/)
- [宣佈 Rust 1.100.0（Rust Blog）](https://blog.rust-lang.org/2026/11/12/Rust-1.100.0/)
- [Tokio 教學](https://tokio.rs/tokio/tutorial)
- [Tokio：優雅關閉](https://tokio.rs/tokio/topics/shutdown)
- [Tokio 儲存庫 README（MSRV 及 LTS 政策）](https://github.com/tokio-rs/tokio)
- [`tokio::select!` 文件，包括取消安全](https://docs.rs/tokio/latest/tokio/macro.select.html)
- [`tokio::sync::Mutex` 文件](https://docs.rs/tokio/latest/tokio/sync/struct.Mutex.html)
- [`tokio::task::JoinSet` 文件](https://docs.rs/tokio/latest/tokio/task/struct.JoinSet.html)
- [`tokio::task::spawn_blocking` 文件](https://docs.rs/tokio/latest/tokio/task/fn.spawn_blocking.html)
- [`tokio_util::sync::CancellationToken` 文件](https://docs.rs/tokio-util/latest/tokio_util/sync/struct.CancellationToken.html)
- [宣佈 axum 0.8.0（Tokio Blog）](https://tokio.rs/blog/2025-01-01-announcing-axum-0-8-0)
- [axum CHANGELOG（0.8.0：舊路徑語法會 panic，#2645）](https://github.com/tokio-rs/axum/blob/main/axum/CHANGELOG.md)
- [axum 文件](https://docs.rs/axum/latest/axum/)
- [axum 優雅關閉範例](https://github.com/tokio-rs/axum/tree/main/examples/graceful-shutdown)
- [Clippy lint 清單（見 `await_holding_lock`）](https://clippy.rust-lang.org/master/index.html)
- [async-std 儲存庫（停止開發通知）](https://github.com/async-rs/async-std)
- [Async：甚麼是阻塞？（Alice Ryhl，Tokio 維護者）](https://ryhl.io/blog/async-what-is-blocking/)
