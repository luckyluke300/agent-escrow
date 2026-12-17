import { keccak256, toBytes } from "viem";

export const SERVICES = {
  "token-audit": {
    id: "token-audit",
    name: "Base Token and Contract Risk Auditor",
    description:
      "Audits any Base ERC-20 token or contract using GoPlus Security, Honeypot.is buy/sell simulation, and onchain bytecode checks.",
    minPriceUsdc: Number(process.env.MIN_PRICE_TOKEN_AUDIT || "0.5"),
    inputExample: {
      contractAddress: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    },
    schema: {
      type: "object",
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
      additionalProperties: false,
    },
  },
  extract: {
    id: "extract",
    name: "Structured Web & Document Extractor",
    description:
      "Extracts clean, schema-validated structured JSON (title, emails, URLs, amounts, references, summary) from any public URL or raw document text.",
    minPriceUsdc: Number(process.env.MIN_PRICE_EXTRACT || "0.5"),
    inputExample: {
      text: "Vendor: Base Cloud Labs | Invoice INV-4029 | Contact: billing@basecloud.io | Total Due: $125.50",
    },
    schema: {
      type: "object",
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
      additionalProperties: false,
    },
  },
};

export function getServiceSpec(serviceId) {
  const svc = SERVICES[serviceId];
  if (!svc) return null;
  const schemaJson = JSON.stringify(svc.schema);
  const specHash = keccak256(toBytes(schemaJson));
  return { ...svc, schemaJson, specHash };
}