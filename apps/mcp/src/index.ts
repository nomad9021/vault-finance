#!/usr/bin/env node
/**
 * Vault Finance MCP server (stdio). Lets Claude read and organize the
 * household's finances through a scoped API token:
 *
 *   VAULT_URL    server address, e.g. https://vault.local:8443
 *   VAULT_TOKEN  a `vfk_…` token (Settings or `vault api-token create Claude`)
 *
 *   VAULT_CERT_SHA256  optional pin of the server certificate's SHA-256
 *                      (hex, colons optional) — same trust-on-first-use pin
 *                      the desktop app keeps. Required for a self-signed
 *                      certificate; the token is only sent after it matches.
 * The server decides what the token may do; this process only shapes requests
 * and trims responses for the model.
 */
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { connect as tlsConnect, type TLSSocket } from "node:tls";
import * as z from "zod/v4";

const BASE = (process.env.VAULT_URL ?? "").replace(/\/+$/, "");
const TOKEN = process.env.VAULT_TOKEN ?? "";
const PIN = (process.env.VAULT_CERT_SHA256 ?? "").replace(/:/g, "").toLowerCase();
const MAX_CHARS = 60_000;

/** TLS socket to host:port whose certificate matches PIN; rejects before any byte of the request is sent. */
function pinnedSocket(url: URL): Promise<TLSSocket> {
  return new Promise((resolve, reject) => {
    const sock = tlsConnect({
      host: url.hostname,
      port: Number(url.port || 443),
      ...(isIP(url.hostname) ? {} : { servername: url.hostname }),
      rejectUnauthorized: false, // trust comes from the pin below instead
    });
    sock.setTimeout(15_000, () => sock.destroy(new Error("TLS connect timed out")));
    sock.once("error", reject);
    sock.once("secureConnect", () => {
      const got = sock.getPeerCertificate().fingerprint256?.replace(/:/g, "").toLowerCase();
      if (got !== PIN) {
        sock.destroy();
        reject(new Error(`server certificate SHA-256 ${got} doesn't match VAULT_CERT_SHA256 — refusing to send the token`));
      } else resolve(sock);
    });
  });
}

/** Minimal fetch over a pinned TLS socket. */
async function pinnedFetch(url: URL, init: { method: string; headers: Record<string, string>; body?: string }): Promise<{ status: number; ok: boolean; text: () => Promise<string> }> {
  const sock = await pinnedSocket(url);
  const agent = new HttpsAgent();
  agent.createConnection = () => sock; // reuse the already-verified socket
  return new Promise((resolve, reject) => {
    const req = httpsRequest(url, { method: init.method, headers: init.headers, agent, timeout: 30_000 }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => {
        const status = res.statusCode ?? 0;
        resolve({ status, ok: status >= 200 && status < 300, text: async () => Buffer.concat(chunks).toString("utf8") });
      });
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new Error("request timed out")));
    req.on("error", reject);
    req.end(init.body);
  });
}

type Json = unknown;

async function api(method: string, path: string, body?: Json, query?: Record<string, string | number | undefined>): Promise<Json> {
  if (!BASE || !TOKEN) throw new Error("VAULT_URL and VAULT_TOKEN must be set for the Vault MCP server.");
  const url = new URL(`${BASE}/api/v1${path}`);
  for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
  const init = {
    method,
    headers: { authorization: `Bearer ${TOKEN}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  };
  let res: { status: number; ok: boolean; text: () => Promise<string> };
  try {
    res = PIN && url.protocol === "https:" ? await pinnedFetch(url, init) : await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });
  } catch (err) {
    throw new Error(`Can't reach the Vault server at ${BASE} (${(err as Error).cause ?? (err as Error).message}). Is it running and is this machine on the home network or Tailscale?`);
  }
  if (res.status === 204) return { ok: true };
  const text = await res.text();
  const data = text ? safeJson(text) : null;
  if (!res.ok) {
    const msg = (data as { error?: { message?: string } } | null)?.error?.message ?? text.slice(0, 300);
    const hint =
      res.status === 401 ? " The API token is wrong, expired or revoked: make a new one."
      : res.status === 403 ? " The token's scope doesn't allow this route."
      : res.status === 404 ? " Check the id or path."
      : "";
    throw new Error(`Vault ${method} ${path} → ${res.status}: ${msg}.${hint}`);
  }
  return data;
}

function safeJson(t: string): Json {
  try { return JSON.parse(t); } catch { return t; }
}

function out(data: Json) {
  let text = JSON.stringify(data, null, 1);
  if (text.length > MAX_CHARS) text = text.slice(0, MAX_CHARS) + `\n… truncated (${text.length} chars). Narrow the filters or page with the cursor.`;
  return { content: [{ type: "text" as const, text }] };
}

const dollars = (cents: number) => Math.round(cents) / 100;
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD");
const uuid = z.string().uuid();

interface Category { id: string; name: string; parentCategoryId: string | null; kind: string; color: string; icon: string | null; isSystem: boolean }
interface Txn { id: string; accountId: string; categoryId: string | null; postedAt: string; amountCents: number; merchantName: string; description: string | null; pending: boolean; notes: string | null; isTransfer?: boolean }

async function categoryNames(): Promise<Map<string, string>> {
  const { categories } = (await api("GET", "/categories")) as { categories: Category[] };
  const byId = new Map(categories.map((c) => [c.id, c]));
  return new Map(categories.map((c) => {
    const parent = c.parentCategoryId ? byId.get(c.parentCategoryId)?.name : undefined;
    return [c.id, parent ? `${parent} › ${c.name}` : c.name];
  }));
}

/** "STARBUCKS #123" and "Starbucks 55" are one merchant: drop store numbers and case. */
const merchantKey = (name: string) => name.toLowerCase().replace(/#?\d[\d-]*/g, " ").replace(/\s+/g, " ").trim() || name.toLowerCase();

function createServer(): McpServer {
  const server = new McpServer({ name: "vault-finance-mcp", version: "0.1.0" });
  const read = { readOnlyHint: true, openWorldHint: false } as const;
  const write = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;

  server.registerTool("vault_list_accounts", {
    title: "List accounts",
    description: "All bank, card, loan and investment accounts with balances (dollars) and types.",
    inputSchema: z.object({ include_archived: z.boolean().default(false) }),
    annotations: read,
  }, async ({ include_archived }) => out(await api("GET", "/accounts", undefined, { archived: include_archived ? "true" : undefined })));

  server.registerTool("vault_list_categories", {
    title: "List categories",
    description: "The category tree: id, name, parent, kind (expense/income), color. Use the ids with the other tools.",
    inputSchema: z.object({}),
    annotations: read,
  }, async () => {
    const { categories } = (await api("GET", "/categories")) as { categories: Category[] };
    return out(categories.map(({ id, name, parentCategoryId, kind, color, icon, isSystem }) => ({ id, name, parentCategoryId, kind, color, icon, isSystem })));
  });

  server.registerTool("vault_search_transactions", {
    title: "Search transactions",
    description: "Transactions newest first, with category names and amounts in dollars (negative = money out). Filter by account, category (\"none\" = uncategorized), merchant text and dates; page with cursor.",
    inputSchema: z.object({
      search: z.string().max(200).optional().describe("Text in the merchant name, e.g. \"amazon\""),
      category_id: z.union([z.literal("none"), uuid]).optional(),
      account_id: uuid.optional(),
      from: date.optional(),
      to: date.optional(),
      limit: z.number().int().min(1).max(200).default(50),
      cursor: z.string().optional(),
    }),
    annotations: read,
  }, async (a) => {
    const [names, page] = await Promise.all([
      categoryNames(),
      api("GET", "/transactions", undefined, { search: a.search, categoryId: a.category_id, accountId: a.account_id, from: a.from, to: a.to, limit: a.limit, cursor: a.cursor }) as Promise<{ transactions: Txn[]; nextCursor: string | null; totalCount: number; sumInCents: number; sumOutCents: number }>,
    ]);
    return out({
      totalCount: page.totalCount,
      totalIn: dollars(page.sumInCents),
      totalOut: dollars(page.sumOutCents),
      nextCursor: page.nextCursor,
      transactions: page.transactions.map((t) => ({
        id: t.id, date: t.postedAt, merchant: t.merchantName, amount: dollars(t.amountCents),
        category: t.categoryId ? names.get(t.categoryId) ?? t.categoryId : null, categoryId: t.categoryId,
        accountId: t.accountId, ...(t.description && t.description !== t.merchantName ? { description: t.description } : {}),
        ...(t.notes ? { notes: t.notes } : {}), ...(t.pending ? { pending: true } : {}), ...(t.isTransfer ? { transfer: true } : {}),
      })),
    });
  });

  server.registerTool("vault_merchant_summary", {
    title: "Merchant summary",
    description: "Groups transactions in a date range by merchant: count, total dollars, and which categories they're in now. The best starting point for designing categories and rules. Reads up to max_transactions.",
    inputSchema: z.object({
      from: date.describe("Start date, e.g. 90 days ago"),
      to: date.optional(),
      only_uncategorized: z.boolean().default(false),
      max_transactions: z.number().int().min(50).max(5000).default(2000),
      top: z.number().int().min(5).max(500).default(150).describe("Merchants to return, biggest spend first"),
    }),
    annotations: read,
  }, async (a) => {
    const names = await categoryNames();
    const txns: Txn[] = [];
    let cursor: string | undefined;
    do {
      const page = (await api("GET", "/transactions", undefined, { from: a.from, to: a.to, categoryId: a.only_uncategorized ? "none" : undefined, limit: 200, cursor })) as { transactions: Txn[]; nextCursor: string | null };
      txns.push(...page.transactions);
      cursor = page.nextCursor ?? undefined;
    } while (cursor && txns.length < a.max_transactions);
    const groups = new Map<string, { merchant: string; count: number; outCents: number; inCents: number; categories: Record<string, number>; lastDate: string }>();
    for (const t of txns) {
      if (t.isTransfer) continue;
      const key = merchantKey(t.merchantName);
      const g = groups.get(key) ?? { merchant: t.merchantName, count: 0, outCents: 0, inCents: 0, categories: {}, lastDate: t.postedAt };
      g.count++;
      if (t.amountCents < 0) g.outCents -= t.amountCents; else g.inCents += t.amountCents;
      const cat = t.categoryId ? names.get(t.categoryId) ?? t.categoryId : "(uncategorized)";
      g.categories[cat] = (g.categories[cat] ?? 0) + 1;
      if (t.postedAt > g.lastDate) g.lastDate = t.postedAt;
      groups.set(key, g);
    }
    const list = [...groups.values()].sort((x, y) => y.outCents + y.inCents - (x.outCents + x.inCents));
    return out({
      transactionsRead: txns.length,
      complete: !cursor,
      merchants: list.length,
      top: list.slice(0, a.top).map((g) => ({ merchant: g.merchant, count: g.count, spent: dollars(g.outCents), received: dollars(g.inCents), lastDate: g.lastDate, categories: g.categories })),
    });
  });

  server.registerTool("vault_create_category", {
    title: "Create category",
    description: "Adds a category (or a subcategory when parent_id is given). Color is a #rrggbb hex.",
    inputSchema: z.object({
      name: z.string().min(1).max(60),
      kind: z.enum(["expense", "income"]).default("expense"),
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#6b7280"),
      parent_id: uuid.optional(),
      icon: z.string().max(40).optional(),
    }),
    annotations: write,
  }, async (a) => out(await api("POST", "/categories", { name: a.name, kind: a.kind, color: a.color, parentCategoryId: a.parent_id ?? null, icon: a.icon ?? null })));

  server.registerTool("vault_update_category", {
    title: "Update category",
    description: "Renames, recolors or re-parents a category (parent_id null = top level).",
    inputSchema: z.object({
      id: uuid,
      name: z.string().min(1).max(60).optional(),
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
      kind: z.enum(["expense", "income"]).optional(),
      parent_id: uuid.nullable().optional(),
      icon: z.string().max(40).nullable().optional(),
    }),
    annotations: { ...write, idempotentHint: true },
  }, async ({ id, parent_id, ...rest }) => out(await api("PATCH", `/categories/${id}`, { ...rest, ...(parent_id !== undefined ? { parentCategoryId: parent_id } : {}) })));

  server.registerTool("vault_delete_category", {
    title: "Delete category",
    description: "Deletes a category. Its transactions become uncategorized, so move them first with vault_recategorize_merchant if they matter.",
    inputSchema: z.object({ id: uuid }),
    annotations: { ...write, destructiveHint: true },
  }, async ({ id }) => out(await api("DELETE", `/categories/${id}`)));

  server.registerTool("vault_update_transaction", {
    title: "Update a transaction",
    description: "Sets one transaction's category (null = uncategorized), notes, or transfer flag (transfers between own accounts are left out of income and spending).",
    inputSchema: z.object({
      id: uuid,
      category_id: uuid.nullable().optional(),
      notes: z.string().max(2000).nullable().optional(),
      is_transfer: z.boolean().optional(),
    }),
    annotations: { ...write, idempotentHint: true },
  }, async ({ id, category_id, notes, is_transfer }) => out(await api("PATCH", `/transactions/${id}`, {
    ...(category_id !== undefined ? { categoryId: category_id } : {}),
    ...(notes !== undefined ? { notes } : {}),
    ...(is_transfer !== undefined ? { isTransfer: is_transfer } : {}),
  })));

  server.registerTool("vault_recategorize_merchant", {
    title: "Recategorize by merchant",
    description: "Moves every transaction whose merchant contains `merchant` to a category. Narrow it with from_category_id (\"none\" = only uncategorized) and since. Returns how many changed.",
    inputSchema: z.object({
      merchant: z.string().trim().min(2).max(100),
      category_id: uuid.nullable(),
      from_category_id: z.union([z.literal("none"), uuid]).optional(),
      since: date.optional(),
    }),
    annotations: { ...write, idempotentHint: true },
  }, async (a) => out(await api("POST", "/transactions/recategorize", { merchant: a.merchant, categoryId: a.category_id, ...(a.from_category_id ? { fromCategoryId: a.from_category_id } : {}), ...(a.since ? { since: a.since } : {}) })));

  server.registerTool("vault_list_rules", {
    title: "List categorization rules",
    description: "Keyword rules that categorize new transactions automatically (case-insensitive merchant substring → category).",
    inputSchema: z.object({}),
    annotations: read,
  }, async () => {
    const [names, { rules }] = await Promise.all([categoryNames(), api("GET", "/categorization-rules") as Promise<{ rules: { id: string; keyword: string; categoryId: string; priority: number }[] }>]);
    return out(rules.map((r) => ({ ...r, category: names.get(r.categoryId) ?? r.categoryId })));
  });

  server.registerTool("vault_add_rule", {
    title: "Add categorization rule",
    description: "New transactions whose merchant contains `keyword` get this category. Lower priority wins. Run vault_autocategorize after adding rules to apply them to uncategorized history.",
    inputSchema: z.object({ keyword: z.string().min(1).max(100), category_id: uuid, priority: z.number().int().min(0).max(1000).optional() }),
    annotations: write,
  }, async (a) => out(await api("POST", "/categorization-rules", { keyword: a.keyword, categoryId: a.category_id, ...(a.priority !== undefined ? { priority: a.priority } : {}) })));

  server.registerTool("vault_delete_rule", {
    title: "Delete categorization rule",
    description: "Removes a rule. Transactions it already categorized keep their category.",
    inputSchema: z.object({ id: uuid }),
    annotations: { ...write, destructiveHint: true },
  }, async ({ id }) => out(await api("DELETE", `/categorization-rules/${id}`)));

  server.registerTool("vault_autocategorize", {
    title: "Auto-categorize",
    description: "Runs rules, learned merchant history and (if enabled) the local AI over every uncategorized transaction. Returns counts.",
    inputSchema: z.object({}),
    annotations: { ...write, idempotentHint: true },
  }, async () => out(await api("POST", "/transactions/autocategorize")));

  server.registerTool("vault_get", {
    title: "Read any Vault data",
    description:
      "GET any readable route under /api/v1. Useful ones: /cashflow/summary, /cashflow/trends, /cashflow/sankey, /reports/monthly, /reports/yearly, /reports/review, /budgets, /budget-plan, /bills, /subscriptions, /goals, /buckets, /debt-plan, /investments, /insights, /giving, /guilt-free, /pre-income, /tax-profile, /household, /bank/status. Amounts are in cents.",
    inputSchema: z.object({
      path: z.string().regex(/^\/[a-z0-9\-/]+$/i, "e.g. /cashflow/summary"),
      query: z.record(z.string(), z.union([z.string(), z.number()])).optional().describe("Query parameters, e.g. {\"month\": \"2026-11\"}"),
    }),
    annotations: read,
  }, async ({ path, query }) => out(await api("GET", path, undefined, query)));

  server.registerTool("vault_change", {
    title: "Change budgets, bills, goals…",
    description:
      "POST/PUT/PATCH/DELETE an organizing route under /api/v1: /budgets, /budget-plan, /pre-income, /guilt-free, /bills, /goals, /buckets, /giving, /debt-plan, /subscriptions/:id/dismiss, /accounts/:id (rename/type), /categories/reorder, /categories/:id/move, /bank/connections/:id/sync. Amounts in cents. Read the matching GET first to learn the shape. The server refuses anything outside the token's scope.",
    inputSchema: z.object({
      method: z.enum(["POST", "PUT", "PATCH", "DELETE"]),
      path: z.string().regex(/^\/[a-z0-9\-/]+$/i),
      body: z.record(z.string(), z.unknown()).optional(),
    }),
    annotations: { ...write, destructiveHint: true },
  }, async ({ method, path, body }) => out(await api(method, path, body)));

  return server;
}

serveStdio(createServer);
console.error(`vault-finance-mcp running on stdio → ${BASE || "(VAULT_URL not set)"}`);
