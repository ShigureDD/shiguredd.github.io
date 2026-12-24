---
sidebar_position: 0
description: An end-to-end Amazon EKS cluster setup in Terraform and eksctl, with an IAM role that CI can use to get, list, create and delete pods through access entries and RBAC, and an IAM role that pods receive automatically through EKS Pod Identity.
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
last_update:
  date: 2026/12/24 GMT+8
  author: ShigureDD
---

# Amazon EKS Cluster Setup With IAM Roles for Pods

This page builds a small Amazon EKS cluster from scratch and wires up two different IAM roles that
people often mix up:

1. **A role that creates pods.** A CI pipeline, a Lambda function or an engineer assumes it, gets a
   kubeconfig, and can get, list, watch, create and delete pods in one namespace. Nothing more.
2. **A role that pods receive.** Every pod created with a given ServiceAccount gets temporary AWS
   credentials for it automatically, through EKS Pod Identity. No access keys in the image.

Terraform is the main path. A short eksctl config at the end does the same thing for quick labs.
For running workloads after the cluster exists, read [Pods on Amazon EKS](/docs/cloud/aws/containers-eks/eks-pods).
If you have not picked a platform yet, start with [EKS vs ECS](/docs/cloud/aws/compute/eks-vs-ecs).
IAM basics (trust policies, `sts:AssumeRole`, GitHub OIDC) are on [AWS IAM](/docs/cloud/aws/security-identity/iam).

Checked against the official docs in December 2026.

| Item | Value (December 2026) |
| --- | --- |
| EKS Kubernetes versions in standard support | 1.37, 1.36, 1.35 |
| EKS Kubernetes versions in extended support | 1.34, 1.33, 1.32 |
| Version used in the examples | 1.36 |
| Authentication mode used | `API` (access entries only, no `aws-auth` ConfigMap) |
| Pod credentials | EKS Pod Identity (IRSA only where Pod Identity is not supported) |
| Terraform provider | hashicorp/aws `>= 6.0, < 7.0` (latest on the registry when checked: 6.75.0) |
| Default Region | ap-east-1 (Hong Kong, opt-in Region), second Region ap-southeast-1 (Singapore) |
| Access entries per cluster | 3,000 (not adjustable) |

## What you build

| Piece | Name in the examples | Purpose |
| --- | --- | --- |
| EKS cluster | `demo-eks` | Control plane, authentication mode `API` |
| Cluster IAM role | `demo-eks-cluster` | Lets EKS manage ENIs and load balancers for the control plane |
| Node IAM role | `demo-eks-node` | Lets EC2 nodes join the cluster and pull images |
| Managed node group | `default` | Two `m5.large` AL2023 nodes in private subnets |
| Add-ons | `vpc-cni`, `kube-proxy`, `coredns`, `eks-pod-identity-agent` | Managed by EKS, versioned per cluster |
| Admin access entry | `platform-admin` role | Cluster admin through `AmazonEKSClusterAdminPolicy` |
| Pod operator role | `demo-eks-pod-operator` | CI role that can manage pods in namespace `apps` |
| Pod Identity role | `demo-eks-s3-reader` | Role that pods using ServiceAccount `apps/s3-reader` receive |

## How the two roles fit together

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

The left half is authentication and authorization **into Kubernetes**. The right half is
authorization **out of Kubernetes into AWS**. They are separate systems. Giving the CI role S3
permissions does not give pods S3 permissions, and giving a pod an IAM role does not let it call
the Kubernetes API.

## Region notes for ap-east-1 and ap-southeast-1

- ap-east-1 is an opt-in Region. Enable it in the account before you create anything there, and
  use regional STS endpoints. The IAM page covers this in its STS section.
- Amazon EKS and the EKS Auth API (the endpoint the Pod Identity Agent calls) are both listed for
  ap-east-1 and ap-southeast-1 on the EKS endpoints page, so EKS Pod Identity works in both.
- EKS Auto Mode: the launch announcement says it is available in all AWS Regions except AWS
  GovCloud (US) and China. I did not find a page that names ap-east-1 explicitly, so confirm it in
  the console before you depend on it.
- Instance types differ by Region. Check with
  `aws ec2 describe-instance-type-offerings --location-type availability-zone --region ap-east-1`.

## Prerequisites

- A VPC with private subnets in **at least two Availability Zones**. EKS needs at least 6 free IPs
  per subnet for its control plane ENIs and recommends 16. Pods also take VPC IPs with the VPC CNI,
  so size the subnets for pods, not just nodes.
- Outbound access from the private subnets (NAT gateway, or VPC endpoints for ECR, S3, STS, EKS
  and EKS Auth for a private cluster).
- Terraform 1.6 or later, AWS CLI v2, kubectl within one minor version of the cluster.
- An existing IAM role for cluster admins (here `platform-admin`) and a principal for CI to start
  from (here `ci-runner`). `ci-runner` needs only `sts:AssumeRole` on the pod operator role, no EKS
  permissions. For GitHub Actions, use OIDC as shown on the IAM page.

Subnet tags tell load balancer controllers which subnets to use:

| Subnet | Tag | Value |
| --- | --- | --- |
| Private | `kubernetes.io/role/internal-elb` | `1` |
| Public | `kubernetes.io/role/elb` | `1` |

## Part A: Create the cluster with Terraform

The code is split into files so each part is easy to read. Put them in one folder and run
`terraform init`, `terraform plan` and `terraform apply` with credentials for an account where
ap-east-1 is enabled.

### versions.tf and variables.tf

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

### cluster.tf: cluster role, cluster and admin access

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

Why these choices:

- `authentication_mode = "API"` means only EKS access entries grant access. The `aws-auth`
  ConfigMap is deprecated and is ignored in this mode. You can move from `CONFIG_MAP` to
  `API_AND_CONFIG_MAP` to `API`, but you cannot switch back to a mode without access entries.
- `bootstrap_cluster_creator_admin_permissions = false` stops whoever runs Terraform from becoming
  a hidden cluster admin. Admin access is an explicit access entry instead, so it shows up in code
  review. If the Terraform principal is not the admin role, it cannot run kubectl afterwards. That
  is intended.
- `sts:TagSession` in the cluster trust policy is not needed for a standard cluster, but EKS Auto
  Mode requires it, so I keep it to make a later switch painless.
- Changing `bootstrap_self_managed_addons` forces Terraform to create a new cluster (it defaults to
  `true`). Set it at creation and never flip it on an existing cluster.

### nodes.tf: node role, add-ons and managed node group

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

Notes:

- You do not create an access entry for the node role. EKS creates it for managed node groups.
- With `bootstrap_self_managed_addons = false` the cluster starts with no networking. If
  `vpc-cni` is missing, nodes stay `NotReady`. That is why the node group depends on the add-ons.
- Without `addon_version`, EKS installs its default version for the cluster version. Pin versions
  in production: list them with `aws eks describe-addon-versions --addon-name vpc-cni --kubernetes-version 1.36`.
- The EKS docs recommend giving the VPC CNI its own role instead of keeping
  `AmazonEKS_CNI_Policy` on the node role. It stays here only to keep the first apply simple.

### EKS Auto Mode instead of a node group

With EKS Auto Mode, AWS runs the compute, networking (VPC CNI), DNS, block storage and load
balancing components for you. You skip the node group and the four add-ons (the Pod Identity Agent
is not needed on Auto Mode). The IAM changes from the docs:

| Role | Managed policies |
| --- | --- |
| Cluster role (trust `sts:AssumeRole` and `sts:TagSession`) | `AmazonEKSClusterPolicy`, `AmazonEKSComputePolicy`, `AmazonEKSBlockStoragePolicyV2`, `AmazonEKSLoadBalancingPolicy`, `AmazonEKSNetworkingPolicy` |
| Node role | `AmazonEKSWorkerNodeMinimalPolicy`, `AmazonEC2ContainerRegistryPullOnly` |

In Terraform you enable it with the `compute_config`, `kubernetes_network_config.elastic_load_balancing`
and `storage_config.block_storage` blocks on `aws_eks_cluster`. Check the
`aws_eks_cluster` registry page for the current shape before you copy an Auto Mode example.

## Part B1: An IAM role that can create and manage pods

This is the role a CI pipeline (or a Lambda function, or a person) assumes to run
`kubectl get pods`, `kubectl create` (or a first `kubectl apply`), `kubectl delete pod` and
`kubectl logs` in namespace `apps`. Pods are mostly immutable, so a change means delete and
recreate. Re-applying a changed pod manifest would also need `patch` on pods.
Three layers must agree:

| Layer | What it controls | Where it lives |
| --- | --- | --- |
| IAM policy on the role | Calling the EKS API, for example `eks:DescribeCluster` when `update-kubeconfig --assume-role-arn` runs as this role | IAM |
| EKS access entry | Which Kubernetes username and groups the IAM role maps to | EKS API |
| Kubernetes Role and RoleBinding (or an EKS access policy) | Which verbs on which resources in which namespace | Kubernetes RBAC |

### IAM role and access entry (Terraform)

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

The same IAM policy as plain JSON, if you manage IAM outside Terraform:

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

The IAM policy is small on purpose. `kubectl` authenticates with a token that
`aws eks get-token` signs locally from the role credentials. What the role can do **inside** the
cluster comes only from the access entry and RBAC, not from IAM actions.

Do not set a custom username on the access entry unless you need one. EKS generates one from the
role session, which keeps the session name visible in the audit log.

### Kubernetes Role and RoleBinding

The access entry puts the role in Kubernetes group `pod-operators`. This RBAC gives that group
least-privilege pod access in `apps` only. Apply it with the admin role.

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
Permission to create pods in a namespace is close to permission to use every ServiceAccount in it.
A pod can set any `serviceAccountName` in its namespace, and with Pod Identity it then receives
that ServiceAccount's IAM role. Keep high-privilege ServiceAccounts in namespaces the CI role
cannot create pods in. The Kubernetes RBAC good practices page lists this as a privilege
escalation path.
:::

### Alternative: an EKS access policy instead of RBAC YAML

If you do not want to manage Role objects, associate an AWS managed access policy with the access
entry and scope it to the namespace:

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

| Access policy | Pods | Also grants | Fits |
| --- | --- | --- | --- |
| `AmazonEKSViewPolicy` | get, list, watch, plus `pods/log` | Read on most namespaced objects, not Secrets | Read-only dashboards and log readers |
| `AmazonEKSEditPolicy` | create, delete, patch, update | `pods/exec`, `pods/attach`, `pods/portforward`, read Secrets, impersonate ServiceAccounts, edit Deployments, Services and ConfigMaps | Teams that deploy freely in their namespace |
| Custom Role (above) | Only the verbs you list | Nothing else | CI jobs with one narrow task |

`AmazonEKSEditPolicy` is much broader than "create pods". For a CI job, I use the custom Role.

### Get a kubeconfig and verify

Inside the CI job, after it has credentials for its starting principal:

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

`--assume-role-arn` makes `update-kubeconfig` call `eks:DescribeCluster` as the pod operator role,
so the role's own grant is used and `ci-runner` needs no EKS permissions. `--role-arn` writes the
role into the kubeconfig, so every `kubectl` call gets its token as that role through
`aws eks get-token`. An admin can test the same permissions without the role by impersonating the
group:

```bash
kubectl auth can-i create pods -n apps --as ci-test --as-group pod-operators
kubectl auth can-i delete deployments -n apps --as ci-test --as-group pod-operators

aws eks list-access-entries --cluster-name demo-eks --region ap-east-1
aws eks describe-access-entry --cluster-name demo-eks --region ap-east-1 \
  --principal-arn arn:aws:iam::111122223333:role/demo-eks-pod-operator
aws eks list-associated-access-policies --cluster-name demo-eks --region ap-east-1 \
  --principal-arn arn:aws:iam::111122223333:role/demo-eks-pod-operator
```

### Access entries vs the aws-auth ConfigMap

| | Access entries | `aws-auth` ConfigMap |
| --- | --- | --- |
| Status | Recommended | Deprecated |
| Managed through | EKS API, Terraform, CloudFormation, eksctl | `kubectl edit` on `kube-system/aws-auth` |
| Typo impact | API rejects invalid input | A bad edit can lock everyone out |
| Permissions | Kubernetes groups plus RBAC, or EKS access policies | Kubernetes groups plus RBAC only |
| Audit | CloudTrail records each change | Only Kubernetes audit logs |
| Works in mode | `API`, `API_AND_CONFIG_MAP` | `CONFIG_MAP`, `API_AND_CONFIG_MAP` |

Migrating an old cluster: switch to `API_AND_CONFIG_MAP`, create access entries for every mapping
in `aws-auth`, test, then switch to `API`.

## Part B2: An IAM role that pods receive automatically

The second meaning of "a role for pods" is the role **inside** the pod. With EKS Pod Identity, you
associate an IAM role with a namespace and ServiceAccount. Every pod created with that
ServiceAccount, by CI or by a Deployment, gets credentials for the role automatically. The Pod
Identity Agent add-on from Part A serves them on each node.

[Pods on Amazon EKS](/docs/cloud/aws/containers-eks/eks-pods) covers Pod Identity in depth (limits,
Fargate, proxies, IRSA comparison). This section only adds the piece that connects to this cluster:
one reusable role that reads only its own namespace prefix in S3, using the session tags that Pod
Identity attaches.

### Pod Identity role and association (Terraform)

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

The resulting permissions policy:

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

Pod Identity tags each session with `eks-cluster-arn`, `eks-cluster-name`,
`kubernetes-namespace`, `kubernetes-service-account`, `kubernetes-pod-name` and
`kubernetes-pod-uid`. Because the policy uses `kubernetes-namespace`, you can associate the same
role with `s3-reader` in other namespaces, and each one reads only its own prefix. To pin the role
to one namespace and ServiceAccount instead, add `aws:RequestTag/kubernetes-namespace` and
`aws:RequestTag/kubernetes-service-account` conditions to the trust policy, as shown in the Pod
Identity role docs.

### ServiceAccount and a test pod

The CI role from Part B1 can create this pod, which is a good end-to-end test of both roles:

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

The last command should list `AWS_CONTAINER_CREDENTIALS_FULL_URI` and
`AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE`. EKS injects them when the pod is created. Pods that
existed before the association do not get them until they are recreated.

### IRSA fallback

Pod Identity does not work on Fargate, Windows nodes, EKS Anywhere or self-managed Kubernetes on
EC2. There, use IAM roles for service accounts (IRSA): an IAM OIDC provider for the cluster, a
trust policy on the OIDC `sub` claim, and the `eks.amazonaws.com/role-arn` annotation on the
ServiceAccount. Details and a comparison are on [Pods on Amazon EKS](/docs/cloud/aws/containers-eks/eks-pods).

## eksctl alternative

For a quick lab, eksctl creates the VPC, roles, node group, add-ons, access entries and the Pod
Identity association from one file. The two IAM roles must already exist.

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

managedNodeGroups:
  - name: default
    instanceType: m5.large
    privateNetworking: true
    minSize: 2
    desiredCapacity: 2
    maxSize: 4
```

```bash
eksctl create cluster -f cluster.yaml
kubectl apply -f rbac.yaml
```

eksctl gives the identity that creates the cluster admin access by default. For Auto Mode, replace
`addons` and `managedNodeGroups` with `autoModeConfig` and `enabled: true`.

## Troubleshooting and pitfalls

| Symptom or pitfall | Likely cause | Fix |
| --- | --- | --- |
| `error: You must be logged in to the server (Unauthorized)` | No access entry for the IAM principal, or kubeconfig uses a different role | `aws sts get-caller-identity`; `aws eks list-access-entries`; rerun `update-kubeconfig --role-arn` |
| `AccessDeniedException` on `update-kubeconfig` | `--assume-role-arn` missing, so `DescribeCluster` runs as `ci-runner`, or the pod operator role lacks `eks:DescribeCluster` on the cluster ARN | Pass `--assume-role-arn`; add the action to the role's IAM policy |
| `pods is forbidden ... cannot create resource "pods"` | Access entry exists but the group has no RoleBinding in that namespace | Check `kubernetes_groups` matches the RoleBinding subject; check the namespace |
| Edits to `aws-auth` do nothing | Cluster is in `API` mode, which ignores the ConfigMap | Use access entries |
| Access entry stops working after an IAM role is recreated | Same ARN, new role ID | Delete and recreate the access entry |
| Terraform plan fails on `${aws:PrincipalTag/...}` | Terraform tries to interpolate it | Write `$${aws:PrincipalTag/...}` in HCL |
| Nodes stay `NotReady` | `bootstrap_self_managed_addons = false` and no `vpc-cni` add-on | Create the add-on before the node group |
| `coredns` add-on stuck `CREATING` or `DEGRADED` | No nodes to schedule on yet | Make it depend on the node group |
| Nobody can run kubectl after apply | `bootstrap_cluster_creator_admin_permissions = false` and no admin access entry | Keep the explicit admin entry in code |
| Pod gets `AccessDenied` from S3 | Association for another namespace or ServiceAccount, pod created before the association, object outside the namespace prefix | `aws eks list-pod-identity-associations`; recreate the pod; check the object key |
| Pod create rejected with `violates PodSecurity "restricted"` | Missing `runAsNonRoot`, `seccompProfile` or dropped capabilities | Use the security context from the test pod |
| CI role can read a sensitive AWS resource through a pod | It can create pods with a high-privilege ServiceAccount | Separate namespaces; review who can create pods where |
| Using `AmazonEKSEditPolicy` for a CI job | It also grants exec, Secrets read and ServiceAccount impersonation | Use the custom Role |

## Checklist

- [ ] ap-east-1 enabled in the account; regional STS endpoints in use.
- [ ] Private subnets in at least two AZs, sized for pod IPs, tagged for load balancers.
- [ ] Cluster on a Kubernetes version in standard support.
- [ ] Authentication mode `API`; no reliance on `aws-auth`.
- [ ] Cluster creator admin disabled; admin access is an explicit access entry.
- [ ] Add-ons managed by EKS with pinned versions; `vpc-cni` created before nodes.
- [ ] Node role has only node permissions; no application permissions.
- [ ] CI role has only `eks:DescribeCluster` (and optional `eks:ListClusters`) in IAM; `ci-runner` has only `sts:AssumeRole` on it.
- [ ] `update-kubeconfig` uses both `--assume-role-arn` and `--role-arn` for the CI role.
- [ ] CI access entry maps to a group bound to a namespace-scoped Role, not `AmazonEKSEditPolicy`.
- [ ] `pods/exec` not granted to automation unless justified.
- [ ] High-privilege ServiceAccounts live in namespaces the CI role cannot create pods in.
- [ ] One Pod Identity role per workload, or one ABAC role scoped by session tags; least-privilege policy.
- [ ] `kubectl auth can-i` checks for allowed and denied actions run in the pipeline.
- [ ] Control plane `audit` and `authenticator` logs enabled with retention.

## References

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
