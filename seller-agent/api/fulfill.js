import {
  createPublicClient,
  createWalletClient,
  fallback,
  http,
  sha256,
  toBytes,
  formatUnits,
  parseUnits,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";
import { getServiceSpec } from "../lib/schemas.js";
import { runTokenAudit, runStructuredExtract } from "../lib/services.js";

function cleanEnv(val) {
  return val ? String(val).trim().replace(/^["']|["']$/g, "") : "";
}

const CUSTOM_RPC = cleanEnv(process.env.BASE_MAINNET_RPC_URL);
const ESCROW_ADDRESS =
  cleanEnv(process.env.ESCROW_ADDRESS) || "0x94A5f618011814398f3C9C7C61f98D105B5897d0";
const REFEREE_URL =
  cleanEnv(process.env.REFEREE_URL) || "https://referee-roan.vercel.app/api/verify";

const transports = CUSTOM_RPC
  ? [http(CUSTOM_RPC), http("https://mainnet.base.org")]
  : [http("https://mainnet.base.org"), http("https://base.llamarpc.com")];

const ESCROW_ABI = [
  {
    name: "jobs",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "jobId", type: "bytes32" }],
    outputs: [
      { name: "buyer", type: "address" },
      { name: "seller", type: "address" },
      { name: "amount", type: "uint256" },
      { name: "deadline", type: "uint64" },
      { name: "disputeWindow", type: "uint64" },
      { name: "submittedAt", type: "uint64" },
      { name: "disputeDeadline", type: "uint64" },
      { name: "specHash", type: "bytes32" },
      { name: "decisionHash", type: "bytes32" },
      { name: "status", type: "uint8" },
      { name: "refereePassed", type: "bool" },
      { name: "bondPayer", type: "address" },
    ],
  },
  {
    name: "submitWork",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "jobId", type: "bytes32" },
      { name: "decisionHash", type: "bytes32" },
    ],
    outputs: [],
  },
];

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Use POST with { jobId, service, input }" });
  }

  try {
    const rawKey = cleanEnv(process.env.SELLER_PRIVATE_KEY);
    if (!rawKey) {
      return res.status(500).json({ error: "SELLER_PRIVATE_KEY is not configured" });
    }
    const sellerKey = rawKey.startsWith("0x") ? rawKey : `0x${rawKey}`;
    const sellerAccount = privateKeyToAccount(sellerKey);

    const { jobId, service, input } = req.body || {};
    if (!jobId || !jobId.startsWith("0x") || jobId.length !== 66) {
      return res.status(400).json({ error: "Invalid bytes32 jobId" });
    }

    const spec = getServiceSpec(service);
    if (!spec) {
      return res.status(400).json({
        error: `Unknown service "${service}". Valid services: "token-audit", "extract"`,
      });
    }

    const transport = fallback(transports);
    const publicClient = createPublicClient({ chain: base, transport });
    const walletClient = createWalletClient({
  dataSuffix: "0x62635f32306434647732730b0080218021802180218021802180218021",
      account: sellerAccount,
      chain: base,
      transport,
    });

    // 1. Verify on-chain escrow funding before doing any work
    const job = await publicClient.readContract({
      address: ESCROW_ADDRESS,
      abi: ESCROW_ABI,
      functionName: "jobs",
      args: [jobId],
    });

    const [, onChainSeller, amount, , , , , onChainSpecHash, , status] = job;
    const minAmountAtomic = parseUnits(String(spec.minPriceUsdc), 6);

    if (Number(status) !== 1) {
      return res.status(400).json({
        error: `Job is not in Funded status (current status code: ${Number(status)})`,
      });
    }
    if (onChainSeller.toLowerCase() !== sellerAccount.address.toLowerCase()) {
      return res.status(403).json({
        error: `Job seller (${onChainSeller}) does not match this Seller Agent (${sellerAccount.address})`,
      });
    }
    if (amount < minAmountAtomic) {
      return res.status(402).json({
        error: `Escrowed $${formatUnits(amount, 6)} USDC is below minimum $${spec.minPriceUsdc} USDC for ${service}`,
      });
    }
    if (onChainSpecHash.toLowerCase() !== spec.specHash.toLowerCase()) {
      return res.status(400).json({
        error: "On-chain specHash does not match this service's canonical schemaJson. Fetch /api/catalog for the exact schemaJson.",
        expectedSpecHash: spec.specHash,
        onChainSpecHash,
      });
    }

    // 2. Execute the requested service
    const output =
      service === "token-audit"
        ? await runTokenAudit(input)
        : await runStructuredExtract(input);

    // 3. Commit decisionHash on Base Mainnet
    const decisionHash = sha256(
      toBytes(JSON.stringify(input) + JSON.stringify(output))
    );

    const submitTxHash = await walletClient.writeContract({
      address: ESCROW_ADDRESS,
      abi: ESCROW_ABI,
      functionName: "submitWork",
      args: [jobId, decisionHash],
    });
    await publicClient.waitForTransactionReceipt({ hash: submitTxHash });

    // 4. Trigger the live Automated Referee
    const refRes = await fetch(REFEREE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jobId,
        schema: spec.schema,
        input,
        output,
      }),
    });
    const refereeResult = await refRes.json();

    return res.status(200).json({
      network: "base-mainnet",
      service,
      jobId,
      seller: sellerAccount.address,
      output,
      decisionHash,
      submitTxHash,
      explorerUrl: `https://basescan.org/tx/${submitTxHash}`,
      refereeResult,
    });
  } catch (err) {
    return res.status(500).json({
      error: err.shortMessage || err.message || "Seller agent execution failed",
      details: err.details || err.cause?.message || err.message,
      status: err.status || null,
    });
  }
}