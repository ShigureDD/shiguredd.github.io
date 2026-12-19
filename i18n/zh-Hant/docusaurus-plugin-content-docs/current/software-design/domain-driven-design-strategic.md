---
sidebar_position: 2
description: 為 .NET 團隊而寫的策略性領域驅動設計，涵蓋通用語言、子領域、限界上下文、上下文映射、EventStorming 及模組化單體的結構，並以一個網上訂購業務作為例子。
author: ShigureDD
tags:
  - Software Design
  - .NET
  - Domain-Driven Design
  - Architecture
keywords:
  - domain-driven design
  - strategic design
  - ubiquitous language
  - bounded context
  - context map
  - anticorruption layer
  - event storming
  - modular monolith
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# Domain-Driven Design（領域驅動設計）：策略性設計

我見過大部分失敗的「DDD 項目」，都是敗在策略層面，而不是戰術層面。團隊在一個巨大的模型裏寫出完美的
Aggregate（聚合）和 Value Object（值物件），但這個模型對不同的人代表不同的東西。策略性設計負責決定**邊界在哪裏**，
以及**各部分之間如何溝通**。做對了，每個邊界內的程式碼就可以保持簡單。

本頁使用一個貫穿整個 Software Design 系列的例子：一個網上訂購業務，包含訂單、訂單項目、金額、客戶、
一個「下單」用例、一個 `OrderPlaced` 事件，以及折扣和信貸上限規則。戰術模式（Entity（實體）、值物件、聚合、
Repository（儲存庫））放在 [Domain-Driven Design：C# 中的戰術模式](/docs/software-design/domain-driven-design-tactical)，
而讓模型逐步成長的測試先行工作流程則放在
[Test-Driven Development](/docs/software-design/test-driven-development)。

## DDD 是甚麼

Domain-Driven Design 源自 Eric Evans 的著作 *Domain-Driven Design: Tackling Complexity in the
Heart of Software*（Addison-Wesley，2003 年 8 月出版）。Martin Fowler 的簡短定義：

> Domain-Driven Design 是一種軟件開發方法，它把開發的重心放在編寫一個領域模型上，而這個模型對該領域的
> 流程和規則有豐富的理解。
> （Martin Fowler，*DomainDrivenDesign* bliki）

DDD 分為兩半：

| 部分 | 回答的問題 | 主要工具 |
| --- | --- | --- |
| 策略性設計（本頁） | 有哪些模型？它們的邊界在哪裏？它們如何整合？ | 通用語言、子領域、限界上下文、上下文映射 |
| 戰術性設計 | 如何在一個邊界內寫出豐富的模型？ | 實體、值物件、聚合、領域事件、儲存庫 |

DDD 針對的問題是**業務規則的複雜性**，而不是技術上的複雜性。如果系統最困難的部分是吞吐量、延遲或者
一個棘手的整合協定，DDD 在那部分幫不上甚麼忙。

## 何時使用，何時不用

| 在以下情況使用策略性 DDD | 在以下情況跳過（或只輕度使用） |
| --- | --- |
| 業務規則複雜而且經常改變（定價、資格審核、排程、索償） | 應用程式主要是 CRUD：表單輸入、資料列輸出，邏輯很少 |
| 幾個團隊共同開發一個產品，經常互相踩到對方 | 一個小團隊擁有一個小型應用程式 |
| 同一個詞在不同部門有不同意思 | 領域很通用（網誌、待辦清單、管理畫面） |
| 你正在拆分一個單體，需要知道在哪裏下刀 | 你在做一個用完即棄的原型或 spike |
| 有領域專家可以傾談 | 業務方沒有人願意花時間和團隊交流 |

即使是簡單的應用程式，有兩個概念幾乎不用成本而且必定有回報：**在程式碼中使用業務的用語**
（通用語言），以及為你要整合的系統**畫一幅粗略的上下文映射**。

## Ubiquitous Language（通用語言）

> Ubiquitous Language 是 Eric Evans 在 Domain Driven Design 中使用的術語，指在開發人員與使用者之間
> 建立一套共同而嚴謹的語言的做法。
> （Martin Fowler，*UbiquitousLanguage* bliki）

這套語言由開發人員和領域專家共用，並且存在於**一個 Bounded Context（限界上下文）之內**。在 repo 裏保留
一份簡短的詞彙表（例如放在模組旁邊的 `docs/glossary.md`），每當一次討論改變了某個詞的意思，就更新它。

Ordering 上下文的詞彙表：

| 術語 | 在 Ordering 中的意思 | 不等同於 |
| --- | --- | --- |
| Order（訂單） | 客戶購買一件或多件產品的請求，有生命週期（Draft、Placed、Cancelled） | 購物車（沒有承諾，可以被放棄） |
| Order line（訂單項目） | 訂單上的一件產品，連同數量及加入時的單價 | 目錄中的產品（其價格之後可能改變） |
| Place an order（下單） | 客戶作出承諾的一刻；價格和折扣被凍結 | 「Submit」、「save」或「checkout」（介面用語，不是業務用語） |
| Subtotal（小計） | 折扣前所有項目金額的總和 | Total（折扣後的總額） |
| Discount（折扣） | 套用於訂單的價格減免，來自折扣碼或顧客等級規則 | Pricing 上下文中的目錄價格調整 |
| Credit limit（信貸上限） | 商業客戶可以拖欠的最高未付金額 | 支付服務供應商那邊的信用卡上限 |
| Order placed（訂單已下） | 訂單下單時引發的領域事件 | 「Order created」（草稿較早已被建立） |

它在程式碼中的樣子：

```csharp
// Before: technical words, the business rule is hidden in arithmetic and magic numbers.
order.Status = 2;
order.Total = order.Items.Sum(i => i.Price * i.Qty) * 0.9m;
_orderRepository.Update(order);

// After: the code reads like the glossary. (Simplified sketch: the tactical page reaches
// Order.Place through OrderPlacementService.)
order.ApplyDiscount(discountCode);
order.Place(placedAt: clock.GetUtcNow()); // the handler reads the clock; the domain does not
await orders.SaveChangesAsync(ct);
```

讓語言保持誠實的經驗法則：

- 類別、方法和事件的名稱都來自詞彙表：`Order.Place()`、`OrderPlaced`、
  `CreditLimitExceeded`。避免在領域名稱中使用 `Manager`、`Helper`、`Processor` 和 `Data`。
- 如果領域專家看不懂 pull request 中的某個名稱，就把它改名，或者把它加進
  詞彙表。
- 當兩個人爭論某個詞的意思時，你可能已經找到一條上下文邊界（見下文）。
- 測試也使用這套語言：`Placing_an_order_over_the_credit_limit_is_rejected` 遠勝
  `Test_Validate_3`。

## Subdomain（子領域）：核心、支援、通用

**領域**是你所工作的業務範疇。它會拆分成多個**子領域**。這個概念源自
Eric Evans 的 *Domain-Driven Design*（2003），書中的提煉（distillation）章節把 Core Domain
與 Generic Subdomain 區分開來；Vaughn Vernon 的 *Implementing Domain-Driven Design*（2013）
則令本頁所用的核心、支援、通用三分法更為普及。三類子領域對業務的重要程度各有不同：

| 類型 | 是甚麼 | 應在哪裏投放精力 |
| --- | --- | --- |
| Core（核心） | 令這門生意有別於競爭對手的東西；軟件存在的理由 | 你最好的人手、豐富的模型、DDD 戰術模式、TDD |
| Supporting（支援） | 必需而且針對該業務，但不是差異化因素 | 簡單地建構，或者外判；交易腳本（transaction script）通常已足夠 |
| Generic（通用） | 每門生意都有、已被解決的問題 | 購買或使用現成產品或服務；不要自己建構 |

以這個網上訂購業務為例：

| 子領域 | 類型 | 原因 | 自建或購買 |
| --- | --- | --- | --- |
| Ordering（訂單生命週期、下單、商業客戶的信貸上限） | 核心 | B2B 信貸條款和下單流程，正是客戶選擇這間店的原因 | 自建，使用豐富的領域模型 |
| Pricing 與推廣（折扣、價格規則） | 核心 | 推廣是這門生意的主要競爭手段 | 自建 |
| Catalog（產品描述、分類、圖片） | 支援 | 必需，但任何合理的目錄都可以 | 簡單地建構，或使用 headless CMS |
| Shipping（包裹、速遞公司、追蹤） | 支援 | 有業務專屬規則，但困難的工作由速遞公司負責 | 在速遞公司 API 之上建構一層薄層 |
| Payments（信用卡扣款、退款） | 通用 | 受監管、已被解決的問題 | 購買：一個支付服務供應商，放在防腐層之後 |
| Identity（登入、MFA、帳戶） | 通用 | 對保安至關重要、已被解決的問題 | 購買：一個託管的 OpenID Connect 身份提供者 |
| Notifications（電郵、SMS） | 通用 | 大路貨 | 購買：一個電郵或 SMS 服務 |

這個分類只屬於**這門**生意。對一間支付公司而言，支付就會是核心。
當策略改變時要重新檢視它；Core Domain Charts（見下文）是做這件事的好方法。

## Bounded Context（限界上下文）

> Bounded Context 是 Domain-Driven Design 的核心模式。它是 DDD 策略性設計部分的重點，
> 而這部分全是關於如何處理大型模型和大型團隊。
> （Martin Fowler，*BoundedContext* bliki）

**限界上下文**是一條邊界，在其內一個模型和一套通用語言被一致地應用。在邊界之內，「Order」只有
一個意思。在邊界之外，同一個詞可以代表別的東西，這完全沒有問題。

子領域屬於**問題空間**（業務如何組織）。限界上下文屬於**解決方案空間**（你如何組織軟件）。
理想情況下一個上下文覆蓋一個子領域，但舊系統和購買回來的產品很少能完美對齊。

### 同一個詞，不同的模型

「Product」在四個上下文中：

| 上下文 | 「Product」在那裏的意思 | 它關心的資料 |
| --- | --- | --- |
| Catalog | 我們描述和展示的東西 | 名稱、描述、圖片、分類、SEO 文字 |
| Pricing | 有價格和規則的東西 | 標價、貨幣、價格規則、生效日期 |
| Ordering | 訂單項目上的一個快照 | SKU、名稱及**下單當時**的單價 |
| Shipping | 包裹中的實體物品 | 重量、尺寸、危險品標記 |

用一個包含所有這些欄位的 `Product` 類別，就是經典的「一個模型統治一切」錯誤：
每個團隊都會改它，每次改動都會弄壞某人的東西，也沒有人說得出怎樣才算一件有效的產品。
每個上下文各自一個模型看似重複，但它們其實是恰巧共用一個名稱的不同概念。

「Customer」也是同樣的情況。在 Ordering 中，客戶有信貸上限；在 Shipping 中，這個概念是
一個有地址的收件人；在 Identity 中，它是一個附有憑證的帳戶：

```csharp
// Ordering context: a customer who places orders and may buy on credit.
namespace Ordering.Domain.Customers;

public sealed class Customer
{
    public CustomerId Id { get; private set; }
    public Money CreditLimit { get; private set; }
    public bool IsOnCreditHold { get; private set; }
    // ...behaviour such as PlaceOnHold(), RaiseCreditLimit(...)
}
```

```csharp
// Shipping context: the same person, modelled as someone who receives parcels.
namespace Shipping.Domain;

public sealed record Recipient(string Name, Address DeliveryAddress, string? Phone);
```

這些上下文只共用一個識別碼（客戶 ID），其他甚麼都不共用。

### 上下文、模組與微服務

限界上下文是一條**模型邊界**，不是一個部署單位。你可以這樣實作它：

| 選項 | 適合 | 成本 |
| --- | --- | --- |
| modular monolith（模組化單體）中的一個模組（一個可部署單位，獨立的專案和 schema） | 大部分剛起步的團隊；邊界仍在變動 | 需要紀律（和測試）防止模組之間互相伸手進對方內部 |
| 一個獨立部署的服務 | 你真正需要的獨立擴展、發布節奏或團隊自主 | 網絡呼叫、分散式資料、最終一致性、更多營運工作 |

我的預設做法是**先用模組化單體**。最初幾個月找出的邊界往往是錯的，而在專案之間搬移程式碼，
遠比在服務和資料庫之間搬移便宜。一個擁有自己 schema、自己的 `DbContext` 和一個 contracts 專案的模組，
日後有需要時很容易抽出來。一個上下文可以變成一個服務；但把一個上下文拆到幾個共用資料表的服務中，
會讓你同時承受兩者的成本，卻得不到任何一方的好處。

## 上下文映射

**Context Map（上下文映射）**展示各個限界上下文，以及每對上下文之間的關係。這種
關係既關乎程式碼，也同樣關乎**團隊和權力**：誰是上游（他們的改動會影響你），
誰是下游（你依賴他們）。

| 模式 | 關係 | 使用時機 | 在訂購業務中的例子 |
| --- | --- | --- | --- |
| Partnership（合作關係） | 兩個團隊共同成敗，並一起規劃 | 兩個一起改變的核心上下文 | Pricing 與 Ordering |
| Shared Kernel（共享核心） | 模型中一小部分被共用並共同擁有；改動需要雙方同意 | 一個細小、穩定、共用的概念；要保持非常細小 | 一個只含基礎型別的 `BuildingBlocks` 套件 |
| Customer-Supplier | 上游是供應方，下游是客戶方；客戶方的需要會納入供應方的規劃 | 同一機構內有良好合作關係的團隊 | Catalog（上游）向 Ordering 提供產品資料 |
| Conformist（跟隨者） | 下游原封不動地採用上游的模型 | 你沒有影響力，而上游模型已經夠用 | Ordering 原封不動地使用身份提供者的使用者 ID 和 claims |
| Anticorruption Layer（防腐層，ACL） | 下游把上游模型翻譯成自己的模型 | 上游模型混亂、屬於舊系統或第三方，會污染你的模型 | Ordering 包裝支付服務供應商的 API |
| Open Host Service（開放主機服務，OHS） | 上游為所有使用方提供一個定義清晰的 API 或協定 | 使用方眾多；逐個做一次性整合無法擴展 | 支付服務供應商的公開 API；Ordering 的訂單狀態 API |
| Published Language（發布語言，PL） | 一種有正式說明的交換格式，通常與 OHS 一起使用 | 上下文或機構之間交換資料 | `OrderPlaced` 整合事件的 schema |
| Separate Ways（各行其道） | 完全不整合 | 整合的成本比重複更高 | 市場推廣通訊工具保留自己的訂閱者名單 |

這個例子業務的映射：

```mermaid
flowchart LR
    Catalog["Catalog（支援）"]
    Pricing["Pricing（核心）"]
    Ordering["Ordering（核心）"]
    Payments["支付服務供應商（通用，外部）"]
    Identity["身份提供者（通用，外部）"]
    Shipping["Shipping（支援）"]
    Notify["Notifications（通用）"]

    Pricing <-->|"Partnership"| Ordering
    Catalog -->|"Customer-Supplier"| Ordering
    Payments -->|"OHS；Ordering 使用 ACL"| Ordering
    Identity -->|"Conformist"| Ordering
    Ordering -->|"PL：OrderPlaced 事件"| Shipping
    Ordering -->|"PL：OrderPlaced 事件"| Notify
```

箭頭由上游指向下游。及早畫出你真實的映射，即使只是畫在白板上；
DDD Crew 的 [context mapping](https://github.com/ddd-crew/context-mapping) repo 有速查表和
範本。

### 以 C# 實作防腐層

支付服務供應商（「Contoso Pay」，一個虛構的 API）以最小貨幣單位回傳金額，使用自己的
狀態字串和自己的拒絕代碼。這些全都不應該滲入 Ordering。ACL 是 Ordering 基礎設施中的一個
adapter，它實作一個以 Ordering 的語言定義的 port。

port 位於 Ordering 的 Application 層：

```csharp
namespace Ordering.Application.Payments;

public interface IPaymentGateway
{
    Task<PaymentAuthorization> AuthorizeAsync(OrderId orderId, Money amount, CancellationToken ct);
}

public enum DeclineReason { InsufficientFunds, CardExpired, SuspectedFraud, Other }

public sealed record PaymentAuthorization(bool IsAuthorized, string? PaymentReference, DeclineReason? Reason)
{
    public static PaymentAuthorization Authorized(string reference) => new(true, reference, null);
    public static PaymentAuthorization Declined(DeclineReason reason) => new(false, null, reason);
}
```

adapter 位於 Infrastructure 層（示意用）：

```csharp
namespace Ordering.Infrastructure.Payments;

// The provider's model. These types never leave this folder.
internal sealed record ContosoChargeRequest(string MerchantRef, long AmountMinor, string Ccy);
internal sealed record ContosoChargeResponse(string ChargeId, string State, string? DeclineCode);

internal sealed class ContosoPayGateway(HttpClient http) : IPaymentGateway
{
    public async Task<PaymentAuthorization> AuthorizeAsync(OrderId orderId, Money amount, CancellationToken ct)
    {
        // Translate our language into theirs.
        var request = new ContosoChargeRequest(
            MerchantRef: orderId.Value.ToString(),
            AmountMinor: (long)(amount.Amount * 100), // simplified: assumes 2 decimal places
            Ccy: amount.Currency);

        using var response = await http.PostAsJsonAsync("v2/charges", request, ct);
        response.EnsureSuccessStatusCode();
        var charge = await response.Content.ReadFromJsonAsync<ContosoChargeResponse>(ct)
                     ?? throw new InvalidOperationException("Empty response from payment provider.");

        // Translate their language back into ours.
        return charge.State switch
        {
            "SUCCEEDED" => PaymentAuthorization.Authorized(charge.ChargeId),
            "DECLINED" => PaymentAuthorization.Declined(MapDecline(charge.DeclineCode)),
            _ => throw new InvalidOperationException($"Unexpected charge state '{charge.State}'.")
        };
    }

    private static DeclineReason MapDecline(string? code) => code switch
    {
        "insufficient_funds" => DeclineReason.InsufficientFunds,
        "expired_card" => DeclineReason.CardExpired,
        "fraud_suspected" => DeclineReason.SuspectedFraud,
        _ => DeclineReason.Other
    };
}
```

用一個 typed `HttpClient` 註冊它（`services.AddHttpClient<IPaymentGateway, ContosoPayGateway>(...)`），
並在那裏加入彈性處理。當你更換供應商時，只有這個資料夾需要改動。Microsoft 的
[Anti-corruption Layer pattern](https://learn.microsoft.com/en-us/azure/architecture/patterns/anti-corruption-layer)
頁面在系統層面講述同一個概念，包括把 ACL 作為獨立服務運行。

## 發掘模型

你不會靠盯着資料庫 schema 找到限界上下文。你要透過與領域專家傾談來找出它們，
最好是在協作式工作坊中進行。

### EventStorming

EventStorming 由 Alberto Brandolini 創立。一群人把 **Domain Event（領域事件）**（橙色便利貼，
以過去式書寫，例如「Order placed」）按時間順序貼在一面長牆上，然後加上
命令、參與者、政策、外部系統和熱點（未解決的問題和衝突）。它通常
分三個層次進行：

| 層次 | 參與者 | 產出 |
| --- | --- | --- |
| Big Picture | 來自整個業務的許多人，加上開發人員 | 整體流程、痛點、候選的上下文邊界 |
| Process Modelling | 圍繞一個流程的較小組別 | 該流程的命令、政策、讀取模型和參與者 |
| Software Design | 開發人員和領域專家 | 聚合及其規則，可以直接寫成程式碼 |

「下單」在流程層次的一個切面：

```mermaid
flowchart LR
    A["客戶（參與者）"] --> C1["下單（命令）"]
    C1 --> AG["Order（聚合）"]
    AG --> E1["訂單已下（事件）"]
    E1 --> P1["政策：訂單下單後，授權付款"]
    P1 --> C2["授權付款（命令）"]
    C2 --> X["支付服務供應商（外部系統）"]
    X --> E2["付款已授權（事件）"]
    E2 --> P2["政策：付款授權後，建立貨運"]
```

當牆上的語言沿途改變時（「order」變成「shipment」，「customer」變成
「recipient」），你就得到一條上下文邊界的強烈提示。

### 其他工具

- **Domain Storytelling**（Stefan Hofer 與 Henning Schwentner）：領域專家講述一個具體的故事
  （「客戶加入兩件貨品，職員檢查信貸上限……」），由主持人用一套由參與者、工作物件和活動組成的
  簡單圖像語言把它畫出來。適合一次處理一個流程，也適合覺得滿牆便利貼令人卻步的人。
- **Bounded Context Canvas**（DDD Crew）：每個上下文一張畫布，記錄其目的、策略
  分類、領域角色、入站和出站溝通、通用語言術語、
  業務決策、假設和未解決的問題。我會為每個模組填一張，並以 markdown 形式保存在
  repo 中。
- **Core Domain Charts**（DDD Crew）：按業務差異化程度對比模型
  複雜度，把每個子領域標示出來。它能開啟一場正確的討論：應在哪裏投資（核心），應購買甚麼
  （通用），而且它會隨時間改變。
- **DDD Starter Modelling Process**（DDD Crew）：一條逐步的路徑，從理解業務開始，
  經過發掘、分解、策略和連接，直到寫程式碼；如果你想要一份最初幾星期的
  做法食譜，可以參考它。

## 團隊與架構

### Conway's Law（康威定律）

> 任何設計系統（廣義定義）的機構，所產生的設計，其結構都會是
> 該機構溝通結構的複製品。
> （Melvin Conway，"How Do Committees Invent?"，Datamation，1968 年 4 月）

實際的後果：

- 讓**一個團隊對應一個或多個限界上下文**，絕不要讓一個上下文對應多個團隊。兩個團隊
  編輯同一個模型，最終無論如何都會產生兩個模型，只是沒有邊界而已。
- 如果上下文映射和組織架構圖不一致，其中一方終會勝出。應刻意改變邊界或
  團隊結構，而不是任由程式碼庫漂移。
- 映射上的上游和下游關係，就是團隊之間的關係。Customer-Supplier
  關係只有在供應方團隊真的為客戶方團隊的需要作規劃時才行得通。

### 以整合事件整合上下文

在一個上下文之內，一次改動使用一個交易。**在上下文之間**，應優先使用非同步的
Integration Event（整合事件），而不是同步呼叫，這樣即使 Shipping 停機，也不會阻止客戶
下單。

事件是一份**已發布的契約**：只用基本型別，不用領域型別，並像 API 一樣進行版本管理。
它位於 Ordering 的 contracts 專案中，這是其他模組唯一可以引用的 Ordering 專案：

```csharp
namespace Ordering.Contracts;

public sealed record OrderPlacedIntegrationEvent(
    Guid MessageId,
    Guid OrderId,
    Guid CustomerId,
    decimal TotalAmount,
    string Currency,
    IReadOnlyList<OrderPlacedLine> Lines,
    DateTimeOffset OccurredAt);

public sealed record OrderPlacedLine(string Sku, int Quantity);
```

為了避免「訂單儲存了但訊息遺失」（或相反）的錯誤，應使用 **transactional
outbox**：在儲存訂單的同一個資料庫交易中，把事件寫入一個 outbox 資料表，然後由一個
背景 relay 把它發布出去。

```mermaid
sequenceDiagram
    participant H as PlaceOrder handler
    participant DB as Ordering database
    participant R as Outbox relay
    participant B as Message broker
    participant S as Shipping module
    H->>DB: 在同一個交易中儲存訂單和 outbox 記錄
    R->>DB: 讀取未發送的 outbox 記錄
    R->>B: 發布 OrderPlacedIntegrationEvent
    R->>DB: 把記錄標示為已發送
    B->>S: 至少傳遞一次
    S->>S: 如 MessageId 已處理過則略過
```

relay 可能發布多於一次，所以使用方必須是**冪等**的（儲存已處理的
`MessageId` 值）。在模組化單體中，「broker」可以先用程序內的 channel 或
outbox 資料表本身，到某個模組被抽出時才換成真正的 broker。outbox 在 EF Core 方面的
實作放在[戰術模式頁面](/docs/software-design/domain-driven-design-tactical#the-transactional-outbox)。

### 模組化單體的 .NET 解決方案結構

```text
src/
  Shop.Host/                         ASP.NET Core host: composition root, no business logic
  BuildingBlocks/
    BuildingBlocks.Domain/           Entity and AggregateRoot base types, IDomainEvent (small, stable)
  Modules/
    Ordering/
      Ordering.Domain/               Aggregates, value objects, domain events; no EF Core reference
      Ordering.Application/          Use cases (command handlers), ports such as IPaymentGateway
      Ordering.Infrastructure/       OrderingDbContext (schema "ordering"), outbox, ACL adapters
      Ordering.Contracts/            Integration events and public DTOs other modules may use
    Pricing/
      ...same four projects
    Shipping/
      ...same four projects
tests/
  Ordering.Domain.Tests/
  Ordering.Application.Tests/
  Architecture.Tests/
```

用 `dotnet` CLI 建立一個模組：

```bash
dotnet new sln -n Shop
dotnet new classlib -n Ordering.Domain -o src/Modules/Ordering/Ordering.Domain
dotnet new classlib -n Ordering.Application -o src/Modules/Ordering/Ordering.Application
dotnet new classlib -n Ordering.Infrastructure -o src/Modules/Ordering/Ordering.Infrastructure
dotnet new classlib -n Ordering.Contracts -o src/Modules/Ordering/Ordering.Contracts

dotnet add src/Modules/Ordering/Ordering.Application reference src/Modules/Ordering/Ordering.Domain
dotnet add src/Modules/Ordering/Ordering.Infrastructure reference src/Modules/Ordering/Ordering.Application
dotnet add src/Modules/Ordering/Ordering.Application reference src/Modules/Ordering/Ordering.Contracts

dotnet sln add src/Modules/Ordering/Ordering.Domain src/Modules/Ordering/Ordering.Application
dotnet sln add src/Modules/Ordering/Ordering.Infrastructure src/Modules/Ordering/Ordering.Contracts
```

引用規則：

| 專案 | 可以引用 | 不可以引用 |
| --- | --- | --- |
| `Ordering.Domain` | `BuildingBlocks.Domain` | EF Core、ASP.NET Core、任何其他模組 |
| `Ordering.Application` | `Ordering.Domain`、`Ordering.Contracts`、其他模組的 `*.Contracts` | 其他模組的 Domain、Application 或 Infrastructure |
| `Ordering.Infrastructure` | `Ordering.Application`、EF Core、HTTP 用戶端 | 其他模組的 Infrastructure 或資料庫 schema |
| `Shop.Host` | 每個模組的 Infrastructure（用作註冊） | 在端點中直接使用領域型別 |

每個模組擁有自己的 schema。沒有模組會查詢另一個模組的資料表；它會透過
contracts 查詢，或者對事件作出反應。

沒有測試的規則終會被打破，所以用一個普通的 xUnit 測試守住它們：

```csharp
namespace Architecture.Tests;

public class ModuleBoundaryTests
{
    [Theory]
    [InlineData("Ordering.Domain")]
    [InlineData("Ordering.Application")]
    [InlineData("Ordering.Infrastructure")]
    public void Shipping_only_depends_on_Ordering_contracts(string forbidden)
    {
        // Note: only assemblies whose types are actually used appear here.
        var references = typeof(Shipping.Application.AssemblyMarker).Assembly
            .GetReferencedAssemblies()
            .Select(a => a.Name);

        Assert.DoesNotContain(forbidden, references);
    }
}
```

`Shipping.Application.AssemblyMarker` 是一個空類別，存在的唯一目的就是用來找出該 assembly。

## 常見陷阱

| 陷阱 | 為何有害 | 應該怎樣做 |
| --- | --- | --- |
| 由聚合和儲存庫開始，跳過策略部分 | 為錯誤的邊界建立一個漂亮的模型 | 先映射子領域和上下文，即使只是粗略的 |
| 整間公司共用一個模型（一個 `Product`、一個 `Customer`） | 每次改動都弄壞某人的東西；沒有人擁有它 | 每個限界上下文一個模型；共用 ID，不共用類別 |
| 把每個子領域都當成核心 | DDD 的精力花在登入畫面和發送電郵上 | 為子領域分類；購買通用的，保持支援的簡單 |
| 從第一天起就讓限界上下文等於微服務 | 分散式單體，一個業務交易內出現網絡呼叫 | 先用模組化單體；有具體理由時才抽出 |
| 龐大的共享核心 | 它會長成你本來想避免的共用模型 | 共用程式碼只保留細小、穩定的基礎型別 |
| 透過讀取另一個上下文的資料表來整合 | 隱藏的耦合；schema 改動會弄壞其他團隊 | Contracts 專案、API 或整合事件 |
| 把領域事件當作整合事件發布 | 內部模型的改動會弄壞使用方 | 獨立、有版本管理、只用基本型別的整合事件 |
| 在資料庫交易之外發送訊息 | 遺失或虛假的事件 | Transactional outbox、冪等的使用方 |
| 詞彙表寫完一次就被遺忘 | 程式碼和討論漸行漸遠 | 在同一個 pull request 中連同程式碼一起更新詞彙表 |
| 沒有領域專家參與的工作坊 | 開發人員為自己的猜測建模 | 把實際做這些工作的人請進房間 |

## 檢查清單

- [ ] 已列出所有子領域，並分類為核心、支援或通用，且已作出自建或購買的決定。
- [ ] 每個限界上下文都有名稱、負責團隊和一段簡短的目的說明（Bounded Context Canvas 很適合）。
- [ ] 已有一幅上下文映射，顯示上游和下游，以及每段關係所用的模式。
- [ ] 每個上下文都有詞彙表，而類別、方法和事件名稱都與之相符。
- [ ] 第三方和舊系統的模型都放在防腐層之後。
- [ ] 每個模組擁有自己的 schema 和 `DbContext`；沒有跨模組存取資料表。
- [ ] 跨上下文溝通使用 contracts 或整合事件，而不是領域型別。
- [ ] 整合事件經過 outbox 發送，而使用方是冪等的。
- [ ] 架構測試強制執行專案引用規則。
- [ ] 當業務策略或團隊結構改變時，會重新檢視上下文映射和子領域圖表。

## 參考資料

- [Domain-Driven Design: Tackling Complexity in the Heart of Software, Eric Evans (InformIT)](https://www.informit.com/store/domain-driven-design-tackling-complexity-in-the-heart-9780321125217)
- [DDD Reference, Eric Evans (Domain Language)](https://www.domainlanguage.com/ddd/reference/)
- [Implementing Domain-Driven Design, Vaughn Vernon (InformIT)](https://www.informit.com/store/implementing-domain-driven-design-9780321834577)
- [Domain-Driven Design Distilled, Vaughn Vernon (InformIT)](https://www.informit.com/store/domain-driven-design-distilled-9780134434421)
- [DomainDrivenDesign (Martin Fowler)](https://martinfowler.com/bliki/DomainDrivenDesign.html)
- [BoundedContext (Martin Fowler)](https://martinfowler.com/bliki/BoundedContext.html)
- [UbiquitousLanguage (Martin Fowler)](https://martinfowler.com/bliki/UbiquitousLanguage.html)
- [Conway's Law (Mel Conway)](https://www.melconway.com/Home/Conways_Law.html)
- [Using domain analysis to model microservices (Azure Architecture Center)](https://learn.microsoft.com/en-us/azure/architecture/microservices/model/domain-analysis)
- [Anti-corruption Layer pattern (Azure Architecture Center)](https://learn.microsoft.com/en-us/azure/architecture/patterns/anti-corruption-layer)
- [Context Mapping (DDD Crew)](https://github.com/ddd-crew/context-mapping)
- [Bounded Context Canvas (DDD Crew)](https://github.com/ddd-crew/bounded-context-canvas)
- [Core Domain Charts (DDD Crew)](https://github.com/ddd-crew/core-domain-charts)
- [DDD Starter Modelling Process (DDD Crew)](https://github.com/ddd-crew/ddd-starter-modelling-process)
- [EventStorming (Alberto Brandolini)](https://www.eventstorming.com/)
- [Introducing EventStorming, Alberto Brandolini (Leanpub)](https://leanpub.com/introducing_eventstorming)
- [Domain Storytelling](https://domainstorytelling.org/)
- [Domain Storytelling, Stefan Hofer and Henning Schwentner (InformIT)](https://www.informit.com/store/domain-storytelling-a-collaborative-visual-and-agile-9780137458912)
- [Pattern: Transactional outbox (microservices.io)](https://microservices.io/patterns/data/transactional-outbox.html)
- [Command Query Responsibility Segregation（本網站）](/docs/dotNet/cqrs)
