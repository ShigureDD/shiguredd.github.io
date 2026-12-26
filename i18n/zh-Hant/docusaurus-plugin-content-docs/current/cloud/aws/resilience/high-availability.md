---
sidebar_position: 1
title: AWS 上的高可用性
description: 在 AWS 上設計高可用性工作負載：預設多可用區域、N+1 容量規劃、靜態穩定性、可用區域轉移（zonal shift）、多區域容錯移轉，以及定期韌性測試。
author: ShigureDD
tags:
  - AWS
  - High Availability
  - Resilience
  - Disaster Recovery
keywords:
  - Multi-AZ
  - Availability Zones
  - static stability
  - zonal shift
  - zonal autoshift
  - Application Recovery Controller
  - Aurora Global Database
  - DynamoDB global tables
  - AWS Fault Injection Service
  - Resilience Hub
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# AWS 上的高可用性

真正傷人的故障，多數並非整個區域（Region）停擺，而是一部執行個體、一個可用區域（Availability Zone, AZ）、一次有問題的部署，或者一個沒人記下的相依服務。本頁是一份實用指南，說明如何在 AWS 上設計能捱過這些故障、持續提供服務的工作負載，並以 ap-east-1（香港）作為主要區域、ap-southeast-1（新加坡）作為備用區域舉例。

:::note
本頁內容已於 2026/12/17 對照 AWS 官方文件核實。功能、預設值與區域支援經常變動，引用任何數字前，請先重新查閱[參考資料](#參考資料)中的連結。
:::

## 高可用性的意思

以下三個詞經常被混用：

- **高可用性（High availability, HA）：** 工作負載在常見故障（執行個體、節點、AZ）期間仍能服務，使用者幾乎察覺不到停機。復原是自動的，通常在同一個區域內完成。
- **容錯（Fault tolerance）：** 更嚴格的目標，使用者完全感受不到中斷，因為備援元件早已在運作並吸收故障。
- **災難復原（Disaster recovery, DR）：** 在較大規模事件後恢復，例如區域層級問題、資料損毀或帳戶被入侵。DR 以復原時間目標（RTO）與復原點目標（RPO）衡量。AWS DR 白皮書把策略分為備份與還原（backup and restore）、指示燈（pilot light）、暖備援（warm standby）與多站點主動/主動（multi-site active/active）。

HA 不能取代備份。一次錯誤部署，或一句沒有 `WHERE` 的 `DELETE`，會在數秒內複寫到每個 AZ 與每個複本。能保護你免受資料遺失或損毀影響的，是備份與還原策略。

### 幾個 9

常見目標對應的停機預算（一年以 365 日計，一個月為一年的十二分之一，約 730 小時）：

| 可用性 | 每年停機 | 每月停機 |
| --- | --- | --- |
| 99% | 3.65 日 | 7.3 小時 |
| 99.9% | 8.76 小時 | 43.8 分鐘 |
| 99.95% | 4.38 小時 | 21.9 分鐘 |
| 99.99% | 52.6 分鐘 | 4.38 分鐘 |
| 99.999% | 5.26 分鐘 | 26.3 秒 |

每多一個 9，預算就縮小十倍。在 99.99% 的目標下，一次 5 分鐘的人手容錯移轉就用光整個月的預算。

### 可用性計算

AWS Well-Architected 可靠性支柱（Reliability Pillar）提供兩條規則：

```text
Hard dependencies in series:   A = A1 x A2 x ... x An
  example: 99.99% x 99.99% x 99.99% = 99.97%

Redundant, independent parts:  A = 1 - (1 - A1) x (1 - A2) x ... x (1 - An)
  example: two components at 99.9% = 99.9999%

From operations data:          A = MTBF / (MTBF + MTTR)
```

以下是一個使用示意數字的計算例子（屬假設，並非 AWS SLA）：

```text
Single AZ: ALB 99.99%, one app instance 99.5%, one database 99.5%
  A = 0.9999 x 0.995 x 0.995       = 98.99%     (about 3.7 days down per year)

Multi-AZ: app tier in 3 AZs, database with a standby in a second AZ
  app tier = 1 - 0.005^3           = 99.9999875%
  database = 1 - 0.005^2           = 99.9975%
  A = 0.9999 x 0.999999875 x 0.999975 = 99.987%  (about 66 minutes per year)
```

兩個重點：

1. 備援把最弱的一環變成最強的一環。改動之後，負載平衡器（在此模型中是唯一的串聯相依）主導了停機時間，於是它成為下一個要處理的地方。
2. 並聯公式只在故障**互相獨立**時成立。兩個複本放在同一個 AZ、套用同一個設定錯誤的安全群組，或者由同一條有問題的部署管線推出，都會一起故障。容錯移轉時間同樣要計算：60 秒的資料庫容錯移轉就是上面公式忽略了的停機時間。

## AWS 故障隔離邊界

AWS 提供多層隔離。HA 設計的重點，大多是把工作負載的副本放在這些邊界的正確一側。

| 邊界 | 定義 | 香港與新加坡的注意事項 |
| --- | --- | --- |
| 區域（Region） | 獨立的地理區域，擁有自己的一組 AZ | ap-east-1 有 3 個 AZ，屬於需選擇加入（opt-in）的區域，使用前必須先為帳戶啟用。ap-southeast-1 有 3 個 AZ，預設已啟用。 |
| 可用區域（Availability Zone） | 區域內的隔離位置，設計上一個 AZ 的故障不會擴散到其他 AZ | 每一層都分佈到全部三個 AZ。 |
| 本地區域（Local Zone） | 區域的延伸，部署在接近使用者的地方，並有自己的互聯網連線 | 適合降低延遲。把它當作另一個單一位置，不能取代多可用區域。 |

服務亦有其範圍，決定由誰負責備援：

- **可用區域服務（zonal）** 位於單一 AZ：EC2 執行個體、子網絡、EBS 磁碟區（預設情況）、RDS 單一可用區域執行個體。要達到 HA，就要在多個 AZ 執行副本。
- **區域服務（regional）** 由 AWS 分佈到多個 AZ：S3、DynamoDB、SQS、Lambda。只要不選單一 AZ 的選項，就能獲得多可用區域韌性，無需額外工作。
- **全球服務（global）** 例如 IAM、Route 53 與 CloudFront，控制平面位於單一區域，資料平面則在該區域以外運作（IAM 在每個區域，Route 53 與 CloudFront 在邊緣節點）。根據 AWS 故障隔離邊界白皮書，IAM、Route 53 與 CloudFront 的控制平面位於 us-east-1，Amazon Application Recovery Controller（ARC）的控制平面位於 us-west-2。

### 控制平面、資料平面與靜態穩定性

- **控制平面（control plane）** 是建立、變更與刪除資源的 API：啟動執行個體、修改 DNS 記錄、建立 IAM 角色。
- **資料平面（data plane）** 是實際處理流量的部分：運行中的執行個體、DNS 回應、每個請求的 IAM 驗證。

資料平面較簡單，設計上即使控制平面受損也能繼續運作。如果一個設計在故障期間不需要任何控制平面變更也能繼續運作，它就具備**靜態穩定性（static stability）**。實際做法：

- 在每個 AZ 預先佈建容量，而不是打算在 AZ 事件期間才啟動執行個體。FIS 的 AZ 斷電情境正是模擬這種情況：對受影響 AZ 的 EC2 啟動呼叫會失敗。
- 使用預先設定好的機制進行容錯移轉，例如 Route 53 健康檢查配合容錯移轉記錄，或 ARC 路由控制（routing control），而不是在事故期間修改 DNS 記錄。
- 預先在備用區域建立 IAM 角色、密鑰、憑證與安全群組。

## 逐層實現多可用區域

| 層 | 服務 | 如何做到多可用區域 | 注意事項 |
| --- | --- | --- | --- |
| DNS | Route 53 | 全球資料平面。使用健康檢查配合容錯移轉或其他路由政策。 | SLA 賠償表從 DNS 查詢資料平面低於 100% 開始計算。記錄變更經由控制平面。 |
| 邊緣 | CloudFront | 原始伺服器群組（origin group），包含主要與次要原始伺服器 | 只會為 `GET`、`HEAD` 與 `OPTIONS` 請求進行容錯移轉。 |
| 負載平衡 | ALB、NLB | 在全部三個 AZ 啟用子網絡 | ALB 的跨區域負載平衡在負載平衡器層級永遠開啟（可在目標群組層級關閉）。NLB 跨區域預設關閉。 |
| 運算 | EC2 Auto Scaling | 一個群組橫跨三個 AZ，使用 balanced best effort | 若某個 AZ 啟動失敗，balanced best effort 會改在另一個 AZ 啟動。 |
| 運算 | ECS | AZ 分散（spread）放置策略 | 自 2025 年 9 月 5 日起，符合資格的服務預設啟用 AZ 重新平衡。 |
| 運算 | EKS | 節點群組分佈三個 AZ，加上拓撲分散約束（topology spread constraints） | 以 `topology.kubernetes.io/zone` 分散，不要只按主機名稱。 |
| 運算 | Lambda | 自動在多個 AZ 運行 | 在 VPC 內時，為函數提供多個 AZ 的子網絡。 |
| 關聯式 | RDS 多可用區域資料庫執行個體 | 在另一個 AZ 有一個待命執行個體 | 容錯移轉通常需時 60 至 120 秒。 |
| 關聯式 | RDS 多可用區域資料庫叢集 | 一個寫入器加兩個可讀待命執行個體，分佈三個 AZ | 容錯移轉通常少於 35 秒。 |
| 關聯式 | Aurora | 儲存層在三個 AZ 保存副本。在另一個 AZ 加入複本。 | 有複本時，容錯移轉通常少於 60 秒，經常少於 30 秒。沒有複本時，復原通常少於 10 分鐘。 |
| NoSQL | DynamoDB | 區域服務，自動複寫到三個 AZ | 單一區域資料表的可用性 SLA 為 99.99%。 |
| 快取 | ElastiCache（Valkey、Redis OSS） | 多可用區域，並自動容錯移轉到讀取複本 | 主要端點會跟隨被提升的複本。使用節點端點讀取的程式碼需要更新。 |
| 物件 | S3 | Standard、Intelligent-Tiering、Standard-IA 與 Glacier 類別把資料存放在至少三個 AZ | S3 One Zone-IA 與 S3 Express One Zone 屬單一 AZ。 |
| 區塊 | EBS | 快照，或較新的 EBS 多可用區域磁碟區 | 標準磁碟區只存在於一個 AZ。詳見下文。 |
| 檔案 | EFS | 區域檔案系統 | EFS One Zone 在其 AZ 失效時可能遺失資料。 |

較不明顯的幾行補充：

- **用戶端必須重新連線。** RDS 容錯移轉會更改端點背後的 DNS 記錄。RDS 文件建議把 JVM 的 DNS 快取 TTL 設為 60 秒或以下，否則應用程式在容錯移轉後仍會呼叫舊主機。
- **EBS 多可用區域磁碟區（Multi-AZ volumes）** 是較新的選項：同步複寫到第二個 AZ 的待命副本，RPO 為零，容錯移轉設計上 99% 的情況在 10 秒內完成。支援 Nitro 執行個體上的 gp3 與 io2，必須在建立時設定為多可用區域（現有磁碟區需經快照轉換），並會增加寫入延遲。AWS 列出了不提供此功能的區域；ap-east-1 與 ap-southeast-1 不在該名單上，但規劃前請再次確認。
- **單一 AZ 的捷徑。** S3 One Zone-IA、EFS One Zone、單一 NAT 閘道，以及在一部 EC2 上自建的資料庫，用於開發環境都沒問題。放在生產環境，它們會悄悄把一個 AZ 重新放回串聯路徑。

在 EKS 上，拓撲分散約束可讓複本在各 AZ 之間保持平衡：

```yaml
spec:
  replicas: 3
  template:
    spec:
      topologySpreadConstraints:
        - maxSkew: 1
          topologyKey: topology.kubernetes.io/zone
          whenUnsatisfiable: ScheduleAnyway
          labelSelector:
            matchLabels:
              app: orders-api
```

`ScheduleAnyway` 傾向保持平衡，但在某個 AZ 停擺時仍會排程 Pod。`DoNotSchedule` 嚴格執行偏差限制，在 AZ 故障期間可能令 Pod 一直處於 pending。如何在兩種編排器之間選擇，請參閱 [EKS vs ECS](../compute/eks-vs-ecs.md)。

AWS 文件說明 EKS 主控台的 **Resources**（資源）頁面只用於檢視 Kubernetes 資源，因此請以 `kubectl apply` 或你的部署管線套用此 manifest。

ap-east-1 上典型的多可用區域佈局：

```mermaid
flowchart TD
  users["Users"] --> r53["Route 53"]
  r53 --> alb["Application Load Balancer"]
  subgraph az1["AZ ap-east-1a"]
    app1["ECS tasks or ASG instances"]
    writer["Aurora writer"]
  end
  subgraph az2["AZ ap-east-1b"]
    app2["ECS tasks or ASG instances"]
    reader["Aurora reader (failover target)"]
  end
  subgraph az3["AZ ap-east-1c"]
    app3["ECS tasks or ASG instances"]
  end
  alb --> app1
  alb --> app2
  alb --> app3
  app1 --> writer
  app2 --> writer
  app3 --> writer
  writer -.->|"shared cluster volume"| reader
```

## 為失去一個 AZ 預留容量（N+1）

分佈到多個 AZ，只有在餘下的 AZ 承受得住負載時才有幫助。如果在 N 個 AZ 運行，而尖峰需要容量 C，每個 AZ 就必須承擔 C / (N - 1)：

| AZ 數目 | 每個 AZ 的容量 | 總佈建量 | 額外開支 |
| --- | --- | --- | --- |
| 2 | 尖峰的 100% | 200% | +100% |
| 3 | 尖峰的 50% | 150% | +50% |

在相同保護程度下，三個 AZ 比兩個便宜。ap-east-1 與 ap-southeast-1 都有三個 AZ，所以應按三個 AZ 設計。

不要指望自動擴展（auto scaling）在事件期間補回失去的三分之一。對受影響 AZ 的啟動會失敗，同區域的所有客戶亦會同時擴展，而 ARC 文件亦指出轉移流量時應預先擴展，不應依賴自動擴展。請讓 N+1 容量一直運行。

### 可用區域轉移與自動轉移

ARC 提供兩個多可用區域復原工具：

- **可用區域轉移（zonal shift）：** 為受支援的資源（ALB、NLB、EC2 Auto Scaling 群組與 EKS 等）把流量從某個 AZ 移走。轉移會在你選定的時間後到期，範圍由 1 分鐘至 3 日，並可延長。當你的指標顯示某個 AZ 出現異常，即使 AWS 尚未公佈任何事件，也可以使用。
- **可用區域自動轉移（zonal autoshift）：** 當 AWS 偵測到 AZ 受損時，會代你啟動轉移。你必須設定演練（practice runs），AWS 每週執行一次，證明工作負載能捱過失去一個 AZ。

ap-east-1 提供可用區域轉移。兩項功能都假設你有 N+1 容量；如果其他地方沒有剩餘容量，把流量從一個 AZ 移走只會把故障轉移到別處。

## 多區域

多區域在金錢、延遲與營運工作量上都很昂貴。只有當業務或監管要求，或 RTO 無法在單一區域內達成時才選擇。對很多工作負載而言，多可用區域加上跨區域備份已經是正確答案。

| 策略 | 備用區域 | 成本 | 復原 |
| --- | --- | --- | --- |
| 備份與還原 | 只有備份 | 最低 | 最慢 |
| 指示燈 | 資料已複寫，運算關閉或極少 | 低 | 慢 |
| 暖備援 | 縮小規模的完整架構正在運行 | 中 | 快 |
| 多站點主動/主動 | 完整架構正在服務流量 | 最高 | 最快 |

**主動/被動（active-passive）**（指示燈、暖備援）讓一個區域提供服務，另一個區域隨時候命。**主動/主動（active-active）** 由兩個區域同時服務，需要可以在兩個區域寫入的資料，以及處理寫入衝突的方法。

### 例子：ap-east-1 為主要區域，ap-southeast-1 為備用區域

**流量**

- Route 53 容錯移轉記錄配合健康檢查，提供簡單、屬於資料平面的容錯移轉。
- ARC 路由控制是每個區域的人手開關。其狀態存放在由五個備援區域端點組成的叢集中，因此事故期間切換時不需依賴單一區域。
- ARC 區域切換（Region switch）把整份運作手冊編排成按次序執行的步驟計劃（擴展運算、提升資料庫、轉移流量），支援主動/被動的容錯移轉與回切，以及主動/主動的移離與返回。ap-east-1 與 ap-southeast-1 均已提供。

**資料**

- **Aurora Global Database：** 一個區域放主要叢集，最多 10 個唯讀次要區域；ap-east-1 支援 Aurora MySQL 與 Aurora PostgreSQL（請查閱版本頁面）。計劃中的遷移使用**切換（switchover）**（不會遺失資料），故障時使用**容錯移轉（failover）**，其 RPO 通常以秒計，RTO 可達數分鐘級別。
- **DynamoDB 全域資料表（global tables）：** 兩種一致性模式。多區域最終一致性（MREC，預設）以非同步方式複寫，採用最後寫入者勝出，所有 DynamoDB 區域均可使用。多區域強一致性（MRSC）對已確認的寫入提供零 RPO，但需要剛好三個區域（三個複本，或兩個複本加一個見證者），而且必須來自支援名單。截至 2026/12/17，名單包括 ap-southeast-1 但不包括 ap-east-1，因此香港加新加坡的組合要使用 MREC。模式在建立後不能更改。
- **S3 跨區域複寫（Cross-Region Replication, CRR）：** 以非同步方式把物件複製到另一區域的儲存貯體。使用 S3 Replication Time Control 時，99.99% 的新物件會在 15 分鐘內完成複寫，並有 SLA 保障。

**令容錯移轉失敗的常見原因**

- 備用區域從未用同一套 IaC 部署，於是缺少某個參數、配額或 IAM 角色。
- 運作手冊需要在受損區域執行控制平面操作。
- 自上次架構變更後，從來沒有人演練過。

## 測試

未經測試的容錯移轉只是希望，不是計劃。

- **AWS FIS AZ Availability: Power Interruption。** 此情境模擬一個 AZ 完全斷電：該 AZ 的 EC2、EKS 與 ECS 運算停止，在該 AZ 的啟動會失敗，子網絡失去連線，RDS 與 ElastiCache 進行容錯移轉，EBS 磁碟區停止回應。預設先注入 30 分鐘的斷電症狀，再注入 30 分鐘的復原期症狀，並以帶有 `AzImpairmentPower` 標籤的執行個體為目標。ap-east-1 與 ap-southeast-1 均提供 FIS。
- **演練日（game day）。** 寫好運作手冊，先在測試環境執行，再於低流量時段在生產環境執行。量度偵測時間與復原時間，並與 RTO 比較。
- **可用區域自動轉移演練。** 設定後，每週都會證明你能承受失去一個 AZ。
- **AWS Resilience Hub。** 為每個應用程式定義 RTO 與 RPO 目標，按目標評估架構並取得建議。ap-east-1 與 ap-southeast-1 均已提供。

發佈安全同樣重要：多數事故都由變更引起。請參閱[零停機滾動部署](../compute/zero-downtime-rolling-deploy.md)。

## 檢查清單

- 每一層都在三個 AZ 運行，包括 NAT 閘道、快取與資料庫。
- 容量為 N+1：失去一個 AZ 後仍足以應付尖峰。
- 生產資料路徑中沒有單一 AZ 的儲存類別或檔案系統。
- 資料庫容錯移轉已經測試，應用程式能重新連線（較短的 DNS 快取、帶退避的重試）。
- 健康檢查會測試真正的相依服務，負載平衡器會移除有問題的目標。
- 復原使用資料平面機制；事故期間不需要任何控制平面呼叫。
- 受支援的資源已啟用可用區域轉移，可用區域自動轉移演練均通過。
- 備份存在，有需要時已複製到第二個區域，並測試過還原。
- 如採用多區域：備用區域由同一套 IaC 部署，容錯移轉與回切均已演練。
- 已在測試環境通過 FIS AZ 斷電實驗。
- RTO 與 RPO 已有書面記錄，並與業務方達成共識。

## 參考資料

- [AWS Fault Isolation Boundaries whitepaper](https://docs.aws.amazon.com/whitepapers/latest/aws-fault-isolation-boundaries/abstract-and-introduction.html)
- [Static stability](https://docs.aws.amazon.com/whitepapers/latest/aws-fault-isolation-boundaries/static-stability.html)
- [Global services](https://docs.aws.amazon.com/whitepapers/latest/aws-fault-isolation-boundaries/global-services.html)
- [Reliability Pillar: Availability](https://docs.aws.amazon.com/wellarchitected/latest/reliability-pillar/availability.html)
- [Disaster recovery options in the cloud](https://docs.aws.amazon.com/whitepapers/latest/disaster-recovery-workloads-on-aws/disaster-recovery-options-in-the-cloud.html)
- [AWS Regions](https://docs.aws.amazon.com/global-infrastructure/latest/regions/aws-regions.html)
- [How Local Zones work](https://docs.aws.amazon.com/local-zones/latest/ug/how-local-zones-work.html)
- [Route 53 failover routing](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/routing-policy-failover.html)
- [Route 53 health checks](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/dns-failover.html)
- [Route 53 SLA](https://aws.amazon.com/route53/sla/)
- [CloudFront origin failover](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/high_availability_origin_failover.html)
- [How Elastic Load Balancing works](https://docs.aws.amazon.com/elasticloadbalancing/latest/userguide/how-elastic-load-balancing-works.html)
- [EC2 Auto Scaling AZ distribution](https://docs.aws.amazon.com/autoscaling/ec2/userguide/ec2-auto-scaling-availability-zone-balanced.html)
- [Balancing an Amazon ECS service across AZs](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/service-rebalancing.html)
- [EKS best practices: applications](https://docs.aws.amazon.com/eks/latest/best-practices/application.html)
- [View Kubernetes resources in the AWS Management Console](https://docs.aws.amazon.com/eks/latest/userguide/view-kubernetes-resources.html)
- [Kubernetes topology spread constraints](https://kubernetes.io/docs/concepts/scheduling-eviction/topology-spread-constraints/)
- [Lambda resilience](https://docs.aws.amazon.com/lambda/latest/dg/security-resilience.html)
- [RDS Multi-AZ DB instance failover](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/Concepts.MultiAZ.Failover.html)
- [RDS Multi-AZ DB clusters](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/multi-az-db-clusters-concepts.html)
- [RDS Multi-AZ DB cluster failover](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/multi-az-db-clusters-concepts-failover.html)
- [Aurora high availability](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/Concepts.AuroraHighAvailability.html)
- [Aurora storage reliability](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/Aurora.Overview.StorageReliability.html)
- [Aurora Global Database](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/aurora-global-database.html)
- [Aurora Global Database switchover and failover](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/aurora-global-database-disaster-recovery.html)
- [Aurora Global Database supported Regions](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/Concepts.Aurora_Fea_Regions_DB-eng.Feature.GlobalDatabase.html)
- [DynamoDB resilience](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/disaster-recovery-resiliency.html)
- [DynamoDB global tables](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/GlobalTables.html)
- [DynamoDB multi-Region strong consistency](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/global-tables-mrsc.html)
- [ElastiCache Multi-AZ](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/AutoFailover.html)
- [S3 data durability](https://docs.aws.amazon.com/AmazonS3/latest/userguide/DataDurability.html)
- [S3 storage classes](https://docs.aws.amazon.com/AmazonS3/latest/userguide/storage-class-intro.html)
- [S3 replication](https://docs.aws.amazon.com/AmazonS3/latest/userguide/replication.html)
- [EBS volumes](https://docs.aws.amazon.com/ebs/latest/userguide/ebs-volumes.html)
- [EBS Multi-AZ volumes](https://docs.aws.amazon.com/ebs/latest/userguide/ebs-multi-az-volumes.html)
- [EFS features](https://docs.aws.amazon.com/efs/latest/ug/features.html)
- [What is ARC](https://docs.aws.amazon.com/r53recovery/latest/dg/what-is-route53-recovery.html)
- [ARC zonal shift](https://docs.aws.amazon.com/r53recovery/latest/dg/arc-zonal-shift.html)
- [Zonal shift supported resources](https://docs.aws.amazon.com/r53recovery/latest/dg/arc-zonal-shift.resource-types.html)
- [Zonal shift Region availability](https://docs.aws.amazon.com/r53recovery/latest/dg/introduction-regions-zonal.html)
- [ARC zonal autoshift](https://docs.aws.amazon.com/r53recovery/latest/dg/arc-zonal-autoshift.html)
- [ARC routing control Region availability](https://docs.aws.amazon.com/r53recovery/latest/dg/introduction-regions-routing.html)
- [ARC Region switch](https://docs.aws.amazon.com/r53recovery/latest/dg/region-switch.html)
- [Region switch Region availability](https://docs.aws.amazon.com/r53recovery/latest/dg/aws-regions-rs.html)
- [FIS AZ Availability: Power Interruption](https://docs.aws.amazon.com/fis/latest/userguide/az-availability-scenario.html)
- [FIS endpoints](https://docs.aws.amazon.com/general/latest/gr/fis.html)
- [What is AWS Resilience Hub](https://docs.aws.amazon.com/resilience-hub/latest/userguide/what-is.html)
- [Resilience Hub endpoints](https://docs.aws.amazon.com/general/latest/gr/resiliencehub.html)
