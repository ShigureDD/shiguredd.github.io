---
sidebar_position: 5
description: Protobuf vs JSON in practice with C# and .NET 10, covering the wire format, measured size and speed, schema evolution rules, field presence, the ProtoJSON mapping, gRPC JSON transcoding and when to pick each format.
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

# Protobuf vs JSON

JSON is text that any tool can read. Protocol Buffers (Protobuf) is a compact binary format that needs a `.proto` schema to decode. Picking one is a trade between reach and efficiency. It is also a trade between two different sets of compatibility rules, and that part bites people more often than the byte counts.

This page compares them with a small C# lab on .NET 10. Every number and output block below comes from that lab unless it says otherwise.

## TL;DR

| Question | Protobuf | JSON |
| --- | --- | --- |
| Payload | Binary, small | Text, human readable |
| Schema | Required (`.proto`) | Optional (OpenAPI, JSON Schema) |
| Browser support | Needs gRPC-Web and a proxy, or JSON transcoding | Native |
| Debugging | Needs the schema and a tool | `curl` and your eyes |
| Rename a field | Safe in binary | Breaking |
| Renumber a field | Breaking | Not applicable |
| Add a field, old reader | Ignored and preserved | Ignored by default in System.Text.Json, rejected by default in ProtoJSON |
| 64-bit integers | Exact | Lose precision in JavaScript above 2^53 |
| Size in the lab (raw) | 384 bytes | 1,204 bytes |
| Deserialize in the lab | 907 ns | 5,660 ns |

Use Protobuf for service-to-service calls you control on both ends, high-volume events and mobile clients on slow links. Use JSON for public APIs, browser clients, config files, logs and anything a human reads. If you need both, keep one `.proto` contract and expose JSON through gRPC JSON transcoding.

## What each format is

**JSON** is a text format defined by RFC 8259. It has objects, arrays, strings, numbers, booleans and `null`. Field names travel with every message. RFC 8259 requires UTF-8 when JSON is exchanged between systems that are not part of a closed ecosystem.

**Protobuf** is a language-neutral way to serialize structured data. You describe messages in a `.proto` file, and a code generator (`protoc`, or `Grpc.Tools` in .NET) creates classes for each language. On the wire only field numbers and values travel, never field names. The Protobuf overview also lists where it fits badly. It does not compress messages, it is not self-describing, it is not a formal standard of any organization, and it is a poor fit for data larger than a few megabytes.

## The lab

The lab is a .NET 10 console app with `Google.Protobuf` 3.37.1, `Grpc.Tools` 2.86.0 and `BenchmarkDotNet` 0.15.8. JSON uses System.Text.Json with source generation. The contract is an order with 20 lines.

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

The project file adds the `.proto` files to a `Protobuf` item group. `Grpc.Tools` generates the C# classes into `obj` at build time, so you never check generated code in. `GrpcServices="None"` generates messages only, without gRPC client or server stubs.

```xml
<ItemGroup>
  <PackageReference Include="Google.Protobuf" Version="3.37.1" />
  <PackageReference Include="Grpc.Tools" Version="2.86.0" PrivateAssets="All" />
</ItemGroup>

<ItemGroup>
  <Protobuf Include="Protos\*.proto" GrpcServices="None" />
</ItemGroup>
```

The JSON side uses plain records and a source-generated context. Source generation moves the reflection work to compile time. Microsoft lists better performance, lower private memory use and trimming support as the benefits.

```csharp
public record OrderLineDto(string Sku, int Quantity, long UnitPriceCents);

public record OrderDto(long Id, string CustomerId, DateTimeOffset CreatedAt, string Status, List<OrderLineDto> Lines, string? Note);

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase,
    DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull)]
[JsonSerializable(typeof(OrderDto))]
public partial class AppJsonContext : JsonSerializerContext;
```

Serializing and parsing look like this on each side.

```csharp
// Protobuf
byte[] pb = order.ToByteArray();
Order fromPb = Order.Parser.ParseFrom(pb);

// System.Text.Json with source generation
byte[] json = JsonSerializer.SerializeToUtf8Bytes(dto, AppJsonContext.Default.OrderDto);
OrderDto? fromJson = JsonSerializer.Deserialize(json, AppJsonContext.Default.OrderDto);
```

## How Protobuf encodes a message

A message on the wire is a series of records. Each record starts with a tag, which is a varint computed as `(field_number << 3) | wire_type`. There are six wire types.

| ID | Name | Used for |
| --- | --- | --- |
| 0 | `VARINT` | `int32`, `int64`, `uint32`, `uint64`, `sint32`, `sint64`, `bool`, `enum` |
| 1 | `I64` | `fixed64`, `sfixed64`, `double` |
| 2 | `LEN` | `string`, `bytes`, embedded messages, packed repeated fields |
| 3 | `SGROUP` | Group start (deprecated) |
| 4 | `EGROUP` | Group end (deprecated) |
| 5 | `I32` | `fixed32`, `sfixed32`, `float` |

A varint uses 1 to 10 bytes, with small values using fewer bytes. The lab prints the bytes for a one-field message `message Test1 { int32 a = 1; }` and a `sint32` variant.

```text
Test1 a=150    : 089601
Test1 a=0      : '' (0 bytes)
Test1 a=-1     : 08ffffffffffffffffff01 (11 bytes)
Signed a=-1    : 0801 (2 bytes)
```

What the output shows:

- `08` is the tag. Field 1, wire type 0, gives `(1 << 3) | 0 = 8`. `96 01` is 150 as a varint.
- A field at its default value is not written at all. An empty `Test1` is 0 bytes.
- A negative `int32` always takes 10 bytes for the value, because it is sign-extended to 64 bits. If a field is often negative, use `sint32` or `sint64`. They use ZigZag encoding, so `-1` becomes `1` and fits in one byte.
- Field numbers 1 to 15 take one byte for the tag. Numbers 16 to 2047 take two. Give the hottest fields the low numbers.

In proto3, repeated scalar numeric fields use packed encoding by default, so a list of numbers is one `LEN` record instead of one record per item.

Two more wire rules matter for design:

- **Last one wins.** If a scalar field appears twice, the parser keeps the last value. Embedded messages are merged.
- **The bytes are not canonical.** Field order is not guaranteed and the default serialization is not deterministic. The dos and don'ts page warns that stability is not guaranteed across binaries or builds. Do not hash serialized bytes or use them as cache keys.

## Size

The same 20-line order in three encodings. ProtoJSON is the official JSON mapping of the Protobuf message, produced by `JsonFormatter.Default`.

```text
format                     raw    gzip  brotli
Protobuf binary            384     192     162
System.Text.Json          1204     267     200
ProtoJSON                 1426     295     229
```

What the numbers show:

- Raw, Protobuf is about a third of the size of System.Text.Json. Field names and digits as text are most of the difference.
- Compression narrows the gap a lot. With Brotli the difference is 162 bytes against 200. If your traffic already goes through HTTP compression, the size win is smaller than the raw numbers suggest.
- ProtoJSON is bigger than the hand-written DTO. It writes `int64` values as quoted strings and enum names in full (`ORDER_STATUS_PAID`).

Microsoft's gRPC comparison page says a gRPC message is "always smaller" than the equivalent JSON. The Protobuf JSON guide is more careful and says binary is smaller "except in rare cases". A message of mostly long strings gains little, because strings are stored as UTF-8 in both formats.

## Speed

BenchmarkDotNet results for the same order. This is one laptop (Intel Core Ultra X7 368H, Windows 11, .NET 10.0.14), 3 warmup and 10 measured iterations.

| Method | Mean | Allocated |
| --- | ---: | ---: |
| Serialize Protobuf | 636.2 ns | 472 B |
| Serialize JSON | 1,086.5 ns | 1,232 B |
| Deserialize Protobuf | 907.3 ns | 2,632 B |
| Deserialize JSON | 5,660.4 ns | 5,016 B |

What the numbers show:

- Serialization is about 1.7 times faster with Protobuf. Deserialization is about 6 times faster.
- JSON deserialization does the most work. It parses text, matches property names, converts digits and the timestamp string, and here also binds through record constructors.
- Protobuf deserialization still allocates. It creates a `Timestamp`, 20 `OrderLine` objects and their strings.
- One order takes microseconds either way. The format rarely matters for a request that also hits a database. It matters for high-volume streams, fan-out and CPU-bound gateways.

Treat these numbers as an example, not a law. Benchmark your own payloads before you switch formats for speed.

## Schema evolution

This is where the two formats differ most. The rules are almost opposite.

| Change | Protobuf binary | ProtoJSON | Plain JSON (System.Text.Json) |
| --- | --- | --- | --- |
| Rename a field | Safe, names are not on the wire | Breaking | Breaking |
| Change a field number | Breaking | Safe, but discouraged | Not applicable |
| Add a field, old reader | Kept as an unknown field | Parse error by default | Ignored and dropped |
| Remove a field | Safe if you reserve the number | Parse error for old data | Ignored |
| `int32` to `int64` | Compatible on the wire | Compatible | Depends on the reader |
| `bool` to `int32` | Compatible on the wire | Not compatible | Not compatible |

The lab tests a round trip through an old reader. A `ProductV2` with a new `price_cents` field goes to a service that only knows `ProductV1`. The old service changes the name and sends the message back.

```text
Binary: V1 edited name, V2 sees name='Coffee mug' priceCents=1299
JSON:   V1 edited name, V2 sees name='Coffee mug' priceCents=0
JSON:   V1 re-serialized as {"sku":"SKU-1","name":"Coffee mug"}
```

With Protobuf binary, the old code keeps the unknown field 3 and writes it back, so `priceCents` survives. With plain JSON DTOs, System.Text.Json ignores the unknown property and drops it on the way out. The price silently becomes 0. In System.Text.Json you can keep unknown properties with `[JsonExtensionData]`, but you have to remember to add it.

Rules that keep a Protobuf contract safe:

- Never reuse a field number. Reusing one can corrupt data or leak it into the wrong field.
- When you delete a field, reserve its number and its name. Reserving the name keeps ProtoJSON and text format parsing working.
- Do not change a field's type, even when the wire allows it. It is hard to roll out safely.
- Add new enum values freely in binary. An old binary reader keeps an unknown value as its number. An old ProtoJSON reader fails on the new name, or reads it as the zero value with `WithIgnoreUnknownFields(true)`. Start every enum with a zero value named `..._UNSPECIFIED`.
- Field numbers go from 1 to 536,870,911. Numbers 19,000 to 19,999 are reserved for the Protobuf implementation.

```protobuf
message Product {
  reserved 4, 7 to 9;
  reserved "legacy_code";

  string sku = 1;
  string name = 2;
  int64 price_cents = 3;
}
```

## Field presence and default values

In proto3, a plain scalar field has implicit presence. If it holds its default value (0, empty string, false), it is not written, and the reader cannot tell "set to 0" from "not sent". Add `optional` when that difference matters. The Protobuf team recommends `optional` for proto3 unless you have a reason not to, and proto3 `optional` has worked without an experimental flag since protoc 3.15.

The generated C# class gives an `optional` field a `HasXxx` property and a `ClearXxx()` method. The lab checks `optional string note = 6;`.

```text
HasNote=False Note=''
HasNote=True after setting empty string, size=2
HasNote=False after ClearNote, size=0
```

An empty string is now sent (2 bytes, tag plus length 0) because it was set on purpose. Message-type fields such as `created_at` always have presence. Check them for `null` in C#.

JSON has the opposite habit. A missing property, `null` and a default value are three different things on the wire, and each serializer picks its own defaults. Decide on one rule per API and write it down.

## ProtoJSON, the official JSON mapping

Protobuf defines its own JSON format, ProtoJSON. In C# you use `JsonFormatter` and `JsonParser` from `Google.Protobuf`. The lab formats an order whose `id` is 2^53 + 1.

```text
ProtoJSON: { "id": "9007199254740993", "customerId": "c-42", "createdAt": "2026-12-30T07:00:00Z", "status": "ORDER_STATUS_PAID", "lines": [ { "sku": "SKU-1", "quantity": 2, "unitPriceCents": "1999" } ] }
ProtoJSON defaults: { "sku": "", "quantity": 0, "unitPriceCents": "0" }
Parsed snake_case name: id=9007199254740993 customerId=c-42
Unknown JSON field: Unknown field: coupon
Lenient parser id=1
```

The mapping rules visible here:

| Protobuf | ProtoJSON |
| --- | --- |
| Field name `customer_id` | `customerId` (lowerCamelCase). Parsers accept both names. `json_name` overrides it. |
| `int64`, `uint64`, `fixed64` | Decimal string, so large values keep full precision. Parsers accept a number or a string. |
| `enum` | The value name as written in the `.proto`. Parsers also accept the number. |
| `bytes` | Base64 with padding |
| `Timestamp` | RFC 3339 string in UTC, for example `2026-12-30T07:00:00Z` |
| `Duration` | A string such as `"1.5s"`. This is not the RFC 3339 duration format. |
| Wrapper types | The wrapped value, and `null` is allowed |
| Default values | Omitted for fields without presence, unless you turn on `WithFormatDefaultValues(true)` |
| Unknown fields | Rejected by default. `JsonParser.Settings.Default.WithIgnoreUnknownFields(true)` ignores them. |

The quoted `int64` is a feature. JSON numbers are IEEE 754 doubles in JavaScript, and RFC 8259 only promises exact agreement for integers between -(2^53)+1 and 2^53-1. Node shows what happens to the same id as a bare number.

```js
const text = '{"id":9007199254740993}';
console.log(JSON.parse(text).id);
console.log(Number.MAX_SAFE_INTEGER);
```

```text
9007199254740992
9007199254740991
```

The id silently changed by one. Any JSON API that sends database ids or money in minor units as 64-bit integers should send them as strings, or keep them below 2^53.

The Protobuf JSON guide is direct about the cost. ProtoJSON "is not as efficient as binary wire format and never will be", it does not support unknown fields, and it puts names into the payload, which makes renames hard. Use it at the edge, not as your internal wire format.

## Serving both: gRPC JSON transcoding

ASP.NET Core can expose one gRPC service as a REST-style JSON API too. Add the `Microsoft.AspNetCore.Grpc.JsonTranscoding` package, annotate each method with a `google.api.http` rule and call `AddJsonTranscoding()`. It needs .NET 7 or later. The lab runs this on .NET 10 with `Grpc.AspNetCore` 2.85.0 and the transcoding package 10.0.16.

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

`IncludeHttpRuleProtos` supplies `google/api/annotations.proto` and `google/api/http.proto` at build time. The `id` field on the request is bound from the route.

The lab called `GET /v1/orders/9007199254740993` and `GET /v1/orders/0`, first with default settings, then with `WriteInt64sAsStrings = true`.

```text
INT64_STRINGS=0 id=9007199254740993 -> {"id":9007199254740993,"customerId":"c-42","totalCents":4097}
INT64_STRINGS=0 id=0 -> {"id":0,"customerId":"","totalCents":0}
INT64_STRINGS=1 id=9007199254740993 -> {"id":"9007199254740993","customerId":"c-42","totalCents":"4097"}
INT64_STRINGS=1 id=0 -> {"id":"0","customerId":"","totalCents":"0"}
```

The ASP.NET Core defaults differ from the ProtoJSON spec in two ways. `int64` is written as a JSON number, because `WriteInt64sAsStrings` defaults to `false`. Default values are written, because `IgnoreDefaultValues` defaults to `false`. A JavaScript client reading the first response gets the wrong id. Set `WriteInt64sAsStrings = true` on any public API with 64-bit ids. Transcoding supports unary and server streaming calls only. Server streaming is sent as line-delimited JSON.

## .NET types that need care

| .NET type | Protobuf | Note |
| --- | --- | --- |
| `decimal` | No native type | Use a custom message such as `DecimalValue { int64 units = 1; sfixed32 nanos = 2; }`. It keeps 9 decimal places, which is not the full range of `decimal`. Money in minor units as `int64` is simpler. |
| `DateTime`, `DateTimeOffset` | `google.protobuf.Timestamp` | UTC only. Convert with `Timestamp.FromDateTimeOffset` and `ToDateTimeOffset()`. `ToDateTime()` always returns `DateTimeKind.Utc`. |
| `TimeSpan` | `google.protobuf.Duration` | `Duration.FromTimeSpan` and `ToTimeSpan()` |
| `int?`, `string?` | `optional` or wrapper types such as `Int32Value` | Wrappers map to nullable types in C# |
| `byte[]` | `bytes` | Generated as `ByteString` |
| `List<T>`, `Dictionary<K,V>` | `repeated`, `map` | Generated as `RepeatedField<T>` and `MapField<K,V>`, read-only properties, no `null` items |

Generated string and bytes setters throw `ArgumentNullException` on `null`. Map nullable DTO values to `optional` fields or wrappers instead of assigning `null`.

## Pitfalls

| Pitfall | Symptom | Fix |
| --- | --- | --- |
| Reusing a deleted field number | Old data parsed into the wrong field | `reserved` every deleted number and name |
| Renaming a field behind a JSON API | Old clients lose the value or fail to parse | Treat names as part of the contract once JSON is exposed |
| `int64` ids as JSON numbers | JavaScript clients see a different id | Send as strings. With transcoding, set `WriteInt64sAsStrings = true`. |
| Old service rewrites JSON it does not fully know | New fields silently reset | Use binary Protobuf between services, or `[JsonExtensionData]` |
| Hashing serialized Protobuf bytes | Cache misses or false changes across builds | Hash a canonical form of the data, not the bytes |
| Proto3 scalar used as "not set" | `0` and "missing" look the same | Use `optional` |
| Frequently negative `int32` | 10 bytes per value | Use `sint32` or `sint64` |
| Large blobs in messages | Memory spikes, 2 GiB hard limit | Stream or store the blob elsewhere and send a reference |
| Expecting browsers to call gRPC directly | Not possible | gRPC-Web with a proxy, or JSON transcoding |

## Decision checklist

- [ ] Do both ends deploy from code you own? If not, prefer JSON.
- [ ] Does a browser or third party call the API? If yes, expose JSON. Transcoding lets you keep one `.proto` contract.
- [ ] Is the payload large or the volume high enough that bytes and CPU show up in cost? If yes, Protobuf pays off. Measure with compression on.
- [ ] Will services at different versions relay messages? If yes, binary Protobuf keeps unknown fields. Plain JSON DTOs drop them.
- [ ] Do you send 64-bit integers to JavaScript? Send them as strings.
- [ ] Is every deleted Protobuf field reserved by number and name?
- [ ] Does every proto3 scalar where "not set" matters use `optional`?

## References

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
