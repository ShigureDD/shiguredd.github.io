---
title: "Next.js 嚴重安全漏洞"
slug: nextjs-rsc-cve
authors:
  - name: Tom Lam
    title: Software Developer
    url: https://github.com/ShigureDD
    image_url: https://github.com/ShigureDD.png
tags:
  - next.js
  - cve
  - rsc
date: 2025-12-09 GMT+8
description: "Next.js 的 React Server Components 被發現存在嚴重漏洞"
---

# CVE-2025-66478：Next.js 嚴重安全漏洞

**發佈日期：** 2025 年 12 月 3 日  
**CVSS 評分：** 10.0（嚴重）  
**來源：** [Next.js Security Advisory](https://nextjs.org/blog/CVE-2025-66478)

## 概覽

React Server Components（RSC）協定被發現存在一個嚴重漏洞，在未修補的環境中處理由攻擊者控制的請求時，可能導致遠端程式碼執行（RCE）。此漏洞源自上游的 React 實作（[CVE-2025-55182](https://www.cve.org/CVERecord?id=CVE-2025-55182)）。

## 影響

有漏洞的 RSC 協定容許不受信任的輸入影響伺服器端的執行行為。在特定條件下，攻擊者可以構造請求，觸發非預期的伺服器執行路徑，從而導致遠端程式碼執行。

**所有用戶應立即升級至已修補的版本。**

## 受影響版本

在 App Router 中使用 React Server Components 的應用程式，如運行以下版本即受影響：

- Next.js 15.x
- Next.js 16.x
- Next.js 14.3.0-canary.77 及之後的 canary 版本

**不受影響：**

- Next.js 13.x
- Next.js 14.x 穩定版
- Pages Router 應用程式
- Edge Runtime

## 已修正版本

此漏洞已在以下版本完全解決：

- **15.0.5**（適用於 15.0.x）
- **15.1.9**（適用於 15.1.x）
- **15.2.6**（適用於 15.2.x）
- **15.3.6**（適用於 15.3.x）
- **15.4.8**（適用於 15.4.x）
- **15.5.7**（適用於 15.5.x）
- **16.0.7**（適用於 16.0.x）
- **15.6.0-canary.58**（適用於 15.x canary 版本）
- **16.1.0-canary.12**（適用於 16.x canary 版本）

## 解決方案：如何修正漏洞

### 步驟 1：檢查目前版本

首先，確認你目前使用的 Next.js 版本：

```bash
npm list next
# or
cat package.json | grep next
```

### 步驟 2：選擇升級方式

#### 選項 A：自動修正工具（建議）

修正漏洞最簡單的方法是使用官方的自動化工具：

```bash
npx fix-react2shell-next
```

這個互動式工具會：

- 檢查你目前的 Next.js 版本
- 判斷你的版本線應使用哪個已修補版本
- 自動更新你的 `package.json` 和 `package-lock.json`
- 提供清晰的後續步驟指示

#### 選項 B：手動升級

如果你偏好手動升級，請按你目前的版本安裝相應的已修補版本：

```bash
# For Next.js 15.0.x
npm install next@15.0.5

# For Next.js 15.1.x
npm install next@15.1.9

# For Next.js 15.2.x
npm install next@15.2.6

# For Next.js 15.3.x
npm install next@15.3.6

# For Next.js 15.4.x
npm install next@15.4.8

# For Next.js 15.5.x
npm install next@15.5.7

# For Next.js 16.0.x
npm install next@16.0.7
```

#### 選項 C：升級至最新穩定版（建議新項目使用）

如果你是從頭開始，或者可以升級至最新版本：

```bash
npm install next@latest
```

這會安裝最新的已修補版本（16.0.7 或更新）。

### 步驟 3：處理 canary 版本

如果你正在使用 canary 版本：

- **Next.js 14.3.0-canary.77 或之後：** 降級至 14.x 穩定版

  ```bash
  npm install next@14
  ```

- **為 PPR（Partial Prerendering）使用 canary：** 更新至已修補的 canary 版本
  ```bash
  npm install next@15.6.0-canary.58   # for 15.x canary
  npm install next@16.1.0-canary.12   # for 16.x canary
  ```

### 步驟 4：更新依賴

安裝已修補版本後，更新你的 lock 檔案：

```bash
npm install
# or
npm update
```

### 步驟 5：驗證修正

確認已安裝已修補的版本：

```bash
npm list next
```

你應該會看到上面「已修正版本」一節所列的其中一個已修補版本。

### 步驟 6：測試你的應用程式

部署之前，請全面測試你的應用程式：

```bash
npm run build
npm run start
```

測試關鍵功能，特別是：

- Server Components
- API routes
- Server Actions
- 資料擷取

### 步驟 7：部署已修補的版本

立即把更新後的應用程式部署至生產環境：

```bash
# Example for Vercel
vercel --prod

# Example for other platforms
git add package.json package-lock.json
git commit -m "security: upgrade Next.js to patch CVE-2025-66478"
git push
```

### 步驟 8：輪換密鑰（關鍵）

**如果你的應用程式在 2025 年 12 月 4 日下午 1:00（太平洋時間）時仍在線上且未修補**，你必須輪換所有密鑰：

1. **環境變數：**

   - 資料庫憑證
   - API 金鑰
   - OAuth 密鑰
   - JWT 密鑰
   - 加密金鑰
   - 任何其他敏感憑證

2. **如何輪換：**

   - 在你的託管平台（Vercel、AWS 等）更新相關值
   - 更新 `.env` 檔案（切勿提交這些檔案！）
   - 更新 CI/CD 管線中的密鑰
   - 更新第三方服務的 API 金鑰

3. **優先次序：**
   - 先處理最關鍵的密鑰（資料庫、支付處理商）
   - 然後輪換 API 金鑰和 OAuth 憑證
   - 最後輪換較次要的金鑰

### 步驟 9：監察問題

部署之後：

- 監察應用程式日誌中的錯誤
- 檢查錯誤追蹤工具（Sentry 等）
- 確認所有功能正常運作
- 監察任何可疑活動

### 重要事項

- **沒有臨時解決方法：** 此漏洞沒有任何臨時解決方法，升級是唯一的解決方案。
- **須立即行動：** 這是一個嚴重的 RCE 漏洞，請盡快升級。
- **向後相容：** 已修補的版本與你現有的程式碼保持向後相容。
- **破壞性變更：** 這些安全修補不會為 Next.js API 帶來破壞性變更。

### 疑難排解

如果你在升級期間遇到問題：

1. **清除快取：**

   ```bash
   rm -rf .next
   rm -rf node_modules
   npm install
   ```

2. **檢查有衝突的依賴：**

   ```bash
   npm ls react react-dom
   ```

3. **查閱 Next.js 遷移指南：**
   - [Next.js 15 Upgrade Guide](https://nextjs.org/docs/app/building-your-application/upgrading/version-15)
   - [Next.js 16 Upgrade Guide](https://nextjs.org/docs/app/building-your-application/upgrading/version-16)

## 參考資料

- [Next.js Security Advisory (CVE-2025-66478)](https://github.com/vercel/next.js/security/advisories/GHSA-9qr9-h5gf-34mp)
- [React Security Advisory (CVE-2025-55182)](https://www.cve.org/CVERecord?id=CVE-2025-55182)
- [React Blog: Critical Security Vulnerability](https://react.dev/blog/2025/12/03/critical-security-vulnerability-in-react-server-components)
- [Fix Tool Repository](https://github.com/vercel-labs/fix-react2shell-next)

## 發現者

由 [Lachlan Davidson](https://github.com/lachlan2k) 發現並以負責任的方式披露。
