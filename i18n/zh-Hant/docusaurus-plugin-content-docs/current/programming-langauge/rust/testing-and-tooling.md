---
sidebar_position: 4
description: 用於生產環境 Rust 的測試與工具，涵蓋單元、整合、文件及非同步測試、假實作與 mockall、proptest、insta、基準測試、模糊測試、Miri、覆蓋率、nextest、rustfmt、Clippy lint、cargo-deny、release profile、小型 Docker 映像檔，以及一條 GitHub Actions 流水線。
author: ShigureDD
tags:
  - Rust
  - Testing
  - Tooling
  - CI
keywords:
  - cargo test
  - rust unit tests
  - rust integration tests
  - rust doc tests
  - tokio test
  - mockall
  - proptest
  - insta snapshot
  - criterion benchmark
  - cargo fuzz
  - miri
  - cargo-llvm-cov
  - cargo-nextest
  - clippy lints
  - cargo-deny
  - rust docker distroless
  - github actions rust
last_update:
  date: 2026/12/20 GMT+8
  author: ShigureDD
---

# Rust 的測試與工具

Rust 在同一套工具鏈中附帶測試執行器、格式化工具、linter、文件產生器及套件管理器。這免去了其他生態系統中常見的大部分「該用哪個框架？」之爭：`cargo test` 在每個專案中都能運作，而本頁介紹的其他工具，則在預設功能不足之處提供更深入的能力。

本頁延續 [以 Tokio 編寫非同步 Rust](/docs/programming-langauge/rust/async-tokio) 的訂單服務：一個 `Order`、一個 `Money` newtype、一個 `OrderRepository` 特徵及一個 Axum HTTP 端點。與非同步頁一樣，本頁採用簡化模型，即 `Order { id, customer, total }` 及以仙為單位的 `Money(pub i64)`，與概覽頁中較完整的 `Order` 及 `Money` 型別互相獨立。語言基礎見 [Rust 概覽](/docs/programming-langauge/rust/overview) 及 [所有權、借用與生命週期](/docs/programming-langauge/rust/ownership-and-borrowing)。測試先行的工作流程本身見 [測試驅動開發](/docs/software-design/test-driven-development)。

於 2026 年 12 月對照官方文件及 crates.io 核實：

| 項目 | 本頁所用版本 |
| --- | --- |
| Rust | 1.100 stable，edition 2024 |
| `tokio` | 1.54（MSRV 1.85） |
| `mockall` | 0.15 |
| `proptest` | 1.12 |
| `insta` | 1.49 |
| `criterion` / `divan` | 0.8 / 0.1 |
| `cargo-nextest` | 0.9 |
| `cargo-deny` / `cargo-audit` | 0.22 / 0.23 |
| `cargo-llvm-cov` | 0.9 |
| `cargo-semver-checks` | 0.52 |

範例以 edition 2024 為目標，但並未為本頁實際編譯。較長的範例標示為示意用途（illustrative）。

## Rust 開箱即提供的工具

| 需求 | 內建工具 | 內建工具不足時的附加工具 |
| --- | --- | --- |
| 執行測試 | `cargo test` | `cargo-nextest`（較快、每個測試一個行程、可重試） |
| 格式化 | `rustfmt`（`cargo fmt`） | 毋須額外工具 |
| Lint | `clippy`（`cargo clippy`） | 以 `[lints]` 表共享設定 |
| 文件 | `rustdoc`（`cargo doc`） | 文件測試會作為測試執行 |
| 編輯器支援 | `rust-analyzer` | 毋須額外工具 |
| 依賴項政策 | 無 | `cargo-deny`、`cargo-audit` |
| 覆蓋率 | 無（stable） | `cargo-llvm-cov` |
| 未定義行為檢查 | 無（stable） | Miri（nightly） |

:::note 如果你來自 C# 或 Go
`cargo test` 擔當 `dotnet test` 或 `go test` 的角色，但沒有獨立的測試專案：單元測試與程式碼放在同一個檔案中，置於 `#[cfg(test)]` 之後。`tests/` 中的整合測試較接近獨立的 xUnit 專案，因為它們只能看到公開 API。Clippy 大致相當於 Roslyn analyzer 加上 `go vet` 及 `staticcheck`，並隨編譯器一同發佈。
:::

## 何時使用哪一種測試

| 類型 | 存放位置 | 可見範圍 | 適用於 | 不適用於 |
| --- | --- | --- | --- | --- |
| 單元測試（unit test） | 同一檔案中的 `#[cfg(test)] mod tests` | 私有項目 | 純邏輯、邊界情況、錯誤路徑 | 把多個模組串連起來 |
| 整合測試（integration test） | `tests/*.rs` | 僅公開 API | HTTP 路由、使用者眼中的 crate | 私有輔助函式 |
| 文件測試（doc test） | `///` 註解 | 僅公開 API | 必須保持正確的範例 | 窮盡式的邊界情況 |
| 非同步測試 | `#[tokio::test]` | 同上 | 需要 await 的程式碼 | 純 CPU 邏輯 |
| 屬性測試（property test） | `proptest!` | 同上 | 涵蓋大量輸入的不變量 | 精確的預期輸出 |
| 快照測試（snapshot test） | `insta` | 同上 | 大型輸出，例如 JSON 結構 | 細小的值（使用 `assert_eq!`） |
| 基準測試（benchmark） | `benches/` | 公開 API | 效能退化 | 正確性 |
| 模糊測試（fuzzing）目標 | `fuzz/`（nightly） | 公開 API | 解析器、不受信任的輸入 | 業務規則 |

```mermaid
flowchart TB
    subgraph SRC["src/ (one crate)"]
        LIB["lib.rs and modules"]
        UNIT["cfg(test) mod tests"]
        DOCT["/// doc tests"]
    end
    INTEG["tests/*.rs integration tests"]
    BENCH["benches/*.rs"]
    FUZZ["fuzz/ targets (nightly)"]
    UNIT -->|"private access"| LIB
    DOCT -->|"public API"| LIB
    INTEG -->|"public API"| LIB
    BENCH -->|"public API"| LIB
    FUZZ -->|"public API"| LIB
```

## 可測試程式碼的專案結構

整合測試、基準測試及模糊測試目標只能存取 **函式庫（library）** crate。把領域型別、repository 及 `router()` 從非同步頁面移到 `src/lib.rs`，並讓 `src/main.rs` 保持為一個精簡的包裝層，只負責設定 tracing、綁定 listener 及呼叫 `axum::serve`。

```text
order-service/
├── Cargo.toml
├── deny.toml
├── src/
│   ├── lib.rs        # pub mod money; pub mod pricing; Order, OrderRepository, router()
│   ├── money.rs
│   ├── pricing.rs
│   └── main.rs       # 精簡：tracing、TcpListener、axum::serve
├── tests/
│   ├── common/mod.rs # 共用輔助函式，並非測試二進位檔
│   └── orders_api.rs
└── benches/
    └── money.rs
```

套件名稱為 `order-service`，因此測試以 `order_service` 匯入它。

## 單元測試與文件測試

這裏 `Money` 新增了兩個方法。`split` 把金額分成近乎相等的份額而不會遺失一仙，這正是需要測試的那類邏輯。

````rust title="src/money.rs"
use serde::{Deserialize, Serialize};

/// 以最小貨幣單位（仙）表示金額，絕不使用浮點數。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct Money(pub i64);

impl Money {
    /// 把兩個金額相加，溢位時回傳 `None`。
    pub fn checked_add(self, other: Money) -> Option<Money> {
        self.0.checked_add(other.0).map(Money)
    }

    /// 把金額分成 `parts` 份，各份之間最多相差一仙。
    /// 餘數分配給最前面的份額。
    ///
    /// ```
    /// use order_service::money::Money;
    ///
    /// let shares = Money(1000).split(3);
    /// assert_eq!(shares, vec![Money(334), Money(333), Money(333)]);
    /// ```
    ///
    /// # Panics
    ///
    /// 若 `parts` 為零則會 panic。
    pub fn split(self, parts: u32) -> Vec<Money> {
        assert!(parts > 0, "parts must be greater than zero");
        let n = i64::from(parts);
        let base = self.0.div_euclid(n);
        let remainder = self.0.rem_euclid(n);
        (0..n).map(|i| Money(base + i64::from(i < remainder))).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn split_keeps_every_cent() {
        let shares = Money(1001).split(4);
        assert_eq!(shares.iter().map(|m| m.0).sum::<i64>(), 1001);
    }

    #[test]
    #[should_panic(expected = "parts must be greater than zero")]
    fn split_into_zero_parts_panics() {
        Money(100).split(0);
    }

    // 回傳 Result 讓你可以用 `?` 代替 unwrap()。
    #[test]
    fn checked_add_sums_small_amounts() -> Result<(), String> {
        let total = Money(250).checked_add(Money(750)).ok_or("overflow")?;
        assert_eq!(total, Money(1000));
        Ok(())
    }

    #[test]
    fn checked_add_detects_overflow() {
        assert_eq!(Money(i64::MAX).checked_add(Money(1)), None);
    }

    #[test]
    #[ignore = "slow: run with cargo test -- --ignored"]
    fn split_large_counts() {
        assert_eq!(Money(1).split(1_000_000).len(), 1_000_000);
    }
}
````

值得知道的要點：

- `#[cfg(test)]` 表示該模組只會在 `cargo test` 時編譯，因此測試輔助程式碼永遠不會進入 release 二進位檔。
- `use super::*;` 讓測試可以存取父模組中的私有項目。Rust 不會強迫你只為了測試而把東西設為公開。
- `#[should_panic(expected = "...")]` 檢查 panic 訊息是否 **包含** 指定文字。務必傳入 `expected`，否則任何 panic 都會令測試通過。
- 回傳 `Result` 的測試在回傳 `Err` 時失敗。這不能與 `#[should_panic]` 一起使用。
- `///` 註解中的圍欄區塊是一個文件測試。`cargo test` 會把它當作一個獨立的小型 crate 編譯並執行，因此它必須經由公開路徑匯入項目。

實用指令：

```bash
cargo test                          # 單元、整合及文件測試
cargo test split                    # 只執行名稱包含 "split" 的測試
cargo test --lib                    # 只執行函式庫中的單元測試
cargo test --doc                    # 只執行文件測試
cargo test -- --ignored             # 執行 #[ignore] 測試
cargo test -- --nocapture           # 顯示通過測試的 println! 輸出
cargo test -- --test-threads=1      # 循序執行（測試共用全域狀態）
```

`--` 之前的參數交給 Cargo；之後的參數交給測試二進位檔。

## HTTP 層的整合測試

`tests/` 中的每個檔案都會編譯成一個依賴你的函式庫的獨立 crate。Axum router 實作了 Tower 的 `Service`，因此你可以用 `oneshot` 在記憶體中呼叫它們，而毋須綁定連接埠。

```toml title="Cargo.toml (dev-dependencies)"
[dev-dependencies]
http-body-util = "0.1"
serde_json = "1"
tokio = { version = "1", features = ["macros", "rt-multi-thread", "test-util"] }
tower = { version = "0.5", features = ["util"] }
```

```rust title="tests/orders_api.rs (illustrative)"
use std::sync::Arc;

use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use http_body_util::BodyExt; // 用於 .collect()
use order_service::{InMemoryRepo, router};
use tower::ServiceExt; // 用於 .oneshot()

#[tokio::test]
async fn create_then_fetch_order() {
    let app = router(Arc::new(InMemoryRepo::default()));

    let created = app
        .clone()
        .oneshot(
            Request::post("/orders")
                .header("content-type", "application/json")
                .body(Body::from(r#"{"customer":"contoso","total":4200}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(created.status(), StatusCode::CREATED);

    let fetched = app
        .oneshot(Request::get("/orders/1").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(fetched.status(), StatusCode::OK);

    let bytes = fetched.into_body().collect().await.unwrap().to_bytes();
    let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(json["customer"], "contoso");
    assert_eq!(json["total"], 4200);
}

#[tokio::test]
async fn rejects_non_positive_total() {
    let app = router(Arc::new(InMemoryRepo::default()));
    let response = app
        .oneshot(
            Request::post("/orders")
                .header("content-type", "application/json")
                .body(Body::from(r#"{"customer":"contoso","total":0}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
}
```

共用的準備工作放在 `tests/common/mod.rs`，並在每個測試檔案頂部以 `mod common;` 引入。Cargo 不會把 `tests/` 子目錄中的檔案視為獨立的測試二進位檔，因此 `common` 不會顯示為一個空的測試套件。

在測試中使用 `unwrap()` 是可以接受的：panic 正是測試回報失敗的方式。下文的 lint 章節會示範如何在測試中允許它，同時在其他地方發出警告。

## 以 `#[tokio::test]` 編寫非同步測試

`#[tokio::test]` 會為每個測試建立一個全新的 runtime，因此測試之間不會互相洩漏任務。預設的 runtime 為當前執行緒類型；當受測程式碼依賴平行處理時，請要求更多執行緒。

```rust
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn handles_parallel_inserts() {
    // ...
}
```

涉及逾時或重試的測試不應真的睡眠。啟用 `test-util` 功能後，`start_paused = true` 會在 Tokio 時鐘暫停的狀態下開始測試；當每個任務都在等待計時器時，Tokio 會立即把時鐘向前推進。非同步頁面中的 `with_retry` 輔助函式會在各次嘗試之間先睡眠 100 ms，再睡眠 200 ms，但這個測試只需數微秒便完成：

```rust title="src/retry.rs (tests)"
#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicU32, Ordering};

    use tokio::time::{Duration, Instant};

    use super::with_retry;

    #[tokio::test(start_paused = true)]
    async fn retries_until_success() {
        let calls = AtomicU32::new(0);
        let started = Instant::now();

        let result: Result<u32, &str> = with_retry(3, async || {
            let n = calls.fetch_add(1, Ordering::SeqCst) + 1;
            if n < 3 { Err("transient") } else { Ok(n) }
        })
        .await;

        assert_eq!(result, Ok(3));
        assert_eq!(calls.load(Ordering::SeqCst), 3);
        // 100 ms + 200 ms 的虛擬退避時間，沒有真正等待。
        assert!(started.elapsed() >= Duration::from_millis(300));
    }
}
```

當你需要斷言延遲進行到一半時發生的事情，`tokio::time::pause()` 及 `advance()` 可提供更精細的控制。暫停時間只適用於當前執行緒 runtime。

## 測試替身（test double）：先用假實作，互動重要時才用模擬物件

由於 `router()` 以 `OrderRepository` 為泛型，任何實作該特徵的型別都可以代替真正的資料庫。**假實作（fake）** 是一個細小但能運作的實作；**模擬物件（mock）** 則會記錄呼叫並檢查預期。

| | 假實作（手寫） | 模擬物件（`mockall`） |
| --- | --- | --- |
| 檢查甚麼 | 結果（狀態、回應） | 互動（哪些呼叫、多少次、帶甚麼參數） |
| 工作量 | 每個特徵寫幾行 | 由巨集產生 |
| 能否承受重構 | 良好 | 呼叫模式改變時便會失效 |
| 適用於 | repository、時鐘、佇列 | 呼叫本身就是行為的外部閘道 |

一個模擬服務中斷的假實作，可以檢查 HTTP 層的錯誤路徑：

```rust title="tests/orders_api.rs (continued)"
use order_service::{NewOrder, Order, OrderId, OrderRepository, RepoError};

struct FailingRepo;

impl OrderRepository for FailingRepo {
    async fn get(&self, _id: OrderId) -> Result<Option<Order>, RepoError> {
        Err(RepoError::Unavailable)
    }

    async fn insert(&self, _new: NewOrder) -> Result<Order, RepoError> {
        Err(RepoError::Unavailable)
    }
}

#[tokio::test]
async fn storage_outage_returns_500_without_leaking_details() {
    let app = router(Arc::new(FailingRepo));
    let response = app
        .oneshot(Request::get("/orders/1").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::INTERNAL_SERVER_ERROR);

    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(json["error"], "internal error");
}
```

當你想驗證的是互動本身時，`mockall` 可以從特徵產生模擬物件。`#[automock]` 會建立一個帶有 `expect_price()` 方法的 `MockPriceList` 型別：

```rust title="src/pricing.rs"
use crate::money::Money;

#[cfg_attr(test, mockall::automock)]
pub trait PriceList {
    fn price(&self, sku: &str) -> Option<Money>;
}

/// 計算數量乘以單價的總和。SKU 不明或溢位時回傳 `None`。
pub fn quote(prices: &dyn PriceList, lines: &[(&str, u32)]) -> Option<Money> {
    lines.iter().try_fold(Money(0), |total, (sku, qty)| {
        let unit = prices.price(sku)?;
        let line = unit.0.checked_mul(i64::from(*qty))?;
        total.checked_add(Money(line))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quote_multiplies_unit_price_by_quantity() {
        let mut prices = MockPriceList::new();
        prices
            .expect_price()
            .withf(|sku: &str| sku == "SKU-1")
            .times(1)
            .return_const(Some(Money(250)));

        assert_eq!(quote(&prices, &[("SKU-1", 4)]), Some(Money(1000)));
    }

    #[test]
    fn unknown_sku_gives_none() {
        let mut prices = MockPriceList::new();
        prices.expect_price().return_const(None);
        assert_eq!(quote(&prices, &[("SKU-404", 1)]), None);
    }
}
```

在 `[dev-dependencies]` 下加入 `mockall = "0.15"`。注意事項：

- `cfg_attr(test, ...)` 讓模擬物件不會進入正式版本建置，但這亦意味 `tests/` 中的整合測試看不到 `MockPriceList`，因為它們連結的是函式庫的非測試版本。在那裏請改用假實作，或把模擬物件放在 Cargo feature 之後。
- 對於 `&str` 之類的參考參數，`withf` 收到的是參數本身（`&str`，而非 `&&str`）。
- mockall 文件指出，它既支援特徵中的原生 `async fn`，亦支援 `async_trait` 及 `trait_variant` crate。上例為求簡短而使用同步特徵。
- 若每個測試需要多於幾個預期設定，這往往表示受測程式碼與其依賴項的溝通過於頻繁。請考慮改用假實作。

## 以 proptest 進行屬性測試

屬性測試陳述一項對 **所有** 輸入都必須成立的性質，然後讓函式庫產生數以百計的案例。當其中一個失敗時，proptest 會把它縮減（shrink）成最小的反例。

```rust title="src/money.rs (more tests)"
#[cfg(test)]
mod properties {
    use proptest::prelude::*;

    use super::Money;

    proptest! {
        #[test]
        fn split_preserves_total_and_fairness(
            cents in -1_000_000_000i64..1_000_000_000,
            parts in 1u32..1_000,
        ) {
            let shares = Money(cents).split(parts);

            prop_assert_eq!(shares.len(), parts as usize);
            prop_assert_eq!(shares.iter().map(|m| m.0).sum::<i64>(), cents);

            let max = shares.iter().max().unwrap().0;
            let min = shares.iter().min().unwrap().0;
            prop_assert!(max - min <= 1);
        }
    }
}
```

在 `[dev-dependencies]` 下加入 `proptest = "1"`。當某個案例失敗時，proptest 會把種子寫入原始碼旁邊的 `proptest-regressions/` 檔案。請提交該檔案，讓失敗案例在每次執行時重播。

## 以 insta 進行快照測試

對於大型輸出，例如 API 回應的 JSON 結構，手寫預期值既繁瑣又脆弱。`insta` 會把輸出儲存在一個經審閱的快照檔案中，並在輸出改變時令測試失敗。

```rust
#[test]
fn order_json_shape_is_stable() {
    let order = Order { id: OrderId(1), customer: "contoso".into(), total: Money(4200) };
    insta::assert_json_snapshot!(order);
}
```

```toml
[dev-dependencies]
insta = { version = "1", features = ["json"] }
```

首次執行會寫入一個待處理的快照。以 `cargo install cargo-insta` 安裝配套工具，然後執行 `cargo insta review` 接受或拒絕變更。請提交 `snapshots/` 目錄；在 CI 中，insta 會令測試失敗，而非寫入新快照。快照測試是防止意外更改 API 合約的良好保障，但一個沒有人閱讀的快照只不過是較慢的 `assert!(true)`，因此請審閱差異。

## 以 criterion 或 divan 進行基準測試

內建的 `#[bench]` 屬性仍然只限 nightly，因此 stable 專案會使用 crate。`criterion` 是歷史悠久的選擇，會在多次執行之間進行統計分析。`divan` 提供較輕巧、以屬性為基礎的 API；其最後一次發佈是 2025 年 4 月，因此採用前請先檢查其活躍程度。

```toml title="Cargo.toml"
[dev-dependencies]
criterion = "0.8"

[[bench]]
name = "money"
harness = false
```

```rust title="benches/money.rs"
use std::hint::black_box;

use criterion::{Criterion, criterion_group, criterion_main};
use order_service::money::Money;

fn bench_split(c: &mut Criterion) {
    c.bench_function("split 1000 cents into 7", |b| {
        b.iter(|| black_box(Money(1000)).split(black_box(7)))
    });
}

criterion_group!(benches, bench_split);
criterion_main!(benches);
```

以 `cargo bench` 執行。`harness = false` 告訴 Cargo 使用 criterion 的 `main`，而非預設的測試框架（test harness），而 `black_box` 則防止最佳化器刪除你正在量度的工作。共用的 CI 執行器雜訊很大；請把 CI 上的基準數字視為冒煙測試（smoke test），並在專用硬件上比較。

## 以 cargo-fuzz 進行模糊測試

模糊測試會把隨機、經變異的位元組輸入函式，並觀察是否出現 panic、崩潰及停滯。它對解析不受信任輸入的程式碼最有價值。

```bash
cargo install cargo-fuzz
cargo fuzz init                     # 建立帶有獨立 Cargo.toml 的 fuzz/
cargo fuzz add parse_new_order
cargo +nightly fuzz run parse_new_order
```

```rust title="fuzz/fuzz_targets/parse_new_order.rs"
#![no_main]

use libfuzzer_sys::fuzz_target;

fuzz_target!(|data: &[u8]| {
    // 無論位元組內容是甚麼，解析都必須回傳 Ok 或 Err，絕不能 panic。
    let _ = serde_json::from_slice::<order_service::NewOrder>(data);
});
```

cargo-fuzz 使用 libFuzzer，並需要 nightly 工具鏈。其手冊指出它只支援 x86-64 及 AArch64，而且只支援類 Unix 系統，因此在 Windows 上請在 WSL 或 Linux 容器中執行。請提交 `fuzz/corpus/` 中值得保留的輸入，並把每次崩潰轉成一個普通的回歸測試。

## 以 Miri 檢查未定義行為

安全的 Rust 在編譯期排除了資料競爭及釋放後使用（use-after-free），但 `unsafe` 區塊（你自己的或依賴項的）仍可能導致未定義行為（undefined behaviour）。Miri 會解譯執行你的測試，並回報無效的記憶體存取、未對齊的指標、資料競爭及記憶體洩漏。

```bash
rustup +nightly component add miri
cargo +nightly miri test
```

Miri 速度慢，而且無法呼叫大部分平台特定的 API 或 FFI，因此它無法執行 Tokio 伺服器。請把它用於含有 `unsafe` 的 crate 或模組，並略過無法在其下執行的測試：

```rust
#[test]
#[cfg_attr(miri, ignore)] // 會存取網絡
fn talks_to_a_real_socket() { /* ... */ }
```

若你的專案完全沒有 `unsafe`，請以 `unsafe_code = "forbid"` 強制執行（見 lint 章節），Miri 的重要性便會大大降低。

## 以 cargo-llvm-cov 量度覆蓋率

`cargo-llvm-cov` 包裝了編譯器基於 LLVM 原始碼的覆蓋率功能。

```bash
cargo install cargo-llvm-cov --locked
cargo llvm-cov --html                          # 報告位於 target/llvm-cov/html
cargo llvm-cov --lcov --output-path lcov.info  # 供 Codecov、SonarQube 等使用
cargo llvm-cov nextest                         # 在執行 nextest 時收集覆蓋率
```

請用覆蓋率找出未測試的分支，而不是把它當成要達到的目標。一行被沒有任何斷言的測試計為已覆蓋的程式碼，其實並未經過驗證。

## 以 cargo-nextest 加快測試執行

`cargo-nextest` 在獨立行程中平行執行每個測試，輸出更清晰，並提供每個測試的逾時設定，以及對不穩定（flaky）測試的重試。擁有大量整合測試的專案往往可以縮短 CI 時間。

```bash
cargo nextest run
cargo nextest run --retries 2
```

```toml title=".config/nextest.toml"
[profile.ci]
retries = 2
fail-fast = false
```

以 `cargo nextest run --profile ci` 執行。預設情況下，nextest 仍會把重試後通過的測試視為成功，但會在輸出中標示為 **flaky**；請追蹤這些測試，而不是把它們隱藏起來。Nextest 不會執行文件測試，因此 CI 需要另一個 `cargo test --doc` 步驟。

## 程式碼品質工具

| 工具 | 指令 | 作用 |
| --- | --- | --- |
| rustfmt | `cargo fmt --all` / `cargo fmt --all --check` | 格式化程式碼；`--check` 會在程式碼未格式化時令 CI 失敗 |
| Clippy | `cargo clippy --all-targets --all-features` | 超過 800 條涵蓋正確性、風格及效能的 lint |
| rust-analyzer | 編輯器擴充功能 | 自動完成、行內型別提示、重構 |
| rustdoc | `cargo doc --no-deps --open` | 建置 HTML 文件，並經由 `cargo test` 執行文件測試 |
| cargo-deny | `cargo deny check` | 授權條款、禁用項目、重複版本、來源、安全公告 |
| cargo-audit | `cargo audit` | 以 RustSec 安全公告資料庫檢查 `Cargo.lock` |
| cargo-machete | `cargo machete` | 在 stable 上快速找出未使用的依賴項，但會有一些誤報 |
| cargo-udeps | `cargo +nightly udeps` | 更精確地找出未使用的依賴項，需要 nightly |
| cargo-semver-checks | `cargo semver-checks` | 在你發佈函式庫之前偵測破壞性的 API 變更 |

### Clippy lint 群組

Clippy 把其 lint 分成群組。根據其 README，`clippy::all` 涵蓋 `correctness`、`suspicious`、`style`、`complexity` 及 `perf` 群組，並預設啟用；`correctness` lint 屬於錯誤，其餘屬於警告。`pedantic`、`restriction`、`nursery` 及 `cargo` 群組預設關閉。`restriction` 並非設計成整組啟用：請從中挑選個別 lint。

你可以在程式碼中以 crate 屬性設定等級，例如 `#![deny(clippy::all)]`，但現今較佳的做法是使用 `Cargo.toml` 中的 `[lints]` 表（自 Rust 1.74 起生效），因為它套用於套件中的每個目標，並把設定集中於一處。

```toml title="Cargo.toml"
[lints.rust]
unsafe_code = "forbid"

[lints.clippy]
# 先設定群組，並使用較低的優先次序，讓下方的個別 lint 可以覆寫它們。
all = { level = "warn", priority = -1 }
pedantic = { level = "warn", priority = -1 }
# 個別 lint。
unwrap_used = "warn"          # 來自 restriction 群組
await_holding_lock = "deny"   # 跨越 .await 持有 std MutexGuard
missing_errors_doc = "allow"  # 對應用程式程式碼而言過於嘈雜的 pedantic lint
```

較低的 `priority` 值會先套用，因此個別 lint 會蓋過群組設定。在 workspace 中，請把該表放在根清單檔的 `[workspace.lints]` 之下，並在每個成員中加入 `lints.workspace = true`。若要在測試中繼續允許 `unwrap()`，可加入一個內含 `allow-unwrap-in-tests = true` 的 `clippy.toml`，或在測試模組上加上 `#[allow(clippy::unwrap_used)]`。

在 CI 中，請以 `-- -D warnings` 執行 Clippy，讓每個警告都令建置失敗。在本機上，警告仍然只是警告，不會在你試驗時阻礙你。

### rust-analyzer 與文件

rust-analyzer 預設在儲存時執行 `cargo check`。把它切換為 Clippy，便可在你輸入時於編輯器中顯示 lint 警告；在 VS Code 中設定 `"rust-analyzer.check.command": "clippy"`。執行 `cargo doc --no-deps --open`，以使用者的角度閱讀你自己 crate 的 API；缺漏或令人困惑的文件很快便會浮現。

### 供應鏈：cargo-deny 與 cargo-audit

`cargo deny init` 會寫出一個附有註解的 `deny.toml`。以下是一個供服務使用的精簡版本：

```toml title="deny.toml"
[advisories]
ignore = []   # 只在附上註解及到期計劃時，才在此加入安全公告 ID

[licenses]
allow = ["MIT", "Apache-2.0", "BSD-3-Clause", "ISC", "Unicode-3.0"]
confidence-threshold = 0.8

[bans]
multiple-versions = "warn"
wildcards = "deny"

[sources]
unknown-registry = "deny"
unknown-git = "deny"
allow-registry = ["https://github.com/rust-lang/crates.io-index"]
```

`cargo deny check` 亦涵蓋安全公告，因此許多團隊只執行 cargo-deny。`cargo audit` 是 RustSec 項目本身的工具；它便於在本機快速檢查一個 `Cargo.lock`，亦可定期執行，以捕捉你合併之後才發佈的安全公告。

### 未使用的依賴項與 semver

每個依賴項都會增加編譯時間及攻擊面。請定期執行 `cargo machete`；它速度快且可在 stable 上運作，但它讀取的是原始碼文字，因此請確認其結果（並以 `--with-metadata` 進行較慢但較精確的檢查）。`cargo +nightly udeps` 會建置專案，結果更準確。

若你發佈函式庫，`cargo semver-checks` 會把你的公開 API 與 crates.io 上的最近一次發佈比較，並回報需要提升主版本號的變更，例如移除公開函式，或新增一個必須實作的特徵方法。

## Release 建置

```toml title="Cargo.toml"
[profile.release]
lto = "thin"          # 或 true（"fat"），以較高的建置成本換取最大程度的最佳化
codegen-units = 1     # 更好的最佳化，較慢的建置（release 預設為 16）
strip = "symbols"     # 較小的二進位檔；若需要符號化的崩潰資訊，請另行保存除錯資訊
panic = "abort"       # 較小且略快；見下方的注意事項
```

| 設定 | 效果 | 取捨 |
| --- | --- | --- |
| `lto` | 跨 crate 邊界進行最佳化 | 連結時間較長 |
| `codegen-units = 1` | 讓 LLVM 一次看到整個 crate | 編譯較慢，平行程度較低 |
| `strip` | 從二進位檔移除符號或除錯資訊 | 設為 `"symbols"` 時，堆疊追蹤會失去函式名稱 |
| `panic = "abort"` | 沒有展開（unwinding）表 | 任何 Tokio 任務中的 panic 都會終止整個行程，而不是以 `JoinError` 浮現；`catch_unwind` 不再有效 |

請在變更前後進行量度。對大部分服務而言，預設的 release profile 已經足夠，而 `panic = "abort"` 會改變失敗行為，因此只有在你想要「崩潰後重啟」模式時才使用它。

### 交叉編譯

Rust 可以在一部機器上為多個目標編譯。為某個目標加入標準函式庫只需一條指令，但你亦需要該目標的連結器及 C 工具鏈：

```bash
rustup target add aarch64-unknown-linux-gnu
cargo build --release --target aarch64-unknown-linux-gnu   # 需要已設定的 aarch64 連結器
```

有兩個工具可以免去連結器設定：

- `cross` 在一個已具備正確工具鏈的容器映像檔內執行建置：`cross build --release --target aarch64-unknown-linux-gnu`。它需要 Docker 或 Podman。
- `cargo-zigbuild` 使用 Zig 作為連結器：`cargo zigbuild --release --target aarch64-unknown-linux-gnu`。它亦可以透過 `aarch64-unknown-linux-gnu.2.17` 之類的後綴，以較舊的 glibc 為目標。

### 小型容器映像檔

多階段建置會在完整的 Rust 映像檔中編譯，並只把二進位檔複製到一個極簡的執行環境映像檔中。請讓建置映像檔與執行映像檔的 glibc 一致：`rust:1.100-slim-trixie` 是 Debian 13，`distroless/cc-debian13` 亦然。

```dockerfile title="Dockerfile (glibc, distroless)"
# syntax=docker/dockerfile:1
FROM rust:1.100-slim-trixie AS build
WORKDIR /app
COPY . .
# 在多次建置之間快取 registry 及 target 目錄（BuildKit）。
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/app/target \
    cargo build --release --locked && \
    cp target/release/order-service /order-service

FROM gcr.io/distroless/cc-debian13:nonroot
COPY --from=build /order-service /usr/local/bin/order-service
EXPOSE 3000
ENTRYPOINT ["/usr/local/bin/order-service"]
```

需要 `cp` 步驟，是因為快取掛載並不屬於映像檔層。`:nonroot` 標籤以無特權使用者執行，而 distroless 映像檔沒有 shell 或套件管理器，從而縮小攻擊面。

若要最小的映像檔，請以 musl 靜態連結並使用 `scratch`：

```dockerfile title="Dockerfile (musl, scratch)"
FROM rust:1.100-alpine AS build
RUN apk add --no-cache musl-dev
WORKDIR /app
COPY . .
RUN cargo build --release --locked

FROM scratch
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY --from=build /app/target/release/order-service /order-service
USER 65534:65534
EXPOSE 3000
ENTRYPOINT ["/order-service"]
```

`scratch` 的注意事項：沒有 shell 可供除錯；若服務會發出 TLS 呼叫，你必須自行複製 CA 憑證；而且缺少時區資料。在多執行緒、大量配置記憶體的負載下，musl 的記憶體配置器可能明顯較慢；許多團隊會換用另一個全域配置器，或繼續使用 distroless 映像檔。

## GitHub Actions 流水線

```mermaid
flowchart LR
    PR["Push or pull request"] --> FMT["cargo fmt --check"]
    FMT --> CLIPPY["cargo clippy -D warnings"]
    CLIPPY --> TEST["cargo nextest run"]
    TEST --> DOC["cargo test --doc"]
    PR --> DENY["cargo deny check"]
    PR --> MSRV["MSRV: cargo check"]
    DOC --> GATE{"All jobs green?"}
    DENY --> GATE
    MSRV --> GATE
    GATE -->|yes| MERGE["Merge, then release build and image"]
    GATE -->|no| FIX["Fix and push again"]
```

```yaml title=".github/workflows/ci.yml"
name: ci

on:
  push:
    branches: [main]
  pull_request:

permissions:
  contents: read

env:
  CARGO_TERM_COLOR: always

jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: dtolnay/rust-toolchain@stable
        with:
          components: rustfmt, clippy
      - uses: Swatinem/rust-cache@v2
      - run: cargo fmt --all --check
      - run: cargo clippy --all-targets --all-features --locked -- -D warnings
      - uses: taiki-e/install-action@v2
        with:
          tool: cargo-nextest
      - run: cargo nextest run --all-features --locked
      - run: cargo test --doc --all-features --locked

  deny:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: EmbarkStudios/cargo-deny-action@v2

  msrv:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: dtolnay/rust-toolchain@1.85.0
      - uses: Swatinem/rust-cache@v2
      - run: cargo check --locked
```

工作流程注意事項：

- `--locked` 令 Cargo 在 `Cargo.lock` 過時時直接失敗，而非靜悄悄地更新它。應用程式應提交 `Cargo.lock`。
- `permissions: contents: read` 令預設 token 保持唯讀。
- MSRV 工作檢查 crate 能否以你所承諾的最舊 Rust 版本建置，該版本在 `Cargo.toml` 中以 `rust-version = "1.85"` 宣告。它執行 `cargo check` 時不加 `--all-targets`，因為 dev-dependencies 往往比程式碼本身需要更新的編譯器。
- 請如上所示把 action 版本固定到主版本標籤，或在你的安全政策有此要求時固定到 commit SHA。
- 基本步驟全部通過後，再把 `cargo llvm-cov` 或定期執行的 `cargo audit` 加為獨立的工作。

## 常見陷阱 {#pitfalls}

| 陷阱 | 徵狀 | 修正 |
| --- | --- | --- |
| 邏輯只寫在 `main.rs` | 整合測試及基準測試無法匯入任何東西 | 把程式碼移到 `src/lib.rs`，讓 `main.rs` 保持精簡 |
| `#[should_panic]` 沒有 `expected` | 任何 panic 都會令測試通過，包括錯誤的 panic | 務必傳入 `expected = "..."` |
| 在非同步測試中真的睡眠 | 涉及逾時及重試的測試緩慢且不穩定 | 配合 `test-util` 功能使用 `#[tokio::test(start_paused = true)]` |
| 測試共用全域狀態（環境變數、檔案、連接埠） | 平行執行時測試隨機失敗 | 隔離狀態、使用暫存目錄，或採用 nextest 每個測試一個行程的模型 |
| 在 `tests/` 中使用置於 `cfg(test)` 之後的模擬物件 | 整合測試中找不到 `MockPriceList` | 在那裏改用假實作，或把模擬物件放在 Cargo feature 之後公開 |
| 只改用 nextest | 文件測試靜悄悄地停止執行 | 加入 `cargo test --doc` 作為獨立步驟 |
| CI 中忽略 Clippy 警告 | 警告不斷累積，直至沒有人再閱讀 | 在 CI 中使用 `cargo clippy ... -- -D warnings` |
| `[lints]` 中的 lint 群組與個別 lint 使用相同優先次序 | 觸發 Clippy 的 `lint_groups_priority` lint，或個別 lint 不生效 | 為群組設定 `priority = -1` |
| 未經審閱的快照 | 快照測試通過，但並無斷言任何有用的東西 | 在 PR 中審閱每個 `cargo insta review` 差異 |
| 為縮小體積而加入 `panic = "abort"` | 一個 panic 的任務便令整個伺服器停擺 | 除非刻意採用崩潰後重啟，否則服務應保留展開機制 |
| 建置映像檔與執行映像檔的 glibc 不同 | 容器啟動時出現 "GLIBC version not found" | 讓 Debian 版本一致，或建置靜態 musl 二進位檔 |
| `scratch` 映像檔呼叫 HTTPS 端點 | 出現發行者不明的 TLS 錯誤 | 把 CA 憑證複製到映像檔中，或改用 distroless |
| 把覆蓋率百分比當作目標 | 沒有斷言的測試會令數字虛高 | 審閱測試檢查了甚麼，而不只是執行了甚麼 |

## 檢查清單

- [ ] 領域邏輯及 `router()` 位於 `src/lib.rs`；`main.rs` 只負責把各部分串連起來。
- [ ] 每個含有邏輯的模組都有一個涵蓋邊界情況及錯誤路徑的 `#[cfg(test)] mod tests`。
- [ ] HTTP 路由有使用 `oneshot` 的整合測試，包括以假 repository 測試失敗路徑。
- [ ] 公開函式有作為文件測試執行的文件範例。
- [ ] 依賴時間的非同步程式碼以暫停的時鐘進行測試。
- [ ] 「分拆金額永不遺失一仙」之類的不變量有屬性測試，並已提交 `proptest-regressions/`。
- [ ] `Cargo.toml` 中的 `[lints]` 設定 Clippy 政策，而 CI 以 `-D warnings` 執行 Clippy。
- [ ] CI 會執行 `cargo fmt --all --check`。
- [ ] `cargo deny check`（或 `cargo audit`）在 CI 中執行，並定期執行。
- [ ] 若測試經由 nextest 執行，CI 會執行 `cargo test --doc`。
- [ ] 已宣告 `rust-version`，並有 MSRV 工作檢查它。
- [ ] release profile 設定經過量度，而非照抄。
- [ ] 容器映像檔採用多階段建置、以非 root 使用者執行，並只包含二進位檔及其執行時所需的東西。
- [ ] 解析不受信任輸入的解析器有模糊測試目標；含有 `unsafe` 的 crate 以 Miri 檢查。

## 參考資料

- [The Rust Programming Language 第 11 章：編寫自動化測試](https://doc.rust-lang.org/book/ch11-00-testing.html)
- [rustdoc 手冊：文件測試](https://doc.rust-lang.org/rustdoc/write-documentation/documentation-tests.html)
- [Cargo 手冊：cargo test](https://doc.rust-lang.org/cargo/commands/cargo-test.html)
- [Cargo 手冊：Profiles](https://doc.rust-lang.org/cargo/reference/profiles.html)
- [Cargo 手冊：清單格式的 lints 章節](https://doc.rust-lang.org/cargo/reference/manifest.html#the-lints-section)
- [Cargo 手冊：rust-version 欄位](https://doc.rust-lang.org/cargo/reference/rust-version.html)
- [Clippy 文件](https://doc.rust-lang.org/clippy/)
- [Clippy 儲存庫及 lint 群組](https://github.com/rust-lang/rust-clippy)
- [rustfmt 儲存庫](https://github.com/rust-lang/rustfmt)
- [rust-analyzer 手冊](https://rust-analyzer.github.io/)
- [Miri 儲存庫](https://github.com/rust-lang/miri)
- [rustc 手冊：平台支援](https://doc.rust-lang.org/rustc/platform-support.html)
- [Tokio 文件：`tokio::test` 屬性](https://docs.rs/tokio/latest/tokio/attr.test.html)
- [Tokio 文件：`tokio::time::pause`](https://docs.rs/tokio/latest/tokio/time/fn.pause.html)
- [cargo-nextest 文件](https://nexte.st/)
- [mockall 文件](https://docs.rs/mockall/latest/mockall/)
- [proptest 手冊](https://proptest-rs.github.io/proptest/intro.html)
- [insta 文件](https://insta.rs/docs/)
- [criterion 文件](https://docs.rs/criterion/latest/criterion/)
- [divan 儲存庫](https://github.com/nvzqz/divan)
- [Rust Fuzz Book：cargo-fuzz](https://rust-fuzz.github.io/book/cargo-fuzz.html)
- [cargo-llvm-cov 儲存庫](https://github.com/taiki-e/cargo-llvm-cov)
- [cargo-deny 手冊](https://embarkstudios.github.io/cargo-deny/)
- [RustSec 安全公告資料庫及 cargo-audit](https://rustsec.org/)
- [cargo-machete 儲存庫](https://github.com/bnjbvr/cargo-machete)
- [cargo-udeps 儲存庫](https://github.com/est31/cargo-udeps)
- [cargo-semver-checks 儲存庫](https://github.com/obi1kenobi/cargo-semver-checks)
- [cross 儲存庫](https://github.com/cross-rs/cross)
- [cargo-zigbuild 儲存庫](https://github.com/rust-cross/cargo-zigbuild)
- [Docker 官方映像檔：rust](https://hub.docker.com/_/rust)
- [Distroless 容器映像檔](https://github.com/GoogleContainerTools/distroless)
- [dtolnay/rust-toolchain action](https://github.com/dtolnay/rust-toolchain)
- [Swatinem/rust-cache action](https://github.com/Swatinem/rust-cache)
- [EmbarkStudios/cargo-deny-action](https://github.com/EmbarkStudios/cargo-deny-action)
