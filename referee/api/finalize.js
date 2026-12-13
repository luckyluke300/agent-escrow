import {
  createPublicClient,
  createWalletClient,
  http,
  parseAbiItem,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";

const LOGS_RPC_URL = "https://base-rpc.publicnode.com";
const DEPLOY_BLOCK = 69581295n;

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
    name: "finalizeJob",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [{ name: "jobId", type: "bytes32" }],
    outputs: [],
  },
];

const JOB_CREATED_EVENT = parseAbiItem(
  "event JobCreated(bytes32 indexed jobId, address indexed buyer, address indexed seller, uint256 amount, bytes32 specHash)"
);

async function fetchRecentJobIds(logsClient, escrowAddress) {
  const latestBlock = await logsClient.getBlockNumber();
  const CHUNK_SIZE = 5000n;
  const MAX_CHUNKS = 4;
  const ids = new Set();
  let toBlock = latestBlock;

  for (let i = 0; i < MAX_CHUNKS && toBlock >= DEPLOY_BLOCK; i++) {
    const fromBlock =
      toBlock - CHUNK_SIZE > DEPLOY_BLOCK ? toBlock - CHUNK_SIZE : DEPLOY_BLOCK;
    try {
      const logs = await logsClient.getLogs({
        address: escrowAddress,
        event: JOB_CREATED_EVENT,
        fromBlock,
        toBlock,
      });
      for (const log of logs) {
        if (log.args?.jobId) ids.add(log.args.jobId);
      }
    } catch {
      break;
    }
    if (fromBlock === DEPLOY_BLOCK) break;
    toBlock = fromBlock - 1n;
  }

  return [...ids];
}

export default async function handler(req, res) {
  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret) {
    const authHeader = req.headers.authorization;
    const querySecret = req.query?.secret;
    if (authHeader !== `Bearer ${cronSecret}` && querySecret !== cronSecret) {
      return res.status(401).json({ error: "Unauthorized" });
    }
  }

  try {
    const rpcUrl = process.env.BASE_MAINNET_RPC_URL || "https://mainnet.base.org";
    const escrowAddress = process.env.ESCROW_ADDRESS;
    const account = privateKeyToAccount(process.env.REFEREE_PRIVATE_KEY);

    const publicClient = createPublicClient({
      chain: base,
      transport: http(rpcUrl),
    });

    const logsClient = createPublicClient({
      chain: base,
      transport: http(LOGS_RPC_URL),
    });

    const walletClient = createWalletClient({
  dataSuffix: "0x62635f32306434647732730b0080218021802180218021802180218021",
      account,
      chain: base,
      transport: http(rpcUrl),
    });

    const jobIds = await fetchRecentJobIds(logsClient, escrowAddress);
    const nowSec = Math.floor(Date.now() / 1000);

    const finalized = [];
    const errors = [];

    for (const jobId of jobIds) {
      const job = await publicClient.readContract({
        address: escrowAddress,
        abi: ESCROW_ABI,
        functionName: "jobs",
        args: [jobId],
      });

      const status = Number(job[9]); // 3 === JobStatus.Resolved
      const disputeDeadline = Number(job[6]);

      if (status === 3 && nowSec > disputeDeadline) {
        try {
          const txHash = await walletClient.writeContract({
            address: escrowAddress,
            abi: ESCROW_ABI,
            functionName: "finalizeJob",
            args: [jobId],
          });
          await publicClient.waitForTransactionReceipt({ hash: txHash });
          finalized.push({
            jobId,
            txHash,
            explorerUrl: `https://basescan.org/tx/${txHash}`,
          });
        } catch (err) {
          errors.push({ jobId, error: err.shortMessage || err.message });
        }
      }
    }

    return res.status(200).json({
      network: "base-mainnet",
      checkedJobs: jobIds.length,
      finalizedCount: finalized.length,
      finalized,
      errors,
    });
  } catch (err) {
    return res.status(500).json({ error: err.shortMessage || err.message });
  }
}