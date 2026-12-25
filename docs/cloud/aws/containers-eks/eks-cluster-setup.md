---
sidebar_position: 0
description: An end-to-end Amazon EKS cluster setup in Terraform and eksctl, with an IAM role that CI can use to get, list, create and delete pods through access entries and RBAC, an IAM role that pods receive automatically through EKS Pod Identity, and AmazonEKSLoadBalancerControllerRole for the AWS Load Balancer Controller.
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

# Amazon EKS Cluster Setup With IAM Roles for Pods

This page builds a small Amazon EKS cluster from scratch and wires up two different IAM roles that
people often mix up:

1. **A role that creates pods.** A CI pipeline, a Lambda function or an engineer assumes it, gets a
   kubeconfig, and can get, list, watch, create and delete pods in one namespace. Nothing more.
2. **A role that pods receive.** Every pod created with a given ServiceAccount gets temporary AWS
   credentials for it automatically, through EKS Pod Identity. No access keys in the image.

Part C adds a third role, `AmazonEKSLoadBalancerControllerRole`. The AWS Load Balancer Controller
receives it the same way as the role in point 2, and uses it to turn Ingress and Service objects
into real ALBs and NLBs.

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
| AWS Load Balancer Controller (Part C) | v3.8.0, Helm chart 3.8.0 (the EKS user guide still shows v3.6.3) |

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
| Load balancer controller policy | `AWSLoadBalancerControllerIAMPolicy` | ELB and EC2 permissions from the controller release |
| Load balancer controller role | `AmazonEKSLoadBalancerControllerRole` | Role that pods using ServiceAccount `kube-system/aws-load-balancer-controller` receive |
| AWS Load Balancer Controller | Helm release `aws-load-balancer-controller` | Creates an ALB for each Ingress and an NLB for each Service of type `LoadBalancer` |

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

## Part C: AWS Load Balancer Controller and AmazonEKSLoadBalancerControllerRole

The AWS Load Balancer Controller (LBC) watches Kubernetes objects and creates AWS load balancers
for them. Each Ingress (or Ingress group) gets an Application Load Balancer (ALB). Each Service of
type `LoadBalancer` gets a Network Load Balancer (NLB). The controller runs as a Deployment in
`kube-system` and calls the Elastic Load Balancing and EC2 APIs, so it needs its own IAM role. The
EKS user guide names that role `AmazonEKSLoadBalancerControllerRole`, and this page uses the same
name.

Skip this part on EKS Auto Mode. Auto Mode has load balancing built in, see the note at the end of
this part.

| Version item | Value (December 2026) | Source |
| --- | --- | --- |
| Controller and Helm chart | v3.8.0 and chart 3.8.0, released 2026-12-14 | GitHub releases, eks-charts index, LBC installation guide |
| Version shown in the EKS user guide | v3.6.3 | EKS user guide, install with Helm |
| eksctl for the CLI commands | 0.215.0 or later | EKS user guide, install with Helm |

Since v3.0.0 the chart version matches the controller version. The EKS user guide lags the GitHub
releases. I pin v3.8.0 because the controller's own installation guide uses it. If your change
process only allows versions from the AWS guide, use 3.6.3 everywhere below, including the policy
URL.

### Why the controller gets its own role

| Role | Used by | Trusted principal | What it can do |
| --- | --- | --- | --- |
| `demo-eks-pod-operator` (Part B1) | CI job or engineer | `ci-runner` through `sts:AssumeRole` | `eks:DescribeCluster` in IAM; pod access in `apps` through the access entry and RBAC |
| `demo-eks-s3-reader` (Part B2) | App pods with ServiceAccount `apps/s3-reader` | `pods.eks.amazonaws.com` | Read one S3 prefix |
| `AmazonEKSLoadBalancerControllerRole` (Part C) | Controller pods with ServiceAccount `kube-system/aws-load-balancer-controller` | `pods.eks.amazonaws.com`, or the cluster OIDC provider with IRSA | Create, change and delete load balancers, target groups, listeners and security group rules |

The B1 role works **into** Kubernetes. The B2 and C roles work **out of** Kubernetes into AWS. The
C role is infrastructure, not application data, and it is much more powerful than B2.

Do not attach the controller policy to the node role. Every pod on the node could then reach it
through the instance metadata service, which the controller installation guide warns about. The
cluster role does not work either, because it belongs to the EKS control plane and pods cannot use
it.

The Part B1 warning applies here in a stronger form. Anyone who can create pods in `kube-system`
with ServiceAccount `aws-load-balancer-controller` gets this role. Keep `kube-system` admin-only.

### IAM policy: AWSLoadBalancerControllerIAMPolicy

The policy ships with each controller release. Download it from the same tag you install, so the
permissions match the code:

```bash
curl -o iam_policy.json \
  https://raw.githubusercontent.com/kubernetes-sigs/aws-load-balancer-controller/v3.8.0/docs/install/iam_policy.json
```

AWS GovCloud (US) uses `iam_policy_us-gov.json` and the China Regions use `iam_policy_cn.json`.
ap-east-1 and ap-southeast-1 use the standard file.

What the v3.8.0 file contains (17 statements, 82 actions):

- Read-only calls to EC2, Elastic Load Balancing, ACM, IAM server certificates, Cognito, WAF,
  WAFv2 and Shield.
- Create security groups, and tag, change or delete only the ones tagged `elbv2.k8s.aws/cluster`.
- Create load balancers and target groups only with the `elbv2.k8s.aws/cluster` tag, and modify or
  delete only resources that carry it.
- `iam:CreateServiceLinkedRole`, limited to `elasticloadbalancing.amazonaws.com`.
- New compared with v3.6.3: `secretsmanager:CreateSecret` on `elasticloadbalancing-nlb*` secrets
  (NLB QUIC CID encryption) and `ec2:ValidateSecurityGroupQuotasForInterface`.

Because new releases add actions, download the policy again on every upgrade. One statement allows
`ec2:AuthorizeSecurityGroupIngress` and `ec2:RevokeSecurityGroupIngress` on any security group. The
installation guide suggests scoping it with an `ec2:Vpc` condition or a cluster tag condition.

### lbc.tf: policy, role and Pod Identity association

Save the downloaded file as `iam_policy.json` next to the Terraform files and load it with
`file()`. Do not paste the 250 lines into HCL, because then every upgrade becomes a manual diff.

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

Notes:

- The Pod Identity Agent is already installed by `aws_eks_addon.before_nodes` in Part A. The
  controller does not need an OIDC provider on this path.
- The trust conditions follow the Pod Identity role docs. Without them, any Pod Identity
  association in the account that names this role would hand it to another ServiceAccount.
- With Pod Identity you can reuse the same role in other clusters in the account without editing
  the trust policy. Add one association per cluster.
- `AWSLoadBalancerControllerIAMPolicy` is an account-wide name. If another stack already created
  it, import it or reference its ARN instead of creating a second one.

### IRSA variant of the trust policy

Use IRSA where Pod Identity is not supported, for example when the controller runs on Fargate. The
cluster needs an IAM OIDC provider, and the trust policy names it:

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

Get the issuer ID with
`aws eks describe-cluster --name demo-eks --region ap-east-1 --query "cluster.identity.oidc.issuer" --output text`.
The OIDC provider is specific to one cluster, so each extra cluster needs its own statement in this
trust policy. With IRSA the ServiceAccount also needs the `eks.amazonaws.com/role-arn` annotation,
shown in the Helm step below. Do not use both Pod Identity and IRSA for the same ServiceAccount.

### Install the controller with Helm

Apply the Terraform first, so the association exists before the pods start. Then:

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

The deployment should show `2/2` ready. The last command should list
`AWS_CONTAINER_CREDENTIALS_FULL_URI`, which proves Pod Identity injected credentials. If it does
not, the association does not match the namespace and ServiceAccount name, or the pods started
before the association. Fix the name, then run
`kubectl -n kube-system rollout restart deployment aws-load-balancer-controller`.

Why each value matters:

- `clusterName` is required. The controller tags what it creates with it and only manages its own
  resources.
- `serviceAccount.name` must be exactly `aws-load-balancer-controller`, because the association
  and the trust conditions use that name. If you leave it empty, the chart derives the name from
  the release name, which only matches when the release is named `aws-load-balancer-controller`.
  With `serviceAccount.create=false` the chart falls back to `default`.
- `region` and `vpcId`: by default the controller reads both from the EC2 instance metadata
  service (IMDS). If pods cannot reach IMDS, the lookup fails. That happens with IMDSv2 and a hop
  limit of 1 (a common hardening step that also keeps pods away from node credentials), on Fargate
  and on Hybrid Nodes. Setting both removes the dependency, so I always set them.

With IRSA instead of Pod Identity, add the role annotation to the ServiceAccount the chart creates:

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

`helm install` installs the controller's CRDs, but `helm upgrade` does not. Apply them before each
upgrade:

```bash
curl -O https://raw.githubusercontent.com/aws/eks-charts/master/stable/aws-load-balancer-controller/crds/crds.yaml
kubectl apply -f crds.yaml
helm upgrade aws-load-balancer-controller eks/aws-load-balancer-controller \
  --namespace kube-system \
  --version 3.8.0 \
  --reuse-values
```

`master` tracks the latest chart. For a pinned upgrade, run
`helm pull eks/aws-load-balancer-controller --version 3.8.0 --untar` and apply
`aws-load-balancer-controller/crds/crds.yaml` instead.

The v3.8.0 release notes call out CRD changes, so this step matters for that upgrade. The chart
does not receive security updates automatically. Plan upgrades like any other cluster component.

If the cluster still runs the old AWS ALB Ingress Controller or a `0.1.x` chart, remove it first.
Those versions cannot be upgraded in place.

### Subnet tags

Part A does not create the VPC, so the subnets must carry the tags from the
[Prerequisites](#prerequisites) table. `lbc.tf` above can add them when the VPC lives in another
stack. How the controller picks subnets, from its subnet discovery docs:

- Internet-facing load balancers use public subnets tagged `kubernetes.io/role/elb`. Internal ones
  use private subnets tagged `kubernetes.io/role/internal-elb`.
- Since v2.12.1, if no subnet has a role tag, the controller falls back to route tables and treats
  a subnet with a route to an internet gateway as public. I still tag, because tags make the choice
  explicit.
- Subnets tagged `kubernetes.io/cluster/<name>` for a different cluster are skipped. Subnets with
  fewer than 8 free IPs are skipped.
- An ALB needs subnets in at least two Availability Zones.
- Public subnets do not need to be in the cluster's `vpc_config`. They only need to be in the same
  VPC.

To bypass discovery, list subnets with the `alb.ingress.kubernetes.io/subnets` (Ingress) or
`service.beta.kubernetes.io/aws-load-balancer-subnets` (Service) annotation.

### Test with an ALB Ingress and an NLB Service

The test uses its own namespace, because the nginx image runs as root and would fail the
`restricted` Pod Security level on `apps`. Both load balancers use IP targets, so traffic goes
straight to pod IPs and the backing Service can stay `ClusterIP`. `inbound-cidrs` and
`loadBalancerSourceRanges` limit access to the same example range as the API endpoint.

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

The `ADDRESS` column fills in after a minute or two, and DNS can take a few more minutes. For an
internal scheme the hostname starts with `internal-`. The IngressClass `alb` comes from the Helm
chart. Notes from the EKS guides:

- Without `target-type: ip` the ALB uses `instance` targets, which need a `NodePort` Service.
- NLBs are internal unless you set the scheme annotation. Do not edit NLB annotations after the
  Service exists. Delete and recreate the Service instead.
- `nlb-ip` as a load balancer type still works for backward compatibility, but use `external`
  with `aws-load-balancer-nlb-target-type`.
- Since v2.5 the controller's webhook sets `spec.loadBalancerClass: service.k8s.aws/nlb` on new
  Services of type `LoadBalancer`. It does not run when an existing Service changes its type to
  `LoadBalancer`. Set the class yourself in that case.

Clean up while the controller is still running, so it can delete the ALB, the NLB and the target
groups:

```bash
kubectl delete namespace lbc-demo
kubectl wait --for=delete namespace/lbc-demo --timeout=300s
```

If you uninstall the controller or delete its role first, the finalizers on the Ingress, the
Service and the TargetGroupBindings cannot run. The namespace hangs in `Terminating` and the load
balancers stay in the account and keep costing money.

### EKS Auto Mode: do not install the controller

Auto Mode runs its own load balancing controller. A Service of type `LoadBalancer` gets an NLB,
because `loadBalancerClass: eks.amazonaws.com/nlb` is the cluster default, and the EKS guide says no
extra controller is required. You also do not need `AmazonEKSLoadBalancerControllerRole`. Auto
Mode uses the cluster role with `AmazonEKSLoadBalancingPolicy` from Part A. Manifests written for
the self-managed controller need changes:

| Item | AWS Load Balancer Controller | EKS Auto Mode |
| --- | --- | --- |
| IngressClass `spec.controller` | `ingress.k8s.aws/alb` | `eks.amazonaws.com/alb` |
| IngressClassParams API | `elbv2.k8s.aws/v1beta1` | `eks.amazonaws.com/v1` |
| Service `loadBalancerClass` | `service.k8s.aws/nlb` | `eks.amazonaws.com/nlb` |
| IngressClass `alb` | Created by the Helm chart | You create the IngressClass and IngressClassParams |
| `alb.ingress.kubernetes.io/group.name` | Supported on the Ingress | Not supported; set `group.name` in IngressClassParams |
| `kubernetes.io/ingress.class` annotation | Deprecated | Not supported; use `spec.ingressClassName` |
| TargetGroupBinding API | `elbv2.k8s.aws/v1beta1` | `eks.amazonaws.com/v1`, `spec.targetType` required |
| IAM | `AmazonEKSLoadBalancerControllerRole` | Cluster role with `AmazonEKSLoadBalancingPolicy` |

Auto Mode also needs the subnet tags. Annotations on an IngressClass do nothing there; configure
the class through IngressClassParams.

## eksctl alternative

For a quick lab, eksctl creates the VPC, roles, node group, add-ons, access entries and the Pod
Identity associations from one file. The pod operator and S3 reader roles must already exist.
eksctl creates `AmazonEKSLoadBalancerControllerRole` from `AWSLoadBalancerControllerIAMPolicy`,
which you create first.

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

Then run the Helm install from Part C with the VPC ID that eksctl created. The controller
association leaves `createServiceAccount` at its default of `false`, so Helm creates the
ServiceAccount. Subnets in a VPC created by eksctl already carry the load balancer role tags.

The role eksctl creates from `roleName` and `permissionPolicyARNs` trusts `pods.eks.amazonaws.com`
but may omit the namespace and ServiceAccount conditions that `lbc.tf` adds. Inspect the trust
policy with `aws iam get-role`, or use the Terraform role if you need that guarantee.

eksctl gives the identity that creates the cluster admin access by default. For Auto Mode, replace
`addons` and `managedNodeGroups` with `autoModeConfig` and `enabled: true`, and drop the controller
association.

On an existing cluster, create only the controller association from the command line. The EKS
user guide asks for eksctl 0.215.0 or later for these commands:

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

With IRSA, eksctl creates the annotated ServiceAccount, so install the chart with
`serviceAccount.create=false` and `serviceAccount.name=aws-load-balancer-controller`.

The eksctl config schema also accepts `wellKnownPolicies` with `awsLoadBalancerController: true`
on both `podIdentityAssociations` and `iam.serviceAccounts`. That uses a policy embedded in eksctl,
which can lag the controller release. I attach the policy file from the release tag instead.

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
| Ingress or Service stays without an address; controller logs say no subnets were found | Missing role tags, subnets in fewer than two AZs, fewer than 8 free IPs, or tagged for another cluster | Add the Part C subnet tags, or list subnets with the subnets annotation |
| `failed calling webhook` with `aws-load-balancer-webhook-service` | Controller pods not ready yet, or the node security group blocks TCP 9443 from the control plane | Wait for `2/2` ready; allow TCP 9443 from the cluster security group |
| Controller logs show `AccessDenied` or no credentials | Association uses another namespace or ServiceAccount name, or the pods started before the association | Check `aws eks list-pod-identity-associations`; fix the name; `kubectl -n kube-system rollout restart deployment aws-load-balancer-controller` |
| `AccessDenied` on a new action after a controller upgrade | Policy still from the old release | Download `iam_policy.json` from the new tag and apply it |
| Annotation change ignored, or a Classic Load Balancer appears | NLB annotations edited after creation; an existing Service changed to `LoadBalancer`, so the webhook did not set the class; old `kubernetes.io/ingress.class` or `nlb-ip` manifests | Recreate the Service; set `spec.loadBalancerClass: service.k8s.aws/nlb`; use `spec.ingressClassName: alb` |
| Namespace stuck `Terminating`, load balancers left in the account | Controller or its role removed before the Ingress, Service or TargetGroupBindings | Reinstall the controller so the finalizers run; remove finalizers by hand only after deleting the AWS resources |
| Controller pods in `ImagePullBackOff` in a private ap-east-1 cluster | `public.ecr.aws` needs internet egress | Add a NAT gateway, or copy the image to a private ECR repository and set `image.repository` |
| Controller fails on WAF, WAFv2 or Shield calls in an isolated cluster | No endpoint for those services from private subnets | Set Helm values `enableShield=false`, `enableWaf=false` and `enableWafv2=false` |
| Controller cannot find its Region or VPC | IMDS not reachable from pods (IMDSv2 hop limit 1, Fargate) | Set `region` and `vpcId` in Helm, or raise the hop limit to 2 |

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
- [ ] `AWSLoadBalancerControllerIAMPolicy` comes from the same release tag as the chart and is refreshed on every upgrade.
- [ ] The Terraform `AmazonEKSLoadBalancerControllerRole` trusts only `pods.eks.amazonaws.com`, limited to `kube-system/aws-load-balancer-controller`. An eksctl-created role has been checked with `aws iam get-role`.
- [ ] Controller Pod Identity association exists before the controller pods start.
- [ ] Helm release pins the chart version and sets `clusterName`, `region` and `vpcId`.
- [ ] Public subnets tagged `kubernetes.io/role/elb`, private subnets tagged `kubernetes.io/role/internal-elb`.
- [ ] Only cluster admins can create pods in `kube-system`.
- [ ] Ingresses and Services of type `LoadBalancer` are deleted before the controller is uninstalled or the cluster is deleted.
- [ ] No self-managed controller on EKS Auto Mode clusters.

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
