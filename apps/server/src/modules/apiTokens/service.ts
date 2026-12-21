import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { and, desc, eq, isNull } from "drizzle-orm";
import { apiTokens, users } from "../../db/schema.js";
import type { Db } from "../../plugins/db.js";

/**
 * API tokens for local tools (the Claude MCP server). A token is
 * `vfk_<id>_<secret>`: the id makes lookup O(1), only a SHA-256 of the secret
 * is stored, and the scope below decides which routes it may call. A token
 * can never sign in, mint tokens, manage devices or members, link or unlink
 * banks, or change settings — those routes simply aren't on the lists.
 */

export type ApiTokenScope = "read" | "organize";
export const TOKEN_PREFIX = "vfk_";
export const DEFAULT_TTL_DAYS = 180;
export const MAX_TTL_DAYS = 365;

/** Routes (as registered, without /api/v1) any token may read. */
const READ_ROUTES = new Set([
  "GET /me",
  "GET /household",
  "GET /accounts",
  "GET /accounts/:id",
  "GET /categories",
  "GET /categorization-rules",
  "GET /transactions",
  "GET /transactions/:id",
  "GET /budgets",
  "GET /budget-plan",
  "GET /pre-income",
  "GET /guilt-free",
  "GET /tax-profile",
  "GET /tax/places",
  "GET /buckets",
  "GET /cashflow/summary",
  "GET /cashflow/trends",
  "GET /cashflow/sankey",
  "GET /investments",
  "GET /goals",
  "GET /bills",
  "GET /giving",
  "GET /subscriptions",
  "GET /insights",
  "GET /debt-plan",
  "GET /reports/monthly",
  "GET /reports/yearly",
  "GET /reports/review",
  "GET /bank/status",
]);

/**
 * Extra routes an "organize" token may call: categorizing, budgeting and
 * planning. Deliberately absent: deleting accounts or transactions, imports,
 * bank connect/disconnect/settings, AI settings, auth, devices, members,
 * setup and server updates.
 */
const ORGANIZE_ROUTES = new Set([
  "PATCH /accounts/:id",
  "POST /categories",
  "PATCH /categories/:id",
  "DELETE /categories/:id",
  "POST /categories/:id/move",
  "POST /categories/reorder",
  "POST /categorization-rules",
  "DELETE /categorization-rules/:id",
  "PATCH /transactions/:id",
  "POST /transactions/recategorize",
  "POST /transactions/autocategorize",
  "POST /budgets",
  "PATCH /budgets/:id",
  "DELETE /budgets/:id",
  "PUT /budget-plan",
  "PUT /pre-income",
  "PUT /guilt-free",
  "POST /tax/estimate",
  "POST /buckets",
  "PATCH /buckets/:id",
  "DELETE /buckets/:id",
  "POST /buckets/move",
  "POST /goals",
  "PATCH /goals/:id",
  "DELETE /goals/:id",
  "POST /bills",
  "PATCH /bills/:id",
  "DELETE /bills/:id",
  "POST /giving",
  "PATCH /giving/:id",
  "DELETE /giving/:id",
  "POST /subscriptions/:id/dismiss",
  "DELETE /subscriptions/:id/dismiss",
  "PUT /debt-plan",
  "POST /bank/connections/:id/sync",
]);

/** Whether a token with `scope` may call the route registered as `routeUrl`. */
export function scopeAllows(scope: ApiTokenScope, method: string, routeUrl: string | undefined): boolean {
  if (!routeUrl?.startsWith("/api/v1/")) return false;
  const key = `${method.toUpperCase()} ${routeUrl.slice("/api/v1".length)}`;
  return READ_ROUTES.has(key) || (scope === "organize" && ORGANIZE_ROUTES.has(key));
}

const hash = (secret: string) => createHash("sha256").update(secret).digest("hex");
const UUID = /^[0-9a-f]{32}$/;

function parse(token: string): { id: string; secret: string } | null {
  if (!token.startsWith(TOKEN_PREFIX)) return null;
  const [hex, secret] = token.slice(TOKEN_PREFIX.length).split("_", 2) as [string, string | undefined];
  if (!UUID.test(hex) || !secret) return null;
  const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  return { id, secret };
}

export async function createToken(
  db: Db,
  userId: string,
  input: { name: string; scope: ApiTokenScope; ttlDays?: number | undefined },
) {
  const ttlDays = Math.min(Math.max(1, Math.floor(input.ttlDays ?? DEFAULT_TTL_DAYS)), MAX_TTL_DAYS);
  const secret = randomBytes(32).toString("base64url").replaceAll("_", "-");
  const [row] = await db
    .insert(apiTokens)
    .values({
      userId,
      name: input.name.trim().slice(0, 80) || "API token",
      scope: input.scope,
      secretHash: hash(secret),
      expiresAt: new Date(Date.now() + ttlDays * 86_400_000),
    })
    .returning();
  return { token: `${TOKEN_PREFIX}${row!.id.replaceAll("-", "")}_${secret}`, info: toInfo(row!) };
}

/** The token's owner and scope, or null when it is unknown, wrong, revoked or expired. */
export async function verifyToken(db: Db, token: string) {
  const parts = parse(token);
  if (!parts) return null;
  const [row] = await db
    .select({ token: apiTokens, role: users.role })
    .from(apiTokens)
    .innerJoin(users, eq(users.id, apiTokens.userId))
    .where(and(eq(apiTokens.id, parts.id), isNull(apiTokens.revokedAt)));
  if (!row || row.token.expiresAt.getTime() <= Date.now()) return null;
  const a = Buffer.from(row.token.secretHash, "hex");
  const b = Buffer.from(hash(parts.secret), "hex");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  await db.update(apiTokens).set({ lastUsedAt: new Date() }).where(eq(apiTokens.id, row.token.id));
  return { id: row.token.id, userId: row.token.userId, scope: row.token.scope, role: row.role };
}

function toInfo(r: typeof apiTokens.$inferSelect) {
  return {
    id: r.id,
    name: r.name,
    scope: r.scope,
    createdAt: r.createdAt.toISOString(),
    expiresAt: r.expiresAt.toISOString(),
    lastUsedAt: r.lastUsedAt?.toISOString() ?? null,
  };
}

/** Live (unrevoked, unexpired) tokens; all users' when userId is null (server console). */
export async function listTokens(db: Db, userId: string | null) {
  const rows = await db
    .select()
    .from(apiTokens)
    .where(userId ? and(eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt)) : isNull(apiTokens.revokedAt))
    .orderBy(desc(apiTokens.createdAt));
  return rows.filter((r) => r.expiresAt.getTime() > Date.now()).map(toInfo);
}

/** Revokes a token; false when there's no such live token (for that user). */
export async function revokeToken(db: Db, userId: string | null, id: string): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return false;
  const rows = await db
    .update(apiTokens)
    .set({ revokedAt: new Date() })
    .where(
      and(eq(apiTokens.id, id), isNull(apiTokens.revokedAt), userId ? eq(apiTokens.userId, userId) : undefined),
    )
    .returning({ id: apiTokens.id });
  return rows.length > 0;
}
