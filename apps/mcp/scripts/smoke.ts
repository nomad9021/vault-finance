/**
 * Self-check against a running server: starts the built MCP server over stdio,
 * reads, makes a category + rule, auto-categorizes, and checks a refused route.
 *   VAULT_URL=http://127.0.0.1:18555 VAULT_TOKEN=vfk_… pnpm smoke
 */
import { strict as assert } from "node:assert";
import { Client } from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const client = new Client({ name: "vault-smoke", version: "1.0.0" });
await client.connect(new StdioClientTransport({
  command: "node",
  args: ["dist/index.js"],
  env: { ...getDefaultEnvironment(), VAULT_URL: process.env.VAULT_URL ?? "", VAULT_TOKEN: process.env.VAULT_TOKEN ?? "" },
}));
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = await client.callTool({ name, arguments: args });
  const text = (r.content as { text: string }[])[0]!.text;
  return { isError: Boolean(r.isError), text, json: () => JSON.parse(text) };
};

const { tools } = await client.listTools();
console.error(`${tools.length} tools`);

const summary = await call("vault_merchant_summary", { from: "2026-01-01" });
assert.ok(!summary.isError, summary.text);
console.error(summary.text.slice(0, 600));

const cat = await call("vault_create_category", { name: "Coffee shops", color: "#8b5a2b" });
assert.ok(!cat.isError, cat.text);
const rule = await call("vault_add_rule", { keyword: "starbucks", category_id: cat.json().id });
assert.ok(!rule.isError, rule.text);
const auto = await call("vault_autocategorize");
assert.ok(!auto.isError, auto.text);
console.error("autocategorize:", auto.text);

const coffee = await call("vault_search_transactions", { category_id: cat.json().id });
assert.equal(coffee.json().totalCount, 2, coffee.text);

const report = await call("vault_get", { path: "/cashflow/summary" });
assert.ok(!report.isError, report.text);

const refused = await call("vault_get", { path: "/auth/sessions" });
assert.ok(refused.isError && refused.text.includes("403"), refused.text);
const invalid = await call("vault_create_category", { name: "" });
assert.ok(invalid.isError, "empty name should be rejected");

await client.close();
console.error("Smoke test passed");
