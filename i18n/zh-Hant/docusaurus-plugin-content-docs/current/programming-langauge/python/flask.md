---
sidebar_position: 5
description: Flask 參考筆記，涵蓋目前版本、路由、blueprint、app factory、設定、SQLAlchemy 2.0、測試、async 限制及部署。
author: ShigureDD
tags:
  - Python
  - Flask
keywords:
  - flask tutorial
  - flask 3
  - flask blueprint
  - flask sqlalchemy 2.0
  - flask deployment
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# Flask

Flask 是 Pallets 專案出品的細小 WSGI Web 框架，建基於 Werkzeug（HTTP 及路由）和 Jinja（模板）。它提供路由、request/response 物件、session 及 CLI，而資料庫、表單和身份驗證則交由你自行選擇的擴充套件處理。適合中小型 Web 應用程式、伺服器端渲染的頁面、內部工具，或者你想完全掌控技術棧的情況。如果想要內建 admin、ORM 及身份驗證，揀 [Django](./django.md)；如果要做有型別、async 優先的 JSON API，揀 [FastAPI](./fastapi.md)。

## 目前版本

| 項目 | 值 |
| --- | --- |
| 最新穩定版 | [3.1.3](https://flask.palletsprojects.com/en/stable/changes/)（2026 年 2 月 18 日，修正 session 存取追蹤的安全問題） |
| 功能系列 | 3.1（首次發佈於 2024 年 11 月 13 日） |
| 支援的 Python | 3.9 或以上（3.1 停止支援 Python 3.8） |
| 核心依賴 | Werkzeug 3.1+、Jinja2、ItsDangerous 2.2+、Click、Blinker 1.9+ |

已於 2026 年 12 月對照官方文件核實。無論如何都應使用最新而仍受支援的 CPython；3.9 本身已經 end-of-life。

3.1 值得留意的新增項目：用於輪換金鑰的 `SECRET_KEY_FALLBACKS`、`TRUSTED_HOSTS` host 驗證、`MAX_FORM_MEMORY_SIZE` / `MAX_FORM_PARTS` 限制，以及每個 request 獨立設定的 `max_content_length`。

## 安裝及最簡單的應用程式

```bash
uv init hello && cd hello
uv add flask
# or: python -m pip install flask
```

```python
# app.py
from flask import Flask

app = Flask(__name__)


@app.get("/")
def index():
    return "Hello, Flask"
```

```bash
flask --app app run --debug
```

`--debug` 會啟用自動重新載入及互動式 debugger。該 debugger 容許執行任意程式碼，所以切勿在你本機以外的地方開放。如果檔案名為 `app.py` 或 `wsgi.py`，可以省略 `--app`。

## 路由、request 及 response

```python
from flask import Flask, abort, make_response, redirect, request, url_for

app = Flask(__name__)


@app.route("/users/<int:user_id>", methods=["GET", "DELETE"])
def user(user_id: int):
    if request.method == "DELETE":
        return "", 204
    return {"id": user_id}


@app.get("/search")
def search():
    q = request.args.get("q", "")
    page = request.args.get("page", 1, type=int)
    return {"q": q, "page": page}


@app.post("/login")
def login():
    username = request.form["username"]   # missing key returns 400
    if not username:
        abort(400)
    resp = make_response(redirect(url_for("index")))
    resp.set_cookie("seen", "1", httponly=True, secure=True, samesite="Lax")
    return resp
```

Converter：`string`（預設）、`int`、`float`、`path`、`uuid`。捷徑 decorator `app.get`、`app.post`、`app.put`、`app.patch`、`app.delete` 自 Flask 2.0 起提供。

## JSON

```python
from flask import jsonify, request


@app.post("/api/items")
def create_item():
    data = request.get_json()          # 415 if not JSON content type
    item = {"name": data["name"], "price": data.get("price", 0)}
    return item, 201                   # dicts and lists are serialised to JSON


@app.get("/api/items")
def list_items():
    return jsonify([{"name": "a"}, {"name": "b"}])
```

Flask 不會驗證 request body。如果需要 schema 及 OpenAPI，可使用 Pydantic 或 marshmallow 之類的程式庫，或 Flask-Smorest、APIFlask 之類的擴充套件。

## Application factory 及 blueprint

```text
myapp/
  pyproject.toml
  src/myapp/
    __init__.py        # create_app()
    config.py
    extensions.py      # db, migrate objects
    models.py
    auth/
      __init__.py
      routes.py
    blog/
      __init__.py
      routes.py
    templates/
    static/
  migrations/
  tests/
    conftest.py
    test_blog.py
```

```python
# src/myapp/blog/routes.py
from flask import Blueprint, render_template

bp = Blueprint("blog", __name__, url_prefix="/blog")


@bp.get("/")
def index():
    return render_template("blog/index.html")
```

```python
# src/myapp/extensions.py
from flask_migrate import Migrate
from flask_sqlalchemy import SQLAlchemy
from sqlalchemy.orm import DeclarativeBase


class Base(DeclarativeBase):
    pass


db = SQLAlchemy(model_class=Base)
migrate = Migrate()
```

```python
# src/myapp/__init__.py
from flask import Flask

from .extensions import db, migrate


def create_app(test_config: dict | None = None) -> Flask:
    app = Flask(__name__)
    app.config.from_object("myapp.config.Config")
    app.config.from_prefixed_env()       # FLASK_SECRET_KEY -> SECRET_KEY, etc.
    if test_config:
        app.config.update(test_config)

    db.init_app(app)
    migrate.init_app(app, db)

    from .blog.routes import bp as blog_bp
    app.register_blueprint(blog_bp)

    return app
```

用 `flask --app myapp run --debug` 執行；CLI 會自動找到 `create_app`。

## 設定

```python
# src/myapp/config.py
import os


class Config:
    SECRET_KEY = os.environ.get("FLASK_SECRET_KEY", "dev-only")
    SQLALCHEMY_DATABASE_URI = os.environ.get("DATABASE_URL", "sqlite:///app.db")
    SESSION_COOKIE_SECURE = True
    SESSION_COOKIE_SAMESITE = "Lax"
```

- `app.config.from_object`、`from_pyfile`、`from_file(..., load=tomllib.load, text=False)` 及 `from_prefixed_env()` 可以組合使用；後呼叫的會覆寫先前的設定。
- 不要把 `SECRET_KEY` 放進版本控制。輪換時把舊金鑰移到 `SECRET_KEY_FALLBACKS`。

## Jinja 模板

```text
{# templates/blog/index.html #}
{% extends "base.html" %}
{% block content %}
  <h1>Posts</h1>
  {% for post in posts %}
    <a href="{{ url_for('blog.detail', post_id=post.id) }}">{{ post.title }}</a>
  {% else %}
    <p>No posts yet.</p>
  {% endfor %}
{% endblock %}
```

`.html`、`.htm`、`.xml` 及 `.xhtml` 模板預設開啟自動 escape。Blueprint 的 endpoint 以 `blueprint_name.view_name` 的形式引用。

## 資料庫：Flask-SQLAlchemy 3.x 及 Flask-Migrate

使用 SQLAlchemy 2.0 風格的 model（`Mapped`、`mapped_column`）及 `db.select()` 查詢。舊有的 `Model.query` API 仍然可用，但已不是建議的寫法。

```python
# src/myapp/models.py
from sqlalchemy import ForeignKey, String
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .extensions import db


class User(db.Model):
    id: Mapped[int] = mapped_column(primary_key=True)
    username: Mapped[str] = mapped_column(String(80), unique=True)
    posts: Mapped[list["Post"]] = relationship(back_populates="author")


class Post(db.Model):
    id: Mapped[int] = mapped_column(primary_key=True)
    title: Mapped[str] = mapped_column(String(200))
    user_id: Mapped[int] = mapped_column(ForeignKey("user.id"))
    author: Mapped[User] = relationship(back_populates="posts")
```

```python
from .extensions import db
from .models import User

user = db.session.execute(db.select(User).filter_by(username="tom")).scalar_one_or_none()
users = db.session.scalars(db.select(User).order_by(User.username)).all()
user = db.get_or_404(User, 1)

db.session.add(User(username="new"))
db.session.commit()
```

```bash
flask --app myapp db init       # once
flask --app myapp db migrate -m "add posts"
flask --app myapp db upgrade
```

套用前先審閱自動產生的 Alembic migration。

## 錯誤處理器

```python
from flask import render_template
from werkzeug.exceptions import HTTPException


def register_errors(app):
    @app.errorhandler(404)
    def not_found(e):
        return render_template("404.html"), 404

    @app.errorhandler(HTTPException)
    def http_error(e: HTTPException):
        return {"error": e.name, "description": e.description}, e.code
```

Blueprint 可以用 `@bp.errorhandler` 註冊自己的處理器，或用 `@bp.app_errorhandler` 註冊整個應用程式適用的處理器。

## 用 pytest 測試

```python
# tests/conftest.py
import pytest
from myapp import create_app
from myapp.extensions import db


@pytest.fixture
def app():
    app = create_app({"TESTING": True, "SQLALCHEMY_DATABASE_URI": "sqlite://"})
    with app.app_context():
        db.create_all()
        yield app
        db.drop_all()


@pytest.fixture
def client(app):
    return app.test_client()
```

```python
# tests/test_blog.py
def test_index(client):
    resp = client.get("/blog/")
    assert resp.status_code == 200


def test_create_item(client):
    resp = client.post("/api/items", json={"name": "pen"})
    assert resp.status_code == 201
    assert resp.get_json()["name"] == "pen"
```

`app.test_cli_runner()` 用來測試自訂的 CLI 指令。

## Async view 及其限制

```bash
python -m pip install "flask[async]"
```

```python
import httpx


@app.get("/upstream")
async def upstream():
    async with httpx.AsyncClient() as client:
        r = await client.get("https://api.example.com/health")
    return {"status": r.status_code}
```

- Flask 仍然是 WSGI 應用程式。每個 async view 都在一個 thread 內自己的 event loop 執行，所以一個 worker 仍然一次只處理一個 request；async 並不會像 ASGI 框架那樣提升並發能力。
- 用 `asyncio.create_task()` 產生的任務會在 view 返回時被取消。背景工作請使用任務佇列（Celery、RQ）。
- 很多擴充套件不會 await async 的 view 函式。
- 如果應用程式主要是 async 或需要 WebSocket，請使用 [Quart](https://quart.palletsprojects.com/)（Pallets 以 ASGI 重新實作的 Flask API）或 FastAPI。

## 正式環境

切勿在正式環境使用 `flask run`。請執行 WSGI 伺服器：

```bash
# Linux / macOS
gunicorn -w 4 -b 0.0.0.0:8000 "myapp:create_app()"

# Windows (pure Python server)
waitress-serve --port=8000 --call myapp:create_app
```

- 在前面放一個 reverse proxy（nginx、Caddy、雲端 load balancer）處理 TLS 及靜態檔案，並用 `werkzeug.middleware.proxy_fix.ProxyFix` 包裝應用程式，讓 `url_for` 及 `request.remote_addr` 取得真正的 scheme 及客戶端 IP。
- 設定 `SECRET_KEY`、`SESSION_COOKIE_SECURE`、`TRUSTED_HOSTS` 及 `MAX_CONTENT_LENGTH`。
- 為表單提交加上 CSRF 保護（例如 Flask-WTF）；Flask 本身沒有內建。

## 正式環境貼士及常見陷阱

- 不要從一個同時在頂層 import 你的 blueprint 的模組中 import `app`；factory 模式可以避免循環 import。
- `current_app`、`g` 及 `request` 只在 app 或 request context 內才能使用。在腳本中請用 `with app.app_context():`。
- 優先使用 `db.session.execute(db.select(...))` 而不是 `Model.query`，這與 SQLAlchemy 2.0 文件一致。
- 把 Flask 和 Werkzeug 一併鎖定版本；Werkzeug 的主要版本更新可能令較舊的擴充套件失效。

## 參考資料

- [Flask documentation](https://flask.palletsprojects.com/en/stable/)
- [Flask changes](https://flask.palletsprojects.com/en/stable/changes/)
- [Flask on PyPI](https://pypi.org/project/Flask/)
- [Application factories](https://flask.palletsprojects.com/en/stable/patterns/appfactories/)
- [Using async and await](https://flask.palletsprojects.com/en/stable/async-await/)
- [Deploying to production](https://flask.palletsprojects.com/en/stable/deploying/)
- [Flask-SQLAlchemy](https://flask-sqlalchemy.readthedocs.io/)
- [Flask-Migrate](https://flask-migrate.readthedocs.io/)
- [Quart](https://quart.palletsprojects.com/)
