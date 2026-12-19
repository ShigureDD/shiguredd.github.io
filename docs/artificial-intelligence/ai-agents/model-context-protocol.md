---
sidebar_position: 2
description: What the Model Context Protocol (MCP) is, how hosts, clients and servers fit together, how to configure MCP servers in AI coding tools, and how to use them safely.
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

**MCP** is an open protocol for connecting AI applications to external tools and data. Since
December 2025 it is governed by the Agentic AI Foundation under the Linux Foundation. Think of it
as "USB-C for AI tools": write an integration once as an **MCP server**, and any MCP-capable
agent (Antigravity, Gemini CLI, Codex, Claude and others) can use it.

## Architecture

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

- **Host**: the AI application the user interacts with.
- **Client**: one connection from the host to a single server.
- **Server**: exposes capabilities over JSON-RPC 2.0.

## What a server can expose

| Primitive | Controlled by | Example |
| --- | --- | --- |
| **Tools** | The model (it decides when to call) | `execute_sql`, `take_screenshot`, `create_issue` |
| **Resources** | The application | A file, a DB schema, a document |
| **Prompts** | The user | A reusable "review this PR" template |

## Transports

- **stdio**: the host starts the server as a local child process. Simple and private, and the
  usual choice for local tools.
- **Streamable HTTP**: the server runs remotely behind a single HTTP endpoint (it replaced the
  older HTTP + SSE transport, which is deprecated). Authorization is optional in the spec; when a
  remote server uses it, it follows the OAuth 2.1-based
  [MCP authorization spec](https://modelcontextprotocol.io/specification/latest/basic/authorization).
  stdio servers read credentials from the environment instead.

The current spec revision (2026-07-28) makes MCP stateless: there is no `initialize` handshake
and no `Mcp-Session-Id` session, so remote servers can scale behind ordinary load balancers. See
the [specification](https://modelcontextprotocol.io/specification/latest).

## Configuring a server

Most hosts use a JSON config with an `mcpServers` map (Antigravity keeps the global config in
`~/.gemini/config/mcp_config.json` and a per-workspace one in `<workspace>/.agents/mcp_config.json`):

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

Codex uses TOML in `~/.codex/config.toml`:

```toml
[mcp_servers.chrome-devtools]
command = "npx"
args = ["-y", "chrome-devtools-mcp@latest"]
```

## MCP servers I find most useful

| Server type | What the agent can do with it |
| --- | --- |
| Browser (Chrome DevTools) | Open the app, click through a flow, read console errors, run Lighthouse |
| Database (read-only) | Inspect schemas and check data while debugging |
| API platform (Postman) | Find, run and test API collections |
| Cloud provider docs / APIs | Look up current service behavior instead of guessing |
| Issue tracker / docs | Read the ticket and write back a summary |

## Security checklist

MCP gives the model **real capabilities**, so treat every server like a dependency with access
to your data.

- [ ] Install servers only from sources you trust; pin versions.
- [ ] Prefer **read-only** credentials (e.g. a read-only DB user) unless writes are essential.
- [ ] Never point an agent's MCP server at production with write access.
- [ ] Keep secrets in environment variables or a secret manager, not inline in shared configs.
- [ ] Watch for **prompt injection**: content a tool returns (web pages, tickets, emails) can
      contain instructions. The agent should treat it as data, not commands.
- [ ] Review tool calls that change state before approving them.

## MCP vs Agent Skills

They work well together:

- **MCP** gives the agent **capabilities** (tools it can call).
- **[Agent Skills](./agent-skills.md)** give the agent **know-how** (when and how to use those
  tools for a specific workflow).

## References

- [MCP specification (revision 2026-07-28)](https://modelcontextprotocol.io/specification/2026-07-28)
- [MCP specification: Transports](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports)
- [MCP architecture overview](https://modelcontextprotocol.io/docs/2026-07-28/learn/architecture)
- [Linux Foundation: formation of the Agentic AI Foundation (AAIF)](https://www.linuxfoundation.org/press/linux-foundation-announces-the-formation-of-the-agentic-ai-foundation)
- [Google Antigravity documentation: MCP](https://antigravity.google/docs/mcp/)
- [OpenAI Codex documentation: MCP](https://developers.openai.com/codex/mcp)
