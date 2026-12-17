import { createPublicClient, http, isAddress } from "viem";
import { base } from "viem/chains";

const RPC_URL = process.env.BASE_MAINNET_RPC_URL || "https://mainnet.base.org";
const publicClient = createPublicClient({ chain: base, transport: http(RPC_URL) });

async function safeFetchJson(url, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function runTokenAudit(input) {
  const rawAddr = String(input?.contractAddress || "").trim();
  if (!isAddress(rawAddr)) {
    throw new Error("input.contractAddress must be a valid 0x Base address");
  }
  const addrLower = rawAddr.toLowerCase();

  // 1. Check on-chain bytecode + GoPlus Security + Honeypot.is in parallel
  const [bytecode, goPlusRes, honeypotRes] = await Promise.all([
    publicClient.getCode({ address: rawAddr }).catch(() => "0x"),
    safeFetchJson(
      `https://api.gopluslabs.io/api/v1/token_security/8453?contract_addresses=${addrLower}`
    ),
    safeFetchJson(
      `https://api.honeypot.is/v2/IsHoneypot?address=${addrLower}&chainID=8453`
    ),
  ]);

  const isContract = Boolean(bytecode && bytecode !== "0x");
  const gp = goPlusRes?.result?.[addrLower] || {};
  const hpResult = honeypotRes?.honeypotResult || {};
  const hpSim = honeypotRes?.simulationResult || {};
  const hpToken = honeypotRes?.token || {};
  const hpSummary = honeypotRes?.summary || {};

  const tokenName = String(gp.token_name || hpToken.name || "Unknown");
  const tokenSymbol = String(gp.token_symbol || hpToken.symbol || "UNKNOWN");
  const isOpenSource = gp.is_open_source === "1" || honeypotRes?.contractCode?.openSource === true;
  const isProxy = gp.is_proxy === "1" || honeypotRes?.contractCode?.isProxy === true;
  const isMintable = gp.is_mintable === "1";
  const isHoneypot = gp.is_honeypot === "1" || hpResult.isHoneypot === true;

  const gpBuyTax = gp.buy_tax !== undefined && gp.buy_tax !== "" ? Number(gp.buy_tax) * 100 : null;
  const gpSellTax = gp.sell_tax !== undefined && gp.sell_tax !== "" ? Number(gp.sell_tax) * 100 : null;
  const buyTaxPct = Number((hpSim.buyTax ?? gpBuyTax ?? 0).toFixed(2));
  const sellTaxPct = Number((hpSim.sellTax ?? gpSellTax ?? 0).toFixed(2));

  const flags = [];
  let riskScore = 0;

  if (!isContract) {
    flags.push("NO_BYTECODE_AT_ADDRESS");
    riskScore += 100;
  }
  if (isHoneypot) {
    flags.push("HONEYPOT_DETECTED");
    riskScore += 85;
  }
  if (!isOpenSource && isContract) {
    flags.push("UNVERIFIED_SOURCE_CODE");
    riskScore += 25;
  }
  if (isProxy) {
    flags.push("UPGRADEABLE_PROXY");
    riskScore += 10;
  }
  if (isMintable) {
    flags.push("MINTABLE_SUPPLY");
    riskScore += 15;
  }
  if (gp.can_take_back_ownership === "1") {
    flags.push("CAN_RECLAIM_OWNERSHIP");
    riskScore += 25;
  }
  if (gp.hidden_owner === "1") {
    flags.push("HIDDEN_OWNER");
    riskScore += 20;
  }
  if (gp.is_blacklisted === "1") {
    flags.push("BLACKLIST_FUNCTION");
    riskScore += 10;
  }
  if (buyTaxPct > 5 || sellTaxPct > 5) {
    flags.push(`HIGH_TRADE_TAX_${buyTaxPct}/${sellTaxPct}`);
    riskScore += 20;
  }
  if (typeof hpSummary.riskLevel === "number" && hpSummary.riskLevel > riskScore) {
    riskScore = hpSummary.riskLevel;
  }

  riskScore = Math.min(100, Math.max(0, Math.round(riskScore)));

  let verdict = "LOW_RISK";
  if (isHoneypot || riskScore >= 80) verdict = "HONEYPOT_OR_CRITICAL";
  else if (riskScore >= 50) verdict = "HIGH_RISK";
  else if (riskScore >= 20) verdict = "CAUTION";

  return {
    contractAddress: rawAddr,
    chain: "base-mainnet",
    isContract,
    tokenName,
    tokenSymbol,
    isOpenSource,
    isProxy,
    isMintable,
    isHoneypot,
    buyTaxPct,
    sellTaxPct,
    riskScore,
    verdict,
    flags,
  };
}

function stripHtml(html) {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? titleMatch[1].replace(/\s+/g, " ").trim() : "";
  const cleaned = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim();
  return { title, text: cleaned };
}

export async function runStructuredExtract(input) {
  let sourceType = "text";
  let title = "Untitled Document";
  let rawText = "";

  if (input?.url) {
    const urlStr = String(input.url).trim();
    if (!/^https?:\/\//i.test(urlStr)) {
      throw new Error("input.url must start with http:// or https://");
    }
    sourceType = "url";
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(urlStr, {
        signal: controller.signal,
        headers: { "User-Agent": "BaseAgentEscrowExtractor/1.0" },
      });
      if (!res.ok) throw new Error(`Failed to fetch URL (HTTP ${res.status})`);
      const html = await res.text();
      const parsed = stripHtml(html);
      title = parsed.title || new URL(urlStr).hostname;
      rawText = parsed.text;
    } finally {
      clearTimeout(timer);
    }
  } else if (input?.text) {
    rawText = String(input.text).trim();
    const firstLine = rawText.split(/\r?\n|\|/)[0].trim();
    title = firstLine.slice(0, 80) || "Text Document";
  } else {
    throw new Error("Provide either input.url or input.text");
  }

  const emails = [
    ...new Set(rawText.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || []),
  ].slice(0, 25);

  const urls = [
    ...new Set(rawText.match(/https?:\/\/[^\s"'<>()]+/gi) || []),
  ].slice(0, 25);

  const amounts = [
    ...new Set(
      rawText.match(/(?:USD|USDC|EUR|GBP|KES|\$|€|£)\s?\d[\d,]*(?:\.\d{1,2})?|\d[\d,]*(?:\.\d{1,2})?\s?(?:USD|USDC)/gi) || []
    ),
  ].slice(0, 25);

  const referenceIds = [
    ...new Set(
      rawText.match(/\b(?:INV|ORD|TX|REF|ID|PO)-[A-Z0-9-]{2,20}\b/gi) || []
    ),
  ].slice(0, 25);

  const words = rawText.split(/\s+/).filter(Boolean);
  const wordCount = words.length;
  const summary = words.slice(0, 40).join(" ") + (wordCount > 40 ? "..." : "");

  return {
    sourceType,
    title,
    emails,
    urls,
    amounts,
    referenceIds,
    wordCount,
    summary,
  };
}