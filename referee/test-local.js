import { runVerifier } from "./lib/verifiers.js";

const schema = {
  type: "object",
  properties: {
    company: { type: "string" },
    revenueUsd: { type: "number" },
  },
  required: ["company", "revenueUsd"],
  additionalProperties: false,
};

console.log("Valid JSON test:", runVerifier("json-schema", {
  schema,
  output: { company: "Base Corp", revenueUsd: 250000 },
}));

console.log("Broken JSON test:", runVerifier("json-schema", {
  schema,
  output: { company: "Base Corp", revenueUsd: "not-a-number" },
}));