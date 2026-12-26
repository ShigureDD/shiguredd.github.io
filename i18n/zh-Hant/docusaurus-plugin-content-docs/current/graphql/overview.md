---
sidebar_position: 1
description: GraphQL 是甚麼，schema、resolver、DataLoader、分頁和錯誤如何運作，如何安全地上線，並附上以 C#、Node.js、Python 和 Go 實測的伺服器。
author: ShigureDD
tags:
  - GraphQL
  - API
  - C#
  - Go
  - Python
keywords:
  - graphql overview
  - graphql vs rest
  - graphql dataloader n+1
  - graphql security
  - hot chocolate
  - graphql yoga
  - strawberry graphql
  - gqlgen
  - aws appsync
last_update:
  date: 2026/12/24 GMT+8
  author: ShigureDD
---

# GraphQL 概覽

GraphQL 是一種 API 查詢語言和執行模型。伺服器發佈一個強型別的 schema，用戶端送出一份文件，列明它要的欄位，伺服器就回傳形狀相同的 JSON。它解決了實際問題（過度取得資料、行動用戶端來回請求太多、多個團隊共用同一個 API），同時也帶來新問題（快取、查詢成本、N+1）。本頁兩方面都會講，下面每個伺服器、回應和錯誤都在本機實際執行過，所用版本列在伺服器一節末尾的表格。

## GraphQL 是甚麼

- **是規格，不是產品。** 規格定義型別系統、查詢語言、驗證規則，以及執行如何產生回應。Hot Chocolate、graphql-js、Strawberry 和 gqlgen 等伺服器實作這份規格。
- **一個端點，由用戶端選擇欄位。** 大部分 API 只提供一個 `/graphql`（或 `/query`）URL。回傳哪些欄位由用戶端決定，所以一個畫面可以在一次來回中取得所需的全部資料。
- **強型別。** 每個欄位都有型別，每個請求在執行你的程式碼之前都會先按 schema 驗證。打錯字會立即失敗，並附上清楚的錯誤訊息。
- **不是資料庫。** GraphQL 沒有儲存功能，也沒有針對你資料的查詢規劃器。每個欄位背後是一個 resolver 函式，它呼叫你現有的任何東西：SQL、DynamoDB、REST 服務、gRPC 或 Redis。

### 規格狀態（2026 年 12 月查核）

| 文件 | 最新版本 | 備註 |
| --- | --- | --- |
| GraphQL 規格 | **September 2026**（2026 年 11 月發佈） | 之前的版本是 September 2025 和 October 2021。 |
| GraphQL over HTTP | **September 2026**，首個正式版本 | 定義 `application/graphql-response+json` 媒體類型、POST（必須）和 GET（可選）以及狀態碼。 |
| Composite Schemas | 工作草案（Stage 0，初步階段） | 不屬於任何供應商的 federation 規格，尚未發佈。見 federation 一節。 |
| 增量傳遞（`@defer`、`@stream`） | RFC，未納入規格 | 部分伺服器和用戶端以實驗功能提供。 |

September 2025 版加入了 OneOf input object（`@oneOf`）、schema coordinate、operation 和 fragment 上的描述、參數和 input 欄位的棄用，以及完整 Unicode 支援。September 2026 版容許空的選取集（適用於只在用戶端存在的欄位），加入了 directive 定義上的 directive（因此 directive 本身也可以棄用），並驗證每個 `@oneOf` input object 確實可以被填入值。

GraphQL over HTTP 規格規定伺服器必須接受 POST、可以接受 GET，而經 GET 送來的 mutation 必須以 4xx 拒絕（建議用 405）。使用 `application/graphql-response+json` 媒體類型時，同時有 `data` 和 `errors` 的回應應使用狀態碼 294（GraphQL 專用的「部分成功」狀態碼，用戶端當作 200 處理）。對於請求錯誤，規格建議 JSON 主體或 GraphQL 文件無法解析時用 400，文件驗證失敗時用 422。使用舊式 `application/json` 媒體類型時，只要請求格式正確，不論有沒有錯誤，伺服器都回 200。因此實際得到的狀態碼取決於 `Accept` header 和伺服器；錯誤一節列出三個伺服器的實際結果。

## GraphQL vs REST vs gRPC

| | REST（經 HTTP 的 JSON） | GraphQL | gRPC |
| --- | --- | --- | --- |
| 合約 | OpenAPI，可選 | Schema，必須且可內省 | `.proto`，必須 |
| 端點形式 | 多個 URL，每個資源一個 | 通常一個 URL | 每個 RPC 一個方法 |
| 過度及不足取得 | 常見；回應形狀固定 | 用戶端挑選欄位；每個畫面一次來回 | 每個方法訊息固定 |
| HTTP 快取 | 開箱即用（GET、ETag、CDN） | POST 難以快取；需要 GET 加 persisted query | HTTP 層沒有 |
| 版本管理 | URL 或 header 版本 | 演進同一個 schema，棄用欄位 | 加欄位，欄位編號保持不變 |
| 錯誤 | HTTP 狀態碼 | 多數是 HTTP 200 加 `errors` 陣列，可能有部分資料 | 狀態碼加詳細資料 |
| 檔案上載 | 原生支援（multipart、presigned URL） | 不在規格內；用 multipart 擴充或 presigned URL | 串流傳送位元組 |
| 即時 | 自行做 webhook、SSE、WebSocket | 經 WebSocket 或 SSE 的 subscription | 雙向串流 |
| 瀏覽器支援 | 原生 | 原生（普通 HTTP） | 需要 gRPC-Web 或 Connect |
| 最適合 | 公開 API、簡單 CRUD、大量快取的讀取 | 多個資料需求不同的用戶端、聚合多個後端 | 服務之間、低延遲、串流 |

代價是真實的。用 GraphQL 會失去免費的 HTTP 快取、簡單的逐端點限流和逐 URL 監控，同時要處理查詢成本分析、N+1 控制，以及一個所有用戶端都依賴的 schema。如果你只有一個網頁用戶端和少量資源，REST 通常更省工夫。常見的分工是服務之間用 gRPC，自家網頁和行動應用程式用 GraphQL，公開或合作夥伴 API 用 REST。

## Schema 與 SDL

Schema 用 SDL（Schema Definition Language）撰寫，或由程式碼產生。這個 schema 展示了大部分構成元素。完整檔案（約 100 行，包括之後用到的 connection 和 payload 型別）已用 graphql-js 17.1.0 的 `buildSchema` 檢查過。

```graphql
"""
A book in the catalogue.
"""
type Book implements Node {
  id: ID!
  title: String!
  "Publication date as ISO-8601, for example 2026-12-24."
  published: Date
  format: Format!
  author: Author!
  tags: [String!]!
  isbn10: String @deprecated(reason: "Use isbn13.")
  isbn13: String
}

type Author implements Node {
  id: ID!
  name: String!
  books(first: Int = 10, after: String): BookConnection!
}

interface Node {
  id: ID!
}

enum Format {
  HARDCOVER
  PAPERBACK
  EBOOK
}

scalar Date

union SearchResult = Book | Author

"Exactly one field must be set."
input BookBy @oneOf {
  id: ID
  isbn13: String
}

type Query {
  node(id: ID!): Node
  book(by: BookBy!): Book
  books(first: Int, after: String): BookConnection!
  search(term: String!): [SearchResult!]!
}
```

| 構成元素 | 是甚麼 | 上例 |
| --- | --- | --- |
| 內建 scalar | `Int`（32 位元）、`Float`、`String`、`Boolean`、`ID`（序列化為字串） | `id: ID!` |
| 自訂 scalar | 由你在程式碼中定義格式和驗證的葉節點型別 | `scalar Date` |
| Object type | 一組欄位；每個欄位可接受參數 | `type Book` |
| Enum | 封閉的值集合 | `enum Format` |
| Input type | 有結構的參數；不能包含輸出型別 | `input BookBy` |
| Interface | 多個 object type 共用的欄位 | `interface Node` |
| Union | 幾個 object type 之一，不要求有共用欄位 | `union SearchResult` |
| Non-null 及 list | `!` 表示永不為 null；`[T]` 是 list | `tags: [String!]!` |
| 描述 | 定義前的字串；會出現在內省和 IDE 中 | `"""A book..."""` |
| `@deprecated` | 把欄位、參數、input 欄位或 enum 值標記為已棄用 | `isbn10` |
| `@oneOf` | 必須剛好設定一個欄位的 input object；自 September 2025 起納入規格 | `input BookBy` |

小心閱讀 list 的可空性：

| 型別 | List 本身可為 null | 項目可為 null |
| --- | --- | --- |
| `[Book]` | 可以 | 可以 |
| `[Book!]` | 可以 | 不可以 |
| `[Book]!` | 不可以 | 可以 |
| `[Book!]!` | 不可以 | 不可以 |

`@oneOf` 在驗證階段強制執行。兩個欄位都傳入時，graphql-js 17.1.0 實際回傳這個驗證訊息：

```text
Within OneOf Input Object type "BookBy", exactly one field must be specified, and the value for that field must be non-null.
```

### Schema-first 與 code-first

| 做法 | 運作方式 | 本頁用到的程式庫 |
| --- | --- | --- |
| Schema-first | 先寫 SDL，再實作對應的 resolver（通常由工具產生） | 使用 `typeDefs` 的 graphql-js 和 Yoga、gqlgen |
| Code-first | 寫類別或函式；程式庫產生 SDL | Hot Chocolate、Strawberry |

Schema-first 以合約為唯一可信來源，適合做 API 審查。Code-first 把型別和 resolver 放在一起，避免兩者不一致。無論哪種做法，都要把產生或手寫的 SDL 提交到版本控制，並在 pull request 中審查它的差異。

## 操作

用戶端送出一份包含一個或多個操作的文件：`query`（讀取）、`mutation`（寫入）和 `subscription`（事件串流）。經 HTTP 傳送時請求是 JSON。這個例子針對伺服器一節所用的簡單 Book/Author schema（其中 `book` 接受 `id: ID!`），而不是上面較大的 schema：

```json
{
  "query": "query TwoBooks($ok: ID!, $missing: ID!) { found: book(id: $ok) { title } missing: book(id: $missing) { title } }",
  "operationName": "TwoBooks",
  "variables": { "ok": "1", "missing": "99" }
}
```

### 變數、別名、fragment 與 directive

這個操作同樣針對伺服器一節所用的簡單 Book/Author schema 執行。

```graphql
query BookCard($withAuthor: Boolean!) {
  first: book(id: "3") { ...BookFields }
  second: book(id: "5") { ...BookFields }
}

fragment BookFields on Book {
  title
  author @include(if: $withAuthor) { name }
}
```

- **變數**（`$withAuthor`）令文件保持不變，因此可以快取、計算雜湊和列入允許清單。切勿把使用者輸入串接成查詢字串。
- **別名**（`first:`、`second:`）讓你以不同參數呼叫同一個欄位兩次。
- **Fragment**（`...BookFields`）重用一組選取。Relay 等用戶端框架以它為基礎。
- **Directive** `@include(if:)` 和 `@skip(if:)` 可開關部分選取。

graphql-js 17.1.0 的實際回應，先是 `withAuthor: false`，然後是 `true`：

```json
{"data":{"first":{"title":"Stories of Your Life and Others"},"second":{"title":"The Three-Body Problem"}}}
{"data":{"first":{"title":"Stories of Your Life and Others","author":{"name":"Ted Chiang"}},"second":{"title":"The Three-Body Problem","author":{"name":"Liu Cixin"}}}}
```

### 帶錯誤的回應

上面的 `TwoBooks` 請求要求第 1 本和第 99 本書。Resolver 對不存在的書拋出錯誤。Yoga 伺服器的實際回應：

```json
{
  "errors": [
    {
      "message": "Book 99 not found",
      "locations": [{ "line": 1, "column": 74 }],
      "path": ["missing"],
      "extensions": { "code": "NOT_FOUND" }
    }
  ],
  "data": { "found": { "title": "A Wizard of Earthsea" }, "missing": null }
}
```

- `data` 包含所有成功的部分。一個欄位失敗不會令整個請求失敗。
- `path` 指向失敗的欄位，使用的是回應中的鍵（別名 `missing`，而不是 `book`）。
- `locations` 指向查詢文件中的位置。
- `extensions` 是放錯誤代碼和中繼資料的自由區域。規格沒有定義代碼；揀一小組（`NOT_FOUND`、`FORBIDDEN`、`BAD_USER_INPUT`）並寫成文件。

### Mutation：input 與 payload

使用單一 input 參數並回傳 payload 型別，日後兩邊加欄位都不會破壞用戶端。回傳 union 可以把預期中的業務錯誤寫進 schema：

```graphql
input AddBookInput {
  title: String!
  authorId: ID!
  format: Format! = PAPERBACK
}

type AddBookSuccess {
  book: Book!
}

type ValidationError {
  field: String!
  message: String!
}

type AuthorNotFound {
  authorId: ID!
}

union AddBookResult = AddBookSuccess | ValidationError | AuthorNotFound

type Mutation {
  addBook(input: AddBookInput!): AddBookResult!
}
```

```graphql
mutation AddBook($input: AddBookInput!) {
  addBook(input: $input) {
    __typename
    ... on AddBookSuccess { book { id title } }
    ... on ValidationError { field message }
    ... on AuthorNotFound { authorId }
  }
}
```

graphql-js 17.1.0 對空白書名和不存在作者的實際回應：

```json
{"data":{"addBook":{"__typename":"ValidationError","field":"title","message":"Title is required."}}}
{"data":{"addBook":{"__typename":"AuthorNotFound","authorId":"42"}}}
```

頂層 mutation 欄位按文件順序逐一執行。Query 欄位則可能並行執行。

### Subscription

Subscription 回傳結果串流，每個事件一個結果（`subscription { bookAdded { title } }`）。兩種常見的傳輸方式：

- **WebSocket**，使用 `graphql-transport-ws` 子協定，由 `graphql-ws` 程式庫實作。舊的 `subscriptions-transport-ws` 協定已棄用，新項目不要再用。
- **Server-Sent Events**（例如 `graphql-sse` 協定），不需要 WebSocket 升級，能通過大部分代理伺服器和 HTTP/2。

執行多於一個伺服器實例時，subscription 需要黏性連線和 pub/sub 後端（Redis、SNS、EventBridge）。本頁沒有實際測試 subscription。

### 內省

Schema 可以用同一種語言查詢。IDE 和程式碼產生器等工具都依賴它。graphql-js 17.1.0 的實際輸出：

```graphql
{ __type(name: "Book") { name fields { name type { kind ofType { name } } } } }
```

```json
{"data":{"__type":{"name":"Book","fields":[{"name":"id","type":{"kind":"NON_NULL","ofType":{"name":"ID"}}},{"name":"title","type":{"kind":"NON_NULL","ofType":{"name":"String"}}},{"name":"author","type":{"kind":"NON_NULL","ofType":{"name":"Author"}}}]}}}
```

## 執行模型與 resolver

每個請求都經過解析、驗證和執行。驗證（包括深度和成本限制）在任何 resolver 執行之前完成。之後執行階段走遍選取集，每個欄位呼叫一個 resolver。如果欄位沒有 resolver，預設 resolver 會從父物件讀取同名屬性。

```mermaid
sequenceDiagram
    participant C as Client
    participant S as GraphQL server
    participant R as Resolvers
    participant L as DataLoader
    participant D as Database
    C->>S: POST /graphql with query and variables
    S->>S: Parse document
    S->>S: Validate against schema, depth and cost limits
    S->>R: Query.books
    R->>D: SELECT books
    D-->>R: 5 rows
    S->>R: Book.author for each book
    R->>L: load authorId, 5 calls
    L->>D: one batched SELECT authors
    D-->>L: 3 rows
    L-->>R: authors
    S-->>C: data and errors in one JSON response
```

Resolver 會收到四樣東西，各程式庫的名稱不同：

| 概念 | graphql-js / Yoga | Hot Chocolate | Strawberry | gqlgen |
| --- | --- | --- | --- | --- |
| 父物件 | `parent`（第一個參數） | `[Parent]` 參數或實例本身 | `self` | `obj` |
| 參數 | `args` | 方法參數 | 函式參數 | 函式參數 |
| 每個請求的 context | `context` | DI 服務、`[GlobalState]` | `info.context` | `ctx context.Context` |
| 欄位及查詢資訊 | `info` | `IResolverContext` | `info` | `graphql.GetFieldContext(ctx)` |

把每個請求的狀態（目前使用者、DataLoader、資料庫交易）放在 context 中，並為每個請求重新建立。

## N+1 問題與 DataLoader

`{ books { title author { name } } }` 會呼叫 `Query.books` 一次，然後每本書呼叫 `Book.author` 一次。五本書就是一次取清單加五次取作者。每頁 100 本書就是 101 次查詢。

Node 例子中的 resolver 可以用簡單方式或批次方式執行：

```js
Book: {
  // Naive: one query per book. With a DataLoader in context, batch instead.
  author: (book, _args, ctx) =>
    ctx.authorLoader ? ctx.authorLoader.load(book.authorId) : ctx.db.authorById(book.authorId),
},
```

```js
// 2. DataLoader, created per request
const batched = createDb();
const authorLoader = new DataLoader(async (ids) => batched.authorsByIds(ids));
const result = await graphql({ schema, source, contextValue: { db: batched, authorLoader } });
```

`node nplus1.js` 的實際輸出（假的資料層會記錄每次呼叫）：

```text
naive: 6 queries
  SELECT * FROM books
  SELECT * FROM authors WHERE id = 1
  SELECT * FROM authors WHERE id = 1
  SELECT * FROM authors WHERE id = 2
  SELECT * FROM authors WHERE id = 2
  SELECT * FROM authors WHERE id = 3
dataloader: 2 queries
  SELECT * FROM books
  SELECT * FROM authors WHERE id IN (1, 2, 3)
```

DataLoader 收集同一個 tick 內所有 `load(key)` 呼叫，去除重複，然後只呼叫你的批次函式一次。下面的 Strawberry 伺服器也一樣，記錄到 `2 queries: ['SELECT * FROM books', 'SELECT * FROM authors WHERE id IN (1, 2, 3)']`。

重要規則：

- **每個請求一個 loader。** Loader 會快取結果。整個程序共用的 loader 會在使用者之間洩漏資料，也永遠看不到更新。
- **按鍵的順序回傳結果，長度相同。** 批次函式必須為每個鍵回傳一個項目（或錯誤），順序與鍵相同。
- **在資料層批次處理，而不只是在 GraphQL 層。** 像 `Author.books` 這樣的 list 欄位，需要一個以作者 ID 為鍵、每個鍵回傳一個 list 的 loader。
- 對應做法：Hot Chocolate 內建 DataLoader（GreenDonut，附 source generator），Strawberry 提供 `strawberry.dataloader.DataLoader`，Go 項目通常會加一個 dataloader 套件。本頁只實際執行了 Node 和 Python 版本。

## 分頁

| | Offset（`limit`、`offset`） | Cursor（`first`、`after`） |
| --- | --- | --- |
| 跳到第 N 頁 | 可以 | 不可以 |
| 插入或刪除資料列時保持穩定 | 不會，資料列會移位和重複 | 會 |
| 深層頁面的成本 | 資料庫仍要掃描跳過的資料列 | 在索引上定位，成本固定 |
| 適合 | 有頁碼的管理後台表格 | 動態消息、無限捲動、同步 |

Relay connection 規格是 cursor 分頁的常用慣例：

```graphql
type BookConnection {
  edges: [BookEdge!]!
  pageInfo: PageInfo!
  totalCount: Int
}

type BookEdge {
  cursor: String!
  node: Book!
}

type PageInfo {
  hasNextPage: Boolean!
  hasPreviousPage: Boolean!
  startCursor: String
  endCursor: String
}
```

```graphql
query FirstPage {
  books(first: 2) {
    edges { cursor node { title } }
    pageInfo { hasNextPage endCursor }
  }
}
```

- 用戶端把 `endCursor` 作為 `after` 傳回，取得下一頁（`last` 和 `before` 用來向後翻）。
- Cursor 要不透明（例如排序鍵和 ID 的 base64），日後才可以更改。
- 在伺服器限制 `first` 的上限（例如 100）。沒有上限的 `first` 是阻斷服務攻擊的漏洞。
- 在大型資料表上 `totalCount` 可能很昂貴。把它設為可空和可選。

## 錯誤

錯誤有兩種，在傳輸上看起來不一樣：

| 類型 | 何時發生 | 回應 | 測試中看到的 HTTP 狀態 |
| --- | --- | --- | --- |
| 請求錯誤 | 解析或驗證失敗、超出深度或成本限制 | 只有 `errors`，沒有 `data` 或 `data: null` | 取決於伺服器和 `Accept` header，見下表 |
| 欄位錯誤 | Resolver 拋出錯誤，或對 non-null 欄位回傳 null | `data` 中有 null，加上帶 `path` 的 `errors` | Yoga 200（不論有沒有 `Accept: application/graphql-response+json`） |

同一個無效查詢 `{ books { isbn } }`（`isbn` 不存在）以三種 `Accept` 值送出的結果：

| 伺服器 | 沒有 `Accept` header | `Accept: application/json` | `Accept: application/graphql-response+json` |
| --- | --- | --- | --- |
| GraphQL Yoga 6.2.1 | 200，`application/json` | 200，`application/json` | 400，`application/graphql-response+json` |
| Hot Chocolate 16.8.3 | 400，`application/graphql-response+json` | 200，`application/json` | 400，`application/graphql-response+json` |
| gqlgen v0.17.98 | 422，`application/json` | 未測試 | 未測試 |

舊式 `application/json` 媒體類型回 200，因為舊用戶端會把任何非 2xx 狀態當作傳輸失敗，根本不讀取主體。GraphQL over HTTP 規格建議驗證失敗用 422，只有 JSON 主體或文件無法解析時才用 400；gqlgen 依照這個建議，而 Yoga 和 Hot Chocolate 對驗證失敗用 400。用戶端應讀取 `errors` 陣列，而不只是看狀態碼。Yoga 的請求：

```powershell
# q3.json: {"query":"{ books { isbn } }"}
curl.exe -s -i -H "Content-Type: application/json" -H "Accept: application/graphql-response+json" --data-binary "@q3.json" http://localhost:4000/graphql
```

```text
HTTP/1.1 400 Bad Request
Content-Type: application/graphql-response+json; charset=utf-8
```

```json
{"errors":[{"message":"Cannot query field \"isbn\" on type \"Book\".","locations":[{"line":1,"column":11}],"extensions":{"code":"GRAPHQL_VALIDATION_FAILED"}}]}
```

同一請求不帶 `Accept` header 時，回傳相同的主體，但狀態是 `HTTP/1.1 200 OK`，`Content-Type` 是 `application/json; charset=utf-8`。

### Null 傳播

當 non-null 欄位失敗時，它的 null 會向上移到最近的可空父欄位。下面的測試（graphql-js 17.1.0，在程序內執行）在五本種子書之外加入第六本書 `{ id: '6', title: 'Orphan', authorId: '99' }`，並讓 `Book.author` 在作者不存在時拋出錯誤。第六本書在 list 索引 5，所以 `path` 是 `["books", 5, "author"]`。`Book.author` 是 `Author!`，`books` 是 `[Book!]!`，而 `data` 本身可空，所以一個壞作者就把整個回應清空：

```json
{"errors":[{"message":"Author 99 missing","locations":[{"line":1,"column":17}],"path":["books",5,"author"]}],"data":null}
```

Non-null 是對用戶端的承諾，令他們的程式碼更簡單，但每個 `!` 都會擴大單一失敗的影響範圍。對不會獨立失敗的欄位（ID、隨父物件一併載入的 scalar）使用 non-null，呼叫其他服務的欄位則保持可空。

### 以結果表示業務錯誤

意料之外的失敗放在 `errors` 中的例外沒有問題。對於預期中的結果（驗證失敗、找不到、不獲准許），mutation 一節的 union 結果模式對用戶端更易用：可能的結果都有型別，會出現在程式碼產生中，也能在 schema 中看到。另外留意各實作的分別：Hot Chocolate 例子對不存在的書回傳 `null` 而沒有錯誤，因為它的 resolver 回傳 null；Yoga 例子則拋出 `NOT_FOUND`。每個 API 應決定一種慣例。

## 安全與正式環境

一個 GraphQL 請求可以要求大量工作。把每個操作都當作不可信的程式碼。

| 風險 | 控制措施 |
| --- | --- |
| 深層巢狀查詢（`author { books { author { books ... } } }`） | 最大深度 |
| 寬或大量 list 的查詢 | 成本或複雜度分析，按 `first` 和 list 大小相乘 |
| 濫用別名（`a1: book(id: 1) a2: book(id: 2) ...` 重複數千次） | 限制每個操作的別名和欄位數量；成本分析也能攔截 |
| 批次攻擊（一個 HTTP 請求中有 1,000 個操作的陣列，例如猜密碼） | 停用陣列批次或限制大小；按操作而不是按請求限流 |
| 緩慢的 resolver | 請求逾時，並把取消權杖傳到資料庫 |
| Schema 被探查 | 在正式環境停用內省和「did you mean」建議 |
| 任意操作 | 第一方用戶端使用 trusted documents（persisted operation 允許清單） |
| 經巢狀欄位洩漏資料 | 在欄位和業務層做授權，而不只是在端點 |
| CSRF | 不接受經 GET 的 mutation；拒絕 simple request 的 content type |
| 濫用和爬取 | 以成本為基礎的限流，狀態儲存在 Redis |

下面的測試查詢有六層巢狀：`books`、`author`、`books`、`author`、`books`、`title`。

```graphql
{ books { author { books { author { books { title } } } } } }
```

Hot Chocolate 16.8.3 配合 `AddMaxExecutionDepthRule(5)` 的實際拒絕回應，HTTP 400（沒有 `Accept` header，所以 Hot Chocolate 用 `application/graphql-response+json`）：

```json
{"errors":[{"message":"The GraphQL document has an execution depth of 6 which exceeds the max allowed execution depth of 5.","locations":[{"line":1,"column":1}],"extensions":{"allowedExecutionDepth":5,"detectedExecutionDepth":6}}]}
```

gqlgen v0.17.98 配合 `extension.FixedComplexityLimit(5)` 對同一查詢的實際拒絕回應（HTTP 200，`data` 為 null）：

```json
{"errors":[{"message":"operation has complexity 6, which exceeds the limit of 5","extensions":{"code":"COMPLEXITY_LIMIT_EXCEEDED"}}],"data":null}
```

Strawberry 0.349.0 配合 `QueryDepthLimiter(max_depth=4)` 的實際拒絕回應（HTTP 200）：

```json
{"data":null,"errors":[{"message":"'anonymous' exceeds maximum operation depth of 4","locations":[{"line":1,"column":45}]}]}
```

各實作計算深度的方式不一樣。Strawberry 把頂層欄位算作深度 0，所以設 `max_depth=5` 時它執行了這個查詢並回傳完整資料；Hot Chocolate 把它算作 1，設 5 時就拒絕。用實際查詢測試你的限制，不要只相信數字。

備註：

- **停用內省並不是真正的安全措施。** 它只是不讓人隨意瀏覽 schema，但錯誤建議、用戶端 bundle 和猜測欄位名稱的工具可以重建大部分內容。真正的保護是授權、成本限制和 trusted documents。
- **Trusted documents 與 APQ。** Trusted documents（persisted operation）在建置時登記每個操作；伺服器只執行已知的雜湊，能阻止第一方用戶端以外的任意查詢。Automatic Persisted Queries（APQ）只是節省頻寬：任何用戶端都可以登記任何查詢。gqlgen 的 `init` 範本預設啟用 APQ 和內省；上正式環境前兩者都要檢查。
- **在欄位或業務層授權。** 一個查詢可以經多條路徑到達同一個物件（`node(id:)`、`search`、`author.books`）。在載入資料的地方檢查權限，而不只是在 `Query` 欄位上。
- **CSRF。** GET 請求，或 `multipart/form-data`、`application/x-www-form-urlencoded` 的 POST，可能屬於 CORS 的「simple request」，瀏覽器會在跨站時不經 preflight 直接送出。絕不在 GET 上執行 mutation，其他請求（包括檔案上載）要求 `Content-Type: application/json` 或自訂 header（例如 `GraphQL-Require-Preflight`）。
- **按成本限流。** 一個請求可以很便宜也可以很昂貴，計算 HTTP 請求數沒有意義。按每個操作計算出的成本，從每個用戶端的額度中扣除。[限流與鎖](/docs/redis/rate-limiting-and-locks)中的 Redis 滑動視窗和 token bucket 模式很適合這用途。
- **日誌。** 記錄操作名稱、文件雜湊、成本和耗時。預設不要記錄變數；變數經常包含個人資料。

## 快取與效能

- **瀏覽器和 CDN 不會快取 POST。** GraphQL over HTTP 容許以 GET 執行 query。GET 加上 persisted query 雜湊可以得到簡短、可快取的 URL（`/graphql?extensions=...`，以雜湊取代完整文件），CloudFront 或其他 CDN 可以配合一般的 `Cache-Control` header 快取。
- **伺服器端回應快取**（整個回應或逐欄位，例如 Apollo 的 `@cacheControl` 提示）只適用於公開資料或以使用者為鍵的資料。個人資料需要把使用者放進快取鍵，或者完全不用共用快取。
- **Resolver 層快取**往往是最好的取捨：在 DataLoader 後面把昂貴的查詢快取到 Redis。見 [Redis 概覽](/docs/redis/overview)。
- **已解析文件快取。** 每個請求都重新解析和驗證同一份文件是浪費 CPU。gqlgen 的範本保留一個 1,000 份已解析文件的 LRU 快取；Hot Chocolate 和 Yoga 也有快取。
- **正規化的用戶端快取。** Apollo Client、Relay 和 urql（配合 Graphcache）以 `__typename` 和 `id` 儲存物件，所以回傳已更新物件的 mutation 會刷新所有顯示它的畫面。前提是每個 object type 都有穩定的 `id`。
- **`@defer` 和 `@stream`** 讓伺服器稍後才傳送回應中較慢的部分。它們仍是 RFC，不在 September 2026 規格中。graphql-js 17（以實驗性的 execute 函式提供）、Hot Chocolate 和 Apollo 有實驗性支援。暫時不要把公開合約建立在它們之上。

## Federation 與 composite schema

當多個團隊各自擁有同一個 graph 的部分時，federation 讓每個團隊運行自己的 subgraph，再由 router 向用戶端呈現單一 schema。

- **Apollo Federation v2** 是部署最廣的做法。Subgraph 以 `@key` 標記共用的 entity，組合步驟建立 supergraph，router 為每個查詢規劃跨 subgraph 的執行。
- **GraphQL Composite Schemas 規格**是 GraphQL Foundation 一份不屬於任何供應商的工作草案，參與者包括 Apollo、ChilliCream 和 The Guild。它使用 `@lookup` 等 directive。Hot Chocolate Fusion 實作了它。它仍未有正式版本。

何時不要用 federation：

- 只有一個團隊，或幾個總是一起改動的服務。一個伺服器內的單一模組化 schema 簡單得多。
- 服務之間沒有共用 entity。分開的 API 就可以。
- 你無法在 CI 中執行組合檢查。沒有這些檢查，一個 subgraph 的部署就可能令整個 graph 失效。

Federation 帶來一個要營運的 router、每個請求都多一個查詢規劃步驟，以及跨 subgraph 網絡跳躍的 N+1。要有真正的組織需要才值得採用。

## AWS AppSync

AWS AppSync 是 AWS 上的託管 GraphQL 服務。你上載 schema，掛上 resolver（`APPSYNC_JS` runtime 上的 JavaScript resolver，或較舊的 VTL mapping template），並連接 DynamoDB、Lambda、OpenSearch Service、Amazon RDS 上的關聯式資料庫、EventBridge 和 HTTP 端點等資料來源。它處理授權（API key、IAM、Amazon Cognito user pool、OpenID Connect、Lambda authorizer）、經 WebSocket 的即時 GraphQL subscription、可選的伺服器端快取、private API 和 AWS WAF 整合。Merged API 可以把多個來源 API 合併為一個。AppSync Events 是另一個獨立、非 GraphQL 的 WebSocket pub/sub API。

AppSync 在 **ap-east-1（香港）** 和 **ap-southeast-1（新加坡）** 均有提供：AWS General Reference 列出了 `appsync.ap-east-1.amazonaws.com`、`appsync-api.ap-east-1.amazonaws.com` 和 `appsync-realtime-api.ap-east-1.amazonaws.com`（2026 年 12 月查核）。使用 IAM 授權時，可以把存取權限細分到個別欄位：

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": "appsync:GraphQL",
      "Resource": "arn:aws:appsync:ap-east-1:111122223333:apis/EXAMPLEAPIID/types/Query/fields/books"
    }
  ]
}
```

如果資料已經在 DynamoDB 或 Lambda，而你想要託管的授權和 subscription，就選 AppSync。如果你需要在自己的程式碼中做 DataLoader 式批次處理、需要某個程式庫的特定功能或可攜性，就選自行託管的伺服器（在 ECS、EKS 或 Lambda 上）。本頁沒有部署任何 AppSync API。

## 以 C#、Node.js、Python 和 Go 實作的伺服器

每個伺服器實作同一個 schema，並回答同一個查詢：

```graphql
type Query {
  books: [Book!]!
  book(id: ID!): Book
}

type Book {
  id: ID!
  title: String!
  author: Author!
}

type Author {
  id: ID!
  name: String!
  books: [Book!]!
}
```

```graphql
query BooksWithAuthors { books { id title author { name } } }
```

四個伺服器都回傳完全相同的 JSON（原本是一行，這裏為方便閱讀而換行）：

```json
{"data":{"books":[
  {"id":"1","title":"A Wizard of Earthsea","author":{"name":"Ursula K. Le Guin"}},
  {"id":"2","title":"The Left Hand of Darkness","author":{"name":"Ursula K. Le Guin"}},
  {"id":"3","title":"Stories of Your Life and Others","author":{"name":"Ted Chiang"}},
  {"id":"4","title":"Exhalation","author":{"name":"Ted Chiang"}},
  {"id":"5","title":"The Three-Body Problem","author":{"name":"Liu Cixin"}}]}}
```

`q1.json` 是請求內容：`{"query":"query BooksWithAuthors { books { id title author { name } } }"}`。

### C# 配合 Hot Chocolate

```powershell
dotnet new web -n BooksApi -f net10.0
cd BooksApi
dotnet add package HotChocolate.AspNetCore --version 16.8.3
```

`Program.cs`（code-first，完整程式碼）：

```csharp
using HotChocolate.Types;

var builder = WebApplication.CreateBuilder(args);

builder.Services
    .AddGraphQLServer()
    .AddQueryType<Query>()
    .AddMaxExecutionDepthRule(5);

var app = builder.Build();
app.MapGraphQL();   // POST/GET /graphql, plus the Nitro IDE in development
app.Run();

public class Query
{
    public IEnumerable<Book> GetBooks() => Data.Books;

    public Book? GetBook([GraphQLType<NonNullType<IdType>>] string id) =>
        Data.Books.FirstOrDefault(b => b.Id == id);
}

public class Book
{
    [GraphQLType<NonNullType<IdType>>]
    public required string Id { get; init; }
    public required string Title { get; init; }

    [GraphQLIgnore]
    public required string AuthorId { get; init; }

    public Author GetAuthor() => Data.Authors.Single(a => a.Id == AuthorId);
}

public class Author
{
    [GraphQLType<NonNullType<IdType>>]
    public required string Id { get; init; }
    public required string Name { get; init; }

    public IEnumerable<Book> GetBooks() => Data.Books.Where(b => b.AuthorId == Id);
}

static class Data
{
    public static readonly Author[] Authors =
    [
        new() { Id = "1", Name = "Ursula K. Le Guin" },
        new() { Id = "2", Name = "Ted Chiang" },
        new() { Id = "3", Name = "Liu Cixin" },
    ];

    public static readonly Book[] Books =
    [
        new() { Id = "1", Title = "A Wizard of Earthsea", AuthorId = "1" },
        new() { Id = "2", Title = "The Left Hand of Darkness", AuthorId = "1" },
        new() { Id = "3", Title = "Stories of Your Life and Others", AuthorId = "2" },
        new() { Id = "4", Title = "Exhalation", AuthorId = "2" },
        new() { Id = "5", Title = "The Three-Body Problem", AuthorId = "3" },
    ];
}
```

```powershell
dotnet run --urls http://localhost:5080
# in a second terminal:
curl.exe -s -H "Content-Type: application/json" --data-binary "@q1.json" http://localhost:5080/graphql
curl.exe -s "http://localhost:5080/graphql?sdl"
```

`GetBooks` 變成 `books` 欄位，nullable reference type 決定是否加 `!`，`[GraphQLIgnore]` 則令 `AuthorId` 不會出現在 schema 中。產生的 SDL（已刪減）：

```graphql
schema {
  query: Query
}

type Query {
  books: [Book!]!
  book(id: ID!): Book
}

type Author {
  books: [Book!]!
  id: ID!
  name: String!
}

type Book {
  author: Author!
  id: ID!
  title: String!
}
```

### Node.js 配合 GraphQL Yoga

```powershell
npm init -y
npm pkg set type=module
npm install graphql@17.1.0 graphql-yoga@6.2.1 dataloader@2.2.3
```

`schema.js`（完整程式碼，包括一個會記錄每次「SQL」呼叫的假資料層）：

```js
import { GraphQLError } from 'graphql';

export const typeDefs = /* GraphQL */ `
  type Query {
    books: [Book!]!
    book(id: ID!): Book
  }

  type Book {
    id: ID!
    title: String!
    author: Author!
  }

  type Author {
    id: ID!
    name: String!
    books: [Book!]!
  }
`;

export const seed = {
  authors: [
    { id: '1', name: 'Ursula K. Le Guin' },
    { id: '2', name: 'Ted Chiang' },
    { id: '3', name: 'Liu Cixin' },
  ],
  books: [
    { id: '1', title: 'A Wizard of Earthsea', authorId: '1' },
    { id: '2', title: 'The Left Hand of Darkness', authorId: '1' },
    { id: '3', title: 'Stories of Your Life and Others', authorId: '2' },
    { id: '4', title: 'Exhalation', authorId: '2' },
    { id: '5', title: 'The Three-Body Problem', authorId: '3' },
  ],
};

// A fake data access layer that logs every "SQL" call.
export function createDb(data = seed, log = []) {
  return {
    log,
    allBooks() {
      log.push('SELECT * FROM books');
      return data.books;
    },
    bookById(id) {
      log.push(`SELECT * FROM books WHERE id = ${id}`);
      return data.books.find((b) => b.id === id) ?? null;
    },
    booksByAuthor(authorId) {
      log.push(`SELECT * FROM books WHERE author_id = ${authorId}`);
      return data.books.filter((b) => b.authorId === authorId);
    },
    authorById(id) {
      log.push(`SELECT * FROM authors WHERE id = ${id}`);
      return data.authors.find((a) => a.id === id) ?? null;
    },
    authorsByIds(ids) {
      log.push(`SELECT * FROM authors WHERE id IN (${ids.join(', ')})`);
      return ids.map((id) => data.authors.find((a) => a.id === id) ?? null);
    },
  };
}

export const resolvers = {
  Query: {
    books: (_parent, _args, ctx) => ctx.db.allBooks(),
    book: (_parent, { id }, ctx) => {
      const book = ctx.db.bookById(id);
      if (!book) {
        throw new GraphQLError(`Book ${id} not found`, {
          extensions: { code: 'NOT_FOUND' },
        });
      }
      return book;
    },
  },
  Book: {
    // Naive: one query per book. With a DataLoader in context, batch instead.
    author: (book, _args, ctx) =>
      ctx.authorLoader ? ctx.authorLoader.load(book.authorId) : ctx.db.authorById(book.authorId),
  },
  Author: {
    books: (author, _args, ctx) => ctx.db.booksByAuthor(author.id),
  },
};
```

`server.js`：

```js
import { createServer } from 'node:http';
import { createSchema, createYoga } from 'graphql-yoga';
import { typeDefs, resolvers, createDb } from './schema.js';

const yoga = createYoga({
  schema: createSchema({ typeDefs, resolvers }),
  context: () => ({ db: createDb() }),
});

createServer(yoga).listen(4000, () => {
  console.log('Yoga on http://localhost:4000/graphql');
});
```

```powershell
node server.js
# in a second terminal:
curl.exe -s -H "Content-Type: application/json" --data-binary "@q1.json" http://localhost:4000/graphql
curl.exe -s -i -H "Content-Type: application/json" -H "Accept: application/graphql-response+json" --data-binary "@q2.json" http://localhost:4000/graphql
```

帶上 `Accept` header 時，Yoga 6.2.1 對部分成功的 `TwoBooks` 結果回應 `Content-Type: application/graphql-response+json; charset=utf-8` 和 HTTP 200（不是 294）。沒有這個 header 時，content type 是 `application/json`。

### Python 配合 Strawberry

```powershell
C:\Python314\python.exe -m venv .venv
.venv\Scripts\python -m pip install "strawberry-graphql[asgi]==0.349.0" uvicorn==0.58.0
```

`books.py`（code-first，完整 schema，`Book.author` 用 DataLoader，並有深度限制）：

```python
import strawberry
from strawberry.extensions import QueryDepthLimiter
from strawberry.types import Info

AUTHORS = {"1": "Ursula K. Le Guin", "2": "Ted Chiang", "3": "Liu Cixin"}
BOOKS = [
    ("1", "A Wizard of Earthsea", "1"),
    ("2", "The Left Hand of Darkness", "1"),
    ("3", "Stories of Your Life and Others", "2"),
    ("4", "Exhalation", "2"),
    ("5", "The Three-Body Problem", "3"),
]
QUERIES: list[str] = []  # fake SQL log


def to_book(row: tuple[str, str, str]) -> "Book":
    book_id, title, author_id = row
    return Book(id=strawberry.ID(book_id), title=title, author_id=author_id)


async def load_authors(ids: list[str]) -> list["Author"]:
    QUERIES.append(f"SELECT * FROM authors WHERE id IN ({', '.join(ids)})")
    return [Author(id=strawberry.ID(i), name=AUTHORS[i]) for i in ids]


@strawberry.type
class Author:
    id: strawberry.ID
    name: str

    @strawberry.field
    def books(self) -> list["Book"]:
        QUERIES.append(f"SELECT * FROM books WHERE author_id = {self.id}")
        return [to_book(r) for r in BOOKS if r[2] == self.id]


@strawberry.type
class Book:
    id: strawberry.ID
    title: str
    author_id: strawberry.Private[str]

    @strawberry.field
    async def author(self, info: Info) -> Author:
        return await info.context["author_loader"].load(self.author_id)


@strawberry.type
class Query:
    @strawberry.field
    def books(self) -> list[Book]:
        QUERIES.append("SELECT * FROM books")
        return [to_book(r) for r in BOOKS]

    @strawberry.field
    def book(self, id: strawberry.ID) -> Book | None:
        QUERIES.append(f"SELECT * FROM books WHERE id = {id}")
        return next((to_book(r) for r in BOOKS if r[0] == id), None)


# Strawberry counts the top-level field as depth 0, so 4 here rejects the six-level query.
schema = strawberry.Schema(query=Query, extensions=[QueryDepthLimiter(max_depth=4)])
```

`server.py`：

```python
from strawberry.asgi import GraphQL
from strawberry.dataloader import DataLoader

from books import load_authors, schema


class BooksApp(GraphQL):
    async def get_context(self, request, response):
        # One DataLoader per request, so the cache never leaks between users.
        return {"request": request, "author_loader": DataLoader(load_fn=load_authors)}


app = BooksApp(schema)
```

```powershell
.venv\Scripts\python -m uvicorn server:app --port 8000
# in a second terminal:
curl.exe -s -H "Content-Type: application/json" --data-binary "@q1.json" http://localhost:8000/graphql
```

在程序內以 `await schema.execute(...)` 執行同一查詢，輸出相同的資料和 `2 queries: ['SELECT * FROM books', 'SELECT * FROM authors WHERE id IN (1, 2, 3)']`。`schema.as_str()` 輸出的三個型別與上面共用的 SDL 相同，而 `{ book(id: "4") { title author { name books { title } } } }` 回傳了 Exhalation、Ted Chiang 和他的兩本書。`author_id` 是 `strawberry.Private`，所以 resolver 可以使用，但不會在 schema 中公開。

### Go 配合 gqlgen

gqlgen 是 schema-first：你撰寫 `.graphqls` 檔案，它產生 Go 伺服器程式碼和 resolver 骨架。

```powershell
go mod init example.com/books
go get -tool github.com/99designs/gqlgen@v0.17.98
go tool gqlgen init
# edit graph/schema.graphqls, add graph/model/model.go, set autobind in gqlgen.yml
go tool gqlgen generate
```

`graph/model/model.go`（手寫，令 `AuthorID` 保持內部使用）：

```go
package model

type Book struct {
	ID       string `json:"id"`
	Title    string `json:"title"`
	AuthorID string `json:"-"`
}

type Author struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}
```

`gqlgen.yml` 的 `autobind` 指向這個套件，所以 gqlgen 使用這些 struct，並因為 struct 沒有 `Author` 欄位而為 `Book.author` 產生 resolver：

```yaml
autobind:
  - example.com/books/graph/model
```

填好產生的骨架後的 `graph/schema.resolvers.go`（節錄）：

```go
// Author is the resolver for the author field.
func (r *bookResolver) Author(ctx context.Context, obj *model.Book) (*model.Author, error) {
	for _, a := range r.Authors {
		if a.ID == obj.AuthorID {
			return a, nil
		}
	}
	return nil, fmt.Errorf("author %s not found", obj.AuthorID)
}

// Books is the resolver for the books field.
func (r *queryResolver) Books(ctx context.Context) ([]*model.Book, error) {
	return r.Resolver.Books, nil
}
```

範本產生的 `server.go`，加上 resolver 種子資料和複雜度限制（節錄）：

```go
srv := handler.New(graph.NewExecutableSchema(graph.Config{Resolvers: graph.NewResolver()}))

srv.AddTransport(transport.Options{})
srv.AddTransport(transport.GET{})
srv.AddTransport(transport.POST{})

srv.SetQueryCache(lru.New[*ast.QueryDocument](1000))

srv.Use(extension.Introspection{})
srv.Use(extension.FixedComplexityLimit(5))
srv.Use(extension.AutomaticPersistedQuery{
	Cache: lru.New[string](100),
})
```

```powershell
go build -o books.exe .
$env:PORT = "8081"
.\books.exe
# in a second terminal:
curl.exe -s -H "Content-Type: application/json" --data-binary "@q1.json" http://localhost:8081/query
```

欄位的預設複雜度是 1 加上子欄位，所以 `BooksWithAuthors` 的成本是 5，可以通過；安全一節中六層的查詢成本是 6，會被拒絕。

### 使用的版本

| 元件 | 版本 |
| --- | --- |
| .NET SDK | 10.0.403 |
| HotChocolate.AspNetCore | 16.8.3 |
| Node.js | 24.22.1 |
| graphql (graphql-js) | 17.1.0 |
| graphql-yoga | 6.2.1 |
| dataloader | 2.2.3 |
| Python | 3.14.6 |
| strawberry-graphql | 0.349.0（graphql-core 3.3.2、uvicorn 0.58.0） |
| Go | 1.27.5 |
| gqlgen | v0.17.98 |

## 測試 GraphQL API

- **在程序內執行操作。** 不需要 HTTP 伺服器：Hot Chocolate 有 `IRequestExecutor.ExecuteAsync`，graphql-js 有 `graphql()`，Strawberry 有 `schema.execute`，gqlgen 提供測試用的 `client` 套件。這些測試快得可以每次儲存都執行。
- **為 schema 做快照。** 提交 SDL，當它意外改變時令建置失敗。Pull request 中的 schema 差異是發現破壞性變更最簡單的方法。
- **測試限制。** 保留一個測試證明深層或昂貴的查詢會被拒絕，避免重構時不知不覺移除了規則。
- **按實際使用情況檢查破壞性變更。** Schema registry（Apollo GraphOS、Hive、graphql-inspector）會把新 schema 與用戶端實際送出的操作比較。

C# 伺服器的 Hot Chocolate 測試項目（xUnit 2.9.3）：

```csharp
using HotChocolate;
using HotChocolate.Execution;
using Microsoft.Extensions.DependencyInjection;

public class BooksSchemaTests
{
    private static ValueTask<IRequestExecutor> CreateExecutorAsync() =>
        new ServiceCollection()
            .AddGraphQLServer()
            .AddQueryType<Query>()
            .AddMaxExecutionDepthRule(5)
            .BuildRequestExecutorAsync();

    [Fact]
    public async Task Schema_matches_snapshot()
    {
        var executor = await CreateExecutorAsync();
        var sdl = executor.Schema.ToString();

        var snapshot = System.IO.Path.Combine(AppContext.BaseDirectory, "../../../schema.graphql");
        if (!File.Exists(snapshot)) File.WriteAllText(snapshot, sdl); // first run writes it
        Assert.Equal(File.ReadAllText(snapshot), sdl);
    }

    [Fact]
    public async Task Books_query_returns_authors()
    {
        var executor = await CreateExecutorAsync();

        var result = await executor.ExecuteAsync("{ books { title author { name } } }");

        var json = result.ToJson();
        Assert.Contains("\"name\": \"Ted Chiang\"", json);
        Assert.DoesNotContain("\"errors\"", json);
    }

    [Fact]
    public async Task Deep_query_is_rejected()
    {
        var executor = await CreateExecutorAsync();

        var result = await executor.ExecuteAsync(
            "{ books { author { books { author { books { title } } } } } }");

        Assert.Contains("max allowed execution depth of 5", result.ToJson());
    }
}
```

```text
Passed! - Failed: 0, Passed: 3, Skipped: 0, Total: 3, Duration: 501 ms
```

先寫會失敗的測試，做法見[測試驅動開發](/docs/software-design/test-driven-development)。對 GraphQL 而言，通常就是一個測試操作及其預期的 JSON。

## 常見陷阱

- **建立一個照搬資料庫資料表的 GraphQL 層。** 按用戶端的使用場景設計 schema。公開每個資料表和欄位會令 schema 難以更改，也容易被濫用。
- **沒有 DataLoader。** 開發時只有五筆資料，N+1 問題不會出現。到了正式環境每頁 100 筆加上巢狀 list，問題就會出現。
- **整個程序共用的 DataLoader。** 結果會在使用者之間洩漏，也會過時。每個請求建立新的 loader。
- **到處都是 non-null。** 一個巢狀欄位失敗就把整個回應變成 `data: null`。
- **以為 HTTP 狀態碼會說真話。** 200 仍然可能包含錯誤。用戶端和監控都必須讀取 `errors` 陣列。
- **沒有限制就上線。** 深度、成本、頁面大小、別名數量、批次大小和逾時，都應在首次公開發佈前設定好。
- **依賴停用內省。** 這只是隱藏手段。應使用 trusted documents 和授權。
- **只在頂層欄位檢查授權。** 巢狀路徑會到達同樣的資料。
- **到處用 `v2` 型別做版本管理。** 加新欄位，以附帶原因的方式棄用舊欄位，觀察欄位使用量，然後才移除。
- **太早採用 federation。** 對一兩個團隊而言，router 和組合流程的成本比節省的多。

## 檢查清單

- [ ] Schema 按用戶端使用場景設計，SDL 已提交並經審查。
- [ ] 每個會被用戶端快取的 object type 都有穩定的 `id`。
- [ ] List 使用 cursor 分頁，伺服器端限制 `first` 的上限。
- [ ] 每個關聯欄位都使用按請求建立的 DataLoader。
- [ ] 可空性經過刻意選擇；呼叫其他服務的欄位是可空的。
- [ ] 預期中的業務錯誤是有型別的結果；意料之外的錯誤使用 `extensions.code`。
- [ ] 深度、成本、別名、批次和逾時限制已設定，並有測試覆蓋。
- [ ] 正式環境已停用內省和欄位建議，第一方用戶端使用 trusted documents。
- [ ] 授權在載入資料的地方執行，而不只是在根欄位。
- [ ] 拒絕經 GET 的 mutation，simple request 的 content type 需要 preflight header。
- [ ] 限流以操作成本為基礎。
- [ ] 日誌包含操作名稱、文件雜湊、成本和耗時，但不包含變數。
- [ ] Schema 快照和程序內操作測試在 CI 中執行。

## 參考資料

- [GraphQL specification, September 2026 edition](https://spec.graphql.org/September2026/)
- [GraphQL specification editions](https://spec.graphql.org/)
- [GraphQL specification September 2026 changelog](https://github.com/graphql/graphql-spec/blob/main/changelogs/September2026.md)
- [GraphQL over HTTP, September 2026 edition](https://http-spec.graphql.org/September2026/)
- [Learn GraphQL](https://graphql.org/learn/)
- [GraphQL security](https://graphql.org/learn/security/)
- [GraphQL pagination](https://graphql.org/learn/pagination/)
- [GraphQL best practices](https://graphql.org/learn/best-practices/)
- [Serving GraphQL over HTTP](https://graphql.org/learn/serving-over-http/)
- [GraphQL performance](https://graphql.org/learn/performance/)
- [GraphQL federation](https://graphql.org/learn/federation/)
- [Relay cursor connections specification](https://relay.dev/graphql/connections.htm)
- [GraphQL Composite Schemas specification (graphql-federation-spec repository)](https://github.com/graphql/graphql-federation-spec)
- [DataLoader](https://github.com/graphql/dataloader)
- [graphql-ws](https://github.com/enisdenjo/graphql-ws)
- [OWASP GraphQL Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/GraphQL_Cheat_Sheet.html)
- [Hot Chocolate documentation](https://chillicream.com/docs/hotchocolate/v16)
- [Hot Chocolate request limits](https://chillicream.com/docs/hotchocolate/v16/security/request-limits)
- [GraphQL Yoga documentation](https://the-guild.dev/graphql/yoga-server/docs)
- [Strawberry documentation](https://strawberry.rocks/docs)
- [Strawberry DataLoaders](https://strawberry.rocks/docs/guides/dataloaders)
- [gqlgen getting started](https://gqlgen.com/getting-started/)
- [Apollo Federation](https://www.apollographql.com/docs/graphos/schema-design/federated-schemas/federation)
- [Apollo persisted queries](https://www.apollographql.com/docs/graphos/platform/security/persisted-queries)
- [Apollo automatic persisted queries](https://www.apollographql.com/docs/apollo-server/performance/apq)
- [What is AWS AppSync](https://docs.aws.amazon.com/appsync/latest/devguide/what-is-appsync.html)
- [AWS AppSync authorization and authentication](https://docs.aws.amazon.com/appsync/latest/devguide/security-authz.html)
- [AWS AppSync data sources](https://docs.aws.amazon.com/appsync/latest/devguide/data-source-components.html)
- [AWS AppSync endpoints and quotas](https://docs.aws.amazon.com/general/latest/gr/appsync.html)
- [HotChocolate.AspNetCore on NuGet](https://www.nuget.org/packages/HotChocolate.AspNetCore/16.8.3)
- [strawberry-graphql on PyPI](https://pypi.org/project/strawberry-graphql/0.349.0/)
- [gqlgen on pkg.go.dev](https://pkg.go.dev/github.com/99designs/gqlgen@v0.17.98)
