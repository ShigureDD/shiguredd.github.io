---
sidebar_position: 1
description: 2026 年如何以 nginx 作為反向代理，涵蓋 proxy_pass、標頭、負載平衡、WebSockets、TLS、HTTP/3、快取、速率限制、Docker 與除錯，以及 nginx 1.30 的變更。
author: ShigureDD
tags:
  - nginx
  - Reverse Proxy
  - DevOps
keywords:
  - nginx reverse proxy
  - proxy_pass
  - nginx load balancing
  - nginx websocket
  - nginx tls
  - nginx http3
  - nginx acme
  - ingress-nginx retirement
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# 使用 nginx 作為反向代理

**反向代理（reverse proxy）** 位於應用程式前方，率先接收每一個客戶端請求。
它決定由哪個後端處理請求，將請求轉發過去，再把回應送回客戶端。客戶端
始終只與代理溝通。

正向代理（forward proxy）則相反：它位於客戶端前方（例如公司的代理伺服器），
代表客戶端向互聯網發出請求。

我幾乎在每個自行託管的應用程式前都放一個 nginx，因為一個小小的設定檔就能帶來：

- **單一入口**：多個應用程式共用，按網域名稱或路徑路由。
- **TLS 終止（TLS termination）**：應用程式在私有網絡內只需使用純 HTTP。
- **負載平衡**：在多個應用程式實例之間分流，並按健康狀態進行故障轉移。
- **快取、壓縮與速率限制**：無需改動應用程式程式碼。
- **隱藏後端**：應用程式的連接埠永遠不會暴露在互聯網上。

## 2026 年 12 月的版本

nginx 在 [nginx.org](https://nginx.org/en/download.html) 提供兩個分支：

| 分支 | 系列 | 說明 |
| --- | --- | --- |
| Mainline | 1.31.x | 新功能與修正最先推出。nginx 建議大多數使用者採用。 |
| Stable | 1.30.x | 於 2026 年從 1.29 mainline 分出。只會向後移植重大修正。 |

兩個分支在 2026 年 12 月都推出了安全性更新，因此在照抄任何網誌（包括本文）上的版本號之前，
請先查看下載頁面並升級。Linux 發行版的套件通常較為落後。我會從官方 nginx.org 套件庫安裝，
或使用官方 `nginx` Docker 映像。

### 1.29 mainline 系列的變更（現已納入 1.30 stable）

以下是對反向代理影響最大的變更：

- **預設以 HTTP/1.1 及 keepalive 連接上游。** `proxy_http_version` 現在預設為 `1.1`，
  而且上游連線會保持存活。舊版本預設使用 HTTP/1.0，每個請求都開一條新的 TCP
  連線。如果舊式後端因此出問題，請設定 `proxy_http_version 1.0;`。
- **以 HTTP/2 連接上游。** `proxy_http_version 2;` 讓 nginx 以 HTTP/2 與後端溝通
  （於 1.29.4 加入）。gRPC 仍然使用獨立的 `grpc_pass`。
- **開源版支援 Sticky session。** `sticky` 指令（`cookie`、`route`、`learn`）過去
  只限 NGINX Plus 使用，現已納入開源版的 upstream 模組（於 1.29.6 加入）。在多個
  nginx 實例組成的叢集之間同步狀態，仍然是 Plus 的功能。
- **原生 ACME。** `ngx_http_acme_module`（於 2025 年以獨立動態模組形式發佈）
  可在 nginx 內直接取得及續期 Let's Encrypt 憑證，無需 Certbot 的 cron job。

另外，**社群的 Kubernetes `ingress-nginx` controller 已於 2026 年 3 月終止支援（end of life）**。
它不再獲得任何修正或安全性修補。nginx 本身不受影響。詳見下文
[Kubernetes](#kubernetes-and-ingress-nginx)。

:::tip 到處都適用的設定
我仍然會在設定中寫上 `proxy_http_version 1.1;` 及明確的 `keepalive`。雖然這在 1.30+ 已是
預設值，但這樣同一份檔案在較舊的發行版套件上也會有相同表現。
:::

## 檔案與指令

```text
/etc/nginx/nginx.conf        # main file: worker settings, http block, includes
/etc/nginx/conf.d/*.conf     # one file per site or app (official packages)
/var/log/nginx/access.log    # access log
/var/log/nginx/error.log     # error log
```

```bash
nginx -t            # test the config, always run before reload
nginx -T            # test and print the full merged config
nginx -s reload     # graceful reload: old workers finish their requests
nginx -V            # version and compile options (check for http_v3_module etc.)
```

Context 的巢狀關係如下：`http` > `server`（每個網域/連接埠一個）> `location`（每個路徑一個）。
大部分代理指令都可以在這三個層級中任何一層設定，並會向下繼承。

## 最簡單的反向代理

一個監聽 3000 連接埠的應用程式，以 `app.example.com` 對外發佈：

```nginx title="/etc/nginx/conf.d/app.conf"
server {
    listen 80;
    server_name app.example.com;

    location / {
        proxy_pass http://127.0.0.1:3000;

        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

這些標頭為何重要：

| 標頭 | 若缺少它 |
| --- | --- |
| `Host` | nginx 會送出上游位址（`127.0.0.1:3000`），應用程式因此組出錯誤的絕對 URL。 |
| `X-Real-IP` / `X-Forwarded-For` | 每個請求看起來都來自 nginx；應用程式內的日誌與速率限制形同虛設。 |
| `X-Forwarded-Proto` | 應用程式以為請求是 HTTP，可能令 HTTPS 使用者陷入重新導向迴圈。 |

請設定你的框架只信任來自代理的這些標頭（例如 Express 的 `trust proxy`、Flask 的
`ProxyFix`、Uvicorn 的 `--forwarded-allow-ips`、Django 的 `SECURE_PROXY_SSL_HEADER`、
ASP.NET Core 的 `ForwardedHeaders` middleware）。

### proxy_pass 的尾隨斜線 {#the-trailing-slash-in-proxy_pass}

這是我最常見到的陷阱。`proxy_pass` 是否帶有 URI 部分，會改變送往上游的路徑：

```nginx
location /api/ {
    proxy_pass http://127.0.0.1:3000;    # /api/users  ->  /api/users
}

location /api/ {
    proxy_pass http://127.0.0.1:3000/;   # /api/users  ->  /users   (prefix replaced)
}
```

規則：主機後面沒有 URI 時，原始路徑會原封不動地傳遞。有 URI 時（即使只是
`/`），與 `location` 相符的部分會被該 URI 取代。兩邊的斜線要保持一致，否則會得到
`//users` 或 `/apiusers`。

## 以 upstream 進行負載平衡

```nginx
upstream api_backend {
    zone api_backend 64k;          # shared memory, needed for resolve, sticky and stats

    least_conn;                    # default is round robin
    server 10.0.1.10:8080 weight=2;
    server 10.0.1.11:8080 max_fails=3 fail_timeout=30s;
    server 10.0.1.12:8080 backup;  # only used when the others are down

    keepalive 32;                  # idle connections kept open per worker
}

server {
    listen 80;
    server_name api.example.com;

    location / {
        proxy_pass http://api_backend;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # Retry another server on connection errors and timeouts
        proxy_next_upstream error timeout http_502 http_503;
        proxy_next_upstream_tries 2;
    }
}
```

| 方法 | 指令 | 適用情況 |
| --- | --- | --- |
| Round robin | （預設） | 各請求的成本大致相同。 |
| Least connections | `least_conn;` | 部分請求較慢（報表、上載）。 |
| IP hash | `ip_hash;` | 需要簡單的黏著性，而客戶端 IP 穩定。 |
| Generic hash | `hash $request_uri consistent;` | 有利快取的路由；`consistent` 可減少重新分配。 |
| Random | `random two least_conn;` | 多個 nginx 實例為同一組伺服器做負載平衡。 |
| Sticky cookie | `sticky cookie srv_id expires=1h;` | 按瀏覽器維持 session 親和性（自 1.29.x 起開源版可用）。 |

開源版 nginx 只做**被動**健康檢查：伺服器在 `fail_timeout` 內累積 `max_fails` 次失敗請求後
會被標記為停用。主動健康檢查（`health_check`）是 NGINX Plus 的功能。對非冪等請求使用
`proxy_next_upstream` 時要小心：nginx 預設不會重試 `POST`，我也維持這個做法。

## WebSockets 與 Server-Sent Events

WebSockets 需要把 `Upgrade` 和 `Connection` 標頭傳遞過去。`map` 讓同一個 location 上的
一般請求依然正常運作：

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 80;
    server_name chat.example.com;

    location /ws/ {
        proxy_pass http://127.0.0.1:4000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_set_header Host $host;
        proxy_read_timeout 1h;     # default is 60s, idle sockets get closed
    }

    location /events {
        proxy_pass http://127.0.0.1:4000;
        proxy_buffering off;       # send each SSE event immediately
        proxy_cache off;
        proxy_read_timeout 1h;
    }
}
```

逐個 token 串流 LLM 回應時，你需要的同樣是 `proxy_buffering off`。應用程式也可以透過送出
`X-Accel-Buffering: no`，針對個別回應關閉緩衝。

## TLS 終止

```nginx
server {
    listen 80;
    listen [::]:80;
    server_name app.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;
    server_name app.example.com;

    ssl_certificate     /etc/letsencrypt/live/app.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/app.example.com/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_session_cache shared:SSL:10m;
    ssl_session_timeout 1d;

    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

注意事項：

- `http2 on;` 是目前的語法。舊有的 `listen 443 ssl http2;` 寫法已被棄用。
- 只有在每個子網域的 HTTPS 都正常運作後才加入 HSTS，因為瀏覽器會在整個
  `max-age` 期間快取它。
- 加密套件方面，我跟隨 Mozilla SSL Configuration Generator 的「intermediate」設定檔，
  而不是自行挑選加密套件。

### 憑證：原生 ACME 或 Certbot

使用原生模組時，nginx 會自行申請及續期憑證。此模組獨立封裝（以 `load_module` 載入），
需要 `resolver` 才能連接 CA，並需要一個監聽 80 連接埠的 server 來回應 HTTP-01 challenge：

```nginx
load_module modules/ngx_http_acme_module.so;

http {
    resolver 1.1.1.1 8.8.8.8 valid=300s;

    acme_shared_zone zone=ngx_acme_shared:1M;

    acme_issuer letsencrypt {
        uri         https://acme-v02.api.letsencrypt.org/directory;
        contact     admin@example.com;
        state_path  /var/lib/nginx/acme-letsencrypt;
        accept_terms_of_service;
    }

    server {
        listen 443 ssl;
        server_name app.example.com;

        acme_certificate      letsencrypt;
        ssl_certificate       $acme_certificate;
        ssl_certificate_key   $acme_certificate_key;
        ssl_certificate_cache max=2;

        location / {
            proxy_pass http://127.0.0.1:3000;
        }
    }

    server {
        listen 80;   # required to answer ACME HTTP-01 challenges
        server_name app.example.com;
        # see the ngx_http_acme_module docs for combining this with an HTTPS redirect
    }
}
```

請先以 Let's Encrypt staging directory
（`https://acme-staging-v02.api.letsencrypt.org/directory`）測試，以免觸及速率限制；在 Docker 中
則要把 `state_path` 放在持久性 volume 上，讓帳戶金鑰在重新啟動後仍然保留。

如果你偏好傳統做法，Certbot 配合 `certbot --nginx`（或 `certbot certonly --webroot`）
依然可用，也是大多數舊教學採用的方法。

## HTTP/3（QUIC）

HTTP/3 透過 UDP 運行，因此需要獨立的 `listen ... quic` 一行、一個告訴瀏覽器 HTTP/3 可用的
`Alt-Svc` 標頭，以及在防火牆或 security group 開放 UDP 443：

```nginx
server {
    listen 443 quic reuseport;   # reuseport only once per address:port across all servers
    listen 443 ssl;
    http2 on;
    server_name app.example.com;

    ssl_certificate     /etc/nginx/certs/fullchain.pem;
    ssl_certificate_key /etc/nginx/certs/privkey.pem;
    ssl_protocols TLSv1.3;       # QUIC requires TLS 1.3

    add_header Alt-Svc 'h3=":443"; ma=86400' always;

    location / {
        proxy_pass http://127.0.0.1:3000;
    }
}
```

以 `nginx -V` 檢查是否有 `--with-http_v3_module`。官方 nginx.org 套件與 Docker 映像都已包含。
瀏覽器總是先以 HTTP/1.1 或 HTTP/2 連線，看到 `Alt-Svc` 後才會切換到 HTTP/3。

## 逾時、請求主體大小與緩衝

預設值對一般 JSON API 來說沒問題，但在實際應用程式中卻是大部分「隨機」錯誤的成因：

```nginx
client_max_body_size 50m;     # default 1m; larger uploads get 413 Request Entity Too Large

proxy_connect_timeout 5s;     # default 60s; fail fast when a backend is down
proxy_send_timeout    60s;
proxy_read_timeout    60s;    # time between two reads, not total; raise for slow reports

proxy_buffers 16 16k;         # response buffering; big headers or cookies may need
proxy_buffer_size 16k;        # a larger proxy_buffer_size ("upstream sent too big header")
```

## 快取回應

nginx 可以把上游回應快取到磁碟上，為緩慢的後端分擔大量負載：

```nginx
proxy_cache_path /var/cache/nginx/api levels=1:2 keys_zone=api_cache:10m
                 max_size=1g inactive=60m use_temp_path=off;

server {
    listen 80;
    server_name api.example.com;

    location /public/ {
        proxy_pass http://api_backend;
        proxy_cache api_cache;
        proxy_cache_valid 200 301 10m;
        proxy_cache_valid 404 1m;
        proxy_cache_use_stale error timeout updating http_500 http_502 http_503 http_504;
        proxy_cache_background_update on;
        proxy_cache_lock on;   # only one request fills a missing entry
        add_header X-Cache-Status $upstream_cache_status always;
    }
}
```

nginx 預設會遵從上游的 `Cache-Control` 與 `Set-Cookie`，因此帶有 cookie 的回應不會被快取。
切勿在快取鍵未包含使用者的情況下快取任何個人化內容。`X-Cache-Status`（`HIT`、`MISS`、
`STALE`、`BYPASS`）令除錯變得輕鬆。

## 速率限制

```nginx
limit_req_zone $binary_remote_addr zone=api_limit:10m rate=10r/s;
limit_conn_zone $binary_remote_addr zone=per_ip:10m;

server {
    listen 80;
    server_name api.example.com;

    location /api/ {
        limit_req zone=api_limit burst=20 nodelay;
        limit_req_status 429;     # default is 503
        limit_conn per_ip 20;
        proxy_pass http://api_backend;
    }

    location = /login {
        limit_req zone=api_limit burst=5;
        proxy_pass http://api_backend;
    }
}
```

`burst` 容許短暫的流量高峰；`nodelay` 會立即處理 burst 內的請求，而不是讓它們排隊。一個
10 MB 的 zone 大約可容納 160,000 個 IP 位址。按 IP 的速率限制只有在 nginx 看到真實客戶端 IP
時才有效，這就帶到下一節。

## 在負載平衡器或 CDN 後取得真實客戶端 IP

當 nginx 位於 AWS ALB、CloudFront、Cloudflare 或其他代理之後，`$remote_addr` 是負載平衡器，
而不是使用者。realip 模組可以解決這個問題，但只應信任你所控制的位址：

```nginx
set_real_ip_from 10.0.0.0/16;       # your VPC / load balancer subnets
real_ip_header   X-Forwarded-For;
real_ip_recursive on;               # skip trusted addresses from the right
```

切勿使用 `set_real_ip_from 0.0.0.0/0`：否則任何人都能透過標頭偽造自己的 IP，繞過你的速率限制。

## 在 Docker Compose 中運行 nginx

```yaml title="compose.yaml"
services:
  proxy:
    image: nginx:stable-alpine
    ports:
      - "80:80"
      - "443:443"
      - "443:443/udp"     # HTTP/3
    volumes:
      - ./nginx/conf.d:/etc/nginx/conf.d:ro
      - ./certs:/etc/nginx/certs:ro
    depends_on:
      - app
    restart: unless-stopped

  app:
    build: .
    expose:
      - "3000"            # reachable by nginx, not published on the host
```

```nginx title="nginx/conf.d/app.conf"
# conf.d files are included inside the http block, so this is http context
resolver 127.0.0.11 valid=10s;   # Docker's embedded DNS

upstream app {
    zone app 64k;
    server app:3000 resolve;   # re-resolve the container name when its IP changes
}

server {
    listen 80;

    location / {
        proxy_pass http://app;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

沒有 `resolve` 的話，nginx 只會在啟動時查詢一次 `app`。如果應用程式容器重建後取得新的 IP，
nginx 會繼續把流量送到舊 IP，並一直回傳 502，直到你重新載入為止。`server` 上的 `resolve`
參數（配合 `zone` 和 `resolver`）自 1.27.3 起已納入開源版 nginx。

## 除錯

在 access log 加入上游計時。它能在幾秒內回答「問題出在 nginx 還是應用程式？」：

```nginx
log_format upstream_time '$remote_addr "$request" $status '
                         'rt=$request_time urt=$upstream_response_time '
                         'uct=$upstream_connect_time ua=$upstream_addr '
                         'cache=$upstream_cache_status';

access_log /var/log/nginx/access.log upstream_time;
```

| 狀態 | 常見原因 | 我首先檢查的項目 |
| --- | --- | --- |
| 502 Bad Gateway | 後端停機、連接埠錯誤，或 nginx 無法連線 | `error.log`，然後從 nginx 主機以 `curl` 測試後端。在 RHEL 系的系統上檢查 SELinux：`setsebool -P httpd_can_network_connect 1`。 |
| 504 Gateway Timeout | 後端比 `proxy_read_timeout` 更慢 | 日誌中的 `urt=`；修正緩慢的查詢，或只為該 location 提高逾時。 |
| 413 Request Entity Too Large | 上載內容大於 `client_max_body_size` | 在 `server` 或 `location` 中調高它。 |
| 499（只見於日誌） | 客戶端在 nginx 回應前關閉了連線 | 通常是後端緩慢，加上沒耐性的客戶端或負載平衡器逾時。 |
| 重新導向迴圈 | 應用程式看不到 HTTPS | `X-Forwarded-Proto` 標頭，以及應用程式的受信任代理設定。 |
| 子路徑出現 404 | `proxy_pass` 的尾隨斜線不一致 | 見[尾隨斜線一節](#the-trailing-slash-in-proxy_pass)。 |

另外也很有用：`server_tokens off;` 會在錯誤頁面及 `Server` 標頭中隱藏版本號；而
`curl -I -H "Host: app.example.com" http://127.0.0.1/` 可以在 DNS 指向伺服器之前先測試
virtual host。

## Kubernetes 與 ingress-nginx {#kubernetes-and-ingress-nginx}

名稱中同時有「nginx」和「ingress」的專案有兩個：

| 專案 | 維護者 | 狀態（2026 年 12 月） |
| --- | --- | --- |
| `kubernetes/ingress-nginx` | Kubernetes 社群 | 已於 2026 年 3 月退役，repository 已封存，不再有安全性修正 |
| NGINX Ingress Controller（`nginx/kubernetes-ingress`） | F5 NGINX | 持續維護 |

如果叢集仍在運行社群版 controller，請規劃遷移。Kubernetes 專案建議改用 **Gateway API**
（`Gateway` + `HTTPRoute`），並搭配 NGINX Gateway Fabric、Envoy Gateway、Istio 或雲端供應商的
託管 gateway 等實作。SIG Network 的工具 `ingress2gateway` 可以轉換現有的 Ingress manifest，
作為起點。像 `nginx.ingress.kubernetes.io/configuration-snippet` 這類 annotation 沒有直接的
對應項目，需要人手處理。

在託管雲端上，你可能根本不需要在邊緣放 nginx。以 AWS 為例，Application Load Balancer
已能處理 TLS 終止、主機與路徑路由及健康檢查；我只在需要快取、複雜的 rewrite，或同一套設定
必須在單一 VM 上運行時才保留 nginx。

## nginx 與其他反向代理的比較

| 代理 | 優勢 | 我會在以下情況選用 |
| --- | --- | --- |
| nginx | 快速、非常成熟、範例極多，亦可提供靜態檔案 | VM 與容器的預設選擇 |
| Caddy | 開箱即用的自動 HTTPS，設定非常簡短 | 小型自行託管環境，完全不想處理憑證 |
| Traefik | 從 Docker labels 及 Kubernetes 資源自動發現路由 | 大量容器頻繁增減 |
| HAProxy | 強大的 L4/L7 負載平衡，開源版已有主動健康檢查及詳細統計 | 純負載平衡、TCP 服務 |
| Envoy | 透過 API 動態設定，是許多 gateway 與 service mesh 的基礎 | Kubernetes gateway 與 service mesh |

## 檢查清單

- [ ] `nginx -t` 通過，並以 `nginx -s reload` 重新載入，而不是重新啟動。
- [ ] 已設定 `Host`、`X-Forwarded-For` 及 `X-Forwarded-Proto`，而應用程式只信任來自代理的這些標頭。
- [ ] `proxy_pass` 的尾隨斜線符合預期的路徑對應。
- [ ] HTTP 會重新導向至 HTTPS；只允許 TLS 1.2+；HSTS 在 HTTPS 全面正常運作後才加入。
- [ ] 憑證會自動續期（原生 ACME 或 Certbot），並有監控續期狀況。
- [ ] `client_max_body_size` 與逾時按應用程式設定，而不是盲目沿用預設值。
- [ ] 只從受信任的負載平衡器網段還原真實客戶端 IP。
- [ ] 登入及高成本端點的速率限制會回傳 429。
- [ ] Access log 包含上游計時。
- [ ] 已設定 `server_tokens off;`，而且 nginx 運行目前仍受支援的 1.30.x 或 1.31.x 版本。
- [ ] 所有 Kubernetes 叢集中都不再有社群版 `ingress-nginx`。

## 參考資料

- [nginx: Download (mainline and stable versions)](https://nginx.org/en/download.html)
- [nginx: CHANGES](https://nginx.org/en/CHANGES)
- [ngx_http_proxy_module](https://nginx.org/en/docs/http/ngx_http_proxy_module.html)
- [ngx_http_upstream_module](https://nginx.org/en/docs/http/ngx_http_upstream_module.html)
- [ngx_http_acme_module](https://nginx.org/en/docs/http/ngx_http_acme_module.html)
- [nginx: QUIC and HTTP/3](https://nginx.org/en/docs/quic.html)
- [WebSocket proxying](https://nginx.org/en/docs/http/websocket.html)
- [Mozilla SSL Configuration Generator](https://ssl-config.mozilla.org/)
- [Kubernetes Gateway API](https://gateway-api.sigs.k8s.io/)
