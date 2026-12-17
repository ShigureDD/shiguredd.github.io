---
sidebar_position: 2
description: 從 AWS 內部的 ECS Fargate 執行 k6 負載測試，以每秒到達率模擬流量、設定門檻，並利用結果找出真正瓶頸。
author: ShigureDD
tags:
  - AWS
  - k6
  - ECS
  - Performance
keywords:
  - k6
  - load testing
  - stress test
  - ramping-arrival-rate
  - Fargate
  - p95 latency
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# ECS 上的 k6 負載測試

在大型促銷活動前，我於 ECS 上運行 k6 對系統進行壓力測試，成功找出真正瓶頸（連線處理而非 CPU）。修正後，乾淨吞吐量從 **每秒 700 提升至 2,500 位訪客**，**p95 延遲為 165 ms**。

## 為何在 ECS 上執行 k6（而非自己的手提電腦）

- 在系統達到極限前，你的手提電腦與辦公室網絡會先成為瓶頸。
- 在同一 Region 執行可保持真實且穩定的網絡延遲。
- Fargate Task 易於水平擴展：啟動 N 份相同測試即可產生 N 倍負載。
- 測試結束後無需清理伺服器。

## 1. 模擬訪客到達率，而非虛擬使用者數

針對「每秒 X 位訪客」的需求，應使用 **arrival-rate** 執行器。不論系統是否變慢，它都會以固定速率啟動新疊代，更貼近真實流量。

```js
// load-test.js
import http from 'k6/http';
import { check } from 'k6';

export const options = {
  scenarios: {
    campaign_peak: {
      executor: 'ramping-arrival-rate',
      startRate: 100,
      timeUnit: '1s',
      preAllocatedVUs: 500,
      maxVUs: 5000,
      stages: [
        { target: 1000, duration: '2m' },  // ramp up
        { target: 2500, duration: '5m' },  // peak
        { target: 0, duration: '1m' },     // ramp down
      ],
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],     // under 1% errors
    http_req_duration: ['p(95)<500'],   // p95 under 500 ms
  },
};

const BASE_URL = __ENV.BASE_URL;

export default function () {
  const res = http.get(`${BASE_URL}/api/campaign/status`);
  check(res, { 'status is 200': (r) => r.status === 200 });
  // 不需 sleep()：arrival-rate 執行器已自行控制疊代節奏
}
```

## 2. 打包並在 Fargate 執行

```dockerfile
FROM grafana/k6:latest
COPY load-test.js /scripts/load-test.js
ENTRYPOINT ["k6", "run", "/scripts/load-test.js"]
```

```bash
aws ecs run-task \
  --cluster load-test \
  --launch-type FARGATE \
  --count 5 \
  --task-definition k6-runner \
  --network-configuration "awsvpcConfiguration={subnets=[subnet-aaa,subnet-bbb],securityGroups=[sg-k6],assignPublicIp=DISABLED}" \
  --overrides '{"containerOverrides":[{"name":"k6","environment":[{"name":"BASE_URL","value":"https://uat.example.com"}]}]}'
```

使用 `--count 5` 時，記得在腳本中將目標速率除以 5（或透過環境變數傳入）。

## 3. 解讀測試結果

| 現象 | 可能原因 |
| --- | --- |
| 錯誤率飆升但 CPU 偏低 | 連線池或資料庫連線上限已滿 |
| p95 隨請求速率穩定上升 | 缺少快取、慢查詢、N+1 呼叫 |
| ALB 回傳 502/504 | 後端 Target 不足、健康檢查過慢或逾時過短 |
| k6 警告 `dropped_iterations` | 壓力產生器 VU 不足：提高 `maxVUs` 或增加 Task 數量 |

搭配 k6 輸出，同時觀察 CloudWatch（ALB `TargetResponseTime`、`HTTPCode_Target_5XX_Count`、ECS CPU/記憶體、資料庫連線數）。

## 實戰心得

- **測試完整路徑**：包含 CloudFront、WAF、ALB、應用程式與資料庫。WAF 速率限制規則可能會封鎖壓測節點，測試時需加入白名單或直接測試 Origin。
- **區分「乾淨」與「帶雜訊」的測試。** 只報告在正式環境可接受錯誤率下的吞吐量。
- **修正後重新執行相同腳本。** 只有在測試條件不變的前提下，前後比較才有意義。
- **保護佇列與入口閘道。** 面對搶購或突發流量，以虛擬等候室控制進入速率，比單純擴容更能有效保護後端。
- **遵守 AWS 測試規範**，僅針對 UAT 或專用環境進行壓測，切勿未經通報對共用正式環境施壓。

## 參考資料

- [k6 ramping-arrival-rate 執行器](https://grafana.com/docs/k6/latest/using-k6/scenarios/executors/ramping-arrival-rate/)
- [k6 Thresholds（門檻）](https://grafana.com/docs/k6/latest/using-k6/thresholds/)
- [k6 Dropped Iterations（被丟棄的迭代）](https://grafana.com/docs/k6/latest/using-k6/scenarios/concepts/dropped-iterations/)
- [AWS CLI 參考：aws ecs run-task](https://docs.aws.amazon.com/cli/latest/reference/ecs/run-task.html)
- [AWS 滲透測試政策](https://aws.amazon.com/security/penetration-testing/)
- [Amazon EC2 測試政策](https://aws.amazon.com/ec2/testing/)
