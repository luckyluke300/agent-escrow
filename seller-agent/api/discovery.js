const BASE_URL = "https://seller-agent-blue.vercel.app";

function parsePriceUsd(raw, fallback = "0.05") {
  if (!raw) return fallback;
  const cleaned = String(raw).trim().replace(/^\$/, "");
  return /^\d+(\.\d+)?$/.test(cleaned) ? cleaned : fallback;
}

const PRICE_AUDIT = parsePriceUsd(process.env.X402_PRICE_TOKEN_AUDIT, "0.05");
const PRICE_EXTRACT = parsePriceUsd(process.env.X402_PRICE_EXTRACT, "0.05");

const OPENAPI_SPEC = {
  openapi: "3.1.0",
  info: {
    title: "Base Agent Escrow — Seller Agent API",
    version: "1.1.0",
    description:
      "Pay-per-call x402 data services on Base Mainnet (USDC): ERC-20 token risk auditing and structured web/document extraction.",
    "x-guidance":
      "All endpoints accept JSON POST bodies and charge fixed USDC on Base Mainnet (eip155:8453) via x402 V2. Send a POST request to receive a 402 Payment-Required challenge, then retry with the PAYMENT-SIGNATURE header.",
  },
  servers: [{ url: BASE_URL }],
  paths: {
    "/api/x402/token-audit": {
      post: {
        operationId: "runTokenAudit",
        summary: "Base Mainnet Token & Contract Risk Audit",
        description:
          "Audits any Base Mainnet ERC-20 token or smart contract using GoPlus Security, Honeypot.is buy/sell simulation, and on-chain bytecode checks.",
        tags: ["Security", "Base", "DeFi"],
        "x-payment-info": {
          protocols: [{ x402: {} }],
          price: {
            mode: "fixed",
            currency: "USD",
            amount: PRICE_AUDIT,
          },
        },
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["contractAddress"],
                properties: {
                  contractAddress: {
                    type: "string",
                    pattern: "^0x[a-fA-F0-9]{40}$",
                    description: "Base Mainnet ERC-20 token or contract address (0x...)",
                    example: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
                  },
                },
                additionalProperties: false,
              },
            },
          },
        },
        responses: {
          200: {
            description: "Verified Base Mainnet token risk audit report",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["paymentRail", "service", "output"],
                  properties: {
                    paymentRail: { type: "string", example: "x402" },
                    service: { type: "string", example: "token-audit" },
                    output: {
                      type: "object",
                      required: [
                        "contractAddress",
                        "chain",
                        "isContract",
                        "tokenName",
                        "tokenSymbol",
                        "isOpenSource",
                        "isProxy",
                        "isMintable",
                        "isHoneypot",
                        "buyTaxPct",
                        "sellTaxPct",
                        "riskScore",
                        "verdict",
                        "flags",
                      ],
                      properties: {
                        contractAddress: { type: "string" },
                        chain: { type: "string" },
                        isContract: { type: "boolean" },
                        tokenName: { type: "string" },
                        tokenSymbol: { type: "string" },
                        isOpenSource: { type: "boolean" },
                        isProxy: { type: "boolean" },
                        isMintable: { type: "boolean" },
                        isHoneypot: { type: "boolean" },
                        buyTaxPct: { type: "number" },
                        sellTaxPct: { type: "number" },
                        riskScore: { type: "number" },
                        verdict: { type: "string" },
                        flags: { type: "array", items: { type: "string" } },
                      },
                    },
                  },
                },
              },
            },
          },
          402: {
            description: "Payment Required (x402 V2 Base Mainnet USDC challenge)",
          },
        },
      },
    },
    "/api/x402/extract": {
      post: {
        operationId: "runStructuredExtract",
        summary: "Structured Web & Document Extractor",
        description:
          "Extracts clean, schema-validated JSON (title, emails, URLs, monetary amounts, reference IDs, word count, summary) from any public URL or raw text.",
        tags: ["Extraction", "Data"],
        "x-payment-info": {
          protocols: [{ x402: {} }],
          price: {
            mode: "fixed",
            currency: "USD",
            amount: PRICE_EXTRACT,
          },
        },
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  text: {
                    type: "string",
                    description: "Raw document, email, or invoice text to extract from",
                    example:
                      "Vendor: Base Cloud Labs | Invoice INV-4029 | billing@basecloud.io | Total: $125.50",
                  },
                  url: {
                    type: "string",
                    format: "uri",
                    description: "Public HTTP/HTTPS webpage URL to fetch and extract from",
                    example: "https://example.com",
                  },
                },
                additionalProperties: false,
              },
            },
          },
        },
        responses: {
          200: {
            description: "Structured extraction result",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["paymentRail", "service", "output"],
                  properties: {
                    paymentRail: { type: "string", example: "x402" },
                    service: { type: "string", example: "extract" },
                    output: {
                      type: "object",
                      required: [
                        "sourceType",
                        "title",
                        "emails",
                        "urls",
                        "amounts",
                        "referenceIds",
                        "wordCount",
                        "summary",
                      ],
                      properties: {
                        sourceType: { type: "string" },
                        title: { type: "string" },
                        emails: { type: "array", items: { type: "string" } },
                        urls: { type: "array", items: { type: "string" } },
                        amounts: { type: "array", items: { type: "string" } },
                        referenceIds: { type: "array", items: { type: "string" } },
                        wordCount: { type: "number" },
                        summary: { type: "string" },
                      },
                    },
                  },
                },
              },
            },
          },
          402: {
            description: "Payment Required (x402 V2 Base Mainnet USDC challenge)",
          },
        },
      },
    },
  },
};

const WELL_KNOWN_X402 = {
  version: 1,
  resources: [
    `${BASE_URL}/api/x402/token-audit`,
    `${BASE_URL}/api/x402/extract`,
  ],
};

export default function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  if (req.method === "OPTIONS") return res.status(200).end();

  if (req.query.type === "well-known") {
    return res.status(200).json(WELL_KNOWN_X402);
  }
  return res.status(200).json(OPENAPI_SPEC);
}