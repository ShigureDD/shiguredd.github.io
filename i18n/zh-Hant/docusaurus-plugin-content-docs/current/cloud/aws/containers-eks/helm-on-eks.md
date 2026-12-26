---
sidebar_position: 2
description: 我如何以 Helm 4 將服務打包並部署到 Amazon EKS，包括 chart 結構、各環境的 values、安全升級、AWS Load Balancer Controller、Terraform helm_release 與 GitHub Actions OIDC。
author: ShigureDD
tags:
  - AWS
  - Kubernetes
  - EKS
  - Helm
keywords:
  - Helm on EKS
  - Helm 4
  - helm upgrade --install
  - rollback-on-failure
  - AWS Load Balancer Controller
  - EKS add-ons
  - helm_release
  - GitHub Actions OIDC
  - External Secrets Operator
last_update:
  date: 2026/12/19 GMT+8
  author: ShigureDD
---

# Amazon EKS 上的 Helm

這是我將服務發佈到 Amazon EKS 所用的設定：每個服務一個 Helm chart，每個環境一個 values
檔案，從 CI 執行帶自動回滾的 `helm upgrade --install`，平台元件以 EKS 附加元件或由 Terraform
管理的 Helm release 安裝，而且 values 檔案中不放任何
secret。本頁的 Azure 版本是 [Azure Kubernetes Service 上的 Helm](/docs/cloud/azure/containers-aks/helm-on-aks)。
Chart 所渲染的 Pod 層級設定在 [Amazon EKS 上的 Pod](/docs/cloud/aws/containers-eks/eks-pods) 中說明，
而將 chart 存放於 ECR 則在 [Amazon ECR 用於映像與 Helm chart](/docs/cloud/aws/containers-eks/ecr-oci-registry) 中介紹。

已於 2026 年 12 月對照官方文件核實。

| 項目 | 數值（2026 年 12 月） |
| --- | --- |
| 目前的 Helm 主要版本 | Helm 4（v4.0.0 於 2025 年 11 月 12 日發佈；我核實時最新的修補版本為 v4.3.3） |
| Helm 3 狀態 | v3.22.x；最後一個功能版本為 3.22.0（2026 年 9 月），安全修補持續至 2027 年 2 月 |
| Kubernetes 相容性 | 每個 Helm 版本支援其建置時對應的 Kubernetes 版本及之前三個版本 |
| Terraform providers | hashicorp/helm 3.x（v3.3.0）、hashicorp/kubernetes 3.x（v3.6.0）、hashicorp/aws `>= 6.24, < 7.0` |
| AWS Load Balancer Controller | EKS 文件中為 v3.6.3（chart 版本與 controller 版本一致） |

## 是甚麼及何時使用

Helm 是 Kubernetes 的套件管理工具。**Chart** 是帶版本的套件，包含範本與預設的
**values**；安裝 chart 會建立一個 **release**（命名空間中的一個名稱）；每次安裝、
升級或回滾都會建立新的 **revision**，預設以 Secret 形式儲存在 release
所在的命名空間（`sh.helm.release.v1.NAME.vN`）。

以下情況適合在 EKS 上使用 Helm：

- 你把同一個服務部署到多個設定不同的環境。
- 你需要安裝有發佈 chart 的第三方元件（AWS Load Balancer Controller、Karpenter、External Secrets Operator）。
- 你希望有 release 歷史記錄與一個指令即可回滾。

不適合的情況：

- 對於以 **EKS 附加元件** 形式提供的核心元件（VPC CNI、CoreDNS、kube-proxy、EBS CSI driver），請使用附加元件，而非上游 chart。
- 如果團隊已在運行 GitOps，就讓 Argo CD 或 Flux 渲染 chart，而不是從 CI 執行 `helm upgrade`。
- 若只有一兩個靜態 manifest，純 YAML 加 Kustomize 可能更簡單。

## 架構

```mermaid
sequenceDiagram
    participant G as GitHub Actions
    participant S as AWS STS
    participant R as Amazon ECR
    participant K as EKS API server
    G->>S: AssumeRoleWithWebIdentity (OIDC token)
    S-->>G: Temporary credentials
    G->>R: helm registry login and pull chart
    G->>K: helm upgrade --install --rollback-on-failure
    K-->>G: Resources ready or rollback
```

## Helm 概念

| 術語 | 含義 | 存放位置 |
| --- | --- | --- |
| Chart | 範本、預設 values 與中繼資料（`Chart.yaml`） | Git、chart 儲存庫，或 ECR 等 OCI registry |
| Values | 依序合併的設定：chart 預設值，然後每個 `-f` 檔案，再然後 `--set` | `values.yaml`、`values-prod.yaml` |
| Release | 一個已安裝的 chart 實例 | Kubernetes 命名空間 |
| Revision | 每次操作後 release 的編號快照 | Release 命名空間中的 Secret |
| Hook | 在生命週期某個時間點執行的資源（例如 pre-upgrade 遷移 Job） | 帶有 hook 註解的 chart 範本 |

## Helm 3 與 Helm 4 比較

| 範疇 | Helm 3 | Helm 4 |
| --- | --- | --- |
| 套用方式 | 用戶端三方合併 | **新的** release 預設使用 server-side apply；由 Helm 3 建立的 release 會維持 client-side apply，直到你傳入 `--server-side` |
| 就緒等待 | 舊式等待邏輯 | 以 kstatus 為基礎的 watcher（`--wait` 預設為 `watcher` 策略；亦有 `hookOnly` 與 `legacy`） |
| 失敗時回滾 | `--atomic` | `--rollback-on-failure`（已改名） |
| 強制更新 | `--force` | `--force-replace`（已改名）；server-side apply 衝突時使用 `--force-conflicts` |
| 插件 | 可執行檔插件 | 插件類型（CLI、getter、post-renderer）、可選的 Wasm 執行環境、預設驗證來源；post-renderer 必須是插件 |
| OCI | 支援 | `helm registry login` 只接受主機名稱（不含 URL 路徑）；可按 digest 安裝（`chart@sha256:...`） |
| Charts | apiVersion v2 | apiVersion v2 仍然可用；chart API v3 正在引入中 |
| 支援 | 安全修補持續至 2027 年 2 月 | 目前版本 |

我的建議：新工作使用 Helm 4，在 CI 中固定確切的 Helm 版本，並在把流水線從 Helm 3 切換之前，
以 `helm template` 與 dry run 測試現有 chart。

## 最小化的 chart

```text
web-api/
  Chart.yaml
  values.yaml
  values-dev.yaml
  values-prod.yaml
  templates/
    _helpers.tpl
    deployment.yaml
    service.yaml
    serviceaccount.yaml
    pdb.yaml
    ingress.yaml
```

`Chart.yaml`（示意）：

```yaml
apiVersion: v2
name: web-api
description: Contoso web API
type: application
version: 0.3.0        # chart version, bump on every chart change
appVersion: "1.4.2"   # application image version
```

`values.yaml`（示意預設值）：

```yaml
replicaCount: 2
image:
  repository: 111122223333.dkr.ecr.ap-east-1.amazonaws.com/web-api
  tag: ""             # defaults to .Chart.AppVersion
serviceAccount:
  name: web-api
resources:
  requests:
    cpu: 250m
    memory: 256Mi
  limits:
    memory: 256Mi
ingress:
  enabled: false
  host: api.example.com
podDisruptionBudget:
  maxUnavailable: 1
```

`templates/_helpers.tpl` 與 `templates/deployment.yaml`（示意，已精簡）：

```yaml
{{- define "web-api.labels" -}}
app.kubernetes.io/name: {{ .Chart.Name }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}
```

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: {{ .Release.Name }}
  labels:
    {{- include "web-api.labels" . | nindent 4 }}
spec:
  replicas: {{ .Values.replicaCount }}
  selector:
    matchLabels:
      {{- include "web-api.labels" . | nindent 6 }}
  template:
    metadata:
      labels:
        {{- include "web-api.labels" . | nindent 8 }}
    spec:
      serviceAccountName: {{ .Values.serviceAccount.name }}
      containers:
        - name: web-api
          image: "{{ .Values.image.repository }}:{{ .Values.image.tag | default .Chart.AppVersion }}"
          ports:
            - containerPort: 8080
          resources:
            {{- toYaml .Values.resources | nindent 12 }}
```

完整的 Pod spec（探針、preStop、securityContext、topology spread）就是
[Amazon EKS 上的 Pod](/docs/cloud/aws/containers-eks/eks-pods) 中的那一份，以同樣方式範本化。

## 各環境的 values

`values-dev.yaml`：

```yaml
replicaCount: 1
ingress:
  enabled: true
  host: api.dev.example.com
podDisruptionBudget:
  maxUnavailable: 1
```

`values-prod.yaml`：

```yaml
replicaCount: 3
image:
  tag: "1.4.2"
ingress:
  enabled: true
  host: api.example.com
resources:
  requests:
    cpu: 500m
    memory: 512Mi
  limits:
    memory: 512Mi
```

我遵守的規則：`values.yaml` 中的預設值對任何環境都安全，環境檔案只包含
差異，生產環境一律固定映像標籤，而任何 values 檔案都不放 secret
（見下方 Secrets 一節）。

## 升級、回滾與歷史記錄

```bash
# illustrative, Helm 4
helm lint ./web-api -f ./web-api/values-prod.yaml
helm template web-api ./web-api -n web -f ./web-api/values-prod.yaml > /tmp/rendered.yaml

# Preview the change against the live release (helm-diff plugin)
helm diff upgrade web-api ./web-api -n web -f ./web-api/values-prod.yaml

helm upgrade --install web-api ./web-api \
  --namespace web --create-namespace \
  -f ./web-api/values-prod.yaml \
  --rollback-on-failure --wait --timeout 10m \
  --history-max 10

helm history web-api -n web
helm rollback web-api 6 -n web --wait
```

- `--rollback-on-failure` 會在升級失敗時回滾至上一個成功的 release，並將 `--wait` 設為 watcher 策略。在 Helm 3 上，相同的旗標是 `--atomic`。
- `--timeout` 必須涵蓋你最慢的發佈：若 preStop 為 15 秒、3 個副本逐一滾動，預設的 5 分鐘可能不太夠。
- `--history-max` 讓 release Secret 的數量保持有上限（預設 10）。
- **helm-diff**：在 Helm 3 上以 `helm plugin install https://github.com/databus23/helm-diff` 安裝。Helm 4 預設會驗證插件來源，因此請依照插件 README 中的 Helm 4 說明（從已簽署的 release tarball 安裝）。

## Load balancer controller

AWS Load Balancer Controller 把 Kubernetes Ingress（ALB）與 type 為 LoadBalancer 的 Service
（NLB）轉換為 AWS 負載平衡器。它以 Helm 安裝，而非 EKS 附加元件。EKS Auto Mode 內建
負載平衡，因此在 Auto Mode 叢集上可略過本節。

1. 依你安裝的版本，從 controller 的 `iam_policy.json` 建立 IAM 政策。
2. 透過 Pod Identity（Fargate 上則用 IRSA）把該政策授予 controller 的 service account。
3. 以固定版本安裝 chart。

```bash
# illustrative
curl -o iam_policy.json https://raw.githubusercontent.com/kubernetes-sigs/aws-load-balancer-controller/v3.6.3/docs/install/iam_policy.json
aws iam create-policy --policy-name AWSLoadBalancerControllerIAMPolicy --policy-document file://iam_policy.json

eksctl create podidentityassociation \
  --cluster contoso-prod \
  --namespace kube-system \
  --service-account-name aws-load-balancer-controller \
  --permission-policy-arns arn:aws:iam::111122223333:policy/AWSLoadBalancerControllerIAMPolicy \
  --role-name AmazonEKSLoadBalancerControllerRole \
  --create-service-account \
  --region ap-east-1

helm repo add eks https://aws.github.io/eks-charts
helm repo update eks
helm install aws-load-balancer-controller eks/aws-load-balancer-controller \
  -n kube-system \
  --set clusterName=contoso-prod \
  --set serviceAccount.create=false \
  --set serviceAccount.name=aws-load-balancer-controller \
  --version 3.6.3
```

如果 Pod 無法存取 IMDS（hop limit 為 1、Fargate、hybrid nodes），還需傳入 `--set region=ap-east-1`
與 `--set vpcId=...`。上游專案有比 EKS 文件所固定版本更新的發佈
（撰寫時為 v3.8.0）；升級前請閱讀 release notes 並使用對應的 `iam_policy.json`。
`helm upgrade` **不會** 更新 controller 的 CRD：升級前請先套用 chart 的
`crds.yaml`（若使用 Gateway API，亦需套用 `gateway-crds.yaml`）。

### 主控台步驟 {#console-lbc-iam}

主控台可完成步驟 1 與 2。主控台無法安裝 Helm chart，因此步驟 3 仍使用 Helm 或
Terraform。如果這些資源由 Terraform 管理（如下方的設定），主控台的變更會成為漂移（drift），
並在下次 `terraform apply` 時被還原，因此只使用一種工具。

**IAM policy**（IAM 政策）

1. 依你安裝的 controller 版本下載 `iam_policy.json`，做法與上方第一個指令相同。
2. 開啟 IAM 主控台 [https://console.aws.amazon.com/iam/](https://console.aws.amazon.com/iam/)。IAM 是全球服務，因此無須選擇區域。
3. 在導覽窗格選擇 **Policies**，然後選擇 **Create policy**。
4. 在 **Policy editor** 區段選擇 **JSON** 選項，並貼上 `iam_policy.json` 的內容。
5. 主控台會對 **ELB** 服務顯示警告，但不會對 **ELB v2** 顯示。可忽略 **ELB** 的警告。處理其他警告後選擇 **Next**。
6. 在 **Review and create** 頁面的 **Policy Name** 輸入 `AWSLoadBalancerControllerIAMPolicy`。選擇 **Create policy**。

**IAM role**（IAM 角色）

1. 在 IAM 主控台選擇 **Roles**，然後選擇 **Create role**。
2. 選擇 **Custom trust policy** 角色類型，並貼上 Pod Identity 信任政策。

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

3. 選擇 **Next**。略過權限步驟，再次選擇 **Next**。
4. 在 **Role name** 輸入 `AmazonEKSLoadBalancerControllerRole`，然後選擇 **Create role**。
5. 在導覽窗格選擇 **Policies**，並選取 `AWSLoadBalancerControllerIAMPolicy` 旁的選項按鈕。
6. 選擇 **Actions**，然後選擇 **Attach**。選取 `AmazonEKSLoadBalancerControllerRole`，然後選擇 **Attach policy**。

**Pod Identity association**（Pod Identity 關聯）

1. 開啟 Amazon EKS 主控台，並在導覽列選擇區域 `ap-east-1`。
2. 選擇 **Clusters**，然後選擇 `contoso-prod`。
3. 在左側導覽窗格選擇 **Access**，然後選擇 **Pod Identity** 分頁。
4. 在 **Pod Identity associations** 選擇 **Create**。
5. 在 **IAM role** 選擇 `AmazonEKSLoadBalancerControllerRole`。在 **Kubernetes namespace** 輸入 `kube-system`。在 **Kubernetes service account** 輸入 `aws-load-balancer-controller`。
6. 保持 **Disable session tags** 不勾選，然後選擇 **Create**。
7. 確認關聯已出現在 **Pod Identity associations** 中。

與加上 `--create-service-account` 的 `eksctl` 不同，主控台不會建立 Kubernetes service account。
請以 `--set serviceAccount.create=true` 安裝 chart，由 chart 建立該 service account，做法與下方的
Terraform `helm_release` 相同。

## EKS 附加元件與 Helm chart 比較

| 元件 | 我的安裝方式 | 原因 |
| --- | --- | --- |
| Amazon VPC CNI、CoreDNS、kube-proxy | EKS 附加元件 | AWS 按 Kubernetes 版本驗證版本，並隨叢集一同升級 |
| Amazon EBS CSI driver、EFS CSI driver | EKS 附加元件 | 同上，另外附加元件 API 支援 Pod Identity |
| EKS Pod Identity Agent | EKS 附加元件（Auto Mode 上不需要） | 只以附加元件形式發佈 |
| CloudWatch Observability agent | EKS 附加元件 | 獲 AWS 支援 |
| metrics-server | EKS 社群附加元件或 Helm | 社群附加元件經 AWS 檢查相容性，但 AWS 只支援生命週期操作 |
| AWS Load Balancer Controller | Helm（Terraform `helm_release`） | 不是 EKS 附加元件 |
| Karpenter | Helm（OCI chart） | 不是 EKS 附加元件；Auto Mode 上不需要 |
| External Secrets Operator | Helm | 不是 EKS 附加元件 |

切勿以兩種方式管理同一個元件（例如 CoreDNS 同時作為附加元件與 Helm
release）：它們會爭奪同一批物件。

## 以 Terraform 逐步設定

### 1. Terraform：使用 helm provider v3 的 helm_release

hashicorp/helm provider v3 把巢狀區塊改為屬性：使用 `kubernetes = { ... }`、
`exec = { ... }` 與 `set = [ { ... } ]`，取代 `kubernetes { }` 與重複的 `set { }` 區塊。
示意設定：

```hcl
# illustrative
terraform {
  required_version = ">= 1.6"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = ">= 6.24, < 7.0"
    }
    helm = {
      source  = "hashicorp/helm"
      version = "~> 3.3"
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

data "aws_eks_cluster" "this" {
  name = var.cluster_name
}

provider "helm" {
  kubernetes = {
    host                   = data.aws_eks_cluster.this.endpoint
    cluster_ca_certificate = base64decode(data.aws_eks_cluster.this.certificate_authority[0].data)
    exec = {
      api_version = "client.authentication.k8s.io/v1beta1"
      command     = "aws"
      args        = ["eks", "get-token", "--cluster-name", var.cluster_name, "--region", "ap-east-1"]
    }
  }
}

resource "aws_iam_policy" "lbc" {
  name   = "AWSLoadBalancerControllerIAMPolicy"
  policy = file("${path.module}/iam_policy.json")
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

resource "aws_iam_role" "lbc" {
  name               = "AmazonEKSLoadBalancerControllerRole"
  assume_role_policy = data.aws_iam_policy_document.pod_trust.json
}

resource "aws_iam_role_policy_attachment" "lbc" {
  role       = aws_iam_role.lbc.name
  policy_arn = aws_iam_policy.lbc.arn
}

resource "aws_eks_pod_identity_association" "lbc" {
  cluster_name    = var.cluster_name
  namespace       = "kube-system"
  service_account = "aws-load-balancer-controller"
  role_arn        = aws_iam_role.lbc.arn
}

resource "helm_release" "aws_lbc" {
  name       = "aws-load-balancer-controller"
  repository = "https://aws.github.io/eks-charts"
  chart      = "aws-load-balancer-controller"
  version    = "3.6.3"
  namespace  = "kube-system"

  atomic          = true
  cleanup_on_fail = true
  wait            = true
  timeout         = 600
  max_history     = 10

  set = [
    { name = "clusterName", value = var.cluster_name },
    { name = "serviceAccount.create", value = "true" },
    { name = "serviceAccount.name", value = "aws-load-balancer-controller" },
  ]

  depends_on = [aws_eks_pod_identity_association.lbc]
}
```

我把平台 release（controller、operator）放在 Terraform，應用程式 release 則放在 CI 或
GitOps，這樣 `terraform apply` 永遠不會回滾應用程式的部署。

### 2. 以 OIDC 從 GitHub Actions 連接 AWS

1. 為 `token.actions.githubusercontent.com` 建立 IAM OIDC 身分提供者，audience 為 `sts.amazonaws.com`。
2. 建立一個部署角色，其信任政策將 `token.actions.githubusercontent.com:sub` 限制為你的儲存庫與環境，例如 `repo:contoso/web-api:environment:prod`。
3. 以 **EKS access entry** 加上限定命名空間範圍的存取政策（例如在命名空間 `web` 上的 `AmazonEKSEditPolicy`）授予角色叢集存取權，而非叢集管理員。

```bash
# illustrative
aws eks create-access-entry --cluster-name contoso-prod \
  --principal-arn arn:aws:iam::111122223333:role/github-deploy-web-api --region ap-east-1
aws eks associate-access-policy --cluster-name contoso-prod \
  --principal-arn arn:aws:iam::111122223333:role/github-deploy-web-api \
  --policy-arn arn:aws:eks::aws:cluster-access-policy/AmazonEKSEditPolicy \
  --access-scope type=namespace,namespaces=web --region ap-east-1
```

Workflow（示意）：

```yaml
name: deploy-web-api
on:
  push:
    branches: [main]
permissions:
  id-token: write
  contents: read
jobs:
  deploy:
    runs-on: ubuntu-latest
    environment: prod
    steps:
      - uses: actions/checkout@v7
      - uses: aws-actions/configure-aws-credentials@v6
        with:
          role-to-assume: arn:aws:iam::111122223333:role/github-deploy-web-api
          aws-region: ap-east-1
      - name: Install Helm
        run: |
          curl -fsSL https://get.helm.sh/helm-v4.3.3-linux-amd64.tar.gz | tar -xz
          sudo mv linux-amd64/helm /usr/local/bin/helm
          helm version
      - name: Deploy
        run: |
          aws eks update-kubeconfig --name contoso-prod --region ap-east-1
          helm upgrade --install web-api ./charts/web-api \
            --namespace web \
            -f ./charts/web-api/values-prod.yaml \
            --set image.tag=${{ github.sha }} \
            --rollback-on-failure --wait --timeout 10m
```

**GitOps 替代方案**：使用 Argo CD 時，CI 只負責建置並推送映像與 chart，然後在
Git 儲存庫中更新映像標籤；Argo CD 渲染 chart 並同步叢集。Argo CD 只用
Helm 來渲染範本，因此在這個模式下不會使用 Helm release 歷史記錄（`helm history`）。

#### 主控台步驟 {#console-github-oidc}

主控台可完成步驟 1 至 3。Workflow 本身仍在 GitHub。如果 provider、角色或 access entry 由
Terraform 管理，主控台的變更會成為漂移（drift），因此只使用一種工具。

**OIDC identity provider**（OIDC 身分提供者）

1. 開啟 IAM 主控台 [https://console.aws.amazon.com/iam/](https://console.aws.amazon.com/iam/)。IAM 是全球服務，因此無須選擇區域。
2. 在導覽窗格選擇 **Identity providers**，然後選擇 **Add provider**。
3. 在 **Configure provider** 選擇 **OpenID Connect**。
4. 在 **Provider URL** 輸入 `https://token.actions.githubusercontent.com`。在 **Audience** 輸入 `sts.amazonaws.com`。
5. 選擇 **Add provider**。

**Deploy role**（部署角色）

**Web identity** 角色精靈會要求填寫 **GitHub organization**、**GitHub repository** 與
**GitHub branch**，並建立以分支為準的條件。本頁改為把角色限制於 `prod` 環境，因此請使用
自訂信任政策。

1. 在 IAM 主控台選擇 **Roles**，然後選擇 **Create role**。
2. 選擇 **Custom trust policy** 角色類型，並貼上信任政策。

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Effect": "Allow",
         "Principal": {
           "Federated": "arn:aws:iam::111122223333:oidc-provider/token.actions.githubusercontent.com"
         },
         "Action": "sts:AssumeRoleWithWebIdentity",
         "Condition": {
           "StringEquals": {
             "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
             "token.actions.githubusercontent.com:sub": "repo:contoso/web-api:environment:prod"
           }
         }
       }
     ]
   }
   ```

3. 選擇 **Next**。略過權限步驟，再次選擇 **Next**。
4. 在 **Role name** 輸入 `github-deploy-web-api`，然後選擇 **Create role**。
5. Workflow 會執行 `aws eks update-kubeconfig`，而它會呼叫 `eks:DescribeCluster`。請以 **Policies**、**Actions** 與 **Attach** 附加一個允許此操作的受管政策，做法與 load balancer controller 的步驟相同。

**EKS access entry**（EKS 存取項目）

1. 開啟 Amazon EKS 主控台，並在導覽列選擇區域 `ap-east-1`。
2. 選擇 **Clusters**，然後選擇 `contoso-prod`。
3. 在左側導覽窗格選擇 **Access**，然後選擇 **Access entries** 分頁。
4. 選擇 **Create access entry**。
5. 在 **IAM principal** 選擇 `arn:aws:iam::111122223333:role/github-deploy-web-api`。保留預設的 **Type**，即 **Standard**。**Username** 與 **Groups** 留空，然後選擇 **Next**。
6. 在 **Add access policy** 頁面的 **Policy name** 選擇 `AmazonEKSEditPolicy`。
7. 選擇 **Kubernetes namespace**，在 **Namespace** 輸入 `web`，然後選擇 **Next**。
8. 檢視設定，然後選擇 **Create**。
9. 確認該角色已列在 **Access entries** 分頁。開啟該項目，確認 `AmazonEKSEditPolicy` 的範圍為命名空間 `web`。

## Secrets

不要把 secret 放在 values 檔案或 `--set` 參數中：它們最終會出現在 release Secret、CI
日誌與 Git 歷史記錄中。在 EKS 上效果良好的兩種模式：

- **External Secrets Operator**（以 Helm 安裝）把 AWS Secrets Manager 或 SSM Parameter Store 的項目同步為 Kubernetes Secret。透過 Pod Identity 給予 operator 的 service account 讀取權限。
- **Secrets Store CSI Driver 搭配 AWS provider（ASCP）** 在 Pod 啟動時將 secret 掛載為檔案，除非你要求，否則不會建立 Kubernetes Secret。AWS provider 可作為 EKS 附加元件取得。

示意 External Secrets 資源：

```yaml
apiVersion: external-secrets.io/v1
kind: ClusterSecretStore
metadata:
  name: aws-secrets-manager
spec:
  provider:
    aws:
      service: SecretsManager
      region: ap-east-1
---
apiVersion: external-secrets.io/v1
kind: ExternalSecret
metadata:
  name: web-api
  namespace: web
spec:
  refreshInterval: 1h
  secretStoreRef:
    kind: ClusterSecretStore
    name: aws-secrets-manager
  target:
    name: web-api-secrets
  data:
    - secretKey: DATABASE_URL
      remoteRef:
        key: prod/web-api
        property: database_url
```

之後 chart 以 `envFrom` 或 `secretKeyRef` 引用 `web-api-secrets`，本身不包含任何
secret 值。

## 限制

| 限制 | 數值 | 備註 |
| --- | --- | --- |
| 每個 Helm 版本支援的 Kubernetes 版本 | 建置時對應的版本及之前三個版本（n-3） | Helm 版本差異政策 |
| `helm upgrade` 預設保留的 revision 數 | 10（`--history-max`） | 0 代表不設上限 |
| 預設 `--timeout` | 5 分鐘 | 每個 Kubernetes 操作 |
| Helm 3 安全修補 | 持續至 2027 年 2 月 | 規劃遷移至 Helm 4 |
| Release Secret 大小 | 受 Kubernetes Secret 大小上限（1 MiB）限制 | 非常大的 chart 可能觸及 |
| Chart 的 `crds/` 資料夾中的 CRD | 只在首次安裝時安裝，Helm 永不升級或刪除 | 另行升級 CRD |

## 費用注意事項

Helm 本身免費。費用來自 chart 所建立的資源：load balancer controller 建立的 ALB 與 NLB
（每個 Ingress group 或 LoadBalancer Service 都是一個收費的負載平衡器）、
PersistentVolumeClaim 產生的 EBS 磁碟區，以及 Pod 所需的節點。在合適情況下以
`alb.ingress.kubernetes.io/group.name` 把多個 Ingress 合併到同一個 ALB，並刪除預覽用的 release。
請參閱 [Elastic Load Balancing pricing](https://aws.amazon.com/elasticloadbalancing/pricing/) 與
[Amazon EKS pricing](https://aws.amazon.com/eks/pricing/)。

## 安全最佳實踐

- 在 CI 中固定 chart 版本（`--version`）與 Helm 本身的版本；從你自己的 ECR 儲存庫安裝 chart，盡可能按 digest 安裝。
- 以透過 GitHub OIDC 擔任、並由 EKS access entry 限定於目標命名空間的 CI 角色部署；不使用長期 AWS 金鑰。
- 不把 secret 放進 values；使用 External Secrets Operator 或 Secrets Store CSI Driver。
- 在 pull request 中檢視渲染後的 manifest（`helm template`、`helm diff`）。
- 為以 Helm 安裝的 controller 提供各自的 Pod Identity 角色，並使用供應商提供的最小權限政策。
- Chart 不會自行更新：請追蹤第三方 chart（例如 load balancer controller）的安全發佈。

## 疑難排解

| 症狀 | 可能原因 | 修正方法 |
| --- | --- | --- |
| `UPGRADE FAILED: another operation (install/upgrade/rollback) is in progress` | 上一次操作被終止（CI 逾時、工作被取消），令 release 停留在 `pending-upgrade` 或 `pending-install` | 確認沒有其他工作在執行，然後 `helm history`；`helm rollback RELEASE LAST_GOOD_REVISION`；最後手段是刪除卡住的 `sh.helm.release.v1.RELEASE.vN` Secret |
| 升級逾時，然後回滾 | Pod 始終未就緒：`ImagePullBackOff`、`CrashLoopBackOff` 或 `Pending` | `kubectl get pods`、`kubectl describe pod`；見 [Amazon EKS 上的 Pod](/docs/cloud/aws/containers-eks/eks-pods) 的疑難排解表 |
| 從 ECR 拉取 OCI chart 時出現 `401` 或 `403` | Token 過期（12 小時）、區域錯誤，或缺少 `ecr:BatchGetImage` | 重新執行 `helm registry login`；見 [Amazon ECR 用於映像與 Helm chart](/docs/cloud/aws/containers-eks/ecr-oci-registry) |
| `rendered manifests contain a resource that already exists` | 物件由 kubectl 或另一個 release 建立 | 以 `--take-ownership` 接管，或刪除後讓 Helm 重新建立 |
| 遷移至 Helm 4 後出現 server-side apply 衝突 | 另一個 field manager（kubectl、某個 controller）擁有該欄位 | 修正擁有者；只在確定時才使用 `--force-conflicts` |
| 升級後新的 CRD 欄位被忽略 | Helm 不會升級 CRD | 先以 `kubectl apply` 套用新的 CRD |
| CI 中出現 `Error: Kubernetes cluster unreachable` | 未建立 kubeconfig，或角色沒有 access entry | `aws eks update-kubeconfig`；檢查 access entry 與政策範圍 |

## 常見陷阱

| 陷阱 | 為何有害 | 修正方法 |
| --- | --- | --- |
| Values 檔案中有 secret | 會儲存在 release Secret 與 Git 中 | External Secrets Operator 或 Secrets Store CSI |
| 未固定 chart 版本 | 依賴升級未經審查就生效 | 處處使用 `--version`，以 Renovate 或 Dependabot 處理版本提升 |
| 同一元件既是附加元件又是 Helm release | 物件在兩個擁有者之間反覆切換 | 每個元件只選一種方式 |
| CI 工作在升級中途被取消 | Release 卡在 pending 狀態 | CI 並行限制、`--rollback-on-failure`、足夠長的 `--timeout` |
| 在 Helm 4 腳本中使用 `--atomic` | 旗標已改名；腳本與文件脫節 | 使用 `--rollback-on-failure` |
| 期望 `helm upgrade` 更新 CRD | Controller 因缺少欄位而出錯 | 另行套用 CRD |
| CI 角色擁有叢集管理員權限 | 一個外洩的 workflow 就能改動一切 | 限定命名空間範圍的存取政策 |

## 生產環境檢查清單

- [ ] CI 中已固定 Helm 版本（新流水線使用 Helm 4；Helm 3 遷移已計劃於 2027 年 2 月前完成）。
- [ ] 每個服務一個 chart，帶版本並推送到 ECR；每個環境都固定 chart 與映像版本。
- [ ] 在 pull request 中執行 `helm lint`、`helm template` 與 `helm diff`。
- [ ] 部署使用 `helm upgrade --install --rollback-on-failure --wait`，並設定合理的 `--timeout`。
- [ ] CI 使用 GitHub OIDC、部署角色，以及限定命名空間範圍的 EKS access entry。
- [ ] 核心元件以 EKS 附加元件安裝；controller 以固定版本的 Terraform `helm_release` 安裝。
- [ ] 在升級 chart 前先升級 load balancer controller 的 CRD。
- [ ] Values 中沒有 secret；已部署 External Secrets Operator 或 Secrets Store CSI。
- [ ] 已備有卡住 release 的運行手冊，並已測試回滾。

## 參考資料

- [Deploy applications with Helm on Amazon EKS](https://docs.aws.amazon.com/eks/latest/userguide/helm.html)
- [Install AWS Load Balancer Controller with Helm](https://docs.aws.amazon.com/eks/latest/userguide/lbc-helm.html)
- [AWS add-ons available for Amazon EKS](https://docs.aws.amazon.com/eks/latest/userguide/workloads-add-ons-available-eks.html)
- [Community add-ons for Amazon EKS](https://docs.aws.amazon.com/eks/latest/userguide/community-addons.html)
- [Grant IAM users access to Kubernetes with EKS access entries](https://docs.aws.amazon.com/eks/latest/userguide/access-entries.html)
- [Use AWS Secrets Manager secrets in Amazon EKS pods (ASCP)](https://docs.aws.amazon.com/secretsmanager/latest/userguide/integrating_ascp_irsa.html)
- [Assign an IAM role to a Kubernetes service account](https://docs.aws.amazon.com/eks/latest/userguide/pod-id-association.html)
- [Create access entries](https://docs.aws.amazon.com/eks/latest/userguide/creating-access-entries.html)
- [IAM: Create IAM policies (console)](https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies_create-console.html)
- [IAM: Create a role using custom trust policies](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_create_for-custom.html)
- [IAM: Adding and removing IAM identity permissions](https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies_manage-attach-detach.html)
- [IAM: Create an OpenID Connect (OIDC) identity provider in IAM](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_providers_create_oidc.html)
- [IAM: Create a role for OpenID Connect federation (console)](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_create_for-idp_oidc.html)
- [Helm: Overview](https://helm.sh/docs/overview/)
- [Helm 4 released](https://helm.sh/blog/helm-4-released/)
- [Helm: version support policy](https://helm.sh/docs/topics/version_skew/)
- [Helm: helm upgrade](https://helm.sh/docs/helm/helm_upgrade/)
- [Helm: Custom resource definitions best practices](https://helm.sh/docs/chart_best_practices/custom_resource_definitions/)
- [Terraform: helm_release](https://registry.terraform.io/providers/hashicorp/helm/latest/docs/resources/release)
- [GitHub Docs: Configuring OpenID Connect in Amazon Web Services](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws)
- [External Secrets Operator: AWS Secrets Manager provider](https://external-secrets.io/latest/provider/aws-secrets-manager/)
- [helm-diff plugin](https://github.com/databus23/helm-diff)
- [Argo CD documentation](https://argo-cd.readthedocs.io/en/stable/)
