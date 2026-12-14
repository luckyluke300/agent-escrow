import { privateKeyToAccount } from "viem/accounts";
import { wrapFetchWithPaymentFromConfig } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm";

const rawKey = (process.env.BUYER_PRIVATE_KEY || "").trim();
const key = rawKey.startsWith("0x") ? rawKey : `0x${rawKey}`;
const account = privateKeyToAccount(key);

const fetchWithPayment = wrapFetchWithPaymentFromConfig(fetch, {
  schemes: [{ network: "eip155:8453", client: new ExactEvmScheme(account) }],
});

const url = "https://seller-agent-blue.vercel.app/api/x402/extract";
console.log("Calling:", url);
const res = await fetchWithPayment(url, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ url: "https://docs.base.org", fields: ["title", "summary"] }),
});

console.log("HTTP Status:", res.status);
const paymentHeader = res.headers.get("payment-response") || res.headers.get("x-payment-response");
if (paymentHeader) {
  const receipt = JSON.parse(Buffer.from(paymentHeader, "base64").toString("utf8"));
  console.log("BaseScan:", `https://basescan.org/tx/${receipt.transaction}`);
}
console.log("Response:", await res.text());
