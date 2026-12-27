---
sidebar_position: 6
description: "如何在 SQL Server 上做會計對帳：銀行月結單與現金帳的配對、以 DECIMAL 金額及 ISO 4217 貨幣設計的 T-SQL 資料模型、camt.053、MT940 及 CSV 匯入、由嚴到寬的配對規則、例外項目與銀行對帳結餘平衡驗證、用於審計的 ledger 及 temporal 資料表，以及排程。"
author: ShigureDD
tags:
  - SQL Server
  - Database
  - Finance
keywords:
  - financial reconciliation sql server
  - bank reconciliation t-sql
  - camt.053 sql server xml
  - mt940
  - decimal vs money vs float
  - ledger tables
  - temporal tables
  - matching rules
last_update:
  date: 2026/12/25 GMT+8
  author: ShigureDD
---

# 以 SQL Server 進行財務對帳

財務對帳證明兩套會計紀錄一致，並解釋每一項不一致的地方。最典型的例子是銀行對帳：把某個帳戶的銀行月結單與總帳（GL）中的現金帳戶比較。財務對帳和技術上的複製核對不同，它預期會有差異，例如銀行尚未兌現的支票，它的工作是把差異分類、計算帳齡，並取得簽核。

本文以 Contoso 為例，在 SQL Server 上建立一套銀行對帳：資料表、月結單匯入、配對規則、例外報告、結餘平衡驗證，以及相關的控制措施。同一套設計也適用於下一節列出的其他對帳類型。如要檢查複本或遷移目標是否與來源持有相同資料，請參閱[資料核對](/docs/sql-server/data-reconciliation)。

:::note
本文的 T-SQL 依照 Microsoft Learn 的語法編寫，未曾在生產系統上執行。請先在測試環境試用。控制措施一節描述的是一般做法，並非會計、審計或法律意見。實際要求由你的核數師及所採用的會計準則決定。
:::

## 財務對帳涵蓋甚麼

| 對帳類型 | A 方 | B 方 | 常用配對鍵 |
| --- | --- | --- | --- |
| 銀行 | 銀行月結單（camt.053、MT940 或 CSV） | 總帳中的現金帳戶 | 付款參考編號、金額、日期 |
| 明細帳對總帳 | 應收帳款或應付帳款明細帳 | 總帳中的統制帳戶 | 先比較帳戶及期間總額，再比較單據 |
| 集團內公司往來 | Contoso HK 應收 Contoso SG 的款項 | Contoso SG 應付 Contoso HK 的款項 | 集團內發票編號及貨幣 |
| 支付處理商 | 信用卡處理商結算報告 | 訂單及收款 | 訂單 ID、結算批次、手續費 |
| 資產負債表帳戶 | 該帳戶的總帳結餘 | 支持明細表，例如預付款項清單 | 帳戶及期間 |

每種類型都依循相同流程：

```mermaid
flowchart LR
  A["Import statement or source file"] --> B["Normalize: sign, currency, dates"]
  B --> C["Match: strict rules first, then looser rules"]
  C --> D["Classify open items as exceptions"]
  D --> E["Prepare: tie out the balances"]
  E --> F["Review and sign off"]
  F --> G["Post adjustments in the GL"]
  G -. "next run" .-> C
```

本文其餘部分以銀行對帳為例，因為它涉及最多環節：外部文件格式、時間差異，以及一條必須平衡至零的公式。

## 資料模型

### 金額、貨幣與日期

以 `DECIMAL(19,4)` 儲存金額：

- `decimal` 是精確數值類型。`DECIMAL(19,4)` 提供小數點前 15 位及小數點後 4 位，佔用 9 bytes（精度 10 至 19）。
- `float` 和 `real` 是近似數值類型。其範圍內並非每個數值都能精確表示，因此加總會出現偏差，`Amount = Amount` 這類比較也會失敗。切勿用於金額。
- `money` 精確至小數點後四位，但 Microsoft Learn 警告它在計算中可能因截斷而產生捨入誤差，並建議數值需用於計算時改用至少有四位小數的 `decimal`。`money` 亦不儲存貨幣。
- 乘法和除法會改變結果的精度與小數位數。結果精度上限為 38，SQL Server 可能為此減少小數位數，部分情況下會減至 6。進行貨幣換算時，把匯率存放在獨立欄位，並把結果 `ROUND` 至目標貨幣的最小單位。

在每個金額旁以 `CHAR(3)` 儲存 ISO 4217 三字母貨幣代碼，並保留一個代碼參考表。ISO 4217 亦為每種貨幣定義最小單位：根據 ISO 4217 維護機構 SIX 發佈的 List One 文件，HKD 為 2，JPY 為 0，BHD 為 3。四位小數足以涵蓋全部。

兩方使用同一套正負號慣例：正數表示款項存入銀行帳戶。camt.053 中 `CdtDbtInd` 為 `CRDT` 的項目為正數，`DBIT` 為負數；在總帳中，現金帳戶的借方為正數。使用帶正負號的金額，`SUM` 可以直接運作，毋須分開借方和貸方欄位。

銀行月結單有兩個日期。記帳日（booking date）是項目過帳到帳戶的日期；起息日（value date）是資金開始計息及可用的日期。以記帳日配對，保留起息日用於利息核對和現金預測，兩者均以 `DATE` 儲存。

### 資料表

參考資料及對帳兩方的原始資料：

```sql
CREATE SCHEMA recon;
GO

CREATE TABLE recon.Currency
(
    CurrencyCode CHAR(3) NOT NULL CONSTRAINT PK_Currency PRIMARY KEY,  -- ISO 4217 alphabetic code
    NumericCode  CHAR(3) NOT NULL,
    MinorUnits   TINYINT NULL                                          -- NULL where ISO 4217 says N.A.
);

CREATE TABLE recon.ImportFile
(
    ImportFileId  INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_ImportFile PRIMARY KEY,
    SourceFormat  VARCHAR(10)   NOT NULL,  -- 'CAMT053', 'MT940', 'CSV'
    FileName      NVARCHAR(260) NOT NULL,
    FileHash      BINARY(32)    NOT NULL,  -- SHA2_256 of the raw file
    ImportedAtUtc DATETIME2(0)  NOT NULL CONSTRAINT DF_ImportFile_ImportedAt DEFAULT SYSUTCDATETIME(),
    CONSTRAINT UQ_ImportFile_FileHash UNIQUE (FileHash)
);

CREATE TABLE recon.StatementLine
(
    StatementLineId BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_StatementLine PRIMARY KEY,
    ImportFileId    INT           NOT NULL CONSTRAINT FK_StatementLine_ImportFile REFERENCES recon.ImportFile (ImportFileId),
    BankAccountId   VARCHAR(34)   NOT NULL,
    BankReference   VARCHAR(35)   NOT NULL,  -- AcctSvcrRef in camt.053
    EndToEndId      VARCHAR(35)   NULL,      -- reference Contoso sent with the payment
    BookingDate     DATE          NOT NULL,
    ValueDate       DATE          NULL,
    Amount          DECIMAL(19,4) NOT NULL,  -- positive = money into the account
    CurrencyCode    CHAR(3)       NOT NULL CONSTRAINT FK_StatementLine_Currency REFERENCES recon.Currency (CurrencyCode),
    Narrative       NVARCHAR(500) NULL,
    CONSTRAINT UQ_StatementLine_BankRef UNIQUE (BankAccountId, BankReference, BookingDate)
);

CREATE TABLE recon.StatementBalance
(
    ImportFileId  INT           NOT NULL CONSTRAINT FK_StatementBalance_ImportFile REFERENCES recon.ImportFile (ImportFileId),
    BankAccountId VARCHAR(34)   NOT NULL,
    BalanceType   VARCHAR(4)    NOT NULL,  -- OPBD, CLBD, CLAV and so on
    BalanceDate   DATE          NOT NULL,
    Amount        DECIMAL(19,4) NOT NULL,
    CurrencyCode  CHAR(3)       NOT NULL
);

CREATE TABLE recon.LedgerEntry
(
    LedgerEntryId    BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_LedgerEntry PRIMARY KEY,
    BankAccountId    VARCHAR(34)   NOT NULL,  -- bank account behind the GL cash account
    GlAccount        VARCHAR(20)   NOT NULL,
    JournalNumber    VARCHAR(20)   NOT NULL,
    PaymentReference VARCHAR(35)   NULL,
    PostingDate      DATE          NOT NULL,
    Amount           DECIMAL(19,4) NOT NULL,  -- debit to cash = positive
    CurrencyCode     CHAR(3)       NOT NULL CONSTRAINT FK_LedgerEntry_Currency REFERENCES recon.Currency (CurrencyCode),
    EntryType        VARCHAR(12)   NOT NULL,  -- 'RECEIPT', 'PAYMENT', 'CHEQUE', 'FEE', 'REVERSAL'
    ReversesEntryId  BIGINT        NULL CONSTRAINT FK_LedgerEntry_Reverses REFERENCES recon.LedgerEntry (LedgerEntryId)
);
GO
```

`recon.LedgerEntry` 是從 ERP 載入的現金帳戶明細副本。ERP 仍是正式帳簿；副本只是為了讓配對在同一個資料庫內執行。

對帳執行、配對及例外項目：

```sql
CREATE TABLE recon.ReconciliationRun
(
    RunId                INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_ReconciliationRun PRIMARY KEY,
    BankAccountId        VARCHAR(34)   NOT NULL,
    PeriodStart          DATE          NOT NULL,
    PeriodEnd            DATE          NOT NULL,
    LedgerClosingBalance DECIMAL(19,4) NULL,
    Status               VARCHAR(10)   NOT NULL CONSTRAINT DF_Run_Status DEFAULT 'OPEN',
    PreparedBy           NVARCHAR(128) NULL,
    PreparedAtUtc        DATETIME2(0)  NULL,
    ReviewedBy           NVARCHAR(128) NULL,
    ReviewedAtUtc        DATETIME2(0)  NULL,
    ValidFrom            DATETIME2 GENERATED ALWAYS AS ROW START NOT NULL,
    ValidTo              DATETIME2 GENERATED ALWAYS AS ROW END NOT NULL,
    PERIOD FOR SYSTEM_TIME (ValidFrom, ValidTo),
    CONSTRAINT UQ_Run_Period UNIQUE (BankAccountId, PeriodEnd),
    CONSTRAINT CK_Run_Status CHECK (Status IN ('OPEN', 'PREPARED', 'APPROVED')),
    CONSTRAINT CK_Run_FourEyes CHECK (ReviewedBy IS NULL OR (PreparedBy IS NOT NULL AND ReviewedBy <> PreparedBy))
)
WITH (SYSTEM_VERSIONING = ON (HISTORY_TABLE = recon.ReconciliationRunHistory));
GO

CREATE SEQUENCE recon.MatchIdSeq AS BIGINT START WITH 1 INCREMENT BY 1;
GO

CREATE TABLE recon.MatchGroup
(
    MatchId       BIGINT       NOT NULL CONSTRAINT PK_MatchGroup PRIMARY KEY,
    RunId         INT          NOT NULL CONSTRAINT FK_MatchGroup_Run REFERENCES recon.ReconciliationRun (RunId),
    BankAccountId VARCHAR(34)  NOT NULL,
    RuleCode      VARCHAR(20)  NOT NULL,  -- 'EXACT', 'TOLERANCE', 'AGGREGATE', 'MANUAL'
    MatchedBy     NVARCHAR(128) NOT NULL,
    MatchedAtUtc  DATETIME2(0) NOT NULL CONSTRAINT DF_MatchGroup_MatchedAt DEFAULT SYSUTCDATETIME()
)
WITH (LEDGER = ON (APPEND_ONLY = ON));

CREATE TABLE recon.MatchStatementLine
(
    MatchId         BIGINT NOT NULL CONSTRAINT FK_MSL_Match REFERENCES recon.MatchGroup (MatchId),
    StatementLineId BIGINT NOT NULL CONSTRAINT FK_MSL_Line REFERENCES recon.StatementLine (StatementLineId),
    CONSTRAINT PK_MatchStatementLine PRIMARY KEY (MatchId, StatementLineId)
)
WITH (LEDGER = ON (APPEND_ONLY = ON));

CREATE TABLE recon.MatchLedgerEntry
(
    MatchId       BIGINT NOT NULL CONSTRAINT FK_MLE_Match REFERENCES recon.MatchGroup (MatchId),
    LedgerEntryId BIGINT NOT NULL CONSTRAINT FK_MLE_Entry REFERENCES recon.LedgerEntry (LedgerEntryId),
    CONSTRAINT PK_MatchLedgerEntry PRIMARY KEY (MatchId, LedgerEntryId)
)
WITH (LEDGER = ON (APPEND_ONLY = ON));

CREATE TABLE recon.MatchReversal
(
    MatchId       BIGINT        NOT NULL CONSTRAINT PK_MatchReversal PRIMARY KEY
                                CONSTRAINT FK_MatchReversal_Match REFERENCES recon.MatchGroup (MatchId),
    ReversedBy    NVARCHAR(128) NOT NULL,
    ReversedAtUtc DATETIME2(0)  NOT NULL CONSTRAINT DF_MatchReversal_At DEFAULT SYSUTCDATETIME(),
    Reason        NVARCHAR(400) NOT NULL
)
WITH (LEDGER = ON (APPEND_ONLY = ON));

CREATE TABLE recon.ReconException
(
    ExceptionId     BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_ReconException PRIMARY KEY,
    RunId           INT           NOT NULL CONSTRAINT FK_ReconException_Run REFERENCES recon.ReconciliationRun (RunId),
    Side            CHAR(1)       NOT NULL CONSTRAINT CK_ReconException_Side CHECK (Side IN ('B', 'L', 'M')),  -- bank only, ledger only, match difference
    StatementLineId BIGINT        NULL,
    LedgerEntryId   BIGINT        NULL,
    MatchId         BIGINT        NULL,
    Category        VARCHAR(30)   NOT NULL,
    Amount          DECIMAL(19,4) NOT NULL,
    ItemDate        DATE          NOT NULL,
    Comment         NVARCHAR(400) NULL
);
GO
```

設計選擇：

- 配對是一個群組，不是一對。`recon.MatchStatementLine` 和 `recon.MatchLedgerEntry` 把每方任意數量的明細連結到同一個 `MatchId`，同一組資料表便能涵蓋一對一、一對多及多對一。
- 配對從不更新或刪除。錯誤的配對會在 `recon.MatchReversal` 新增一行，其明細便重新變成未配對。由於配對可以撤銷，「每行最多配對一次」不能寫成唯一約束；由配對程序負責執行此規則，並由下列 view 定義何謂未配對。
- `RuleCode` 記錄每個配對由哪條規則產生，方便衡量每條規則的貢獻，並更仔細地覆核寬鬆規則的結果。
- `recon.ReconException` 是對帳執行完成編製時未配對項目的快照。平衡驗證查詢只讀取此表及執行紀錄，因此即使之後的執行配對了更多明細，結果也不會改變。

每條規則都會讀取的 view：

```sql
CREATE OR ALTER VIEW recon.ActiveMatch
AS
SELECT mg.MatchId, mg.BankAccountId, mg.RuleCode
FROM recon.MatchGroup AS mg
WHERE NOT EXISTS (SELECT 1 FROM recon.MatchReversal AS mr WHERE mr.MatchId = mg.MatchId);
GO

CREATE OR ALTER VIEW recon.OpenStatementLine
AS
SELECT sl.StatementLineId, sl.BankAccountId, sl.BankReference, sl.EndToEndId,
       sl.BookingDate, sl.ValueDate, sl.Amount, sl.CurrencyCode, sl.Narrative
FROM recon.StatementLine AS sl
WHERE NOT EXISTS
(
    SELECT 1
    FROM recon.MatchStatementLine AS msl
    JOIN recon.ActiveMatch AS am ON am.MatchId = msl.MatchId
    WHERE msl.StatementLineId = sl.StatementLineId
);
GO

CREATE OR ALTER VIEW recon.OpenLedgerEntry
AS
SELECT le.LedgerEntryId, le.BankAccountId, le.JournalNumber, le.PaymentReference,
       le.PostingDate, le.Amount, le.CurrencyCode, le.EntryType
FROM recon.LedgerEntry AS le
WHERE NOT EXISTS
(
    SELECT 1
    FROM recon.MatchLedgerEntry AS mle
    JOIN recon.ActiveMatch AS am ON am.MatchId = mle.MatchId
    WHERE mle.LedgerEntryId = le.LedgerEntryId
);
GO
```

從 ISO 4217 List One XML 文件載入貨幣表一次，SIX 發佈修訂時再載入：

```sql
DECLARE @x XML =
(
    SELECT CAST(f.BulkColumn AS XML)
    FROM OPENROWSET(BULK N'D:\recon\iso4217\list-one.xml', SINGLE_BLOB) AS f
);

SELECT DISTINCT
    e.n.value('(Ccy/text())[1]', 'char(3)') AS CurrencyCode,
    e.n.value('(CcyNbr/text())[1]', 'char(3)') AS NumericCode,
    TRY_CAST(e.n.value('(CcyMnrUnts/text())[1]', 'varchar(4)') AS TINYINT) AS MinorUnits
INTO #iso4217
FROM @x.nodes('/ISO_4217/CcyTbl/CcyNtry') AS e(n)
WHERE e.n.exist('Ccy') = 1;

INSERT INTO recon.Currency (CurrencyCode, NumericCode, MinorUnits)
SELECT i.CurrencyCode, i.NumericCode, i.MinorUnits
FROM #iso4217 AS i
WHERE NOT EXISTS (SELECT 1 FROM recon.Currency AS c WHERE c.CurrencyCode = i.CurrencyCode);
```

該文件每個國家一個項目，因此同一貨幣會出現多次，部分項目更沒有貨幣；`DISTINCT` 和 `exist()` 篩選可處理這兩種情況。`TRY_CAST` 會把 `N.A.` 轉為 `NULL`。

## 匯入銀行月結單

### camt.053 XML

ISO 20022 camt.053（Bank To Customer Statement）是 XML 格式的日終月結單。相關訊息有用於日內報告的 camt.052，以及用於借記和貸記通知的 camt.054。你需要的部分：

- `Document/BkToCstmrStmt/Stmt`：每個帳戶一份月結單，包含 `Acct`（帳戶）及多個 `Bal` 元素。
- `Bal`：一項結餘，`Tp/CdOrPrtry/Cd` 為 `OPBD`（期初已記帳）或 `CLBD`（期末已記帳）等，另有帶 `Ccy` 屬性的 `Amt`、`CdtDbtInd` 及 `Dt`。
- `Ntry`：一個已記帳項目，包含 `Amt`、`CdtDbtInd`（`CRDT` 或 `DBIT`）、`Sts`、`BookgDt`、`ValDt`、`AcctSvcrRef`（銀行參考編號），以及 `NtryDtls/TxDtls/Refs`，其中有 `EndToEndId` 等參考編號。

用 `nodes()` 和 `value()` 拆解文件。預設命名空間包含訊息版本，而不同銀行使用不同版本和不同帳戶識別碼，兩者都要對照銀行的實施指南：

```sql
CREATE OR ALTER PROCEDURE recon.usp_LoadCamt053
    @FileName NVARCHAR(260),
    @Content  VARBINARY(MAX)
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    DECLARE @hash BINARY(32) = HASHBYTES('SHA2_256', @Content);
    DECLARE @doc XML = CAST(@Content AS XML);
    DECLARE @fileId INT;

    IF EXISTS (SELECT 1 FROM recon.ImportFile WHERE FileHash = @hash)
    BEGIN
        PRINT N'Already loaded, skipped: ' + @FileName;
        RETURN 0;
    END;

    BEGIN TRANSACTION;

    INSERT INTO recon.ImportFile (SourceFormat, FileName, FileHash)
    VALUES ('CAMT053', @FileName, @hash);
    SET @fileId = SCOPE_IDENTITY();

    -- Namespace version and account path vary by bank: check the bank's guide.
    WITH XMLNAMESPACES (DEFAULT 'urn:iso:std:iso:20022:tech:xsd:camt.053.001.08'),
    entries AS
    (
        SELECT
            s.n.value('(Acct/Id/IBAN/text())[1]', 'varchar(34)') AS BankAccountId,
            e.n.value('(AcctSvcrRef/text())[1]', 'varchar(35)') AS BankReference,
            e.n.value('(NtryDtls/TxDtls/Refs/EndToEndId/text())[1]', 'varchar(35)') AS EndToEndId,
            e.n.value('(BookgDt/Dt/text())[1]', 'date') AS BookingDate,
            e.n.value('(ValDt/Dt/text())[1]', 'date') AS ValueDate,
            e.n.value('(Amt/text())[1]', 'decimal(19,4)')
                * CASE e.n.value('(CdtDbtInd/text())[1]', 'char(4)') WHEN 'DBIT' THEN -1 ELSE 1 END AS Amount,
            e.n.value('(Amt/@Ccy)[1]', 'char(3)') AS CurrencyCode,
            e.n.value('(AddtlNtryInf/text())[1]', 'nvarchar(500)') AS Narrative
        FROM @doc.nodes('/Document/BkToCstmrStmt/Stmt') AS s(n)
        CROSS APPLY s.n.nodes('Ntry') AS e(n)
    )
    INSERT INTO recon.StatementLine
        (ImportFileId, BankAccountId, BankReference, EndToEndId, BookingDate, ValueDate, Amount, CurrencyCode, Narrative)
    SELECT @fileId, x.BankAccountId, x.BankReference, x.EndToEndId, x.BookingDate, x.ValueDate, x.Amount, x.CurrencyCode, x.Narrative
    FROM entries AS x
    WHERE NOT EXISTS
    (
        SELECT 1
        FROM recon.StatementLine AS sl
        WHERE sl.BankAccountId = x.BankAccountId
          AND sl.BankReference = x.BankReference
          AND sl.BookingDate = x.BookingDate
    );

    WITH XMLNAMESPACES (DEFAULT 'urn:iso:std:iso:20022:tech:xsd:camt.053.001.08')
    INSERT INTO recon.StatementBalance (ImportFileId, BankAccountId, BalanceType, BalanceDate, Amount, CurrencyCode)
    SELECT
        @fileId,
        s.n.value('(Acct/Id/IBAN/text())[1]', 'varchar(34)'),
        b.n.value('(Tp/CdOrPrtry/Cd/text())[1]', 'varchar(4)'),
        b.n.value('(Dt/Dt/text())[1]', 'date'),
        b.n.value('(Amt/text())[1]', 'decimal(19,4)')
            * CASE b.n.value('(CdtDbtInd/text())[1]', 'char(4)') WHEN 'DBIT' THEN -1 ELSE 1 END,
        b.n.value('(Amt/@Ccy)[1]', 'char(3)')
    FROM @doc.nodes('/Document/BkToCstmrStmt/Stmt') AS s(n)
    CROSS APPLY s.n.nodes('Bal') AS b(n);

    COMMIT TRANSACTION;
END;
GO
```

注意事項：

- 程序以 `VARBINARY(MAX)` 接收文件內容，而非路徑。`OPENROWSET(BULK ...)` 中的文件名稱必須是字面值，若以參數傳入路徑便需要動態 SQL。讓整合層、作業步驟或 SSIS 讀取文件並傳入位元組。
- 臨時測試時，可用 `OPENROWSET(BULK N'...', SINGLE_BLOB)` 讀取文件。Microsoft Learn 指出匯入 XML 只應使用 `SINGLE_BLOB`，因為只有它支援所有 Windows 編碼轉換。
- 如果銀行同時發送待處理項目，只載入已記帳項目。項目狀態在 `Sts` 中；其確切結構和代碼視乎訊息版本而定。
- 如果銀行不發送 `AcctSvcrRef`，改以月結單 ID 加上項目位置組成明細鍵，因為唯一鍵需要一個值。

`OPENXML` 配合 `sp_xml_preparedocument` 也可行，但 `nodes()` 方法不需要釋放文件控制代碼，也更適合以集合為基礎的程式碼。

### MT940

SWIFT MT940 是較舊、以行為單位的客戶月結單格式。每個欄位以標籤開頭：

| 標籤 | 內容 |
| --- | --- |
| `:20:` | 交易參考編號 |
| `:25:` | 帳戶識別 |
| `:28C:` | 月結單編號及序號 |
| `:60F:` 或 `:60M:` | 期初結餘：D 或 C 標記、日期 YYMMDD、ISO 貨幣、金額 |
| `:61:` | 月結單明細：起息日、可選的記帳日、D 或 C 標記、金額、交易類型、客戶參考編號，然後是 `//` 及銀行參考編號 |
| `:86:` | 給帳戶持有人的自由格式資訊，最多 6 行，每行 65 個字元 |
| `:62F:` 或 `:62M:` | 期末已記帳結餘 |
| `:64:` | 期末可用結餘 |

在 SQL Server 以外解析 MT940，例如在整合層或一個小型腳本中，然後以與 camt.053 載入程序相同的欄位寫入 `recon.StatementLine`。在 T-SQL 中做字串解析很脆弱：欄位會跨行，金額與參考編號同在一個 `:61:` 欄位，而 `:86:` 的內容因銀行而異。如果銀行提供 camt.053，應優先使用；其結構明確，參考編號都在具名元素中。

### CSV 文件

支付處理商和部分銀行只提供 CSV。先把文件載入全文字的暫存表，再用 `TRY_CONVERT` 轉換，讓有問題的行被報告出來，而不是令整次載入失敗：

```sql
CREATE TABLE recon.CsvStatementStaging
(
    AccountNumber VARCHAR(34)   NULL,
    BookingDate   VARCHAR(10)   NULL,
    ValueDate     VARCHAR(10)   NULL,
    Amount        VARCHAR(30)   NULL,
    Currency      VARCHAR(3)    NULL,
    BankReference VARCHAR(35)   NULL,
    Narrative     NVARCHAR(500) NULL
);
GO

TRUNCATE TABLE recon.CsvStatementStaging;

BULK INSERT recon.CsvStatementStaging
FROM 'D:\recon\inbox\contoso-usd-20261224.csv'
WITH
(
    FORMAT = 'CSV',
    FIELDQUOTE = '"',
    FIELDTERMINATOR = ',',
    FIRSTROW = 2,
    CODEPAGE = '65001',
    ROWTERMINATOR = '0x0a',
    TABLOCK
);

-- Rows that do not convert: fix the file or the mapping, then reload.
SELECT *
FROM recon.CsvStatementStaging AS s
WHERE TRY_CONVERT(date, s.BookingDate, 23) IS NULL
   OR TRY_CONVERT(decimal(19,4), s.Amount) IS NULL
   OR s.Currency IS NULL
   OR s.BankReference IS NULL
   OR NOT EXISTS (SELECT 1 FROM recon.Currency AS c WHERE c.CurrencyCode = s.Currency);
```

`FORMAT = 'CSV'` 依循 RFC 4180，並能處理加上引號的欄位；`FIELDQUOTE` 需要 SQL Server 2017 或以上版本。`TRY_CONVERT` 的樣式 23 為 `yyyy-mm-dd`。`FIRSTROW = 2` 會略過標題列；SQL Server 不會驗證被略過的列，因此如果銀行可能更改版面，應另行檢查標題列。`BULK INSERT` 中的路徑在資料庫伺服器上解析，而非你的工作站。在 Azure SQL Database 上，應透過外部資料來源從 Azure Blob Storage 載入，而非使用本機路徑。

### 冪等載入

銀行會重發文件，有人會把同一文件放入兩次，作業也會重試。兩個鍵令重新載入不會造成影響：

1. 文件層面：對原始位元組計算 `HASHBYTES('SHA2_256', ...)`，並在 `recon.ImportFile.FileHash` 上設唯一約束。程序會略過已知文件，約束則阻止同一文件被同時載入兩次。由 SQL Server 2016 起，`HASHBYTES` 接受大於 8,000 bytes 的輸入。
2. 明細層面：`(BankAccountId, BankReference, BookingDate)` 上的唯一鍵，加上插入時的 `NOT EXISTS`。這可以捕捉同一項目出現在兩個不同文件的情況，例如先有日內文件，後有日終月結單，兩者的文件雜湊值並不相同。

`SET XACT_ABORT ON` 加上每個文件一個交易，令載入要麼全部完成，要麼全部不做：文件紀錄及其所有明細要麼全部儲存，要麼全部不儲存。

## 配對規則

由嚴到寬執行規則。每條規則只看到仍未配對的明細，因此嚴格規則會先取得確定的配對，寬鬆規則便無法錯誤地配對同一批明細。每條規則填寫暫存表 `#pairs`，然後呼叫一個共用程序寫入配對群組。

| 次序 | 規則 | 條件 | 一般佔比 |
| --- | --- | --- | --- |
| 1 | `EXACT` | 帳戶、貨幣、金額、參考編號及日期相同；每方只有一個候選 | 大部分電子付款 |
| 2 | `TOLERANCE` | 參考編號相同；金額在小額容差內；日期相差數天內 | 延遲過帳、捨入 |
| 3 | `AGGREGATE` | 一方多行參考編號相同，總和等於另一方的一行 | 批次付款、信用卡結算 |
| 4 | `MANUAL` | 由人手挑選明細 | 其餘所有項目 |

一般佔比一欄是一般經驗，並非量度所得的數字；請用 `RuleCode` 量度你自己的數據。

### 共用的提交程序

```sql
CREATE OR ALTER PROCEDURE recon.usp_CommitMatches
    @RunId    INT,
    @RuleCode VARCHAR(20)
AS
BEGIN
    -- Expects #pairs (GroupKey, StatementLineId, LedgerEntryId) created by the caller.
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    IF NOT EXISTS (SELECT 1 FROM recon.ReconciliationRun WHERE RunId = @RunId AND Status = 'OPEN')
        THROW 50030, 'Matches can only be added to an OPEN run.', 1;

    DROP TABLE IF EXISTS #keys;
    DROP TABLE IF EXISTS #groups;

    SELECT DISTINCT GroupKey INTO #keys FROM #pairs;

    -- NEXT VALUE FOR is not allowed in a statement that uses DISTINCT, hence two steps.
    SELECT GroupKey, NEXT VALUE FOR recon.MatchIdSeq AS MatchId
    INTO #groups
    FROM #keys;

    BEGIN TRANSACTION;

    INSERT INTO recon.MatchGroup (MatchId, RunId, BankAccountId, RuleCode, MatchedBy)
    SELECT g.MatchId, r.RunId, r.BankAccountId, @RuleCode, SUSER_SNAME()
    FROM #groups AS g
    CROSS JOIN recon.ReconciliationRun AS r
    WHERE r.RunId = @RunId;

    INSERT INTO recon.MatchStatementLine (MatchId, StatementLineId)
    SELECT DISTINCT g.MatchId, p.StatementLineId
    FROM #pairs AS p
    JOIN #groups AS g ON g.GroupKey = p.GroupKey;

    INSERT INTO recon.MatchLedgerEntry (MatchId, LedgerEntryId)
    SELECT DISTINCT g.MatchId, p.LedgerEntryId
    FROM #pairs AS p
    JOIN #groups AS g ON g.GroupKey = p.GroupKey;

    COMMIT TRANSACTION;
END;
GO
```

呼叫者建立的暫存表在其呼叫的程序內可見，因此 `#pairs` 不需要作為參數。`GroupKey` 是如 `S123` 的字串（與月結單明細 123 配對的所有明細），讓一條規則可以產生任何形狀的群組。

### 規則 1：完全配對

```sql
DECLARE @RunId INT = 42,
        @BankAccountId VARCHAR(34) = 'HK00CONTOSO0001',
        @PeriodEnd DATE = '2026-12-31';

DROP TABLE IF EXISTS #pairs;
CREATE TABLE #pairs (GroupKey VARCHAR(30) NOT NULL, StatementLineId BIGINT NOT NULL, LedgerEntryId BIGINT NOT NULL);

WITH candidates AS
(
    SELECT
        s.StatementLineId,
        l.LedgerEntryId,
        COUNT(*) OVER (PARTITION BY s.StatementLineId) AS LedgerCandidates,
        COUNT(*) OVER (PARTITION BY l.LedgerEntryId)   AS StatementCandidates
    FROM recon.OpenStatementLine AS s
    JOIN recon.OpenLedgerEntry   AS l
      ON  l.BankAccountId    = s.BankAccountId
      AND l.CurrencyCode     = s.CurrencyCode
      AND l.Amount           = s.Amount
      AND l.PaymentReference = s.EndToEndId
      AND l.PostingDate      = s.BookingDate
    WHERE s.BankAccountId = @BankAccountId
      AND s.BookingDate <= @PeriodEnd
)
INSERT INTO #pairs (GroupKey, StatementLineId, LedgerEntryId)
SELECT CONCAT('S', StatementLineId), StatementLineId, LedgerEntryId
FROM candidates
WHERE LedgerCandidates = 1
  AND StatementCandidates = 1;

EXEC recon.usp_CommitMatches @RunId = @RunId, @RuleCode = 'EXACT';
```

兩個 `COUNT(*) OVER` 視窗函數計算每行的候選數目。只有當一對在兩方都是唯一候選時才會被接受。同一天兩筆參考編號相同的相同付款屬於模稜兩可，因此此規則會略過它們；除非你在規則 2 亦排除平手情況，否則規則 2 會按 ID 以確定的次序把它們配對。

刻意不設日期下限：之前期間仍未配對的明細，例如 11 月開出、12 月兌現的支票，必須仍然可以配對。

### 規則 2：容差範圍

```sql
DECLARE @RunId INT = 42,
        @BankAccountId VARCHAR(34) = 'HK00CONTOSO0001',
        @PeriodEnd DATE = '2026-12-31',
        @DayTolerance INT = 3,
        @AmountTolerance DECIMAL(19,4) = 0.0100;

DROP TABLE IF EXISTS #pairs;
CREATE TABLE #pairs (GroupKey VARCHAR(30) NOT NULL, StatementLineId BIGINT NOT NULL, LedgerEntryId BIGINT NOT NULL);

WITH candidates AS
(
    SELECT
        s.StatementLineId,
        l.LedgerEntryId,
        ROW_NUMBER() OVER (PARTITION BY s.StatementLineId
                           ORDER BY ABS(s.Amount - l.Amount),
                                    ABS(DATEDIFF(day, l.PostingDate, s.BookingDate)),
                                    l.LedgerEntryId) AS RankForStatement,
        ROW_NUMBER() OVER (PARTITION BY l.LedgerEntryId
                           ORDER BY ABS(s.Amount - l.Amount),
                                    ABS(DATEDIFF(day, l.PostingDate, s.BookingDate)),
                                    s.StatementLineId) AS RankForLedger
    FROM recon.OpenStatementLine AS s
    JOIN recon.OpenLedgerEntry   AS l
      ON  l.BankAccountId    = s.BankAccountId
      AND l.CurrencyCode     = s.CurrencyCode
      AND l.PaymentReference = s.EndToEndId
      AND ABS(s.Amount - l.Amount) <= @AmountTolerance
      AND ABS(DATEDIFF(day, l.PostingDate, s.BookingDate)) <= @DayTolerance
    WHERE s.BankAccountId = @BankAccountId
      AND s.BookingDate <= @PeriodEnd
      AND l.PostingDate <= @PeriodEnd
)
INSERT INTO #pairs (GroupKey, StatementLineId, LedgerEntryId)
SELECT CONCAT('S', StatementLineId), StatementLineId, LedgerEntryId
FROM candidates
WHERE RankForStatement = 1
  AND RankForLedger = 1;

EXEC recon.usp_CommitMatches @RunId = @RunId, @RuleCode = 'TOLERANCE';
```

`ROW_NUMBER` 為兩方的候選排名，只有當每行都是對方的最佳候選時，一對才會被接受。這可防止同一輪中一筆總帳項目被配對到兩行月結單明細。`ORDER BY` 中的 ID 只為令同分情況有確定結果；如果你的數據經常同分，應把它們視為模稜兩可並略過，就像規則 1。

容差要保持細小。容差配對會在群組內留下差額，由例外步驟報告。較大的差額，例如從收款中扣除的手續費，最好留待人手處理：先過帳手續費，再把三行一併配對。

更寬鬆的規則 2b 可以不要求參考編號，但保持金額完全相同及一天的範圍。每放寬一步都會增加錯誤配對，因此在信任任何寬鬆規則前，先覆核其樣本。

### 規則 3：一對多及多對一

信用卡處理商以一筆結算支付多張訂單，付款批次則以一筆銀行扣帳支付多張供應商發票。把多的一方按參考編號彙總，再比較總和：

```sql
DECLARE @RunId INT = 42,
        @BankAccountId VARCHAR(34) = 'HK00CONTOSO0001',
        @PeriodEnd DATE = '2026-12-31';

DROP TABLE IF EXISTS #pairs;
CREATE TABLE #pairs (GroupKey VARCHAR(30) NOT NULL, StatementLineId BIGINT NOT NULL, LedgerEntryId BIGINT NOT NULL);

WITH ledger_totals AS
(
    SELECT l.CurrencyCode, l.PaymentReference, SUM(l.Amount) AS TotalAmount
    FROM recon.OpenLedgerEntry AS l
    WHERE l.BankAccountId = @BankAccountId
      AND l.PostingDate <= @PeriodEnd
      AND l.PaymentReference IS NOT NULL
    GROUP BY l.CurrencyCode, l.PaymentReference
    HAVING COUNT(*) > 1
),
one_statement AS
(
    SELECT
        s.StatementLineId,
        t.CurrencyCode,
        t.PaymentReference,
        COUNT(*) OVER (PARTITION BY t.CurrencyCode, t.PaymentReference) AS StatementCandidates
    FROM recon.OpenStatementLine AS s
    JOIN ledger_totals AS t
      ON  t.CurrencyCode     = s.CurrencyCode
      AND t.PaymentReference = s.EndToEndId
      AND t.TotalAmount      = s.Amount
    WHERE s.BankAccountId = @BankAccountId
      AND s.BookingDate <= @PeriodEnd
)
INSERT INTO #pairs (GroupKey, StatementLineId, LedgerEntryId)
SELECT CONCAT('S', o.StatementLineId), o.StatementLineId, l.LedgerEntryId
FROM one_statement AS o
JOIN recon.OpenLedgerEntry AS l
  ON  l.BankAccountId    = @BankAccountId
  AND l.CurrencyCode     = o.CurrencyCode
  AND l.PaymentReference = o.PaymentReference
  AND l.PostingDate     <= @PeriodEnd
WHERE o.StatementCandidates = 1;

EXEC recon.usp_CommitMatches @RunId = @RunId, @RuleCode = 'AGGREGATE';
```

反向情況，即多行月結單明細對一筆總帳項目，是把兩方對調的同一條查詢，`GroupKey` 則用如 `L456` 的值。信用卡結算通常已扣除手續費。把處理商的結算報告作為第三個來源載入，或先在總帳過帳手續費，總和才能對上。

### 依次序執行規則

```sql
CREATE OR ALTER PROCEDURE recon.usp_RunMatching
    @RunId INT
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    DECLARE @lock INT;
    EXEC @lock = sp_getapplock
        @Resource = N'recon-matching',
        @LockMode = 'Exclusive',
        @LockOwner = 'Session',
        @LockTimeout = 0;

    IF @lock < 0
        THROW 50001, 'Another matching run is in progress.', 1;

    BEGIN TRY
        EXEC recon.usp_MatchExact     @RunId = @RunId;
        EXEC recon.usp_MatchTolerance @RunId = @RunId, @DayTolerance = 3, @AmountTolerance = 0.01;
        EXEC recon.usp_MatchAggregate @RunId = @RunId;

        EXEC sp_releaseapplock @Resource = N'recon-matching', @LockOwner = 'Session';
    END TRY
    BEGIN CATCH
        IF XACT_STATE() <> 0
            ROLLBACK TRANSACTION;
        EXEC sp_releaseapplock @Resource = N'recon-matching', @LockOwner = 'Session';
        THROW;
    END CATCH;
END;
GO
```

`usp_MatchExact`、`usp_MatchTolerance` 和 `usp_MatchAggregate` 包裝上述三條查詢。未取得鎖時 `sp_getapplock` 會傳回負值，因此第二次執行，或透過取得同一個鎖的程序進行人手配對的人，都不能同時取得同一批明細。Session 擁有的鎖會一直保留，直至被釋放或 session 登出，而不是在交易結束時釋放，所以 `CATCH` 區塊要釋放它。

## 例外項目與時間差異

配對完成後，每行未配對明細都是例外項目。大部分是會在下一期清除的時間差異：

| 類別 | 方 | 例子 | 處理 |
| --- | --- | --- | --- |
| 未兌現付款或支票 | 只在總帳，負數 | 12 月 30 日開出、尚未提示付款的支票 | 等待；帳齡過長時調查 |
| 在途存款 | 只在總帳，正數 | 12 月 31 日入帳、銀行 1 月 2 日才貸記的收款 | 等待；未到帳時調查 |
| 銀行費用 | 只在銀行，負數 | 每月帳戶費 | 在總帳過帳 |
| 退票（存款不足） | 只在銀行，負數 | 客戶支票因存款不足被退回 | 在總帳沖銷該收款 |
| 利息或不明收款 | 只在銀行，正數 | 銀行貸記的利息 | 在總帳過帳或找出付款人 |
| 匯兌差額 | 配對差額 | 銀行以其匯率兌換付款，帳簿以記帳匯率記錄 | 過帳匯兌差額 |
| 錯誤 | 任何一方 | ERP 中輸入了錯誤金額 | 以沖銷分錄及新分錄更正 |

匯兌差額如何確認由你的會計準則規定，例如 IFRS 下的 IAS 21；本文只說明如何找出它們。

在編製人完成對帳執行時拍下快照。配對群組的差額是其月結單明細總和減去其總帳項目總和：

```sql
CREATE OR ALTER VIEW recon.ActiveMatchDifference
AS
SELECT am.MatchId, am.BankAccountId,
       ISNULL(s.StatementAmount, 0) - ISNULL(l.LedgerAmount, 0) AS Difference,
       ISNULL(s.LastBookingDate, l.LastPostingDate) AS LastBookingDate,
       ISNULL(l.LastPostingDate, s.LastBookingDate) AS LastPostingDate
FROM recon.ActiveMatch AS am
CROSS APPLY
(
    SELECT SUM(sl.Amount) AS StatementAmount, MAX(sl.BookingDate) AS LastBookingDate
    FROM recon.MatchStatementLine AS msl
    JOIN recon.StatementLine AS sl ON sl.StatementLineId = msl.StatementLineId
    WHERE msl.MatchId = am.MatchId
) AS s
CROSS APPLY
(
    SELECT SUM(le.Amount) AS LedgerAmount, MAX(le.PostingDate) AS LastPostingDate
    FROM recon.MatchLedgerEntry AS mle
    JOIN recon.LedgerEntry AS le ON le.LedgerEntryId = mle.LedgerEntryId
    WHERE mle.MatchId = am.MatchId
) AS l;
GO

DECLARE @RunId INT = 42,
        @BankAccountId VARCHAR(34) = 'HK00CONTOSO0001',
        @PeriodEnd DATE = '2026-12-31';

INSERT INTO recon.ReconException (RunId, Side, LedgerEntryId, Category, Amount, ItemDate)
SELECT @RunId, 'L', le.LedgerEntryId,
       CASE WHEN le.Amount < 0 THEN 'OUTSTANDING_PAYMENT' ELSE 'DEPOSIT_IN_TRANSIT' END,
       le.Amount, le.PostingDate
FROM recon.LedgerEntry AS le
WHERE le.BankAccountId = @BankAccountId
  AND le.PostingDate <= @PeriodEnd
  AND NOT EXISTS
  (
      SELECT 1
      FROM recon.MatchLedgerEntry AS mle
      JOIN recon.ActiveMatchDifference AS d ON d.MatchId = mle.MatchId
      WHERE mle.LedgerEntryId = le.LedgerEntryId
        AND d.LastBookingDate <= @PeriodEnd
        AND d.LastPostingDate <= @PeriodEnd
  );

INSERT INTO recon.ReconException (RunId, Side, StatementLineId, Category, Amount, ItemDate)
SELECT @RunId, 'B', sl.StatementLineId,
       CASE WHEN sl.Amount < 0 THEN 'UNRECORDED_BANK_DEBIT' ELSE 'UNRECORDED_BANK_CREDIT' END,
       sl.Amount, sl.BookingDate
FROM recon.StatementLine AS sl
WHERE sl.BankAccountId = @BankAccountId
  AND sl.BookingDate <= @PeriodEnd
  AND NOT EXISTS
  (
      SELECT 1
      FROM recon.MatchStatementLine AS msl
      JOIN recon.ActiveMatchDifference AS d ON d.MatchId = msl.MatchId
      WHERE msl.StatementLineId = sl.StatementLineId
        AND d.LastBookingDate <= @PeriodEnd
        AND d.LastPostingDate <= @PeriodEnd
  );

INSERT INTO recon.ReconException (RunId, Side, MatchId, Category, Amount, ItemDate)
SELECT @RunId, 'M', d.MatchId, 'MATCH_DIFFERENCE', d.Difference, d.LastBookingDate
FROM recon.ActiveMatchDifference AS d
WHERE d.BankAccountId = @BankAccountId
  AND d.Difference <> 0
  AND d.LastBookingDate <= @PeriodEnd
  AND d.LastPostingDate <= @PeriodEnd;
```

除非某明細所屬配對群組內所有明細的日期都不遲於期末，否則該明細在期末仍視為未配對；因此之後與下一期明細作出的配對，不會掩蓋本期的時間差異。

這裏的類別刻意分得粗略。應以銀行交易代碼（camt.053 中的 `BkTxCd`）細分，而不是在描述中搜尋 "FEE" 之類的字眼，並讓編製人在執行仍開放時重新分類。當差額在總帳入帳後，把調整分錄加入同一個配對群組；計算出的差額便變為零，該項目也會從下一次快照中消失。

### 帳齡報告

舊的例外項目往往隱藏問題。六個月前未兌現的支票可能已遺失或過期，而不明收款可能屬於一位正被追收款項的客戶。

```sql
DECLARE @RunId INT = 42;

SELECT
    e.Category,
    COUNT(*) AS Items,
    SUM(CASE WHEN DATEDIFF(day, e.ItemDate, r.PeriodEnd) <= 30 THEN e.Amount ELSE 0 END) AS Days0To30,
    SUM(CASE WHEN DATEDIFF(day, e.ItemDate, r.PeriodEnd) BETWEEN 31 AND 60 THEN e.Amount ELSE 0 END) AS Days31To60,
    SUM(CASE WHEN DATEDIFF(day, e.ItemDate, r.PeriodEnd) BETWEEN 61 AND 90 THEN e.Amount ELSE 0 END) AS Days61To90,
    SUM(CASE WHEN DATEDIFF(day, e.ItemDate, r.PeriodEnd) > 90 THEN e.Amount ELSE 0 END) AS Over90
FROM recon.ReconException AS e
JOIN recon.ReconciliationRun AS r ON r.RunId = e.RunId
WHERE e.RunId = @RunId
GROUP BY e.Category
ORDER BY e.Category;
```

### 驗證結餘平衡

銀行對帳會就只有一方知道的項目調整兩方結餘：

- 調整後銀行結餘 = 銀行期末結餘 + 在途存款 - 未兌現付款。
- 調整後帳簿結餘 = 帳簿期末結餘 + 未入帳的銀行貸記 - 未入帳的銀行借記，並更正錯誤。

兩個調整後結餘必須相等。使用帶正負號的金額時，未兌現付款本身已是負數，公式便變成每方簡單相加：

```sql
DECLARE @RunId INT = 42;

WITH rr AS
(
    SELECT
        r.RunId,
        r.LedgerClosingBalance,
        (
            SELECT TOP (1) b.Amount
            FROM recon.StatementBalance AS b
            WHERE b.BankAccountId = r.BankAccountId
              AND b.BalanceType = 'CLBD'
              AND b.BalanceDate <= r.PeriodEnd
            ORDER BY b.BalanceDate DESC, b.ImportFileId DESC
        ) AS BankClosingBalance
    FROM recon.ReconciliationRun AS r
    WHERE r.RunId = @RunId
),
oi AS
(
    SELECT
        ISNULL(SUM(CASE WHEN e.Side = 'L' THEN e.Amount END), 0) AS LedgerOnlyItems,
        ISNULL(SUM(CASE WHEN e.Side IN ('B', 'M') THEN e.Amount END), 0) AS BankOnlyItems
    FROM recon.ReconException AS e
    WHERE e.RunId = @RunId
)
SELECT
    rr.BankClosingBalance,
    oi.LedgerOnlyItems,
    rr.BankClosingBalance + oi.LedgerOnlyItems AS AdjustedBankBalance,
    rr.LedgerClosingBalance,
    oi.BankOnlyItems,
    rr.LedgerClosingBalance + oi.BankOnlyItems AS AdjustedBookBalance,
    (rr.BankClosingBalance + oi.LedgerOnlyItems)
        - (rr.LedgerClosingBalance + oi.BankOnlyItems) AS UnexplainedDifference
FROM rr
CROSS JOIN oi;
```

`LedgerClosingBalance` 取自現金帳戶期末的總帳試算表，而非把複製的明細加總，這樣缺漏的總帳明細便會顯示為差額，而不是在兩方同時消失。對帳執行要完成編製，`UnexplainedDifference` 必須正好為零。由於金額是 `DECIMAL`，零就真的是零；若用 `float`，你只能與容差比較，然後祈求沒有問題。

配對差額計入帳簿一方，因為銀行持有的已是真實金額：如果銀行就一筆 100.00 的收款收到 99.50，帳簿便需要 -0.50 的調整。

## 控制措施與審計軌跡

以下各點是對帳系統的一般做法，並非任何法規或核數師要求的陳述。

### 切勿更新已配對的資料列

- 銀行月結單明細是來自銀行的事實。載入後切勿修改。如果載入有誤，以經審計的程序沖銷整個文件，再載入正確的文件。
- 在 ERP 中以沖銷分錄加新分錄更正總帳錯誤，正如 `ReversesEntryId` 所建模的。兩筆分錄都保持可見，沖銷分錄亦可與原分錄配對。
- 撤銷配對要在 `recon.MatchReversal` 新增一行，切勿刪除配對。

以權限加以保障。如果某個角色或使用者已有寫入權限，例如透過 `db_datawriter`，就在不可變的資料表上明確拒絕；`DENY` 優先於 `GRANT`：

```sql
CREATE ROLE ReconPreparer;
CREATE ROLE ReconReviewer;

GRANT SELECT ON SCHEMA::recon TO ReconPreparer, ReconReviewer;
GRANT EXECUTE ON OBJECT::recon.usp_RunMatching TO ReconPreparer;
GRANT EXECUTE ON OBJECT::recon.usp_PrepareRun  TO ReconPreparer;
GRANT EXECUTE ON OBJECT::recon.usp_ApproveRun  TO ReconReviewer;

DENY UPDATE, DELETE ON OBJECT::recon.StatementLine TO ReconPreparer, ReconReviewer;
DENY UPDATE, DELETE ON OBJECT::recon.LedgerEntry   TO ReconPreparer, ReconReviewer;
```

這些角色只透過程序修改資料。預存程序使用擁有權鏈結，因此只要程序與資料表的擁有者相同，呼叫者便毋須擁有背後資料表的權限。這些程序應避免使用動態 SQL；如確實需要，應將其參數化，正如同一個 Learn 頁面所建議。

### Temporal 及 Ledger 資料表

此 schema 使用兩項內建功能處理不同工作：

- `recon.ReconciliationRun` 是系統版本設定的 temporal 資料表。狀態變更和簽核會更新該資料列，而 SQL Server 會把每個舊版本連同其有效期間保存在 `recon.ReconciliationRunHistory`。以 `FOR SYSTEM_TIME ALL` 查詢歷史：

```sql
SELECT RunId, Status, PreparedBy, ReviewedBy, ValidFrom, ValidTo
FROM recon.ReconciliationRun
FOR SYSTEM_TIME ALL
WHERE RunId = 42
ORDER BY ValidFrom;
```

- 配對資料表是僅附加的 ledger 資料表（`LEDGER = ON (APPEND_ONLY = ON)`）。它們拒絕 `UPDATE` 和 `DELETE`，連管理員也不例外，而 SQL Server 會把每個交易的 SHA-256 雜湊值記錄在 Merkle 樹中。你把資料庫摘要儲存在資料庫以外，可以用 `sp_generate_database_ledger_digest` 自行產生，或使用自動摘要儲存，存放到不可變的 Azure Blob Storage 或 Azure Confidential Ledger，之後再用與你的做法相應的程序驗證沒有任何內容被改動：

```sql
-- Manual digest management: run on a schedule and store the JSON output
-- outside the database, for example on WORM storage.
EXECUTE sp_generate_database_ledger_digest;

-- Verify later against the digests you stored:
EXECUTE sp_verify_database_ledger N'<JSON digests saved earlier>';

-- With automatic digest storage configured, verify from the configured locations:
DECLARE @digest_locations NVARCHAR(MAX) =
    (SELECT * FROM sys.database_ledger_digest_locations FOR JSON AUTO, INCLUDE_NULL_VALUES);
EXECUTE sys.sp_verify_database_ledger_from_digest_storage @digest_locations;
```

需要預先規劃的 ledger 限制：

- Ledger 需要 SQL Server 2022 (16.x) 或以上版本、Azure SQL Database 或 Azure SQL Managed Instance。
- 現有資料表不能轉換為 ledger 資料表；你要建立新表並遷移資料。
- Ledger 資料表不能轉回普通資料表。不支援 `TRUNCATE`。
- Ledger 資料表不能使用 `xml`、`sql_variant`、使用者定義類型或 FILESTREAM 欄位，亦不支援交易式複寫。

Temporal 資料表顯示改動了甚麼；ledger 資料表還能證明歷史本身沒有被改動。Ledger 只偵測竄改，並不能阻止有特權的使用者嘗試竄改，因此摘要必須存放在資料庫管理員無法改寫的地方。

### 職責分離與期間鎖定

- 編製人和覆核人是不同的人。`CK_Run_FourEyes` 會拒絕 `ReviewedBy` 等於 `PreparedBy` 的簽核，上述角色亦只給每人各自的程序。
- `usp_PrepareRun` 拍下例外快照、執行平衡驗證查詢，除非 `UnexplainedDifference` 為零，否則拒絕設定為 `PREPARED`。被退回的執行透過其專用程序回到 `OPEN`，並記錄退回者。
- 核准會鎖定期間。`usp_CommitMatches` 拒絕為非 `OPEN` 的執行新增配對，觸發程序則令快照保持凍結：

```sql
CREATE OR ALTER PROCEDURE recon.usp_ApproveRun
    @RunId INT
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    UPDATE recon.ReconciliationRun
    SET Status = 'APPROVED',
        ReviewedBy = SUSER_SNAME(),
        ReviewedAtUtc = SYSUTCDATETIME()
    WHERE RunId = @RunId
      AND Status = 'PREPARED';

    IF @@ROWCOUNT = 0
        THROW 50020, 'Run not found or not in PREPARED status.', 1;
END;
GO

CREATE OR ALTER TRIGGER recon.trg_ReconException_PeriodLock
ON recon.ReconException
AFTER INSERT, UPDATE, DELETE
AS
BEGIN
    SET NOCOUNT ON;

    IF EXISTS
    (
        SELECT 1
        FROM (SELECT RunId FROM inserted UNION SELECT RunId FROM deleted) AS x
        JOIN recon.ReconciliationRun AS r ON r.RunId = x.RunId
        WHERE r.Status = 'APPROVED'
    )
    BEGIN
        ROLLBACK TRANSACTION;
        THROW 50010, 'The reconciliation run is approved and locked.', 1;
    END;
END;
GO
```

如果編製人只應看到自己負責的銀行帳戶，可加上以 `BankAccountId` 作篩選述詞的資料列層級安全性。資料列層級安全性在資料庫內篩選資料列，因此報告和臨時查詢同樣受其約束。

## 排程與規模

文件到達時執行匯入，每次匯入後執行配對，然後視乎帳戶對帳的頻率，每月或每日執行一次期末編製。

- 在 SQL Server 和 Azure SQL Managed Instance 上，使用 SQL Server Agent 作業，設定方式與[資料核對](/docs/sql-server/data-reconciliation#scheduling)相同：一個步驟負責匯入，一個負責 `recon.usp_RunMatching`，並在步驟失敗時發出警示。
- Azure SQL Database 沒有 SQL Server Agent。改用 elastic jobs，它可按排程對一個或多個資料庫執行 T-SQL，並能動態取得目標資料庫。

規模方面：

- 按銀行帳戶及貨幣配對。每次執行便只處理一小組資料；如果在 `sp_getapplock` 的資源名稱中加入帳戶，不同帳戶的執行便可平行進行。
- 為規則的聯結鍵建立索引。篩選索引無法表達「未配對」，因為篩選條件只能比較同一資料表的欄位，所以只為鍵建立索引，並讓 view 中的 `NOT EXISTS` 使用連結表的主鍵：

```sql
CREATE INDEX IX_StatementLine_Match
    ON recon.StatementLine (BankAccountId, CurrencyCode, EndToEndId, Amount, BookingDate);

CREATE INDEX IX_LedgerEntry_Match
    ON recon.LedgerEntry (BankAccountId, CurrencyCode, PaymentReference, Amount, PostingDate)
    WHERE PaymentReference IS NOT NULL;

CREATE INDEX IX_MatchStatementLine_Line ON recon.MatchStatementLine (StatementLineId);
CREATE INDEX IX_MatchLedgerEntry_Entry  ON recon.MatchLedgerEntry (LedgerEntryId);
```

- 對於高流量來源，例如每月數百萬行的信用卡結算，按結算日期執行規則，並按批次提交，令每個交易保持短小。保持配對集合細小，而不是調校一個巨大的聯結。
- 按期間封存，而不是刪除明細。Ledger 資料表不能截斷，因此要從一開始規劃其大小。

## 與資料核對的關係

[資料核對](/docs/sql-server/data-reconciliation)與本文使用相同的漏斗：比較總額、深入查看差異、按鍵配對紀錄，並記錄每次執行。分別在於預期結果。複本或遷移目標最終應沒有任何差異，每項差異都是要修正的缺陷。財務對帳最終得出一份已解釋、已計算帳齡並已簽核的例外清單，只有未解釋差額必須為零。

## 參考資料

- [decimal and numeric (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/data-types/decimal-and-numeric-transact-sql)
- [money and smallmoney (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/data-types/money-and-smallmoney-transact-sql)
- [float and real (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/data-types/float-and-real-transact-sql)
- [Precision, scale, and length (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/data-types/precision-scale-and-length-transact-sql)
- [ISO 4217 currency codes (SIX, maintenance agency)](https://www.six-group.com/en/products-services/financial-information/market-reference-data/data-standards.html)
- [ISO 4217 List One: current currency and funds (XML)](https://www.six-group.com/dam/download/financial-information/data-center/iso-currrency/lists/list-one.xml)
- [ISO 20022 (SIX)](https://www.six-group.com/en/products-services/banking-services/payment-standardization/standards/iso-20022.html)
- [A practical guide to the bank statement camt.053 format](https://www.sepaforcorporates.com/swift-for-corporates/a-practical-guide-to-the-bank-statement-camt-053-format/)
- [The difference between a camt.052, camt.053 and camt.054](https://www.sepaforcorporates.com/swift-for-corporates/the-difference-between-a-camt052-camt053-and-camt054/)
- [Account statement MT940 file format overview](https://www.sepaforcorporates.com/swift-for-corporates/account-statement-mt940-file-format-overview/)
- [nodes() method (xml data type)](https://learn.microsoft.com/en-us/sql/t-sql/xml/nodes-method-xml-data-type)
- [value() method (xml data type)](https://learn.microsoft.com/en-us/sql/t-sql/xml/value-method-xml-data-type)
- [WITH XMLNAMESPACES (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/xml/with-xmlnamespaces)
- [OPENXML (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/functions/openxml-transact-sql)
- [OPENROWSET BULK (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/functions/openrowset-bulk-transact-sql)
- [BULK INSERT (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/statements/bulk-insert-transact-sql)
- [CAST and CONVERT (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/functions/cast-and-convert-transact-sql)
- [TRY_CONVERT (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/functions/try-convert-transact-sql)
- [HASHBYTES (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/functions/hashbytes-transact-sql)
- [SET XACT_ABORT (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/statements/set-xact-abort-transact-sql)
- [SELECT - OVER clause (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/queries/select-over-clause-transact-sql)
- [ROW_NUMBER (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/functions/row-number-transact-sql)
- [CREATE SEQUENCE (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/statements/create-sequence-transact-sql)
- [NEXT VALUE FOR (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/functions/next-value-for-transact-sql)
- [sp_getapplock (Transact-SQL)](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-getapplock-transact-sql)
- [Bank reconciliation (Corporate Finance Institute)](https://corporatefinanceinstitute.com/resources/accounting/bank-reconciliation/)
- [Bank reconciliation (AccountingTools)](https://www.accountingtools.com/articles/bank-reconciliation)
- [Outstanding check (AccountingTools)](https://www.accountingtools.com/articles/outstanding-check)
- [IAS 21 The Effects of Changes in Foreign Exchange Rates](https://www.ifrs.org/issued-standards/list-of-standards/ias-21-the-effects-of-changes-in-foreign-exchange-rates/)
- [Advanced bank reconciliation overview (Dynamics 365 Finance)](https://learn.microsoft.com/en-us/dynamics365/finance/cash-bank-management/advanced-bank-reconciliation-overview)
- [Set up bank reconciliation matching rules (Dynamics 365 Finance)](https://learn.microsoft.com/en-us/dynamics365/finance/cash-bank-management/set-up-bank-reconciliation-matching-rules)
- [Managing permissions with stored procedures in SQL Server](https://learn.microsoft.com/en-us/dotnet/framework/data/adonet/sql/managing-permissions-with-stored-procedures-in-sql-server)
- [GRANT schema permissions (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/statements/grant-schema-permissions-transact-sql)
- [DENY object permissions (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/statements/deny-object-permissions-transact-sql)
- [Temporal tables](https://learn.microsoft.com/en-us/sql/relational-databases/tables/temporal-tables)
- [Query data in a system-versioned temporal table](https://learn.microsoft.com/en-us/sql/relational-databases/tables/querying-data-in-a-system-versioned-temporal-table)
- [Ledger overview](https://learn.microsoft.com/en-us/sql/relational-databases/security/ledger/ledger-overview)
- [Append-only ledger tables](https://learn.microsoft.com/en-us/sql/relational-databases/security/ledger/ledger-append-only-ledger-tables)
- [Limitations for ledger](https://learn.microsoft.com/en-us/sql/relational-databases/security/ledger/ledger-limits)
- [Digest management](https://learn.microsoft.com/en-us/sql/relational-databases/security/ledger/ledger-digest-management)
- [Verify a ledger table to detect tampering](https://learn.microsoft.com/en-us/sql/relational-databases/security/ledger/ledger-database-verification)
- [CREATE TRIGGER (Transact-SQL)](https://learn.microsoft.com/en-us/sql/t-sql/statements/create-trigger-transact-sql)
- [Row-level security](https://learn.microsoft.com/en-us/sql/relational-databases/security/row-level-security)
- [Create filtered indexes](https://learn.microsoft.com/en-us/sql/relational-databases/indexes/create-filtered-indexes)
- [SQL Server Agent](https://learn.microsoft.com/en-us/ssms/agent/sql-server-agent)
- [Elastic jobs in Azure SQL Database](https://learn.microsoft.com/en-us/azure/azure-sql/database/elastic-jobs-overview)
