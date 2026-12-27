---
sidebar_position: 9
description: "SQL Server 中 NULL 與三值邏輯的運作方式：TRUE、FALSE 與 UNKNOWN 真值表、IS NULL 與 IS DISTINCT FROM、子查詢含 NULL 時 NOT IN 為何不傳回任何資料列、ALL 與 CASE 的陷阱、彙總函數與 COUNT、ISNULL 與 COALESCE 的分別，以及排序、分組與唯一條件約束。"
author: ShigureDD
tags:
  - SQL Server
  - Database
  - T-SQL
keywords:
  - sql null
  - three-valued logic
  - sql unknown
  - not in null
  - not exists vs not in
  - is distinct from
  - ansi_nulls
  - count(*) vs count(column)
  - isnull vs coalesce
last_update:
  date: 2026/12/27 GMT+8
  author: ShigureDD
---

# SQL Server 的 NULL 與三值邏輯

大多數程式語言只有兩個真值。SQL 有三個：TRUE、FALSE 與 UNKNOWN。只要 NULL 參與比較，就會出現第三個真值。有一類錯誤正是由此而來：查詢執行時沒有任何錯誤，卻傳回錯誤的資料列。最典型的例子是 `NOT IN` 查詢突然不傳回任何結果。

本文整理相關規則與陷阱，並附上 T-SQL 範例。內容以一篇中文整理文章為基礎（連結見參考資料），已更正其中的錯誤，並逐條對照 Microsoft 文件核實。

相關筆記：

- [SQL Server 概覽](./overview.md)，介紹引擎基礎、索引及隔離等級。
- [效能調校](./performance-tuning.md)。由 `NOT IN` 改寫為 `NOT EXISTS` 不但改變結果，也會改變執行計劃。

## NULL 是標記，UNKNOWN 是真值 {#null-is-a-marker-unknown-is-a-truth-value}

這兩個詞必須分清楚。

- **NULL** 標記缺少的值。Microsoft 將其描述為「值未知」，涵蓋未知、不適用或尚未輸入的資料。NULL 不是零，也不是空字串。
- **UNKNOWN** 是述詞的結果。當 `Phone` 為 NULL 時，`Phone = '555-0100'` 傳回 UNKNOWN，因為無人能判斷一個缺少的值是否等於某個值。

兩個 NULL 之間亦不相等。`NULL = NULL` 的結果是 UNKNOWN，而非 TRUE。

T-SQL 沒有布林資料類型，也沒有 `UNKNOWN` 常值。不能寫成 `WHERE Phone = UNKNOWN`。UNKNOWN 只會作為述詞的結果出現。

## 真值表 {#truth-tables}

AND 傳回「最差」的結果。FALSE 優先於 UNKNOWN，UNKNOWN 優先於 TRUE。

| AND | TRUE | UNKNOWN | FALSE |
| --- | --- | --- | --- |
| **TRUE** | TRUE | UNKNOWN | FALSE |
| **UNKNOWN** | UNKNOWN | UNKNOWN | FALSE |
| **FALSE** | FALSE | FALSE | FALSE |

OR 傳回「最好」的結果。TRUE 優先於 UNKNOWN，UNKNOWN 優先於 FALSE。

| OR | TRUE | UNKNOWN | FALSE |
| --- | --- | --- | --- |
| **TRUE** | TRUE | TRUE | TRUE |
| **UNKNOWN** | TRUE | UNKNOWN | UNKNOWN |
| **FALSE** | TRUE | UNKNOWN | FALSE |

NOT 不會改變 UNKNOWN。

| x | NOT x |
| --- | --- |
| TRUE | FALSE |
| UNKNOWN | UNKNOWN |
| FALSE | TRUE |

:::note 常見的錯誤說法
部分整理文章指「OR 運算只要一邊是 UNKNOWN，結果就一定是 UNKNOWN」。這個說法不正確。`TRUE OR UNKNOWN` 的結果是 TRUE。只有 `FALSE OR UNKNOWN` 與 `UNKNOWN OR UNKNOWN` 才會維持 UNKNOWN。
:::

## 篩選保留 TRUE，條件約束拒絕 FALSE {#filters-keep-true-constraints-reject-false}

不同子句對 UNKNOWN 的處理方式不同，大部分意外都源於此。

- `WHERE`、`HAVING`、`ON`、`IF` 與 `WHILE` 只對 TRUE 生效。述詞結果為 UNKNOWN 的資料列，會與 FALSE 的資料列一樣被捨棄。
- `CHECK` 條件約束只拒絕 FALSE。檢查結果為 UNKNOWN 的資料列會被接受。

```sql
CREATE TABLE sales.Discounts
(
    DiscountID int IDENTITY PRIMARY KEY,
    Rate       decimal(4, 2) NULL,
    CONSTRAINT CK_Discounts_Rate CHECK (Rate BETWEEN 0 AND 0.5)
);

INSERT INTO sales.Discounts (Rate) VALUES (NULL);  -- succeeds: the check is UNKNOWN
INSERT INTO sales.Discounts (Rate) VALUES (0.9);   -- fails: the check is FALSE
```

如果 NULL 不應通過，就要明確表達，在資料行加上 `NOT NULL`，或在檢查條件中寫上 `Rate IS NOT NULL AND ...`。

## 與 NULL 比較 {#comparing-with-null}

### IS NULL 與 IS NOT NULL {#is-null-and-is-not-null}

任何一邊為 NULL 時，比較運算子都會傳回 UNKNOWN。測試 NULL 應使用 `IS NULL` 或 `IS NOT NULL`，兩者一定傳回 TRUE 或 FALSE。

```sql
-- Returns no rows, even if some customers have no phone number.
SELECT CustomerID FROM sales.Customers WHERE Phone = NULL;

-- Correct.
SELECT CustomerID FROM sales.Customers WHERE Phone IS NULL;
```

以往 `SET ANSI_NULLS OFF` 會令 `= NULL` 的行為與 `IS NULL` 相同。此設定已被取代，自 SQL Server 2017 起 `ANSI_NULLS` 一律為 ON。索引檢視表、計算資料行上的索引及分散式查詢亦要求此設定為 ON。切勿依賴舊有行為。

### 否定無法涵蓋 NULL {#negation-does-not-catch-null}

輸入為 NULL 時，`<>` 與 `NOT` 都會傳回 UNKNOWN，因此含 NULL 的資料列會在「排除某值」的查詢中消失。

```sql
-- Misses customers whose Status is NULL.
SELECT CustomerID FROM sales.Customers WHERE Status <> 'Closed';

-- Includes them.
SELECT CustomerID FROM sales.Customers WHERE Status <> 'Closed' OR Status IS NULL;
```

### IS [NOT] DISTINCT FROM {#is-not-distinct-from}

SQL Server 2022 新增了 `IS DISTINCT FROM` 與 `IS NOT DISTINCT FROM`。兩者將 NULL 視為可比較的值，一定傳回 TRUE 或 FALSE。兩個 NULL 被視為「並無不同」。

```sql
-- Rows where the shipping and billing country differ, counting NULL versus a value as a difference.
SELECT OrderID
FROM sales.Orders
WHERE ShipCountry IS DISTINCT FROM BillCountry;
```

在較舊的版本中，需要完整寫出條件。

```sql
WHERE ShipCountry <> BillCountry
   OR (ShipCountry IS NULL AND BillCountry IS NOT NULL)
   OR (ShipCountry IS NOT NULL AND BillCountry IS NULL)
```

這在變更偵測中最為重要，例如在執行 `UPDATE` 之前比較暫存資料列與目標資料列。

## CASE 與 NULL {#case-and-null}

簡單 `CASE` 以 `=` 比較，因此 `WHEN NULL` 分支永遠不會符合。

```sql
-- Wrong: the NULL branch is dead code. NULL rows fall through to ELSE (or NULL).
SELECT CASE Priority
           WHEN 1    THEN 'High'
           WHEN NULL THEN 'Not set'
       END
FROM sales.Tickets;

-- Right: use a searched CASE.
SELECT CASE
           WHEN Priority = 1     THEN 'High'
           WHEN Priority IS NULL THEN 'Not set'
       END
FROM sales.Tickets;
```

當沒有任何分支為 TRUE 而又沒有 `ELSE` 時，`CASE` 傳回 NULL。應加上明確的 `ELSE`，讓讀者清楚其餘情況的處理方式。

## NOT IN 與 NOT EXISTS 的分別 {#not-in-versus-not-exists}

作肯定測試時，`IN` 與 `EXISTS` 可以互換，但兩者的否定形式不可互換。只要 `NOT IN` 的子查詢傳回一個 NULL，整個查詢便不會傳回任何資料列。

```sql
-- Customers with no orders. Returns nothing if any Orders.CustomerID is NULL.
SELECT c.CustomerID
FROM sales.Customers AS c
WHERE c.CustomerID NOT IN (SELECT o.CustomerID FROM sales.Orders AS o);
```

展開述詞便可看出原因。`5 NOT IN (1, 2, NULL)` 即 `5 <> 1 AND 5 <> 2 AND 5 <> NULL`，亦即 `TRUE AND TRUE AND UNKNOWN`，結果是 UNKNOWN，該資料列被捨棄。沒有任何值能令此述詞成為 TRUE，因此所有資料列都被捨棄。

`EXISTS` 只檢查子查詢是否傳回資料列。它只會傳回 TRUE 或 FALSE，不會傳回 UNKNOWN，因此 `NOT EXISTS` 的行為符合預期。

```sql
SELECT c.CustomerID
FROM sales.Customers AS c
WHERE NOT EXISTS (SELECT 1 FROM sales.Orders AS o WHERE o.CustomerID = c.CustomerID);
```

如要保留 `NOT IN`，應在子查詢加上 `WHERE o.CustomerID IS NOT NULL`。真正的解決方法是在該資料行加上 `NOT NULL` 條件約束。這亦可能令最佳化工具產生較簡單的執行計劃，但此點屬推論，未經量度。

常值清單亦有同樣的陷阱。`WHERE Region NOT IN ('North', NULL)` 永遠不會傳回任何資料列。

## ALL、ANY 與 NULL {#all-any-and-null}

`x > ALL (subquery)` 是 `x > v1 AND x > v2 AND ...` 的簡寫。子查詢中只要有一個 NULL，整個述詞最多只能是 UNKNOWN，因此篩選不會傳回任何結果。

```sql
-- 1. The subquery returns 22, 23 and NULL.
SELECT * FROM sales.Students WHERE Age < ALL (SELECT Age FROM sales.Teachers);

-- 2. Rewrite ALL as AND.
--    (Age < 22) AND (Age < 23) AND (Age < NULL)

-- 3. Age < NULL is UNKNOWN, so the best case is TRUE AND TRUE AND UNKNOWN = UNKNOWN.
--    No row passes.
```

`ANY` 與 `SOME` 是 OR 形式。清單中的 NULL 不會阻止符合，因為 `TRUE OR UNKNOWN` 的結果是 TRUE，但它可能把「不符合」變成 UNKNOWN。

子查詢為空時，情況恰好相反。`x > ALL (空集合)` 對每一資料列都是 TRUE，而 `x > ANY (空集合)` 則是 FALSE。這是由零個項目的 AND 與 OR 定義推論而來，本文未經重新測試。

穩妥的做法與 `NOT IN` 相同：從子查詢中篩走 NULL，或改用 `MAX`、`MIN` 或 `NOT EXISTS` 重寫。

## 彙總函數與 NULL {#aggregates-and-null}

除 `COUNT(*)` 外，所有彙總函數都會忽略 NULL 輸入。

| 運算式 | 計算內容 |
| --- | --- |
| `COUNT(*)` | 所有資料列，包括所有資料行皆為 NULL 的資料列。 |
| `COUNT(Phone)` | `Phone` 不為 NULL 的資料列。 |
| `COUNT(DISTINCT Phone)` | 相異的非 NULL 值。 |
| `SUM(Amount)`、`AVG(Amount)` | 只計算非 NULL 值。 |

`AVG` 以非 NULL 值的數目作除數，而非資料列數目。如缺少的金額應當作零計算，應寫成 `AVG(ISNULL(Amount, 0))`，並以註解說明。

輸入為空時，`COUNT` 傳回 0，而 `SUM`、`AVG`、`MIN` 與 `MAX` 傳回 NULL。這是標準 SQL 的行為，但下列引用的 Microsoft 彙總函數頁面並未明確說明。呼叫端預期得到數字時，應包裝結果。

```sql
SELECT ISNULL(SUM(Amount), 0) AS Total
FROM sales.Payments
WHERE PaidOn >= '2026-12-01' AND PaidOn < '2027-01-01';
```

## ISNULL 與 COALESCE 的分別 {#isnull-versus-coalesce}

兩者都用於取代 NULL，但有幾項重要分別。

| | `ISNULL(a, b)` | `COALESCE(a, b, ...)` |
| --- | --- | --- |
| 引數 | 剛好兩個 | 兩個或以上 |
| 結果類型 | 第一個引數的類型 | 所有引數中優先順序最高的類型 |
| 求值 | 一次 | 改寫為 `CASE`，引數可能執行多於一次 |
| 標準 | 只限 T-SQL | ISO SQL |

類型規則會導致無聲截斷。

```sql
DECLARE @code varchar(3) = NULL;
SELECT ISNULL(@code, 'UNKNOWN');    -- 'UNK': the result is varchar(3)
SELECT COALESCE(@code, 'UNKNOWN');  -- 'UNKNOWN'
```

求值規則在使用子查詢時尤其重要。`COALESCE((SELECT ...), 0)` 可能執行子查詢兩次，在 READ COMMITTED 下，兩次執行可能看到不同的資料。

## 字串、排序、分組與唯一性 {#strings-sorting-grouping-and-uniqueness}

- **串連。** `'abc' + NULL` 的結果是 NULL。`CONCAT('abc', NULL)` 的結果是 `'abc'`，因為 `CONCAT` 會把 NULL 轉換為空字串。自 SQL Server 2017 起，`CONCAT_NULL_YIELDS_NULL` 一律為 ON。
- **ORDER BY。** SQL Server 將 NULL 視為最小的值。遞增排序時 NULL 排在最前，遞減排序時排在最後。SQL Server 沒有 `NULLS FIRST` 或 `NULLS LAST` 子句，如需調整位置，可先以 `CASE WHEN col IS NULL THEN 1 ELSE 0 END` 排序。
- **GROUP BY 與 DISTINCT。** 所有 NULL 歸入同一組，儘管 `NULL = NULL` 並不為 TRUE。
- **UNIQUE 條件約束。** 在 `UNIQUE` 條件約束中，SQL Server 每個資料行只容許一個 NULL，部分其他資料庫則容許多個。如要容許多個 NULL，同時保持非 NULL 值唯一，可使用篩選的唯一索引。

```sql
CREATE UNIQUE NONCLUSTERED INDEX UX_Customers_TaxID
ON sales.Customers (TaxID)
WHERE TaxID IS NOT NULL;
```

篩選條件不能加在 `UNIQUE` 條件約束本身，只能加在具有 `UNIQUE` 屬性的索引上。

## 設計建議 {#design-advice}

原文主張盡量避免使用 NULL，分兩步考慮。

1. 先考慮該資料行能否設定合理的預設值。
2. 只有在無法設定任何合理預設值時，才容許 NULL。

這是合理的規則，但有一點需要注意（此為筆者意見，並無出處）。預設值不可失實。以 `0` 代表未知價格，或以 `1900-01-01` 代表未知出生日期，比 NULL 更差，因為所有報表都會把猜測當作事實。應以 `NOT NULL` 配合真實的預設值，例如 `CreatedAt DEFAULT SYSUTCDATETIME()` 或 `IsActive DEFAULT 1`，並把 NULL 留給確實缺少的值。

## 檢查清單 {#checklist}

- [ ] 切勿寫 `= NULL` 或 `<> NULL`。應使用 `IS [NOT] NULL` 或 `IS [NOT] DISTINCT FROM`。
- [ ] 子查詢應優先使用 `NOT EXISTS` 而非 `NOT IN`，或從子查詢中篩走 NULL。
- [ ] 檢查 `ALL` 子查詢是否含 NULL，以及子查詢為空的情況。
- [ ] 分支需要測試 NULL 時，使用搜尋 `CASE`，並加上 `ELSE`。
- [ ] 記住 `<>` 與 `NOT` 會捨棄含 NULL 的資料列。
- [ ] 清楚需要的是 `COUNT(*)` 還是 `COUNT(column)`，以及 `AVG` 是否應略過 NULL。
- [ ] 輸入可能為空時，包裝 `SUM`、`MIN`、`MAX` 與 `AVG` 的結果。
- [ ] 留意 `ISNULL` 的結果類型。
- [ ] 為永不缺少的資料行加上 `NOT NULL`。

## 參考資料

- [NULL and UNKNOWN (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/language-elements/null-and-unknown-transact-sql)
- [IS [NOT] NULL (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/queries/is-null-transact-sql)
- [IS [NOT] DISTINCT FROM (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/queries/is-distinct-from-transact-sql)
- [SET ANSI_NULLS (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/statements/set-ansi-nulls-transact-sql)
- [IN (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/language-elements/in-transact-sql)
- [EXISTS (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/language-elements/exists-transact-sql)
- [ALL (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/language-elements/all-transact-sql)
- [SOME | ANY (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/language-elements/some-any-transact-sql)
- [CASE (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/language-elements/case-transact-sql)
- [Aggregate functions (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/functions/aggregate-functions-transact-sql)
- [COUNT (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/functions/count-transact-sql)
- [COALESCE (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/language-elements/coalesce-transact-sql)
- [ISNULL (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/functions/isnull-transact-sql)
- [CONCAT (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/functions/concat-transact-sql)
- [SET CONCAT_NULL_YIELDS_NULL (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/statements/set-concat-null-yields-null-transact-sql)
- [ORDER BY clause (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/queries/select-order-by-clause-transact-sql)
- [GROUP BY (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/queries/select-group-by-transact-sql)
- [Unique constraints and check constraints](https://learn.microsoft.com/en-us/sql/relational-databases/tables/unique-constraints-and-check-constraints)
- [Create filtered indexes](https://learn.microsoft.com/en-us/sql/relational-databases/indexes/create-filtered-indexes)
- [SQL总复习三：true、false、unknown 和 null (AI大胜, cnblogs, community, Chinese)](https://www.cnblogs.com/idasheng/p/15425110.html)
