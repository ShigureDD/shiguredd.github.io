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
  date: 2026/12/26 GMT+8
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

### 主控台步驟 {#console-dms-full-load-cdc}

以下步驟在 AWS DMS 主控台完成全量載入 + CDC。來源 MongoDB 必須是 replica set，因為 DMS 從 oplog 讀取變更。AWS 建議 oplog 至少保留 24 小時的變更。請先建立 DocumentDB 叢集，依照[連線設定的主控台步驟](#console-connection-string)取得叢集端點，並下載 `global-bundle.pem`。

1. 開啟 [AWS DMS 主控台](https://console.aws.amazon.com/dms/v2/)。在 Region 選擇器中選擇 **Asia Pacific (Hong Kong) ap-east-1**（亞太區域（香港）），與 DocumentDB 叢集使用相同 Region。
2. 在導覽窗格選擇 **Certificates**（憑證），再選擇 **Import certificate**。在 **Certificate identifier** 輸入 `docdb-cert`，在 **Import file** 選擇 `global-bundle.pem`，然後選擇 **Add new CA certificate**。
3. 選擇 **Replication instances**（複寫實例），再選擇 **Create replication instance**，並設定以下欄位。
   - 在 **Name** 輸入 `mongo-to-docdb`。
   - 在 **Instance class** 選擇 CPU、記憶體與網絡足以應付資料量的類別。
   - 在 **Engine version** 選擇 3.5.0 或以上。自 3.5.0 起，DMS 將 CDC 套用至 DocumentDB 的速度約為舊版的 20 倍。
   - 開啟 **High Availability**（高可用性）。AWS 建議使用 CDC 時開啟。
   - 在 **VPC** 與 **Replication Subnet Group** 選擇 DocumentDB 叢集所在的 VPC 與子網。
   - 取消勾選 **Publicly accessible**。主控台預設為可公開存取，而且建立後無法更改。
   - 在 **Advanced** 分頁的 **VPC Security group(s)**，選擇可經連接埠 27017 連線至 MongoDB 與 DocumentDB 叢集的安全群組。

   選擇 **Create replication instance**。
4. 選擇 **Endpoints**（端點），再選擇 **Create endpoint**，建立來源端點。
   - 在 **Endpoint type** 選擇 source。在 **Endpoint identifier** 輸入 `mongodb-source`。在 **Source engine** 選擇 MongoDB。
   - 在 **Access to endpoint database** 選擇 **AWS Secrets Manager**，並輸入 **Secret ID** 與 **IAM role**。或選擇 **Provide access information manually**，並填寫 **Server name**、**Port**（`27017`）、**User name** 與 **Password**。
   - 將 **Authentication mode** 設為 password，**Authentication source** 設為 `admin`。將 **Metadata mode** 設為 document，並勾選 **_id as a separate column**。AWS 要求以 DocumentDB 為目標時使用 document 模式，而來源使用交易時必須啟用 `_id` 欄位。
   - 在 **Test endpoint connection (optional)** 選擇 VPC 與 `mongo-to-docdb`，然後選擇 **Run test**。測試成功後儲存端點。
5. 以相同方式建立目標端點。在 **Endpoint type** 選擇 target。在 **Endpoint identifier** 輸入 `docdb-target`。在 **Target engine** 選擇 Amazon DocumentDB。在 **Server name** 輸入叢集端點，在 **Port** 輸入 `27017`。在 **Secure Socket Layer (SSL) mode** 選擇 `verify-full`，並選取 `docdb-cert` 憑證。再次執行連線測試。
6. 選擇 **Database migration tasks**（資料庫遷移任務），再選擇 **Create task**。在 **Task configuration** 設定以下欄位。
   - 在 **Task identifier** 輸入 `mongo-to-docdb-cdc`。
   - 在 **Replication instance**、**Source database endpoint** 與 **Target database endpoint** 分別選擇 `mongo-to-docdb`、`mongodb-source` 與 `docdb-target`。
   - 在 **Migration type** 選擇 **Migrate existing data and replicate ongoing changes**。
7. 在 **Task Settings** 中，將 **Editing mode** 保持為 **Wizard**。
   - 若已預先建立 Collection 與索引，在 **Target table preparation mode** 選擇 **Do nothing**。請勿選擇 **Truncate**。DMS 不支援以 DocumentDB 為目標時在載入前截斷資料。
   - 若仍需建立次要索引，在 **Stop task after full load completes** 選擇 **Stop before applying cached changes**。DMS 不會代為建立次要索引。否則請選擇 **Don't stop**。
   - 勾選 **Enable CloudWatch logs**。
8. 在 **Table mapping** 中，將 MongoDB 資料庫名稱填入 schema 名稱，將 `%` 填入 table 名稱。保留 include 動作，然後選擇 **Add new selection rule**。DMS 將 MongoDB 資料庫視為 schema，將 Collection 視為 table。
9. 可選擇執行 **Premigration assessment**。在 **Migration task startup configuration** 選擇是否於建立後立即啟動任務，然後選擇 **Create task**。
10. 要檢查進度，請選擇該任務並開啟 **Table statistics** 分頁。每個 Collection 會由 Full load 轉為 Table completed，之後任務持續套用 CDC。凍結寫入前，請在 CloudWatch 確認任務的 `CDCLatencySource` 與 `CDCLatencyTarget` 維持在低水平。

主控台可讓您自行選擇複寫引擎版本。AWS CLI 若未指定版本，則使用最新的非 beta 版本。

## 3. 關鍵連線設定

```text
mongodb://<user>:<password>@<cluster-endpoint>:27017/?tls=true&tlsCAFile=global-bundle.pem&replicaSet=rs0&readPreference=secondaryPreferred&retryWrites=false
```

- **預設啟用 TLS。** 請隨應用程式附上 AWS `global-bundle.pem` CA 憑證。
- **`retryWrites=false`。** 8.0.2 之前的 DocumentDB 引擎版本不支援可重試寫入，而新版驅動程式預設會開啟此選項。自 8.0.2 起（需搭配 query planner v3）已支援可重試寫入，但 `updateMany`、`deleteMany` 與交易內的寫入仍不會重試。詳見[功能差異](https://docs.aws.amazon.com/documentdb/latest/devguide/functional-differences.html)。
- **`readPreference=secondaryPreferred`** 可將讀取導向複本，保留主節點處理寫入。
- 連線至 **Cluster endpoint**，而非單一實例端點。

### 主控台步驟 {#console-connection-string}

1. 開啟 [Amazon DocumentDB 主控台](https://console.aws.amazon.com/docdb)。在 Region 選擇器中選擇 **Asia Pacific (Hong Kong) ap-east-1**。
2. 在導覽窗格選擇 **Clusters**（叢集），再選擇叢集名稱。
3. 在 **Configuration** 分頁的 **Configurations and status** 區段，複製 **Cluster endpoint**，並用作上方字串中的 `<cluster-endpoint>`。請勿複製實例端點。
4. 在 **Connectivity & security** 分頁，複製供應用程式碼使用的連線字串。與上方字串比對，若缺少 `readPreference=secondaryPreferred` 與 `retryWrites=false`，請自行加入。
5. 要確認 TLS，請在 **Configuration** 分頁的 **Cluster details** 下記下 **Cluster parameter group**。在導覽窗格選擇 **Parameter groups**，再選擇該參數群組。在 **Cluster parameters** 中找到 `tls` 一列，**Values** 應為 `enabled`、`tls1.2+` 或 `tls1.3+`。
6. 預設參數群組（例如 `default.docdb5.0`）無法編輯。若要更改 `tls`，請建立自訂叢集參數群組，套用至叢集後再進行編輯。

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

### 主控台步驟 {#console-monitor-after-cutover}

1. 在 [Amazon DocumentDB 主控台](https://console.aws.amazon.com/docdb)（Region 為 **Asia Pacific (Hong Kong) ap-east-1**）選擇 **Clusters**。選擇叢集下的主要實例名稱，並開啟 **Monitoring**（監控）分頁。圖表可能需要數分鐘才會載入。
2. 若要逐一查看指標，請在相同 Region 開啟 [CloudWatch 主控台](https://console.aws.amazon.com/cloudwatch)。選擇 **Metrics**，再選擇 **DocDB**，然後選擇維度，例如 **Cluster Metrics**。勾選 `DatabaseConnections`、`CPUUtilization` 與 `BufferCacheHitRatio`。
3. 要啟用 profiler，請在 DocumentDB 主控台選擇 **Parameter groups**。若叢集使用預設參數群組，請選擇 **Create**。在 **New cluster parameter group name** 輸入名稱（例如 `docdb-migration-params`），在 **Family** 選擇與引擎版本相符的系列，然後選擇 **Create**。新參數群組建立後，請至少等待 5 分鐘才使用。
4. 開啟該自訂參數群組。選取 `profiler`，選擇 **Edit**，設為 `enabled`，然後選擇 **Modify cluster parameter**。以相同方式設定 `profiler_threshold_ms`。AWS 建議先以較高的門檻開始（例如 500 ms），因為過低的門檻可能拖慢高負載叢集。
5. 選擇 **Clusters**，點選叢集左側的按鈕，再選擇 **Actions** 及 **Modify**。在 **Cluster options** 選擇該自訂參數群組。在 **Log exports** 勾選 **Profiler logs**。選擇 **Continue**，在 **Scheduling of modifications** 選擇套用時間，然後選擇 **Modify cluster**。
6. 在 CloudWatch 主控台選擇 **Logs**，並開啟日誌群組 `/aws/docdb/yourClusterName/profiler`。每個實例的日誌位於其各自名稱之下。

若叢集由 Terraform 或 CloudFormation 管理，請改為在程式碼中修改參數群組與日誌匯出設定。在主控台修改會造成漂移（drift），下次 apply 時會被還原。

## 參考資料

- [Amazon DocumentDB 版本說明](https://docs.aws.amazon.com/documentdb/latest/devguide/release-notes.html)
- [Amazon DocumentDB 的 MongoDB 相容性](https://docs.aws.amazon.com/documentdb/latest/devguide/compatibility.html)
- [功能差異：Amazon DocumentDB 與 MongoDB](https://docs.aws.amazon.com/documentdb/latest/devguide/functional-differences.html)
- [以 Amazon DocumentDB 作為 AWS DMS 目標](https://docs.aws.amazon.com/dms/latest/userguide/CHAP_Target.DocumentDB.html)
- [以程式連線 Amazon DocumentDB（TLS）](https://docs.aws.amazon.com/documentdb/latest/devguide/connect_programmatically.html)
- [Amazon DocumentDB 執行個體類別](https://docs.aws.amazon.com/documentdb/latest/devguide/db-instance-classes.html)
- [Amazon DocumentDB 配額與限制](https://docs.aws.amazon.com/documentdb/latest/devguide/limits.html)
- [Amazon DocumentDB Tools（awslabs GitHub）](https://github.com/awslabs/amazon-documentdb-tools)
- [建立 AWS DMS 複寫實例](https://docs.aws.amazon.com/dms/latest/userguide/CHAP_ReplicationInstance.Creating.html)
- [建立來源與目標端點（AWS DMS）](https://docs.aws.amazon.com/dms/latest/userguide/CHAP_Endpoints.Creating.html)
- [以 MongoDB 作為 AWS DMS 來源](https://docs.aws.amazon.com/dms/latest/userguide/CHAP_Source.MongoDB.html)
- [建立 AWS DMS 任務](https://docs.aws.amazon.com/dms/latest/userguide/CHAP_Tasks.Creating.html)
- [在主控台指定資料表選取與轉換規則（AWS DMS）](https://docs.aws.amazon.com/dms/latest/userguide/CHAP_Tasks.CustomizingTasks.TableMapping.Console.html)
- [監控 AWS DMS 任務](https://docs.aws.amazon.com/dms/latest/userguide/CHAP_Monitoring.html)
- [尋找叢集端點（Amazon DocumentDB）](https://docs.aws.amazon.com/documentdb/latest/devguide/db-cluster-endpoints-find.html)
- [傳輸中資料加密（Amazon DocumentDB TLS 設定）](https://docs.aws.amazon.com/documentdb/latest/devguide/security.encryption.ssl.html)
- [建立 Amazon DocumentDB 叢集參數群組](https://docs.aws.amazon.com/documentdb/latest/devguide/cluster_parameter_groups-create.html)
- [修改 Amazon DocumentDB 叢集參數群組](https://docs.aws.amazon.com/documentdb/latest/devguide/cluster_parameter_groups-modify.html)
- [剖析 Amazon DocumentDB 操作（Profiler）](https://docs.aws.amazon.com/documentdb/latest/devguide/profiling.html)
- [以 CloudWatch 監控 Amazon DocumentDB](https://docs.aws.amazon.com/documentdb/latest/devguide/cloud_watch.html)
