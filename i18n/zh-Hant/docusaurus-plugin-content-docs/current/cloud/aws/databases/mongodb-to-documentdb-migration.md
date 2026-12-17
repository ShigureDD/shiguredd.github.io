---
sidebar_position: 1
description: 將 MongoDB 遷移至 Amazon DocumentDB 的實務手冊，涵蓋相容性檢查、遷移方案、連線設定、Singleton Client 與一致性驗證。
author: ShigureDD
tags:
  - AWS
  - DocumentDB
  - MongoDB
  - Migration
keywords:
  - DocumentDB migration
  - MongoClient singleton
  - connection pool
  - retryWrites
  - AWS DMS
  - parity check
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# 將 MongoDB 遷移至 Amazon DocumentDB

我曾將一個包含 **1,450 萬筆文件**的正式環境資料庫從 MongoDB 遷移至 Amazon DocumentDB，並在切換前驗證達到 **99.99% 一致性**。以下是實戰整理的操作手冊。

## 1. 先檢查相容性

DocumentDB 實作了 MongoDB **API**，但它並非真正的 MongoDB。部分運算子、索引類型與指令並不支援或行為有所差異。

- 對應用程式碼或 MongoDB profiler 日誌執行 [DocumentDB 相容性檢查工具](https://github.com/awslabs/amazon-documentdb-tools)。
- 特別留意 aggregation 階段、`$where` / JavaScript 執行、map-reduce、文字與地理空間索引（text / geospatial indexes）以及 collation。
- 選擇符合程式碼需求的 DocumentDB 引擎版本（MongoDB API 4.0 / 5.0 / 8.0）。[DocumentDB 8.0](https://docs.aws.amazon.com/documentdb/latest/devguide/release-notes.html) 新增 collation、views 與 text index v2，舊版本中曾是障礙的功能值得重新檢查。3.6 版已於 2026 年 3 月 30 日結束標準支援。

## 2. 選擇遷移方式

| 方式 | 停機時間 | 適用情境 |
| --- | --- | --- |
| `mongodump` / `mongorestore` | 需完全凍結寫入 | 小型資料集、簡單切換 |
| AWS DMS（全量載入 + CDC） | 數分鐘 | 大型資料集、線上運作系統（請先確認[支援的 DocumentDB 目標版本](https://docs.aws.amazon.com/dms/latest/userguide/CHAP_Target.DocumentDB.html)） |
| 自訂腳本（批次複製 + Change Streams） | 數分鐘 | 需精細控制資料轉換與驗證 |

對於線上系統：**先全量載入，接著持續複寫（CDC），最後短暫凍結寫入進行最終同步與切換。**

## 3. 關鍵連線設定

```text
mongodb://<user>:<password>@<cluster-endpoint>:27017/?tls=true&tlsCAFile=global-bundle.pem&replicaSet=rs0&readPreference=secondaryPreferred&retryWrites=false
```

- **預設啟用 TLS。** 請隨應用程式附上 AWS `global-bundle.pem` CA 憑證。
- **`retryWrites=false`。** 8.0.2 之前的 DocumentDB 引擎版本不支援可重試寫入，而新版驅動程式預設會開啟此選項。自 8.0.2 起（需搭配 query planner v3）已支援可重試寫入，但 `updateMany`、`deleteMany` 與交易內的寫入仍不會重試。詳見[功能差異](https://docs.aws.amazon.com/documentdb/latest/devguide/functional-differences.html)。
- **`readPreference=secondaryPreferred`** 可將讀取導向複本，保留主節點處理寫入。
- 連線至 **Cluster endpoint**，而非單一實例端點。

## 4. 每個 Process 共用單一 Client（Singleton）

最痛的 Bug 往往不在遷移過程，而是**連線耗盡（Connection exhaustion）**：程式碼不斷建立新的 `MongoClient` 實例而非重用，導致每個 Client 都開啟自己的連線池。DocumentDB 實例的連線上限與機型規格掛鉤，高負載下極易觸頂。

```ts
// mongo.ts - one MongoClient per Node.js process
import { MongoClient } from 'mongodb';

let client: MongoClient | undefined;

export async function getMongoClient(): Promise<MongoClient> {
  if (!client) {
    client = new MongoClient(process.env.MONGO_URI!, {
      maxPoolSize: 20,          // per process; sum across all pods/tasks must fit the instance limit
      minPoolSize: 2,
      maxIdleTimeMS: 60_000,
      retryWrites: false,
    });
    await client.connect();
  }
  return client;
}
```

在 NestJS 中請將 Client 註冊為 **Provider**，讓依賴注入共用單一實例；在 Lambda 中則於 **Handler 外部**建立，讓 Warm invocation 可以重用。

:::tip 連線池大小計算
`total connections = maxPoolSize x processes per container x containers`。在擴展容器數量**之前**，務必先核對總連線數是否低於實例上限。
:::

:::note 實例類型與儲存
較新的佈建實例類型以 Graviton 為主（例如 `db.r8g`、`db.r6g` 與可突增的 `db.t4g`），詳見[實例類型](https://docs.aws.amazon.com/documentdb/latest/devguide/db-instance-classes.html)與各類型的[連線上限](https://docs.aws.amazon.com/documentdb/latest/devguide/limits.html)。DocumentDB Serverless（引擎 5.0 以上）也是選項之一，其連線上限會隨目前 DCU 容量變動，因此請以最小容量來規劃連線池。對 I/O 密集的工作負載，I/O-Optimized 儲存（5.0 以上）不收取每次 I/O 費用；AWS 建議在 I/O 費用超過叢集總支出約 25% 時採用。
:::

## 5. 切換前驗證資料一致性

1. **各 Collection 筆數比對**：來源端 vs 目標端。
2. **抽樣雜湊比對**：隨機抽取 `_id`，將兩端文件的標準化 JSON 計算雜湊並比對。
3. **索引一致性**：確認索引與選項（unique、TTL、partial）相同。
4. **對新端點執行應用程式 Smoke tests**（涵蓋讀寫路徑）。
5. **解釋差異。** 在 99.99% 一致性下，剩餘差異應為可列舉的文件（例如同步窗口期間寫入的資料），逐一對帳即可。

## 6. 切換與回滾

- 凍結寫入、完成 CDC 同步、再次驗證後切換連線字串。
- 保留來源資料庫為唯讀狀態（不要立即刪除），直到在 DocumentDB 上穩定運行完整業務週期。
- 上線初期密切監控 `DatabaseConnections`、`CPUUtilization`、`BufferCacheHitRatio` 與慢查詢日誌（profiler）。

## 參考資料

- [Amazon DocumentDB 版本說明](https://docs.aws.amazon.com/documentdb/latest/devguide/release-notes.html)
- [Amazon DocumentDB 的 MongoDB 相容性](https://docs.aws.amazon.com/documentdb/latest/devguide/compatibility.html)
- [功能差異：Amazon DocumentDB 與 MongoDB](https://docs.aws.amazon.com/documentdb/latest/devguide/functional-differences.html)
- [以 Amazon DocumentDB 作為 AWS DMS 目標](https://docs.aws.amazon.com/dms/latest/userguide/CHAP_Target.DocumentDB.html)
- [以程式連線 Amazon DocumentDB（TLS）](https://docs.aws.amazon.com/documentdb/latest/devguide/connect_programmatically.html)
- [Amazon DocumentDB 執行個體類別](https://docs.aws.amazon.com/documentdb/latest/devguide/db-instance-classes.html)
- [Amazon DocumentDB 配額與限制](https://docs.aws.amazon.com/documentdb/latest/devguide/limits.html)
- [Amazon DocumentDB Tools（awslabs GitHub）](https://github.com/awslabs/amazon-documentdb-tools)
