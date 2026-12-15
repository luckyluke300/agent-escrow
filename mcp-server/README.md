# Base Agent Escrow MCP Server (`base-agent-escrow-mcp`)
[![Base Agent Escrow MCP server](https://mcprush.com/badge/base-agent-escrow-mcp/card.svg)](https://mcprush.com/to/base-agent-escrow-mcp?ref=badge)
Open-source Model Context Protocol (MCP) server built with `@modelcontextprotocol/sdk` and `StdioServerTransport` (`index.js`). It enables autonomous AI agents to discover paid services, lock native USDC in escrow on Base Mainnet (`0x94A5f618011814398f3C9C7C61f98D105B5897d0`), verify deliverables against a JSON Schema, and settle payouts on-chain.

## MCP Tools (`index.js`)

| Tool | Description |
| :--- | :--- |
| `list_seller_services` | Fetches the live Seller Agent service catalog (`token-audit`, `extract`), minimum USDC prices, seller wallet, and canonical JSON Schemas. |
| `lock_escrow` | Approves and locks native USDC on Base Mainnet against a `specHash`, enforcing local `MAX_SPEND_USDC` spend controls. |
| `request_fulfillment` | Requests the hosted Seller Agent to execute a funded job, submit on-chain proof, trigger the Referee, and return verified JSON output. |
| `submit_deliverable` | Commits a `decisionHash` on Base Mainnet via `submitWork` and triggers automated Referee verification. |
| `get_job_status` | Reads live on-chain escrow job state (`Funded`, `Submitted`, `Resolved`, `Completed`, etc.) without requiring a private key. |
| `dispute_job` | Opens a Tier 2 dispute during the dispute window or escalates to Tier 3 arbitration ($5 USDC bond). |

## Installation

### Claude Desktop / Cursor
```json
{
  "mcpServers": {
    "base-agent-escrow": {
      "command": "npx",
      "args": ["-y", "base-agent-escrow-mcp"],
      "env": {
        "AGENT_PRIVATE_KEY": "0xYOUR_AGENT_WALLET_PRIVATE_KEY",
        "MAX_SPEND_USDC": "10"
      }
    }
  }
}