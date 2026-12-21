import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildTestApp as buildApp } from "./helpers/test-app.js";
import { loadConfig } from "../src/config.js";

/** API tokens: scoped, expiring credentials for the Claude MCP server. */

const PG_PORT = 55561;
let pg: EmbeddedPostgres;
let app: FastifyInstance;
let dirs: string[] = [];
let owner: { authorization: string };
const call = async (headers: { authorization: string }, method: string, url: string, payload?: unknown) => {
  const r = await app.inject({ method: method as "GET", url: `/api/v1${url}`, headers, ...(payload ? { payload: payload as object } : {}) });
  return { status: r.statusCode, body: r.statusCode === 204 ? null : r.json() };
};
const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

beforeAll(async () => {
  dirs = [mkdtempSync(path.join(tmpdir(), "vault-tok-pg-")), mkdtempSync(path.join(tmpdir(), "vault-tok-data-"))];
  pg = new EmbeddedPostgres({ databaseDir: dirs[0]!, user: "vault", password: "vault", port: PG_PORT, persistent: false });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase("vault");
  app = await buildApp({ config: loadConfig({ DATABASE_URL: `postgres://vault:vault@localhost:${PG_PORT}/vault`, VAULT_TLS: "off", VAULT_DATA_DIR: dirs[1], LOG_LEVEL: "error" } as NodeJS.ProcessEnv) });
  await app.inject({ method: "POST", url: "/api/v1/setup/complete", payload: { ownerEmail: "t@t.home", ownerPassword: "correct-horse-battery", ownerDisplayName: "T" } });
  const login = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: "t@t.home", password: "correct-horse-battery", deviceName: "T", platform: "linux" } });
  owner = bearer(login.json().accessToken);
});

afterAll(async () => {
  await app?.close();
  await pg?.stop();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe("API tokens", () => {
  let organize: string;
  let read: string;
  let organizeId: string;

  it("owner creates tokens; the secret is shown once and never listed", async () => {
    const a = await call(owner, "POST", "/api-tokens", { name: "Claude", scope: "organize" });
    expect(a.status).toBe(201);
    expect(a.body.token).toMatch(/^vfk_[0-9a-f]{32}_[A-Za-z0-9-]+$/);
    organize = a.body.token;
    organizeId = a.body.info.id;
    read = (await call(owner, "POST", "/api-tokens", { name: "Viewer", scope: "read", ttlDays: 7 })).body.token;
    const list = await call(owner, "GET", "/api-tokens");
    expect(list.body.tokens.map((t: { name: string }) => t.name).sort()).toEqual(["Claude", "Viewer"]);
    expect(JSON.stringify(list.body)).not.toContain(organize.split("_")[2]);
  });

  it("organize token reads and organizes", async () => {
    expect((await call(bearer(organize), "GET", "/categories")).status).toBe(200);
    expect((await call(bearer(organize), "GET", "/transactions")).status).toBe(200);
    const created = await call(bearer(organize), "POST", "/categories", { name: "Coffee", color: "#aa5500", kind: "expense" });
    expect(created.status).toBeLessThan(300);
  });

  it("read token can't change anything", async () => {
    expect((await call(bearer(read), "GET", "/accounts")).status).toBe(200);
    expect((await call(bearer(read), "POST", "/categories", { name: "Nope", kind: "expense" })).status).toBe(403);
  });

  it("no token reaches sign-in, devices, members, bank links, settings or token minting", async () => {
    for (const [m, u] of [
      ["GET", "/auth/sessions"], ["GET", "/devices"], ["GET", "/api-tokens"], ["POST", "/api-tokens"],
      ["POST", "/members/invite"], ["POST", "/bank/link"], ["PATCH", "/bank/settings"], ["POST", "/ai/settings"],
      ["POST", "/transactions/import"], ["GET", "/export/csv"], ["POST", "/accounts"],
    ] as const) {
      expect([m, u, (await call(bearer(organize), m, u, m === "GET" ? undefined : {})).status]).toEqual([m, u, 403]);
    }
  });

  it("rejects tampered, revoked and unknown tokens", async () => {
    expect((await call(bearer(organize.slice(0, -2) + "xx"), "GET", "/categories")).status).toBe(401);
    expect((await call(bearer("vfk_" + "0".repeat(32) + "_abc"), "GET", "/categories")).status).toBe(401);
    expect((await call(owner, "DELETE", `/api-tokens/${organizeId}`)).status).toBe(204);
    expect((await call(bearer(organize), "GET", "/categories")).status).toBe(401);
  });
});
