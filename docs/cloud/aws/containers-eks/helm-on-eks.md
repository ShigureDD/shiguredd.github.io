---
sidebar_position: 2
description: How I package and deploy services to Amazon EKS with Helm 4, including chart layout, values per environment, safe upgrades, the AWS Load Balancer Controller, Terraform helm_release and GitHub Actions OIDC.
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

# Helm on Amazon EKS

This is the setup I use to ship services to Amazon EKS: one Helm chart per service, one values
file per environment, `helm upgrade --install` with automatic rollback from CI, platform
components installed either as EKS add-ons or as Helm releases managed by Terraform, and no
secrets in values files. The Azure version of this page is [Helm on Azure Kubernetes Service](/docs/cloud/azure/containers-aks/helm-on-aks).
Pod-level settings that the chart renders are explained in [Pods on Amazon EKS](/docs/cloud/aws/containers-eks/eks-pods),
and storing charts in ECR is covered in [Amazon ECR for images and Helm charts](/docs/cloud/aws/containers-eks/ecr-oci-registry).

Checked against the official docs in December 2026.

| Item | Value (December 2026) |
| --- | --- |
| Current Helm major version | Helm 4 (v4.0.0 released November 12, 2025; v4.3.3 is the latest patch I checked) |
| Helm 3 status | v3.22.x; final feature release was 3.22.0 (September 2026), security fixes through February 2027 |
| Kubernetes compatibility | Each Helm release supports the Kubernetes version it was built against and the three before it |
| Terraform providers | hashicorp/helm 3.x (v3.3.0), hashicorp/kubernetes 3.x (v3.6.0), hashicorp/aws `>= 6.24, < 7.0` |
| AWS Load Balancer Controller | v3.6.3 in the EKS docs (chart version matches the controller version) |

## What it is and when to use it

Helm is the package manager for Kubernetes. A **chart** is a versioned package of templates plus
default **values**; installing a chart creates a **release** (a name in a namespace); every install,
upgrade or rollback creates a new **revision**, stored by default as a Secret in the release
namespace (`sh.helm.release.v1.NAME.vN`).

Use Helm on EKS when:

- You deploy the same service to several environments with different settings.
- You install third-party components (AWS Load Balancer Controller, Karpenter, External Secrets Operator) that publish charts.
- You want release history and one-command rollback.

When not to:

- For core components that exist as **EKS add-ons** (VPC CNI, CoreDNS, kube-proxy, EBS CSI driver), use the add-on, not the upstream chart.
- If the team already runs GitOps, let Argo CD or Flux render the chart instead of running `helm upgrade` from CI.
- For one or two static manifests, plain YAML with Kustomize can be simpler.

## Architecture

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

## Helm concepts

| Term | Meaning | Where it lives |
| --- | --- | --- |
| Chart | Templates, default values and metadata (`Chart.yaml`) | Git, a chart repository or an OCI registry such as ECR |
| Values | Configuration merged in order: chart defaults, then each `-f` file, then `--set` | `values.yaml`, `values-prod.yaml` |
| Release | One installed instance of a chart | Kubernetes namespace |
| Revision | A numbered snapshot of a release after each operation | Secret in the release namespace |
| Hook | A resource run at a lifecycle point (pre-upgrade migration Job, for example) | Chart templates with hook annotations |

## Helm 3 vs Helm 4

| Area | Helm 3 | Helm 4 |
| --- | --- | --- |
| Apply method | Client-side three-way merge | Server-side apply by default for **new** releases; releases created by Helm 3 keep client-side apply until you pass `--server-side` |
| Readiness wait | Legacy wait logic | kstatus-based watcher (`--wait` defaults to the `watcher` strategy; `hookOnly` and `legacy` also exist) |
| Roll back on failure | `--atomic` | `--rollback-on-failure` (renamed) |
| Force updates | `--force` | `--force-replace` (renamed); `--force-conflicts` for server-side apply conflicts |
| Plugins | Executable plugins | Plugin types (CLI, getter, post-renderer), optional Wasm runtime, provenance verification by default; post-renderers must be plugins |
| OCI | Supported | `helm registry login` takes a host name only (no URL path); install by digest (`chart@sha256:...`) |
| Charts | apiVersion v2 | apiVersion v2 still works; chart API v3 is being introduced |
| Support | Security fixes through February 2027 | Current |

My advice: use Helm 4 for new work, pin the exact Helm version in CI, and test existing charts
with `helm template` and a dry run before you switch a pipeline from Helm 3.

## A minimal chart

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

`Chart.yaml` (illustrative):

```yaml
apiVersion: v2
name: web-api
description: Contoso web API
type: application
version: 0.3.0        # chart version, bump on every chart change
appVersion: "1.4.2"   # application image version
```

`values.yaml` (illustrative defaults):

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

`templates/_helpers.tpl` and `templates/deployment.yaml` (illustrative, trimmed):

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

The full pod spec (probes, preStop, securityContext, topology spread) is the one from
[Pods on Amazon EKS](/docs/cloud/aws/containers-eks/eks-pods), templated the same way.

## Values per environment

`values-dev.yaml`:

```yaml
replicaCount: 1
ingress:
  enabled: true
  host: api.dev.example.com
podDisruptionBudget:
  maxUnavailable: 1
```

`values-prod.yaml`:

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

Rules I follow: defaults in `values.yaml` are safe for any environment, environment files contain
only differences, production always pins an image tag, and nothing secret goes into any values
file (see Secrets below).

## Upgrade, rollback and history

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

- `--rollback-on-failure` rolls back to the last successful release when the upgrade fails and sets `--wait` to the watcher strategy. On Helm 3 the same flag is `--atomic`.
- `--timeout` must cover your slowest rollout: with a 15 second preStop and 3 replicas rolling one at a time, the default 5 minutes can be tight.
- `--history-max` keeps the number of release Secrets bounded (default 10).
- **helm-diff**: on Helm 3 install it with `helm plugin install https://github.com/databus23/helm-diff`. Helm 4 verifies plugin provenance by default, so follow the Helm 4 instructions in the plugin README (install from the signed release tarball).

## Load balancer controller

The AWS Load Balancer Controller turns Kubernetes Ingress (ALB) and Service type LoadBalancer
(NLB) into AWS load balancers. It is installed with Helm, not as an EKS add-on. EKS Auto Mode has
load balancing built in, so skip this section on Auto Mode clusters.

1. Create the IAM policy from the controller's `iam_policy.json` for the version you install.
2. Give the controller's service account that policy through Pod Identity (or IRSA on Fargate).
3. Install the chart with a pinned version.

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

If pods cannot reach IMDS (hop limit 1, Fargate, hybrid nodes), also pass `--set region=ap-east-1`
and `--set vpcId=...`. The upstream project has newer releases than the version the EKS docs pin
(v3.8.0 at the time of writing); read the release notes and use the matching `iam_policy.json`
before you move. `helm upgrade` does **not** update the controller's CRDs: apply the chart's
`crds.yaml` (and `gateway-crds.yaml` if you use the Gateway API) before upgrading.

### Console steps {#console-lbc-iam}

The console covers steps 1 and 2. It cannot install a Helm chart, so step 3 stays in Helm or
Terraform. If Terraform manages these resources, as in the setup below, console changes show up as
drift and the next `terraform apply` reverts them, so use one tool.

**IAM policy**

1. Download `iam_policy.json` for the controller version you install, as in the first command above.
2. Open the IAM console at https://console.aws.amazon.com/iam/. IAM is global, so there is no Region to choose.
3. In the navigation pane, choose **Policies**, then choose **Create policy**.
4. In the **Policy editor** section, choose the **JSON** option and paste the content of `iam_policy.json`.
5. The console shows warnings for the **ELB** service but not for **ELB v2**. You can ignore the **ELB** warnings. Resolve any other warnings and choose **Next**.
6. On the **Review and create** page, for **Policy Name**, enter `AWSLoadBalancerControllerIAMPolicy`. Choose **Create policy**.

**IAM role**

1. In the IAM console, choose **Roles**, then choose **Create role**.
2. Choose the **Custom trust policy** role type and paste the Pod Identity trust policy.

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

3. Choose **Next**. Skip the permissions step and choose **Next** again.
4. For **Role name**, enter `AmazonEKSLoadBalancerControllerRole`, then choose **Create role**.
5. In the navigation pane, choose **Policies** and select the radio button next to `AWSLoadBalancerControllerIAMPolicy`.
6. Choose **Actions**, then choose **Attach**. Select `AmazonEKSLoadBalancerControllerRole` and choose **Attach policy**.

**Pod Identity association**

1. Open the Amazon EKS console and choose the Region `ap-east-1` in the navigation bar.
2. Choose **Clusters**, then choose `contoso-prod`.
3. In the left navigation pane, choose **Access**, then choose the **Pod Identity** tab.
4. In **Pod Identity associations**, choose **Create**.
5. For **IAM role**, choose `AmazonEKSLoadBalancerControllerRole`. For **Kubernetes namespace**, enter `kube-system`. For **Kubernetes service account**, enter `aws-load-balancer-controller`.
6. Leave **Disable session tags** cleared and choose **Create**.
7. Check that the association appears in **Pod Identity associations**.

Unlike `eksctl` with `--create-service-account`, the console creates no Kubernetes service account.
Install the chart with `--set serviceAccount.create=true` so the chart creates it, as the Terraform
`helm_release` below does.

## EKS add-ons vs Helm charts

| Component | How I install it | Why |
| --- | --- | --- |
| Amazon VPC CNI, CoreDNS, kube-proxy | EKS add-on | AWS validates versions per Kubernetes version and upgrades them with the cluster |
| Amazon EBS CSI driver, EFS CSI driver | EKS add-on | Same, plus Pod Identity support in the add-on API |
| EKS Pod Identity Agent | EKS add-on (not needed on Auto Mode) | Only distributed as an add-on |
| CloudWatch Observability agent | EKS add-on | AWS supported |
| metrics-server | EKS community add-on or Helm | Community add-ons are compatibility checked by AWS, but AWS supports only lifecycle operations |
| AWS Load Balancer Controller | Helm (Terraform `helm_release`) | Not an EKS add-on |
| Karpenter | Helm (OCI chart) | Not an EKS add-on; not needed on Auto Mode |
| External Secrets Operator | Helm | Not an EKS add-on |

Never manage the same component both ways (for example CoreDNS as an add-on and as a Helm
release): they fight over the same objects.

## Step by step setup

### 1. Terraform: helm_release with the helm provider v3

The hashicorp/helm provider v3 changed nested blocks to attributes: `kubernetes = { ... }`,
`exec = { ... }` and `set = [ { ... } ]` instead of `kubernetes { }` and repeated `set { }` blocks.
Illustrative configuration:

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

I keep platform releases (controllers, operators) in Terraform and application releases in CI or
GitOps, so a `terraform apply` never rolls back an app deploy.

### 2. GitHub Actions with OIDC to AWS

1. Create an IAM OIDC identity provider for `token.actions.githubusercontent.com` with audience `sts.amazonaws.com`.
2. Create a deploy role whose trust policy limits `token.actions.githubusercontent.com:sub` to your repository and environment, for example `repo:contoso/web-api:environment:prod`.
3. Grant the role cluster access with an **EKS access entry** and a namespace-scoped access policy (for example `AmazonEKSEditPolicy` on namespace `web`), not cluster admin.

```bash
# illustrative
aws eks create-access-entry --cluster-name contoso-prod \
  --principal-arn arn:aws:iam::111122223333:role/github-deploy-web-api --region ap-east-1
aws eks associate-access-policy --cluster-name contoso-prod \
  --principal-arn arn:aws:iam::111122223333:role/github-deploy-web-api \
  --policy-arn arn:aws:eks::aws:cluster-access-policy/AmazonEKSEditPolicy \
  --access-scope type=namespace,namespaces=web --region ap-east-1
```

Workflow (illustrative):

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

**GitOps alternative**: with Argo CD, CI only builds and pushes the image and chart, then updates
the image tag in a Git repository; Argo CD renders the chart and syncs the cluster. Argo CD uses
Helm only to template, so Helm release history (`helm history`) is not used in that model.

#### Console steps {#console-github-oidc}

The console covers steps 1 to 3. The workflow itself stays in GitHub. If Terraform manages the
provider, role or access entry, console changes show up as drift, so use one tool.

**OIDC identity provider**

1. Open the IAM console at https://console.aws.amazon.com/iam/. IAM is global, so there is no Region to choose.
2. In the navigation pane, choose **Identity providers**, then choose **Add provider**.
3. For **Configure provider**, choose **OpenID Connect**.
4. For **Provider URL**, enter `https://token.actions.githubusercontent.com`. For **Audience**, enter `sts.amazonaws.com`.
5. Choose **Add provider**.

**Deploy role**

The **Web identity** role wizard asks for **GitHub organization**, **GitHub repository** and
**GitHub branch**, and builds a branch-based condition. This page limits the role to the `prod`
environment instead, so use a custom trust policy.

1. In the IAM console, choose **Roles**, then choose **Create role**.
2. Choose the **Custom trust policy** role type and paste the trust policy.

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

3. Choose **Next**. Skip the permissions step and choose **Next** again.
4. For **Role name**, enter `github-deploy-web-api`, then choose **Create role**.
5. The workflow runs `aws eks update-kubeconfig`, which calls `eks:DescribeCluster`. Attach a managed policy that allows it with **Policies**, **Actions** and **Attach**, as in the load balancer controller steps.

**EKS access entry**

1. Open the Amazon EKS console and choose the Region `ap-east-1` in the navigation bar.
2. Choose **Clusters**, then choose `contoso-prod`.
3. In the left navigation pane, choose **Access**, then choose the **Access entries** tab.
4. Choose **Create access entry**.
5. For **IAM principal**, select `arn:aws:iam::111122223333:role/github-deploy-web-api`. Keep the default **Type**, **Standard**. Leave **Username** and **Groups** empty and choose **Next**.
6. On the **Add access policy** page, for **Policy name**, choose `AmazonEKSEditPolicy`.
7. Choose **Kubernetes namespace**, enter `web` for **Namespace** and choose **Next**.
8. Review the configuration and choose **Create**.
9. Check that the role is listed on the **Access entries** tab. Open the entry and confirm `AmazonEKSEditPolicy` with the `web` namespace scope.

## Secrets

Do not put secrets in values files or `--set` arguments: they end up in the release Secret, in CI
logs and in Git history. Two patterns that work well on EKS:

- **External Secrets Operator** (installed with Helm) syncs AWS Secrets Manager or SSM Parameter Store entries into Kubernetes Secrets. Give the operator's service account read access through Pod Identity.
- **Secrets Store CSI Driver with the AWS provider (ASCP)** mounts secrets as files at pod start, without creating a Kubernetes Secret unless you ask it to. The AWS provider is available as an EKS add-on.

Illustrative External Secrets resources:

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

The chart then references `web-api-secrets` with `envFrom` or `secretKeyRef`, and contains no
secret values itself.

## Limits

| Limit | Value | Notes |
| --- | --- | --- |
| Kubernetes versions per Helm release | Built-against version and the three before it (n-3) | Helm version skew policy |
| Default revisions kept by `helm upgrade` | 10 (`--history-max`) | 0 means no limit |
| Default `--timeout` | 5 minutes | Per Kubernetes operation |
| Helm 3 security fixes | Through February 2027 | Plan the Helm 4 move |
| Release Secret size | Bounded by the Kubernetes Secret size limit (1 MiB) | Very large charts can hit it |
| CRDs in a chart's `crds/` folder | Installed on first install only, never upgraded or deleted by Helm | Upgrade CRDs separately |

## Cost notes

Helm itself is free. The costs come from what the charts create: ALBs and NLBs created by the
load balancer controller (each Ingress group or LoadBalancer Service is a billed load balancer),
EBS volumes from PersistentVolumeClaims, and the nodes the pods need. Group Ingresses onto one ALB
with `alb.ingress.kubernetes.io/group.name` where it makes sense, and delete preview releases.
See [Elastic Load Balancing pricing](https://aws.amazon.com/elasticloadbalancing/pricing/) and
[Amazon EKS pricing](https://aws.amazon.com/eks/pricing/).

## Security best practices

- Pin chart versions (`--version`) and Helm itself in CI; install charts from your own ECR repository, by digest where possible.
- Deploy with a CI role scoped by EKS access entries to the target namespaces, assumed through GitHub OIDC; no long-lived AWS keys.
- Keep secrets out of values; use External Secrets Operator or the Secrets Store CSI Driver.
- Review rendered manifests (`helm template`, `helm diff`) in pull requests.
- Give controllers installed by Helm their own Pod Identity roles with the vendor's least-privilege policy.
- Charts do not update themselves: track security releases of third-party charts such as the load balancer controller.

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `UPGRADE FAILED: another operation (install/upgrade/rollback) is in progress` | A previous operation was killed (CI timeout, cancelled job) and left the release in `pending-upgrade` or `pending-install` | Make sure no other job is running, then `helm history`; `helm rollback RELEASE LAST_GOOD_REVISION`; as a last resort delete the stuck `sh.helm.release.v1.RELEASE.vN` Secret |
| Upgrade times out, then rolls back | Pods never ready: `ImagePullBackOff`, `CrashLoopBackOff` or `Pending` | `kubectl get pods`, `kubectl describe pod`; see the troubleshooting table on [Pods on Amazon EKS](/docs/cloud/aws/containers-eks/eks-pods) |
| `401` or `403` pulling an OCI chart from ECR | Expired token (12 hours), wrong Region, or missing `ecr:BatchGetImage` | Run `helm registry login` again; see [Amazon ECR for images and Helm charts](/docs/cloud/aws/containers-eks/ecr-oci-registry) |
| `rendered manifests contain a resource that already exists` | Object was created by kubectl or another release | Adopt it with `--take-ownership`, or delete and let Helm recreate it |
| Server-side apply conflict after moving to Helm 4 | Another field manager (kubectl, a controller) owns the field | Fix the owner; `--force-conflicts` only when you are sure |
| New CRD fields ignored after upgrade | Helm does not upgrade CRDs | `kubectl apply` the new CRDs first |
| `Error: Kubernetes cluster unreachable` in CI | kubeconfig not created, or the role has no access entry | `aws eks update-kubeconfig`; check the access entry and policy scope |

## Common pitfalls

| Pitfall | Why it hurts | Fix |
| --- | --- | --- |
| Secrets in values files | Stored in release Secrets and Git | External Secrets Operator or Secrets Store CSI |
| Unpinned chart versions | A dependency upgrade lands without review | `--version` everywhere, Renovate or Dependabot for bumps |
| Same component as add-on and Helm release | Objects flip between owners | Pick one per component |
| CI job cancelled mid-upgrade | Release stuck in a pending state | Concurrency limits in CI, `--rollback-on-failure`, long enough `--timeout` |
| Using `--atomic` in Helm 4 scripts | Renamed flag; scripts drift from the docs | Use `--rollback-on-failure` |
| Expecting `helm upgrade` to update CRDs | Controllers break on missing fields | Apply CRDs separately |
| Cluster admin for the CI role | One leaked workflow can change everything | Namespace-scoped access policy |

## Production checklist

- [ ] Helm version pinned in CI (Helm 4 for new pipelines; Helm 3 migrations planned before February 2027).
- [ ] One chart per service, versioned and pushed to ECR; chart and image versions pinned per environment.
- [ ] `helm lint`, `helm template` and `helm diff` run in pull requests.
- [ ] Deploys use `helm upgrade --install --rollback-on-failure --wait` with a realistic `--timeout`.
- [ ] CI uses GitHub OIDC, a deploy role and a namespace-scoped EKS access entry.
- [ ] Core components installed as EKS add-ons; controllers as Terraform `helm_release` with pinned versions.
- [ ] Load balancer controller CRDs upgraded before the chart.
- [ ] No secrets in values; External Secrets Operator or Secrets Store CSI in place.
- [ ] Runbook for stuck releases and rollback tested.

## References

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
