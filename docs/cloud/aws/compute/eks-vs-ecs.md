---
sidebar_position: 1
description: How to choose between Amazon EKS and Amazon ECS, and what a real EKS-to-ECS re-platforming involves.
author: ShigureDD
tags:
  - AWS
  - EKS
  - ECS
  - Containers
keywords:
  - EKS vs ECS
  - Fargate
  - re-platform
  - Kubernetes
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# EKS vs ECS: Choosing a Container Platform

Both services run containers on AWS. The difference is how much platform you want to own.

## Quick comparison

| | Amazon EKS | Amazon ECS |
| --- | --- | --- |
| Orchestrator | Upstream Kubernetes | AWS-native scheduler |
| Control plane cost | Hourly fee per cluster (higher once a Kubernetes version enters extended support) | No control plane fee |
| Learning curve | Steep (Kubernetes objects, Helm, add-ons, upgrades) | Gentle (task definitions + services) |
| Portability | High: same manifests run on any Kubernetes | AWS only |
| Ecosystem | Huge (operators, Helm charts, service meshes) | Smaller, but tightly integrated with AWS |
| Upgrades | You upgrade Kubernetes versions and add-ons regularly ([EKS Auto Mode](https://docs.aws.amazon.com/eks/latest/userguide/automode.html) takes over nodes and core add-ons) | Managed by AWS |
| Compute | EC2 node groups, Karpenter, Fargate, EKS Auto Mode | EC2 capacity providers, Fargate, ECS Managed Instances |

## When I pick which

**Pick EKS when:**

- The team already knows Kubernetes and uses its ecosystem (Helm, operators, GitOps).
- You need portability across clouds or on-prem.
- You run many services that benefit from shared cluster tooling.

**Pick ECS when:**

- You run a few services and want the least operational overhead.
- The team is small and Kubernetes upgrades would take time away from feature work.
- You want tight integration with ALB, IAM task roles, CloudWatch and Fargate with little setup.

## Re-platforming EKS to ECS

I moved a promotion system from EKS to ECS to cut operating overhead. The steps:

1. **Inventory the Kubernetes objects.** Map each `Deployment`, `Service`, `Ingress`,
   `ConfigMap`, `Secret` and `HorizontalPodAutoscaler` to its ECS equivalent.

   | Kubernetes | ECS |
   | --- | --- |
   | Deployment / Pod spec | Service + task definition |
   | Service + Ingress | ALB target group + listener rules |
   | ConfigMap / Secret | Environment variables, SSM Parameter Store, Secrets Manager |
   | HPA | Service Auto Scaling (target tracking) |
   | ServiceAccount + IRSA / EKS Pod Identity | Task role |
   | Liveness / readiness probes | Container health check + ALB health check |

2. **Keep the same container image.** You shouldn't need to change the app, only its runtime config.
3. **Recreate probes carefully.** A readiness probe usually becomes the ALB target group health
   check. Tune the healthy/unhealthy thresholds and interval to match.
4. **Run both platforms in parallel.** Shift traffic gradually (weighted DNS or weighted target
   groups) and compare error rates and latency.
5. **Load test the new platform** before the cutover. See
   [k6 load testing on ECS](../devops/k6-load-testing-on-ecs.md).
6. **Decommission EKS** only after a full traffic cycle (including peak hours) with no regressions.

## Gotchas

- **Graceful shutdown still matters.** ECS sends `SIGTERM` and then waits `stopTimeout` before
  `SIGKILL`. Your app must stop accepting new work and drain in that window. See
  [Zero-Downtime Rolling Deploys](./zero-downtime-rolling-deploy.md).
- **Connection limits move with you.** More tasks means more database connections. Size pools per
  task, not per service.
- **Logging changes.** Replace cluster log agents with the `awslogs` driver or FireLens.

## References

- [Choosing an AWS container service](https://docs.aws.amazon.com/decision-guides/latest/decision-guides/choosing-aws-container-service.html)
- [What is Amazon Elastic Container Service?](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/Welcome.html)
- [Amazon ECS Managed Instances](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/ManagedInstances.html)
- [What is Amazon EKS?](https://docs.aws.amazon.com/eks/latest/userguide/what-is-eks.html)
- [Amazon EKS pricing](https://aws.amazon.com/eks/pricing/)
- [Amazon EKS Kubernetes versions and support lifecycle](https://docs.aws.amazon.com/eks/latest/userguide/kubernetes-versions.html)
- [Amazon EKS Auto Mode](https://docs.aws.amazon.com/eks/latest/userguide/automode.html)
- [EKS Pod Identity](https://docs.aws.amazon.com/eks/latest/userguide/pod-identities.html)
