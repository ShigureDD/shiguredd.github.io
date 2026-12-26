---
sidebar_position: 1
description: What GraphQL is, how schemas, resolvers, DataLoader, pagination and errors work, how to run it safely, with tested servers in C#, Node.js, Python and Go.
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

# GraphQL Overview

GraphQL is a query language and an execution model for APIs. The server publishes a strongly typed
schema, the client sends a document that names exactly the fields it wants, and the server returns
JSON in the same shape. It solves real problems (over-fetching, chatty mobile clients, many teams
sharing one API surface) and creates new ones (caching, query cost, N+1). This page covers both,
and every server, response and error below was run locally with the versions in the table at the
end of the servers section.

## What GraphQL is

- **A specification, not a product.** The spec defines the type system, the query language,
  validation rules and how execution produces a response. Servers such as Hot Chocolate, graphql-js,
  Strawberry and gqlgen implement it.
- **One endpoint, client-selected fields.** Most APIs expose a single `/graphql` (or `/query`) URL.
  The client decides which fields come back, so one screen can get everything it needs in one round
  trip.
- **Strongly typed.** Every field has a type, and every request is validated against the schema
  before any of your code runs. Typos fail fast with a clear error.
- **Not a database.** GraphQL has no storage and no query planner over your data. Each field is
  backed by a resolver function that calls whatever you already have: SQL, DynamoDB, a REST service,
  gRPC or Redis.

### Spec status (checked December 2026)

| Document | Latest edition | Notes |
| --- | --- | --- |
| GraphQL specification | **September 2026** (published November 2026) | Previous editions were September 2025 and October 2021. |
| GraphQL over HTTP | **September 2026**, the first released edition | Defines the `application/graphql-response+json` media type, POST (required) and GET (optional), and status codes. |
| Composite Schemas | Working draft (Stage 0, preliminary) | Vendor-neutral federation spec, not yet released. See the federation section. |
| Incremental delivery (`@defer`, `@stream`) | RFC, not in the spec | Available as experimental features in some servers and clients. |

The September 2025 edition added OneOf input objects (`@oneOf`), schema coordinates, descriptions
on operations and fragments, deprecation of arguments and input fields, and full Unicode support.
The September 2026 edition allows empty selection sets (useful for client-side-only fields), adds
directives on directive definitions (so directives themselves can be deprecated) and validates that
every `@oneOf` input object can actually be populated.

The GraphQL over HTTP spec says a server must accept POST, may accept GET, and must reject a
mutation sent over GET with a 4xx (405 is the recommended status). With the
`application/graphql-response+json` media type, a response that has both `data` and `errors` should
use status 294 (a GraphQL-specific "partial success" code that clients treat like 200). For request
errors it recommends 400 when the JSON body or the GraphQL document cannot be parsed and 422 when the
document fails validation. With the legacy `application/json` media type the server answers 200 for
any well-formed request, errors or not. The status you actually get therefore depends on the
`Accept` header and on the server; the Errors section shows real results from three servers.

## GraphQL vs REST vs gRPC

| | REST (JSON over HTTP) | GraphQL | gRPC |
| --- | --- | --- | --- |
| Contract | OpenAPI, optional | Schema, required and introspectable | `.proto`, required |
| Endpoint shape | Many URLs, one per resource | Usually one URL | One method per RPC |
| Over and under-fetching | Common; fixed response shapes | Client picks fields; one round trip per screen | Fixed messages per method |
| HTTP caching | Works out of the box (GET, ETag, CDN) | Hard with POST; needs GET plus persisted queries | None at the HTTP layer |
| Versioning | URL or header versions | Evolve one schema, deprecate fields | Add fields, keep field numbers stable |
| Errors | HTTP status codes | Mostly HTTP 200 with an `errors` array, partial data possible | Status codes plus details |
| File upload | Native (multipart, presigned URLs) | Not in the spec; multipart extension or presigned URLs | Streaming bytes |
| Real time | Webhooks, SSE, WebSocket by hand | Subscriptions over WebSocket or SSE | Bidirectional streaming |
| Browser support | Native | Native (plain HTTP) | Needs gRPC-Web or Connect |
| Best fit | Public APIs, simple CRUD, cache-heavy reads | Many clients with different data needs, aggregation over many backends | Service-to-service, low latency, streaming |

The costs are real. With GraphQL you give up free HTTP caching, simple per-endpoint rate limits and
per-URL monitoring, and you take on query cost analysis, N+1 control and a schema that every client
depends on. If you have one web client and a handful of resources, REST is usually less work. A
common split is gRPC between services, GraphQL as the API for your own web and mobile apps, and REST
for public or partner APIs.

## Schema and SDL

The schema is written in SDL (Schema Definition Language) or generated from code. This schema shows
most of the building blocks. The full file (about 100 lines, including the connection and payload
types used later) was checked with graphql-js 17.1.0 `buildSchema`.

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

| Building block | What it is | Example above |
| --- | --- | --- |
| Built-in scalars | `Int` (32-bit), `Float`, `String`, `Boolean`, `ID` (serialized as a string) | `id: ID!` |
| Custom scalar | A leaf type whose format you define and validate in code | `scalar Date` |
| Object type | A set of fields; each field can take arguments | `type Book` |
| Enum | A closed set of values | `enum Format` |
| Input type | Arguments with structure; cannot contain output types | `input BookBy` |
| Interface | Fields shared by several object types | `interface Node` |
| Union | One of several object types with no shared fields required | `union SearchResult` |
| Non-null and list | `!` means never null; `[T]` is a list | `tags: [String!]!` |
| Description | A string before a definition; shows up in introspection and IDEs | `"""A book..."""` |
| `@deprecated` | Marks a field, argument, input field or enum value as deprecated | `isbn10` |
| `@oneOf` | Input object where exactly one field must be set; in the spec since September 2025 | `input BookBy` |

Read list nullability carefully:

| Type | The list can be null | Items can be null |
| --- | --- | --- |
| `[Book]` | yes | yes |
| `[Book!]` | yes | no |
| `[Book]!` | no | yes |
| `[Book!]!` | no | no |

`@oneOf` is enforced during validation. Sending both fields gives this real graphql-js 17.1.0
validation message:

```text
Within OneOf Input Object type "BookBy", exactly one field must be specified, and the value for that field must be non-null.
```

### Schema-first vs code-first

| Approach | How it works | Libraries in this page |
| --- | --- | --- |
| Schema-first | Write SDL, then implement resolvers that match it (often generated) | graphql-js and Yoga with `typeDefs`, gqlgen |
| Code-first | Write classes or functions; the library generates the SDL | Hot Chocolate, Strawberry |

Schema-first makes the contract the source of truth and suits API reviews. Code-first keeps types
and resolvers in one place and avoids drift. Either way, commit the generated or hand-written SDL
and review its diff in pull requests.

## Operations

A client sends a document with one or more operations: `query` (read), `mutation` (write) and
`subscription` (a stream of events). Over HTTP the request is JSON. This example targets the small
Book/Author schema used in the servers section (where `book` takes `id: ID!`), not the larger schema
above:

```json
{
  "query": "query TwoBooks($ok: ID!, $missing: ID!) { found: book(id: $ok) { title } missing: book(id: $missing) { title } }",
  "operationName": "TwoBooks",
  "variables": { "ok": "1", "missing": "99" }
}
```

### Variables, aliases, fragments and directives

This operation also runs against the small Book/Author schema used in the servers section.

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

- **Variables** (`$withAuthor`) keep the document static, so it can be cached, hashed and
  allowlisted. Never build query strings by concatenating user input.
- **Aliases** (`first:`, `second:`) let you call the same field twice with different arguments.
- **Fragments** (`...BookFields`) reuse a selection. Client frameworks such as Relay build on them.
- **Directives** `@include(if:)` and `@skip(if:)` turn parts of the selection on and off.

Real responses from graphql-js 17.1.0, first with `withAuthor: false`, then `true`:

```json
{"data":{"first":{"title":"Stories of Your Life and Others"},"second":{"title":"The Three-Body Problem"}}}
{"data":{"first":{"title":"Stories of Your Life and Others","author":{"name":"Ted Chiang"}},"second":{"title":"The Three-Body Problem","author":{"name":"Liu Cixin"}}}}
```

### A response with errors

The `TwoBooks` request above asks for book 1 and book 99. The resolver throws for the missing book.
Real response from the Yoga server:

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

- `data` holds everything that worked. One failing field does not fail the whole request.
- `path` points to the field that failed, using response keys (the alias `missing`, not `book`).
- `locations` points into the query document.
- `extensions` is the free-form area for your error code and metadata. The spec does not define
  codes; pick a small set (`NOT_FOUND`, `FORBIDDEN`, `BAD_USER_INPUT`) and document them.

### Mutations: input and payload

Use one input argument and return a payload type, so you can add fields to either side later
without breaking clients. Returning a union makes expected domain errors part of the schema:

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

Real responses from graphql-js 17.1.0 for a blank title and for an unknown author:

```json
{"data":{"addBook":{"__typename":"ValidationError","field":"title","message":"Title is required."}}}
{"data":{"addBook":{"__typename":"AuthorNotFound","authorId":"42"}}}
```

Top-level mutation fields run one after another, in document order. Query fields may run in
parallel.

### Subscriptions

A subscription returns a stream of results, one per event (`subscription { bookAdded { title } }`).
The two common transports are:

- **WebSocket** with the `graphql-transport-ws` subprotocol, implemented by the `graphql-ws` library.
  The older `subscriptions-transport-ws` protocol is deprecated; do not start new work on it.
- **Server-Sent Events** (for example the `graphql-sse` protocol), which works through most proxies
  and HTTP/2 without a WebSocket upgrade.

Subscriptions need sticky connections and a pub/sub backend (Redis, SNS, EventBridge) when you run
more than one server instance. They were not exercised for this page.

### Introspection

The schema can be queried with the same language. Tools such as IDEs and code generators use this.
Real output from graphql-js 17.1.0:

```graphql
{ __type(name: "Book") { name fields { name type { kind ofType { name } } } } }
```

```json
{"data":{"__type":{"name":"Book","fields":[{"name":"id","type":{"kind":"NON_NULL","ofType":{"name":"ID"}}},{"name":"title","type":{"kind":"NON_NULL","ofType":{"name":"String"}}},{"name":"author","type":{"kind":"NON_NULL","ofType":{"name":"Author"}}}]}}}
```

## Execution model and resolvers

Every request goes through parse, validate and execute. Validation (including depth and cost
limits) happens before any resolver runs. Execution then walks the selection set and calls one
resolver per field. If a field has no resolver, the default resolver reads the property of the same
name from the parent object.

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

A resolver receives four things. The names differ by library:

| Concept | graphql-js / Yoga | Hot Chocolate | Strawberry | gqlgen |
| --- | --- | --- | --- | --- |
| Parent object | `parent` (first arg) | `[Parent]` parameter or the instance itself | `self` | `obj` |
| Arguments | `args` | method parameters | function parameters | function parameters |
| Per-request context | `context` | DI services, `[GlobalState]` | `info.context` | `ctx context.Context` |
| Field and query info | `info` | `IResolverContext` | `info` | `graphql.GetFieldContext(ctx)` |

Put per-request state (the current user, DataLoaders, a DB transaction) in the context. Create it
fresh for every request.

## The N+1 problem and DataLoader

`{ books { title author { name } } }` calls `Query.books` once, then `Book.author` once per book.
With five books that is one query for the list plus five for the authors. With 100 books per page it
is 101 queries.

The resolver in the Node example can run naive or batched:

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

Real output of `node nplus1.js` (the fake data layer logs every call):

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

DataLoader collects every `load(key)` made in the same tick, removes duplicates, and calls your
batch function once. The Strawberry server below does the same and logged
`2 queries: ['SELECT * FROM books', 'SELECT * FROM authors WHERE id IN (1, 2, 3)']`.

Rules that matter:

- **One loader per request.** The loader caches results. A process-wide loader leaks data between
  users and never sees updates.
- **Return results in key order, same length.** The batch function must return one item (or an
  error) per key, in the same order as the keys.
- **Batch at the data layer, not only in GraphQL.** A list field such as `Author.books` needs a
  loader keyed by author ID that returns a list per key.
- Equivalents: Hot Chocolate has built-in DataLoaders (GreenDonut, with a source generator),
  Strawberry ships `strawberry.dataloader.DataLoader`, and Go projects usually add a dataloader
  package. Only the Node and Python versions were run for this page.

## Pagination

| | Offset (`limit`, `offset`) | Cursor (`first`, `after`) |
| --- | --- | --- |
| Jump to page N | Yes | No |
| Stable when rows are inserted or deleted | No, rows shift and repeat | Yes |
| Cost on deep pages | Database still scans skipped rows | Seek on an index, constant cost |
| Good for | Admin tables with page numbers | Feeds, infinite scroll, sync |

The Relay connection spec is the common convention for cursor pagination:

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

- Clients pass `endCursor` back as `after` to get the next page (`last` and `before` go backwards).
- Make cursors opaque (for example base64 of the sort key and ID) so you can change them later.
- Cap `first` on the server (for example 100). An uncapped `first` is a denial-of-service hole.
- `totalCount` can be expensive on large tables. Make it nullable and optional.

## Errors

There are two kinds of errors, and they look different on the wire:

| Kind | When | Response | HTTP status seen in the tests |
| --- | --- | --- | --- |
| Request error | Parse or validation fails, depth or cost limit hit | `errors` only, no `data` or `data: null` | Depends on the server and the `Accept` header, see the next table |
| Field error | A resolver throws or returns null for a non-null field | `data` with nulls plus `errors` with `path` | Yoga 200 (with or without `Accept: application/graphql-response+json`) |

The same invalid query `{ books { isbn } }` (`isbn` does not exist) sent with three `Accept` values:

| Server | No `Accept` header | `Accept: application/json` | `Accept: application/graphql-response+json` |
| --- | --- | --- | --- |
| GraphQL Yoga 6.2.1 | 200, `application/json` | 200, `application/json` | 400, `application/graphql-response+json` |
| Hot Chocolate 16.8.3 | 400, `application/graphql-response+json` | 200, `application/json` | 400, `application/graphql-response+json` |
| gqlgen v0.17.98 | 422, `application/json` | not tested | not tested |

The legacy `application/json` media type answers 200 because old clients treat any non-2xx status as
a transport failure and never read the body. The GraphQL over HTTP spec recommends 422 for
validation failures and 400 only when the JSON body or the document cannot be parsed; gqlgen follows
that, while Yoga and Hot Chocolate use 400 for validation failures. Clients should read the `errors`
array, not only the status code. The Yoga request:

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

The same request without the `Accept` header returned the same body with `HTTP/1.1 200 OK` and
`Content-Type: application/json; charset=utf-8`.

### Null propagation

When a non-null field fails, its null moves up to the nearest nullable parent. The test below
(graphql-js 17.1.0, in-process) adds a sixth book, `{ id: '6', title: 'Orphan', authorId: '99' }`,
to the five seed books, and makes `Book.author` throw when the author does not exist. Book 6 is at
list index 5, hence `path: ["books", 5, "author"]`. `Book.author` is `Author!`, `books` is
`[Book!]!`, and `data` itself is nullable, so one bad author wipes the whole response:

```json
{"errors":[{"message":"Author 99 missing","locations":[{"line":1,"column":17}],"path":["books",5,"author"]}],"data":null}
```

Non-null is a promise to clients and makes their code simpler, but each `!` widens the blast radius
of one failure. Use non-null for fields that cannot fail independently (IDs, scalars already loaded
with the parent) and keep fields that call other services nullable.

### Domain errors as results

Exceptions in `errors` are fine for unexpected failures. For expected outcomes (validation failed,
not found, not allowed), the union result pattern from the mutation section is easier for clients:
the possible outcomes are typed, show up in code generation and are visible in the schema. Also note
how implementations differ: the Hot Chocolate example returns `null` with no error for a missing book
because its resolver returns null, while the Yoga example throws `NOT_FOUND`. Decide on one
convention per API.

## Security and production

A single GraphQL request can ask for a lot of work. Treat every operation as untrusted code.

| Risk | Control |
| --- | --- |
| Deeply nested queries (`author { books { author { books ... } } }`) | Maximum depth |
| Wide or list-heavy queries | Cost or complexity analysis, multiplied by `first` and list sizes |
| Alias abuse (`a1: book(id: 1) a2: book(id: 2) ...` thousands of times) | Limit aliases and fields per operation; cost analysis catches it too |
| Batching attacks (an array of 1,000 operations in one HTTP request, for example password guessing) | Disable array batching or cap its size; rate limit per operation, not per request |
| Slow resolvers | Request timeout and a cancellation token passed to the database |
| Schema discovery | Disable introspection and "did you mean" suggestions in production |
| Arbitrary operations | Trusted documents (persisted operations allowlist) for first-party clients |
| Data leaks through nested fields | Authorization on fields and in the domain layer, not only at the endpoint |
| CSRF | No mutations over GET; reject simple-request content types |
| Abuse and scraping | Rate limits based on cost, stored in Redis |

The test query below nests six levels: `books`, `author`, `books`, `author`, `books`, `title`.

```graphql
{ books { author { books { author { books { title } } } } } }
```

Real rejection from Hot Chocolate 16.8.3 with `AddMaxExecutionDepthRule(5)`, HTTP 400 (no `Accept`
header, so Hot Chocolate used `application/graphql-response+json`):

```json
{"errors":[{"message":"The GraphQL document has an execution depth of 6 which exceeds the max allowed execution depth of 5.","locations":[{"line":1,"column":1}],"extensions":{"allowedExecutionDepth":5,"detectedExecutionDepth":6}}]}
```

Real rejection from gqlgen v0.17.98 with `extension.FixedComplexityLimit(5)` for the same query
(HTTP 200, `data` is null):

```json
{"errors":[{"message":"operation has complexity 6, which exceeds the limit of 5","extensions":{"code":"COMPLEXITY_LIMIT_EXCEEDED"}}],"data":null}
```

Real rejection from Strawberry 0.349.0 with `QueryDepthLimiter(max_depth=4)` (HTTP 200):

```json
{"data":null,"errors":[{"message":"'anonymous' exceeds maximum operation depth of 4","locations":[{"line":1,"column":45}]}]}
```

Depth is not counted the same way everywhere. Strawberry counts the top-level field as depth 0, so
with `max_depth=5` it ran this query and returned the full data; Hot Chocolate counts it as 1 and
rejects it at 5. Test your limit with a real query instead of trusting the number.

Notes:

- **Disabling introspection is not real security.** It hides the schema from casual browsing, but
  error suggestions, client bundles and tools that guess field names can rebuild most of it. Real
  protection is authorization, cost limits and trusted documents.
- **Trusted documents vs APQ.** Trusted documents (persisted operations) register every operation
  at build time; the server only runs known hashes, which blocks arbitrary queries from your
  first-party clients. Automatic Persisted Queries (APQ) only save bandwidth: any client can register
  any query. The gqlgen `init` scaffold enables APQ and introspection by default; review both before
  production.
- **Authorize at the field or domain level.** A query can reach the same object through many paths
  (`node(id:)`, `search`, `author.books`). Check permissions where the data is loaded, not only on
  `Query` fields.
- **CSRF.** A GET request or a `multipart/form-data` or `application/x-www-form-urlencoded` POST can
  be a CORS "simple request" that browsers send cross-site without a preflight. Never run mutations
  over GET, and require `Content-Type: application/json` or a custom header (for example
  `GraphQL-Require-Preflight`) on other requests, including file uploads.
- **Rate limit by cost.** Counting HTTP requests means nothing when one request can be cheap or very
  expensive. Charge each operation its computed cost against a per-client budget. The Redis sliding
  window and token bucket patterns in [Rate limiting and locks](/docs/redis/rate-limiting-and-locks)
  work well for this.
- **Logging.** Log the operation name, document hash, cost and duration. Do not log variables by
  default; they often contain personal data.

## Caching and performance

- **POST is not cached by browsers or CDNs.** GraphQL over HTTP allows GET for queries. GET plus a
  persisted query hash gives short, cacheable URLs (`/graphql?extensions=...` with the hash instead
  of the full document) that CloudFront or another CDN can cache with normal `Cache-Control` headers.
- **Response caching** on the server (whole responses or per field, for example Apollo's
  `@cacheControl` hints) only works for public or per-user keyed data. Personal data needs the user
  in the cache key or no shared cache at all.
- **Resolver-level caching** is often the best trade: cache expensive lookups in Redis behind the
  DataLoader. See [Redis overview](/docs/redis/overview).
- **Parsed document caching.** Parsing and validating the same document on every request is wasted
  CPU. gqlgen's scaffold keeps an LRU cache of 1,000 parsed documents; Hot Chocolate and Yoga cache
  too.
- **Normalized client caches.** Apollo Client, Relay and urql (with Graphcache) store objects by
  `__typename` and `id`, so a mutation that returns the updated object refreshes every view of it.
  This only works if every object type has a stable `id`.
- **`@defer` and `@stream`** let a server send the slow parts of a response later. They are still an
  RFC and are not in the September 2026 spec. graphql-js 17 (as an experimental execute function),
  Hot Chocolate and Apollo have experimental support. Do not build a public contract on them yet.

## Federation and composite schemas

When several teams own parts of one graph, federation lets each team run its own subgraph while a
router presents a single schema to clients.

- **Apollo Federation v2** is the most widely deployed approach. Subgraphs mark shared entities with
  `@key`, the composition step builds a supergraph, and the router plans each query across
  subgraphs.
- **The GraphQL Composite Schemas spec** is a vendor-neutral working draft from the GraphQL
  Foundation, with contributors including Apollo, ChilliCream and The Guild. It uses directives such
  as `@lookup`. Hot Chocolate Fusion implements it. It is not a released edition yet.

When not to federate:

- One team, or a few services that change together. A single modular schema in one server is much
  simpler.
- No shared entities across services. Separate APIs are fine.
- You cannot run composition checks in CI. Without them, one subgraph deploy can break the whole
  graph.

Federation adds a router to operate, a query planning step on every request and N+1 across network
hops between subgraphs. Earn it with real organizational need.

## AWS AppSync

AWS AppSync is the managed GraphQL service on AWS. You upload a schema, attach resolvers (JavaScript
resolvers on the `APPSYNC_JS` runtime, or older VTL mapping templates) and connect data sources such
as DynamoDB, Lambda, OpenSearch Service, relational databases on Amazon RDS, EventBridge and HTTP
endpoints. It handles authorization (API key, IAM, Amazon Cognito user pools, OpenID Connect,
Lambda authorizers), real-time GraphQL subscriptions over WebSocket, optional server-side caching,
private APIs and AWS WAF integration. Merged APIs combine several source APIs into one. AppSync
Events is a separate, non-GraphQL WebSocket pub/sub API.

AppSync is available in **ap-east-1 (Hong Kong)** and in **ap-southeast-1 (Singapore)**: the AWS
General Reference lists `appsync.ap-east-1.amazonaws.com`, `appsync-api.ap-east-1.amazonaws.com` and
`appsync-realtime-api.ap-east-1.amazonaws.com` (checked December 2026). With IAM auth you can grant
access down to individual fields:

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

Pick AppSync when your data already lives in DynamoDB or Lambda and you want managed auth and
subscriptions. Pick a self-hosted server (on ECS, EKS or Lambda) when you need DataLoader-style
batching in your own code, a specific library feature, or portability. No AppSync API was deployed
for this page.

## Servers in C#, Node.js, Python and Go

Each server implements the same schema and answers the same query:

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

All four returned this exact JSON (one line, wrapped here for reading):

```json
{"data":{"books":[
  {"id":"1","title":"A Wizard of Earthsea","author":{"name":"Ursula K. Le Guin"}},
  {"id":"2","title":"The Left Hand of Darkness","author":{"name":"Ursula K. Le Guin"}},
  {"id":"3","title":"Stories of Your Life and Others","author":{"name":"Ted Chiang"}},
  {"id":"4","title":"Exhalation","author":{"name":"Ted Chiang"}},
  {"id":"5","title":"The Three-Body Problem","author":{"name":"Liu Cixin"}}]}}
```

`q1.json` holds the request body: `{"query":"query BooksWithAuthors { books { id title author { name } } }"}`.

### C# with Hot Chocolate

```powershell
dotnet new web -n BooksApi -f net10.0
cd BooksApi
dotnet add package HotChocolate.AspNetCore --version 16.8.3
```

`Program.cs` (code-first, complete):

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

`GetBooks` becomes the `books` field, nullable reference types decide `!`, and `[GraphQLIgnore]`
keeps `AuthorId` out of the schema. The generated SDL (trimmed):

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

### Node.js with GraphQL Yoga

```powershell
npm init -y
npm pkg set type=module
npm install graphql@17.1.0 graphql-yoga@6.2.1 dataloader@2.2.3
```

`schema.js` (complete, including a fake data layer that logs every "SQL" call):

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

`server.js`:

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

With the `Accept` header, Yoga 6.2.1 answered the partial `TwoBooks` result with
`Content-Type: application/graphql-response+json; charset=utf-8` and HTTP 200 (not 294). Without it,
the content type is `application/json`.

### Python with Strawberry

```powershell
C:\Python314\python.exe -m venv .venv
.venv\Scripts\python -m pip install "strawberry-graphql[asgi]==0.349.0" uvicorn==0.58.0
```

`books.py` (code-first, the full schema, with a DataLoader for `Book.author` and a depth limit):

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

`server.py`:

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

Running the same query in-process with `await schema.execute(...)` printed the same data and
`2 queries: ['SELECT * FROM books', 'SELECT * FROM authors WHERE id IN (1, 2, 3)']`.
`schema.as_str()` printed the same three types as the shared SDL above, and
`{ book(id: "4") { title author { name books { title } } } }` returned Exhalation, Ted Chiang and
both of his books.
`author_id` is `strawberry.Private`, so it is usable in resolvers but not exposed in the schema.

### Go with gqlgen

gqlgen is schema-first: you write `.graphqls` files and it generates the Go server code and
resolver stubs.

```powershell
go mod init example.com/books
go get -tool github.com/99designs/gqlgen@v0.17.98
go tool gqlgen init
# edit graph/schema.graphqls, add graph/model/model.go, set autobind in gqlgen.yml
go tool gqlgen generate
```

`graph/model/model.go` (hand-written so `AuthorID` stays internal):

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

`gqlgen.yml` points `autobind` at that package, so gqlgen uses these structs and generates a
resolver for `Book.author` because the struct has no `Author` field:

```yaml
autobind:
  - example.com/books/graph/model
```

`graph/schema.resolvers.go`, after filling in the generated stubs (excerpt):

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

`server.go` from the scaffold, with the resolver seed and a complexity limit added (excerpt):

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

The default complexity of a field is 1 plus its children, so `BooksWithAuthors` costs 5 and passes,
while the six-level query in the security section costs 6 and is rejected.

### Versions used

| Component | Version |
| --- | --- |
| .NET SDK | 10.0.403 |
| HotChocolate.AspNetCore | 16.8.3 |
| Node.js | 24.22.1 |
| graphql (graphql-js) | 17.1.0 |
| graphql-yoga | 6.2.1 |
| dataloader | 2.2.3 |
| Python | 3.14.6 |
| strawberry-graphql | 0.349.0 (graphql-core 3.3.2, uvicorn 0.58.0) |
| Go | 1.27.5 |
| gqlgen | v0.17.98 |

## Testing GraphQL APIs

- **Execute operations in-process.** No HTTP server is needed: Hot Chocolate has
  `IRequestExecutor.ExecuteAsync`, graphql-js has `graphql()`, Strawberry has `schema.execute`, and
  gqlgen ships a `client` package for tests. These tests are fast enough to run on every save.
- **Snapshot the schema.** Commit the SDL and fail the build when it changes unexpectedly. A schema
  diff in a pull request is the easiest way to catch a breaking change.
- **Test the limits.** Keep one test that proves deep or expensive queries are rejected, so a
  refactor cannot silently drop the rule.
- **Check breaking changes against real usage.** Schema registries (Apollo GraphOS, Hive,
  graphql-inspector) compare a new schema with the operations clients actually send.

The Hot Chocolate test project for the C# server (xUnit 2.9.3):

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

Write the failing test first, as in [Test-driven development](/docs/software-design/test-driven-development).
For GraphQL that usually means a test operation and its expected JSON.

## Pitfalls

- **Building a GraphQL layer that mirrors your database tables.** Design the schema around client use
  cases. Exposing every table and column makes the schema hard to change and easy to abuse.
- **No DataLoader.** The N+1 problem does not show up in development with five rows. It shows up in
  production with 100 rows per page and nested lists.
- **A process-wide DataLoader.** Results leak between users and go stale. Create loaders per request.
- **Non-null everywhere.** One failing nested field turns the whole response into `data: null`.
- **Expecting HTTP status codes to tell the truth.** A 200 can still contain errors. Clients and
  monitoring must read the `errors` array.
- **Shipping without limits.** Depth, cost, page size, alias count, batch size and timeout should
  all be set before the first public release.
- **Relying on disabled introspection.** It is an obscurity measure. Use trusted documents and
  authorization.
- **Checking authorization only on top-level fields.** Nested paths reach the same data.
- **Versioning with `v2` types everywhere.** Add new fields, deprecate old ones with a reason, watch
  field usage, then remove.
- **Federating too early.** A router and composition pipeline cost more than they save for one or
  two teams.

## Checklist

- [ ] The schema is designed from client use cases and its SDL is committed and reviewed.
- [ ] Every object type that clients cache has a stable `id`.
- [ ] Lists use cursor pagination with a server-side cap on `first`.
- [ ] DataLoaders are created per request for every relationship field.
- [ ] Nullability is chosen on purpose; fields that call other services are nullable.
- [ ] Expected domain errors are typed results; unexpected errors use `extensions.code`.
- [ ] Depth, cost, alias, batch and timeout limits are configured and covered by tests.
- [ ] Introspection and field suggestions are off in production, and first-party clients use trusted
  documents.
- [ ] Authorization runs where data is loaded, not only on root fields.
- [ ] Mutations are rejected over GET, and simple-request content types need a preflight header.
- [ ] Rate limits are based on operation cost.
- [ ] Logs carry operation name, document hash, cost and duration, without variables.
- [ ] Schema snapshot and in-process operation tests run in CI.

## References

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
