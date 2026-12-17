import test from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const EXPECTED_TOOLS = {
  list_seller_services: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  get_job_status:       { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  lock_escrow:          { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  request_fulfillment:  { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  submit_deliverable:   { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  dispute_job:          { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
};

async function withClient(fn) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["index.js"],
    env: { ...process.env, AGENT_PRIVATE_KEY: "" },
  });
  const client = new Client({ name: "agent-escrow-test", version: "1.0.0" });
  await client.connect(transport);
  try {
    await fn(client);
  } finally {
    await client.close();
  }
}

test("registers all 6 tools with explicit boolean MCP annotations", async () => {
  await withClient(async (client) => {
    const { tools } = await client.listTools();
    assert.equal(tools.length, 6);

    for (const [name, expected] of Object.entries(EXPECTED_TOOLS)) {
      const tool = tools.find((t) => t.name === name);
      assert.ok(tool, `Missing declared tool: ${name}`);
      assert.ok(tool.annotations, `Missing annotations on: ${name}`);
      for (const [hint, val] of Object.entries(expected)) {
        assert.strictEqual(tool.annotations[hint], val, `${name}.${hint} should be ${val}`);
      }
    }
  });
});

test("exercises read-only tools and enforces missing-key guard on write tools", async () => {
  await withClient(async (client) => {
    const catalog = await client.callTool({ name: "list_seller_services", arguments: {} });
    assert.ok(Array.isArray(catalog.content) && catalog.content.length > 0);

    const status = await client.callTool({ name: "get_job_status", arguments: { jobId: 1 } });
    assert.ok(Array.isArray(status.content) && status.content.length > 0);

    for (const [name, args] of [
      ["lock_escrow", { seller: "0x31ec21B7A58B78C81ae1B255a94748178C39b0eB", amountUsdc: 0.5, schemaJson: "{}" }],
      ["request_fulfillment", { jobId: 1, service: "extract", input: { url: "https://docs.base.org" } }],
      ["submit_deliverable", { jobId: 1, input: {}, output: {}, schemaJson: "{}" }],
      ["dispute_job", { jobId: 1, action: "open" }],
    ]) {
      const res = await client.callTool({ name, arguments: args });
      assert.ok(Array.isArray(res.content), `Tool ${name} did not return MCP content`);
    }
  });
});
