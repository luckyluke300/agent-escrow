import {
  createPublicClient,
  createWalletClient,
  http,
  keccak256,
  sha256,
  toBytes,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";
import { runVerifier } from "../lib/verifiers.js";

const BYTES32_REGEX = /^0x[0-9a-fA-F]{64}$/;
const MAX_PAYLOAD_BYTES = 100_000; // 100 KB limit to prevent JSON/schema DoS

const ESCROW_ABI = [
  {
    name: "paused",
    type: "function",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "bool" }],
  },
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
    name: "resolveJob",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "jobId", type: "bytes32" },
      { name: "passed", type: "bool" },
    ],
    outputs: [],
  },
];

const ERC20_ABI = [
  {
    name: "balanceOf",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ type: "", type: "uint256" }],
  },
];

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Use POST /api/verify" });
  }

  try {
    // 0. Fast off-chain validation before spending any RPC or gas
    const rawSize = Buffer.byteLength(JSON.stringify(req.body || {}), "utf8");
    if (rawSize > MAX_PAYLOAD_BYTES) {
      return res.status(413).json({ error: "Payload too large (max 100 KB)" });
    }

    const { jobId, verifierType = "json-schema", schema, input, output } = req.body || {};
    if (!jobId || !schema || input === undefined || output === undefined) {
      return res.status(400).json({ error: "Missing jobId, schema, input, or output" });
    }

    if (typeof jobId !== "string" || !BYTES32_REGEX.test(jobId)) {
      return res.status(400).json({ error: "Invalid bytes32 jobId format" });
    }

    const rpcUrl = process.env.BASE_MAINNET_RPC_URL || "https://mainnet.base.org";
    const escrowAddress = process.env.ESCROW_ADDRESS;
    const usdcAddress = process.env.USDC_ADDRESS;
    const account = privateKeyToAccount(process.env.REFEREE_PRIVATE_KEY);

    const publicClient = createPublicClient({
      chain: base,
      transport: http(rpcUrl),
    });

    const walletClient = createWalletClient({
  dataSuffix: "0x62635f32306434647732730b0080218021802180218021802180218021",
      account,
      chain: base,
      transport: http(rpcUrl),
    });

    // 1. Check contract pause state and on-chain job state directly
    const [isPaused, job] = await Promise.all([
      publicClient.readContract({
        address: escrowAddress,
        abi: ESCROW_ABI,
        functionName: "paused",
      }),
      publicClient.readContract({
        address: escrowAddress,
        abi: ESCROW_ABI,
        functionName: "jobs",
        args: [jobId],
      }),
    ]);

    if (isPaused) {
      return res.status(503).json({ error: "Escrow contract is currently paused" });
    }

    const amount = job[2];
    const specHash = job[7];
    const decisionHash = job[8];
    const status = Number(job[9]); // 2 === JobStatus.Submitted

    if (status !== 2) {
      return res.status(400).json({ error: `Job is not in Submitted status (status=${status})` });
    }

    // 2. Verify cryptographic hashes BEFORE spending gas (prevents third-party griefing)
    const computedSpecHash = keccak256(toBytes(JSON.stringify(schema)));
    const computedDecisionHash = sha256(
      toBytes(JSON.stringify(input) + JSON.stringify(output))
    );

    if (computedSpecHash.toLowerCase() !== specHash.toLowerCase()) {
      return res.status(400).json({ error: "Schema does not match on-chain specHash" });
    }

    if (computedDecisionHash.toLowerCase() !== decisionHash.toLowerCase()) {
      return res.status(400).json({ error: "Input/output does not match on-chain decisionHash" });
    }

    // 3. Verify actual USDC balance locked inside the escrow contract
    const vaultBalance = await publicClient.readContract({
      address: usdcAddress,
      abi: ERC20_ABI,
      functionName: "balanceOf",
      args: [escrowAddress],
    });

    if (vaultBalance < amount) {
      return res.status(400).json({ error: "Escrow contract USDC balance is lower than job amount" });
    }

    // 4. Run deterministic verifier
    const check = runVerifier(verifierType, { schema, output });

    // 5. Submit final pass/fail verdict on Base Mainnet
    const txHash = await walletClient.writeContract({
      address: escrowAddress,
      abi: ESCROW_ABI,
      functionName: "resolveJob",
      args: [jobId, check.passed],
    });

    await publicClient.waitForTransactionReceipt({ hash: txHash });

    return res.status(200).json({
      network: "base-mainnet",
      jobId,
      passed: check.passed,
      errors: check.errors,
      txHash,
      explorerUrl: `https://basescan.org/tx/${txHash}`,
    });
  } catch (err) {
    return res.status(500).json({ error: err.shortMessage || err.message });
  }
}