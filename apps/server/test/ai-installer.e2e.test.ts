import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildTestApp as buildApp } from "./helpers/test-app.js";
import { loadConfig } from "../src/config.js";

/**
 * The server installer's AI choice (docker/.env AI_*): Ollama or vLLM / any
 * OpenAI-compatible server. Seeds the settings at setup, is applied again when
 * the installer's answer changes, and leaves the owner's own changes alone
 * otherwise.
 */
describe("AI provider from the installer", () => {
  const PG_PORT = 55620;
  let pg: EmbeddedPostgres;
  let app: FastifyInstance | undefined;
  let mock: Server;
  let base: string;
  let owner: { authorization: string };
  const dataDir = mkdtempSync(path.join(tmpdir(), "vault-ai-installer-data-"));

  const start = async (env: Record<string, string>) => {
    await app?.close();
    app = await buildApp({
      config: loadConfig({
        DATABASE_URL: `postgres://vault:vault@localhost:${PG_PORT}/vault`,
        VAULT_TLS: "off",
        VAULT_DATA_DIR: dataDir,
        LOG_LEVEL: "error",
        UPDATE_CHECK_ENABLED: "false",
        ...env,
      } as NodeJS.ProcessEnv),
    });
    return app;
  };
  const status = async () =>
    (await app!.inject({ method: "GET", url: "/api/v1/ai/status", headers: owner })).json();

  beforeAll(async () => {
    // A fake vLLM: OpenAI-compatible under /v1, wants its API key.
    mock = createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/v1/models" && req.headers.authorization === "Bearer vllm-key") {
        return res.end(JSON.stringify({ object: "list", data: [{ id: "Qwen/Qwen2.5-7B-Instruct", object: "model" }] }));
      }
      res.statusCode = req.url === "/v1/models" ? 401 : 404;
      res.end("{}");
    });
    await new Promise<void>((r) => mock.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(mock.address() as AddressInfo).port}`;

    pg = new EmbeddedPostgres({
      databaseDir: mkdtempSync(path.join(tmpdir(), "vault-ai-installer-pg-")),
      user: "vault",
      password: "vault",
      port: PG_PORT,
      persistent: false,
    });
    await pg.initialise();
    await pg.start();
    await pg.createDatabase("vault");
  });

  afterAll(async () => {
    await app?.close();
    await pg?.stop();
    mock?.close();
  });

  const vllm = {
    AI_PROVIDER: "local_openai",
    AI_BASE_URL: "", // filled in below once the mock has a port
    AI_MODEL: "Qwen/Qwen2.5-7B-Instruct",
    AI_API_KEY: "vllm-key",
    AI_ENABLED: "true",
  };

  it("a fresh server starts with the installer's vLLM, switched on and reachable", async () => {
    vllm.AI_BASE_URL = `${base}/v1/`;
    const a = await start(vllm);
    await a.inject({
      method: "POST",
      url: "/api/v1/setup/complete",
      payload: { ownerEmail: "sam@sam.home", ownerPassword: "correct-horse-battery", ownerDisplayName: "Sam" },
    });
    const login = await a.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { email: "sam@sam.home", password: "correct-horse-battery", deviceName: "T", platform: "linux" },
    });
    owner = { authorization: `Bearer ${login.json().accessToken}` };

    expect(await status()).toMatchObject({
      enabled: true,
      provider: "local_openai",
      baseUrl: `${base}/v1`,
      model: "Qwen/Qwen2.5-7B-Instruct",
      hasApiKey: true,
      reachable: true,
      availableModels: ["Qwen/Qwen2.5-7B-Instruct"],
    });
  });

  it("a restart with the same answer keeps what the owner changed in Settings", async () => {
    const saved = await app!.inject({
      method: "POST",
      url: "/api/v1/ai/settings",
      headers: owner,
      payload: { provider: "local_openai", baseUrl: `${base}/v1`, model: "my-pick", enabled: false },
    });
    expect(saved.statusCode).toBe(200);
    await start(vllm);
    expect(await status()).toMatchObject({ model: "my-pick", enabled: false });
  });

  it("re-running the installer with a new answer switches the provider", async () => {
    await start({ AI_PROVIDER: "ollama", AI_BASE_URL: "http://192.0.2.10:11434", AI_MODEL: "llama3.2:3b", AI_ENABLED: "true" });
    expect(await status()).toMatchObject({
      enabled: true,
      provider: "ollama",
      baseUrl: "http://192.0.2.10:11434",
      model: "llama3.2:3b",
      hasApiKey: false,
    });
  });

  it("without the installer's answer, AI stays off on the bundled Ollama", () => {
    const c = loadConfig({ DATABASE_URL: "postgres://x:y@localhost/v", VAULT_TLS: "off", AI_PROVIDER: "" } as NodeJS.ProcessEnv);
    expect(c.ai).toMatchObject({ provider: "ollama", baseUrl: "http://ollama:11434", enabled: false, fromEnv: false });
  });
});
