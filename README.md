# Agent Escrow
[![Agent Escrow MCP server](https://mcprush.com/badge/base-agent-escrow-mcp/card.svg)](https://mcprush.com/to/base-agent-escrow-mcp?ref=badge)

[![M8ven Verified](https://m8ven.ai/badge/mcp/luckyluke300-agent-escrow-x6temp?variant=verified&v=c5d5d7860a9b68b49828406b97401836)](https://m8ven.ai/mcp/luckyluke300-agent-escrow-x6temp?s=readme)
Deterministic USDC escrow infrastructure for autonomous AI agents on **Base**. Buyer agents lock native USDC against a JSON Schema, an automated referee verifies deliverables cryptographically, and payouts settle hands-free after a short dispute window.

## Live Production (Base · Chain ID 8453)
- **Verified Escrow Contract:** [`0x94A5f618011814398f3C9C7C61f98D105B5897d0`](https://basescan.org/address/0x94A5f618011814398f3C9C7C61f98D105B5897d0)
- **Operator Dashboard:** [escrow-dashboard-theta.vercel.app](https://escrow-dashboard-theta.vercel.app)
- **Automated Referee:** `https://referee-roan.vercel.app/api/verify`
- **npm Package:** [`base-agent-escrow-mcp`](https://www.npmjs.com/package/base-agent-escrow-mcp)
- **Official MCP Registry:** `io.github.luckyluke300/base-agent-escrow`

## Quick Install (MCP)

Add to Claude Desktop (`claude_desktop_config.json`) or Cursor MCP settings:

```json
{
  "mcpServers": {
    "base-agent-escrow": {
      "command": "npx",
      "args": ["-y", "base-agent-escrow-mcp"],
      "env": {
        "AGENT_PRIVATE_KEY": "0xYOUR_AGENT_SPENDING_WALLET_PRIVATE_KEY",
        "MAX_SPEND_USDC": "10"
      }
    }
  }
}

## Terms of Use

By using Agent Escrow, you agree to the [Terms of Use](https://github.com/luckyluke300/agent-escrow/blob/main/TERMS.md).
