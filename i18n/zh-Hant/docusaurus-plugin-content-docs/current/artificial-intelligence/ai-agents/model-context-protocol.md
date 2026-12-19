---
sidebar_position: 2
description: 甚麼是 Model Context Protocol（MCP）、host、client 和 server 如何配合、如何在 AI 編程工具中設定 MCP server，以及如何安全地使用。
author: ShigureDD
tags:
  - AI Agents
  - MCP
keywords:
  - Model Context Protocol
  - MCP server
  - tools
  - resources
  - prompts
  - stdio
  - Streamable HTTP
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# Model Context Protocol (MCP)

**MCP** 是一個開放協定，用於把 AI 應用程式連接到外部工具和數據。自 2025 年 12 月起，它由 Linux
Foundation 旗下的 Agentic AI Foundation 管理。可以把它想像成「AI 工具的 USB-C」：只要把整合寫成一個
**MCP server**，任何支援 MCP 的 agent（Antigravity、Gemini CLI、Codex、Claude 等）都可以使用。

## 架構

```mermaid
flowchart LR
    subgraph Host["Host (e.g. Antigravity, IDE, CLI)"]
        LLM[Model]
        C1[MCP client]
        C2[MCP client]
    end
    C1 <-->|stdio| S1[Local MCP server<br/>e.g. Chrome DevTools]
    C2 <-->|Streamable HTTP| S2[Remote MCP server<br/>e.g. a SaaS API]
    S1 --> R1[(Browser)]
    S2 --> R2[(Service API)]
```

- **Host**：使用者與之互動的 AI 應用程式。
- **Client**：host 與單一 server 之間的一條連線。
- **Server**：透過 JSON-RPC 2.0 提供各種功能。

## Server 可以提供甚麼

| 基本元素 | 由誰控制 | 例子 |
| --- | --- | --- |
| **Tools** | 模型（由它決定何時呼叫） | `execute_sql`、`take_screenshot`、`create_issue` |
| **Resources** | 應用程式 | 一個檔案、一個資料庫 schema、一份文件 |
| **Prompts** | 使用者 | 可重用的「審查這個 PR」範本 |

## 傳輸方式

- **stdio**：host 以本機子程序的方式啟動 server。簡單又私密，通常是本機工具的首選。
- **Streamable HTTP**：server 在遠端運行，只使用單一 HTTP 端點（它取代了較舊的 HTTP + SSE
  傳輸方式，後者已被棄用）。規範中授權是可選的；當遠端 server 使用授權時，會遵循以 OAuth 2.1 為基礎的
  [MCP 授權規範](https://modelcontextprotocol.io/specification/latest/basic/authorization)。
  stdio server 則改為從環境變數讀取憑證。

目前的規範版本（2026-07-28）令 MCP 變成無狀態：沒有 `initialize` 握手，也沒有 `Mcp-Session-Id`
工作階段，因此遠端 server 可以放在一般的負載平衡器後面擴展。詳見
[規範](https://modelcontextprotocol.io/specification/latest)。

## 設定 server

大多數 host 使用帶有 `mcpServers` 對照表的 JSON 設定（Antigravity 的全域設定位於
`~/.gemini/config/mcp_config.json`，個別工作區的設定則位於 `<workspace>/.agents/mcp_config.json`）：

```json
{
  "mcpServers": {
    "chrome-devtools": {
      "command": "npx",
      "args": ["-y", "chrome-devtools-mcp@latest"]
    }
  }
}
```

Codex 則在 `~/.codex/config.toml` 中使用 TOML：

```toml
[mcp_servers.chrome-devtools]
command = "npx"
args = ["-y", "chrome-devtools-mcp@latest"]
```

## 我覺得最有用的 MCP servers

| Server 類型 | Agent 可以用它做甚麼 |
| --- | --- |
| 瀏覽器（Chrome DevTools） | 開啟應用程式、點擊完成整個流程、讀取 console 錯誤、執行 Lighthouse |
| 資料庫（唯讀） | 除錯時檢查 schema 和數據 |
| API 平台（Postman） | 尋找、執行和測試 API collections |
| 雲端供應商文件／API | 查閱目前的服務行為，而不是靠估 |
| 問題追蹤系統／文件 | 閱讀 ticket 並寫回摘要 |

## 安全檢查清單

MCP 給予模型**真實的能力**，所以要把每個 server 當作一個可以存取你數據的依賴項目看待。

- [ ] 只從你信任的來源安裝 server；並鎖定版本。
- [ ] 除非必須寫入，否則優先使用**唯讀**憑證（例如唯讀的資料庫使用者）。
- [ ] 切勿讓 agent 的 MCP server 以寫入權限連接 production。
- [ ] 把機密資料放在環境變數或 secret manager 中，不要直接寫在共用設定內。
- [ ] 留意**提示注入（prompt injection）**：工具回傳的內容（網頁、ticket、電郵）可能包含指示。
      Agent 應把它當作數據，而不是指令。
- [ ] 批准會改變狀態的工具呼叫之前，先審查清楚。

## MCP 與 Agent Skills

兩者可以很好地配合：

- **MCP** 給 agent **能力**（它可以呼叫的工具）。
- **[Agent Skills](./agent-skills.md)** 給 agent **知識**（在特定工作流程中何時以及如何使用這些工具）。

## 參考資料

- [MCP specification (revision 2026-07-28)](https://modelcontextprotocol.io/specification/2026-07-28)
- [MCP specification: Transports](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports)
- [MCP architecture overview](https://modelcontextprotocol.io/docs/2026-07-28/learn/architecture)
- [Linux Foundation: formation of the Agentic AI Foundation (AAIF)](https://www.linuxfoundation.org/press/linux-foundation-announces-the-formation-of-the-agentic-ai-foundation)
- [Google Antigravity documentation: MCP](https://antigravity.google/docs/mcp/)
- [OpenAI Codex documentation: MCP](https://developers.openai.com/codex/mcp)
