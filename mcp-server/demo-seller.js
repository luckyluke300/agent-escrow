// First-party Demo Seller Agent: Structured JSON Invoice Extractor
export function extractInvoiceData(rawText) {
  const companyMatch = rawText.match(/Vendor:\s*([^\n,]+)/i);
  const amountMatch = rawText.match(/\$([0-9]+(?:\.[0-9]+)?)/);
  const idMatch = rawText.match(/INV-[0-9]+/i);

  return {
    invoiceId: idMatch ? idMatch[0].toUpperCase() : "UNKNOWN",
    vendor: companyMatch ? companyMatch[1].trim() : "Unknown Vendor",
    totalUsd: amountMatch ? Number(amountMatch[1]) : 0,
  };
}

// Quick self-test when run directly
const sampleInput = "Vendor: Base Cloud Labs, Invoice INV-4029, Total Due: $125.50";
const result = extractInvoiceData(sampleInput);
console.log("Demo Seller Input:", sampleInput);
console.log("Demo Seller JSON Output:", JSON.stringify(result, null, 2));