import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { AppConfig } from "../../config.js";
import { aiSettings } from "../../db/schema.js";
import { META_KEYS, readMeta, writeMeta } from "../../lib/app-meta.js";
import { encryptSecret } from "../../secret-crypto.js";

/**
 * Applies the AI provider picked in the server installer (docker/.env AI_*),
 * once per change of that answer: re-running the installer switches the
 * provider, while changes the owner makes in Settings → AI stay until the
 * installer's answer changes again.
 */
export async function applyInstallerAi(app: FastifyInstance, config: AppConfig): Promise<void> {
  const ai = config.ai;
  if (!ai.fromEnv) return;
  const fingerprint = createHash("sha256")
    .update(JSON.stringify([ai.provider, ai.baseUrl, ai.model, ai.apiKey ?? "", ai.enabled]))
    .digest("hex");
  if ((await readMeta(app.db, META_KEYS.installerAi)) === fingerprint) return;
  const values = {
    provider: ai.provider,
    model: ai.model,
    baseUrl: ai.baseUrl,
    apiKey: encryptSecret(ai.apiKey ?? null),
    enabled: ai.enabled,
    // Tier → model mappings named the old provider's models.
    qualityModels: "{}",
  };
  await app.db
    .insert(aiSettings)
    .values({ id: true, ...values })
    .onConflictDoUpdate({ target: aiSettings.id, set: values });
  await writeMeta(app.db, META_KEYS.installerAi, fingerprint);
  app.log.info({ provider: ai.provider, baseUrl: ai.baseUrl, model: ai.model }, "applied AI settings from the installer");
}
