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

  const catalog = Object.keys(SERVICES).map((id) => {
    const svc = getServiceSpec(id);
    return {
      service: svc.id,
      name: svc.name,
      description: svc.description,
      minPriceUsdc: svc.minPriceUsdc,
      specHash: svc.specHash,
      schemaJson: svc.schemaJson,
      inputExample: svc.inputExample,
    };
  });

  return res.status(200).json({
    agent: "Base Agent Escrow — Official Seller Agent",
    network: "base-mainnet",
    escrowContract:
      process.env.ESCROW_ADDRESS || "0x94A5f618011814398f3C9C7C61f98D105B5897d0",
    sellerAddress,
    fulfillEndpoint: "/api/fulfill",
    instructions:
      "1. Call lock_escrow using the exact schemaJson and sellerAddress below. 2. POST { jobId, service, input } to /api/fulfill to receive verified JSON output.",
    services: catalog,
  });
}