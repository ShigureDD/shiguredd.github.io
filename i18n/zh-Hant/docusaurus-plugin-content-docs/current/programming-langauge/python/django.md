---
sidebar_position: 4
description: Django 參考筆記，涵蓋版本、建立專案、ORM、admin、view、async、Django 6.x 新功能、安全性及正式環境部署。
author: ShigureDD
tags:
  - Python
  - Django
keywords:
  - django tutorial
  - django 6
  - django lts
  - django orm
  - django deployment
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# Django

Django 是一個「batteries included」（內建齊全）的 Python Web 框架：ORM、migration、admin 管理網站、身份驗證、表單、模板、快取及安全 middleware 全部包含在同一個套件內。如果你要做以資料庫為主的 Web 應用程式或內容網站，並且想要一套一致的技術棧加上內建 admin，就揀 Django。如果只是一個細小、純 JSON 的 API，或者主要做 async I/O 的服務，[FastAPI](./fastapi.md) 或 [Flask](./flask.md) 通常是較輕量的選擇。

## 目前版本

| 版本 | 類型 | 發佈日期 | 支援的 Python | 安全修正直至 |
| --- | --- | --- | --- | --- |
| [6.1](https://docs.djangoproject.com/en/6.1/releases/6.1/) | 功能版本（最新） | 2026 年 8 月 5 日 | 3.12、3.13、3.14 | 2027 年 12 月 |
| [6.0](https://docs.djangoproject.com/en/6.1/releases/6.0/) | 功能版本 | 2025 年 12 月 3 日 | 3.12、3.13、3.14 | 2027 年 4 月 |
| [5.2](https://docs.djangoproject.com/en/6.1/releases/5.2/) | LTS（現行） | 2025 年 4 月 | 3.10 至 3.14 | 2028 年 4 月 |
| 6.2 | 下一個 LTS | 預計 2027 年 4 月 | | |

已於 2026 年 12 月對照官方文件核實。請一律安裝該系列最新的 patch 版本；確實的 patch 版本號可在[下載頁面](https://www.djangoproject.com/download/)查閱。

:::note
Django 6.0 已停止支援 Python 3.10 及 3.11。如果你仍然只能用這些版本的直譯器，請留在 5.2 LTS。
:::

## 近期變更

Django 6.0：

- 內建背景任務框架（`django.tasks`）：用 `@task` 定義任務，再呼叫 `.enqueue()`。Django 只附帶開發用的 backend（預設的 `ImmediateBackend` 及 `DummyBackend`）；真正在背景執行需要第三方 backend 和 worker 程序。
- 模板 partial：`{% partialdef %}` / `{% partial %}` 標籤，以及 `"template.html#partial_name"` 語法。
- 內建 Content Security Policy 支援（`SECURE_CSP`、`SECURE_CSP_REPORT_ONLY`、CSP middleware 及 nonce 支援）。
- `DEFAULT_AUTO_FIELD` 的預設值改為 `BigAutoField`。

Django 6.1：

- Model 欄位擷取模式：`QuerySet.fetch_mode()`，可選 `FETCH_ONE`（傳統行為）、`FETCH_PEERS`（按需要為同一個 queryset 的所有資料列批量擷取，可消除大部分 N+1 迴圈）及 `FETCH_RAISE`（拋出例外而不是查詢）。
- 資料庫層級的 `on_delete` 選項：`DB_CASCADE`、`DB_SET_NULL`、`DB_SET_DEFAULT`。
- 以 dictionary 為基礎的電郵設定（`MAILERS`）。

## 安裝及建立專案

使用 [uv](./uv.md)：

```bash
uv init mysite
cd mysite
uv add django
uv run django-admin startproject config .
uv run python manage.py startapp blog
uv run python manage.py migrate
uv run python manage.py createsuperuser
uv run python manage.py runserver
```

使用 pip：

```bash
python -m venv .venv
source .venv/bin/activate      # Windows: .venv\Scripts\activate
python -m pip install "django~=6.1"
django-admin startproject config .
```

在 settings 的 `INSTALLED_APPS` 加入新的 app（`"blog"` 或 `"blog.apps.BlogConfig"`）。

## 建議的專案結構

```text
mysite/
  manage.py
  pyproject.toml
  config/
    __init__.py
    asgi.py
    wsgi.py
    urls.py
    settings/
      __init__.py
      base.py
      dev.py
      prod.py
  blog/
    migrations/
    templates/blog/
    admin.py
    apps.py
    models.py
    urls.py
    views.py
    tests.py
```

拆分 settings：`base.py` 放共用的值，`dev.py` 和 `prod.py` 以 `from .base import *` 開頭再覆寫。用 `DJANGO_SETTINGS_MODULE` 環境變數選擇其中一個（例如 `config.settings.prod`）。機密資料從環境變數讀取，切勿 commit：

```python
# config/settings/prod.py
import os
from .base import *  # noqa: F403

DEBUG = False
SECRET_KEY = os.environ["DJANGO_SECRET_KEY"]
ALLOWED_HOSTS = os.environ["DJANGO_ALLOWED_HOSTS"].split(",")
CSRF_TRUSTED_ORIGINS = ["https://example.com"]
```

## Model 及 migration

```python
# blog/models.py
from django.db import models


class Author(models.Model):
    name = models.CharField(max_length=100)

    def __str__(self) -> str:
        return self.name


class Post(models.Model):
    author = models.ForeignKey(Author, on_delete=models.CASCADE, related_name="posts")
    title = models.CharField(max_length=200)
    slug = models.SlugField(unique=True)
    body = models.TextField()
    published = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]

    def __str__(self) -> str:
        return self.title
```

```bash
python manage.py makemigrations blog
python manage.py migrate
python manage.py showmigrations
```

把 migration 檔案 commit 到版本控制，並像程式碼一樣審閱。

## ORM 基礎

```python
from django.db import models
from django.db.models import Count, Q

Post.objects.create(author=author, title="Hello", slug="hello", body="...")
Post.objects.filter(published=True, title__icontains="django")
Post.objects.exclude(Q(body="") | Q(title=""))
Post.objects.get(slug="hello")                      # raises DoesNotExist / MultipleObjectsReturned
Post.objects.select_related("author")               # JOIN for ForeignKey / OneToOne
Author.objects.prefetch_related("posts")            # second query for reverse / many-to-many
Author.objects.annotate(n_posts=Count("posts")).filter(n_posts__gt=5)
Post.objects.filter(published=False).update(published=True)

# Django 6.1: fetch related objects for the whole queryset on first access
for post in Post.objects.fetch_mode(models.FETCH_PEERS):
    print(post.author.name)
```

Queryset 是 lazy 的：在你迭代、用 step 切片、呼叫 `len()`、`list()`、`exists()` 等之前，都不會查詢資料庫。

## Admin

```python
# blog/admin.py
from django.contrib import admin
from .models import Author, Post


@admin.register(Post)
class PostAdmin(admin.ModelAdmin):
    list_display = ["title", "author", "published", "created_at"]
    list_filter = ["published"]
    search_fields = ["title", "body"]
    prepopulated_fields = {"slug": ["title"]}


admin.site.register(Author)
```

## URL 路由及 view

```python
# config/urls.py
from django.contrib import admin
from django.urls import include, path

urlpatterns = [
    path("admin/", admin.site.urls),
    path("blog/", include("blog.urls")),
]
```

```python
# blog/urls.py
from django.urls import path
from . import views

app_name = "blog"
urlpatterns = [
    path("", views.PostListView.as_view(), name="list"),
    path("<slug:slug>/", views.post_detail, name="detail"),
]
```

```python
# blog/views.py
from django.shortcuts import get_object_or_404, render
from django.views.generic import ListView
from .models import Post


def post_detail(request, slug):            # function-based view
    post = get_object_or_404(Post, slug=slug, published=True)
    return render(request, "blog/detail.html", {"post": post})


class PostListView(ListView):              # class-based view
    queryset = Post.objects.filter(published=True).select_related("author")
    template_name = "blog/list.html"
    paginate_by = 20
```

一次性的邏輯用 function-based view；標準的 CRUD 畫面用通用的 class-based view（`ListView`、`DetailView`、`CreateView`、`UpdateView`）。

## 模板及 partial

```text
{# blog/templates/blog/list.html #}
{% extends "base.html" %}

{% partialdef post-row inline %}
  <li><a href="{% url 'blog:detail' post.slug %}">{{ post.title }}</a> by {{ post.author }}</li>
{% endpartialdef %}

{% block content %}
  <ul>
    {% for post in page_obj %}{% partial post-row %}{% endfor %}
  </ul>
{% endblock %}
```

View 可以用 `render(request, "blog/list.html#post-row", context)` 只渲染該片段，適合 htmx 式的局部更新。模板輸出會自動 escape；只對可信任的內容使用 `|safe`。

## 表單

```python
# blog/forms.py
from django import forms
from .models import Post


class PostForm(forms.ModelForm):
    class Meta:
        model = Post
        fields = ["title", "slug", "body"]
```

```python
# blog/views.py
from django.contrib.auth.decorators import login_required
from django.shortcuts import redirect, render
from .forms import PostForm


@login_required
def post_create(request):
    form = PostForm(request.POST or None)
    if request.method == "POST" and form.is_valid():
        post = form.save(commit=False)
        post.author = request.user.author
        post.save()
        return redirect("blog:detail", slug=post.slug)
    return render(request, "blog/form.html", {"form": form})
```

每個 POST 表單都要加上 `{% csrf_token %}`。

## 背景任務（Django 6.0+）

```python
# blog/tasks.py
from django.core.mail import send_mail
from django.tasks import task


@task
def notify(emails: list[str], subject: str, message: str) -> int:
    return send_mail(subject, message, None, emails)


# in a view
notify.enqueue(emails=["user@example.com"], subject="New post", message="Hello")
```

在 `TASKS` 設定中配置 backend。預設的 `ImmediateBackend` 會即場（inline）執行任務，所以並不是背景佇列。正式環境請安裝提供 worker 的第三方 backend，或繼續使用 Celery / RQ。

## Async view 及 ASGI

```python
import httpx
from django.http import JsonResponse
from .models import Post


async def stats(request):
    count = await Post.objects.filter(published=True).acount()
    async with httpx.AsyncClient() as client:
        r = await client.get("https://api.example.com/health")
    return JsonResponse({"posts": count, "upstream": r.status_code})
```

- ORM 有 async 版本的方法（`aget`、`acreate`、`acount`、對 queryset 使用 `async for`），但資料庫操作仍然經過 thread pool；要完全發揮 async 的好處需要 ASGI 伺服器。
- 只支援同步的程式碼用 `asgiref.sync.sync_to_async` 包裝。避免在 async 堆疊中混入大量同步 middleware，每次切換都要多一次 thread 跳轉。
- 用 ASGI 伺服器指向 `config.asgi:application` 來提供 async view。

## REST API

Django 本身沒有 API 層。常見選擇：

- [Django REST Framework](https://www.django-rest-framework.org/)：serializer、viewset、router、可瀏覽的 API，以及成熟的權限和流量限制（throttling）系統。
- [Django Ninja](https://django-ninja.dev/)：FastAPI 風格、以 type hint 定義的 endpoint，配合 Pydantic schema、自動產生 OpenAPI 文件，並支援 async。

升級 Django 前，先查看各專案的 release notes，確認它支援哪些 Django 版本。

## 安全檢查清單

```bash
DJANGO_SETTINGS_MODULE=config.settings.prod python manage.py check --deploy
```

- `DEBUG = False`、從環境變數讀取又長又隨機的 `SECRET_KEY`、明確設定 `ALLOWED_HOSTS` 及 `CSRF_TRUSTED_ORIGINS`。
- `SECURE_SSL_REDIRECT = True`、`SESSION_COOKIE_SECURE = True`、`CSRF_COOKIE_SECURE = True`、`SECURE_HSTS_SECONDS`（先設細的值，再逐步調高）。
- 如果放在負責終止 TLS 的 proxy 後面，只有在該 proxy 會移除客戶端請求中的那個 header 時，才設定 `SECURE_PROXY_SSL_HEADER`。
- 用內建支援（6.0+）設定 Content Security Policy：

```python
from django.utils.csp import CSP

MIDDLEWARE += ["django.middleware.csp.ContentSecurityPolicyMiddleware"]
SECURE_CSP = {
    "default-src": [CSP.SELF],
    "script-src": [CSP.SELF, CSP.NONCE],
    "img-src": [CSP.SELF, "https:"],
}
```

- 保持 Django 在仍受支援的版本，並訂閱安全公告。

## 正式環境部署

```bash
python manage.py collectstatic --noinput
python manage.py migrate --noinput

# WSGI (sync views)
gunicorn config.wsgi:application --workers 4 --bind 0.0.0.0:8000

# ASGI (async views)
uvicorn config.asgi:application --workers 4 --host 0.0.0.0 --port 8000
```

如果沒有 CDN 或 reverse proxy 提供靜態檔案，可用 [WhiteNoise](https://whitenoise.readthedocs.io/)：

```python
MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "whitenoise.middleware.WhiteNoiseMiddleware",
    # ...
]
STATIC_ROOT = BASE_DIR / "staticfiles"
STORAGES = {
    "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
    "staticfiles": {"BACKEND": "whitenoise.storage.CompressedManifestStaticFilesStorage"},
}
```

## 正式環境貼士及常見陷阱

- 切勿在正式環境執行 `runserver`。
- 留意 N+1 查詢：使用 `select_related` / `prefetch_related`，或在 6.1 使用 `fetch_mode(FETCH_PEERS)`；在測試中使用 `FETCH_RAISE` 可捕捉意外的 lazy load。
- 設定 `CONN_MAX_AGE`（或使用內建的 PostgreSQL connection pool 選項）以重用資料庫連線。
- 把 `migrate` 作為獨立的部署步驟執行，不要在每個 worker 啟動時都執行。
- 用戶上載的檔案（`MEDIA_ROOT`）存放在 object storage，而不是應用程式伺服器的磁碟。
- 每次只升級一個功能版本，並先修正 deprecation 警告（`python -Wd manage.py test`）。

## 參考資料

- [Django download and supported versions](https://www.djangoproject.com/download/)
- [Release notes](https://docs.djangoproject.com/en/stable/releases/)
- [Django 6.0 release notes](https://docs.djangoproject.com/en/stable/releases/6.0/)
- [Django 6.1 release notes](https://docs.djangoproject.com/en/stable/releases/6.1/)
- [Deployment checklist](https://docs.djangoproject.com/en/stable/howto/deployment/checklist/)
- [Tasks framework](https://docs.djangoproject.com/en/stable/topics/tasks/)
- [Asynchronous support](https://docs.djangoproject.com/en/stable/topics/async/)
