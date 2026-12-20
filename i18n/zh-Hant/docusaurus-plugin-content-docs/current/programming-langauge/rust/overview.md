---
sidebar_position: 1
description: 為在職工程師而寫的 Rust 概覽，涵蓋 toolchain、edition、Cargo 專案結構、語言導覽、錯誤處理，以及與 C#、Go 和 Python 的比較。
author: ShigureDD
tags:
  - Rust
  - Cargo
keywords:
  - rust overview
  - rust 1.100
  - rust 2024 edition
  - rustup cargo
  - rust-toolchain.toml
  - cargo workspaces features
  - thiserror anyhow
  - rust vs go vs c#
last_update:
  date: 2026/12/20 GMT+8
  author: ShigureDD
---

# Rust 概覽

Rust 是一門靜態型別、編譯式的系統程式語言，無需垃圾回收器（garbage collector）便能提供記憶體安全。編譯器會追蹤每個值由誰擁有、如何被借用，因此一整類錯誤（use after free、double free、data race、空指標解參考）都會在編譯期被拒絕，而不是在生產環境中才出現。迭代器、泛型和閉包等抽象會編譯成與你手寫無異的機器碼（「零成本抽象」，zero-cost abstractions），而型別系統亦把同樣的檢查延伸至執行緒（「無畏並行」，fearless concurrency）。

代價是學習曲線比 Go 或 C# 更陡峭，編譯時間亦更長。本頁是一組筆記的入口，這些筆記共用同一個貫穿全文的範例：一個小型訂單服務。

- [Ownership（所有權）、borrowing（借用）與 lifetime（生命週期）](/docs/programming-langauge/rust/ownership-and-borrowing)：令 Rust 與眾不同的模型。
- [使用 Tokio 的非同步 Rust](/docs/programming-langauge/rust/async-tokio)：future、Tokio 與一個 Axum HTTP 端點。
- [Rust 的測試與工具](/docs/programming-langauge/rust/testing-and-tooling)：測試、clippy、CI 與 release 建置。
- [Rattle](/docs/programming-langauge/rust/rattle)：一門衍生自 Rust、具備機器檢查合約（machine-checked contracts）的研究語言。

已於 2026 年 12 月對照官方文件核實。

## 何時該用 Rust，何時不該用

| 適合 | 原因 |
| --- | --- |
| CLI 與開發者工具 | 單一近乎靜態的二進位檔、啟動快速，並有出色的參數解析與終端機 crate |
| 對延遲或記憶體預算要求嚴格的網絡服務 | 沒有 GC 停頓、記憶體用量可預測，並有 Tokio 和 Axum 處理非同步 I/O |
| 系統程式碼：驅動程式、核心、資料庫、代理、執行環境 | 兼具底層控制與編譯期安全；已用於 Linux 核心及 Android |
| WebAssembly | 一等公民的 `wasm32` 目標，輸出體積小 |
| 嵌入式（`no_std`） | 可在沒有作業系統或分配器（allocator）的情況下執行；以強型別描述硬件暫存器 |
| 取代熱點 C 或 C++ 元件 | C ABI 互通讓你可以逐個模組重寫 |

| 不適合 | 建議改用 |
| --- | --- |
| 快速腳本、notebook、資料探索 | Python |
| 典型的 CRUD 業務應用程式，GC 沒有問題且團隊熟悉 .NET 或 Go | C# 或 Go：更易招聘，迭代亦更快 |
| 快速 UI 原型製作 | TypeScript、C#（MAUI、WPF）、Swift 或 Kotlin |
| 團隊在嚴格限期前沒有時間學習 ownership | 你們已在使用的語言 |

如果你來自 C# 或 Go：最初幾星期會感覺很慢，因為編譯器會拒絕那些在有 GC 的語言中「行得通」的程式碼。這種摩擦正是重點所在；它把原本要在生產環境中除錯的問題提前暴露。待你內化 [ownership 與 borrowing](/docs/programming-langauge/rust/ownership-and-borrowing) 之後，這種感覺便會消退。

### 誰在使用（有公開文件記載）

- **Linux 核心**：Rust 已獲支援用於核心程式碼與驅動程式（[核心文件](https://docs.kernel.org/rust/index.html)）。在 2025 年 12 月的 Maintainers Summit 上，共識是核心中的 Rust 已不再是實驗性質（[LWN](https://lwn.net/Articles/1049831/)）。
- **Android**：Google 報告指出，2025 年記憶體安全漏洞佔 Android 漏洞總數的比例首次跌破 20%，而 Rust 程式碼的記憶體安全漏洞密度比其 C 和 C++ 程式碼低 1000 倍（[Google，2025 年 11 月](https://blog.google/security/rust-in-android-move-fast-fix-things/)）。Android 的建置系統原生支援 Rust 模組（[AOSP 文件](https://source.android.com/docs/setup/build/rust/building-rust-modules/overview)）。
- **Windows**：Microsoft 發佈了用 Rust 撰寫 Windows 驅動程式的 crate（[windows-drivers-rs](https://github.com/microsoft/windows-drivers-rs)），並有文件說明在 Windows 上進行 Rust 開發（[Microsoft Learn](https://learn.microsoft.com/en-us/windows/dev-environment/rust/overview)）。

## Toolchain

### rustup、channel 與發佈列車

使用 [rustup](https://rustup.rs/) 安裝 Rust，它負責管理編譯器、元件和目標平台。在 Windows 上，預設 toolchain 使用 MSVC ABI，需要 Visual Studio C++ 建置工具（[Windows 上的 rustup](https://rust-lang.github.io/rustup/installation/windows-msvc.html)）。

```bash
rustup update stable          # 或從 https://rustup.rs 安裝
rustc --version
cargo --version
rustup component add clippy rustfmt
rustup target add wasm32-unknown-unknown
```

| Channel | 是甚麼 | 用途 |
| --- | --- | --- |
| stable | 每六星期發佈一個新版本 | 生產環境中的一切 |
| beta | 下一個 stable，提前六星期 | 在 CI 中用即將推出的版本測試你的 crate |
| nightly | 每晚建置，允許不穩定的 `#![feature(...)]` | 需要它的工具（Miri、`cargo fuzz`）、實驗 |

截至 2026 年 12 月，最新的 stable 版本是 **Rust 1.100.1**（1.100.0 於 2026 年 11 月 12 日發佈；1.100.1 於 11 月 27 日發佈）。1.101 正處於 beta channel。Rust 專案只會為最新的 stable 版本提供錯誤修正與安全更新，因此應計劃每六星期升級一次，或至少按固定節奏升級（[Cargo book: Rust version](https://doc.rust-lang.org/cargo/reference/rust-version.html)）。

1.100 值得留意的重點（[發佈公告](https://blog.rust-lang.org/2026/11/12/Rust-1.100.0/)）：

- never 型別 `!` 現在可以在任何地方使用（例如 `Result<T, !>`），而 `Infallible` 現已成為它的別名。
- 分配器 API 的核心部分（`Allocator`、`Box::new_in`、`Vec::new_in`）已穩定。
- `core::mem::DropGuard` 會在每條退出路徑上執行一個閉包（見 [Drop 與 RAII](/docs/programming-langauge/rust/ownership-and-borrowing#drop-and-raii)）。
- Cargo 會就未使用的相依套件發出警告，並支援相依套件冷卻期（`.cargo/config.toml` 中 `[registry]` 下的 `global-min-publish-age`）。

### Edition

Edition 讓 Rust 能以選擇性加入（opt-in）的方式引入破壞性變更，而不會分裂生態系統。每個 crate 在 `Cargo.toml` 中選擇一個 edition；不同 edition 的 crate 可以自由互相連結，而 `cargo fix --edition` 能自動完成大部分遷移工作。

| Edition | 隨哪個版本推出 | 備註 |
| --- | --- | --- |
| 2015 | 1.0 | 最初版本 |
| 2018 | 1.31 | 模組路徑變更，保留 `async` 關鍵字 |
| 2021 | 1.56 | 閉包分離捕獲（disjoint closure captures）、feature resolver v2 |
| 2024 | 1.85（2025 年 2 月） | 現行 edition：RPIT lifetime 捕獲規則、`let` chains、`unsafe extern`、能感知 Rust 版本的 resolver（v3）、保留 `gen` 關鍵字 |

截至 2026 年 12 月，Rust 2024 仍是最新的 edition；尚未有更新的 edition 推出。新程式碼請使用 `edition = "2024"`。

### 鎖定 toolchain

提交一個 `rust-toolchain.toml`，讓每位開發者和每個 CI 工作都使用相同的編譯器（[rustup overrides](https://rust-lang.github.io/rustup/overrides.html)）：

```toml
# rust-toolchain.toml
[toolchain]
channel = "1.100.1"
components = ["clippy", "rustfmt"]
profile = "minimal"
```

另外，`Cargo.toml` 中的 `rust-version` 用來宣告你所支援的最低 Rust 版本（MSRV）。Cargo 會拒絕在較舊的編譯器上建置；而在 resolver v3（edition 2024 的預設）下，它會優先選用與該 MSRV 相容的相依套件版本。常見的函式庫策略是「最新 stable 減二」（N-2）；應用程式則可以直接跟隨已鎖定的 toolchain。

### Cargo、crates.io 與 docs.rs

- **Cargo** 負責建置、測試、產生文件及發佈。你很少需要直接呼叫 `rustc`。
- **crates.io** 是公開的套件登錄庫（相當於 NuGet、npm 或 PyPI）。上面的套件稱為「crate」。
- **[docs.rs](https://docs.rs/)** 會為每個已發佈的 crate 建置並託管 API 文件。加入相依套件前，先到這裏查看。

```bash
cargo new orders            # 二進位 crate（src/main.rs）
cargo new --lib orders-core # 函式庫 crate（src/lib.rs）
cargo add serde --features derive
cargo add thiserror anyhow
cargo build                 # debug 建置，輸出至 target/debug
cargo build --release       # 最佳化建置，輸出至 target/release
cargo run -- --port 8080    # -- 之後的參數會傳給你的程式
cargo check                 # 只做型別與借用檢查，比 build 快得多
cargo doc --open
```

### 從原始碼到二進位檔

```mermaid
flowchart LR
    A["Cargo.toml and src/*.rs"] --> B["cargo: resolve deps, Cargo.lock"]
    B --> C["rustc: parse, expand macros"]
    C --> D["HIR: type check, traits"]
    D --> E["MIR: borrow check, optimise"]
    E --> F["LLVM IR"]
    F --> G["LLVM: optimise, codegen"]
    G --> H["Linker"]
    H --> I["Native binary or library"]
```

借用檢查在 MIR 上執行，MIR 是你程式碼的一種簡化控制流程表示（[rustc dev guide](https://rustc-dev-guide.rust-lang.org/overview.html)）。Release 建置大部分時間都花在 LLVM；`cargo check` 會在程式碼產生之前停止，這就是它能提供最快回饋循環的原因。

## 專案結構

### Package、crate 與模組

- **package** 是一個含有 `Cargo.toml` 的目錄。
- **crate** 是一個編譯單元：函式庫（`src/lib.rs`）或二進位檔（`src/main.rs`，或 `src/bin/` 中的每個檔案）。一個 package 最多只有一個函式庫 crate，二進位檔則數量不限。
- **模組**（module）是 crate 內的命名空間。項目預設為私有。

一個適合服務、可擴展的結構：

```text
orders/
  Cargo.toml
  Cargo.lock
  rust-toolchain.toml
  src/
    main.rs          # 保持精簡：解析設定、建立相依物件、啟動伺服器
    lib.rs           # crate 根：宣告模組，重新匯出公開 API
    domain.rs        # mod domain;（或 domain/mod.rs，較舊的寫法）
    domain/
      money.rs
      order.rs
    storage.rs
  tests/             # 整合測試，各自編譯為獨立的 crate
    place_order.rs
  benches/
  examples/
```

```rust
// src/lib.rs
pub mod domain;          // 公開模組，從 src/domain.rs 載入
mod storage;             // 此 crate 私有

pub use domain::order::{Order, OrderId}; // 扁平化公開 API
```

```rust
// src/domain.rs
pub mod money;
pub mod order;
```

| 可見性 | 對誰可見 |
| --- | --- |
| （無） | 目前模組及其子模組 |
| `pub(super)` | 父模組 |
| `pub(crate)` | 整個 crate，但其他 crate 不可見 |
| `pub` | 任何能存取該模組的人 |

保持 `main.rs` 精簡，把邏輯放在 `lib.rs`：整合測試、基準測試和範例只能使用函式庫 crate。見 [測試與工具](/docs/programming-langauge/rust/testing-and-tooling)。

### Workspace

Workspace 以一個 `Cargo.lock` 和一個 `target/` 目錄建置多個 package（[Cargo workspaces](https://doc.rust-lang.org/cargo/reference/workspaces.html)）：

```toml
# 位於儲存庫根目錄的 Cargo.toml（「虛擬」workspace，沒有 [package]）
[workspace]
members = ["crates/*"]
resolver = "3"           # 虛擬 workspace 沒有 edition，因此需明確設定

[workspace.package]
edition = "2024"
rust-version = "1.85"
license = "MIT"

[workspace.dependencies]
serde = { version = "1", features = ["derive"] }
thiserror = "2"
anyhow = "1"
```

```toml
# crates/orders-core/Cargo.toml
[package]
name = "orders-core"
version = "0.1.0"
edition.workspace = true
rust-version.workspace = true

[dependencies]
serde.workspace = true
thiserror.workspace = true
```

### Feature

Feature 是具名的編譯期開關（[Cargo features](https://doc.rust-lang.org/cargo/reference/features.html)）。Cargo 會在整個相依圖中統一 feature，因此 feature 必須是**累加的**（additive）：啟用某個 feature 絕不能移除任何 API 或破壞另一個 feature。

```toml
[features]
default = []
postgres = ["dep:sqlx"]

[dependencies]
sqlx = { version = "0.9", optional = true, default-features = false, features = ["postgres", "runtime-tokio"] }
```

```rust
#[cfg(feature = "postgres")]
pub mod postgres_repo;
```

### Cargo.lock 策略

`cargo new` 預設會把 `Cargo.lock` 納入版本控制，二進位檔和函式庫皆然。[Cargo FAQ](https://doc.rust-lang.org/cargo/faq.html) 的說法是「視乎你的 package 需要」：已提交的 lockfile 能帶來可重現的建置、`git bisect` 和穩定的 CI，但它不會影響依賴你函式庫的人（只有 `Cargo.toml` 會）。實用規則：

- 應用程式與服務：一律提交，並在 CI 中以 `--locked` 建置。
- 函式庫：同樣提交，並加入一個排程 CI 工作，執行 `cargo update` 並以最新的相容相依套件進行測試。

## 語言導覽

以下程式碼片段構成訂單服務的領域層。它們僅作示範，並假設已加入 `serde` 和 `thiserror` 作為相依套件。

### Struct 與 newtype

```rust
use std::fmt;

/// 以最小貨幣單位（仙）表示的金額。newtype 能防止你
/// 在需要價格的地方傳入數量。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default)]
pub struct Money(u64);

impl Money {
    pub const ZERO: Money = Money(0);

    pub fn from_cents(cents: u64) -> Self {
        Money(cents)
    }

    pub fn cents(self) -> u64 {
        self.0
    }

    pub fn checked_add(self, other: Money) -> Option<Money> {
        self.0.checked_add(other.0).map(Money)
    }

    pub fn checked_mul(self, quantity: u32) -> Option<Money> {
        self.0.checked_mul(u64::from(quantity)).map(Money)
    }
}

impl fmt::Display for Money {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}.{:02}", self.0 / 100, self.0 % 100)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct OrderId(pub u64);

impl fmt::Display for OrderId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "ORD-{}", self.0)
    }
}

#[derive(Debug, Clone)]
pub struct OrderLine {
    pub sku: String,
    pub quantity: u32,
    pub unit_price: Money,
}
```

這裏沒有類別，也沒有繼承。行為存在於 `impl` 區塊和 trait（特徵）之中；`#[derive]` 會產生常見的 trait 實作。

### Enum 與模式匹配

Rust 的 enum 是和型別（sum type，即 discriminated union）：每個變體都可以攜帶自己的資料。

```rust
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OrderStatus {
    Pending,
    Paid,
    Shipped { tracking: String },
    Cancelled { reason: String },
}

#[derive(Debug, Clone)]
pub struct Order {
    pub id: OrderId,
    pub lines: Vec<OrderLine>,
    pub status: OrderStatus,
}

pub fn describe(status: &OrderStatus) -> String {
    match status {
        OrderStatus::Pending => "waiting for payment".to_string(),
        OrderStatus::Paid => "paid".to_string(),
        OrderStatus::Shipped { tracking } => format!("shipped, tracking {tracking}"),
        OrderStatus::Cancelled { reason } if reason.is_empty() => "cancelled".to_string(),
        OrderStatus::Cancelled { reason } => format!("cancelled: {reason}"),
    }
}
```

`match` 是窮盡的：新增一個變體後，所有未處理它的 `match` 都會無法編譯。在你自己的 enum 上避免使用萬用的 `_ =>` 分支，才能保留這道安全網。

### Option、Result 與 ? 運算子

對於預期中的失敗，Rust 沒有 `null`，也沒有例外。「不存在」以 `Option<T>`（`Some(value)` 或 `None`）表示，「失敗」以 `Result<T, E>`（`Ok(value)` 或 `Err(error)`）表示。`?` 運算子會帶著錯誤（或 `None`）提早返回，並在需要時透過 `From` 轉換錯誤型別。

```rust
impl Order {
    /// 如果總額溢出 u64，則返回 None。
    pub fn total(&self) -> Option<Money> {
        self.lines.iter().try_fold(Money::ZERO, |acc, line| {
            let line_total = line.unit_price.checked_mul(line.quantity)?;
            acc.checked_add(line_total)
        })
    }
}

#[derive(Debug, thiserror::Error)]
pub enum OrderError {
    #[error("order {0} not found")]
    NotFound(OrderId),
    #[error("order has no lines")]
    Empty,
    #[error("order line has zero quantity")]
    ZeroQuantity,
    #[error("order total overflowed")]
    Overflow,
    #[error("storage failure")]
    Storage(#[from] std::io::Error),
}

pub fn validate(order: &Order) -> Result<Money, OrderError> {
    if order.lines.is_empty() {
        return Err(OrderError::Empty);
    }
    order.total().ok_or(OrderError::Overflow)
}
```

### Trait、泛型與 trait 物件

trait 就是一種介面。以下是訂單服務的儲存庫 port：

```rust
use std::collections::HashMap;

pub trait OrderRepository {
    fn find(&self, id: OrderId) -> Result<Option<Order>, OrderError>;
    fn save(&mut self, order: Order) -> Result<(), OrderError>;
}

#[derive(Default)]
pub struct InMemoryOrders {
    orders: HashMap<OrderId, Order>,
}

impl OrderRepository for InMemoryOrders {
    fn find(&self, id: OrderId) -> Result<Option<Order>, OrderError> {
        Ok(self.orders.get(&id).cloned())
    }

    fn save(&mut self, order: Order) -> Result<(), OrderError> {
        self.orders.insert(order.id, order);
        Ok(())
    }
}

/// 泛型：按每種儲存庫型別單態化（靜態分派，可內聯）。
pub fn place_order<R: OrderRepository>(repo: &mut R, order: Order) -> Result<Money, OrderError> {
    let total = validate(&order)?;
    repo.save(order)?;
    Ok(total)
}

/// Trait 物件：只編譯一個函式，於執行期選擇實作（動態分派）。
pub fn make_repository() -> Box<dyn OrderRepository> {
    Box::new(InMemoryOrders::default())
}
```

| 使用 | 時機 |
| --- | --- |
| 泛型（`impl Trait` 或 `T: Trait`） | 預設選擇。零額外開銷；具體型別在編譯期已知 |
| Trait 物件（`Box<dyn Trait>`、`&dyn Trait`） | 異質集合、於執行期選擇的外掛式組裝，或用來縮短編譯時間與縮小二進位檔 |

並非每個 trait 都能用作 `dyn Trait`（它必須是「dyn compatible」，以前稱為「object safe」）；帶有泛型方法或 `async fn` 的 trait 是常見的意外。此 trait 的非同步版本見 [使用 Tokio 的非同步 Rust](/docs/programming-langauge/rust/async-tokio)。

如果你來自 C#：trait 較接近「帶預設方法的介面」加上擴充方法，而且你可以為不屬於你的型別實作你的 trait（`impl OrderRepository for MyType`）。如果你來自 Go：實作是明確的（`impl Trait for Type`），而不是結構式的。

### 迭代器與閉包

迭代器鏈是惰性求值的，並會編譯成緊湊的迴圈。

```rust
pub fn bulk_skus(order: &Order) -> Vec<&str> {
    order
        .lines
        .iter()
        .filter(|line| line.quantity >= 10)
        .map(|line| line.sku.as_str())
        .collect()
}

pub fn revenue_by_sku(orders: &[Order]) -> HashMap<String, u64> {
    let mut totals = HashMap::new();
    for line in orders.iter().flat_map(|o| o.lines.iter()) {
        *totals.entry(line.sku.clone()).or_insert(0) += line.unit_price.cents() * u64::from(line.quantity);
    }
    totals
}
```

閉包會以參考、可變參考或值（`move`）的方式捕獲變數，並相應地實作 `Fn`、`FnMut` 或 `FnOnce`。捕獲規則遵循 [ownership 模型](/docs/programming-langauge/rust/ownership-and-borrowing)。

### 巨集簡介

以 `!` 結尾的名稱是巨集：`println!`、`format!`、`vec!`、`assert_eq!`。它們在編譯期展開，並可接受可變數量的參數。`#[derive(...)]` 以及 `#[tokio::main]` 等屬性是由 crate 提供的程序式巨集（procedural macro）。只有在函式或泛型無法表達某個模式時，才自行撰寫 `macro_rules!`；巨集較難閱讀，亦較難除錯。

```rust
macro_rules! money {
    ($cents:expr) => {
        Money::from_cents($cents)
    };
}

fn example() {
    let price = money!(1_999); // 19.99
    println!("{price}");
}
```

## 錯誤處理

| 程式碼 | Crate | 原因 |
| --- | --- | --- |
| 函式庫與領域層 | [`thiserror`](https://docs.rs/thiserror/latest/thiserror/)（2026 年 12 月為 2.0.21） | 呼叫者可以對具型別的 enum 進行 `match`；`#[from]` 讓你能用 `?` 轉換；不會在你的 API 中增加額外的公開相依套件 |
| 二進位檔、CLI、頂層處理器 | [`anyhow`](https://docs.rs/anyhow/latest/anyhow/)（2026 年 12 月為 1.0.105） | 單一的 `anyhow::Result<T>` 型別、以 `.context(...)` 補充含義、backtrace |

```rust
// src/main.rs（應用程式碼）：僅作示範，假設 Order derive 了 serde::Deserialize
use anyhow::{Context, Result};
use orders::{InMemoryOrders, place_order};

fn main() -> Result<()> {
    let raw = std::fs::read_to_string("order.json").context("reading order.json")?;
    let order = serde_json::from_str(&raw).context("parsing order.json")?;

    let mut repo = InMemoryOrders::default();
    let total = place_order(&mut repo, order).context("placing order")?;
    println!("order placed, total {total}");
    Ok(())
}
```

在生產環境中站得住腳的規則：

- 任何可能因你無法控制的原因（I/O、輸入、網絡）而失敗的操作，都應返回 `Result`。`panic!`、`unwrap()` 和 `expect()` 只留給被破壞的不變條件、測試，以及無法繼續執行的啟動程式碼。
- 絕不要讓 panic 跨越你無法控制的邊界：FFI 呼叫、持有鎖的執行緒（它會令 `Mutex` 中毒），或請求處理器。在邊界處把它轉換成錯誤。
- 當 panic 確實不可能發生時，優先使用 `expect("why this cannot fail")` 而不是 `unwrap()`，讓訊息說明該不變條件。
- 不要在函式庫的公開 API 中使用 `anyhow::Error`；呼叫者會失去對失敗情況進行匹配的能力。

## 與 C#、Go 和 Python 的比較

| 主題 | Rust | C# (.NET) | Go | Python |
| --- | --- | --- | --- | --- |
| 記憶體模型 | 在編譯期檢查 ownership 與 borrowing，確定性的 `Drop`，沒有 GC | 追蹤式 GC，以 `IDisposable` 管理資源 | 追蹤式 GC，以 `defer` 管理資源 | 參考計數加循環 GC |
| Null | 沒有：使用 `Option<T>` | 可為 null 的參考型別（警告） | `nil` 指標、map、介面 | `None`，於執行期檢查 |
| 並行 | 執行緒加上 `Send`/`Sync` 檢查；以 Tokio 等執行環境實現非同步 | 在執行緒池上的 `async`/`await` | Goroutine 與 channel | 預設有 GIL（亦有 free-threaded 建置），`asyncio` |
| Data race | 在安全程式碼中屬編譯期錯誤 | 可能發生 | 可能發生（`-race` 於執行期偵測） | 使用執行緒時可能發生 |
| 錯誤 | `Result<T, E>` 與 `?`；panic 用於程式錯誤 | 例外 | 返回 `error` 值 | 例外 |
| 泛型 | 單態化，trait 約束 | 具體化泛型（reified generics） | 帶約束的泛型（自 1.18 起） | 只有型別提示 |
| 套件管理器 | Cargo 與 crates.io | NuGet | Go modules | pip、uv、PyPI |
| 建置輸出 | 每個目標平台一個原生二進位檔，Rust 程式碼預設靜態連結 | IL 加執行環境，或 Native AOT | 原生靜態二進位檔 | 直譯原始碼或位元組碼 |
| 編譯速度 | 大型 crate 較慢 | 快 | 非常快 | 沒有編譯步驟 |

C# 方面請參閱 [C# 概覽](/docs/programming-langauge/c-sharp/overview)；Go 方面請參閱 [Go 概覽](/docs/programming-langauge/go/overview)。

## 常見陷阱

| 陷阱 | 症狀 | 修正 |
| --- | --- | --- |
| 到處加 lifetime 來對抗 borrow checker（借用檢查器） | Struct 充斥 `'a` 參數，錯誤蔓延至整個程式碼庫 | 在長生命週期的 struct 中擁有資料（`String`、`Vec<T>`）；在函式參數中借用。見 [ownership](/docs/programming-langauge/rust/ownership-and-borrowing) |
| 為了「令它編譯通過」而四處加 `.clone()` 和 `unwrap()` | 隱藏的記憶體分配；生產環境中出現 panic | 重新組織 ownership；返回 `Result` 並使用 `?` |
| 以 `cargo build`（debug）建置後拿來做基準測試 | 程式碼看起來比預期慢得多（debug 建置會略過最佳化） | 只量度 `--release` 建置 |
| 單一巨型 crate | 增量建置緩慢 | 拆分為由多個專注 crate 組成的 workspace |
| 非累加的 feature（會移除 API 的 `no-std` 式開關） | 當兩個 crate 啟用不同 feature 時，相依圖會壞掉 | 讓 feature 保持累加；選用相依套件使用 `dep:` |
| 在函式庫 API 中使用 `anyhow::Error` | 呼叫者無法處理特定的失敗情況 | 函式庫用 `thiserror` enum，頂層用 `anyhow` |
| 在你自己的 enum 上使用萬用的 `_ =>` 分支 | 新變體會悄悄落入預設分支 | 明確匹配每個變體 |
| 未鎖定 toolchain | 「在我的機器上沒問題」式的 lint 與 MSRV 差異 | 提交 `rust-toolchain.toml`；設定 `rust-version` |
| 忽略 `cargo clippy` | 不符慣例的程式碼、遺漏的錯誤 | 在 CI 中以 `-D warnings` 執行 clippy |

## 檢查清單

- [ ] 已在 `rust-toolchain.toml` 中鎖定 toolchain；已在 `Cargo.toml` 中設定 `edition = "2024"` 和 `rust-version`。
- [ ] 已提交 `Cargo.lock`；CI 以 `--locked` 建置。
- [ ] 邏輯放在 `lib.rs`，`main.rs` 保持精簡；模組預設私有，公開 API 經刻意重新匯出。
- [ ] 一旦有多於一個 crate，便使用共用 `[workspace.dependencies]` 的 workspace。
- [ ] Feature 是累加的；選用相依套件使用 `dep:`。
- [ ] 領域型別使用 newtype（`Money`、`OrderId`），而不是裸整數和字串。
- [ ] 函式庫用 `thiserror`，二進位檔用 `anyhow`；panic 不跨越邊界。
- [ ] `cargo fmt`、`cargo clippy -- -D warnings` 和 `cargo test` 在 CI 中執行（[測試與工具](/docs/programming-langauge/rust/testing-and-tooling)）。
- [ ] 團隊在第一次程式碼審查前已閱讀 [Ownership、borrowing 與 lifetime](/docs/programming-langauge/rust/ownership-and-borrowing)。

## 參考資料

- [The Rust Programming Language (the Book)](https://doc.rust-lang.org/book/)
- [Announcing Rust 1.100.0](https://blog.rust-lang.org/2026/11/12/Rust-1.100.0/)
- [Rust release announcements](https://blog.rust-lang.org/releases/)
- [Announcing Rust 1.85.0 and Rust 2024](https://blog.rust-lang.org/2025/02/20/Rust-1.85.0/)
- [The Rust Edition Guide: Rust 2024](https://doc.rust-lang.org/edition-guide/rust-2024/index.html)
- [rustup: channels](https://rust-lang.github.io/rustup/concepts/channels.html)
- [rustup: overrides and rust-toolchain.toml](https://rust-lang.github.io/rustup/overrides.html)
- [The Cargo Book: Rust version (MSRV)](https://doc.rust-lang.org/cargo/reference/rust-version.html)
- [The Cargo Book: workspaces](https://doc.rust-lang.org/cargo/reference/workspaces.html)
- [The Cargo Book: features](https://doc.rust-lang.org/cargo/reference/features.html)
- [The Cargo Book: FAQ (Cargo.lock)](https://doc.rust-lang.org/cargo/faq.html)
- [The Book: packages, crates and modules](https://doc.rust-lang.org/book/ch07-00-managing-growing-projects-with-packages-crates-and-modules.html)
- [The Book: error handling](https://doc.rust-lang.org/book/ch09-00-error-handling.html)
- [The Book: trait objects](https://doc.rust-lang.org/book/ch18-02-trait-objects.html)
- [Rust compiler development guide: overview](https://rustc-dev-guide.rust-lang.org/overview.html)
- [Rust API Guidelines](https://rust-lang.github.io/api-guidelines/)
- [thiserror on docs.rs](https://docs.rs/thiserror/latest/thiserror/)
- [anyhow on docs.rs](https://docs.rs/anyhow/latest/anyhow/)
- [Linux kernel documentation: Rust](https://docs.kernel.org/rust/index.html)
- [LWN: The (successful) end of the kernel Rust experiment](https://lwn.net/Articles/1049831/)
- [Google: Rust in Android, move fast and fix things](https://blog.google/security/rust-in-android-move-fast-fix-things/)
- [microsoft/windows-drivers-rs](https://github.com/microsoft/windows-drivers-rs)
