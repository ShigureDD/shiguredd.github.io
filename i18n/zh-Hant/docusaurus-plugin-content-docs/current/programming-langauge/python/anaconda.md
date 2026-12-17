---
sidebar_position: 3
description: Anaconda Distribution、conda、Miniconda、Miniforge、mamba 及 pixi，包括 environment.yml、常用指令及 Anaconda 授權須知。
author: ShigureDD
tags:
  - Python
  - Anaconda
  - conda
keywords:
  - anaconda vs miniforge
  - conda environment.yml
  - anaconda terms of service
  - conda vs uv
  - pixi
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# Anaconda、conda 及 Miniforge

conda 是一個跨平台的套件及環境管理工具，可以安裝任何語言的二進位套件，而不只限於 Python。因此，當項目需要連同 Python 一起使用 CUDA、MKL、GDAL、HDF5 或 R 等已編譯的函式庫時，它就很有用。如果你需要的所有套件都能以 wheel 形式從 PyPI 取得，[uv](./uv.md) 通常更簡單、更快。

這些名稱很容易混淆：

| 名稱 | 是甚麼 | 預設 channel |
| --- | --- | --- |
| conda | 開源套件管理工具（BSD 授權） | 視乎安裝程式 |
| Anaconda Distribution | Anaconda, Inc. 推出的大型安裝程式，包含 conda、Python 及數百個套件，另附 Anaconda Navigator | `defaults`（Anaconda 套件庫） |
| Miniconda | Anaconda, Inc. 推出的精簡安裝程式：只有 conda 及 Python | `defaults` |
| Miniforge | conda-forge 社群推出的精簡安裝程式：conda 及 mamba | `conda-forge` |
| conda-forge | 由社群維護的套件 channel | 不適用 |
| mamba | 以 C++ 重新實作、速度更快的 conda CLI | 使用你的 channel 設定 |
| pixi | 以 conda 套件為基礎、以項目為單位的管理工具（Rust，由 prefix.dev 開發） | `conda-forge` |

Mambaforge 已退役，由 Miniforge 取代；Miniforge 自 2023 年起已內附 mamba。

## 目前版本

| 項目 | 數值 |
| --- | --- |
| conda | 26.x 系列（CalVer `YY.M.patch`）；26.10.0 更改了預設求解器 |
| 預設求解器 | 自 conda 26.10.0 起為 `conda-rattler-solver`；`libmamba` 由 23.10 至 26.9 為預設，目前仍可使用 |
| Anaconda Distribution | 2026.07-1（Python 3.14，conda 26.5.3） |
| Miniforge | 在 GitHub 上滾動發佈 |
| 發佈說明 | [conda release notes](https://docs.conda.io/projects/conda/en/stable/release-notes.html)、[Anaconda Distribution release notes](https://www.anaconda.com/docs/getting-started/anaconda/release-notes)、[Miniforge releases](https://github.com/conda-forge/miniforge/releases) |

已於 2026 年 12 月對照官方文件核實。

如果遇到退化問題，可以按指令或永久切換求解器：

```bash
conda install --solver=libmamba numpy
conda config --set solver libmamba
```

## 安裝 Miniforge

```bash
# macOS / Linux
curl -L -O "https://github.com/conda-forge/miniforge/releases/latest/download/Miniforge3-$(uname)-$(uname -m).sh"
bash Miniforge3-$(uname)-$(uname -m).sh
```

在 Windows 上，從 [Miniforge releases 頁面](https://github.com/conda-forge/miniforge/releases) 下載 `Miniforge3-Windows-x86_64.exe`，然後使用「Miniforge Prompt」，或執行一次 `conda init powershell`。

## 常用指令

```bash
conda create -n data python=3.14 numpy pandas    # new environment
conda activate data
conda install -c conda-forge pyarrow             # add packages
conda update --all
conda list                                       # packages in the active env
conda env list                                   # all environments
conda remove -n data --all                       # delete an environment
conda clean --all                                # free package cache space

conda config --show channels
conda config --add channels conda-forge
conda config --set channel_priority strict
```

如果你偏好 `mamba`，它接受相同的子指令（`mamba create`、`mamba install`）。

## environment.yml

```yaml
name: data
channels:
  - conda-forge
dependencies:
  - python=3.14
  - numpy
  - pandas>=3.1
  - pyarrow
  - pip
  - pip:
      - requests>=2.34
```

```bash
conda env create -f environment.yml
conda env update -f environment.yml --prune      # apply changes, drop removed packages
conda env export --from-history > environment.yml  # only what you asked for, not every pin
```

如需跨平台的可重現鎖定，可使用 [conda-lock](https://github.com/conda/conda-lock)，或改用會自動寫入 `pixi.lock` 的 pixi。

:::warning
盡量從 conda channel 安裝套件，最後才加入 pip 套件。先用 pip 安裝到 conda 環境，再安裝更多 conda 套件，可能會覆寫檔案並破壞環境。
:::

## Anaconda 授權及 defaults channel

以下只是摘要，並非法律意見。由於條款會變更，依賴這些內容前請先閱讀最新的 [Anaconda Terms of Service](https://www.anaconda.com/legal) 及常見問題。

- conda 工具本身是開源的，可免費使用。
- 條款適用於 Anaconda 的套件庫（位於 `repo.anaconda.com` 的 `defaults` channel，例如 `pkgs/main`、`pkgs/r`、`pkgs/msys2`）及 Anaconda 的安裝程式。透過 `defaults` 使用 Miniconda 或 Anaconda Distribution 均受這些條款約束。
- 個人及僱員和承辦商少於 200 人（以整個企業集團計算）的機構可免費使用該套件庫。
- 僱員和承辦商達 200 人或以上的機構需要付費授權才能使用該套件庫，除非符合豁免條件。
- 獲認可的教育機構在以課程為本的教學及學習用途上獲得豁免。這些機構的其他用途可能仍受標準規則約束。
- 來自 conda-forge 及其他社群 channel 的套件按各自的開源授權發佈，不受 Anaconda 套件庫條款約束。
- 近期的 Miniconda 及 Anaconda 安裝程式內含 `conda-anaconda-tos` 外掛，會要求你逐個 channel 接受條款（`conda tos accept`、`conda tos view`）。在 CI 中設定 `CI=true` 時，它可以自動接受。

想避免使用 `defaults` channel 的機構，通常會安裝 Miniforge（只用 conda-forge），或從現有設定中移除 `defaults`：

```bash
conda config --remove channels defaults
conda config --add channels conda-forge
conda config --set channel_priority strict
conda config --show channels      # verify defaults is gone
```

同時檢查 `~/.condarc`、環境內的 `.condarc` 檔案及 `environment.yml` 檔案中是否有 `defaults` 項目。

## pixi

pixi 以鎖定檔及內建的工作執行器，管理來自 conda-forge 及 PyPI 的項目環境，做法類似 uv，但 uv 只處理 PyPI。

```bash
pixi init my-project                 # creates pixi.toml (use --format pyproject for pyproject.toml)
cd my-project
pixi add python=3.14 numpy pandas    # conda packages
pixi add --pypi requests             # PyPI packages
pixi run python -c "import pandas; print(pandas.__version__)"
```

```toml
# pixi.toml (excerpt)
[tasks]
test = "pytest"
```

可以用 `curl -fsSL https://pixi.sh/install.sh | sh`、`winget install prefix-dev.pixi` 或 `brew install pixi` 安裝。

## 何時選擇 conda 或 uv

| 情況 | 較合適 |
| --- | --- |
| 純 Python 的 Web 應用程式、CLI 或函式庫 | uv |
| 所有套件都有 PyPI wheel，包括 PyTorch | uv |
| 需要在同一環境中使用非 Python 二進位檔（CUDA toolkit、GDAL、PROJ、編譯器、R） | conda / pixi |
| 已統一使用 conda 的共用 HPC 或研究環境 | conda |
| 想用 conda 套件，同時要有項目鎖定檔及工作 | pixi |
| 200 人或以上、沒有 Anaconda 授權的機構 | Miniforge 或 pixi（conda-forge），或 uv |

## 常見陷阱

- 在同一環境中混用 `defaults` 及 `conda-forge`，會導致求解緩慢及 ABI 衝突。請擇其一，並設定 `channel_priority strict`。
- 安裝到 `base`。保持 `base` 精簡，每個項目建立一個環境。
- 不加 `--from-history` 執行 `conda env export`，會產生平台特定的版本固定，在其他作業系統上會失敗。
- 同時啟用 conda 及 uv 的 `.venv`，會令 `PATH` 次序混亂。每個項目只用其中一種。

## 參考資料

- [conda documentation](https://docs.conda.io/projects/conda/en/stable/)
- [conda-forge documentation](https://conda-forge.org/docs/)
- [Miniforge](https://github.com/conda-forge/miniforge)
- [Anaconda legal and terms](https://www.anaconda.com/legal)
- [Anaconda Distribution release notes](https://www.anaconda.com/docs/getting-started/anaconda/release-notes)
- [pixi documentation](https://pixi.sh/)
- [conda-lock](https://github.com/conda/conda-lock)
