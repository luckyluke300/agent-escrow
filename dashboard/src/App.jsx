import { useEffect, useState, useCallback } from "react";
import {
  createPublicClient,
  createWalletClient,
  custom,
  http,
  formatUnits,
  parseAbiItem,
} from "viem";
import { base } from "viem/chains";

const ESCROW_ADDRESS =
  import.meta.env.VITE_ESCROW_ADDRESS ||
  "0x94A5f618011814398f3C9C7C61f98D105B5897d0";
const USDC_ADDRESS = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const RPC_URL =
  import.meta.env.VITE_BASE_MAINNET_RPC_URL || "https://mainnet.base.org";
const LOGS_RPC_URL = "https://base-rpc.publicnode.com";
const DEPLOY_BLOCK = 69581295n;
const STORAGE_KEY = "base_mainnet_escrow_pinned_jobs";

const STATUS_LABELS = [
  "None",
  "Funded",
  "Submitted",
  "Resolved",
  "Disputed",
  "Arbitration",
  "Completed",
  "Refunded",
];

const ESCROW_ABI = [
  { name: "paused", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "bool" }] },
  { name: "owner", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { name: "referee", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { name: "pause", type: "function", stateMutability: "nonpayable", inputs: [], outputs: [] },
  { name: "unpause", type: "function", stateMutability: "nonpayable", inputs: [], outputs: [] },
  {
    name: "finalizeJob",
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

const ERC20_ABI = [
  {
    name: "balanceOf",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ type: "uint256" }],
  },
];

const publicClient = createPublicClient({
  chain: base,
  transport: http(RPC_URL),
});

const logsClient = createPublicClient({
  chain: base,
  transport: http(LOGS_RPC_URL),
});

const shortAddr = (a) => (a ? `${a.slice(0, 6)}...${a.slice(-4)}` : "-");

function getPinnedJobIds() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
  } catch {
    return [];
  }
}

function pinJobId(jobId) {
  const existing = getPinnedJobIds();
  if (!existing.includes(jobId)) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([jobId, ...existing]));
  }
}

async function fetchLogsInChunks(eventAbi, latestBlock) {
  const CHUNK_SIZE = 5000n;
  const MAX_CHUNKS = 6;
  const results = [];
  let toBlock = latestBlock;

  for (let i = 0; i < MAX_CHUNKS && toBlock >= DEPLOY_BLOCK; i++) {
    const fromBlock =
      toBlock - CHUNK_SIZE > DEPLOY_BLOCK ? toBlock - CHUNK_SIZE : DEPLOY_BLOCK;
    try {
      const logs = await logsClient.getLogs({
        address: ESCROW_ADDRESS,
        event: eventAbi,
        fromBlock,
        toBlock,
      });
      results.push(...logs);
    } catch {
      break;
    }
    if (fromBlock === DEPLOY_BLOCK) break;
    toBlock = fromBlock - 1n;
  }
  return results;
}

export default function App() {
  const [wallet, setWallet] = useState(null);
  const [isPaused, setIsPaused] = useState(false);
  const [owner, setOwner] = useState("");
  const [referee, setReferee] = useState("");
  const [vaultUsdc, setVaultUsdc] = useState("0");
  const [collectedFees, setCollectedFees] = useState("0");
  const [jobs, setJobs] = useState([]);
  const [lookupId, setLookupId] = useState("");
  const [loading, setLoading] = useState(true);
  const [txMessage, setTxMessage] = useState("");

  const loadDashboard = useCallback(async (clearBanner = false) => {
    setLoading(true);
    if (clearBanner) setTxMessage("");
    try {
      const [pausedVal, ownerVal, refereeVal, vaultBal, latestBlock] = await Promise.all([
        publicClient.readContract({ address: ESCROW_ADDRESS, abi: ESCROW_ABI, functionName: "paused" }),
        publicClient.readContract({ address: ESCROW_ADDRESS, abi: ESCROW_ABI, functionName: "owner" }),
        publicClient.readContract({ address: ESCROW_ADDRESS, abi: ESCROW_ABI, functionName: "referee" }),
        publicClient.readContract({
          address: USDC_ADDRESS,
          abi: ERC20_ABI,
          functionName: "balanceOf",
          args: [ESCROW_ADDRESS],
        }),
        logsClient.getBlockNumber(),
      ]);

      setIsPaused(Boolean(pausedVal));
      setOwner(ownerVal);
      setReferee(refereeVal);
      setVaultUsdc(formatUnits(vaultBal, 6));

      const createdEvent = parseAbiItem(
        "event JobCreated(bytes32 indexed jobId, address indexed buyer, address indexed seller, uint256 amount, bytes32 specHash)"
      );
      const completedEvent = parseAbiItem(
        "event JobCompleted(bytes32 indexed jobId, address indexed seller, uint256 sellerAmount, uint256 fee)"
      );

      const [createdLogs, completedLogs] = await Promise.all([
        fetchLogsInChunks(createdEvent, latestBlock),
        fetchLogsInChunks(completedEvent, latestBlock),
      ]);

      const totalFees = completedLogs.reduce(
        (sum, log) => sum + (log.args.fee || 0n),
        0n
      );
      setCollectedFees(formatUnits(totalFees, 6));

      const scannedIds = createdLogs.map((l) => l.args.jobId);
      const allIds = [...new Set([...getPinnedJobIds(), ...scannedIds])];

      const detailedJobs = await Promise.all(
        allIds.map(async (jobId) => {
          const data = await publicClient.readContract({
            address: ESCROW_ADDRESS,
            abi: ESCROW_ABI,
            functionName: "jobs",
            args: [jobId],
          });
          return {
            jobId,
            buyer: data[0],
            seller: data[1],
            amount: formatUnits(data[2], 6),
            disputeDeadline: Number(data[6]),
            status: STATUS_LABELS[Number(data[9])] || "Unknown",
            refereePassed: data[10],
          };
        })
      );

      setJobs(detailedJobs.filter((j) => j.status !== "None"));
    } catch (err) {
      setTxMessage(`Read error: ${err.shortMessage || err.message}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  async function connectWallet() {
    if (!window.ethereum) {
      alert("Please install MetaMask to connect your wallet.");
      return null;
    }
    const [address] = await window.ethereum.request({ method: "eth_requestAccounts" });
    try {
      await window.ethereum.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: "0x2105" }], // Base (8453)
      });
    } catch {
      // User can switch manually if needed
    }
    setWallet(address);
    return address;
  }

  async function togglePause() {
    const activeWallet = wallet || (await connectWallet());
    if (!activeWallet) return;
    setTxMessage(isPaused ? "Unpausing contract..." : "Pausing contract...");
    try {
      const walletClient = createWalletClient({
        chain: base,
        transport: custom(window.ethereum),
      });
      const hash = await walletClient.writeContract({
        address: ESCROW_ADDRESS,
        abi: ESCROW_ABI,
        functionName: isPaused ? "unpause" : "pause",
        account: activeWallet,
      });
      await publicClient.waitForTransactionReceipt({ hash });
      setTxMessage(`Success! Tx: ${shortAddr(hash)}`);
      await loadDashboard(false);
    } catch (err) {
      setTxMessage(`Error: ${err.shortMessage || err.message}`);
    }
  }

  async function finalizePayout(jobId) {
    const activeWallet = wallet || (await connectWallet());
    if (!activeWallet) return;
    setTxMessage(`Finalizing payout for ${shortAddr(jobId)}...`);
    try {
      const walletClient = createWalletClient({
        chain: base,
        transport: custom(window.ethereum),
      });
      const hash = await walletClient.writeContract({
        address: ESCROW_ADDRESS,
        abi: ESCROW_ABI,
        functionName: "finalizeJob",
        args: [jobId],
        account: activeWallet,
      });
      await publicClient.waitForTransactionReceipt({ hash });
      setTxMessage(`Payout finalized! 99% sent to seller, 1% fee collected. Tx: ${shortAddr(hash)}`);
      await loadDashboard(false);
    } catch (err) {
      setTxMessage(`Finalize failed: ${err.shortMessage || err.message}`);
    }
  }

  async function handleLookup(e) {
    e.preventDefault();
    const id = lookupId.trim();
    if (!id.startsWith("0x") || id.length !== 66) {
      setTxMessage("Please paste a valid 66-character bytes32 jobId starting with 0x.");
      return;
    }
    pinJobId(id);
    setLookupId("");
    setTxMessage(`Pinned job ${shortAddr(id)} to your dashboard.`);
    await loadDashboard(false);
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const activeDisputes = jobs.filter(
    (j) => j.status === "Disputed" || j.status === "Arbitration"
  );

  return (
    <div style={styles.page}>
      <div style={styles.container}>
        <header style={styles.header}>
          <div>
            <h1 style={{ margin: 0, fontSize: 24 }}>Agent Escrow</h1>
            <p style={{ margin: "4px 0 0", color: "#94a3b8", fontSize: 13 }}>
              Operator Control Panel · <strong style={{ color: "#4ade80" }}>Base</strong> · <a href="https://github.com/luckyluke300/agent-escrow/blob/main/TERMS.md" target="_blank" rel="noreferrer" style={{ color: "#94a3b8", textDecoration: "underline" }}>Terms of Use</a> ·{" "}
              <a
                href={`https://basescan.org/address/${ESCROW_ADDRESS}`}
                target="_blank"
                rel="noreferrer"
                style={{ color: "#38bdf8" }}
              >
                {shortAddr(ESCROW_ADDRESS)}
              </a>
            </p>
          </div>
          <div style={{ display: "flex", gap: 10 }}>
            <button onClick={() => loadDashboard(true)} style={styles.btnSecondary}>
              Refresh
            </button>
            <button onClick={connectWallet} style={styles.btnPrimary}>
              {wallet ? `Connected: ${shortAddr(wallet)}` : "Connect Wallet"}
            </button>
            <button
              onClick={togglePause}
              style={isPaused ? styles.btnSuccess : styles.btnDanger}
            >
              {isPaused ? "Unpause Contract" : "Pause Contract"}
            </button>
          </div>
        </header>

        {txMessage && <div style={styles.banner}>{txMessage}</div>}

        <div style={styles.grid}>
          <div style={styles.card}>
            <div style={styles.label}>Contract Status</div>
            <div style={{ fontSize: 22, fontWeight: 700, color: isPaused ? "#f87171" : "#4ade80" }}>
              {loading ? "..." : isPaused ? "PAUSED" : "LIVE"}
            </div>
          </div>
          <div style={styles.card}>
            <div style={styles.label}>Locked in Vault</div>
            <div style={styles.metric}>${vaultUsdc} USDC</div>
          </div>
          <div style={styles.card}>
            <div style={styles.label}>Collected 1% Fees</div>
            <div style={styles.metric}>${collectedFees} USDC</div>
          </div>
          <div style={styles.card}>
            <div style={styles.label}>Active Disputes</div>
            <div style={styles.metric}>{activeDisputes.length}</div>
          </div>
        </div>

        <div style={styles.card}>
          <h2 style={styles.sectionTitle}>Pin / Inspect Any Job by ID</h2>
          <form onSubmit={handleLookup} style={{ display: "flex", gap: 8 }}>
            <input
              value={lookupId}
              onChange={(e) => setLookupId(e.target.value)}
              placeholder="Paste bytes32 jobId (0x...) to pin it to the table below"
              style={styles.input}
            />
            <button type="submit" style={styles.btnPrimary}>
              Pin Job
            </button>
          </form>
        </div>

        <div style={{ ...styles.card, marginTop: 16 }}>
          <h2 style={styles.sectionTitle}>Escrow Jobs & Verification Logs</h2>
          {jobs.length === 0 ? (
            <p style={{ color: "#94a3b8", fontSize: 14 }}>
              No Base jobs recorded yet.
            </p>
          ) : (
            <table style={styles.table}>
              <thead>
                <tr>
                  <th style={styles.th}>Job ID</th>
                  <th style={styles.th}>Buyer → Seller</th>
                  <th style={styles.th}>Amount</th>
                  <th style={styles.th}>Status</th>
                  <th style={styles.th}>Referee</th>
                  <th style={styles.th}>Action</th>
                </tr>
              </thead>
              <tbody>
                {jobs.map((j) => {
                  const canFinalize =
                    j.status === "Resolved" && nowSec > j.disputeDeadline;
                  const secsLeft = Math.max(0, j.disputeDeadline - nowSec);
                  return (
                    <tr key={j.jobId}>
                      <td style={styles.td}>{shortAddr(j.jobId)}</td>
                      <td style={styles.td}>
                        {shortAddr(j.buyer)} → {shortAddr(j.seller)}
                      </td>
                      <td style={styles.td}>${j.amount}</td>
                      <td style={styles.td}>{j.status}</td>
                      <td style={styles.td}>
                        {j.status === "Funded" || j.status === "Submitted"
                          ? "Pending"
                          : j.refereePassed
                          ? "PASS"
                          : "FAIL"}
                      </td>
                      <td style={styles.td}>
                        {canFinalize ? (
                          <button
                            onClick={() => finalizePayout(j.jobId)}
                            style={styles.btnSuccessSmall}
                          >
                            Finalize Payout
                          </button>
                        ) : j.status === "Resolved" ? (
                          <span style={{ color: "#94a3b8", fontSize: 12 }}>
                            Window: {Math.ceil(secsLeft / 60)}m left
                          </span>
                        ) : (
                          <span style={{ color: "#64748b", fontSize: 12 }}>—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        <footer style={{ marginTop: 20, fontSize: 12, color: "#64748b" }}>
          Admin Owner: {shortAddr(owner)} · Automated Referee: {shortAddr(referee)}
        </footer>
      </div>
    </div>
  );
}

const styles = {
  page: {
    minHeight: "100vh",
    background: "#0f172a",
    color: "#f8fafc",
    fontFamily: "system-ui, -apple-system, sans-serif",
    padding: "32px 16px",
  },
  container: { maxWidth: 960, margin: "0 auto" },
  header: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 12,
    marginBottom: 24,
  },
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
    gap: 12,
    marginBottom: 16,
  },
  card: {
    background: "#1e293b",
    border: "1px solid #334155",
    borderRadius: 10,
    padding: 16,
  },
  label: { fontSize: 12, color: "#94a3b8", marginBottom: 6 },
  metric: { fontSize: 22, fontWeight: 700 },
  sectionTitle: { margin: "0 0 12px", fontSize: 16 },
  banner: {
    background: "#1e3a8a",
    border: "1px solid #3b82f6",
    borderRadius: 8,
    padding: "10px 14px",
    marginBottom: 16,
    fontSize: 13,
  },
  input: {
    flex: 1,
    padding: "8px 12px",
    borderRadius: 6,
    border: "1px solid #475569",
    background: "#0f172a",
    color: "#f8fafc",
  },
  btnPrimary: {
    background: "#2563eb",
    color: "#fff",
    border: "none",
    borderRadius: 6,
    padding: "8px 14px",
    cursor: "pointer",
    fontWeight: 600,
  },
  btnSecondary: {
    background: "#334155",
    color: "#fff",
    border: "none",
    borderRadius: 6,
    padding: "8px 14px",
    cursor: "pointer",
  },
  btnDanger: {
    background: "#dc2626",
    color: "#fff",
    border: "none",
    borderRadius: 6,
    padding: "8px 14px",
    cursor: "pointer",
    fontWeight: 600,
  },
  btnSuccess: {
    background: "#16a34a",
    color: "#fff",
    border: "none",
    borderRadius: 6,
    padding: "8px 14px",
    cursor: "pointer",
    fontWeight: 600,
  },
  btnSuccessSmall: {
    background: "#16a34a",
    color: "#fff",
    border: "none",
    borderRadius: 6,
    padding: "5px 10px",
    cursor: "pointer",
    fontWeight: 600,
    fontSize: 12,
  },
  table: { width: "100%", borderCollapse: "collapse", fontSize: 13 },
  th: {
    textAlign: "left",
    padding: "8px 6px",
    borderBottom: "1px solid #334155",
    color: "#94a3b8",
  },
  td: { padding: "10px 6px", borderBottom: "1px solid #1e293b" },
};