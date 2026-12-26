---
sidebar_position: 1
description: 在 Amazon EKS 上運行 Pod 的生產環境筆記，涵蓋探針、優雅關閉、排程、VPC CNI 網絡、EKS Pod Identity、Pod 安全與疑難排解。
author: ShigureDD
tags:
  - AWS
  - Kubernetes
  - EKS
  - Containers
keywords:
  - Amazon EKS pods
  - EKS Pod Identity
  - IRSA
  - VPC CNI prefix delegation
  - security groups for pods
  - EKS Auto Mode
  - Karpenter
  - PodDisruptionBudget
  - Pod Security Standards
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# Amazon EKS 上的 Pod

這是我在 Amazon EKS 上運行無狀態 Web API 所用的設定：每個 Pod 都由 Deployment 擁有，
設定了 requests、探針，以及在 Application Load Balancer 後方的優雅關閉流程，分散於多個
可用區（Availability Zone），並透過 EKS Pod Identity 而非節點憑證取得 AWS 權限。
本頁的 Azure 版本是 [Azure Kubernetes Service 上的 Pod](/docs/cloud/azure/containers-aks/aks-pods)。
如果你仍在 EKS 與 ECS 之間選擇，請先閱讀 [EKS vs ECS](/docs/cloud/aws/compute/eks-vs-ecs)。

已於 2026 年 12 月對照官方文件核實。

| 項目 | 數值（2026 年 12 月） |
| --- | --- |
| 標準支援中的 EKS Kubernetes 版本 | 1.37, 1.36, 1.35 |
| 延伸支援中的 EKS Kubernetes 版本 | 1.34, 1.33, 1.32 |
| 支援期 | 14 個月標準支援，之後 12 個月延伸支援（每叢集每小時額外收費） |
| 建議的 Pod 憑證方式 | EKS Pod Identity（不支援 Pod Identity 時使用 IRSA） |
| 本筆記的預設區域 | ap-east-1（香港，需選擇加入的區域），災難復原使用 ap-southeast-1（新加坡） |

## 是甚麼及何時使用

Pod 是 Kubernetes 排程的最小單位：一個或多個共用網絡命名空間（一個 IP 位址）與磁碟區的容器。
在 EKS 上，Pod 運行於 EC2 節點（managed node group、自行管理節點、Karpenter 或 EKS Auto Mode）
或 AWS Fargate 上。

以下情況適合使用本頁的模式：

- 你在 EKS 上運行長期服務（HTTP API、worker、consumer），並希望發佈過程可預測。
- Pod 需要以最小權限憑證呼叫 AWS API（S3、SQS、Secrets Manager、DynamoDB）。
- 你需要 Pod 能直接以 VPC IP 被存取，例如 ALB IP 目標或 security groups for pods。

不適合的情況：

- 不需要 Kubernetes 生態系統的單一容器，通常放在 ECS 或 App Runner 一類服務上更簡單。請參閱 [EKS vs ECS](/docs/cloud/aws/compute/eks-vs-ecs)。
- 任何重要的工作負載都不要建立裸 Pod（沒有控制器的 `Pod` 物件）：節點被排空或故障時，沒有東西會重新建立它們。請使用 Deployment、StatefulSet、DaemonSet 或 Job。

## 架構

```mermaid
flowchart LR
    U((Users)) --> ALB["ALB (IP targets)"]
    subgraph VPC["VPC 10.0.0.0/16"]
      subgraph AZa["AZ a"]
        P1["Pod web-api (10.0.1.15)"]
      end
      subgraph AZb["AZ b"]
        P2["Pod web-api (10.0.2.27)"]
      end
    end
    ALB --> P1
    ALB --> P2
    P1 -- "Pod Identity credentials" --> S3[(Amazon S3)]
    P2 -- "Pod Identity credentials" --> S3
```

使用 Amazon VPC CNI 時，每個 Pod 都會取得真正的 VPC IP 位址，因此 ALB（透過
AWS Load Balancer Controller 安裝，見 [Amazon EKS 上的 Helm](/docs/cloud/aws/containers-eks/helm-on-eks)）
可以直接以 Pod 為目標，而不必經過節點連接埠。

## 生產環境的 Pod 基礎

### 使用 Deployment，而非裸 Pod

Deployment 擁有 ReplicaSet，ReplicaSet 擁有 Pod。它提供滾動更新、回滾與自我修復。將 `replicas`
設為至少 2（在三個 AZ 的 ALB 後方的生產環境設為 3），並使用 `maxUnavailable: 0` 搭配較小的
`maxSurge`，讓發佈期間容量永不下降。

### Requests、limits 與 QoS

排程器依據 **requests** 放置 Pod，而非實際用量。Limits 在執行時強制執行：
超出記憶體 limit 會令容器被 OOMKilled，超出 CPU limit 則會被節流。

| QoS 類別 | Kubernetes 何時指派 | 節點壓力下的驅逐順序 |
| --- | --- | --- |
| Guaranteed | 每個容器的 CPU 與記憶體 requests 都等於 limits | 最後 |
| Burstable | 至少設定了一個 request 或 limit，但不屬於 Guaranteed | 中間 |
| BestEffort | 完全沒有 requests 或 limits | 最先 |

我的做法：一律設定 CPU 與記憶體 requests，將記憶體 limit 設為等於（或略高於）記憶體
request，並通常不設 CPU limit，以免對延遲敏感的 API 被節流。
每個命名空間都設有 `LimitRange`，避免忘記設定 request 時產生 BestEffort Pod。

### 探針

| 探針 | 回答的問題 | 失敗的效果 |
| --- | --- | --- |
| startupProbe | 應用程式啟動完成了嗎？ | 其他探針等待；若始終未通過則重新啟動容器 |
| readinessProbe | 這個 Pod 現在能接收流量嗎？ | 從 Service endpoints 與 ALB 目標中移除 |
| livenessProbe | 程序是否卡死且無法恢復？ | 重新啟動容器 |

保持 liveness 輕量且只檢查本地（不要在 liveness 端點呼叫資料庫，否則資料庫短暫故障會令所有 Pod
同時重新啟動）。啟動緩慢時使用 startup probe，而不是在 liveness 上設定很長的
`initialDelaySeconds`。

### 在 ALB 後方優雅關閉

刪除 Pod 時，Kubernetes 幾乎同時發送 SIGTERM 並將它從 endpoints 移除，而 ALB 仍需要數秒
才能取消註冊目標。若沒有延遲，處理中與新的請求會打到正在停止的程序並回傳 502。解決方法：

1. 加入會 sleep 的 `preStop` hook（例如 15 秒），讓 Pod 在取消註冊期間繼續服務。原生的 `sleep` 動作可避免在 distroless 映像中需要 shell。
2. 將 `terminationGracePeriodSeconds` 設為大於 preStop sleep 加上最長請求的時間（Kubernetes 預設為 30 秒）。
3. 讓應用程式處理 SIGTERM：停止接受新連線、完成處理中的工作，然後退出。
4. 將目標群組的取消註冊延遲設為能容納於寬限期內的值，並在 AWS Load Balancer Controller 中啟用 Pod readiness gates，讓發佈等待目標在 ALB 中變為健康。

## 排程與放置

| 選項 | 是甚麼 | 我何時使用 |
| --- | --- | --- |
| Managed node groups | 由 EKS 管理的 EC2 Auto Scaling 群組 | 穩定的基線容量，運維簡單 |
| Karpenter | 開源自動擴展器，依 NodePool 規則啟動合適大小的 EC2 執行個體 | 混合執行個體類型、Spot、快速擴展 |
| EKS Auto Mode | AWS 以 Karpenter 為基礎為你運行運算、網絡、儲存與負載平衡 | 不想管理節點附加元件的新叢集 |
| Fargate | 每個 Pod 一個隔離的運算環境，無需管理節點 | 小型、突發或需隔離且無 DaemonSet 的工作負載 |

文件中關於 EKS Auto Mode 的說明：節點使用以 Bottlerocket 為基礎的 AMI，根檔案系統唯讀並啟用
SELinux，不提供 SSH 或 SSM 存取，節點最長壽命為 21 天（可調低）；
節點替換會遵守 PodDisruptionBudget 與 NodePool 中斷預算。不要編輯
內建的 NodePool 與 NodeClass；請建立你自己的。此處未核實 Auto Mode 在 ap-east-1 的可用性：
規劃前請查看主控台或區域服務清單。

放置控制：

- **Taints 與 tolerations** 讓一般 Pod 不會落在特殊節點（GPU、Spot、系統）上。Toleration 只允許 Pod 進入有 taint 的節點；要真正把 Pod 導向該處，需加上 node affinity 或 nodeSelector。
- 在 `topology.kubernetes.io/zone` 上設定 **Topology spread constraints**，讓副本分佈於不同 AZ，失去一個 AZ 也不會令服務停擺。
- **PodDisruptionBudget** 限制自願中斷（節點排空、Karpenter 整合、Auto Mode 節點替換、版本升級）一次可以停掉多少副本。`maxUnavailable: 0` 的 PDB 會永遠阻擋排空；不要這樣做。

## Pod 網絡

Amazon VPC CNI 從節點的子網為 Pod 指派次要 IP 位址。這對直接路由與 ALB IP 目標非常好，
但代表 **Pod 會消耗 VPC IP**。

- 未啟用 prefix delegation 時，**每節點最大 Pod 數** 取決於執行個體類型的 ENI 與 IP 上限：(ENI 數量 x (每個 ENI 的 IPv4 位址數 減 1)) + 2。
- 未使用自訂 AMI 的 **managed node groups** 會把 `maxPods` 上限設為 110（少於 30 個 vCPU 的執行個體）或 250（更多 vCPU），並覆蓋其他設定。**EKS Auto Mode** 將每個節點的上限設為 110 個 Pod（若 ENI 上限更低則以其為準）。
- **Prefix delegation**（僅限 Linux 節點）為 ENI 位置指派 /28 前綴（16 個位址）而非單一 IP，可在 Nitro 執行個體上將 Pod 密度提高至上述上限。在混合執行個體類型的 node group 中，最小的最大 Pod 數會套用於所有節點。
- 透過滾動加入 **新的** node group 來啟用 prefix delegation，而不是編輯運行中的節點。啟用後，VPC CNI 不能降級至 1.9.0 以下版本。
- **IP 規劃**：為 Pod 子網預留空間（我在 10.0.0.0/16 VPC 中為每個 AZ 使用較大的私有子網）。Prefix delegation 需要連續的 /28 區塊，因此子網碎片化時即使仍有空閒 IP 也可能分配失敗；子網 CIDR 保留有助解決。
- **Security groups for pods** 透過 SecurityGroupPolicy 將 VPC 安全群組附加到個別 Pod。它需要支援 trunking 的 Nitro 執行個體系列（不支援 `t` 系列），不支援 Windows 節點，而 EKS Auto Mode 使用自己的 SecurityGroupPolicy API（`eks.amazonaws.com/v1`），不可移植。由於需要附加 branch ENI，Pod 啟動會稍慢。

## Pod 的 AWS 權限

切勿讓 Pod 使用節點 IAM 角色取得應用程式權限：節點上的每個 Pod 都會得到這些權限。
為每個工作負載提供自己的 service account 與 IAM 角色。

| | EKS Pod Identity（建議） | IRSA |
| --- | --- | --- |
| 運作方式 | 每個節點上的 Pod Identity Agent DaemonSet 以 service account token 換取角色憑證 | Pod 透過叢集的 IAM OIDC 提供者擔任角色 |
| 信任政策 | 服務主體 `pods.eks.amazonaws.com`，可跨叢集重用而無需修改 | 每個叢集的 OIDC 提供者與 `sub` 條件，需逐個叢集修改 |
| 設定 | EKS API 關聯（叢集、命名空間、service account、角色） | OIDC 提供者加上 service account 註解 |
| 支援的運算 | 僅限 Linux EC2 節點 | 亦支援 Fargate 與 Windows 節點 |
| 上限 | 每個叢集 5,000 個關聯 | IAM OIDC 提供者與信任政策大小上限 |

文件列出的 Pod Identity 限制：不支援 Fargate（Linux 或 Windows）、Windows EC2
節點、AWS Outposts、EKS Anywhere，或在 EC2 上自行管理的 Kubernetes。Agent 使用主機
網絡，監聽 169.254.170.23 與 `[fd00:ec2::23]`（連接埠 80 與 2703）；若 Pod 使用 HTTP proxy，
請將這些位址加入 `NO_PROXY`。關聯具有最終一致性，因此建立後請預留
數秒時間。EKS Auto Mode 叢集不需要安裝 Pod Identity Agent。關聯亦可串連至目標角色（Terraform 中的 `target_role_arn`）以進行
跨帳戶存取。

## Fargate Pod

Fargate 在由 Fargate profile（命名空間與標籤）選取的獨立隔離運算環境中運行每個 Pod。
取捨：不支援 DaemonSet，不支援特權容器或主機網絡，
只能使用 ALB IP 目標，並且要使用 IRSA 而非 Pod Identity。Pod 執行角色用於
從 ECR 拉取映像。此處未核實 Fargate 在 ap-east-1 的可用性。

## Pod 安全

- 為命名空間加上 **Pod Security Admission** 標籤：應用程式命名空間使用 `pod-security.kubernetes.io/enforce: restricted`，只在需要時使用 `baseline`，`privileged` 只用於系統命名空間。
- 設定 `securityContext`：`runAsNonRoot: true`、`allowPrivilegeEscalation: false`、`readOnlyRootFilesystem: true`（為 `/tmp` 掛載 `emptyDir`）、移除所有 capabilities，以及 `seccompProfile: RuntimeDefault`。
- 對不呼叫 Kubernetes API 的 Pod 設定 `automountServiceAccountToken: false`（Pod Identity 仍然可用，因為它使用自己的 projected token）。
- 以不可變標籤或 digest 從已啟用掃描的 ECR 拉取映像（見 [Amazon ECR 用於映像與 Helm chart](/docs/cloud/aws/containers-eks/ecr-oci-registry)）。
- 使用 NetworkPolicy（啟用後 VPC CNI 支援）預設拒絕命名空間之間的流量。

## 可觀測性

- **Container Insights**：安裝 Amazon CloudWatch Observability EKS 附加元件，收集節點、Pod 與容器指標，並將容器日誌（Fluent Bit）傳送至 CloudWatch Logs。透過 Pod Identity 給予附加元件所需權限。
- 以 JSON 格式輸出日誌到 stdout 與 stderr；不要在唯讀容器內寫入日誌檔案。
- 留意重新啟動次數、OOMKilled 事件、CPU 節流與 Pending Pod。`kubectl get events --sort-by=.lastTimestamp` 是我第一個執行的指令。

## 範例 manifest

命名空間 `web` 中一個 Web API 的示意 Deployment、ServiceAccount、PodDisruptionBudget 與
HorizontalPodAutoscaler。HPA 需要 metrics-server（可作為 EKS 社群附加元件取得）。

```yaml
# illustrative
apiVersion: v1
kind: ServiceAccount
metadata:
  name: web-api
  namespace: web
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web-api
  namespace: web
spec:
  replicas: 3
  strategy:
    type: RollingUpdate
    rollingUpdate:
      maxUnavailable: 0
      maxSurge: 1
  selector:
    matchLabels:
      app: web-api
  template:
    metadata:
      labels:
        app: web-api
    spec:
      serviceAccountName: web-api
      terminationGracePeriodSeconds: 45
      securityContext:
        runAsNonRoot: true
        runAsUser: 10001
        seccompProfile:
          type: RuntimeDefault
      topologySpreadConstraints:
        - maxSkew: 1
          topologyKey: topology.kubernetes.io/zone
          whenUnsatisfiable: ScheduleAnyway
          labelSelector:
            matchLabels:
              app: web-api
      containers:
        - name: web-api
          image: 111122223333.dkr.ecr.ap-east-1.amazonaws.com/web-api:1.4.2
          ports:
            - containerPort: 8080
          resources:
            requests:
              cpu: 250m
              memory: 256Mi
            limits:
              memory: 256Mi
          startupProbe:
            httpGet:
              path: /healthz
              port: 8080
            failureThreshold: 30
            periodSeconds: 2
          readinessProbe:
            httpGet:
              path: /ready
              port: 8080
            periodSeconds: 5
          livenessProbe:
            httpGet:
              path: /healthz
              port: 8080
            periodSeconds: 10
            failureThreshold: 3
          lifecycle:
            preStop:
              sleep:
                seconds: 15
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities:
              drop: ["ALL"]
          volumeMounts:
            - name: tmp
              mountPath: /tmp
      volumes:
        - name: tmp
          emptyDir: {}
---
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: web-api
  namespace: web
spec:
  maxUnavailable: 1
  selector:
    matchLabels:
      app: web-api
---
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: web-api
  namespace: web
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: web-api
  minReplicas: 3
  maxReplicas: 12
  metrics:
    - type: Resource
      resource:
        name: cpu
        target:
          type: Utilization
          averageUtilization: 70
```

## 以 Terraform 逐步設定

### 1. Terraform：IAM 角色與 Pod Identity 關聯

示意 Terraform（hashicorp/aws `>= 6.24, < 7.0`）。它會安裝 Pod Identity Agent 附加元件
（在 EKS Auto Mode 上可略過），建立一個信任 `pods.eks.amazonaws.com` 的角色，並將它與
`web/web-api` service account 關聯。

```hcl
# illustrative
terraform {
  required_version = ">= 1.6"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = ">= 6.24, < 7.0"
    }
  }
}

provider "aws" {
  region = "ap-east-1"
}

variable "cluster_name" {
  type    = string
  default = "contoso-prod"
}

resource "aws_eks_addon" "pod_identity_agent" {
  cluster_name = var.cluster_name
  addon_name   = "eks-pod-identity-agent"
}

data "aws_iam_policy_document" "pod_trust" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRole", "sts:TagSession"]

    principals {
      type        = "Service"
      identifiers = ["pods.eks.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "web_api" {
  name               = "contoso-prod-web-api"
  assume_role_policy = data.aws_iam_policy_document.pod_trust.json
}

data "aws_iam_policy_document" "web_api" {
  statement {
    effect    = "Allow"
    actions   = ["s3:GetObject"]
    resources = ["arn:aws:s3:::contoso-web-assets/*"]
  }
}

resource "aws_iam_role_policy" "web_api" {
  name   = "s3-read"
  role   = aws_iam_role.web_api.id
  policy = data.aws_iam_policy_document.web_api.json
}

resource "aws_eks_pod_identity_association" "web_api" {
  cluster_name    = var.cluster_name
  namespace       = "web"
  service_account = "web-api"
  role_arn        = aws_iam_role.web_api.arn
}
```

### 2. 對應的 CLI 指令與檢查

```bash
# illustrative
aws eks create-addon --cluster-name contoso-prod --addon-name eks-pod-identity-agent --region ap-east-1

aws eks create-pod-identity-association \
  --cluster-name contoso-prod \
  --namespace web \
  --service-account web-api \
  --role-arn arn:aws:iam::111122223333:role/contoso-prod-web-api \
  --region ap-east-1

aws eks list-pod-identity-associations --cluster-name contoso-prod --region ap-east-1
```

#### 主控台步驟 {#console-pod-identity}

主控台涵蓋步驟 1 中 AWS 方面的設定。如果這些資源已由 Terraform 管理，主控台的變更會成為
漂移（drift），並在下次 `terraform apply` 時被還原，因此只使用一種工具。

**Pod Identity Agent add-on**（EKS Auto Mode 可略過）

1. 開啟 Amazon EKS 主控台，並在導覽列選擇區域 `ap-east-1`。
2. 在左側導覽窗格選擇 **Clusters**，然後選擇 `contoso-prod`。
3. 選擇 **Add-ons**，然後選擇 **Get more add-ons**。
4. 勾選 EKS Pod Identity Agent 附加元件方塊右上角的方格，然後選擇 **Next**。
5. 在 **Configure selected add-ons settings** 頁面，於 **Version** 選擇標示為 **latest** 的版本。選擇 **Next**。
6. 在 **Review and add** 頁面選擇 **Create**。
7. 確認該 agent 已列在 `contoso-prod` 的 **Add-ons** 中。

**IAM role and inline policy**

1. 開啟 IAM 主控台 [https://console.aws.amazon.com/iam/](https://console.aws.amazon.com/iam/)。IAM 是全球服務，因此無須選擇區域。
2. 在導覽窗格選擇 **Roles**，然後選擇 **Create role**。
3. 選擇 **Custom trust policy** 角色類型，並貼上 Pod Identity 信任政策。

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Effect": "Allow",
         "Principal": {
           "Service": "pods.eks.amazonaws.com"
         },
         "Action": [
           "sts:AssumeRole",
           "sts:TagSession"
         ]
       }
     ]
   }
   ```

4. 選擇 **Next**。略過權限步驟，再次選擇 **Next**。
5. 在 **Role name** 輸入 `contoso-prod-web-api`，然後選擇 **Create role**。
6. 開啟新角色。在 **Permissions** 分頁選擇 **Add permissions**，然後選擇 **Create inline policy**。
7. 選擇 **JSON** 選項並貼上政策。

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Effect": "Allow",
         "Action": "s3:GetObject",
         "Resource": "arn:aws:s3:::contoso-web-assets/*"
       }
     ]
   }
   ```

8. 選擇 **Next**，輸入 `s3-read` 作為政策名稱並建立政策。此最後一頁的標籤未經與目前主控台核對（not verified against the current console）。

**Pod Identity association**

1. 在 Amazon EKS 主控台選擇 **Clusters**，然後選擇 `contoso-prod`。
2. 在左側導覽窗格選擇 **Access**，然後選擇 **Pod Identity** 分頁。
3. 在 **Pod Identity associations** 選擇 **Create**。
4. 在 **IAM role** 選擇 `contoso-prod-web-api`。清單只會顯示信任 `pods.eks.amazonaws.com` 的角色。
5. 在 **Kubernetes namespace** 輸入 `web`。在 **Kubernetes service account** 輸入 `web-api`。兩者都無須預先存在。
6. 保持 **Disable session tags** 不勾選，然後選擇 **Create**。
7. 確認關聯已出現在 **Pod Identity associations** 中。它不會建立任何 Kubernetes 物件，因此 `kubectl` 不會顯示新內容。

### 3. 命名空間、manifest 與發佈

```bash
# illustrative
kubectl create namespace web
kubectl label namespace web pod-security.kubernetes.io/enforce=restricted
kubectl apply -f web-api.yaml
kubectl -n web rollout status deployment/web-api
# 在建立關聯之前已存在的 Pod 需要重新啟動才能取得憑證
kubectl -n web rollout restart deployment/web-api
kubectl -n web exec deploy/web-api -- env | grep AWS_CONTAINER
```

實際上我會把上述 manifest 打包成 Helm chart 發佈（見 [Amazon EKS 上的 Helm](/docs/cloud/aws/containers-eks/helm-on-eks)）。

主控台無法完成步驟 3。叢集的 **Resources** 頁面只能檢視 **Deployments** 等物件，因此命名空間、
manifest 與重新啟動發佈都需要 `kubectl` 或 Helm。

## 限制

| 限制 | 數值 | 備註 |
| --- | --- | --- |
| 每個叢集的 Pod Identity 關聯數 | 5,000 | 來自 EKS Pod Identity 文件 |
| 每個 service account 的 Pod Identity 角色數 | 1 | 同一帳戶；跨帳戶請使用目標角色 |
| 每節點最大 Pod 數（未啟用 prefix delegation） | ENI 數 x (每個 ENI 的 IP 數 減 1) + 2 | 依執行個體類型而異 |
| 最大 Pod 數上限，managed node groups（無自訂 AMI） | 少於 30 個 vCPU 為 110，以上為 250 | 覆蓋其他 maxPods 設定 |
| 最大 Pod 數上限，EKS Auto Mode | 110 | 若 ENI 上限更低則以其為準 |
| Prefix delegation 的前綴大小 | /28（16 個 IPv4 位址） | 僅限 Linux 節點 |
| EKS Auto Mode 節點最長壽命 | 21 天 | 可調低 |
| 預設 `terminationGracePeriodSeconds` | 30 秒 | Kubernetes 預設值 |
| Kubernetes 版本支援 | 14 個月標準支援加 12 個月延伸支援 | 延伸支援結束時叢集會被自動升級 |

## 費用注意事項

- EKS 控制平面按每叢集每小時計費，延伸支援版本的費率較高。維持在標準支援版本是一種成本控制，而不只是良好習慣。請參閱 [Amazon EKS pricing](https://aws.amazon.com/eks/pricing/)。
- EKS Auto Mode 在其啟動的 EC2 執行個體之上另收管理費；Fargate 按每個 Pod 請求的 vCPU 與記憶體計費。請合理設定 requests：在 Fargate 與 Karpenter 上它們直接決定成本。
- 在大型叢集中，Pod 之間的跨 AZ 流量與 NAT gateway 資料處理費用會很快顯現。ECR 與 S3 的 VPC 端點可減少拉取映像時的 NAT 流量。
- Container Insights 與 CloudWatch Logs 擷取另外計費；請設定日誌保留期。
- 我不在此列出價格，因為價格因區域而異；請查看 ap-east-1 與 ap-southeast-1 的定價頁面。

## 安全最佳實踐

- 每個工作負載一個 service account 與一個 IAM 角色，透過 Pod Identity 授予；節點角色上不放應用程式權限。
- 在應用程式命名空間強制執行 `restricted` Pod Security Standard。
- 以非 root 身分運行，使用唯讀根檔案系統並移除所有 capabilities。
- 限制 Pod 存取 IMDS（節點上使用 IMDSv2 並將 hop limit 設為 1），讓 Pod 無法借用節點角色。
- 預設拒絕的 NetworkPolicy，然後只允許需要的流量。
- 以標籤不可變性或 digest 固定映像，並在 ECR 中掃描。
- 讓叢集保持在標準支援中的 Kubernetes 版本。

## 疑難排解

| 症狀 | 可能原因 | 檢查項目 |
| --- | --- | --- |
| `ImagePullBackOff` / `ErrImagePull` | 標籤錯誤、節點角色缺少 ECR 讀取權限、映像位於其他區域、私有叢集沒有 ECR 與 S3 端點 | `kubectl describe pod`；節點角色具有 `AmazonEC2ContainerRegistryReadOnly`（或同等權限）；見 ECR 頁面 |
| Pod 事件中出現來自 ECR 的 `401` / `403` | 節點角色或儲存庫政策拒絕 `ecr:BatchGetImage` / `ecr:GetDownloadUrlForLayer`，跨帳戶拉取但沒有儲存庫政策 | 儲存庫政策與節點角色；kubelet 拉取映像不使用 Pod Identity |
| `CrashLoopBackOff` | 應用程式啟動即退出、缺少設定或 secret、liveness probe 過於激進 | `kubectl logs --previous`；探針設定；startup probe |
| `OOMKilled` | 記憶體 limit 太低或記憶體洩漏 | `kubectl describe pod` 的上一個狀態；提高 limit 或修正洩漏 |
| `Pending` 並顯示 `Insufficient cpu` / `memory` | Requests 放不進任何節點，自動擴展器也無法新增節點 | Requests 與節點大小比較；Karpenter NodePool 上限；node group 最大數量 |
| `Pending` 並顯示 taint 或 affinity 訊息 | 缺少 toleration，或 affinity / topology spread 無法滿足 | Pod 事件；考慮為 spread 使用 `ScheduleAnyway` |
| Pod 卡在 `ContainerCreating`，`failed to assign an IP address` | 子網 IP 耗盡，或 prefix delegation 找不到連續的 /28 | 每個子網的空閒 IP；`aws-node` 日誌；新增子網或 CIDR 保留 |
| 部署期間 ALB 回傳 502 | 沒有 preStop 延遲、寬限期太短、沒有 readiness gates | 見上方優雅關閉一節 |
| AWS SDK `Unable to locate credentials` | 該命名空間與 service account 沒有關聯、agent 未運行、Pod 在建立關聯之前已建立 | `aws eks list-pod-identity-associations`；agent DaemonSet；重新啟動 Pod |
| `UPGRADE FAILED: another operation is in progress` | 上一次 Helm release 操作被中斷 | 見 [Amazon EKS 上的 Helm](/docs/cloud/aws/containers-eks/helm-on-eks) 的疑難排解 |

## 常見陷阱

| 陷阱 | 為何有害 | 修正方法 |
| --- | --- | --- |
| 裸 Pod 或 `replicas: 1` | 節點排空或故障即導致停機 | 使用 3 個副本的 Deployment、PDB，並分散於多個 AZ |
| 沒有 requests | Pod 變成 BestEffort，最先被驅逐，且排程器會把節點塞得過滿 | 每個容器都設 requests，再加上 LimitRange |
| Liveness probe 呼叫資料庫 | 資料庫短暫故障會令所有 Pod 重新啟動 | Liveness 只檢查本地，依賴檢查只放在 readiness |
| `maxUnavailable: 0` 的 PDB | 節點排空與升級會卡住 | 至少允許一個中斷 |
| 以節點角色提供應用程式權限 | 節點上的每個 Pod 都會得到這些權限 | 每個工作負載使用 Pod Identity |
| Pod 子網太小 | IP 耗盡令擴展停止 | 規劃 Pod IP、prefix delegation、CIDR 保留 |
| 期望 Fargate 支援 Pod Identity | 那裏不支援 | Fargate Pod 使用 IRSA |
| 編輯 EKS Auto Mode 內建 NodePool | 變更可能被覆寫 | 建立你自己的 NodePool |

## 生產環境檢查清單

- [ ] 每個工作負載都是 Deployment（或 StatefulSet / Job），至少 3 個副本分散於多個 AZ。
- [ ] 每個容器都設有 CPU 與記憶體 requests；已設定記憶體 limits；每個命名空間都有 LimitRange。
- [ ] 已調校 startup、readiness 與 liveness 探針；liveness 不依賴下游服務。
- [ ] preStop 延遲、`terminationGracePeriodSeconds` 與 ALB 取消註冊延遲互相配合；已啟用 readiness gates。
- [ ] 每個服務都有允許至少一個中斷的 PodDisruptionBudget。
- [ ] 在 `topology.kubernetes.io/zone` 上設定 topology spread。
- [ ] Pod 子網大小已預留增長空間；上線前已決定是否使用 prefix delegation。
- [ ] 每個工作負載都有 EKS Pod Identity 關聯；節點角色只有節點所需權限。
- [ ] 已強制執行 `restricted` Pod Security Standard；非 root、唯讀根檔案系統。
- [ ] 已設定 Container Insights（或同等方案）與日誌保留期。
- [ ] 叢集位於標準支援中的 Kubernetes 版本，並已排定升級計劃。
- [ ] 已確認功能（Auto Mode、Fargate）在 ap-east-1 與 ap-southeast-1 的可用性。

## 參考資料

- [Amazon EKS Kubernetes versions (standard and extended support)](https://docs.aws.amazon.com/eks/latest/userguide/kubernetes-versions.html)
- [Learn how EKS Pod Identity grants pods access to AWS services](https://docs.aws.amazon.com/eks/latest/userguide/pod-identities.html)
- [Set up the Amazon EKS Pod Identity Agent](https://docs.aws.amazon.com/eks/latest/userguide/pod-id-agent-setup.html)
- [Create an Amazon EKS add-on](https://docs.aws.amazon.com/eks/latest/userguide/creating-an-add-on.html)
- [Create IAM role with trust policy required by EKS Pod Identity](https://docs.aws.amazon.com/eks/latest/userguide/pod-id-role.html)
- [Assign an IAM role to a Kubernetes service account](https://docs.aws.amazon.com/eks/latest/userguide/pod-id-association.html)
- [View Kubernetes resources in the AWS Management Console](https://docs.aws.amazon.com/eks/latest/userguide/view-kubernetes-resources.html)
- [IAM: Create a role using custom trust policies](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_create_for-custom.html)
- [IAM: Adding and removing IAM identity permissions](https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies_manage-attach-detach.html)
- [IAM roles for service accounts (IRSA)](https://docs.aws.amazon.com/eks/latest/userguide/iam-roles-for-service-accounts.html)
- [Assign more IP addresses to nodes with prefixes](https://docs.aws.amazon.com/eks/latest/userguide/cni-increase-ip-addresses.html)
- [Assign security groups to individual pods](https://docs.aws.amazon.com/eks/latest/userguide/security-groups-for-pods.html)
- [Automate cluster infrastructure with EKS Auto Mode](https://docs.aws.amazon.com/eks/latest/userguide/automode.html)
- [Simplify compute management with AWS Fargate](https://docs.aws.amazon.com/eks/latest/userguide/fargate.html)
- [Choose an optimal Amazon EC2 node instance type (max pods)](https://docs.aws.amazon.com/eks/latest/userguide/choosing-instance-type.html)
- [EKS Best Practices: prefix mode for Linux](https://docs.aws.amazon.com/eks/latest/best-practices/prefix-mode-linux.html)
- [Install the CloudWatch Observability EKS add-on](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/install-CloudWatch-Observability-EKS-addon.html)
- [Kubernetes: Pod lifecycle](https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/)
- [Kubernetes: Configure liveness, readiness and startup probes](https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/)
- [Kubernetes: Pod quality of service classes](https://kubernetes.io/docs/concepts/workloads/pods/pod-qos/)
- [Kubernetes: Pod topology spread constraints](https://kubernetes.io/docs/concepts/scheduling-eviction/topology-spread-constraints/)
- [Kubernetes: Specifying a disruption budget for your application](https://kubernetes.io/docs/tasks/run-application/configure-pdb/)
- [Kubernetes: Pod Security Admission](https://kubernetes.io/docs/concepts/security/pod-security-admission/)
- [Terraform: aws_eks_pod_identity_association](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/eks_pod_identity_association)
- [Karpenter documentation](https://karpenter.sh/docs/)
- [Amazon EKS pricing](https://aws.amazon.com/eks/pricing/)
