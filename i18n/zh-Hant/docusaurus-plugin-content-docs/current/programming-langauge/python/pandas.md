---
sidebar_position: 7
description: 以 pandas 3.x 處理 Python 表格數據，涵蓋 DataFrame、讀寫檔案、groupby、合併、時間序列、Copy-on-Write 及效能建議。
author: ShigureDD
tags:
  - Python
  - pandas
keywords:
  - pandas
  - pandas 3.0
  - DataFrame
  - Copy-on-Write
  - groupby
  - Parquet
  - PyArrow
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# pandas

pandas 是 Python 處理記憶體內表格數據的標準函式庫：載入 CSV、Excel 及 Parquet 檔案、清理欄位、分組、合併及重新取樣時間序列。當你的數據可以輕鬆放入 RAM，而且你想要最廣泛的生態系統支援（繪圖、scikit-learn、Jupyter、資料庫驅動程式）時，就應選用它。如果數據有好幾 GB、你想要惰性查詢規劃，或單執行緒效能成為瓶頸，可考慮 Polars 或 DuckDB。

## 目前版本

| 項目 | 數值 |
| --- | --- |
| 最新發佈系列 | pandas 3.1.x（3.1.0 於 2026-10-22 發佈） |
| 上一個主要版本 | pandas 3.0.0（於 2026-01-21 發佈） |
| 最低 Python 版本 | 3.11 |
| NumPy 要求（3.1） | NumPy 2.0 或更新版本 |
| PyArrow | 可選但建議安裝（3.1 最低要求 16.0.0） |

已於 2026 年 12 月對照官方文件核實。

:::warning
pandas 3.0 是一個有破壞性變更的版本。Copy-on-Write 是唯一模式，鏈式賦值不再修改原本的 DataFrame，而文字欄位預設使用專用的 `str` dtype。如果你從 1.x 或 2.x 升級，請先升級到 pandas 2.3，修正所有棄用警告，然後再升級。
:::

## 安裝

使用 [uv](./uv.md)：

```bash
uv add pandas pyarrow
uv add openpyxl   # only if you read or write .xlsx files
```

使用 pip 或 [conda](./anaconda.md)：

```bash
pip install "pandas[pyarrow]"
conda install -c conda-forge pandas pyarrow
```

PyArrow 並非必要，但安裝後 pandas 會使用以 Arrow 為後端的字串，Parquet 讀寫亦會更快。

## Series 及 DataFrame 基礎

```python
import pandas as pd

s = pd.Series([3, 1, 4], index=["a", "b", "c"], name="score")

df = pd.DataFrame(
    {
        "city": ["Hong Kong", "Singapore", "Tokyo"],
        "population_m": [7.5, 5.9, 14.0],
        "founded": [1841, 1819, 1457],
    }
)

print(df.dtypes)      # city is the str dtype in pandas 3
print(df.describe())  # summary stats for numeric columns
print(df.head(2))
```

`Series` 是帶標籤的一維陣列。`DataFrame` 是一組共用同一個索引的 Series。

## 讀取及寫入檔案

```python
orders = pd.read_csv(
    "orders.csv",
    usecols=["order_id", "customer", "amount", "created_at"],
    dtype={"order_id": "int64", "customer": "category"},
    parse_dates=["created_at"],
)

orders.to_parquet("orders.parquet", index=False)   # needs pyarrow
again = pd.read_parquet("orders.parquet", columns=["customer", "amount"])

sheet = pd.read_excel("budget.xlsx", sheet_name="2026")  # needs openpyxl
sheet.to_excel("budget_clean.xlsx", index=False)
```

中間數據應優先使用 Parquet 而非 CSV：它會保留 dtype、經過壓縮，並支援只讀取部分欄位。

## 用 loc 及 iloc 選取數據

```python
df.loc[df["population_m"] > 6, ["city", "population_m"]]  # label based
df.iloc[0:2, 0]                                            # position based
df.loc[df["city"] == "Tokyo", "population_m"] = 14.1       # assign in one step
df.query("founded < 1800 and population_m > 5")
```

賦值時一律透過單一次 `.loc[...]` 呼叫進行。在 Copy-on-Write 下，`df[mask]["col"] = value` 只會更新一個臨時副本，`df` 保持不變。

## groupby 及聚合

```python
summary = (
    orders.groupby("customer", observed=True)
    .agg(
        orders=("order_id", "count"),
        revenue=("amount", "sum"),
        avg_order=("amount", "mean"),
    )
    .sort_values("revenue", ascending=False)
)

orders["share_of_customer"] = orders["amount"] / orders.groupby("customer", observed=True)[
    "amount"
].transform("sum")
```

具名聚合（`new_name=(column, func)`）會產生扁平、易讀的欄位名稱。當你需要結果與原本的列對齊時，請使用 `transform`。

## merge 及 join

```python
customers = pd.DataFrame({"customer": ["acme", "globex"], "region": ["APAC", "EMEA"]})

enriched = orders.merge(
    customers,
    on="customer",
    how="left",
    validate="many_to_one",  # raises if customers has duplicate keys
    indicator=True,          # adds a _merge column showing match status
)

unmatched = enriched[enriched["_merge"] == "left_only"]
```

`validate` 可以捕捉因重複鍵而意外令列數暴增的情況。`pd.concat([a, b], ignore_index=True)` 會把多個 DataFrame 垂直堆疊。

## 時間序列

```python
ts = orders.set_index("created_at").sort_index()

daily = ts["amount"].resample("D").sum()
monthly = ts["amount"].resample("ME").sum()       # month end
rolling_7d = daily.rolling(7, min_periods=1).mean()

ts.index = ts.index.tz_localize("UTC").tz_convert("Asia/Hong_Kong")
```

頻率別名在 2.x 系列中有所改變：月底用 `"ME"`，小時用 `"h"`，分鐘用 `"min"`。在 pandas 3 中，預設的 datetime 解析度會跟隨輸入（Python `datetime` 物件為微秒），而不再一律是納秒；時區則使用標準函式庫的 `zoneinfo` 模組。

## 方法鏈

pandas 3.0 新增了 `pd.col()`，可以在 `assign` 內引用欄位而無需 lambda：

```python
result = (
    pd.read_parquet("orders.parquet")
    .assign(
        amount_hkd=pd.col("amount") * 7.8,
        is_large=pd.col("amount") > 1000,
    )
    .loc[lambda d: d["is_large"]]
    .groupby("customer", observed=True)["amount_hkd"]
    .sum()
    .reset_index()
)
```

方法鏈由上而下閱讀，並避免出現只修改了一半的中間變數。pandas 3.1 亦新增了 `DataFrame.select()`，用於在方法鏈中選取欄位；其簽名請參閱 3.1.0 發佈說明。

## 效能建議

- 向量化：使用欄位運算、`.str`、`.dt` 及 `np.where`，而非配合 Python 函式的 `apply` 或逐列迴圈。
- 少載入一些：傳入 `usecols`、`dtype` 及 `columns`（Parquet），讓用不到的數據根本不會進入記憶體。
- 國家或狀態等低基數的文字欄位，請使用 `category` dtype。
- 安裝 PyArrow，讓字串欄位以 Arrow 為後端；亦可考慮在讀取函式中使用 `dtype_backend="pyarrow"`，全面使用可為空值的 Arrow 型別。
- 用 `df.memory_usage(deep=True)` 檢查記憶體用量。
- 如果在單一機器上流程仍然很慢，可嘗試在該步驟使用 Polars 或 DuckDB，再用 `to_pandas()` 轉換回來。

## 陷阱

- **SettingWithCopyWarning 已經消失。** 舊程式碼依賴這個警告來標示鏈式賦值。pandas 3 移除了這個警告，因為 Copy-on-Write 令行為變得可預測：每個衍生物件的行為都等同副本，而 `df["a"][0] = 1` 不會對 `df` 產生任何影響，也不會有提示。
- **文字 dtype 檢查。** 測試 `df["col"].dtype == object` 的程式碼會出錯，因為文字現在是 `str`。請使用 `pd.api.types.is_string_dtype()`。
- **inplace 習慣。** `inplace=True` 甚少能節省記憶體，並不建議使用；請改為重新賦值結果。
- **索引對齊。** 兩個 Series 之間的運算會按索引標籤對齊，因此索引不一致會產生 `NaN`。如果你想按位置對齊，請呼叫 `reset_index(drop=True)`。
- **已移除的 API。** 所有在 2.x 中棄用的功能都已在 3.0 移除。升級前，請在 pandas 2.3 上以「警告視為錯誤」的方式執行測試套件。

## pandas 與 Polars 比較

| 方面 | pandas 3.x | Polars |
| --- | --- | --- |
| 執行方式 | 即時執行，大多為單執行緒 | 即時或惰性執行，多執行緒 |
| 索引 | 帶標籤的列索引 | 沒有索引 |
| 記憶體模型 | NumPy 及可選的 Arrow | 原生 Arrow |
| 生態系統 | 最廣泛（scikit-learn、statsmodels、繪圖） | 持續增長；可輕鬆轉換為 pandas |
| 最適合 | 互動式分析、中等規模數據、與其他函式庫互通 | 大型檔案、繁重轉換、ETL 流程 |

## 參考資料

- [pandas documentation](https://pandas.pydata.org/docs/)
- [What's new in 3.0.0](https://pandas.pydata.org/docs/whatsnew/v3.0.0.html)
- [What's new in 3.1.0](https://pandas.pydata.org/docs/whatsnew/v3.1.0.html)
- [Copy-on-Write user guide](https://pandas.pydata.org/docs/user_guide/copy_on_write.html)
- [pandas on PyPI](https://pypi.org/project/pandas/)
- [Python overview](./overview.md)
