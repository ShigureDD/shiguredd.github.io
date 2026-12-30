---
sidebar_position: 5
description: 以 C# 及 .NET 10 實際比較 Protobuf 與 JSON，涵蓋線上格式、實測大小與速度、schema 演進規則、欄位存在性、ProtoJSON 對應、gRPC JSON 轉碼，以及何時選用哪一種格式。
author: ShigureDD
tags:
  - Software Design
  - .NET
  - C#
  - Performance
  - Protobuf
keywords:
  - protobuf vs json
  - protocol buffers c#
  - google.protobuf
  - system.text.json source generation
  - protojson
  - grpc json transcoding
  - schema evolution
  - varint zigzag
  - field presence proto3
last_update:
  date: 2026/12/30 GMT+8
  author: ShigureDD
---

# Protobuf 與 JSON

JSON 是任何工具都能讀取的文字格式。Protocol Buffers（Protobuf）是精簡的二進位格式，需要 `.proto` schema 才能解碼。選擇其中一種，是在通用性與效率之間取捨。這亦是兩套不同相容性規則之間的取捨，而這部分比位元組數目更常令人出錯。

本頁以 .NET 10 上的一個小型 C# 實驗比較兩者。除非另有註明，以下所有數字及輸出均來自該實驗。

## 重點摘要

| 問題 | Protobuf | JSON |
| --- | --- | --- |
| 酬載 | 二進位，體積小 | 文字，人類可讀 |
| Schema | 必需（`.proto`） | 可選（OpenAPI、JSON Schema） |
| 瀏覽器支援 | 需要 gRPC-Web 加代理，或 JSON 轉碼 | 原生支援 |
| 除錯 | 需要 schema 及工具 | `curl` 加肉眼即可 |
| 重新命名欄位 | 二進位格式下安全 | 破壞相容性 |
| 更改欄位編號 | 破壞相容性 | 不適用 |
| 新增欄位，舊讀取端 | 忽略並保留 | System.Text.Json 預設忽略，ProtoJSON 預設拒絕 |
| 64 位元整數 | 精確 | 在 JavaScript 中超過 2^53 會失去精度 |
| 實驗中的大小（原始） | 384 位元組 | 1,204 位元組 |
| 實驗中的反序列化 | 907 ns | 5,660 ns |

兩端均由你掌控的服務間呼叫、高流量事件及網絡較慢的流動客戶端，適合使用 Protobuf。公開 API、瀏覽器客戶端、設定檔、日誌及任何需要人閱讀的內容，適合使用 JSON。如果兩者都需要，保留一份 `.proto` 合約，並透過 gRPC JSON 轉碼提供 JSON。

## 兩種格式是甚麼

**JSON** 是 RFC 8259 定義的文字格式，包含物件、陣列、字串、數字、布林值及 `null`。每則訊息都帶有欄位名稱。RFC 8259 規定，在非封閉生態系統的系統之間交換 JSON 時必須使用 UTF-8。

**Protobuf** 是一種與語言無關的結構化資料序列化方式。你在 `.proto` 檔案中描述訊息，再由程式碼產生器（`protoc`，或 .NET 中的 `Grpc.Tools`）為每種語言產生類別。線上只傳送欄位編號及值，從不傳送欄位名稱。Protobuf 概覽亦列出它不適合的情況：它不會壓縮訊息、不是自我描述的格式、不是任何組織的正式標準，而且不適合大於數 MB 的資料。

## 實驗

實驗是一個 .NET 10 主控台應用程式，使用 `Google.Protobuf` 3.37.1、`Grpc.Tools` 2.86.0 及 `BenchmarkDotNet` 0.15.8。JSON 使用具備原始碼產生功能的 System.Text.Json。合約是一張包含 20 行項目的訂單。

```protobuf
syntax = "proto3";

package shop.v1;

option csharp_namespace = "Shop.V1";

import "google/protobuf/timestamp.proto";

enum OrderStatus {
  ORDER_STATUS_UNSPECIFIED = 0;
  ORDER_STATUS_PENDING = 1;
  ORDER_STATUS_PAID = 2;
  ORDER_STATUS_SHIPPED = 3;
}

message OrderLine {
  string sku = 1;
  int32 quantity = 2;
  int64 unit_price_cents = 3;
}

message Order {
  int64 id = 1;
  string customer_id = 2;
  google.protobuf.Timestamp created_at = 3;
  OrderStatus status = 4;
  repeated OrderLine lines = 5;
  optional string note = 6;
}
```

專案檔把 `.proto` 檔案加入 `Protobuf` 項目群組。`Grpc.Tools` 在建置時把 C# 類別產生到 `obj`，因此你永遠不需要提交產生的程式碼。`GrpcServices="None"` 只產生訊息，不產生 gRPC 客戶端或伺服器 stub。

```xml
<ItemGroup>
  <PackageReference Include="Google.Protobuf" Version="3.37.1" />
  <PackageReference Include="Grpc.Tools" Version="2.86.0" PrivateAssets="All" />
</ItemGroup>

<ItemGroup>
  <Protobuf Include="Protos\*.proto" GrpcServices="None" />
</ItemGroup>
```

JSON 一方使用普通 record 及原始碼產生的 context。原始碼產生把反射工作移到編譯時進行。Microsoft 列出的好處是效能更佳、私有記憶體用量更低，以及支援修剪（trimming）。

```csharp
public record OrderLineDto(string Sku, int Quantity, long UnitPriceCents);

public record OrderDto(long Id, string CustomerId, DateTimeOffset CreatedAt, string Status, List<OrderLineDto> Lines, string? Note);

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase,
    DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull)]
[JsonSerializable(typeof(OrderDto))]
public partial class AppJsonContext : JsonSerializerContext;
```

兩邊的序列化及解析如下。

```csharp
// Protobuf
byte[] pb = order.ToByteArray();
Order fromPb = Order.Parser.ParseFrom(pb);

// System.Text.Json with source generation
byte[] json = JsonSerializer.SerializeToUtf8Bytes(dto, AppJsonContext.Default.OrderDto);
OrderDto? fromJson = JsonSerializer.Deserialize(json, AppJsonContext.Default.OrderDto);
```

## Protobuf 如何編碼訊息

線上的訊息是一連串記錄。每筆記錄以一個 tag 開始，tag 是以 `(field_number << 3) | wire_type` 計算出的 varint。線上類型共有六種。

| ID | 名稱 | 用途 |
| --- | --- | --- |
| 0 | `VARINT` | `int32`、`int64`、`uint32`、`uint64`、`sint32`、`sint64`、`bool`、`enum` |
| 1 | `I64` | `fixed64`、`sfixed64`、`double` |
| 2 | `LEN` | `string`、`bytes`、內嵌訊息、packed repeated 欄位 |
| 3 | `SGROUP` | Group 開始（已棄用） |
| 4 | `EGROUP` | Group 結束（已棄用） |
| 5 | `I32` | `fixed32`、`sfixed32`、`float` |

一個 varint 使用 1 至 10 個位元組，數值越小所用位元組越少。實驗印出單一欄位訊息 `message Test1 { int32 a = 1; }` 及一個 `sint32` 變體的位元組。

```text
Test1 a=150    : 089601
Test1 a=0      : '' (0 bytes)
Test1 a=-1     : 08ffffffffffffffffff01 (11 bytes)
Signed a=-1    : 0801 (2 bytes)
```

輸出顯示：

- `08` 是 tag。欄位 1、線上類型 0，得出 `(1 << 3) | 0 = 8`。`96 01` 是以 varint 表示的 150。
- 處於預設值的欄位完全不會寫出。空的 `Test1` 是 0 位元組。
- 負數 `int32` 的值一律佔 10 個位元組，因為它會被符號擴展至 64 位元。如果某欄位經常是負數，請使用 `sint32` 或 `sint64`。它們使用 ZigZag 編碼，因此 `-1` 會變成 `1`，只佔一個位元組。
- 欄位編號 1 至 15 的 tag 佔一個位元組，16 至 2047 佔兩個。把最常用的欄位分配到較小的編號。

在 proto3 中，repeated 純量數值欄位預設使用 packed 編碼，因此一串數字是一筆 `LEN` 記錄，而不是每個項目一筆記錄。

另外兩條線上規則對設計很重要：

- **最後一個為準。** 如果同一純量欄位出現兩次，解析器保留最後的值。內嵌訊息則會合併。
- **位元組不是標準形式。** 欄位順序沒有保證，預設序列化亦不是確定性的。最佳實踐頁面警告，不同二進位檔或建置之間不保證穩定。不要對序列化後的位元組計算雜湊，亦不要用它們作快取鍵。

## 大小

同一張 20 行訂單的三種編碼。ProtoJSON 是 Protobuf 訊息的官方 JSON 對應，由 `JsonFormatter.Default` 產生。

```text
format                     raw    gzip  brotli
Protobuf binary            384     192     162
System.Text.Json          1204     267     200
ProtoJSON                 1426     295     229
```

數字顯示：

- 原始大小方面，Protobuf 約為 System.Text.Json 的三分之一。差距主要來自欄位名稱及以文字表示的數字。
- 壓縮大幅收窄差距。使用 Brotli 時，差距只是 162 位元組對 200 位元組。如果你的流量已經經過 HTTP 壓縮，大小上的優勢比原始數字所示的小。
- ProtoJSON 比手寫的 DTO 更大。它把 `int64` 值寫成帶引號的字串，並完整寫出列舉名稱（`ORDER_STATUS_PAID`）。

Microsoft 的 gRPC 比較頁面說 gRPC 訊息「總是比」對應的 JSON 小。Protobuf JSON 指南則較謹慎，說二進位格式「除罕見情況外」都較小。主要由長字串組成的訊息得益不多，因為兩種格式都以 UTF-8 儲存字串。

## 速度

同一張訂單的 BenchmarkDotNet 結果。這是一部手提電腦（Intel Core Ultra X7 368H、Windows 11、.NET 10.0.14），3 次預熱及 10 次量度迭代。

| 方法 | 平均 | 配置 |
| --- | ---: | ---: |
| Serialize Protobuf | 636.2 ns | 472 B |
| Serialize JSON | 1,086.5 ns | 1,232 B |
| Deserialize Protobuf | 907.3 ns | 2,632 B |
| Deserialize JSON | 5,660.4 ns | 5,016 B |

數字顯示：

- Protobuf 的序列化約快 1.7 倍，反序列化約快 6 倍。
- JSON 反序列化做的工作最多。它要解析文字、配對屬性名稱、轉換數字及時間戳字串，而這裏還要透過 record 建構函式綁定。
- Protobuf 反序列化仍然會配置記憶體。它會建立一個 `Timestamp`、20 個 `OrderLine` 物件及其字串。
- 無論哪種格式，一張訂單都只需數微秒。對於同時要存取資料庫的請求，格式甚少影響大局。它對高流量串流、扇出（fan-out）及受 CPU 限制的閘道才重要。

把這些數字視為例子，而非定律。為了速度而轉換格式之前，先以你自己的酬載做基準測試。

## Schema 演進

這是兩種格式差異最大的地方，規則幾乎完全相反。

| 變更 | Protobuf 二進位 | ProtoJSON | 普通 JSON（System.Text.Json） |
| --- | --- | --- | --- |
| 重新命名欄位 | 安全，名稱不在線上傳送 | 破壞相容性 | 破壞相容性 |
| 更改欄位編號 | 破壞相容性 | 安全，但不建議 | 不適用 |
| 新增欄位，舊讀取端 | 保留為未知欄位 | 預設解析錯誤 | 忽略並丟棄 |
| 移除欄位 | 保留（reserve）其編號便安全 | 舊資料解析錯誤 | 忽略 |
| `int32` 改為 `int64` | 線上相容 | 相容 | 視乎讀取端 |
| `bool` 改為 `int32` | 線上相容 | 不相容 | 不相容 |

實驗測試經過舊讀取端的往返。一個帶有新 `price_cents` 欄位的 `ProductV2` 傳送到只認識 `ProductV1` 的服務。舊服務修改名稱後把訊息送回。

```text
Binary: V1 edited name, V2 sees name='Coffee mug' priceCents=1299
JSON:   V1 edited name, V2 sees name='Coffee mug' priceCents=0
JSON:   V1 re-serialized as {"sku":"SKU-1","name":"Coffee mug"}
```

使用 Protobuf 二進位時，舊程式碼保留未知欄位 3 並把它寫回，因此 `priceCents` 得以保存。使用普通 JSON DTO 時，System.Text.Json 忽略未知屬性，並在輸出時把它丟棄。價格無聲無息地變成 0。在 System.Text.Json 中，你可以用 `[JsonExtensionData]` 保留未知屬性，但必須記得加上。

保持 Protobuf 合約安全的規則：

- 永不重用欄位編號。重用編號可能損壞資料，或令資料洩漏到錯誤的欄位。
- 刪除欄位時，保留其編號及名稱。保留名稱可令 ProtoJSON 及文字格式解析繼續正常運作。
- 不要更改欄位的類型，即使線上格式容許。這很難安全地推出。
- 二進位格式下可以隨意新增列舉值。舊的二進位讀取端會以數字保留未知值。舊的 ProtoJSON 讀取端遇到新名稱會解析失敗，若使用 `WithIgnoreUnknownFields(true)` 則會讀成零值。每個列舉都要以名為 `..._UNSPECIFIED` 的零值開始。
- 欄位編號範圍是 1 至 536,870,911。19,000 至 19,999 保留給 Protobuf 實作使用。

```protobuf
message Product {
  reserved 4, 7 to 9;
  reserved "legacy_code";

  string sku = 1;
  string name = 2;
  int64 price_cents = 3;
}
```

## 欄位存在性與預設值

在 proto3 中，普通純量欄位具有隱含存在性（implicit presence）。如果它持有預設值（0、空字串、false），便不會寫出，讀取端無法分辨「設為 0」與「沒有傳送」。當這個分別重要時，加上 `optional`。Protobuf 團隊建議在 proto3 中使用 `optional`，除非你有不使用的理由，而自 protoc 3.15 起，proto3 的 `optional` 已不再需要實驗性旗標。

產生的 C# 類別會為 `optional` 欄位提供 `HasXxx` 屬性及 `ClearXxx()` 方法。實驗檢查 `optional string note = 6;`。

```text
HasNote=False Note=''
HasNote=True after setting empty string, size=2
HasNote=False after ClearNote, size=0
```

空字串現在會被傳送（2 位元組，即 tag 加長度 0），因為它是刻意設定的。訊息類型欄位如 `created_at` 一律具有存在性。在 C# 中要檢查它們是否為 `null`。

JSON 的習慣剛好相反。缺少屬性、`null` 及預設值在線上是三種不同的情況，而每個序列化器各自選擇預設行為。每個 API 決定一條規則並寫下來。

## ProtoJSON，官方 JSON 對應

Protobuf 定義了自己的 JSON 格式 ProtoJSON。在 C# 中使用 `Google.Protobuf` 的 `JsonFormatter` 及 `JsonParser`。實驗格式化一張 `id` 為 2^53 + 1 的訂單。

```text
ProtoJSON: { "id": "9007199254740993", "customerId": "c-42", "createdAt": "2026-12-30T07:00:00Z", "status": "ORDER_STATUS_PAID", "lines": [ { "sku": "SKU-1", "quantity": 2, "unitPriceCents": "1999" } ] }
ProtoJSON defaults: { "sku": "", "quantity": 0, "unitPriceCents": "0" }
Parsed snake_case name: id=9007199254740993 customerId=c-42
Unknown JSON field: Unknown field: coupon
Lenient parser id=1
```

這裏可見的對應規則：

| Protobuf | ProtoJSON |
| --- | --- |
| 欄位名稱 `customer_id` | `customerId`（lowerCamelCase）。解析器接受兩種名稱。`json_name` 可覆寫。 |
| `int64`、`uint64`、`fixed64` | 十進位字串，因此大數值保持完整精度。解析器接受數字或字串。 |
| `enum` | `.proto` 中所寫的值名稱。解析器亦接受數字。 |
| `bytes` | 帶填充的 Base64 |
| `Timestamp` | UTC 的 RFC 3339 字串，例如 `2026-12-30T07:00:00Z` |
| `Duration` | 例如 `"1.5s"` 的字串。這不是 RFC 3339 的時長格式。 |
| 包裝類型 | 被包裝的值，並容許 `null` |
| 預設值 | 沒有存在性的欄位會省略，除非你啟用 `WithFormatDefaultValues(true)` |
| 未知欄位 | 預設拒絕。`JsonParser.Settings.Default.WithIgnoreUnknownFields(true)` 會忽略它們。 |

帶引號的 `int64` 是刻意的設計。在 JavaScript 中，JSON 數字是 IEEE 754 雙精度浮點數，而 RFC 8259 只保證 -(2^53)+1 至 2^53-1 之間的整數能精確一致。Node 顯示同一個 id 以純數字表示時會發生甚麼事。

```js
const text = '{"id":9007199254740993}';
console.log(JSON.parse(text).id);
console.log(Number.MAX_SAFE_INTEGER);
```

```text
9007199254740992
9007199254740991
```

id 無聲無息地變了 1。任何以 64 位元整數傳送資料庫 id 或以最小貨幣單位表示金額的 JSON API，都應該把它們以字串傳送，或保持在 2^53 以下。

Protobuf JSON 指南直接指出代價。ProtoJSON「不如二進位線上格式高效，將來亦不會」，它不支援未知欄位，而且把名稱放進酬載，令重新命名變得困難。在邊界使用它，不要作為內部線上格式。

## 同時提供兩者：gRPC JSON 轉碼

ASP.NET Core 可以把同一個 gRPC 服務同時以 REST 風格的 JSON API 提供。加入 `Microsoft.AspNetCore.Grpc.JsonTranscoding` 套件，為每個方法加上 `google.api.http` 規則，然後呼叫 `AddJsonTranscoding()`。它需要 .NET 7 或以上。實驗在 .NET 10 上以 `Grpc.AspNetCore` 2.85.0 及轉碼套件 10.0.16 執行。

```xml
<PropertyGroup>
  <IncludeHttpRuleProtos>true</IncludeHttpRuleProtos>
</PropertyGroup>
```

```protobuf
import "google/api/annotations.proto";

service OrderService {
  rpc GetOrder (GetOrderRequest) returns (GetOrderReply) {
    option (google.api.http) = {
      get: "/v1/orders/{id}"
    };
  }
}
```

```csharp
builder.Services.AddGrpc().AddJsonTranscoding(o =>
{
    o.JsonSettings.WriteInt64sAsStrings = true;
});
```

`IncludeHttpRuleProtos` 在建置時提供 `google/api/annotations.proto` 及 `google/api/http.proto`。請求中的 `id` 欄位從路由綁定。

實驗呼叫 `GET /v1/orders/9007199254740993` 及 `GET /v1/orders/0`，先使用預設設定，再使用 `WriteInt64sAsStrings = true`。

```text
INT64_STRINGS=0 id=9007199254740993 -> {"id":9007199254740993,"customerId":"c-42","totalCents":4097}
INT64_STRINGS=0 id=0 -> {"id":0,"customerId":"","totalCents":0}
INT64_STRINGS=1 id=9007199254740993 -> {"id":"9007199254740993","customerId":"c-42","totalCents":"4097"}
INT64_STRINGS=1 id=0 -> {"id":"0","customerId":"","totalCents":"0"}
```

ASP.NET Core 的預設值在兩方面與 ProtoJSON 規格不同。`int64` 被寫成 JSON 數字，因為 `WriteInt64sAsStrings` 預設為 `false`。預設值會被寫出，因為 `IgnoreDefaultValues` 預設為 `false`。讀取第一個回應的 JavaScript 客戶端會得到錯誤的 id。任何帶有 64 位元 id 的公開 API 都應設定 `WriteInt64sAsStrings = true`。轉碼只支援一元（unary）及伺服器串流呼叫。伺服器串流以逐行分隔的 JSON 傳送。

## 需要留意的 .NET 類型

| .NET 類型 | Protobuf | 備註 |
| --- | --- | --- |
| `decimal` | 沒有原生類型 | 使用自訂訊息，例如 `DecimalValue { int64 units = 1; sfixed32 nanos = 2; }`。它保留 9 位小數，並非 `decimal` 的完整範圍。以最小貨幣單位用 `int64` 表示金額較簡單。 |
| `DateTime`、`DateTimeOffset` | `google.protobuf.Timestamp` | 只限 UTC。以 `Timestamp.FromDateTimeOffset` 及 `ToDateTimeOffset()` 轉換。`ToDateTime()` 一律傳回 `DateTimeKind.Utc`。 |
| `TimeSpan` | `google.protobuf.Duration` | `Duration.FromTimeSpan` 及 `ToTimeSpan()` |
| `int?`、`string?` | `optional` 或包裝類型如 `Int32Value` | 包裝類型在 C# 中對應可為 null 的類型 |
| `byte[]` | `bytes` | 產生為 `ByteString` |
| `List<T>`、`Dictionary<K,V>` | `repeated`、`map` | 產生為 `RepeatedField<T>` 及 `MapField<K,V>`，唯讀屬性，不容許 `null` 項目 |

產生的 string 及 bytes setter 遇到 `null` 會拋出 `ArgumentNullException`。把可為 null 的 DTO 值對應到 `optional` 欄位或包裝類型，而不是指派 `null`。

## 常見陷阱

| 陷阱 | 徵狀 | 修正 |
| --- | --- | --- |
| 重用已刪除的欄位編號 | 舊資料被解析到錯誤的欄位 | 以 `reserved` 保留每個已刪除的編號及名稱 |
| 在 JSON API 背後重新命名欄位 | 舊客戶端遺失該值或解析失敗 | 一旦提供 JSON，便把名稱視為合約的一部分 |
| 以 JSON 數字傳送 `int64` id | JavaScript 客戶端看到不同的 id | 以字串傳送。使用轉碼時，設定 `WriteInt64sAsStrings = true`。 |
| 舊服務改寫它未完全認識的 JSON | 新欄位無聲無息地被重設 | 服務之間使用二進位 Protobuf，或使用 `[JsonExtensionData]` |
| 對序列化後的 Protobuf 位元組計算雜湊 | 不同建置之間出現快取未命中或誤判變更 | 對資料的標準形式計算雜湊，而不是對位元組 |
| 以 proto3 純量表示「未設定」 | `0` 與「缺少」看起來一樣 | 使用 `optional` |
| 經常為負數的 `int32` | 每個值佔 10 位元組 | 使用 `sint32` 或 `sint64` |
| 訊息中放入大型二進位資料 | 記憶體暴增，2 GiB 硬性上限 | 以串流傳送，或把資料存放在別處並傳送參照 |
| 期望瀏覽器直接呼叫 gRPC | 做不到 | 使用 gRPC-Web 加代理，或 JSON 轉碼 |

## 決策清單

- [ ] 兩端是否都由你擁有的程式碼部署？如果不是，優先選用 JSON。
- [ ] 是否有瀏覽器或第三方呼叫該 API？如果有，提供 JSON。轉碼讓你只需保留一份 `.proto` 合約。
- [ ] 酬載是否夠大或流量是否夠高，令位元組及 CPU 反映在成本上？如果是，Protobuf 值得使用。量度時要開啟壓縮。
- [ ] 不同版本的服務是否會轉送訊息？如果會，二進位 Protobuf 會保留未知欄位，普通 JSON DTO 則會丟棄它們。
- [ ] 你是否向 JavaScript 傳送 64 位元整數？以字串傳送。
- [ ] 每個已刪除的 Protobuf 欄位是否都已按編號及名稱保留？
- [ ] 每個「未設定」有意義的 proto3 純量是否都使用 `optional`？

## 參考資料

- [Protocol Buffers overview](https://protobuf.dev/overview/)
- [Protocol Buffers encoding](https://protobuf.dev/programming-guides/encoding/)
- [Language guide (proto3)](https://protobuf.dev/programming-guides/proto3/)
- [ProtoJSON format](https://protobuf.dev/programming-guides/json/)
- [Application note: field presence](https://protobuf.dev/programming-guides/field_presence/)
- [Proto limits](https://protobuf.dev/programming-guides/proto-limits/)
- [Proto best practices (dos and don'ts)](https://protobuf.dev/best-practices/dos-donts/)
- [C# generated code guide](https://protobuf.dev/reference/csharp/csharp-generated/)
- [Compare gRPC services with HTTP APIs](https://learn.microsoft.com/en-us/aspnet/core/grpc/comparison)
- [gRPC services with C#](https://learn.microsoft.com/en-us/aspnet/core/grpc/basics)
- [Create Protobuf messages for .NET apps](https://learn.microsoft.com/en-us/aspnet/core/grpc/protobuf)
- [gRPC JSON transcoding in ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/grpc/json-transcoding)
- [Configure HTTP and JSON for gRPC JSON transcoding](https://learn.microsoft.com/en-us/aspnet/core/grpc/json-transcoding-binding)
- [Source generation in System.Text.Json](https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/source-generation)
- [RFC 8259: The JSON Data Interchange Format](https://www.rfc-editor.org/rfc/rfc8259)
- [BenchmarkDotNet](https://benchmarkdotnet.org/)
