---
sidebar_position: 0
description: 以 Terraform 及 eksctl 端到端建立 Amazon EKS 叢集，包括一個讓 CI 透過存取項目與 RBAC 取得、列出、建立及刪除 Pod 的 IAM 角色、一個讓 Pod 透過 EKS Pod Identity 自動取得的 IAM 角色，以及供 AWS Load Balancer Controller 使用的 AmazonEKSLoadBalancerControllerRole。
author: ShigureDD
tags:
  - AWS
  - Kubernetes
  - EKS
  - IAM
  - Terraform
keywords:
  - Amazon EKS cluster setup
  - EKS Terraform example
  - eksctl ClusterConfig
  - EKS access entries
  - aws_eks_access_entry
  - Kubernetes RBAC create pods
  - EKS Pod Identity
  - aws_eks_pod_identity_association
  - aws-auth ConfigMap deprecated
  - AWS Load Balancer Controller
  - AmazonEKSLoadBalancerControllerRole
  - AWSLoadBalancerControllerIAMPolicy
  - EKS ALB Ingress and NLB
last_update:
  date: 2026/12/25 GMT+8
  author: ShigureDD
---

# Amazon EKS 叢集設定與 Pod 的 IAM 角色

本頁從零開始建立一個小型 Amazon EKS 叢集，並設定兩個經常被混淆的 IAM 角色：

1. **建立 Pod 的角色。** CI 流水線、Lambda 函式或工程師會承擔（assume）這個角色，取得
   kubeconfig，然後可以在一個命名空間內 get、list、watch、create 及 delete Pod。僅此而已。
2. **Pod 取得的角色。** 每個使用指定 ServiceAccount 建立的 Pod，都會透過 EKS Pod Identity
   自動取得該角色的臨時 AWS 憑證。映像內不需要存取金鑰。

第 C 部分加入第三個角色 `AmazonEKSLoadBalancerControllerRole`。AWS Load Balancer Controller
以與第 2 點角色相同的方式取得它，並用它把 Ingress 及 Service 物件變成真正的 ALB 及 NLB。

Terraform 是主要做法。文末有一個簡短的 eksctl 設定檔，可在快速實驗時做到同樣效果。
叢集建立後如何運行工作負載，請閱讀 [Amazon EKS 上的 Pod](/docs/cloud/aws/containers-eks/eks-pods)。
如果你仍未選定平台，請先閱讀 [EKS vs ECS](/docs/cloud/aws/compute/eks-vs-ecs)。
IAM 基礎（信任政策、`sts:AssumeRole`、GitHub OIDC）見 [AWS IAM](/docs/cloud/aws/security-identity/iam)。

已於 2026 年 12 月對照官方文件核實。

| 項目 | 數值（2026 年 12 月） |
| --- | --- |
| 標準支援中的 EKS Kubernetes 版本 | 1.37, 1.36, 1.35 |
| 延伸支援中的 EKS Kubernetes 版本 | 1.34, 1.33, 1.32 |
| 範例使用的版本 | 1.36 |
| 使用的驗證模式 | `API`（只用存取項目，不用 `aws-auth` ConfigMap） |
| Pod 憑證 | EKS Pod Identity（只在不支援 Pod Identity 時使用 IRSA） |
| Terraform provider | hashicorp/aws `>= 6.0, < 7.0`（核實時 registry 上的最新版本：6.75.0） |
| 預設區域 | ap-east-1（香港，需選擇加入的區域），第二區域 ap-southeast-1（新加坡） |
| 每個叢集的存取項目數量 | 3,000（不可調整） |
| AWS Load Balancer Controller（第 C 部分） | v3.8.0，Helm chart 3.8.0（EKS 使用者指南仍顯示 v3.6.3） |

## 你會建立甚麼

| 組件 | 範例中的名稱 | 用途 |
| --- | --- | --- |
| EKS 叢集 | `demo-eks` | 控制平面，驗證模式 `API` |
| 叢集 IAM 角色 | `demo-eks-cluster` | 讓 EKS 為控制平面管理 ENI 及負載平衡器 |
| 節點 IAM 角色 | `demo-eks-node` | 讓 EC2 節點加入叢集並拉取映像 |
| 受管節點群組 | `default` | 兩個位於私有子網絡的 `m5.large` AL2023 節點 |
| 附加元件 | `vpc-cni`, `kube-proxy`, `coredns`, `eks-pod-identity-agent` | 由 EKS 管理，版本按叢集而定 |
| 管理員存取項目 | `platform-admin` 角色 | 透過 `AmazonEKSClusterAdminPolicy` 成為叢集管理員 |
| Pod 操作員角色 | `demo-eks-pod-operator` | 可在命名空間 `apps` 管理 Pod 的 CI 角色 |
| Pod Identity 角色 | `demo-eks-s3-reader` | 使用 ServiceAccount `apps/s3-reader` 的 Pod 取得的角色 |
| 負載平衡器控制器政策 | `AWSLoadBalancerControllerIAMPolicy` | 來自控制器版本的 ELB 及 EC2 權限 |
| 負載平衡器控制器角色 | `AmazonEKSLoadBalancerControllerRole` | 使用 ServiceAccount `kube-system/aws-load-balancer-controller` 的 Pod 取得的角色 |
| AWS Load Balancer Controller | Helm release `aws-load-balancer-controller` | 為每個 Ingress 建立 ALB，為每個類型為 `LoadBalancer` 的 Service 建立 NLB |

## 兩個角色如何配合

```mermaid
flowchart LR
    CI["CI job or engineer"] -- "sts:AssumeRole" --> OPR["IAM role demo-eks-pod-operator"]
    OPR -- "token from aws eks get-token" --> AE["EKS access entry (group pod-operators)"]
    AE --> RBAC["Kubernetes Role and RoleBinding (namespace apps)"]
    RBAC -- "create pod" --> POD["Pod s3-check (ServiceAccount s3-reader)"]
    POD -- "projected ServiceAccount token" --> AGENT["EKS Pod Identity Agent"]
    AGENT -- "eks-auth:AssumeRoleForPodIdentity" --> APPR["IAM role demo-eks-s3-reader"]
    APPR -- "s3:GetObject on apps/*" --> S3[("Amazon S3")]
```

左半部是**進入 Kubernetes** 的驗證與授權。右半部是**從 Kubernetes 走出去存取 AWS** 的授權。
兩者是獨立的系統。給 CI 角色 S3 權限，不會讓 Pod 取得 S3 權限。給 Pod 一個 IAM 角色，也不會讓它
可以呼叫 Kubernetes API。

## ap-east-1 與 ap-southeast-1 的區域注意事項

- ap-east-1 是需選擇加入的區域。在那裏建立任何資源之前，先在帳戶中啟用它，並使用區域性 STS
  端點。IAM 頁面的 STS 一節有說明。
- EKS 端點頁面同時為 ap-east-1 及 ap-southeast-1 列出 Amazon EKS 與 EKS Auth API（Pod Identity
  Agent 呼叫的端點），所以 EKS Pod Identity 在兩個區域都可用。
- EKS Auto Mode：發佈公告指它在所有 AWS 區域可用，AWS GovCloud (US) 及中國區域除外。我找不到
  明確列出 ap-east-1 的頁面，所以依賴它之前請先在主控台確認。
- 不同區域提供的執行個體類型不同。可用
  `aws ec2 describe-instance-type-offerings --location-type availability-zone --region ap-east-1` 檢查。

## 先決條件 {#prerequisites}

- 一個 VPC，其私有子網絡分佈於**至少兩個可用區**。EKS 需要每個子網絡至少有 6 個可用 IP 供控制
  平面 ENI 使用，建議 16 個。使用 VPC CNI 時 Pod 也會佔用 VPC IP，所以子網絡大小要按 Pod 數量
  規劃，而不只是節點數量。
- 私有子網絡可以對外連線（NAT gateway，或私有叢集使用 ECR、S3、STS、EKS 及 EKS Auth 的 VPC
  端點）。
- Terraform 1.6 或以上、AWS CLI v2，以及與叢集相差不超過一個次版本的 kubectl。
- 一個現有的叢集管理員 IAM 角色（這裏是 `platform-admin`），以及 CI 起始使用的主體（這裏是
  `ci-runner`）。`ci-runner` 只需要對 Pod 操作員角色的 `sts:AssumeRole`，不需要任何 EKS 權限。
  GitHub Actions 請按 IAM 頁面所示使用 OIDC。

子網絡標籤告訴負載平衡器控制器應使用哪些子網絡：

| 子網絡 | 標籤 | 值 |
| --- | --- | --- |
| 私有 | `kubernetes.io/role/internal-elb` | `1` |
| 公開 | `kubernetes.io/role/elb` | `1` |

## 第 A 部分：以 Terraform 建立叢集

程式碼分成多個檔案，方便逐部分閱讀。把它們放在同一個資料夾，然後用一個已啟用 ap-east-1 的帳戶
憑證執行 `terraform init`、`terraform plan` 及 `terraform apply`。

### versions.tf 與 variables.tf

```hcl
terraform {
  required_version = ">= 1.6"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = ">= 6.0, < 7.0"
    }
  }
}

provider "aws" {
  region = var.region
}

variable "region" {
  type    = string
  default = "ap-east-1"
}

variable "cluster_name" {
  type    = string
  default = "demo-eks"
}

variable "kubernetes_version" {
  description = "Pick a version in EKS standard support"
  type        = string
  default     = "1.36"
}

variable "private_subnet_ids" {
  description = "Private subnets in at least two Availability Zones"
  type        = list(string)
}

variable "public_access_cidrs" {
  description = "CIDRs allowed to reach the public API endpoint"
  type        = list(string)
  default     = ["203.0.113.0/24"]
}

variable "cluster_admin_role_arn" {
  type    = string
  default = "arn:aws:iam::111122223333:role/platform-admin"
}

variable "ci_trusted_principal_arns" {
  description = "Principals allowed to assume the pod operator role"
  type        = list(string)
  default     = ["arn:aws:iam::111122223333:role/ci-runner"]
}

variable "app_namespace" {
  type    = string
  default = "apps"
}

variable "app_bucket_name" {
  type    = string
  default = "demo-eks-app-data-111122223333"
}
```

### cluster.tf：叢集角色、叢集與管理員存取

```hcl
data "aws_iam_policy_document" "cluster_trust" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRole", "sts:TagSession"]

    principals {
      type        = "Service"
      identifiers = ["eks.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "cluster" {
  name               = "${var.cluster_name}-cluster"
  assume_role_policy = data.aws_iam_policy_document.cluster_trust.json
}

resource "aws_iam_role_policy_attachment" "cluster" {
  role       = aws_iam_role.cluster.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonEKSClusterPolicy"
}

resource "aws_eks_cluster" "this" {
  name     = var.cluster_name
  version  = var.kubernetes_version
  role_arn = aws_iam_role.cluster.arn

  # vpc-cni, kube-proxy and coredns are created as EKS add-ons in nodes.tf
  bootstrap_self_managed_addons = false

  access_config {
    authentication_mode                         = "API"
    bootstrap_cluster_creator_admin_permissions = false
  }

  vpc_config {
    subnet_ids              = var.private_subnet_ids
    endpoint_private_access = true
    endpoint_public_access  = true
    public_access_cidrs     = var.public_access_cidrs
  }

  enabled_cluster_log_types = ["api", "audit", "authenticator"]

  depends_on = [aws_iam_role_policy_attachment.cluster]
}

resource "aws_eks_access_entry" "admin" {
  cluster_name  = aws_eks_cluster.this.name
  principal_arn = var.cluster_admin_role_arn
  type          = "STANDARD"
}

resource "aws_eks_access_policy_association" "admin" {
  cluster_name  = aws_eks_cluster.this.name
  principal_arn = aws_eks_access_entry.admin.principal_arn
  policy_arn    = "arn:aws:eks::aws:cluster-access-policy/AmazonEKSClusterAdminPolicy"

  access_scope {
    type = "cluster"
  }
}
```

為何這樣選擇：

- `authentication_mode = "API"` 表示只有 EKS 存取項目可以授予存取權。`aws-auth` ConfigMap
  已被棄用，在這個模式下會被忽略。你可以由 `CONFIG_MAP` 轉到 `API_AND_CONFIG_MAP` 再轉到 `API`，
  但不能轉回一個沒有存取項目的模式。
- `bootstrap_cluster_creator_admin_permissions = false` 防止執行 Terraform 的身分成為隱藏的叢集
  管理員。管理員存取改為一個明確的存取項目，所以會在程式碼審查中出現。如果 Terraform 主體不是
  管理員角色，之後就不能執行 kubectl。這是刻意的。
- 標準叢集的信任政策不需要 `sts:TagSession`，但 EKS Auto Mode 需要，所以我保留它，讓日後轉換
  更輕鬆。
- 更改 `bootstrap_self_managed_addons` 會令 Terraform 建立一個新叢集（預設值為 `true`）。請在
  建立時設定，切勿在現有叢集上更改。

### nodes.tf：節點角色、附加元件與受管節點群組

```hcl
data "aws_iam_policy_document" "node_trust" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["ec2.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "node" {
  name               = "${var.cluster_name}-node"
  assume_role_policy = data.aws_iam_policy_document.node_trust.json
}

resource "aws_iam_role_policy_attachment" "node" {
  for_each = toset([
    "arn:aws:iam::aws:policy/AmazonEKSWorkerNodePolicy",
    "arn:aws:iam::aws:policy/AmazonEC2ContainerRegistryPullOnly",
    # Simple start. Later move this to a Pod Identity role for the aws-node ServiceAccount.
    "arn:aws:iam::aws:policy/AmazonEKS_CNI_Policy",
  ])

  role       = aws_iam_role.node.name
  policy_arn = each.value
}

# DaemonSet add-ons that nodes need before they become Ready
resource "aws_eks_addon" "before_nodes" {
  for_each = toset(["vpc-cni", "kube-proxy", "eks-pod-identity-agent"])

  cluster_name = aws_eks_cluster.this.name
  addon_name   = each.value
}

resource "aws_eks_node_group" "default" {
  cluster_name    = aws_eks_cluster.this.name
  node_group_name = "default"
  node_role_arn   = aws_iam_role.node.arn
  subnet_ids      = var.private_subnet_ids
  ami_type        = "AL2023_x86_64_STANDARD"
  instance_types  = ["m5.large"]
  capacity_type   = "ON_DEMAND"

  scaling_config {
    min_size     = 2
    desired_size = 2
    max_size     = 4
  }

  update_config {
    max_unavailable = 1
  }

  depends_on = [
    aws_iam_role_policy_attachment.node,
    aws_eks_addon.before_nodes,
  ]
}

# CoreDNS is a Deployment, so it needs nodes to schedule on
resource "aws_eks_addon" "coredns" {
  cluster_name = aws_eks_cluster.this.name
  addon_name   = "coredns"

  depends_on = [aws_eks_node_group.default]
}
```

注意事項：

- 你不需要為節點角色建立存取項目。EKS 會為受管節點群組自動建立。
- 設定 `bootstrap_self_managed_addons = false` 時，叢集啟動時沒有任何網絡元件。如果缺少
  `vpc-cni`，節點會停留在 `NotReady`。所以節點群組依賴這些附加元件。
- 不指定 `addon_version` 時，EKS 會按叢集版本安裝預設版本。生產環境請固定版本，可用
  `aws eks describe-addon-versions --addon-name vpc-cni --kubernetes-version 1.36` 列出。
- EKS 文件建議為 VPC CNI 使用獨立角色，而不是把 `AmazonEKS_CNI_Policy` 留在節點角色上。
  這裏保留它，只是為了讓第一次 apply 簡單一點。

### 以 EKS Auto Mode 取代節點群組

使用 EKS Auto Mode 時，AWS 會為你運行運算、網絡（VPC CNI）、DNS、區塊儲存及負載平衡元件。你可以
略過節點群組及四個附加元件（Auto Mode 不需要 Pod Identity Agent）。文件列出的 IAM 變更：

| 角色 | 受管政策 |
| --- | --- |
| 叢集角色（信任 `sts:AssumeRole` 及 `sts:TagSession`） | `AmazonEKSClusterPolicy`, `AmazonEKSComputePolicy`, `AmazonEKSBlockStoragePolicyV2`, `AmazonEKSLoadBalancingPolicy`, `AmazonEKSNetworkingPolicy` |
| 節點角色 | `AmazonEKSWorkerNodeMinimalPolicy`, `AmazonEC2ContainerRegistryPullOnly` |

在 Terraform 中，透過 `aws_eks_cluster` 上的 `compute_config`、`kubernetes_network_config.elastic_load_balancing`
及 `storage_config.block_storage` 區塊啟用。複製 Auto Mode 範例之前，請先查看
`aws_eks_cluster` 的 registry 頁面確認目前的結構。

## 第 B1 部分：可建立及管理 Pod 的 IAM 角色

這是 CI 流水線（或 Lambda 函式，或一位使用者）承擔的角色，用來在命名空間 `apps` 執行
`kubectl get pods`、`kubectl create`（或第一次 `kubectl apply`）、`kubectl delete pod` 及
`kubectl logs`。Pod 大致上不可變更，所以要修改就得刪除後重新建立。重新套用已修改的 Pod 清單，
還需要對 Pod 的 `patch` 權限。
三個層面必須一致：

| 層面 | 控制甚麼 | 位於哪裏 |
| --- | --- | --- |
| 角色上的 IAM 政策 | 呼叫 EKS API，例如 `update-kubeconfig --assume-role-arn` 以此角色執行時需要的 `eks:DescribeCluster` | IAM |
| EKS 存取項目 | IAM 角色對應到哪個 Kubernetes 使用者名稱及群組 | EKS API |
| Kubernetes Role 與 RoleBinding（或 EKS 存取政策） | 在哪個命名空間對哪些資源可用哪些動詞 | Kubernetes RBAC |

### IAM 角色與存取項目（Terraform）

```hcl
data "aws_iam_policy_document" "pod_operator_trust" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRole"]

    principals {
      type        = "AWS"
      identifiers = var.ci_trusted_principal_arns
    }
  }
}

resource "aws_iam_role" "pod_operator" {
  name               = "${var.cluster_name}-pod-operator"
  assume_role_policy = data.aws_iam_policy_document.pod_operator_trust.json
}

data "aws_iam_policy_document" "pod_operator" {
  statement {
    sid       = "DescribeThisCluster"
    effect    = "Allow"
    actions   = ["eks:DescribeCluster"]
    resources = [aws_eks_cluster.this.arn]
  }

  # Optional. Only needed if the tooling lists clusters to find this one.
  statement {
    sid       = "ListClusters"
    effect    = "Allow"
    actions   = ["eks:ListClusters"]
    resources = ["*"]
  }
}

resource "aws_iam_role_policy" "pod_operator" {
  name   = "eks-describe"
  role   = aws_iam_role.pod_operator.id
  policy = data.aws_iam_policy_document.pod_operator.json
}

resource "aws_eks_access_entry" "pod_operator" {
  cluster_name      = aws_eks_cluster.this.name
  principal_arn     = aws_iam_role.pod_operator.arn
  type              = "STANDARD"
  kubernetes_groups = ["pod-operators"]
}
```

如果你在 Terraform 以外管理 IAM，同一份 IAM 政策的純 JSON 版本：

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "DescribeThisCluster",
      "Effect": "Allow",
      "Action": "eks:DescribeCluster",
      "Resource": "arn:aws:eks:ap-east-1:111122223333:cluster/demo-eks"
    },
    {
      "Sid": "ListClusters",
      "Effect": "Allow",
      "Action": "eks:ListClusters",
      "Resource": "*"
    }
  ]
}
```

這份 IAM 政策刻意保持精簡。`kubectl` 使用的 token 由 `aws eks get-token` 以角色憑證在本機簽署。
角色在叢集**內**能做甚麼，只取決於存取項目及 RBAC，與 IAM 動作無關。

除非有需要，否則不要在存取項目上設定自訂使用者名稱。EKS 會從角色工作階段產生一個，讓工作階段名稱
在稽核日誌中可見。

### Kubernetes Role 與 RoleBinding

存取項目把角色放入 Kubernetes 群組 `pod-operators`。以下 RBAC 只在 `apps` 內給予該群組最小權限的
Pod 存取。請用管理員角色套用。

```yaml
apiVersion: v1
kind: Namespace
metadata:
  name: apps
  labels:
    pod-security.kubernetes.io/enforce: restricted
---
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: pod-operator
  namespace: apps
rules:
  - apiGroups: [""]
    resources: ["pods"]
    verbs: ["get", "list", "watch", "create", "delete"]
  - apiGroups: [""]
    resources: ["pods/log"]
    verbs: ["get", "list"]
  - apiGroups: [""]
    resources: ["events"]
    verbs: ["get", "list", "watch"]
  # Optional. Only if the automation also manages Deployments.
  - apiGroups: ["apps"]
    resources: ["deployments"]
    verbs: ["get", "list", "watch", "create", "update", "patch", "delete"]
  # Risky. pods/exec opens a shell in any pod in the namespace. Leave it out unless needed.
  # - apiGroups: [""]
  #   resources: ["pods/exec"]
  #   verbs: ["create"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: pod-operators
  namespace: apps
subjects:
  - kind: Group
    name: pod-operators
    apiGroup: rbac.authorization.k8s.io
roleRef:
  kind: Role
  name: pod-operator
  apiGroup: rbac.authorization.k8s.io
```

:::warning
在命名空間內建立 Pod 的權限，近乎等於使用該命名空間內每個 ServiceAccount 的權限。
Pod 可以設定其命名空間內任何 `serviceAccountName`，配合 Pod Identity 就會取得該 ServiceAccount
的 IAM 角色。請把高權限的 ServiceAccount 放在 CI 角色不能建立 Pod 的命名空間。Kubernetes RBAC
良好實踐頁面把這列為權限提升途徑。
:::

### 替代方案：以 EKS 存取政策取代 RBAC YAML

如果你不想管理 Role 物件，可以把 AWS 受管存取政策關聯到存取項目，並把範圍限定於命名空間：

```hcl
resource "aws_eks_access_policy_association" "pod_operator_edit" {
  cluster_name  = aws_eks_cluster.this.name
  principal_arn = aws_eks_access_entry.pod_operator.principal_arn
  policy_arn    = "arn:aws:eks::aws:cluster-access-policy/AmazonEKSEditPolicy"

  access_scope {
    type       = "namespace"
    namespaces = [var.app_namespace]
  }
}
```

| 存取政策 | Pod | 同時授予 | 適合 |
| --- | --- | --- | --- |
| `AmazonEKSViewPolicy` | get、list、watch，以及 `pods/log` | 讀取大部分命名空間物件，不包括 Secrets | 唯讀儀表板及日誌讀取者 |
| `AmazonEKSEditPolicy` | create、delete、patch、update | `pods/exec`、`pods/attach`、`pods/portforward`、讀取 Secrets、模擬 ServiceAccount、編輯 Deployment、Service 及 ConfigMap | 在自己命名空間內自由部署的團隊 |
| 自訂 Role（上文） | 只有你列出的動詞 | 沒有其他 | 只做一件窄範圍工作的 CI 作業 |

`AmazonEKSEditPolicy` 遠比「建立 Pod」廣泛。CI 作業我會用自訂 Role。

### 取得 kubeconfig 並驗證

在 CI 作業內，取得起始主體的憑證之後：

```bash
aws eks update-kubeconfig \
  --region ap-east-1 \
  --name demo-eks \
  --assume-role-arn arn:aws:iam::111122223333:role/demo-eks-pod-operator \
  --role-arn arn:aws:iam::111122223333:role/demo-eks-pod-operator \
  --alias demo-eks-pod-operator

kubectl auth can-i create pods -n apps          # yes
kubectl auth can-i get pods --subresource=log -n apps   # yes
kubectl auth can-i create pods -n kube-system   # no
kubectl auth can-i get secrets -n apps          # no
kubectl auth can-i create pods --subresource=exec -n apps   # no
kubectl auth can-i --list -n apps
```

`--assume-role-arn` 令 `update-kubeconfig` 以 Pod 操作員角色呼叫 `eks:DescribeCluster`，所以用的是
該角色本身的授權，`ci-runner` 不需要任何 EKS 權限。`--role-arn` 會把角色寫入 kubeconfig，所以每次
`kubectl` 呼叫都會透過 `aws eks get-token` 以該角色取得 token。管理員可以不用該角色，而以模擬群組的方式測試相同權限：

```bash
kubectl auth can-i create pods -n apps --as ci-test --as-group pod-operators
kubectl auth can-i delete deployments -n apps --as ci-test --as-group pod-operators

aws eks list-access-entries --cluster-name demo-eks --region ap-east-1
aws eks describe-access-entry --cluster-name demo-eks --region ap-east-1 \
  --principal-arn arn:aws:iam::111122223333:role/demo-eks-pod-operator
aws eks list-associated-access-policies --cluster-name demo-eks --region ap-east-1 \
  --principal-arn arn:aws:iam::111122223333:role/demo-eks-pod-operator
```

### 存取項目與 aws-auth ConfigMap 比較

| | 存取項目 | `aws-auth` ConfigMap |
| --- | --- | --- |
| 狀態 | 建議使用 | 已棄用 |
| 管理方式 | EKS API、Terraform、CloudFormation、eksctl | 對 `kube-system/aws-auth` 執行 `kubectl edit` |
| 打錯字的影響 | API 會拒絕無效輸入 | 一次錯誤編輯可能令所有人無法登入 |
| 權限 | Kubernetes 群組加 RBAC，或 EKS 存取政策 | 只有 Kubernetes 群組加 RBAC |
| 稽核 | CloudTrail 記錄每次變更 | 只有 Kubernetes 稽核日誌 |
| 適用模式 | `API`、`API_AND_CONFIG_MAP` | `CONFIG_MAP`、`API_AND_CONFIG_MAP` |

遷移舊叢集：轉到 `API_AND_CONFIG_MAP`，為 `aws-auth` 內每個對應建立存取項目，測試，然後轉到 `API`。

## 第 B2 部分：Pod 自動取得的 IAM 角色

「Pod 的角色」的第二個意思，是 Pod **內部**使用的角色。使用 EKS Pod Identity 時，你把 IAM 角色
關聯到一個命名空間及 ServiceAccount。每個使用該 ServiceAccount 建立的 Pod，無論由 CI 還是
Deployment 建立，都會自動取得該角色的憑證。第 A 部分的 Pod Identity Agent 附加元件會在每個節點上
提供這些憑證。

[Amazon EKS 上的 Pod](/docs/cloud/aws/containers-eks/eks-pods) 深入介紹了 Pod Identity（限制、
Fargate、代理伺服器、與 IRSA 比較）。本節只補充與這個叢集相連的部分：一個可重用的角色，利用 Pod
Identity 附加的工作階段標籤，只讀取 S3 中屬於自己命名空間的前綴。

### Pod Identity 角色與關聯（Terraform）

```hcl
data "aws_iam_policy_document" "pod_identity_trust" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRole", "sts:TagSession"]

    principals {
      type        = "Service"
      identifiers = ["pods.eks.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "s3_reader" {
  name               = "${var.cluster_name}-s3-reader"
  assume_role_policy = data.aws_iam_policy_document.pod_identity_trust.json
}

# $${...} escapes Terraform interpolation and leaves an IAM policy variable in the JSON
data "aws_iam_policy_document" "s3_reader" {
  statement {
    sid       = "ListOwnNamespacePrefix"
    effect    = "Allow"
    actions   = ["s3:ListBucket"]
    resources = ["arn:aws:s3:::${var.app_bucket_name}"]

    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["$${aws:PrincipalTag/kubernetes-namespace}/*"]
    }
  }

  statement {
    sid       = "ReadOwnNamespacePrefix"
    effect    = "Allow"
    actions   = ["s3:GetObject"]
    resources = ["arn:aws:s3:::${var.app_bucket_name}/$${aws:PrincipalTag/kubernetes-namespace}/*"]
  }
}

resource "aws_iam_role_policy" "s3_reader" {
  name   = "s3-read-own-namespace"
  role   = aws_iam_role.s3_reader.id
  policy = data.aws_iam_policy_document.s3_reader.json
}

resource "aws_eks_pod_identity_association" "s3_reader" {
  cluster_name    = aws_eks_cluster.this.name
  namespace       = var.app_namespace
  service_account = "s3-reader"
  role_arn        = aws_iam_role.s3_reader.arn
}
```

產生的權限政策：

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ListOwnNamespacePrefix",
      "Effect": "Allow",
      "Action": "s3:ListBucket",
      "Resource": "arn:aws:s3:::demo-eks-app-data-111122223333",
      "Condition": {
        "StringLike": {
          "s3:prefix": "${aws:PrincipalTag/kubernetes-namespace}/*"
        }
      }
    },
    {
      "Sid": "ReadOwnNamespacePrefix",
      "Effect": "Allow",
      "Action": "s3:GetObject",
      "Resource": "arn:aws:s3:::demo-eks-app-data-111122223333/${aws:PrincipalTag/kubernetes-namespace}/*"
    }
  ]
}
```

Pod Identity 會為每個工作階段加上 `eks-cluster-arn`、`eks-cluster-name`、
`kubernetes-namespace`、`kubernetes-service-account`、`kubernetes-pod-name` 及
`kubernetes-pod-uid` 標籤。由於政策使用 `kubernetes-namespace`，你可以把同一個角色關聯到其他
命名空間的 `s3-reader`，每個命名空間只會讀到自己的前綴。如果想把角色固定於一個命名空間及
ServiceAccount，可按 Pod Identity 角色文件所示，在信任政策加入 `aws:RequestTag/kubernetes-namespace`
及 `aws:RequestTag/kubernetes-service-account` 條件。

### ServiceAccount 與測試 Pod

第 B1 部分的 CI 角色可以建立這個 Pod，正好端到端測試兩個角色：

```yaml
apiVersion: v1
kind: ServiceAccount
metadata:
  name: s3-reader
  namespace: apps
---
apiVersion: v1
kind: Pod
metadata:
  name: s3-check
  namespace: apps
spec:
  serviceAccountName: s3-reader
  restartPolicy: Never
  securityContext:
    runAsNonRoot: true
    runAsUser: 10001
    seccompProfile:
      type: RuntimeDefault
  containers:
    - name: aws-cli
      # Pin a version tag in real use
      image: public.ecr.aws/aws-cli/aws-cli:latest
      args: ["s3", "ls", "s3://demo-eks-app-data-111122223333/apps/"]
      env:
        - name: HOME
          value: /tmp
      securityContext:
        allowPrivilegeEscalation: false
        capabilities:
          drop: ["ALL"]
```

```bash
aws eks list-pod-identity-associations --cluster-name demo-eks --namespace apps --region ap-east-1

kubectl apply -f s3-check.yaml
kubectl -n apps wait --for=jsonpath='{.status.phase}'=Succeeded pod/s3-check --timeout=120s
kubectl -n apps logs s3-check
kubectl -n apps get pod s3-check -o jsonpath='{.spec.containers[0].env[*].name}'
```

最後一個指令應列出 `AWS_CONTAINER_CREDENTIALS_FULL_URI` 及
`AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE`。EKS 在建立 Pod 時注入它們。關聯建立之前已存在的 Pod，
要重新建立後才會取得。

### IRSA 後備方案

Pod Identity 不適用於 Fargate、Windows 節點、EKS Anywhere，或在 EC2 上自行管理的 Kubernetes。
這些情況請使用服務帳戶的 IAM 角色（IRSA）：為叢集建立 IAM OIDC provider，在信任政策中使用 OIDC
`sub` claim，並在 ServiceAccount 上加上 `eks.amazonaws.com/role-arn` 註解。詳情及比較見
[Amazon EKS 上的 Pod](/docs/cloud/aws/containers-eks/eks-pods)。

## 第 C 部分：AWS Load Balancer Controller 與 AmazonEKSLoadBalancerControllerRole

AWS Load Balancer Controller（LBC）會監察 Kubernetes 物件，並為它們建立 AWS 負載平衡器。每個
Ingress（或 Ingress 群組）會得到一個 Application Load Balancer（ALB）。每個類型為 `LoadBalancer`
的 Service 會得到一個 Network Load Balancer（NLB）。控制器以 Deployment 形式在 `kube-system` 運行，
並呼叫 Elastic Load Balancing 及 EC2 API，所以它需要自己的 IAM 角色。EKS 使用者指南把這個角色命名為
`AmazonEKSLoadBalancerControllerRole`，本頁沿用同一名稱。

在 EKS Auto Mode 上請略過這部分。Auto Mode 內建負載平衡，見本部分最後的說明。

| 版本項目 | 數值（2026 年 12 月） | 來源 |
| --- | --- | --- |
| 控制器及 Helm chart | v3.8.0 及 chart 3.8.0，於 2026-12-14 發佈 | GitHub releases、eks-charts index、LBC 安裝指南 |
| EKS 使用者指南顯示的版本 | v3.6.3 | EKS 使用者指南，以 Helm 安裝 |
| CLI 指令所需的 eksctl | 0.215.0 或以上 | EKS 使用者指南，以 Helm 安裝 |

自 v3.0.0 起，chart 版本與控制器版本一致。EKS 使用者指南落後於 GitHub releases。我固定使用 v3.8.0，
因為控制器本身的安裝指南使用這個版本。如果你的變更流程只容許 AWS 指南中的版本，請在下文所有地方改用
3.6.3，包括政策 URL。

### 為甚麼控制器要有自己的角色

| 角色 | 使用者 | 受信任的主體 | 可以做甚麼 |
| --- | --- | --- | --- |
| `demo-eks-pod-operator`（第 B1 部分） | CI 作業或工程師 | 透過 `sts:AssumeRole` 的 `ci-runner` | IAM 中的 `eks:DescribeCluster`；透過存取項目及 RBAC 存取 `apps` 內的 Pod |
| `demo-eks-s3-reader`（第 B2 部分） | 使用 ServiceAccount `apps/s3-reader` 的應用程式 Pod | `pods.eks.amazonaws.com` | 讀取一個 S3 前綴 |
| `AmazonEKSLoadBalancerControllerRole`（第 C 部分） | 使用 ServiceAccount `kube-system/aws-load-balancer-controller` 的控制器 Pod | `pods.eks.amazonaws.com`，或使用 IRSA 時的叢集 OIDC provider | 建立、更改及刪除負載平衡器、目標群組、接聽程式及安全群組規則 |

B1 角色作用於**進入** Kubernetes。B2 及 C 角色作用於**從 Kubernetes 走出去**存取 AWS。C 角色屬於
基礎設施，而不是應用程式資料，權限亦比 B2 大得多。

不要把控制器政策附加到節點角色。否則節點上每個 Pod 都可以透過執行個體中繼資料服務取得它，控制器
安裝指南對此有警告。叢集角色也不行，因為它屬於 EKS 控制平面，Pod 無法使用。

第 B1 部分的警告在這裏更加嚴重。任何人只要可以在 `kube-system` 以 ServiceAccount
`aws-load-balancer-controller` 建立 Pod，就會取得這個角色。請確保只有管理員可以使用 `kube-system`。

### IAM 政策：AWSLoadBalancerControllerIAMPolicy

政策隨每個控制器版本發佈。請從你安裝的同一個標籤下載，讓權限與程式碼一致：

```bash
curl -o iam_policy.json \
  https://raw.githubusercontent.com/kubernetes-sigs/aws-load-balancer-controller/v3.8.0/docs/install/iam_policy.json
```

AWS GovCloud (US) 使用 `iam_policy_us-gov.json`，中國區域使用 `iam_policy_cn.json`。
ap-east-1 及 ap-southeast-1 使用標準檔案。

v3.8.0 檔案的內容（17 個陳述式、82 個動作）：

- 對 EC2、Elastic Load Balancing、ACM、IAM 伺服器憑證、Cognito、WAF、WAFv2 及 Shield 的唯讀
  呼叫。
- 建立安全群組，並只可為帶有 `elbv2.k8s.aws/cluster` 標籤的安全群組加標籤、更改或刪除。
- 只可建立帶有 `elbv2.k8s.aws/cluster` 標籤的負載平衡器及目標群組，並只可修改或刪除帶有該標籤
  的資源。
- `iam:CreateServiceLinkedRole`，限於 `elasticloadbalancing.amazonaws.com`。
- 與 v3.6.3 相比新增：對 `elasticloadbalancing-nlb*` secret 的 `secretsmanager:CreateSecret`
  （NLB QUIC CID 加密）及 `ec2:ValidateSecurityGroupQuotasForInterface`。

由於新版本會新增動作，每次升級都要重新下載政策。其中一個陳述式容許對任何安全群組執行
`ec2:AuthorizeSecurityGroupIngress` 及 `ec2:RevokeSecurityGroupIngress`。安裝指南建議以 `ec2:Vpc`
條件或叢集標籤條件限定其範圍。

### lbc.tf：政策、角色與 Pod Identity 關聯

把下載的檔案以 `iam_policy.json` 儲存在 Terraform 檔案旁邊，並以 `file()` 載入。不要把那 250 行
貼進 HCL，否則每次升級都會變成人手比對差異。

```hcl
variable "public_subnet_ids" {
  description = "Public subnets in the cluster VPC, used for internet-facing load balancers"
  type        = list(string)
  default     = []
}

# Downloaded from the controller release tag. Replace the file on every controller upgrade.
resource "aws_iam_policy" "lbc" {
  name   = "AWSLoadBalancerControllerIAMPolicy"
  policy = file("${path.module}/iam_policy.json")
}

data "aws_iam_policy_document" "lbc_trust" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRole", "sts:TagSession"]

    principals {
      type        = "Service"
      identifiers = ["pods.eks.amazonaws.com"]
    }

    # Only the controller ServiceAccount can use this role, even if someone adds another association
    condition {
      test     = "StringEquals"
      variable = "aws:RequestTag/kubernetes-namespace"
      values   = ["kube-system"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:RequestTag/kubernetes-service-account"
      values   = ["aws-load-balancer-controller"]
    }
  }
}

resource "aws_iam_role" "lbc" {
  name               = "AmazonEKSLoadBalancerControllerRole"
  assume_role_policy = data.aws_iam_policy_document.lbc_trust.json
}

resource "aws_iam_role_policy_attachment" "lbc" {
  role       = aws_iam_role.lbc.name
  policy_arn = aws_iam_policy.lbc.arn
}

# Create this before the controller pods start. Pods only get credentials at creation time.
resource "aws_eks_pod_identity_association" "lbc" {
  cluster_name    = aws_eks_cluster.this.name
  namespace       = "kube-system"
  service_account = "aws-load-balancer-controller"
  role_arn        = aws_iam_role.lbc.arn
}

# Subnet tags for load balancer discovery, if the VPC is managed elsewhere
resource "aws_ec2_tag" "public_elb" {
  for_each    = toset(var.public_subnet_ids)
  resource_id = each.value
  key         = "kubernetes.io/role/elb"
  value       = "1"
}

resource "aws_ec2_tag" "private_internal_elb" {
  for_each    = toset(var.private_subnet_ids)
  resource_id = each.value
  key         = "kubernetes.io/role/internal-elb"
  value       = "1"
}

output "vpc_id" {
  description = "Pass to the Helm chart as vpcId"
  value       = aws_eks_cluster.this.vpc_config[0].vpc_id
}
```

注意事項：

- Pod Identity Agent 已由第 A 部分的 `aws_eks_addon.before_nodes` 安裝。走這條路徑時，控制器不需要
  OIDC provider。
- 信任條件依照 Pod Identity 角色文件。沒有這些條件，帳戶內任何指定這個角色的 Pod Identity 關聯，
  都會把它交給另一個 ServiceAccount。
- 使用 Pod Identity 時，你可以在帳戶內其他叢集重用同一個角色，毋須編輯信任政策。每個叢集加一個
  關聯即可。
- `AWSLoadBalancerControllerIAMPolicy` 是整個帳戶通用的名稱。如果另一個 stack 已建立它，請匯入它
  或引用它的 ARN，不要建立第二個。

### 信任政策的 IRSA 版本

在不支援 Pod Identity 的地方使用 IRSA，例如控制器在 Fargate 上運行時。叢集需要一個 IAM OIDC
provider，而信任政策要指明它：

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": {
        "Federated": "arn:aws:iam::111122223333:oidc-provider/oidc.eks.ap-east-1.amazonaws.com/id/EXAMPLED539D4633E53DE1B71EXAMPLE"
      },
      "Action": "sts:AssumeRoleWithWebIdentity",
      "Condition": {
        "StringEquals": {
          "oidc.eks.ap-east-1.amazonaws.com/id/EXAMPLED539D4633E53DE1B71EXAMPLE:aud": "sts.amazonaws.com",
          "oidc.eks.ap-east-1.amazonaws.com/id/EXAMPLED539D4633E53DE1B71EXAMPLE:sub": "system:serviceaccount:kube-system:aws-load-balancer-controller"
        }
      }
    }
  ]
}
```

用以下指令取得 issuer ID：
`aws eks describe-cluster --name demo-eks --region ap-east-1 --query "cluster.identity.oidc.issuer" --output text`。
OIDC provider 只屬於一個叢集，所以每個額外的叢集都需要在這個信任政策中加入自己的陳述式。使用 IRSA
時，ServiceAccount 也需要 `eks.amazonaws.com/role-arn` 註解，見下面的 Helm 步驟。同一個
ServiceAccount 不要同時使用 Pod Identity 及 IRSA。

### 以 Helm 安裝控制器

先套用 Terraform，讓關聯在 Pod 啟動之前已經存在。然後：

```bash
helm repo add eks https://aws.github.io/eks-charts
helm repo update eks

# vpcId comes from: terraform output -raw vpc_id
helm install aws-load-balancer-controller eks/aws-load-balancer-controller \
  --namespace kube-system \
  --version 3.8.0 \
  --set clusterName=demo-eks \
  --set serviceAccount.create=true \
  --set serviceAccount.name=aws-load-balancer-controller \
  --set region=ap-east-1 \
  --set vpcId=vpc-0123456789abcdef0

kubectl get deployment -n kube-system aws-load-balancer-controller
kubectl get pod -n kube-system -l app.kubernetes.io/instance=aws-load-balancer-controller \
  -o jsonpath='{.items[0].spec.containers[0].env[*].name}'
```

Deployment 應顯示 `2/2` 就緒。最後一個指令應列出 `AWS_CONTAINER_CREDENTIALS_FULL_URI`，證明 Pod
Identity 已注入憑證。如果沒有，表示關聯與命名空間及 ServiceAccount 名稱不符，或 Pod 在關聯建立之前
已經啟動。修正名稱後執行
`kubectl -n kube-system rollout restart deployment aws-load-balancer-controller`。

每個值為何重要：

- `clusterName` 是必需的。控制器會以它標記所建立的資源，而且只管理自己的資源。
- `serviceAccount.name` 必須正是 `aws-load-balancer-controller`，因為關聯及信任條件都使用這個
  名稱。如果留空，chart 會從 release 名稱推導名稱，只有 release 名為
  `aws-load-balancer-controller` 時才會相符。使用 `serviceAccount.create=false` 時，chart 會退回
  使用 `default`。
- `region` 及 `vpcId`：控制器預設從 EC2 執行個體中繼資料服務（IMDS）讀取兩者。如果 Pod 無法連到
  IMDS，查詢就會失敗。使用 IMDSv2 且 hop limit 為 1（常見的強化設定，同時令 Pod 無法取得節點
  憑證）、在 Fargate 及 Hybrid Nodes 上都會發生。兩者都設定就能移除這個依賴，所以我一定會設定。

使用 IRSA 而不是 Pod Identity 時，請為 chart 建立的 ServiceAccount 加上角色註解：

```bash
helm install aws-load-balancer-controller eks/aws-load-balancer-controller \
  --namespace kube-system \
  --version 3.8.0 \
  --set clusterName=demo-eks \
  --set serviceAccount.create=true \
  --set serviceAccount.name=aws-load-balancer-controller \
  --set 'serviceAccount.annotations.eks\.amazonaws\.com/role-arn=arn:aws:iam::111122223333:role/AmazonEKSLoadBalancerControllerRole' \
  --set region=ap-east-1 \
  --set vpcId=vpc-0123456789abcdef0
```

`helm install` 會安裝控制器的 CRD，但 `helm upgrade` 不會。每次升級前請先套用 CRD：

```bash
curl -O https://raw.githubusercontent.com/aws/eks-charts/master/stable/aws-load-balancer-controller/crds/crds.yaml
kubectl apply -f crds.yaml
helm upgrade aws-load-balancer-controller eks/aws-load-balancer-controller \
  --namespace kube-system \
  --version 3.8.0 \
  --reuse-values
```

`master` 跟隨最新的 chart。如要固定版本升級，請執行
`helm pull eks/aws-load-balancer-controller --version 3.8.0 --untar`，並改為套用
`aws-load-balancer-controller/crds/crds.yaml`。

v3.8.0 的版本說明特別提到 CRD 變更，所以這次升級尤其需要這一步。chart 不會自動取得安全性更新。
請像其他叢集組件一樣規劃升級。

如果叢集仍在運行舊的 AWS ALB Ingress Controller 或 `0.1.x` chart，請先移除。這些版本無法就地
升級。

### 子網絡標籤

第 A 部分不會建立 VPC，所以子網絡必須帶有[先決條件](#prerequisites)表格中的標籤。當 VPC 位於另一個
stack 時，上面的 `lbc.tf` 可以加上這些標籤。根據控制器的子網絡探索文件，它這樣選擇子網絡：

- 面向互聯網的負載平衡器使用帶有 `kubernetes.io/role/elb` 標籤的公開子網絡。內部負載平衡器使用帶有
  `kubernetes.io/role/internal-elb` 標籤的私有子網絡。
- 自 v2.12.1 起，如果沒有子網絡帶有角色標籤，控制器會改用路由表判斷，把有路由通往互聯網閘道的子網絡
  視為公開。我仍然會加標籤，因為標籤令選擇更明確。
- 帶有另一個叢集的 `kubernetes.io/cluster/<name>` 標籤的子網絡會被略過。可用 IP 少於 8 個的子網絡
  也會被略過。
- ALB 需要位於至少兩個可用區的子網絡。
- 公開子網絡不需要在叢集的 `vpc_config` 內，只需要在同一個 VPC。

如要略過探索，可用 `alb.ingress.kubernetes.io/subnets`（Ingress）或
`service.beta.kubernetes.io/aws-load-balancer-subnets`（Service）註解列出子網絡。

### 以 ALB Ingress 及 NLB Service 測試

測試使用獨立的命名空間，因為 nginx 映像以 root 運行，在 `apps` 上會違反 `restricted` Pod Security
級別。兩個負載平衡器都使用 IP 目標，流量直接送到 Pod IP，所以後端 Service 可以維持 `ClusterIP`。
`inbound-cidrs` 及 `loadBalancerSourceRanges` 把存取限制在與 API 端點相同的範例範圍。

```yaml
apiVersion: v1
kind: Namespace
metadata:
  name: lbc-demo
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
  namespace: lbc-demo
spec:
  replicas: 2
  selector:
    matchLabels:
      app: web
  template:
    metadata:
      labels:
        app: web
    spec:
      containers:
        - name: nginx
          # Image from the EKS NLB guide. Pin a current tag in real use.
          image: public.ecr.aws/nginx/nginx:1.23
          ports:
            - containerPort: 80
---
apiVersion: v1
kind: Service
metadata:
  name: web
  namespace: lbc-demo
spec:
  type: ClusterIP
  selector:
    app: web
  ports:
    - port: 80
      targetPort: 80
---
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: web
  namespace: lbc-demo
  annotations:
    alb.ingress.kubernetes.io/scheme: internet-facing
    alb.ingress.kubernetes.io/target-type: ip
    alb.ingress.kubernetes.io/inbound-cidrs: 203.0.113.0/24
spec:
  ingressClassName: alb
  rules:
    - http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: web
                port:
                  number: 80
---
apiVersion: v1
kind: Service
metadata:
  name: web-nlb
  namespace: lbc-demo
  annotations:
    service.beta.kubernetes.io/aws-load-balancer-type: external
    service.beta.kubernetes.io/aws-load-balancer-nlb-target-type: ip
    service.beta.kubernetes.io/aws-load-balancer-scheme: internet-facing
spec:
  type: LoadBalancer
  loadBalancerSourceRanges:
    - 203.0.113.0/24
  selector:
    app: web
  ports:
    - port: 80
      targetPort: 80
      protocol: TCP
```

```bash
kubectl apply -f lbc-demo.yaml

kubectl -n lbc-demo get ingress web
kubectl -n lbc-demo get svc web-nlb
kubectl -n lbc-demo get targetgroupbindings
kubectl logs -n kube-system -l app.kubernetes.io/instance=aws-load-balancer-controller --tail=50

curl -s -o /dev/null -w "%{http_code}\n" \
  "http://$(kubectl -n lbc-demo get ingress web -o jsonpath='{.status.loadBalancer.ingress[0].hostname}')/"
```

`ADDRESS` 欄位會在一兩分鐘後出現，DNS 可能要再等幾分鐘。內部 scheme 的主機名稱以 `internal-` 開頭。
IngressClass `alb` 來自 Helm chart。EKS 指南中的注意事項：

- 沒有 `target-type: ip` 時，ALB 使用 `instance` 目標，需要 `NodePort` Service。
- 除非設定 scheme 註解，否則 NLB 是內部的。Service 建立後不要編輯 NLB 註解，請刪除並重新建立
  Service。
- `nlb-ip` 作為負載平衡器類型仍可使用，以保持向後相容，但請改用 `external` 配合
  `aws-load-balancer-nlb-target-type`。
- 自 v2.5 起，控制器的 webhook 會在新建立、類型為 `LoadBalancer` 的 Service 上設定
  `spec.loadBalancerClass: service.k8s.aws/nlb`。現有 Service 把類型改為 `LoadBalancer` 時，它不會
  執行。這種情況請自行設定 class。

趁控制器仍在運行時清理，讓它可以刪除 ALB、NLB 及目標群組：

```bash
kubectl delete namespace lbc-demo
kubectl wait --for=delete namespace/lbc-demo --timeout=300s
```

如果你先解除安裝控制器或刪除它的角色，Ingress、Service 及 TargetGroupBinding 上的 finalizer 就無法
執行。命名空間會卡在 `Terminating`，負載平衡器會留在帳戶內繼續產生費用。

### EKS Auto Mode：不要安裝控制器

Auto Mode 運行自己的負載平衡控制器。類型為 `LoadBalancer` 的 Service 會得到 NLB，因為
`loadBalancerClass: eks.amazonaws.com/nlb` 是叢集預設值，而 EKS 指南指不需要額外的控制器。你也不需要
`AmazonEKSLoadBalancerControllerRole`。Auto Mode 使用第 A 部分附有 `AmazonEKSLoadBalancingPolicy`
的叢集角色。為自行管理的控制器編寫的 manifest 需要修改：

| 項目 | AWS Load Balancer Controller | EKS Auto Mode |
| --- | --- | --- |
| IngressClass `spec.controller` | `ingress.k8s.aws/alb` | `eks.amazonaws.com/alb` |
| IngressClassParams API | `elbv2.k8s.aws/v1beta1` | `eks.amazonaws.com/v1` |
| Service `loadBalancerClass` | `service.k8s.aws/nlb` | `eks.amazonaws.com/nlb` |
| IngressClass `alb` | 由 Helm chart 建立 | 由你建立 IngressClass 及 IngressClassParams |
| `alb.ingress.kubernetes.io/group.name` | 在 Ingress 上支援 | 不支援；在 IngressClassParams 設定 `group.name` |
| `kubernetes.io/ingress.class` 註解 | 已棄用 | 不支援；使用 `spec.ingressClassName` |
| TargetGroupBinding API | `elbv2.k8s.aws/v1beta1` | `eks.amazonaws.com/v1`，必須設定 `spec.targetType` |
| IAM | `AmazonEKSLoadBalancerControllerRole` | 附有 `AmazonEKSLoadBalancingPolicy` 的叢集角色 |

Auto Mode 同樣需要子網絡標籤。IngressClass 上的註解在那裏沒有作用；請透過 IngressClassParams 設定
class。

## eksctl 替代方案

快速實驗時，eksctl 可以從一個檔案建立 VPC、角色、節點群組、附加元件、存取項目及 Pod Identity
關聯。Pod 操作員角色及 S3 讀取角色必須已經存在。eksctl 會以 `AWSLoadBalancerControllerIAMPolicy`
建立 `AmazonEKSLoadBalancerControllerRole`，而該政策要先建立。

```yaml
apiVersion: eksctl.io/v1alpha5
kind: ClusterConfig
metadata:
  name: demo-eks
  region: ap-east-1
  version: "1.36"

accessConfig:
  authenticationMode: API
  accessEntries:
    - principalARN: arn:aws:iam::111122223333:role/demo-eks-pod-operator
      type: STANDARD
      kubernetesGroups:
        - pod-operators

addons:
  - name: vpc-cni
  - name: coredns
  - name: kube-proxy
  - name: eks-pod-identity-agent

iam:
  podIdentityAssociations:
    - namespace: apps
      serviceAccountName: s3-reader
      createServiceAccount: true
      roleARN: arn:aws:iam::111122223333:role/demo-eks-s3-reader
    - namespace: kube-system
      serviceAccountName: aws-load-balancer-controller
      roleName: AmazonEKSLoadBalancerControllerRole
      permissionPolicyARNs:
        - arn:aws:iam::111122223333:policy/AWSLoadBalancerControllerIAMPolicy

managedNodeGroups:
  - name: default
    instanceType: m5.large
    privateNetworking: true
    minSize: 2
    desiredCapacity: 2
    maxSize: 4
```

```bash
aws iam create-policy \
  --policy-name AWSLoadBalancerControllerIAMPolicy \
  --policy-document file://iam_policy.json
eksctl create cluster -f cluster.yaml
kubectl apply -f rbac.yaml
```

然後以 eksctl 建立的 VPC ID 執行第 C 部分的 Helm 安裝。控制器關聯沒有改動 `createServiceAccount`，
保留預設值 `false`，所以由 Helm 建立 ServiceAccount。eksctl 建立的 VPC 中，子網絡已帶有負載平衡器
角色標籤。

eksctl 以 `roleName` 及 `permissionPolicyARNs` 建立的角色會信任 `pods.eks.amazonaws.com`，但可能
沒有 `lbc.tf` 加上的命名空間及 ServiceAccount 條件。請用 `aws iam get-role` 檢查信任政策；如需要這項
保證，請改用 Terraform 角色。

eksctl 預設會給建立叢集的身分管理員存取權。如使用 Auto Mode，請以 `autoModeConfig` 及
`enabled: true` 取代 `addons` 及 `managedNodeGroups`，並移除控制器關聯。

在現有叢集上，可以只用命令列建立控制器關聯。EKS 使用者指南要求這些指令使用 eksctl 0.215.0 或以上：

```bash
eksctl create podidentityassociation \
  --cluster demo-eks \
  --region ap-east-1 \
  --namespace kube-system \
  --service-account-name aws-load-balancer-controller \
  --role-name AmazonEKSLoadBalancerControllerRole \
  --permission-policy-arns arn:aws:iam::111122223333:policy/AWSLoadBalancerControllerIAMPolicy

# IRSA alternative, the path the EKS user guide shows
eksctl utils associate-iam-oidc-provider --cluster demo-eks --region ap-east-1 --approve
eksctl create iamserviceaccount \
  --cluster demo-eks \
  --region ap-east-1 \
  --namespace kube-system \
  --name aws-load-balancer-controller \
  --role-name AmazonEKSLoadBalancerControllerRole \
  --attach-policy-arn arn:aws:iam::111122223333:policy/AWSLoadBalancerControllerIAMPolicy \
  --override-existing-serviceaccounts \
  --approve
```

使用 IRSA 時，eksctl 會建立帶註解的 ServiceAccount，所以安裝 chart 時請設定
`serviceAccount.create=false` 及 `serviceAccount.name=aws-load-balancer-controller`。

eksctl 設定檔 schema 也接受在 `podIdentityAssociations` 及 `iam.serviceAccounts` 上使用
`wellKnownPolicies` 配合 `awsLoadBalancerController: true`。這會使用 eksctl 內建的政策，可能落後於
控制器版本。我改為附加來自版本標籤的政策檔案。

## 疑難排解與常見陷阱

| 症狀或陷阱 | 可能原因 | 修正 |
| --- | --- | --- |
| `error: You must be logged in to the server (Unauthorized)` | IAM 主體沒有存取項目，或 kubeconfig 使用了另一個角色 | `aws sts get-caller-identity`；`aws eks list-access-entries`；重新執行 `update-kubeconfig --role-arn` |
| `update-kubeconfig` 出現 `AccessDeniedException` | 缺少 `--assume-role-arn`，所以 `DescribeCluster` 以 `ci-runner` 執行，或 Pod 操作員角色在叢集 ARN 上缺少 `eks:DescribeCluster` | 加上 `--assume-role-arn`；把該動作加入角色的 IAM 政策 |
| `pods is forbidden ... cannot create resource "pods"` | 存取項目存在，但該群組在該命名空間沒有 RoleBinding | 檢查 `kubernetes_groups` 是否與 RoleBinding subject 相符；檢查命名空間 |
| 編輯 `aws-auth` 沒有作用 | 叢集處於 `API` 模式，會忽略該 ConfigMap | 使用存取項目 |
| IAM 角色重新建立後存取項目失效 | ARN 相同，但角色 ID 不同 | 刪除並重新建立存取項目 |
| Terraform plan 在 `${aws:PrincipalTag/...}` 失敗 | Terraform 嘗試對它進行插值 | 在 HCL 中寫成 `$${aws:PrincipalTag/...}` |
| 節點停留在 `NotReady` | `bootstrap_self_managed_addons = false` 且沒有 `vpc-cni` 附加元件 | 在節點群組之前建立該附加元件 |
| `coredns` 附加元件卡在 `CREATING` 或 `DEGRADED` | 仍未有節點可供排程 | 讓它依賴節點群組 |
| apply 之後沒有人能執行 kubectl | `bootstrap_cluster_creator_admin_permissions = false` 且沒有管理員存取項目 | 在程式碼中保留明確的管理員存取項目 |
| Pod 從 S3 收到 `AccessDenied` | 關聯屬於另一個命名空間或 ServiceAccount、Pod 在關聯之前建立、物件不在命名空間前綴內 | `aws eks list-pod-identity-associations`；重新建立 Pod；檢查物件鍵 |
| 建立 Pod 被拒，訊息為 `violates PodSecurity "restricted"` | 缺少 `runAsNonRoot`、`seccompProfile` 或未移除 capabilities | 使用測試 Pod 的 security context |
| CI 角色可透過 Pod 讀取敏感的 AWS 資源 | 它可以用高權限 ServiceAccount 建立 Pod | 分開命名空間；檢視誰可以在哪裏建立 Pod |
| CI 作業使用 `AmazonEKSEditPolicy` | 它同時授予 exec、讀取 Secrets 及模擬 ServiceAccount | 使用自訂 Role |
| Ingress 或 Service 一直沒有位址；控制器日誌指找不到子網絡 | 缺少角色標籤、子網絡少於兩個可用區、可用 IP 少於 8 個，或已標記給另一個叢集 | 加上第 C 部分的子網絡標籤，或以 subnets 註解列出子網絡 |
| 出現 `failed calling webhook`，提及 `aws-load-balancer-webhook-service` | 控制器 Pod 仍未就緒，或節點安全群組封鎖了來自控制平面的 TCP 9443 | 等待 `2/2` 就緒；容許來自叢集安全群組的 TCP 9443 |
| 控制器日誌顯示 `AccessDenied` 或沒有憑證 | 關聯使用了另一個命名空間或 ServiceAccount 名稱，或 Pod 在關聯建立之前已啟動 | 檢查 `aws eks list-pod-identity-associations`；修正名稱；`kubectl -n kube-system rollout restart deployment aws-load-balancer-controller` |
| 控制器升級後，新動作出現 `AccessDenied` | 政策仍來自舊版本 | 從新標籤下載 `iam_policy.json` 並套用 |
| 註解更改被忽略，或出現 Classic Load Balancer | NLB 註解在建立後被編輯；現有 Service 改為 `LoadBalancer`，所以 webhook 沒有設定 class；使用舊的 `kubernetes.io/ingress.class` 或 `nlb-ip` manifest | 重新建立 Service；設定 `spec.loadBalancerClass: service.k8s.aws/nlb`；使用 `spec.ingressClassName: alb` |
| 命名空間卡在 `Terminating`，負載平衡器留在帳戶內 | 在 Ingress、Service 或 TargetGroupBinding 之前移除了控制器或其角色 | 重新安裝控制器讓 finalizer 執行；只在刪除 AWS 資源後才人手移除 finalizer |
| 私有 ap-east-1 叢集中控制器 Pod 處於 `ImagePullBackOff` | `public.ecr.aws` 需要互聯網對外連線 | 加入 NAT gateway，或把映像複製到私有 ECR 儲存庫並設定 `image.repository` |
| 隔離叢集中控制器在 WAF、WAFv2 或 Shield 呼叫上失敗 | 私有子網絡沒有這些服務的端點 | 設定 Helm 值 `enableShield=false`、`enableWaf=false` 及 `enableWafv2=false` |
| 控制器找不到其區域或 VPC | Pod 無法連到 IMDS（IMDSv2 hop limit 為 1、Fargate） | 在 Helm 設定 `region` 及 `vpcId`，或把 hop limit 提高至 2 |

## 檢查清單

- [ ] 帳戶已啟用 ap-east-1；使用區域性 STS 端點。
- [ ] 私有子網絡分佈於至少兩個可用區，大小足夠 Pod IP 使用，並已加上負載平衡器標籤。
- [ ] 叢集使用標準支援中的 Kubernetes 版本。
- [ ] 驗證模式為 `API`；不依賴 `aws-auth`。
- [ ] 已停用叢集建立者管理員權限；管理員存取是明確的存取項目。
- [ ] 附加元件由 EKS 管理並固定版本；`vpc-cni` 在節點之前建立。
- [ ] 節點角色只有節點權限；沒有應用程式權限。
- [ ] CI 角色在 IAM 中只有 `eks:DescribeCluster`（及可選的 `eks:ListClusters`）；`ci-runner` 對它只有 `sts:AssumeRole`。
- [ ] CI 角色的 `update-kubeconfig` 同時使用 `--assume-role-arn` 及 `--role-arn`。
- [ ] CI 存取項目對應到綁定命名空間範圍 Role 的群組，而不是 `AmazonEKSEditPolicy`。
- [ ] 除非有充分理由，不向自動化授予 `pods/exec`。
- [ ] 高權限 ServiceAccount 位於 CI 角色不能建立 Pod 的命名空間。
- [ ] 每個工作負載一個 Pod Identity 角色，或一個以工作階段標籤限定範圍的 ABAC 角色；使用最小權限政策。
- [ ] 流水線中執行 `kubectl auth can-i` 檢查允許及拒絕的動作。
- [ ] 已啟用控制平面 `audit` 及 `authenticator` 日誌並設定保留期。
- [ ] `AWSLoadBalancerControllerIAMPolicy` 來自與 chart 相同的版本標籤，並在每次升級時更新。
- [ ] Terraform 建立的 `AmazonEKSLoadBalancerControllerRole` 只信任 `pods.eks.amazonaws.com`，並限於 `kube-system/aws-load-balancer-controller`。eksctl 建立的角色已用 `aws iam get-role` 檢查。
- [ ] 控制器的 Pod Identity 關聯在控制器 Pod 啟動前已存在。
- [ ] Helm release 固定 chart 版本，並設定 `clusterName`、`region` 及 `vpcId`。
- [ ] 公開子網絡帶有 `kubernetes.io/role/elb` 標籤，私有子網絡帶有 `kubernetes.io/role/internal-elb` 標籤。
- [ ] 只有叢集管理員可以在 `kube-system` 建立 Pod。
- [ ] 解除安裝控制器或刪除叢集之前，先刪除 Ingress 及類型為 `LoadBalancer` 的 Service。
- [ ] EKS Auto Mode 叢集上不安裝自行管理的控制器。

## 參考資料

- [Amazon EKS Kubernetes versions (standard and extended support)](https://docs.aws.amazon.com/eks/latest/userguide/kubernetes-versions.html)
- [Amazon EKS cluster IAM role](https://docs.aws.amazon.com/eks/latest/userguide/cluster-iam-role.html)
- [Amazon EKS node IAM role](https://docs.aws.amazon.com/eks/latest/userguide/create-node-role.html)
- [View Amazon EKS networking requirements for VPC and subnets](https://docs.aws.amazon.com/eks/latest/userguide/network-reqs.html)
- [Grant IAM users access to Kubernetes with EKS access entries](https://docs.aws.amazon.com/eks/latest/userguide/access-entries.html)
- [Change authentication mode to use access entries](https://docs.aws.amazon.com/eks/latest/userguide/setting-up-access-entries.html)
- [Create access entries](https://docs.aws.amazon.com/eks/latest/userguide/creating-access-entries.html)
- [Review access policy permissions](https://docs.aws.amazon.com/eks/latest/userguide/access-policy-permissions.html)
- [Grant IAM users access to Kubernetes with a ConfigMap (deprecated)](https://docs.aws.amazon.com/eks/latest/userguide/auth-configmap.html)
- [Connect kubectl to an EKS cluster by creating a kubeconfig file](https://docs.aws.amazon.com/eks/latest/userguide/create-kubeconfig.html)
- [AWS CLI reference: aws eks update-kubeconfig](https://awscli.amazonaws.com/v2/documentation/api/latest/reference/eks/update-kubeconfig.html)
- [Learn how EKS Pod Identity grants pods access to AWS services](https://docs.aws.amazon.com/eks/latest/userguide/pod-identities.html)
- [Create IAM role with trust policy required by EKS Pod Identity](https://docs.aws.amazon.com/eks/latest/userguide/pod-id-role.html)
- [Grant pods access to AWS resources based on tags (Pod Identity ABAC)](https://docs.aws.amazon.com/eks/latest/userguide/pod-id-abac.html)
- [Create an EKS Auto Mode cluster with the AWS CLI (IAM roles)](https://docs.aws.amazon.com/eks/latest/userguide/automode-get-started-cli.html)
- [Amazon EKS endpoints and quotas](https://docs.aws.amazon.com/general/latest/gr/eks.html)
- [Announcing Amazon EKS Auto Mode](https://aws.amazon.com/about-aws/whats-new/2024/12/amazon-eks-auto-mode/)
- [Kubernetes: Using RBAC Authorization](https://kubernetes.io/docs/reference/access-authn-authz/rbac/)
- [Kubernetes: Role Based Access Control good practices](https://kubernetes.io/docs/concepts/security/rbac-good-practices/)
- [Terraform: aws_eks_cluster](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/eks_cluster)
- [Terraform: aws_eks_node_group](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/eks_node_group)
- [Terraform: aws_eks_addon](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/eks_addon)
- [Terraform: aws_eks_access_entry](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/eks_access_entry)
- [Terraform: aws_eks_access_policy_association](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/eks_access_policy_association)
- [Terraform: aws_eks_pod_identity_association](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/eks_pod_identity_association)
- [eksctl: EKS access entries](https://eksctl.io/usage/access-entries/)
- [eksctl: EKS Pod Identity associations](https://eksctl.io/usage/pod-identity-associations/)
- [eksctl: EKS Auto Mode](https://eksctl.io/usage/auto-mode/)
- [EKS Pod Identity Agent source (GitHub)](https://github.com/aws/eks-pod-identity-agent)
- [Route internet traffic with AWS Load Balancer Controller](https://docs.aws.amazon.com/eks/latest/userguide/aws-load-balancer-controller.html)
- [Install AWS Load Balancer Controller with Helm](https://docs.aws.amazon.com/eks/latest/userguide/lbc-helm.html)
- [Install AWS Load Balancer Controller with manifests](https://docs.aws.amazon.com/eks/latest/userguide/lbc-manifest.html)
- [Migrate apps from deprecated ALB Ingress Controller](https://docs.aws.amazon.com/eks/latest/userguide/lbc-remove.html)
- [Route application and HTTP traffic with Application Load Balancers](https://docs.aws.amazon.com/eks/latest/userguide/alb-ingress.html)
- [Route TCP and UDP traffic with Network Load Balancers](https://docs.aws.amazon.com/eks/latest/userguide/network-load-balancing.html)
- [EKS Auto Mode: create an IngressClass to configure an Application Load Balancer](https://docs.aws.amazon.com/eks/latest/userguide/auto-configure-alb.html)
- [EKS Auto Mode: use Service annotations to configure Network Load Balancers](https://docs.aws.amazon.com/eks/latest/userguide/auto-configure-nlb.html)
- [AWS Load Balancer Controller: installation guide](https://kubernetes-sigs.github.io/aws-load-balancer-controller/latest/deploy/installation/)
- [AWS Load Balancer Controller: subnet discovery](https://kubernetes-sigs.github.io/aws-load-balancer-controller/latest/deploy/subnet_discovery/)
- [AWS Load Balancer Controller: IngressClass](https://kubernetes-sigs.github.io/aws-load-balancer-controller/latest/guide/ingress/ingress_class/)
- [AWS Load Balancer Controller: Ingress annotations](https://kubernetes-sigs.github.io/aws-load-balancer-controller/latest/guide/ingress/annotations/)
- [AWS Load Balancer Controller v3.8.0 release (GitHub)](https://github.com/kubernetes-sigs/aws-load-balancer-controller/releases/tag/v3.8.0)
- [eks-charts: aws-load-balancer-controller Helm chart (GitHub)](https://github.com/aws/eks-charts/tree/master/stable/aws-load-balancer-controller)
- [eksctl: IAM roles for service accounts](https://eksctl.io/usage/iamserviceaccounts/)
- [Terraform: aws_iam_policy](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/iam_policy)
