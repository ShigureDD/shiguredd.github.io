---
sidebar_position: 2
description: 為來自 GC 語言的工程師講解 Rust 的所有權、借用與生命週期，涵蓋智能指標、Send 與 Sync、常見借用檢查器錯誤的修正方法，以及如何安全地使用 unsafe。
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

# 所有權、借用與生命週期

Ownership（所有權）是 Rust 在沒有垃圾回收器的情況下管理記憶體的方式。每個值都恰好有一個擁有者；當擁有者離開作用域時，該值會以確定性的方式被釋放。想使用某個值但不擁有它的程式碼，會透過參考 **borrow（借用）** 它，而編譯器的 **borrow checker（借用檢查器）** 會在編譯期證明沒有任何參考比該值活得更久，也沒有參考在值被修改時與之形成別名。

對於來自 C#、Go、Python 或 TypeScript 的人來說，這是 Rust 最陌生的部分，也是最物有所值的部分：use after free（釋放後使用）、double free（重複釋放）、iterator invalidation（迭代器失效）與 data race（資料競爭）都會變成編譯錯誤。範例延續 [Rust 概覽](/docs/programming-langauge/rust/overview) 中的訂單服務（`Order`、`OrderLine`、`Money`、`OrderId`）。

已於 2026 年 12 月對照官方文件核實（Rust 1.100，edition 2024）。

## 何時重要，何時不重要

- **重要**：每當你設計 struct、函式簽名或 API 邊界時，都要決定誰擁有資料、誰只是查看。及早做對，日後的 Rust 程式碼才會寫得順手。
- **較不重要**：在函式主體內。Non-lexical lifetimes（非詞法生命週期）令大部分局部借用「自然就能運作」。
- **不要**一開始就動用顯式 lifetime（生命週期）、`Rc<RefCell<T>>` 或 `unsafe`。大部分借用檢查器錯誤只需調整程式碼次序、縮短借用時間，或直接擁有資料就能修正。

## 三條所有權規則

出自 [the Book](https://doc.rust-lang.org/book/ch04-01-what-is-ownership.html)：

1. Rust 中每個值都有一個擁有者。
2. 同一時間只能有一個擁有者。
3. 當擁有者離開作用域，該值就會被 drop（丟棄）。

```rust
fn main() {
    let sku = String::from("SKU-001"); // `sku` 擁有一塊堆積緩衝區
    let moved = sku;                   // 所有權移動到 `moved`；`sku` 此後不可再用
    println!("{moved}");
} // `moved` 離開作用域：String 的緩衝區在此釋放，而且只釋放一次
```

### 堆疊與堆積

`String` 是堆疊上的三個 word（指標、長度、容量），指向堆積上的一塊緩衝區。以值賦值或傳遞時，會複製這三個 word 並**令來源失效**，因此只有一個變數能釋放該緩衝區。這就是 move（移動）：成本低，而且沒有深層複製。

| 類別 | 例子 | 以值賦值或傳遞時 |
| --- | --- | --- |
| `Copy` 型別 | 整數、`bool`、`char`、`f64`、shared reference（共享參考）`&T`、由 `Copy` 型別組成的 tuple 與陣列、你自己以 `#[derive(Clone, Copy)]` 標註的型別（例如 `Money`） | 逐位元複製；來源仍可使用 |
| 只能移動的型別 | `String`、`Vec<T>`、`Box<T>`、`HashMap<K, V>`、`Order` | 移動；來源變得不可用 |
| 顯式 `.clone()` | 任何 `Clone` 型別 | 在程式碼中看得見的深層（或參考計數）複製 |

一個型別只有在所有欄位都是 `Copy` 且沒有 `Drop` 實作時，才能是 `Copy`。所以 `Money(u64)` 會 derive `Copy`，而 `Order`（內含一個 `Vec`）則不會。

如果你來自 C# 或 Go：對一個擁有堆積資料的 struct 進行賦值，並不會建立指向同一物件的第二個參考（C# class），也不會產生共用底層陣列的淺層複製（Go slice）。它轉移的是責任。

### 跨函式呼叫的所有權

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
fn validate(order: &Order) -> Result<Money, OrderError> { /* 只讀取 */ todo!() }
fn save(order: Order) -> Result<(), OrderError> { /* 取得所有權 */ todo!() }

fn place(order: Order) -> Result<Money, OrderError> {
    let total = validate(&order)?; // 借出去
    save(order)?;                  // 交出去
    Ok(total)                      // 在此使用 `order` 會導致 E0382
}
```

按函式所需選擇參數型別：

| 參數 | 意思 | 適用情況 |
| --- | --- | --- |
| `order: &Order` | 唯讀借用 | 函式只讀取（大部分函式） |
| `order: &mut Order` | 獨佔的可變借用 | 函式就地修改 |
| `order: Order` | 取得所有權 | 函式會儲存、消耗或把值傳送到別處 |
| 用 `sku: &str` 取代 `&String` | 借用字串資料 | 同時接受 `String`、字面值與 slice |
| 用 `lines: &[OrderLine]` 取代 `&Vec<OrderLine>` | 借用 slice | 同時接受 vector、陣列與子 slice |

## Drop 與 RAII {#drop-and-raii}

當值離開作用域時，Rust 會呼叫它的解構函式（`Drop::drop`），然後 drop 它的欄位。檔案、socket、鎖與資料庫連線都以這種方式自行釋放，所以不存在會忘記寫的 `using`、`defer` 或 `finally`。區域變數按宣告的相反次序 drop；struct 欄位則按宣告次序 drop（[Reference: destructors](https://doc.rust-lang.org/reference/destructors.html)）。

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
    place(order) // 計時器會在每條離開路徑上輸出，包括 `?` 和會 unwind 的 panic
}
```

注意是 `_timer` 而不是 `_`：`let _ = value;` 會立即 drop 該值。

若只需一次性的清理而不想新增型別，Rust 1.100 穩定了 `std::mem::DropGuard`，它會在被 drop 時執行一個 closure，除非你呼叫 `DropGuard::dismiss`。這令「全有或全無」的更新變得簡單（需要 Rust 1.100 或以上）：

```rust
use std::mem::DropGuard;

/// 加入所有明細行；若任何一行無效，則一行都不加入。
fn add_lines(order: &mut Order, new_lines: Vec<OrderLine>) -> Result<(), OrderError> {
    let before = order.lines.len();
    let mut lines = DropGuard::new(&mut order.lines, move |lines| lines.truncate(before));
    for line in new_lines {
        if line.quantity == 0 {
            return Err(OrderError::ZeroQuantity); // guard 在此 drop 並回滾
        }
        lines.push(line);
    }
    DropGuard::dismiss(lines); // 成功：保留新的明細行
    Ok(())
}
```

## 借用

參考會在不取得所有權的情況下借用一個值（[the Book: references and borrowing](https://doc.rust-lang.org/book/ch04-02-references-and-borrowing.html)）。

| | 共享參考 `&T` | 獨佔參考 `&mut T` |
| --- | --- | --- |
| 同一時間可有多少個 | 任意數量 | 恰好一個 |
| 能否透過它修改 | 不能（除非使用 interior mutability，即內部可變性，見下文） | 可以 |
| 能否與另一種並存 | 不能 | 不能 |
| 是否 `Copy` | 是 | 否（它會被移動或重新借用） |

這就是 **aliasing XOR mutability**（別名與可變性互斥）規則：在任何時刻，一個值要麼可被別名引用（多個讀者），要麼可被修改（一個寫者），兩者不能同時成立。正是這條規則排除了 iterator invalidation 與 data race。

```mermaid
flowchart TD
    Q{"Does the code need to mutate the value?"}
    Q -->|No| S["Take any number of shared borrows"]
    Q -->|Yes| X["Take one exclusive borrow, and no shared borrows may be live"]
    S --> E["Borrows end after their last use (NLL)"]
    X --> E
```

### 非詞法生命週期

自 Rust 2018 起（以及自 Rust 1.63 起適用於所有 edition），借用檢查器使用 non-lexical lifetimes（NLL）：借用會持續到其**最後一次使用**為止，而不是到所在區塊結束（[Rust blog](https://blog.rust-lang.org/2022/08/05/nll-by-default/)）。

```rust
let mut order = sample_order();
let first = &order.lines[0];   // 共享借用開始
println!("{}", first.sku);     // 最後一次使用：共享借用在此結束
order.lines.push(extra_line()); // 沒問題：沒有仍存活的共享借用
```

## 生命週期

lifetime 是編譯器對「參考有效的那段程式碼區域」的稱呼。lifetime 永遠不會改變值存活多久；它只描述關係，讓編譯器可以檢查。

### 省略規則

由於有三條省略規則，大部分簽名都不需要標註（[Reference: lifetime elision](https://doc.rust-lang.org/reference/lifetime-elision.html)）：

1. 參數中每個被省略的 lifetime 都會成為一個獨立的 lifetime 參數。
2. 如果恰好只有一個輸入 lifetime，它會被指派給所有被省略的輸出 lifetime。
3. 如果有多個輸入 lifetime，但其中一個是 `&self` 或 `&mut self`，則 `self` 的 lifetime 會被指派給所有被省略的輸出 lifetime。

```rust
// 規則 2：回傳的 &str 借用自 `order`。
fn first_sku(order: &Order) -> Option<&str> {
    order.lines.first().map(|line| line.sku.as_str())
}

impl Order {
    // 規則 3：結果借用自 `self`，而非 `prefix`。
    fn line_with_prefix(&self, prefix: &str) -> Option<&OrderLine> {
        self.lines.iter().find(|line| line.sku.starts_with(prefix))
    }
}
```

### 顯式標註

當輸出可能借用自多於一個輸入時，你必須指明是哪一個。以下程式碼無法編譯（E0106，missing lifetime specifier）：

```rust
fn larger_order(a: &Order, b: &Order) -> &Order { /* ... */ }
```

修正方法是把兩個輸入與輸出綁定到同一個 lifetime `'a`：結果只在兩個引數都有效期間才有效。

```rust
fn larger_order<'a>(a: &'a Order, b: &'a Order) -> &'a Order {
    if a.lines.len() >= b.lines.len() { a } else { b }
}
```

### 持有參考的 struct

儲存參考的 struct 需要一個 lifetime 參數，而且它不能比所指向的資料活得更久。

```rust
/// 一個成本低的唯讀檢視，於渲染回應時使用。
pub struct OrderSummary<'a> {
    pub id: OrderId,
    pub top_sku: &'a str,
}

pub fn summarise(order: &Order) -> Option<OrderSummary<'_>> {
    let top = order.lines.iter().max_by_key(|line| line.quantity)?;
    Some(OrderSummary { id: order.id, top_sku: &top.sku })
}
```

這對短暫存在的檢視（parser、iterator、渲染輔助函式）沒有問題。對任何長期存在的東西，例如應用程式狀態、快取，或跨執行緒或跨 `.await` 點傳送的值，應**擁有資料**（`String`、`Vec<T>`、`Arc<T>`）。長期存在的 struct 中的 lifetime 會擴散到每個包含它們的型別。

### 對 'static 的誤解

- `&'static str` 是在整個程式期間都有效的參考，例如字串字面值。
- bound `T: 'static` 的意思是「`T` 不包含任何非 static 的借用」。任何不持有非 `'static` 參考的型別都滿足它：`String`、`Vec<Order>` 和 `Order` 全都是 `'static`，但持有一個 `'a` 較短的 `&'a str` 的 struct 則不是。它**並不**表示該值會永遠存活。
- `thread::spawn` 與 `tokio::spawn` 要求 `'static`，因為新任務可能比呼叫者活得更久。應傳遞擁有的資料（`move` closure、`Arc`），而不是區域變數的參考。

```rust
fn audit_in_background<T: std::fmt::Debug + Send + 'static>(value: T) {
    std::thread::spawn(move || println!("audit: {value:?}"));
}

let order = sample_order();
audit_in_background(order.clone()); // 沒問題：Order 擁有自己的資料
// audit_in_background(&order);     // does not compile: `order` does not live long enough
```

參見 [Rust by Example: static](https://doc.rust-lang.org/rust-by-example/scope/lifetime/static_lifetime.html)。

## 智能指標

Smart pointer（智能指標）擁有其資料，並附加某種能力（[the Book: smart pointers](https://doc.rust-lang.org/book/ch15-00-smart-pointers.html)）。

| 型別 | 提供 | 執行緒安全 | 典型用途 |
| --- | --- | --- | --- |
| `Box<T>` | 單一擁有者，值位於堆積 | 視乎 `T` | 遞迴型別、大型值、`Box<dyn Trait>` |
| `Rc<T>` | 共享所有權，參考計數 | 否 | 單一執行緒內的圖與樹 |
| `Arc<T>` | 共享所有權，原子參考計數 | 是 | 跨執行緒與 async 任務的共享狀態 |
| `Cell<T>` | 透過 `&self`，以複製值進出的方式修改 | 否 | 計數器、旗標（`Copy` 資料） |
| `RefCell<T>` | 透過 `&self` 修改，借用規則在執行期檢查 | 否 | 測試用 fake、單一執行緒內的快取 |
| `Mutex<T>` | 透過鎖取得獨佔存取 | 是 | 跨執行緒的共享可變狀態 |
| `RwLock<T>` | 多個讀者或一個寫者 | 是 | 讀多寫少的共享狀態 |
| `Cow<'a, T>` | 能借用就借用，只在需要時才 clone | 視乎 `T` | 通常原樣回傳輸入的函式 |

選擇指引：

| 你需要 | 選用 |
| --- | --- |
| 一個擁有者，沒有特別需求 | 普通值或 `Box<T>` |
| 單一執行緒內多個擁有者，唯讀 | `Rc<T>` |
| 跨執行緒或任務的多個擁有者，唯讀 | `Arc<T>` |
| 跨執行緒的多個擁有者，需要修改 | `Arc<Mutex<T>>` 或 `Arc<RwLock<T>>`（async 程式碼請參閱 [Tokio 的建議](/docs/programming-langauge/rust/async-tokio)） |
| 在單一執行緒內透過 `&self` 修改 | `Copy` 資料用 `Cell<T>`，否則用 `RefCell<T>` |
| 在常見路徑上避免記憶體配置 | `Cow<'_, str>` 或 `Cow<'_, [T]>` |

### Arc 與 Mutex：共享的記憶體內 repository

```rust
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::thread;

fn main() {
    let repo: Arc<Mutex<HashMap<OrderId, Order>>> = Arc::new(Mutex::new(HashMap::new()));

    let handles: Vec<_> = (1..=4)
        .map(|n| {
            let repo = Arc::clone(&repo); // 增加計數，而非深層複製
            thread::spawn(move || {
                let order = Order { id: OrderId(n), lines: Vec::new(), status: OrderStatus::Pending };
                repo.lock().expect("repo mutex poisoned").insert(order.id, order);
            }) // guard 在語句結尾被 drop：鎖已釋放
        })
        .collect();

    for handle in handles {
        handle.join().expect("worker panicked");
    }
    println!("{} orders", repo.lock().expect("repo mutex poisoned").len());
}
```

保持鎖的範圍簡短，並且永遠不要跨 `.await` 持有 `std::sync::MutexGuard`；[async 頁面](/docs/programming-langauge/rust/async-tokio) 會解釋原因。

### Scoped thread：無需 Arc 的借用

`std::thread::scope`（自 Rust 1.63 起穩定）保證所有衍生的執行緒都會在 scope 返回前完成，因此它們可以借用區域資料：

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

### RefCell 與 Cell：測試 fake 中的內部可變性

```rust
use std::cell::{Cell, RefCell};

#[derive(Default)]
struct RecordingOrders {
    lookups: RefCell<Vec<OrderId>>, // 透過 &self 修改
    saves: Cell<u32>,
}

impl RecordingOrders {
    fn find(&self, id: OrderId) -> Option<Order> {
        self.lookups.borrow_mut().push(id); // 若已在別處被借用則會 panic
        None
    }

    fn record_save(&self) {
        self.saves.set(self.saves.get() + 1);
    }
}
```

`RefCell` 把借用檢查移到執行期：兩個重疊的 `borrow_mut()` 呼叫會以 `BorrowMutError` panic。把它用於小型、範圍明確的情況，而不是用作在整個設計中迴避借用檢查器的手段。

### Cow：只在必要時 clone

```rust
use std::borrow::Cow;

fn normalise_sku(raw: &str) -> Cow<'_, str> {
    let clean = raw.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '-');
    if clean {
        Cow::Borrowed(raw) // 常見路徑上沒有記憶體配置
    } else {
        Cow::Owned(raw.trim().to_ascii_uppercase())
    }
}
```

## 執行緒安全：Send 與 Sync

兩個由編譯器自動實作的 marker trait（標記特徵）令 data race 成為編譯錯誤（[the Book](https://doc.rust-lang.org/book/ch16-04-extensible-concurrency-sync-and-send.html)）：

- **`Send`**：此型別的值可以被移動到另一個執行緒。
- **`Sync`**：共享參考 `&T` 可以同時在多個執行緒中使用（若 `&T` 是 `Send`，則 `T` 是 `Sync`）。

| 型別 | `Send` | `Sync` | 原因 |
| --- | --- | --- | --- |
| `String`、`Vec<T>`、`Order` | 是 | 是 | 普通的擁有資料 |
| `Rc<T>` | 否 | 否 | 非原子的參考計數 |
| `Arc<T>`（當 `T: Send + Sync`） | 是 | 是 | 原子參考計數 |
| `RefCell<T>`、`Cell<T>`（當 `T: Send`） | 是 | 否 | 未同步的內部可變性 |
| `Mutex<T>`（當 `T: Send`） | 是 | 是 | 鎖令存取序列化 |
| `MutexGuard<'_, T>` | 否 | 當 `T: Sync` 時是 | 必須在上鎖的執行緒上解鎖 |
| 原始指標 `*const T`、`*mut T` | 否 | 否 | 編譯器無法對它們進行推理 |

把 `Rc` 傳給 `thread::spawn` 會以 E0277 失敗（「`Rc<...>` cannot be sent between threads safely」）。修正方法是用 `Arc`，而不是 `unsafe impl Send`。同樣的 `Send` bound 也會出現在傳給 `tokio::spawn` 的 future 上（參見 [使用 Tokio 的 Async Rust](/docs/programming-langauge/rust/async-tokio)）。

## 閱讀與修正常見的借用檢查器錯誤

完整閱讀錯誤訊息：rustc 會標示值在哪裏被移動或借用，以及之後在哪裏被使用。`rustc --explain E0502` 會輸出詳細解釋；[錯誤索引](https://doc.rust-lang.org/error_codes/error-index.html) 收錄了所有錯誤碼。

### E0382：使用已移動的值

```rust
fn ship(order: Order) { /* 取得所有權 */ }

let order = sample_order();
ship(order);
println!("{:?}", order.status); // E0382: borrow of moved value: `order`
```

修正：如果 `ship` 只讀取就改用借用（`fn ship(order: &Order)`），在移動前先讀取所需的內容，或在真正需要兩個擁有者時才 clone。

```rust
let status = order.status.clone();
ship(order);
println!("{status:?}");
```

### E0499：同時存在兩個可變借用

```rust
let mut lines = sample_order().lines;
let first = &mut lines[0];
let second = &mut lines[1]; // E0499: cannot borrow `lines` as mutable more than once at a time
first.quantity += 1;
second.quantity += 1;
```

編譯器無法證明索引 0 與 1 不同。修正方法是使用能分拆借用的 API：`split_at_mut`，或 `get_disjoint_mut`（自 Rust 1.86 起穩定），後者會在執行期檢查索引：

```rust
if let Ok([first, second]) = lines.get_disjoint_mut([0, 1]) {
    first.quantity += 1;
    second.quantity += 1;
}
```

### E0502：共享借用仍存活時進行可變借用

```rust
let mut order = sample_order();
let first = &order.lines[0];      // 共享借用
order.lines.push(extra_line());   // E0502: cannot borrow `order.lines` as mutable
println!("{}", first.sku);        // 共享借用仍在此使用
```

這就是 iterator invalidation：`push` 可能重新配置記憶體，令 `first` 成為懸空參考。修正方法是先結束共享借用，或把所需內容複製出來：

```rust
let first_sku = order.lines[0].sku.clone();
order.lines.push(extra_line());
println!("{first_sku}");
```

### E0505：借用期間移出

```rust
fn archive(order: Order) { /* 消耗所有權 */ }

let order = sample_order();
let lines = &order.lines;
archive(order);                // E0505: cannot move out of `order` because it is borrowed
println!("{}", lines.len());
```

修正：在移動前使用該借用（先 `let count = order.lines.len();` 再 `archive(order)`），或重新組織程式碼，讓消耗者把你仍然需要的東西回傳。

### E0597：被借用的值存活時間不夠長

```rust
let sku_ref: &str;
{
    let sku = String::from("SKU-001");
    sku_ref = &sku;            // E0597: `sku` does not live long enough
}                              // `sku` 在此被 drop
println!("{sku_ref}");
```

修正：在外層作用域宣告擁有者，或儲存擁有的 `String` 而非參考。

### E0716：臨時值在借用期間被 drop

```rust
fn make_sku(n: u32) -> String { format!("SKU-{n:03}") }

let sku: &str = make_sku(1).as_str(); // E0716: temporary value dropped while borrowed
println!("{sku}");
```

`make_sku` 回傳的 `String` 是一個臨時值，會在語句結束時被釋放。修正方法是先把它綁定到一個變數：

```rust
let owned = make_sku(1);
let sku: &str = owned.as_str();
println!("{sku}");
```

| 錯誤碼 | 意思 | 常見修正 |
| --- | --- | --- |
| E0382 | 值在移動後被使用 | 改用借用、在移動前讀取，或刻意 `.clone()` |
| E0499 | 對同一個值有兩個 `&mut` | 縮短其中一個借用、`split_at_mut`、`get_disjoint_mut` |
| E0502 | 在 `&` 仍存活時取得 `&mut`（或反之） | 先結束共享借用；把資料複製出來 |
| E0505 | 借用仍存活時進行移動 | 在移動前使用該借用 |
| E0597 | 參考比其擁有者活得更久 | 把擁有者移到存活更久的作用域；擁有資料 |
| E0716 | 指向臨時值的參考 | 先用 `let` 綁定臨時值 |
| E0106 | 缺少 lifetime specifier | 加上 `'a` 把輸出綁定到輸入，或回傳擁有的資料 |
| E0277（針對 `Send`） | 非執行緒安全的型別跨越執行緒 | 以 `Arc` 取代 `Rc`，以 `Mutex` 取代 `RefCell` |

## unsafe

`unsafe` 不會關閉借用檢查器。它解鎖五項額外能力（[the Book: unsafe Rust](https://doc.rust-lang.org/book/ch20-01-unsafe-rust.html)）：

1. 解參考原始指標。
2. 呼叫 unsafe 函式或方法（包括 FFI）。
3. 存取或修改可變的 static 變數。
4. 實作 unsafe trait（例如手動實作 `Send` 或 `Sync`）。
5. 存取 `union` 的欄位。

在 `unsafe` 區塊內，由**你**承諾那些編譯器無法檢查的不變式。一旦違反，結果是 undefined behaviour（未定義行為），而不是 panic。

實用規則：

- 應用程式與服務 crate 很少需要 `unsafe`。在 crate 根部加上 `#![forbid(unsafe_code)]`（或在 `Cargo.toml` 的 `[lints.rust]` 下設定 `unsafe_code = "forbid"`）。
- 當你確實需要時（FFI、手寫的資料結構、SIMD），把它包裝在一個提供**安全** API 的小模組內，並為每個區塊加上 `// SAFETY:` 註解，說明不變式為何成立。
- 在 edition 2024 中，`unsafe_op_in_unsafe_fn` lint 預設會發出警告：`unsafe fn` 內的 unsafe 操作仍需要各自的 `unsafe { }` 區塊。
- 在撰寫非簡單的 unsafe 程式碼前，請先閱讀 [the Rustonomicon](https://doc.rust-lang.org/nomicon/)。

```rust
/// 不做邊界檢查，回傳非空 slice 的第一個位元組。
///
/// # Safety
/// `bytes` 不可為空。
unsafe fn first_byte_unchecked(bytes: &[u8]) -> u8 {
    // SAFETY: 呼叫者保證 `bytes.len() > 0`，所以索引 0 在範圍內。
    unsafe { *bytes.get_unchecked(0) }
}
```

### Miri

[Miri](https://github.com/rust-lang/miri) 是一個直譯器，能在執行測試時偵測多種未定義行為（越界存取、use after free、無效別名、data race）。它需要 nightly：

```bash
rustup +nightly component add miri
cargo +nightly miri test
```

在 CI 中為任何包含 `unsafe` 的 crate 執行它。它比原生測試慢得多，所以只執行一個聚焦的子集。更多內容見 [測試與工具](/docs/programming-langauge/rust/testing-and-tooling)。若想了解以證明性質而非測試性質為目標的研究方向，請參閱 [Rattle](/docs/programming-langauge/rust/rattle)。

## 常見陷阱

| 陷阱 | 徵狀 | 修正 |
| --- | --- | --- |
| 為了消除錯誤而 clone 所有東西 | 熱路徑上隱藏的記憶體配置與複製；過時且逐漸分歧的副本 | 把 `&T` 傳給只讀取的一方；轉移時用移動；只在刻意設定的邊界 clone |
| 到處使用 `Rc<RefCell<T>>`（或 `Arc<Mutex<T>>`） | 執行期 `BorrowMutError` panic、鎖競爭、難以推理的物件圖 | 給資料一個清晰的擁有者；沿呼叫堆疊向下傳遞 `&mut`；物件之間以 ID 或索引代替指標 |
| 長期存在的 struct 中帶有 lifetime | `'a` 擴散到每個型別；無法把該 struct 存入狀態或傳送給任務 | 長期存在的 struct 應擁有資料；借用檢視保持短暫 |
| 回傳指向區域變數的參考 | E0106 或 E0515 | 回傳擁有的值（`String`、`Vec<T>`） |
| 使用 `&String` 或 `&Vec<T>` 參數 | 呼叫者被迫配置記憶體 | 改用 `&str` 與 `&[T]` |
| 持有鎖或 `RefCell` 借用太久 | 死結、`BorrowMutError`、吞吐量低 | 以區塊或 `drop(guard)` 限制 guard 的範圍 |
| `let _ = guard;` | 鎖或 guard 立即被釋放 | 綁定到具名變數，例如 `_guard` |
| 以 `unsafe impl Send` 修正 E0277 | Data race 與未定義行為 | 使用 `Arc`、`Mutex` 或 channel |
| 大型 `unsafe` 區塊而沒有 `// SAFETY:` 註解 | 無法審查的程式碼、潛藏的未定義行為 | 保持區塊細小、記錄不變式、執行 Miri |

## 檢查清單

- [ ] 每個 struct 欄位與函式參數都經過刻意選擇：擁有、`&T` 或 `&mut T`。
- [ ] 參數使用 `&str` 與 `&[T]`，而不是 `&String` 與 `&Vec<T>`。
- [ ] 長期存在的狀態擁有其資料；借用檢視（`OrderSummary<'a>`）保持短暫。
- [ ] 跨執行緒或任務的共享狀態使用 `Arc` 加 `Mutex`/`RwLock`，或 channel；沒有 `Rc` 或 `RefCell` 跨越執行緒。
- [ ] Lock guard 的範圍收得很緊，而且永遠不會跨 `.await` 持有。
- [ ] `.clone()` 呼叫都是刻意的，並在邊界處清楚可見，而不是為了消除錯誤而四散各處。
- [ ] 資源由 `Drop`（RAII）釋放；必須在每條路徑上執行的清理使用 guard。
- [ ] 不需要 `unsafe` 的 crate 加上 `#![forbid(unsafe_code)]`；每個 `unsafe` 區塊都有 `// SAFETY:` 註解，並在 CI 中由 Miri 覆蓋。
- [ ] 在動用 lifetime 或 `unsafe` 之前，先完整閱讀借用檢查器錯誤（`rustc --explain`）。

## 參考資料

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
