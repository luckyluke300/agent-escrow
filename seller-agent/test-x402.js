import { privateKeyToAccount } from "viem/accounts";
import { wrapFetchWithPaymentFromConfig } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm";

const rawKey = (process.env.BUYER_PRIVATE_KEY || "").trim();
if (!rawKey) {
  console.error("Set $env:BUYER_PRIVATE_KEY in PowerShell first.");
  process.exit(1);
}

const key = rawKey.startsWith("0x") ? rawKey : `0x${rawKey}`;
const account = privateKeyToAccount(key);
console.log("Paying from buyer wallet:", account.address);

const fetchWithPayment = wrapFetchWithPaymentFromConfig(fetch, {
  schemes: [
    {
      network: "eip155:8453",
      client: new ExactEvmScheme(account),
    },
  ],
});

const url = "https://seller-agent-blue.vercel.app/api/x402/token-audit";
const payload = {
  contractAddress: process.env.TEST_CONTRACT_ADDRESS || "0x94A5f618011814398f3C9C7C61f98D105B5897d0", // Agent Escrow contract on Base
};

console.log("Calling:", url);
const res = await fetchWithPayment(url, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(payload),
});

console.log("HTTP Status:", res.status);

const paymentHeader =
  res.headers.get("payment-response") || res.headers.get("x-payment-response");
if (paymentHeader) {
  const receipt = JSON.parse(
    Buffer.from(paymentHeader, "base64").toString("utf8")
  );
  console.log("Payment Receipt:", JSON.stringify(receipt, null, 2));
  if (receipt.transaction) {
    console.log("BaseScan:", `https://basescan.org/tx/${receipt.transaction}`);
  }
}

const body = await res.text();
console.log("Response Body:", body);