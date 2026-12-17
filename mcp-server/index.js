#!/usr/bin/env node
import { fileURLToPath } from "url";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  createPublicClient,
  createWalletClient,
  http,
  keccak256,
  sha256,
  toBytes,
  encodePacked,
  parseUnits,
  formatUnits,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";

const RPC_URL = process.env.BASE_MAINNET_RPC_URL || "https://mainnet.base.org";
const ESCROW_ADDRESS =
  process.env.ESCROW_ADDRESS || "0x94A5f618011814398f3C9C7C61f98D105B5897d0";
const USDC_ADDRESS =
  process.env.USDC_ADDRESS || "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const REFEREE_URL =
  process.env.REFEREE_URL || "https://referee-roan.vercel.app/api/verify";
const DEFAULT_SELLER_URL =
  process.env.SELLER_AGENT_URL || "https://seller-agent-blue.vercel.app";
const MAX_SPEND_USDC = Number(process.env.MAX_SPEND_USDC || "10");

const publicClient = createPublicClient({
  chain: base,
  transport: http(RPC_URL),
});

function getSigner() {
  const key = process.env.AGENT_PRIVATE_KEY;
  if (!key) {
    return null;
  }
  const normalizedKey = key.startsWith("0x") ? key : `0x${key}`;
  const account = privateKeyToAccount(normalizedKey);
  const walletClient = createWalletClient({
  dataSuffix: "0x62635f32306434647732730b0080218021802180218021802180218021",
    account,
    chain: base,
    transport: http(RPC_URL),
  });
  return { account, walletClient };
}

const STATUS_NAMES = [
  "None",
  "Funded",
  "Submitted",
  "Resolved",
  "Disputed",
  "Arbitration",
  "Completed",
  "Refunded",
];

const ERC20_ABI = [
  {
    name: "approve",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "spender", type: "address" },
      { name: "amount", type: "uint256" },
    ],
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
    inputs: [
      { name: "jobId", type: "bytes32" },
      { name: "decisionHash", type: "bytes32" },
    ],
    outputs: [],
  },
  {
    name: "requestDispute",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [{ name: "jobId", type: "bytes32" }],
    outputs: [],
  },
  {
    name: "escalateDispute",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [{ name: "jobId", type: "bytes32" }],
    outputs: [],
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
];

const server = new McpServer({
  name: "base-agent-escrow",
  version: "1.1.0",
});

// Tool 1: Discover available paid Seller Agent services & exact JSON schemas
server.tool(
  "list_seller_services",
  "Fetch the live catalog of paid Base Seller Agent services, minimum USDC prices, seller address, and exact JSON Schemas.",
  {
    sellerUrl: z
      .string()
      .optional()
      .describe("Optional custom seller agent base URL (defaults to official Agent Escrow Seller Agent)"),
  }, {"readOnlyHint":true,"destructiveHint":false,"idempotentHint":true,"openWorldHint":true},
  async ({ sellerUrl }) => {
    const baseUrl = (sellerUrl || DEFAULT_SELLER_URL).replace(/\/+$/, "");
    const res = await fetch(`${baseUrl}/api/catalog`);
    if (!res.ok) {
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ error: `Catalog request failed (HTTP ${res.status})` }),
          },
        ],
      };
    }
    const catalog = await res.json();
    return {
      content: [{ type: "text", text: JSON.stringify(catalog, null, 2) }],
    };
  }
);

// Tool 2: Lock USDC in Base escrow (with client spendControls enforced)
server.tool(
  "lock_escrow",
  "Lock USDC in Base escrow for a seller agent with a JSON Schema spec.",
  {
    idempotencyKey: z.string().describe("Unique job key to prevent duplicate charges"),
    seller: z.string().describe("Seller wallet address (0x...)"),
    amountUsdc: z.number().positive().describe("Amount in USDC (e.g., 0.5 for $0.50)"),
    deadlineMinutes: z.number().int().min(5).default(60),
    disputeWindowMinutes: z.number().int().min(5).max(15).default(5),
    schemaJson: z.string().describe("Exact stringified JSON Schema used by the referee"),
  }, {"readOnlyHint":false,"destructiveHint":true,"idempotentHint":false,"openWorldHint":true},
  async ({
    idempotencyKey,
    seller,
    amountUsdc,
    deadlineMinutes,
    disputeWindowMinutes,
    schemaJson,
  }) => {
    const signer = getSigner();
    if (!signer) {
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              error: "AGENT_PRIVATE_KEY is required in environment variables to lock escrow.",
            }),
          },
        ],
      };
    }

    if (amountUsdc > MAX_SPEND_USDC) {
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              error: `Blocked by spendControls: $${amountUsdc} exceeds MAX_SPEND_USDC ($${MAX_SPEND_USDC})`,
            }),
          },
        ],
      };
    }

    const { account, walletClient } = signer;
    const amountAtomic = parseUnits(String(amountUsdc), 6);
    const keyBytes = keccak256(toBytes(idempotencyKey));
    const specHash = keccak256(toBytes(JSON.stringify(JSON.parse(schemaJson))));
    const deadline = BigInt(Math.floor(Date.now() / 1000) + deadlineMinutes * 60);
    const disputeWindow = BigInt(disputeWindowMinutes * 60);

    const approveTx = await walletClient.writeContract({
      address: USDC_ADDRESS,
      abi: ERC20_ABI,
      functionName: "approve",
      args: [ESCROW_ADDRESS, amountAtomic],
    });
    await publicClient.waitForTransactionReceipt({ hash: approveTx });

    const txHash = await walletClient.writeContract({
      address: ESCROW_ADDRESS,
      abi: ESCROW_ABI,
      functionName: "createJob",
      args: [keyBytes, seller, amountAtomic, deadline, specHash, disputeWindow],
    });
    await publicClient.waitForTransactionReceipt({ hash: txHash });

    const jobId = keccak256(
      encodePacked(["address", "bytes32"], [account.address, keyBytes])
    );

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            {
              network: "base-mainnet",
              jobId,
              status: "Funded",
              txHash,
              specHash,
              explorerUrl: `https://basescan.org/tx/${txHash}`,
            },
            null,
            2
          ),
        },
      ],
    };
  }
);

// Tool 3: Trigger a funded Seller Agent to fulfill the job & run automated verification
server.tool(
  "request_fulfillment",
  "Request the live Seller Agent to execute a funded escrow job, commit proof onchain, trigger the Referee, and return the verified JSON deliverable.",
  {
    jobId: z.string().describe("Funded bytes32 jobId (0x...) returned by lock_escrow"),
    service: z.string().describe('Service ID from list_seller_services (e.g., "token-audit" or "extract")'),
    inputJson: z.string().describe("Stringified JSON input matching the service's expected input"),
    sellerUrl: z
      .string()
      .optional()
      .describe("Optional custom seller agent base URL (defaults to official Seller Agent)"),
  }, {"readOnlyHint":false,"destructiveHint":false,"idempotentHint":false,"openWorldHint":true},
  async ({ jobId, service, inputJson, sellerUrl }) => {
    const baseUrl = (sellerUrl || DEFAULT_SELLER_URL).replace(/\/+$/, "");
    const input = JSON.parse(inputJson);

    const res = await fetch(`${baseUrl}/api/fulfill`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jobId, service, input }),
    });
    const data = await res.json();
    return {
      content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    };
  }
);

// Tool 4: Submit deliverable proof manually & trigger the Automated Referee
server.tool(
  "submit_deliverable",
  "Commit decisionHash on Base and trigger the live Vercel referee for instant verification.",
  {
    jobId: z.string().describe("Bytes32 jobId (0x...)"),
    schemaJson: z.string().describe("Original stringified JSON Schema"),
    inputJson: z.string().describe("Stringified job input"),
    outputJson: z.string().describe("Stringified seller output"),
  }, {"readOnlyHint":false,"destructiveHint":false,"idempotentHint":false,"openWorldHint":true},
  async ({ jobId, schemaJson, inputJson, outputJson }) => {
    const signer = getSigner();
    if (!signer) {
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              error: "AGENT_PRIVATE_KEY is required in environment variables to submit work.",
            }),
          },
        ],
      };
    }

    const { walletClient } = signer;
    const schema = JSON.parse(schemaJson);
    const input = JSON.parse(inputJson);
    const output = JSON.parse(outputJson);

    const decisionHash = sha256(
      toBytes(JSON.stringify(input) + JSON.stringify(output))
    );

    const txHash = await walletClient.writeContract({
      address: ESCROW_ADDRESS,
      abi: ESCROW_ABI,
      functionName: "submitWork",
      args: [jobId, decisionHash],
    });
    await publicClient.waitForTransactionReceipt({ hash: txHash });

    const refRes = await fetch(REFEREE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jobId, schema, input, output }),
    });
    const refereeResult = await refRes.json();

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            { submitTxHash: txHash, decisionHash, refereeResult },
            null,
            2
          ),
        },
      ],
    };
  }
);

// Tool 5: Read live job status from Base (works without a private key)
server.tool(
  "get_job_status",
  "Check the live onchain status of an escrow job on Base.",
  { jobId: z.string().describe("Bytes32 jobId (0x...)") }, {"readOnlyHint":true,"destructiveHint":false,"idempotentHint":true,"openWorldHint":true},
  async ({ jobId }) => {
    const job = await publicClient.readContract({
      address: ESCROW_ADDRESS,
      abi: ESCROW_ABI,
      functionName: "jobs",
      args: [jobId],
    });

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            {
              network: "base-mainnet",
              jobId,
              buyer: job[0],
              seller: job[1],
              amountUsdc: formatUnits(job[2], 6),
              status: STATUS_NAMES[Number(job[9])] || "Unknown",
              refereePassed: job[10],
              specHash: job[7],
              decisionHash: job[8],
            },
            null,
            2
          ),
        },
      ],
    };
  }
);

// Tool 6: Open a Tier 2 dispute or escalate to Tier 3 ($5 USDC bond)
server.tool(
  "dispute_job",
  "Open a Tier 2 dispute during the dispute window, or escalate to Tier 3 human arbitration.",
  {
    jobId: z.string().describe("Bytes32 jobId (0x...)"),
    escalateToTier3: z.boolean().default(false),
  }, {"readOnlyHint":false,"destructiveHint":true,"idempotentHint":false,"openWorldHint":true},
  async ({ jobId, escalateToTier3 }) => {
    const signer = getSigner();
    if (!signer) {
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              error: "AGENT_PRIVATE_KEY is required in environment variables to open a dispute.",
            }),
          },
        ],
      };
    }

    const { walletClient } = signer;

    if (escalateToTier3) {
      const bond = parseUnits("5", 6);
      const approveTx = await walletClient.writeContract({
        address: USDC_ADDRESS,
        abi: ERC20_ABI,
        functionName: "approve",
        args: [ESCROW_ADDRESS, bond],
      });
      await publicClient.waitForTransactionReceipt({ hash: approveTx });

      const txHash = await walletClient.writeContract({
        address: ESCROW_ADDRESS,
        abi: ESCROW_ABI,
        functionName: "escalateDispute",
        args: [jobId],
      });
      await publicClient.waitForTransactionReceipt({ hash: txHash });
      return {
        content: [{ type: "text", text: JSON.stringify({ tier: 3, txHash }) }],
      };
    }

    const txHash = await walletClient.writeContract({
      address: ESCROW_ADDRESS,
      abi: ESCROW_ABI,
      functionName: "requestDispute",
      args: [jobId],
    });
    await publicClient.waitForTransactionReceipt({ hash: txHash });
    return {
      content: [{ type: "text", text: JSON.stringify({ tier: 2, txHash }) }],
    };
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);