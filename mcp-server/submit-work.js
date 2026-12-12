import fs from "fs";
import dotenv from "dotenv";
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
import { extractInvoiceData } from "./demo-seller.js";

const jobId = process.argv[2];
if (!jobId || !jobId.startsWith("0x") || jobId.length !== 66) {
  console.error("Usage: node submit-work.js <bytes32_jobId>");
  process.exit(1);
}

const mcpEnv = dotenv.parse(fs.readFileSync("./.env"));
const mainnetEnv = dotenv.parse(fs.readFileSync("../.env.mainnet"));

const RPC_URL = mcpEnv.BASE_MAINNET_RPC_URL || mainnetEnv.BASE_MAINNET_RPC_URL;
const ESCROW_ADDRESS = mcpEnv.ESCROW_ADDRESS;
const REFEREE_URL = mcpEnv.REFEREE_URL;

// Uses Wallet A from .env.mainnet as the seller
const sellerAccount = privateKeyToAccount(mainnetEnv.DEPLOYER_PRIVATE_KEY);

const publicClient = createPublicClient({ chain: base, transport: http(RPC_URL) });
const sellerClient = createWalletClient({
  account: sellerAccount,
  chain: base,
  transport: http(RPC_URL),
});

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

async function run() {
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

  // Pre-check on-chain job before spending any gas
  const job = await publicClient.readContract({
    address: ESCROW_ADDRESS,
    abi: ESCROW_ABI,
    functionName: "jobs",
    args: [jobId],
  });

  const onChainSpecHash = job[7];
  const localSpecHash = keccak256(toBytes(JSON.stringify(schema)));
  if (onChainSpecHash.toLowerCase() !== localSpecHash.toLowerCase()) {
    console.error("Spec hash mismatch! Claude may have reordered the JSON schema keys.");
    console.error("On-chain:", onChainSpecHash);
    console.error("Local:   ", localSpecHash);
    process.exit(1);
  }

  const input = { text: "Vendor: Base Cloud Labs, Invoice INV-4029, Total Due: $125.50" };
  const output = extractInvoiceData(input.text);
  const decisionHash = sha256(toBytes(JSON.stringify(input) + JSON.stringify(output)));

  console.log("\n1. Seller submitting proof on Base Mainnet...");
  const submitTx = await sellerClient.writeContract({
    address: ESCROW_ADDRESS,
    abi: ESCROW_ABI,
    functionName: "submitWork",
    args: [jobId, decisionHash],
  });
  await publicClient.waitForTransactionReceipt({ hash: submitTx });
  console.log(`   Proof submitted! https://basescan.org/tx/${submitTx}`);

  console.log("2. Calling live Base Mainnet Referee...");
  const res = await fetch(REFEREE_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jobId, schema, input, output }),
  });
  const verdict = await res.json();

  console.log("\n=== LIVE BASE MAINNET REFEREE VERDICT ===");
  console.log(JSON.stringify(verdict, null, 2));
}

run().catch((err) => {
  console.error("Failed:", err.shortMessage || err.message);
});