import fs from "fs";
import dotenv from "dotenv";
import {
  createPublicClient,
  createWalletClient,
  http,
  keccak256,
  sha256,
  toBytes,
  encodePacked,
  parseUnits,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { extractInvoiceData } from "./demo-seller.js";

// Load settings from your existing .env files
const mcpEnv = dotenv.parse(fs.readFileSync("./.env"));
const refereeEnv = dotenv.parse(fs.readFileSync("../referee/.env"));

const RPC_URL = mcpEnv.BASE_SEPOLIA_RPC_URL;
const ESCROW_ADDRESS = mcpEnv.ESCROW_ADDRESS;
const USDC_ADDRESS = mcpEnv.USDC_ADDRESS;
const REFEREE_URL = mcpEnv.REFEREE_URL;

const buyerAccount = privateKeyToAccount(mcpEnv.AGENT_PRIVATE_KEY);
const sellerAccount = privateKeyToAccount(refereeEnv.REFEREE_PRIVATE_KEY);

const publicClient = createPublicClient({ chain: baseSepolia, transport: http(RPC_URL) });
const buyerClient = createWalletClient({ account: buyerAccount, chain: baseSepolia, transport: http(RPC_URL) });
const sellerClient = createWalletClient({ account: sellerAccount, chain: baseSepolia, transport: http(RPC_URL) });

const ERC20_ABI = [
  {
    name: "approve",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [{ name: "spender", type: "address" }, { name: "amount", type: "uint256" }],
    outputs: [{ name: "", type: "bool" }],
  },
];

const ESCROW_ABI = [
  {
    name: "createJob",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "idempotencyKey", type: "bytes32" },
      { name: "seller", type: "address" },
      { name: "amount", type: "uint256" },
      { name: "deadline", type: "uint64" },
      { name: "specHash", type: "bytes32" },
      { name: "disputeWindow", type: "uint64" },
    ],
    outputs: [{ name: "jobId", type: "bytes32" }],
  },
  {
    name: "submitWork",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [{ name: "jobId", type: "bytes32" }, { name: "decisionHash", type: "bytes32" }],
    outputs: [],
  },
];

async function runRehearsal() {
  const schema = {
    type: "object",
    properties: {
      invoiceId: { type: "string" },
      vendor: { type: "string" },
      totalUsd: { type: "number" },
    },
    required: ["invoiceId", "vendor", "totalUsd"],
    additionalProperties: false,
  };

  const input = { text: "Vendor: Base Cloud Labs, Invoice INV-4029, Total Due: $125.50" };
  const amount = parseUnits("1", 6); // $1.00 USDC
  const idempotencyKey = keccak256(toBytes(`rehearsal-${Date.now()}`));
  const specHash = keccak256(toBytes(JSON.stringify(schema)));
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 3600);
  const disputeWindow = 300n; // 5 minutes

  console.log("\n1. Buyer approving $1 USDC for the escrow vault...");
  const approveTx = await buyerClient.writeContract({
    address: USDC_ADDRESS,
    abi: ERC20_ABI,
    functionName: "approve",
    args: [ESCROW_ADDRESS, amount],
  });
  await publicClient.waitForTransactionReceipt({ hash: approveTx });

  console.log("2. Buyer locking $1 USDC into AgentEscrow...");
  const createTx = await buyerClient.writeContract({
    address: ESCROW_ADDRESS,
    abi: ESCROW_ABI,
    functionName: "createJob",
    args: [idempotencyKey, sellerAccount.address, amount, deadline, specHash, disputeWindow],
  });
  await publicClient.waitForTransactionReceipt({ hash: createTx });

  const jobId = keccak256(encodePacked(["address", "bytes32"], [buyerAccount.address, idempotencyKey]));
  console.log(`   Job Created! jobId: ${jobId}`);

  console.log("3. Demo Seller running invoice extractor & submitting proof on-chain...");
  const output = extractInvoiceData(input.text);
  const decisionHash = sha256(toBytes(JSON.stringify(input) + JSON.stringify(output)));

  const submitTx = await sellerClient.writeContract({
    address: ESCROW_ADDRESS,
    abi: ESCROW_ABI,
    functionName: "submitWork",
    args: [jobId, decisionHash],
  });
  await publicClient.waitForTransactionReceipt({ hash: submitTx });
  console.log(`   Proof submitted! Tx: https://sepolia.basescan.org/tx/${submitTx}`);

  console.log("4. Calling live Vercel Automated Referee...");
  const res = await fetch(REFEREE_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jobId, schema, input, output }),
  });
  const verdict = await res.json();

  console.log("\n=== LIVE REFEREE VERDICT ===");
  console.log(JSON.stringify(verdict, null, 2));
  console.log("\nOpen your dashboard and click Refresh: https://escrow-dashboard-theta.vercel.app");
}

runRehearsal().catch((err) => {
  console.error("Rehearsal failed:", err.shortMessage || err.message);
});