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

const NETWORK = "eip155:8453"; // Base (CAIP-2)
const PAY_TO = getPayToAddress();
const PRICE_TOKEN_AUDIT = cleanEnv(process.env.X402_PRICE_TOKEN_AUDIT) || "$0.05";
const PRICE_EXTRACT = cleanEnv(process.env.X402_PRICE_EXTRACT) || "$0.05";
const FACILITATOR_URL =
  cleanEnv(process.env.X402_FACILITATOR_URL) || "https://facilitator.payai.network";

const PAYAI_SUPPORTED_FALLBACK = {
  kinds: [
    { x402Version: 2, scheme: "exact", network: "eip155:8453" },
    { x402Version: 1, scheme: "exact", network: "base" },
  ],
  extensions: [
    "bazaar",
    "eip2612GasSponsoring",
    "erc20ApprovalGasSponsoring",
    "builder-code",
  ],
  signers: {
    "eip155:*": [
      "0xc6699d2aadA6c36Dfea5C248DD70f9CB0235cB63",
      "0xB2Bd29925CBbCEA7628279c91945Ca5B98bf371B",
      "0x25659315106580ce2A787CeeC5efB2d347B539C9",
      "0xB8F41cB13b1f213da1E94E1b742ec1323235C48F",
      "0xe575fA51af90957d66FaB6d63355F1eD021b887b",
    ],
  },
};

const originalFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = async (input, init = {}) => {
  const url =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.toString()
        : input?.url || "";

  if (!url.startsWith(FACILITATOR_URL)) {
    return originalFetch(input, init);
  }

  const headers = new Headers(init.headers || {});
  if (!headers.has("User-Agent")) {
    headers.set("User-Agent", "AgentEscrow-x402/1.0");
  }
  if (!headers.has("Accept")) {
    headers.set("Accept", "application/json");
  }

  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const res = await originalFetch(input, {
        ...init,
        headers,
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (res.ok || res.status < 500) return res;
      lastErr = new Error(`Facilitator HTTP ${res.status}`);
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
    }
  }

  if (url.endsWith("/supported")) {
    return new Response(JSON.stringify(PAYAI_SUPPORTED_FALLBACK), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  throw lastErr;
};

const facilitatorClient = new HTTPFacilitatorClient({ url: FACILITATOR_URL });
const resourceServer = new x402ResourceServer(facilitatorClient).register(
  NETWORK,
  new ExactEvmScheme()
);

const app = express();
app.set("trust proxy", 1);
app.use(express.json());

// Expose x402 v2 headers for browser and agent clients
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
          "Base ERC-20 token and contract risk audit (GoPlus + Honeypot.is + bytecode check).",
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
