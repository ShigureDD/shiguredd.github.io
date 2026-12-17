---
sidebar_position: 2
description: Astral 出品的 uv：管理 Python 項目、依賴套件、鎖定檔、Python 版本、工具、腳本、workspace、Docker 及 CI。
author: ShigureDD
tags:
  - Python
  - uv
keywords:
  - uv python package manager
  - uv add uv sync uv lock
  - uv docker
  - uv vs pip poetry conda
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# uv

uv 是由 Astral 以 Rust 編寫的 Python 套件及項目管理工具。單一個二進位檔就能取代 pip、pip-tools、virtualenv、pipx、pyenv 及 Poetry 的大部分功能：它可以安裝 Python 本身、建立虛擬環境、解析及鎖定依賴套件，以及執行工具。幾乎所有純 Python 或以 PyPI 為基礎的項目都可以選用它。如果你需要連同 Python 一併管理非 Python 的二進位檔（CUDA toolkit、GDAL、編譯器），則可考慮改用 conda 或 pixi，詳見 [Anaconda / conda](./anaconda.md)。

## 目前版本

| 項目 | 數值 |
| --- | --- |
| 發佈系列 | 0.13.x（0.13.0 於 2026-10-09 發佈，修補版本持續推出至 2026 年 12 月） |
| 預設管理的 Python | 3.15（自 uv 0.13.0 起） |
| 0.13 重要變更 | 未指定版本時預設使用 Python 3.15；現會遵從被引用的 constraint 檔案中的 `--require-hashes`；快取格式已更新 |
| 發佈說明 | [GitHub releases](https://github.com/astral-sh/uv/releases)、[CHANGELOG](https://github.com/astral-sh/uv/blob/main/CHANGELOG.md) |

已於 2026 年 12 月對照官方文件核實。uv 仍然使用 0.x 版本號，次要版本可能包含破壞性變更，因此升級 CI 中固定的版本前，請先閱讀 changelog。

## 安裝

```bash
# macOS / Linux standalone installer
curl -LsSf https://astral.sh/uv/install.sh | sh

# Homebrew
brew install uv

# pipx (or pip)
pipx install uv
```

```powershell
# Windows standalone installer
powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"

# WinGet
winget install --id=astral-sh.uv -e
```

以獨立安裝程式安裝的版本可用 `uv self update` 更新。如果你是透過套件管理工具安裝，請改用該工具升級（`brew upgrade uv`、`pipx upgrade uv`）。

## 快速入門

```bash
uv init my-app          # creates pyproject.toml, .python-version, main.py, README.md
cd my-app
uv add requests         # adds to [project].dependencies, updates uv.lock and .venv
uv run main.py          # syncs the environment, then runs inside it
```

`uv run` 每次都會先檢查 `.venv` 是否與 `uv.lock` 一致，因此你很少需要手動啟用環境。

## 項目指令

| 指令 | 用途 |
| --- | --- |
| `uv init` | 建立新項目（`--lib` 建立採用 `src/` 結構的函式庫，`--package` 建立可安裝的應用程式） |
| `uv add pkg` | 加入依賴套件；`--dev` 加入 dev 群組，`--group docs` 加入指定群組，`--optional extra` 加入 extra |
| `uv remove pkg` | 移除依賴套件 |
| `uv lock` | 解析並寫入 `uv.lock`，但不安裝 |
| `uv lock --upgrade-package pkg` | 在鎖定檔中升級單一套件 |
| `uv lock --upgrade` | 在 `pyproject.toml` 允許的範圍內升級所有套件 |
| `uv sync` | 令 `.venv` 與鎖定檔完全一致（會移除多餘套件） |
| `uv sync --locked` | 如果 `uv.lock` 已過時則失敗（用於 CI） |
| `uv sync --frozen` | 直接使用 `uv.lock`，不與 `pyproject.toml` 比對 |
| `uv run cmd` | 在項目環境中執行指令 |
| `uv tree` | 顯示依賴樹 |
| `uv export -o requirements.txt` | 匯出鎖定檔（亦可用 `-o pylock.toml` 匯出 PEP 751 格式） |
| `uv build` / `uv publish` | 建置 sdist 及 wheel，並上載到套件索引 |

執行數次 `uv add` 後的 `pyproject.toml` 範例：

```toml
[project]
name = "my-app"
version = "0.1.0"
requires-python = ">=3.14"
dependencies = [
    "requests>=2.34.2",
]

[dependency-groups]
dev = [
    "pytest",
    "ruff",
]
```

請同時提交 `pyproject.toml` 及 `uv.lock`。鎖定檔是通用的：一個檔案涵蓋所有作業系統、架構及受支援的 Python 版本。

## 管理 Python 版本

```bash
uv python list               # installed and downloadable versions
uv python install 3.15       # install a managed CPython
uv python install 3.15t      # free-threaded build
uv python pin 3.14           # write .python-version for this project
uv run --python 3.15 python -V
```

如果系統 Python 符合 `requires-python`，uv 會直接使用；否則會自動下載一個受管理的建置。

## 工具：uvx 及 uv tool

```bash
uvx ruff check .                 # run a tool in a temporary, cached environment
uvx --from httpie http GET example.com
uv tool install ruff             # install a tool permanently on PATH
uv tool upgrade --all
uv tool list
```

`uvx` 是 `uv tool run` 的別名。一次性使用的 CLI 工具應用它來執行，而不是加入項目依賴。

## 附內嵌中繼資料的腳本（PEP 723）

單一檔案的腳本可以自行宣告依賴套件：

```bash
uv init --script fetch.py --python 3.14
uv add --script fetch.py requests
```

這會在腳本頂部寫入一個中繼資料區塊：

```python
# /// script
# requires-python = ">=3.14"
# dependencies = [
#     "requests",
# ]
# ///
import requests

print(requests.get("https://httpbin.org/get", timeout=10).status_code)
```

`uv run fetch.py` 會建立一個包含這些依賴套件的獨立環境。`uv lock --script fetch.py` 會在腳本旁邊寫入鎖定檔。臨時加入額外套件可用 `uv run --with rich fetch.py`。

## Workspace

Workspace 是一組共用同一個 `uv.lock` 及同一個環境的套件，類似 Cargo workspace。

```toml
# root pyproject.toml
[tool.uv.workspace]
members = ["packages/*"]

[tool.uv.sources]
my-core = { workspace = true }

[project]
name = "my-api"
version = "0.1.0"
dependencies = ["my-core"]
```

要為單一成員執行指令，可用 `uv run --package my-core pytest`。如果成員之間需要互相衝突的依賴版本，請改用路徑依賴而非 workspace。

## uv pip 介面

對於現有的 `requirements.txt` 工作流程，`uv pip` 是 pip 及 pip-tools 更快的直接替代品：

```bash
uv venv
uv pip install -r requirements.txt
uv pip compile requirements.in -o requirements.txt   # like pip-compile
uv pip sync requirements.txt                          # like pip-sync
uv pip install -r pylock.toml
```

`uv pip` 不會讀取或寫入 `uv.lock`。新工作應優先使用項目指令。

## Docker

官方指南會從 Astral 的映像複製 uv 二進位檔，並在複製原始碼之前，先在一個可快取的層中安裝依賴套件：

```dockerfile
FROM python:3.15-slim
COPY --from=ghcr.io/astral-sh/uv:latest /uv /uvx /bin/

WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy

# Dependencies only: this layer is reused until uv.lock or pyproject.toml change
RUN --mount=type=cache,target=/root/.cache/uv \
    --mount=type=bind,source=uv.lock,target=uv.lock \
    --mount=type=bind,source=pyproject.toml,target=pyproject.toml \
    uv sync --locked --no-install-project --no-dev

COPY . /app
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --locked --no-dev

ENV PATH="/app/.venv/bin:$PATH"
CMD ["python", "-m", "my_app"]
```

在生產環境中，請把 uv 映像固定到確切的版本標籤（或 digest），而非 `latest`，並把 `.venv` 加入 `.dockerignore`。

## CI 快取

在 GitHub Actions 上，`astral-sh/setup-uv` action 會安裝 uv，並可快取其快取目錄：

```yaml
steps:
  - uses: actions/checkout@v6
  - uses: astral-sh/setup-uv@vX.Y.Z   # pin a full release tag or commit SHA
    with:
      enable-cache: true
  - run: uv sync --locked
  - run: uv run pytest
```

近期的 setup-uv 主要版本不再移動 `@v10` 之類的短標籤，因此請固定完整版本或 SHA。在其他 CI 系統中，以 `uv.lock` 作為鍵快取 `uv cache dir`，並在儲存前執行 `uv cache prune --ci`：它會刪除預先建置的 wheel（重新下載很快），並保留從原始碼建置的 wheel。

## 比較

| | uv | pip + venv | pip-tools | Poetry | conda |
| --- | --- | --- | --- | --- | --- |
| 安裝 Python | 是 | 否 | 否 | 否 | 是 |
| 鎖定檔 | `uv.lock`（通用），可匯出 `pylock.toml` | 否（實驗性的 `pip lock`） | 每個平台一個 `requirements.txt` | `poetry.lock` | 透過 conda-lock 或明確規格 |
| 標準 `[project]` 中繼資料 | 是 | 是 | 是 | 是（Poetry 2+） | 否（`environment.yml`） |
| 非 Python 二進位檔 | 否 | 否 | 否 | 否 | 是 |
| 工具執行器 | `uvx` | 否 | 否 | 否 | 否 |
| 速度 | 非常快 | 慢 | 慢 | 中等 | 中等（使用新式求解器會較快） |

## 生產環境建議

- 在 CI 及 Docker 中使用 `uv sync --locked`，讓過時的鎖定檔導致建置失敗。
- 如實設定 `requires-python`；通用解析器會根據它挑選在整個範圍內都可用的版本。
- 使用依賴群組（`--dev`、`--group`），而非分開多個 requirements 檔案。
- 私有套件索引寫在 `[[tool.uv.index]]`；憑證應來自 `UV_INDEX_<NAME>_USERNAME` / `_PASSWORD` 之類的環境變數，而非 `pyproject.toml`。
- `uv cache clean` 可釋放磁碟空間；在開發者電腦上快取可能會變得很大。

## 參考資料

- [uv documentation](https://docs.astral.sh/uv/)
- [Installation](https://docs.astral.sh/uv/getting-started/installation/)
- [Working on projects](https://docs.astral.sh/uv/guides/projects/)
- [Running scripts](https://docs.astral.sh/uv/guides/scripts/)
- [Workspaces](https://docs.astral.sh/uv/concepts/projects/workspaces/)
- [Using uv in Docker](https://docs.astral.sh/uv/guides/integration/docker/)
- [Using uv in GitHub Actions](https://docs.astral.sh/uv/guides/integration/github/)
- [uv releases](https://github.com/astral-sh/uv/releases)
