import express from "express";
import { privateKeyToAccount } from "viem/accounts";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { runTokenAudit, runStructuredExtract } from "../lib/services.js";

function cleanEnv(val) {
  return val ? String(val).trim().replace(/^["']|["']$/g, "") : "";
}

function getPayToAddress() {
  const explicit = cleanEnv(process.env.SELLER_ADDRESS);
  if (explicit) return explicit;
  const rawKey = cleanEnv(process.env.SELLER_PRIVATE_KEY);
  if (rawKey) {
    const key = rawKey.startsWith("0x") ? rawKey : `0x${rawKey}`;
    return privateKeyToAccount(key).address;
  }
  return "0x31ec21B7A58B78C81ae1B255a94748178C39b0eB";
}

const NETWORK = "eip155:8453"; // Base Mainnet (CAIP-2)
const PAY_TO = getPayToAddress();
const PRICE_TOKEN_AUDIT = cleanEnv(process.env.X402_PRICE_TOKEN_AUDIT) || "$0.05";
const PRICE_EXTRACT = cleanEnv(process.env.X402_PRICE_EXTRACT) || "$0.05";
const FACILITATOR_URL =
  cleanEnv(process.env.X402_FACILITATOR_URL) || "https://facilitator.payai.network";

const facilitatorClient = new HTTPFacilitatorClient({ url: FACILITATOR_URL });
const resourceServer = new x402ResourceServer(facilitatorClient).register(
  NETWORK,
  new ExactEvmScheme()
);

const app = express();
app.set("trust proxy", 1);
app.use(express.json());

// Expose x402 V2 headers for browser and agent clients
app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, GET, OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, PAYMENT-SIGNATURE, X-PAYMENT"
  );
  res.setHeader(
    "Access-Control-Expose-Headers",
    "PAYMENT-REQUIRED, PAYMENT-RESPONSE"
  );
  if (req.method === "OPTIONS") return res.status(200).end();
  next();
});

app.use(
  paymentMiddleware(
    {
      "POST /api/x402/token-audit": {
        accepts: [
          {
            scheme: "exact",
            price: PRICE_TOKEN_AUDIT,
            network: NETWORK,
            payTo: PAY_TO,
          },
        ],
        description:
          "Base Mainnet ERC-20 token & contract risk audit (GoPlus + Honeypot.is + bytecode check).",
        mimeType: "application/json",
      },
      "POST /api/x402/extract": {
        accepts: [
          {
            scheme: "exact",
            price: PRICE_EXTRACT,
            network: NETWORK,
            payTo: PAY_TO,
          },
        ],
        description:
          "Structured JSON extraction (emails, URLs, amounts, reference IDs, summary) from any URL or text.",
        mimeType: "application/json",
      },
    },
    resourceServer
  )
);

app.post("/api/x402/token-audit", async (req, res) => {
  try {
    const result = await runTokenAudit(req.body || {});
    return res.status(200).json({
      paymentRail: "x402",
      service: "token-audit",
      output: result,
    });
  } catch (err) {
    return res.status(400).json({
      error: err.message || "Invalid input for token-audit",
    });
  }
});

app.post("/api/x402/extract", async (req, res) => {
  try {
    const result = await runStructuredExtract(req.body || {});
    return res.status(200).json({
      paymentRail: "x402",
      service: "extract",
      output: result,
    });
  } catch (err) {
    return res.status(400).json({
      error: err.message || "Invalid input for extract",
    });
  }
});

export default app;