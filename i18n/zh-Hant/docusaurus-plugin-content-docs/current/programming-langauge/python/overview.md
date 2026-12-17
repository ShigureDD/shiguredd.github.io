---
sidebar_position: 1
description: Python 概覽：受支援的 CPython 版本、發佈週期、近期新功能、型別提示、虛擬環境、pyproject.toml 及工具。
author: ShigureDD
tags:
  - Python
  - Tooling
keywords:
  - python versions end of life
  - python 3.15 new features
  - pyproject.toml
  - python tooling uv ruff pytest
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# Python 概覽

Python 是一種通用、動態型別的語言，擁有非常龐大的標準函式庫及套件生態系統（PyPI）。它是編寫腳本、自動化、Web 後端、數據分析及機器學習的穩妥預設選擇。至於對延遲要求極高的程式碼、流動應用程式及細小的靜態二進位檔，Python 則較不合適，這類情況通常用 Go、Rust 或 JVM/.NET 語言會較易交付。

## 目前版本

CPython 是參考實作。每年十月會發佈一個新的功能版本（PEP 602）。每個版本約有 2 年的錯誤修正版本，之後只提供安全修正，合共 5 年（2 年錯誤修正期由 3.13 起適用）。

| 版本 | 狀態（2026 年 12 月） | 首次發佈 | 生命週期結束 |
| --- | --- | --- | --- |
| 3.16 | 開發中 | 計劃 2027-10 | 2032-10 |
| 3.15 | 錯誤修正（最新：3.15.3，2026-12-08） | 2026-10 | 2031-10 |
| 3.14 | 錯誤修正 | 2025-10-07 | 2030-10 |
| 3.13 | 只提供安全修正 | 2024-10-07 | 2029-10 |
| 3.12 | 只提供安全修正 | 2023-10-02 | 2028-10 |
| 3.11 | 只提供安全修正 | 2022-10-24 | 2027-10 |
| 3.10 | 生命週期已結束 | 2021-10-04 | 2026-10 |

已於 2026 年 12 月對照官方文件核實。權威列表請參閱 [python.org/downloads](https://www.python.org/downloads/) 及 [Python 版本狀態](https://devguide.python.org/versions/) 頁面。

:::tip
新項目應選擇所有依賴套件都支援的最新版本（目前為 3.15 或 3.14）。只提供安全修正的分支不會提供二進位安裝程式，因此避免在這些版本上開展新工作。
:::

## 安裝 Python

- Windows：Python install manager（`py` 指令，可從 Microsoft Store 或 WinGet 取得）可以安裝及切換版本，例如 `py install 3.15` 及 `py -3.15`。
- macOS / Linux：系統套件、Homebrew 或版本管理工具。
- 任何作業系統：[uv](./uv.md) 可以用 `uv python install 3.15` 下載及管理直譯器。
- 科學運算或 GPU 技術棧：[conda / Miniforge](./anaconda.md)。

## 近期重要新功能

只列出已在正式版本中推出的功能。

### Python 3.15（2026 年 10 月）

- 明確延遲匯入（PEP 810）：`lazy import json` 會延遲載入，直到首次使用。
- `frozendict` 內建型別（PEP 814）。
- 在推導式中解包（PEP 798）：`[*xs for xs in groups]`。
- 預設啟用 UTF-8 模式（PEP 686），因此除非另行指定，`open()` 會使用 UTF-8。
- 新的 `profiling` 套件，提供低開銷的取樣分析器（PEP 799）。
- 自由執行緒建置的穩定 ABI（PEP 803）。
- JIT 編譯器有所改進，但仍屬實驗性質，並預設關閉。

```python
lazy import json            # not imported yet
lazy from pathlib import Path

def dump(data: dict) -> str:
    return json.dumps(data)  # json is loaded here, on first use

groups = [[1, 2], [3], [4, 5]]
flat = [*g for g in groups]  # [1, 2, 3, 4, 5]
```

### Python 3.14（2025 年 10 月）

- 正式支援自由執行緒（無 GIL）建置（PEP 779）。它是獨立的建置（`python3.14t`），並非預設版本。
- 延遲求值的註解（PEP 649 / PEP 749）：前向參照無需加引號，也無需 `from __future__ import annotations`。
- 模板字串（PEP 750）：`t"..."` 字面值會產生 `Template` 物件而非 `str`，讓函式庫可以安全地跳脫數值。
- `compression.zstd` 模組（PEP 784）、標準函式庫中的多直譯器（PEP 734）、捕捉多個型別時 `except` 無需括號（PEP 758）。

```python
from string.templatelib import Interpolation, Template

def render(template: Template) -> str:
    parts = []
    for item in template:
        if isinstance(item, Interpolation):
            parts.append(str(item.value).replace("<", "&lt;"))
        else:
            parts.append(item)
    return "".join(parts)

user = "<script>"
print(render(t"Hello {user}"))  # Hello &lt;script>
```

## 型別提示基礎

型別提示是可選的，在執行時不會強制檢查。型別檢查器（mypy、Pyright、ty）會讀取它們。

```python
from collections.abc import Iterable

type UserId = int                      # type alias statement (3.12+)

def first[T](items: Iterable[T]) -> T | None:   # generic syntax (3.12+)
    for item in items:
        return item
    return None

class Node:
    def __init__(self, parent: Node | None = None) -> None:  # no quotes needed on 3.14+
        self.parent = parent

def total(prices: dict[str, float]) -> float:
    return sum(prices.values())
```

指引：

- 使用內建泛型（`list[int]`、`dict[str, int]`）及 `X | None`，而非 `typing.List` / `Optional`。
- 從 `collections.abc` 匯入抽象型別（`Iterable`、`Mapping`、`Callable`）。
- 結構化數據應使用 `TypedDict`、`dataclass` 或 Pydantic 模型，而非單純的 `dict`。

## 虛擬環境

每個項目都應有自己的環境，避免依賴套件版本互相衝突。

```bash
python -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate
python -m pip install requests
```

使用 uv 時，`uv sync` 或 `uv run` 會替你建立及維護 `.venv`，因此手動啟用並非必要。

## pyproject.toml 及鎖定檔

`pyproject.toml` 是標準的項目檔案。`[project]` 表格由 PEP 621 定義，建置後端則由 PEP 517/518 定義。

```toml
[project]
name = "my-app"
version = "0.1.0"
requires-python = ">=3.14"
dependencies = [
    "requests>=2.34",
    "pandas>=3.1",
]

[dependency-groups]
dev = ["pytest", "ruff"]

[build-system]
requires = ["hatchling"]
build-backend = "hatchling.build"
```

- `[dependency-groups]`（PEP 735）存放只供開發使用、不會發佈的依賴套件。
- 鎖定檔會固定每個遞移依賴的版本，確保安裝可重現。PEP 751（2025 年獲接納）將 `pylock.toml` 標準化。uv 使用自己的 `uv.lock`，並可匯出 `pylock.toml`（`uv export -o pylock.toml`）；pip 則有實驗性的 `pip lock` 指令。

## 工具一覽

| 工作 | 常見選擇 | 替代方案 |
| --- | --- | --- |
| Python 版本、虛擬環境、依賴套件、鎖定檔 | [uv](./uv.md) | pip + venv、Poetry、PDM、Hatch |
| 需編譯的科學運算 / GPU 技術棧 | [conda / Miniforge / pixi](./anaconda.md) | 使用 PyPI wheel 的 uv |
| Lint 及格式化 | Ruff（`ruff check`、`ruff format`） | Flake8、Black、isort |
| 型別檢查 | mypy、Pyright | ty（Astral） |
| 測試 | pytest | unittest（標準函式庫） |
| 不安裝而直接執行 CLI 工具 | `uvx` | pipx |

uv 項目的最基本品質檢查流程：

```bash
uv add --dev ruff pytest mypy
uv run ruff check --fix .
uv run ruff format .
uv run mypy src
uv run pytest
```

## 建議的項目結構

```text
my-app/
  pyproject.toml
  uv.lock
  .python-version
  src/
    my_app/
      __init__.py
      main.py
  tests/
    test_main.py
```

`src/` 結構可以防止測試意外地從工作目錄匯入套件。

## 常見陷阱

- 把套件安裝到系統 Python。請使用虛擬環境；不少 Linux 發行版會阻止這樣做（PEP 668「externally managed environment」）。
- 可變的預設參數（`def f(x=[])`）：該 list 會在多次呼叫之間共用。應使用 `None` 並在函式內建立。
- 舊程式碼依賴平台預設編碼：Python 3.15 預設使用 UTF-8，可能會改變為舊 Windows 環境編寫的程式碼的行為。
- 以為自由執行緒建置一定更快：單執行緒程式碼可能更慢，而且部分 C 擴充模組尚未相容。
- 完全不固定版本：沒有鎖定檔的話，數個月後重新安裝可能會拉入有破壞性變更的版本。

## 下一步閱讀

| 頁面 | 閱讀目的 |
| --- | --- |
| [uv](./uv.md) | 快速管理項目、依賴套件及 Python 版本 |
| [Anaconda / conda](./anaconda.md) | conda、Miniforge、pixi 及 Anaconda 授權 |
| [Django](./django.md) | 附 ORM 及管理後台的全端 Web 框架 |
| [Flask](./flask.md) | 精簡的 WSGI Web 框架 |
| [FastAPI](./fastapi.md) | 以 Pydantic 建構具型別的非同步 API |
| [pandas](./pandas.md) | 表格數據分析 |
| [Requests](./requests.md) | 同步 HTTP 用戶端 |

## 參考資料

- [Python downloads](https://www.python.org/downloads/)
- [Status of Python versions](https://devguide.python.org/versions/)
- [What's new in Python 3.15](https://docs.python.org/3.15/whatsnew/3.15.html)
- [What's new in Python 3.14](https://docs.python.org/3/whatsnew/3.14.html)
- [PEP 602: Annual release cycle](https://peps.python.org/pep-0602/)
- [PEP 621: Project metadata in pyproject.toml](https://peps.python.org/pep-0621/)
- [PEP 751: pylock.toml](https://peps.python.org/pep-0751/)
- [Python typing documentation](https://typing.python.org/)
