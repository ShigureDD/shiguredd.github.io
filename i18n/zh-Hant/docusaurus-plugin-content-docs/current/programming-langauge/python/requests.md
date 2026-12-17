---
sidebar_position: 8
description: 以 Requests 在 Python 進行同步 HTTP 請求，涵蓋 Session、逾時、重試、串流、TLS，以及何時改用 httpx 或 aiohttp。
author: ShigureDD
tags:
  - Python
  - Requests
keywords:
  - requests
  - python http client
  - requests session
  - requests retry
  - timeout
  - httpx
  - aiohttp
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# Requests

Requests 是 Python 歷史悠久的同步 HTTP 用戶端。它適合用於腳本、CLI、數據流程，以及每次只呼叫一個其他 API 的 Django 或 Flask 應用程式。如果你需要 `async`/`await`（例如在 [FastAPI](./fastapi.md) 的處理函式內）、HTTP/2 或數以千計的並行請求，請改用 httpx 或 aiohttp。

## 目前版本

| 項目 | 數值 |
| --- | --- |
| 最新版本 | 2.34.2（2026-05-14） |
| 最低 Python 版本 | 3.10（2.33.0 已停止支援 Python 3.9） |
| 型別提示 | 自 2.34.0 起內建，無需另外安裝 `types-requests` |
| 底層傳輸 | urllib3 |

已於 2026 年 12 月對照官方文件核實。

## 安裝

```bash
uv add requests
# or
pip install requests
```

項目設定請參閱 [uv](./uv.md)。

## 基本請求

```python
import requests

resp = requests.get(
    "https://api.github.com/repos/psf/requests",
    params={"per_page": 5},
    headers={"Accept": "application/vnd.github+json"},
    timeout=10,
)
resp.raise_for_status()
data = resp.json()
print(data["stargazers_count"])

created = requests.post(
    "https://httpbin.org/post",
    json={"name": "demo", "tags": ["a", "b"]},  # sets Content-Type: application/json
    timeout=10,
)
print(created.status_code, created.json()["json"])
```

- `params` 會建立並編碼查詢字串。
- `json=` 會序列化請求內容；`data=` 發送表單編碼數據；`files=` 發送 multipart 上載。
- `resp.text` 是已解碼的文字，`resp.content` 是原始位元組，`resp.json()` 會解析 JSON。

## 身份驗證

```python
from requests.auth import HTTPBasicAuth

requests.get("https://example.com/api", auth=HTTPBasicAuth("user", "pass"), timeout=10)

token = "read-from-env-or-secret-store"
requests.get(
    "https://example.com/api",
    headers={"Authorization": f"Bearer {token}"},
    timeout=10,
)
```

請從環境變數或密鑰管理服務載入 token，切勿寫在原始碼中。

## 逾時

:::warning
Requests 沒有預設逾時。如果沒有設定 `timeout=`，當伺服器停止回應時，呼叫可能會永遠卡住。請為每個請求設定逾時。
:::

```python
# (connect timeout, read timeout) in seconds
requests.get("https://example.com", timeout=(3.05, 27))
```

讀取逾時是指兩個位元組之間的最長等待時間，而非整個下載的總時間。

## Session 及連線池

```python
with requests.Session() as session:
    session.headers.update({"User-Agent": "my-tool/1.0"})
    for page in range(1, 4):
        r = session.get("https://httpbin.org/get", params={"page": page}, timeout=10)
        r.raise_for_status()
```

`Session` 會重用 TCP 及 TLS 連線、保存 cookie，並共用預設標頭。每個要呼叫的服務使用一個 session，而不是在迴圈中使用模組層級的 `requests.get`。

## 帶退避的重試

Requests 預設不會重試。請掛載一個配合 urllib3 `Retry` 策略的 `HTTPAdapter`：

```python
import requests
from requests.adapters import HTTPAdapter
from urllib3.util import Retry

retry = Retry(
    total=5,
    backoff_factor=0.5,                 # 0.5s, 1s, 2s, 4s ...
    status_forcelist=[429, 500, 502, 503, 504],
    allowed_methods=["GET", "HEAD", "OPTIONS", "PUT", "DELETE"],
    respect_retry_after_header=True,
)

session = requests.Session()
adapter = HTTPAdapter(max_retries=retry, pool_connections=10, pool_maxsize=10)
session.mount("https://", adapter)
session.mount("http://", adapter)

resp = session.get("https://httpbin.org/status/503", timeout=10)
```

`allowed_methods` 刻意不包括 POST：重試非冪等請求可能會產生重複記錄，除非 API 支援冪等鍵。

## 串流下載

```python
from pathlib import Path

url = "https://www.python.org/static/img/python-logo.png"
dest = Path("python-logo.png")

with requests.get(url, stream=True, timeout=(5, 60)) as r:
    r.raise_for_status()
    with dest.open("wb") as f:
        for chunk in r.iter_content(chunk_size=64 * 1024):
            f.write(chunk)
```

`stream=True` 可避免把整個回應內容載入記憶體。把回應當作 context manager 使用，連線才會歸還到連線池。

## 錯誤處理

```python
import requests

try:
    r = requests.get("https://httpbin.org/status/404", timeout=5)
    r.raise_for_status()
except requests.exceptions.Timeout:
    print("timed out")
except requests.exceptions.HTTPError as exc:
    print("bad status:", exc.response.status_code)
except requests.exceptions.ConnectionError:
    print("network problem")
except requests.exceptions.RequestException as exc:
    print("other requests error:", exc)
```

Requests 本身不會因 4xx 或 5xx 回應而拋出例外；請呼叫 `raise_for_status()` 或檢查 `r.ok`。`RequestException` 是 Requests 所有例外的基底類別。

## TLS 驗證

```python
requests.get("https://internal.example.com", verify="/etc/ssl/certs/corp-ca.pem", timeout=10)
```

- 驗證預設開啟，並使用 `certifi` CA bundle。
- 如使用私有 CA，請傳入 `verify="path/to/ca.pem"` 或設定 `REQUESTS_CA_BUNDLE`。
- 除了用完即棄的本機測試外，切勿使用 `verify=False`；它會停用對中間人攻擊的防護。
- 用戶端憑證使用 `cert=("client.crt", "client.key")`。

## 生產環境建議

- 每處都設定 `timeout`；lint 規則（例如 Ruff 的 `S113`）可以強制執行這一點。
- 每個上游服務重用一個附重試 adapter 的 `Session`。
- 記錄請求方法、URL 及狀態碼，但切勿記錄 `Authorization` 標頭或 token。
- 遵從所呼叫 API 的 `Retry-After` 及速率限制。
- 代理伺服器設定來自 `HTTP_PROXY`/`HTTPS_PROXY`/`NO_PROXY` 或 `proxies=` 參數。
- Requests 是阻塞式的。在 `async` 應用程式內，請使用 httpx 或 aiohttp，以免阻塞事件迴圈。

## Requests、httpx 及 aiohttp 比較

| 方面 | Requests 2.34 | httpx 0.28 | aiohttp 3.x |
| --- | --- | --- | --- |
| 同步 API | 是 | 是 | 否 |
| 非同步 API | 否 | 是 | 是 |
| HTTP/2 | 否 | 是，需安裝 `httpx[http2]` | 否 |
| API 風格 | 原創 | 大致與 Requests 相容 | 自有 API |
| 預設逾時 | 無 | 5 秒 | 總共 5 分鐘 |
| 同時是伺服器 | 否 | 否 | 是（aiohttp.web） |
| 最適合 | 腳本、同步 Web 應用程式 | 同時需要同步及非同步、HTTP/2 的程式碼 | 高並行的非同步用戶端及伺服器 |

## 參考資料

- [Requests documentation](https://requests.readthedocs.io/)
- [Requests release history](https://github.com/psf/requests/blob/main/HISTORY.md)
- [Requests on PyPI](https://pypi.org/project/requests/)
- [urllib3 Retry](https://urllib3.readthedocs.io/en/stable/reference/urllib3.util.html)
- [httpx documentation](https://www.python-httpx.org/)
- [aiohttp documentation](https://docs.aiohttp.org/)
- [Python overview](./overview.md)
