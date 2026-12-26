---
sidebar_position: 1
description: Production notes for running pods on Amazon EKS, covering probes, graceful shutdown, scheduling, VPC CNI networking, EKS Pod Identity, pod security and troubleshooting.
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

# Pods on Amazon EKS

This is the setup I use for stateless web APIs on Amazon EKS: every pod is owned by a Deployment,
has requests, probes and a graceful shutdown path behind an Application Load Balancer, spreads
across Availability Zones, and gets AWS permissions through EKS Pod Identity instead of node
credentials. The Azure version of this page is [Pods on Azure Kubernetes Service](/docs/cloud/azure/containers-aks/aks-pods).
If you are still choosing between EKS and ECS, start with [EKS vs ECS](/docs/cloud/aws/compute/eks-vs-ecs).

Checked against the official docs in December 2026.

| Item | Value (December 2026) |
| --- | --- |
| EKS Kubernetes versions in standard support | 1.37, 1.36, 1.35 |
| EKS Kubernetes versions in extended support | 1.34, 1.33, 1.32 |
| Support window | 14 months standard, then 12 months extended (extra per cluster hour charge) |
| Recommended pod credentials | EKS Pod Identity (IRSA where Pod Identity is not supported) |
| Default Region in these notes | ap-east-1 (Hong Kong, opt-in Region), DR in ap-southeast-1 (Singapore) |

## What it is and when to use it

A pod is the smallest unit Kubernetes schedules: one or more containers that share a network
namespace (one IP address) and volumes. On EKS, pods run on EC2 nodes (managed node groups,
self-managed nodes, Karpenter or EKS Auto Mode) or on AWS Fargate.

Use the patterns on this page when:

- You run long-lived services (HTTP APIs, workers, consumers) on EKS and want predictable rollouts.
- Pods need AWS APIs (S3, SQS, Secrets Manager, DynamoDB) with least-privilege credentials.
- You need pods to be reachable directly by VPC IP, for example ALB IP targets or security groups for pods.

When not to:

- A single container with no Kubernetes ecosystem needs is usually simpler on ECS or App Runner style services. See [EKS vs ECS](/docs/cloud/aws/compute/eks-vs-ecs).
- Do not create bare pods (a `Pod` object without a controller) for anything you care about: nothing recreates them when a node is drained or fails. Use a Deployment, StatefulSet, DaemonSet or Job.

## Architecture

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

With the Amazon VPC CNI, each pod gets a real VPC IP address, so the ALB (installed through the
AWS Load Balancer Controller, see [Helm on Amazon EKS](/docs/cloud/aws/containers-eks/helm-on-eks))
can target pods directly instead of going through node ports.

## Pod basics for production

### Deployment, not bare pods

A Deployment owns a ReplicaSet which owns the pods. It gives you rolling updates, rollback and
self-healing. Set `replicas` to at least 2 (3 for production behind an ALB in three AZs) and use
`maxUnavailable: 0` with a small `maxSurge` so capacity never drops during a rollout.

### Requests, limits and QoS

The scheduler places pods by **requests**, not by actual usage. Limits are enforced at runtime:
exceeding the memory limit gets the container OOMKilled, exceeding the CPU limit throttles it.

| QoS class | When Kubernetes assigns it | Eviction order under node pressure |
| --- | --- | --- |
| Guaranteed | Every container has CPU and memory requests equal to limits | Last |
| Burstable | At least one request or limit set, but not Guaranteed | Middle |
| BestEffort | No requests or limits at all | First |

What I do: always set CPU and memory requests, set a memory limit equal to (or slightly above) the
memory request, and usually leave the CPU limit unset to avoid throttling latency-sensitive APIs.
Namespaces get a `LimitRange` so a forgotten request does not create BestEffort pods.

### Probes

| Probe | Question it answers | Failure effect |
| --- | --- | --- |
| startupProbe | Has the app finished starting? | Other probes wait; container restarted if it never passes |
| readinessProbe | Can this pod take traffic now? | Removed from Service endpoints and ALB targets |
| livenessProbe | Is the process stuck beyond recovery? | Container restarted |

Keep liveness cheap and local (do not call the database from a liveness endpoint, or a database
blip restarts every pod at once). Use a startup probe for slow starts instead of a long
`initialDelaySeconds` on liveness.

### Graceful shutdown behind an ALB

When a pod is deleted, Kubernetes sends SIGTERM and removes it from endpoints at roughly the same
time, while the ALB still needs a few seconds to deregister the target. Without a delay, in-flight
and new requests hit a stopping process and return 502s. The fix:

1. Add a `preStop` hook that sleeps (for example 15 seconds) so the pod keeps serving while it is deregistered. The native `sleep` action avoids needing a shell in distroless images.
2. Set `terminationGracePeriodSeconds` larger than the preStop sleep plus your longest request (the Kubernetes default is 30 seconds).
3. Make the app handle SIGTERM: stop accepting new connections, finish in-flight work, exit.
4. Set the target group deregistration delay to a value that fits inside the grace period, and enable pod readiness gates in the AWS Load Balancer Controller so rollouts wait for targets to be healthy in the ALB.

## Scheduling and placement

| Option | What it is | When I use it |
| --- | --- | --- |
| Managed node groups | EC2 Auto Scaling groups managed by EKS | Steady baseline capacity, simple ops |
| Karpenter | Open source autoscaler that launches right-sized EC2 instances from NodePool rules | Mixed instance types, Spot, fast scale out |
| EKS Auto Mode | AWS runs Karpenter-based compute, networking, storage and load balancing for you | New clusters where I do not want to manage node add-ons |
| Fargate | One pod per isolated compute environment, no nodes to manage | Small, bursty or isolated workloads with no DaemonSets |

EKS Auto Mode notes from the docs: nodes use Bottlerocket-based AMIs with a read-only root file
system and SELinux, no SSH or SSM access, and a maximum node lifetime of 21 days (you can lower it);
node replacement respects PodDisruptionBudgets and NodePool disruption budgets. Do not edit the
built-in NodePools and NodeClasses; create your own. Auto Mode availability in ap-east-1 is not
verified here: check the console or the Regional services list before you plan on it.

Placement controls:

- **Taints and tolerations** keep general pods off special nodes (GPU, Spot, system). A toleration only allows a pod onto a tainted node; add node affinity or a nodeSelector to actually steer it there.
- **Topology spread constraints** on `topology.kubernetes.io/zone` keep replicas in different AZs, so losing one AZ does not take the service down.
- **PodDisruptionBudgets** limit how many replicas voluntary disruptions (node drains, Karpenter consolidation, Auto Mode node replacement, version upgrades) can take down at once. A PDB with `maxUnavailable: 0` blocks drains forever; do not do that.

## Pod networking

The Amazon VPC CNI assigns pods secondary IP addresses from the node's subnets. This is great for
direct routing and ALB IP targets, but it means **pods consume VPC IPs**.

- **Max pods per node** without prefix delegation depends on the instance type's ENI and IP limits: (number of ENIs x (IPv4 addresses per ENI minus 1)) + 2.
- **Managed node groups** without a custom AMI cap `maxPods` at 110 for instances with fewer than 30 vCPUs and 250 above that, overriding other settings. **EKS Auto Mode** caps every node at 110 pods (or the ENI limit if lower).
- **Prefix delegation** (Linux nodes only) assigns /28 prefixes (16 addresses) to ENI slots instead of single IPs, which raises pod density on Nitro instances up to those caps. In a node group with mixed instance types, the smallest max pods value applies to all nodes.
- Enable prefix delegation by rolling in **new** node groups, not by editing running nodes. After enabling it you cannot downgrade the VPC CNI below version 1.9.0.
- **IP planning**: give pod subnets room (I use large private subnets per AZ in a 10.0.0.0/16 VPC). Prefix delegation needs contiguous /28 blocks, so fragmented subnets can fail to allocate even when free IPs exist; subnet CIDR reservations help.
- **Security groups for pods** attach VPC security groups to individual pods through a SecurityGroupPolicy. They need Nitro-based instance families that support trunking (no `t` family), are not supported on Windows nodes, and EKS Auto Mode uses its own SecurityGroupPolicy API (`eks.amazonaws.com/v1`) that is not portable. Expect slightly slower pod start because a branch ENI is attached.

## AWS permissions for pods

Never let pods use the node IAM role for application permissions: every pod on the node would get
them. Give each workload its own service account and IAM role.

| | EKS Pod Identity (recommended) | IRSA |
| --- | --- | --- |
| How it works | Pod Identity Agent DaemonSet on each node exchanges the service account token for role credentials | Pods assume the role through the cluster's IAM OIDC provider |
| Trust policy | Service principal `pods.eks.amazonaws.com`, reusable across clusters without edits | Per cluster OIDC provider and `sub` condition, edit per cluster |
| Setup | EKS API association (cluster, namespace, service account, role) | OIDC provider plus service account annotation |
| Supported compute | Linux EC2 nodes only | Also Fargate and Windows nodes |
| Limits | 5,000 associations per cluster | IAM OIDC provider and trust policy size limits |

Pod Identity limitations from the docs: not supported on Fargate (Linux or Windows), Windows EC2
nodes, AWS Outposts, EKS Anywhere, or self-managed Kubernetes on EC2. The agent uses the host
network and listens on 169.254.170.23 and `[fd00:ec2::23]` (ports 80 and 2703); add those
addresses to `NO_PROXY` if pods use an HTTP proxy. Associations are eventually consistent, so allow
a few seconds after creating one. EKS Auto Mode clusters do not need the Pod Identity Agent
installed. The association can also chain to a target role (`target_role_arn` in Terraform) for
cross-account access.

## Fargate pods

Fargate runs each pod in its own isolated compute environment selected by a Fargate profile
(namespace and labels). Trade-offs: no DaemonSets, no privileged containers or host networking,
use ALB IP targets only, and use IRSA rather than Pod Identity. The pod execution role is used to
pull images from ECR. Fargate availability in ap-east-1 is not verified here.

## Pod security

- Label namespaces for **Pod Security Admission**: `pod-security.kubernetes.io/enforce: restricted` for application namespaces, `baseline` only where needed, `privileged` only for system namespaces.
- Set a `securityContext`: `runAsNonRoot: true`, `allowPrivilegeEscalation: false`, `readOnlyRootFilesystem: true` (mount an `emptyDir` for `/tmp`), drop all capabilities, and `seccompProfile: RuntimeDefault`.
- Set `automountServiceAccountToken: false` on pods that do not call the Kubernetes API (Pod Identity still works because it uses its own projected token).
- Pull images by immutable tag or digest from ECR with scanning enabled (see [Amazon ECR for images and Helm charts](/docs/cloud/aws/containers-eks/ecr-oci-registry)).
- Use NetworkPolicies (the VPC CNI supports them when enabled) to default-deny traffic between namespaces.

## Observability

- **Container Insights**: install the Amazon CloudWatch Observability EKS add-on to collect node, pod and container metrics and ship container logs (Fluent Bit) to CloudWatch Logs. Give the add-on its permissions through Pod Identity.
- Log to stdout and stderr in JSON; do not write log files inside a read-only container.
- Watch restart counts, OOMKilled events, throttled CPU and pending pods. `kubectl get events --sort-by=.lastTimestamp` is the first thing I run.

## Sample manifests

Illustrative Deployment, ServiceAccount, PodDisruptionBudget and HorizontalPodAutoscaler for a web
API in namespace `web`. The HPA needs metrics-server (available as an EKS community add-on).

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

## Step by step setup

### 1. Terraform: IAM role and Pod Identity association

Illustrative Terraform (hashicorp/aws `>= 6.24, < 7.0`). It installs the Pod Identity Agent add-on
(skip it on EKS Auto Mode), creates a role trusted by `pods.eks.amazonaws.com`, and associates it
with the `web/web-api` service account.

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

### 2. CLI equivalent and checks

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

#### Console steps {#console-pod-identity}

The console covers the AWS side of step 1. If Terraform already manages these resources, console
changes show up as drift and the next `terraform apply` reverts them, so use one tool.

**Pod Identity Agent add-on** (skip on EKS Auto Mode)

1. Open the Amazon EKS console and choose the Region `ap-east-1` in the navigation bar.
2. In the left navigation pane, choose **Clusters**, then choose `contoso-prod`.
3. Choose **Add-ons**, then choose **Get more add-ons**.
4. Select the box in the top right of the EKS Pod Identity Agent add-on, then choose **Next**.
5. On the **Configure selected add-ons settings** page, for **Version**, choose the version marked **latest**. Choose **Next**.
6. On the **Review and add** page, choose **Create**.
7. Check that the agent is listed under **Add-ons** for `contoso-prod`.

**IAM role and inline policy**

1. Open the IAM console at https://console.aws.amazon.com/iam/. IAM is global, so there is no Region to choose.
2. In the navigation pane, choose **Roles**, then choose **Create role**.
3. Choose the **Custom trust policy** role type and paste the Pod Identity trust policy.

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

4. Choose **Next**. Skip the permissions step and choose **Next** again.
5. For **Role name**, enter `contoso-prod-web-api`, then choose **Create role**.
6. Open the new role. On the **Permissions** tab, choose **Add permissions**, then choose **Create inline policy**.
7. Choose the **JSON** option and paste the policy.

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

8. Choose **Next**, enter `s3-read` as the policy name and create the policy. The labels on this last page are not verified against the current console.

**Pod Identity association**

1. In the Amazon EKS console, choose **Clusters**, then choose `contoso-prod`.
2. In the left navigation pane, choose **Access**, then choose the **Pod Identity** tab.
3. In **Pod Identity associations**, choose **Create**.
4. For **IAM role**, choose `contoso-prod-web-api`. The list only shows roles that trust `pods.eks.amazonaws.com`.
5. For **Kubernetes namespace**, enter `web`. For **Kubernetes service account**, enter `web-api`. Neither has to exist yet.
6. Leave **Disable session tags** cleared and choose **Create**.
7. Check that the association appears in **Pod Identity associations**. It creates no Kubernetes object, so `kubectl` shows nothing new.

### 3. Namespace, manifests and rollout

```bash
# illustrative
kubectl create namespace web
kubectl label namespace web pod-security.kubernetes.io/enforce=restricted
kubectl apply -f web-api.yaml
kubectl -n web rollout status deployment/web-api
# Pods created before the association need a restart to receive credentials
kubectl -n web rollout restart deployment/web-api
kubectl -n web exec deploy/web-api -- env | grep AWS_CONTAINER
```

In practice I ship the manifests above as a Helm chart (see [Helm on Amazon EKS](/docs/cloud/aws/containers-eks/helm-on-eks)).

The console cannot do step 3. The cluster **Resources** page only views objects such as
**Deployments**, so the namespace, manifests and rollout restart need `kubectl` or Helm.

## Limits

| Limit | Value | Notes |
| --- | --- | --- |
| Pod Identity associations per cluster | 5,000 | From the EKS Pod Identity docs |
| Pod Identity roles per service account | 1 | Same account; use a target role for cross-account |
| Max pods per node (no prefix delegation) | ENIs x (IPs per ENI minus 1) + 2 | Varies by instance type |
| Max pods cap, managed node groups (no custom AMI) | 110 below 30 vCPUs, 250 above | Overrides other maxPods settings |
| Max pods cap, EKS Auto Mode | 110 | Or the ENI limit if lower |
| Prefix size with prefix delegation | /28 (16 IPv4 addresses) | Linux nodes only |
| EKS Auto Mode max node lifetime | 21 days | Can be reduced |
| Default `terminationGracePeriodSeconds` | 30 seconds | Kubernetes default |
| Kubernetes version support | 14 months standard plus 12 months extended | Clusters are upgraded automatically at the end of extended support |

## Cost notes

- The EKS control plane is billed per cluster hour, and the rate is higher for versions in extended support. Staying on a standard support version is a cost control, not just hygiene. See [Amazon EKS pricing](https://aws.amazon.com/eks/pricing/).
- EKS Auto Mode adds a management charge on top of the EC2 instances it launches; Fargate bills per vCPU and memory requested by each pod. Right-size requests: on Fargate and Karpenter they directly drive cost.
- Cross-AZ traffic between pods and NAT gateway data processing show up quickly in large clusters. VPC endpoints for ECR and S3 reduce NAT traffic for image pulls.
- Container Insights and CloudWatch Logs ingestion are billed separately; set log retention.
- I do not quote prices here because they change by Region; check the pricing pages for ap-east-1 and ap-southeast-1.

## Security best practices

- One service account and one IAM role per workload, granted through Pod Identity; no application permissions on the node role.
- Enforce the `restricted` Pod Security Standard on application namespaces.
- Run as non-root with a read-only root file system and all capabilities dropped.
- Restrict IMDS access from pods (IMDSv2 with a hop limit of 1 on nodes) so pods cannot borrow the node role.
- Default-deny NetworkPolicies, then allow only the flows you need.
- Pin images by tag immutability or digest and scan them in ECR.
- Keep the cluster on a Kubernetes version in standard support.

## Troubleshooting

| Symptom | Likely cause | What to check |
| --- | --- | --- |
| `ImagePullBackOff` / `ErrImagePull` | Wrong tag, node role missing ECR read permissions, image in another Region, private cluster without ECR and S3 endpoints | `kubectl describe pod`; node role has `AmazonEC2ContainerRegistryReadOnly` (or equivalent); see the ECR page |
| `401` / `403` from ECR in pod events | Node role or repository policy denies `ecr:BatchGetImage` / `ecr:GetDownloadUrlForLayer`, cross-account pull without a repository policy | Repository policy and node role; Pod Identity is not used for kubelet image pulls |
| `CrashLoopBackOff` | App exits on start, missing config or secret, liveness probe too aggressive | `kubectl logs --previous`; probe settings; startup probe |
| `OOMKilled` | Memory limit too low or leak | `kubectl describe pod` last state; raise the limit or fix the leak |
| `Pending` with `Insufficient cpu` / `memory` | Requests do not fit any node and the autoscaler cannot add one | Requests vs node sizes; Karpenter NodePool limits; node group max size |
| `Pending` with taint or affinity messages | Missing toleration or unsatisfiable affinity / topology spread | Pod events; consider `ScheduleAnyway` for spread |
| Pod stuck `ContainerCreating`, `failed to assign an IP address` | Subnet IP exhaustion or no contiguous /28 for prefix delegation | Free IPs per subnet; `aws-node` logs; add subnets or CIDR reservations |
| 502s from the ALB during deploys | No preStop delay, grace period too short, no readiness gates | Graceful shutdown section above |
| AWS SDK `Unable to locate credentials` | No association for that namespace and service account, agent not running, pod created before the association | `aws eks list-pod-identity-associations`; agent DaemonSet; restart pods |
| `UPGRADE FAILED: another operation is in progress` | Previous Helm release operation interrupted | See troubleshooting on [Helm on Amazon EKS](/docs/cloud/aws/containers-eks/helm-on-eks) |

## Common pitfalls

| Pitfall | Why it hurts | Fix |
| --- | --- | --- |
| Bare pods or `replicas: 1` | Node drain or failure means downtime | Deployment with 3 replicas, PDB, spread across AZs |
| No requests | Pods become BestEffort, get evicted first, and the scheduler overpacks nodes | Requests on every container plus a LimitRange |
| Liveness probe hits the database | A database blip restarts every pod | Local liveness, dependency checks only in readiness |
| PDB with `maxUnavailable: 0` | Node drains and upgrades hang | Allow at least one disruption |
| Using the node role for app permissions | Every pod on the node gets them | Pod Identity per workload |
| Small pod subnets | IP exhaustion stops scaling | Plan for pod IPs, prefix delegation, CIDR reservations |
| Expecting Pod Identity on Fargate | It is not supported there | Use IRSA for Fargate pods |
| Editing EKS Auto Mode built-in NodePools | Changes can be overwritten | Create your own NodePool |

## Production checklist

- [ ] Every workload is a Deployment (or StatefulSet / Job) with at least 3 replicas across AZs.
- [ ] CPU and memory requests on every container; memory limits set; LimitRange per namespace.
- [ ] Startup, readiness and liveness probes tuned; liveness does not depend on downstreams.
- [ ] preStop delay, `terminationGracePeriodSeconds` and ALB deregistration delay aligned; readiness gates on.
- [ ] PodDisruptionBudget per service that allows at least one disruption.
- [ ] Topology spread on `topology.kubernetes.io/zone`.
- [ ] Pod subnets sized for growth; prefix delegation decision made before go-live.
- [ ] EKS Pod Identity association per workload; node role only has node permissions.
- [ ] `restricted` Pod Security Standard enforced; non-root, read-only root file system.
- [ ] Container Insights (or equivalent) and log retention configured.
- [ ] Cluster on a Kubernetes version in standard support, upgrade plan scheduled.
- [ ] Feature availability (Auto Mode, Fargate) confirmed in ap-east-1 and ap-southeast-1.

## References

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
