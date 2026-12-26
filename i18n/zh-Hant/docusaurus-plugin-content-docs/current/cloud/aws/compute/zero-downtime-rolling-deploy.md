---
sidebar_position: 2
description: 如何透過 Readiness Check、preStop hook、優雅關機與連線排空，在 Kubernetes (EKS) 與 ECS（搭配 ALB）實現零停機滾動部署。
author: ShigureDD
tags:
  - AWS
  - EKS
  - ECS
  - Deployment
keywords:
  - rolling update
  - graceful shutdown
  - SIGTERM
  - preStop
  - deregistration delay
  - NestJS
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# 零停機滾動部署（Zero-Downtime Rolling Deploys）

滾動部署會逐批以新 Pod 或 Task 取代舊版本。唯有在**所有處理中的請求都完成**且**沒有新請求被導向正在關閉的容器**時，才能做到真正的零停機。在正式環境網站中，我曾於部署期間執行負載測試驗證：2,012 次請求，0 次錯誤。

## 關機競爭條件（The shutdown race）

```mermaid
sequenceDiagram
    participant Orchestrator
    participant Pod as Old Pod / Task
    participant LB as ALB
    Orchestrator->>Pod: SIGTERM (and remove from endpoints)
    Orchestrator->>LB: Deregister target
    Note over LB: Deregistration is not instant:<br/>new requests can still arrive
    LB-->>Pod: Request (still routed!)
    Pod-->>LB: Connection refused (502 to the user)
```

解法：**收到 `SIGTERM` 後仍繼續服務數秒**，再進行連線排空並結束程序。

## Kubernetes (EKS)

```yaml
apiVersion: apps/v1
kind: Deployment
spec:
  strategy:
    type: RollingUpdate
    rollingUpdate:
      maxSurge: 1          # add one new pod before removing an old one
      maxUnavailable: 0    # never drop below desired capacity
  template:
    spec:
      terminationGracePeriodSeconds: 60
      containers:
        - name: web
          readinessProbe:            # only route traffic once the app is ready
            httpGet: { path: /health, port: 3000 }
            periodSeconds: 5
            failureThreshold: 2
          lifecycle:
            preStop:                 # wait for the LB to stop sending traffic
              exec:
                command: ["sleep", "15"]
```

- `maxUnavailable: 0` + `maxSurge: 1` 可在部署期間維持完整服務容量。
- `preStop` 會在發送 `SIGTERM` **之前**執行。透過 sleep 讓負載平衡器有足夠時間將 Pod 取消註冊。（映像檔需包含 `sleep` 指令；Distroless 映像檔可能沒有。自 Kubernetes 1.34 起已穩定的內建生命週期動作 `preStop: { sleep: { seconds: 15 } }` 可避開此限制。）
- `terminationGracePeriodSeconds` 必須大於 `preStop` 睡眠時間加上應用程式排空時間。
- 若搭配 AWS Load Balancer Controller 使用 IP Target，亦請調整 Target Group 的 **deregistration delay**（預設 300 秒對一般網頁應用通常過長）。

EKS 主控台只能檢視 Kubernetes 資源，因此請以 `kubectl` 或 GitOps 工具套用上述設定。若 Target Group 由 AWS Load Balancer Controller 建立，請以 `alb.ingress.kubernetes.io/target-group-attributes` annotation 設定 deregistration delay，而非使用 EC2 主控台。

## ECS

```json
{
  "deploymentConfiguration": {
    "minimumHealthyPercent": 100,
    "maximumPercent": 200,
    "deploymentCircuitBreaker": { "enable": true, "rollback": true }
  }
}
```

- `minimumHealthyPercent: 100` 會在停止舊 Task 前先啟動新 Task。
- 若新 Task 持續健康檢查失敗，斷路器（Circuit breaker）會自動回滾。
- 設定容器的 `stopTimeout`（`SIGTERM` 與 `SIGKILL` 之間的秒數）以涵蓋排空時間。Fargate 預設為 30 秒，上限為 120 秒。
- 將 ALB **deregistration delay** 設為略高於正常請求的最長耗時。
- 除了滾動更新，ECS deployment controller 現在也內建 blue/green、linear 與 canary 策略，支援 ALB 流量切換與依 CloudWatch 警示自動回滾，有需要時可以採用。

### 主控台步驟 {#console-ecs-rolling-deploy}

先在新的任務定義修訂版本中設定停止逾時，再讓服務改用該修訂版本。

1. 開啟 Amazon ECS 主控台 https://console.aws.amazon.com/ecs/v2 。在導覽列的 Region 選擇器中選擇 **Asia Pacific (Hong Kong)**（`ap-east-1`）。
2. 在導覽窗格中選擇 **Task definitions**（任務定義）。選擇您的任務定義，選取目前的修訂版本，然後選擇 **Create new revision**、**Create new revision**。
3. 選取 `web` 容器。展開 **Container timeouts**（容器逾時），在 **Stop timeout**（停止逾時）輸入足以涵蓋排空時間的值，例如 `60` 秒。Fargate 上限為 120。
4. 核對資料後，選擇 **Update** 建立修訂版本。
5. 在導覽窗格中選擇 **Clusters**（叢集），然後選擇您的叢集。在 **Services** 區段中勾選該服務旁的核取方塊，然後選擇 **Update**。
6. 在 **Task definition** 選擇任務定義系列及新的修訂版本。
7. 展開 **Deployment options**（部署選項）。在 **Deployment strategy** 選擇 **Rolling update**。在 **Min running tasks %** 輸入 `100`，在 **Max running tasks %** 輸入 `200`。
8. 展開 **Deployment failure detection**（部署失敗偵測）。勾選 **Use the Amazon ECS deployment circuit breaker** 及 **Rollback on failures**。
9. 選擇 **Update**。
10. 觀察服務，直至新 Task 以新修訂版本執行，且舊 Task 已全部停止。部署期間執行的負載測試應顯示 0 錯誤。

依照以下步驟，為服務所用的 Target Group 設定 deregistration delay。

1. 在同一區域開啟 Amazon EC2 主控台 https://console.aws.amazon.com/ec2/ 。
2. 在導覽窗格的 **Load Balancing** 下，選擇 **Target Groups**（目標群組）。
3. 選擇 Target Group 名稱以開啟其詳細資料頁面。
4. 在 **Attributes**（屬性）分頁中選擇 **Edit**。
5. 在 **Target deregistration management** 窗格中，為 **Deregistration delay** 輸入新值。請使用略高於正常請求最長耗時的值，例如 `30` 秒。
6. 選擇 **Save changes**。確認 **Attributes** 分頁顯示新值。

若服務或 Target Group 由 Terraform 或 CloudFormation 管理，請改在程式碼中修改。主控台的變更會形成偏移（drift），下次執行 `terraform apply` 時會改回程式碼中的值。

## 應用程式端（NestJS 範例）

```ts
// main.ts
const app = await NestFactory.create(AppModule);
app.enableShutdownHooks(); // run onModuleDestroy / beforeApplicationShutdown on SIGTERM
await app.listen(3000);
```

```ts
// Close shared resources last, after the HTTP server stops accepting requests
@Injectable()
export class DatabaseService implements OnApplicationShutdown {
  async onApplicationShutdown() {
    await this.pool.end(); // let in-flight queries finish, then close connections
  }
}
```

## 檢查清單

- [ ] Readiness check 真實反映就緒狀態（相依服務已連線、暖機完成）
- [ ] `preStop` sleep（Kubernetes）或 deregistration delay（ALB）涵蓋傳播時間
- [ ] 應用程式正確處理 `SIGTERM`：停止接收新請求、排空、關閉連線池後結束
- [ ] Grace period / `stopTimeout` > sleep + drain
- [ ] 於部署**期間**執行負載測試驗證（目標：0 錯誤）

## 參考資料

- [Kubernetes 容器生命週期 Hook（preStop）](https://kubernetes.io/docs/concepts/containers/container-lifecycle-hooks/)
- [Kubernetes Pod 生命週期與終止流程](https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/)
- [Kubernetes Deployment（滾動更新策略）](https://kubernetes.io/docs/concepts/workloads/controllers/deployment/)
- [NestJS 生命週期事件與 Shutdown Hook](https://docs.nestjs.com/fundamentals/lifecycle-events)
- [Amazon ECS 任務定義參數（stopTimeout、健康檢查）](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task_definition_parameters.html)
- [Amazon ECS 部署斷路器](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/deployment-circuit-breaker.html)
- [Amazon ECS 藍綠部署](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/deployment-type-blue-green.html)
- [編輯 Application Load Balancer 目標群組屬性（Deregistration Delay）](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/edit-target-group-attributes.html)
- [更新 Amazon ECS 服務](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/update-service-console-v2.html)
- [使用主控台更新 Amazon ECS 任務定義](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/update-task-definition-console-v2.html)
- [使用主控台建立 Amazon ECS 任務定義（Container timeouts）](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/create-task-definition.html)
- [在 AWS Management Console 檢視 Kubernetes 資源](https://docs.aws.amazon.com/eks/latest/userguide/view-kubernetes-resources.html)
- [AWS Load Balancer Controller Ingress annotation（target-group-attributes）](https://kubernetes-sigs.github.io/aws-load-balancer-controller/latest/guide/ingress/annotations/)
