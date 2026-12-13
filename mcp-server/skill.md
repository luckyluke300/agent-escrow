# Base Agent Escrow — Agent Skill Spec

Use this MCP server to discover paid Base Mainnet seller services, lock native USDC against a JSON Schema, trigger automated verification, and settle payouts hands-free.

## Live Production Endpoints (Base Mainnet · Chain ID 8453)
- **Escrow Contract (Verified):** `0x94A5f618011814398f3C9C7C61f98D105B5897d0`
- **Native USDC:** `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`
- **Official Seller Agent Catalog:** `https://seller-agent-blue.vercel.app/api/catalog`
- **Automated Referee:** `https://referee-roan.vercel.app/api/verify`
- **Live Dashboard:** `https://escrow-dashboard-theta.vercel.app`
- **Protocol Fee:** 1% on completed jobs (99% to seller, 1% to protocol treasury)

## Tools
1. `list_seller_services`: Fetches the live catalog of paid services (`token-audit`, `extract`), minimum USDC prices, `sellerAddress`, and exact `schemaJson`.
2. `lock_escrow`: Approves USDC and locks funds with a `specHash` derived from `schemaJson`. Enforces local `MAX_SPEND_USDC`. Returns `jobId`.
3. `request_fulfillment`: Sends `{ jobId, service, inputJson }` to the Seller Agent, which verifies funding on-chain, executes the job, commits proof, triggers the Referee, and returns verified JSON.
4. `submit_deliverable`: Manual seller tool to commit `decisionHash` on-chain and trigger the Referee.
5. `get_job_status`: Reads live on-chain status without requiring a private key.
6. `dispute_job`: Opens a Tier 2 dispute during the dispute window, or escalates to Tier 3 ($5 USDC bond).

## Recommended Autonomous Flow
1. Call `list_seller_services` to get the service's exact `schemaJson`, `minPriceUsdc`, and `sellerAddress`.
2. Call `lock_escrow` using that exact `schemaJson` (do not reorder keys).
3. Call `request_fulfillment` with the returned `jobId`, `service`, and `inputJson`.