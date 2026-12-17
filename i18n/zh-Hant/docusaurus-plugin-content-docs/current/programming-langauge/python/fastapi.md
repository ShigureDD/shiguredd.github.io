---
sidebar_position: 6
description: FastAPI 參考筆記，涵蓋版本、Pydantic v2、參數、依賴注入、lifespan、router、身份驗證、測試、設定、部署及框架比較。
author: ShigureDD
tags:
  - Python
  - FastAPI
keywords:
  - fastapi tutorial
  - fastapi pydantic v2
  - fastapi dependency injection
  - fastapi deployment
  - django vs flask vs fastapi
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# FastAPI

FastAPI 是一個以 Python type hint 建立 HTTP API 的 ASGI Web 框架。它建基於 Starlette（路由、ASGI）及 Pydantic v2（驗證及序列化），並會自動產生 OpenAPI 文件。適合 JSON API、微服務、ML 模型服務，以及任何有大量並發 I/O 的場景。它本身沒有 ORM、admin 或以模板為主的網站工具；如果要做有 admin 的完整伺服器端渲染網站，[Django](./django.md) 通常省事得多。

## 目前版本

| 項目 | 值 |
| --- | --- |
| 最新穩定版 | 0.1xx 系列，仍未到 1.0；目前的版本號請查閱 [release notes](https://fastapi.tiangolo.com/release-notes/) |
| 支援的 Python | 3.10 或以上（0.129.0 於 2026 年 2 月停止支援 Python 3.9；0.125.0 停止支援 3.8） |
| Pydantic | 只支援 v2：0.126.0 停止支援 Pydantic v1（最低要求 `pydantic>=2.7`），0.128.0 移除了 `pydantic.v1` 相容路徑 |
| 伺服器 | Uvicorn（由 `fastapi[standard]` 安裝） |

已於 2026 年 12 月對照官方文件核實。

:::warning
FastAPI 的版本號是 `0.x`，minor 版本可能包含破壞性變更。請鎖定確切版本或相容範圍（例如以你測試過的版本設定 `fastapi[standard]>=0.1xx,<0.1yy`），並在升級前閱讀 release notes。
:::

## 安裝及快速開始

```bash
uv init api && cd api
uv add "fastapi[standard]"
# or: python -m pip install "fastapi[standard]"
```

`standard` extra 會一併安裝 `fastapi` CLI、Uvicorn、httpx（供 `TestClient` 使用）、Jinja2、python-multipart（表單及上載）及 email-validator。

```python
# main.py
from fastapi import FastAPI

app = FastAPI(title="Demo API")


@app.get("/")
async def root() -> dict[str, str]:
    return {"message": "Hello, FastAPI"}
```

```bash
fastapi dev main.py     # auto-reload, listens on 127.0.0.1:8000
fastapi run main.py     # production mode, no reload, listens on 0.0.0.0:8000
```

開啟 `http://127.0.0.1:8000/docs`（Swagger UI）或 `/redoc`。原始 schema 位於 `/openapi.json`。

## Path、query 及 body 參數

用 `Annotated` 加上參數的 metadata；這是目前官方文件通用的寫法。

```python
from typing import Annotated

from fastapi import Body, FastAPI, Path, Query
from pydantic import BaseModel, Field

app = FastAPI()


class ItemIn(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    price: float = Field(gt=0)
    tags: list[str] = []


@app.get("/items/{item_id}")
async def read_item(
    item_id: Annotated[int, Path(ge=1)],
    q: Annotated[str | None, Query(max_length=50)] = None,
    limit: Annotated[int, Query(le=100)] = 10,
):
    return {"item_id": item_id, "q": q, "limit": limit}


@app.post("/items/", status_code=201)
async def create_item(item: ItemIn, priority: Annotated[int, Body()] = 0):
    return {"item": item, "priority": priority}
```

規則：路徑範本中的名稱是 path 參數；Pydantic model 參數是 JSON body；其他簡單型別是 query 參數。無效的輸入會返回 422 response，並附上詳細的錯誤列表。

## Response model

```python
from pydantic import BaseModel, EmailStr


class UserIn(BaseModel):
    email: EmailStr
    password: str


class UserOut(BaseModel):
    id: int
    email: EmailStr


@app.post("/users/", status_code=201)
async def create_user(user: UserIn) -> UserOut:
    # the return annotation filters output: password is never sent back
    return UserOut(id=1, email=user.email)
```

如果函式返回的是其他東西（例如 ORM 物件或 dict），就用 `response_model=` 代替返回型別註解。Pydantic v2 的 API 適用：`model_dump()`、`model_validate()`、`model_config = ConfigDict(from_attributes=True)`。

## 依賴注入

```python
from collections.abc import AsyncIterator
from typing import Annotated

from fastapi import Depends, Header, HTTPException


async def get_db() -> AsyncIterator["Session"]:
    session = Session()
    try:
        yield session          # code after yield runs after the response is built
    finally:
        await session.close()


async def require_api_key(x_api_key: Annotated[str, Header()]) -> str:
    if x_api_key != "secret":
        raise HTTPException(status_code=401, detail="Invalid API key")
    return x_api_key


DbDep = Annotated["Session", Depends(get_db)]


@app.get("/orders/", dependencies=[Depends(require_api_key)])
async def list_orders(db: DbDep):
    return await db.list_orders()
```

依賴可以再依賴其他依賴，預設每個 request 只會快取一次，並可在測試中用 `app.dependency_overrides` 覆寫。

## Lifespan 事件

`@app.on_event("startup")` / `"shutdown"` 已被棄用。請改用 lifespan context manager：

```python
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI, Request


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.http = httpx.AsyncClient()   # startup
    yield
    await app.state.http.aclose()          # shutdown


app = FastAPI(lifespan=lifespan)


@app.get("/proxy")
async def proxy(request: Request):
    r = await request.app.state.http.get("https://api.example.com/health")
    return {"upstream": r.status_code}
```

## 使用 APIRouter 的專案結構

```text
api/
  pyproject.toml
  app/
    __init__.py
    main.py            # FastAPI(), lifespan, include_router
    config.py          # pydantic-settings
    dependencies.py
    models.py          # ORM models
    schemas.py         # Pydantic models
    routers/
      __init__.py
      items.py
      users.py
  tests/
    test_items.py
```

```python
# app/routers/items.py
from fastapi import APIRouter

router = APIRouter(prefix="/items", tags=["items"])


@router.get("/")
async def list_items():
    return []
```

```python
# app/main.py
from fastapi import FastAPI
from app.routers import items, users

app = FastAPI()
app.include_router(items.router)
app.include_router(users.router, prefix="/v1")
```

## 身份驗證（OAuth2 password flow + JWT）

```python
from typing import Annotated

import jwt
from fastapi import Depends, HTTPException, status
from fastapi.security import OAuth2PasswordBearer
from jwt.exceptions import InvalidTokenError

SECRET_KEY = "load-from-settings"
ALGORITHM = "HS256"
oauth2_scheme = OAuth2PasswordBearer(tokenUrl="token")


async def get_current_user(token: Annotated[str, Depends(oauth2_scheme)]) -> str:
    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
    except InvalidTokenError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Could not validate credentials",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return payload["sub"]


@app.get("/users/me")
async def me(user: Annotated[str, Depends(get_current_user)]):
    return {"user": user}
```

- 官方教學使用 PyJWT 處理 token，並用 pwdlib 配合 Argon2 做密碼雜湊（`pip install PyJWT "pwdlib[argon2]"`）；`/token` endpoint 接收 `OAuth2PasswordRequestForm`，並返回 `{"access_token": ..., "token_type": "bearer"}`。
- 一定要設定 `exp` claim，並明確地把 `algorithms=[...]` 傳給 `jwt.decode`。
- 正式環境的身份管理，可考慮使用外部提供者（OIDC），而不是自行實作用戶資料表。

## 背景任務

```python
from fastapi import BackgroundTasks


def write_log(message: str) -> None:
    with open("log.txt", "a") as f:
        f.write(message + "\n")


@app.post("/notify/{email}")
async def notify(email: str, background_tasks: BackgroundTasks):
    background_tasks.add_task(write_log, f"notify {email}")
    return {"queued": True}
```

這些任務在 response 送出後於同一個程序內執行。繁重、耗時或需要重試的工作，請使用真正的佇列（Celery、RQ、arq、Dramatiq）。

## Async 與 sync endpoint

- `async def`：在 event loop 上執行。只有當內裏所有操作都是非阻塞的（`await` async driver、httpx `AsyncClient`）時才使用。
- `def`：FastAPI 會在 thread pool 中執行，所以在這裏使用會阻塞的程式庫（requests、同步數據庫 driver）是安全的。
- 在 `async def` 內進行阻塞呼叫，會令該 worker 上的所有 request 停頓。不確定的話，就用 `def`。
- 依賴也遵循同樣的規則。

## 測試

```python
# tests/test_items.py
from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)


def test_list_items():
    resp = client.get("/items/")
    assert resp.status_code == 200
    assert resp.json() == []


def test_with_override():
    app.dependency_overrides[get_db] = lambda: FakeSession()
    try:
        assert client.get("/orders/", headers={"x-api-key": "secret"}).status_code == 200
    finally:
        app.dependency_overrides.clear()
```

當測試需要執行 lifespan 的啟動及關閉時，使用 `with TestClient(app) as client:`。Async 測試則使用 `httpx.AsyncClient` 配合 `httpx.ASGITransport(app=app)`。

## 用 pydantic-settings 管理設定

```python
# app/config.py
from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_prefix="APP_")

    database_url: str = "sqlite:///./app.db"
    jwt_secret: str
    debug: bool = False


@lru_cache
def get_settings() -> Settings:
    return Settings()
```

`pydantic-settings` 是獨立的套件（`uv add pydantic-settings`）。用 `Annotated[Settings, Depends(get_settings)]` 注入，方便測試時覆寫。

## 數據庫

FastAPI 並不附帶 ORM。常見選擇：

- [SQLModel](https://sqlmodel.tiangolo.com/)：由 FastAPI 作者開發，把 SQLAlchemy model 和 Pydantic model 合併在同一個 class。適合簡單的 CRUD。
- 直接使用 SQLAlchemy 2.0（在 `def` endpoint 中使用同步 `Session`，或在 `async def` endpoint 中配合 asyncpg 等 async driver 使用 `AsyncSession`），並用 Alembic 做 migration。
- 透過 `yield` 依賴提供 session，讓它在每個 request 之後關閉。

## 部署

```bash
fastapi run app/main.py --workers 4
# equivalent with Uvicorn directly
uvicorn app.main:app --host 0.0.0.0 --port 8000 --workers 4
```

官方 Docker 指引：從官方 Python image 建立你自己的 image（舊有的 `tiangolo/uvicorn-gunicorn-fastapi` image 已被棄用），並使用 exec 形式的 `CMD`，讓伺服器能收到 `SIGTERM`：

```text
FROM python:3.13-slim
WORKDIR /code
COPY ./requirements.txt /code/requirements.txt
RUN pip install --no-cache-dir --upgrade -r /code/requirements.txt
COPY ./app /code/app
CMD ["fastapi", "run", "app/main.py", "--port", "80"]
```

- 在 Kubernetes 或類似平台上，每個 container 執行一個程序，並以 replica 擴展；在單一 VM 或 container 主機上則使用 `--workers`。
- Uvicorn 會自行管理 worker 程序，所以不再需要 Gunicorn 作為程序管理器。
- 放在負責終止 TLS 的 proxy 後面時，要啟用 forwarded header（`--proxy-headers`、`--forwarded-allow-ips`）；如果應用程式在某個路徑前綴之下提供服務，則要設定 `root_path`。
- 如有需要，在公開的正式環境中停用或保護 `/docs`：`FastAPI(docs_url=None, redoc_url=None)`。

## 正式環境貼士及常見陷阱

- 切勿在 `async def` endpoint 中呼叫阻塞的 I/O。
- 把 Pydantic 的 request 及 response schema 與 ORM model 分開，避免洩漏內部欄位。
- 審慎地用 `CORSMiddleware` 加入 CORS 並明確列出 origin；搭配 credentials 時避免使用 `allow_origins=["*"]`。
- 在 lock file 中一併鎖定 FastAPI、Starlette 及 Pydantic 的版本。
- 用 lifespan 一次過建立共用的 client（HTTP、數據庫 pool），而不是每個 request 建立一次。

## Django vs Flask vs FastAPI

| | [Django](./django.md) | [Flask](./flask.md) | FastAPI |
| --- | --- | --- | --- |
| 風格 | 全端、內建齊全 | 微框架，自選擴充套件 | API 優先，以 type hint 驅動 |
| 介面 | WSGI 及 ASGI | WSGI（async view 每個 request 在一個 thread 內執行） | ASGI |
| ORM 及 migration | 內建 | 擴充套件（Flask-SQLAlchemy、Flask-Migrate） | 沒有內建（SQLModel、SQLAlchemy + Alembic） |
| Admin 介面 | 內建 | 擴充套件（Flask-Admin） | 沒有內建 |
| 驗證 | 表單、model 驗證；API 用 DRF 或 Ninja 的 serializer | 沒有內建 | Pydantic v2，自動 |
| OpenAPI 文件 | 透過 DRF 附加套件或 Django Ninja | 透過擴充套件 | 自動 |
| Async | Async view，部分 async ORM | 有限 | 原生 |
| 背景工作 | `django.tasks` API（6.0+），需要 worker backend | 外部佇列 | 程序內的 `BackgroundTasks`，繁重工作用外部佇列 |
| 最適合 | 內容網站、需要 admin 及身份驗證的業務應用程式 | 小型應用程式、自訂技術棧、伺服器端渲染頁面 | JSON API、微服務、模型服務 |

## 參考資料

- [FastAPI documentation](https://fastapi.tiangolo.com/)
- [Release notes](https://fastapi.tiangolo.com/release-notes/)
- [GitHub releases](https://github.com/fastapi/fastapi/releases)
- [FastAPI CLI](https://fastapi.tiangolo.com/fastapi-cli/)
- [Lifespan events](https://fastapi.tiangolo.com/advanced/events/)
- [Security tutorial (OAuth2 and JWT)](https://fastapi.tiangolo.com/tutorial/security/oauth2-jwt/)
- [FastAPI in containers](https://fastapi.tiangolo.com/deployment/docker/)
- [Settings and environment variables](https://fastapi.tiangolo.com/advanced/settings/)
- [Pydantic documentation](https://docs.pydantic.dev/)
