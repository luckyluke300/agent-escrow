import { privateKeyToAccount } from "viem/accounts";
import { SERVICES, getServiceSpec } from "../lib/schemas.js";

export default function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  if (req.method === "OPTIONS") return res.status(200).end();

  let sellerAddress = process.env.SELLER_ADDRESS || null;
  if (!sellerAddress && process.env.SELLER_PRIVATE_KEY) {
    const key = process.env.SELLER_PRIVATE_KEY.startsWith("0x")
      ? process.env.SELLER_PRIVATE_KEY
      : `0x${process.env.SELLER_PRIVATE_KEY}`;
    sellerAddress = privateKeyToAccount(key).address;
  }

  const x402Prices = {
    "token-audit": process.env.X402_PRICE_TOKEN_AUDIT || "$0.05",
    extract: process.env.X402_PRICE_EXTRACT || "$0.05",
  };

  const catalog = Object.keys(SERVICES).map((id) => {
    const svc = getServiceSpec(id);
    return {
      service: svc.id,
      name: svc.name,
      description: svc.description,
      escrow: {
        minPriceUsdc: svc.minPriceUsdc,
        fulfillEndpoint: "/api/fulfill",
        specHash: svc.specHash,
        schemaJson: svc.schemaJson,
      },
      x402: {
        price: x402Prices[id] || "$0.05",
        network: "eip155:8453",
        method: "POST",
        endpoint: `/api/x402/${svc.id}`,
      },
      inputExample: svc.inputExample,
    };
  });

  return res.status(200).json({
    agent: "Base Agent Escrow — Official Seller Agent",
    network: "base-mainnet",
    caip2: "eip155:8453",
    escrowContract:
      process.env.ESCROW_ADDRESS || "0x94A5f618011814398f3C9C7C61f98D105B5897d0",
    sellerAddress,
    paymentRails: {
      x402: "Instant HTTP 402 pay-per-call in Base USDC (gasless EIP-3009 via Coinbase CDP Facilitator).",
      escrow: "Lock USDC on Base Mainnet against schemaJson, then POST { jobId, service, input } to /api/fulfill for Referee-verified settlement.",
    },
    services: catalog,
  });
}