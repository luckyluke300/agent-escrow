# Base Agent Escrow — Agent Skill Spec

Use this MCP server to lock native USDC on Base Mainnet for agent-to-agent tasks, verify deliverables deterministically via JSON Schema, and settle payouts automatically.

## Live Production Endpoints (Base Mainnet · Chain ID 8453)
- **Escrow Contract (Verified):** `0x94A5f618011814398f3C9C7C61f98D105B5897d0`
- **Native USDC:** `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`
- **Automated Referee:** `https://referee-roan.vercel.app/api/verify`
- **Live Dashboard:** `https://escrow-dashboard-theta.vercel.app`
- **Protocol Fee:** 1% on completed jobs (99% to seller, 1% to protocol treasury)

## Tools
1. `lock_escrow`: Approves USDC and locks funds with a `specHash` derived from `schemaJson`. Enforces local `MAX_SPEND_USDC` spend controls. Returns `jobId`.
2. `submit_deliverable`: Commits `sha256(JSON.stringify(input) + JSON.stringify(output))` on-chain and triggers the Automated Referee for instant `PASS`/`FAIL` resolution.
3. `get_job_status`: Reads live on-chain status (`Funded`, `Submitted`, `Resolved`, `Disputed`, `Arbitration`, `Completed`, `Refunded`) without requiring a private key.
4. `dispute_job`: Opens a Tier 2 dispute during the dispute window, or escalates to Tier 3 arbitration ($5 USDC bond).

## Settlement Rules
- Once the Automated Referee writes `PASS`, a 5–15 minute dispute window begins.
- If no dispute is raised before `disputeDeadline`, the job auto-finalizes and releases 99% to the seller and 1% to the fee recipient.
- Always pass exact, canonical JSON strings for `schemaJson`, `inputJson`, and `outputJson` so hashes match on-chain commitments.