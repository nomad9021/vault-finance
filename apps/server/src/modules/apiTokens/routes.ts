import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { notFound } from "../../errors.js";
import * as tokens from "./service.js";

const CreateBody = z.object({
  name: z.string().trim().min(1).max(80),
  scope: z.enum(["read", "organize"]),
  ttlDays: z.number().int().min(1).max(tokens.MAX_TTL_DAYS).optional(),
});

/**
 * Owner-only management of API tokens. API tokens themselves can't reach these
 * routes (they aren't on any scope's list), so a token can't mint another.
 */
export default async function apiTokenRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.requireOwner);

  app.get("/api-tokens", async (request) => ({ tokens: await tokens.listTokens(app.db, request.auth!.userId) }));

  app.post("/api-tokens", async (request, reply) => {
    const created = await tokens.createToken(app.db, request.auth!.userId, CreateBody.parse(request.body));
    reply.code(201);
    return created;
  });

  app.delete<{ Params: { id: string } }>("/api-tokens/:id", async (request, reply) => {
    if (!(await tokens.revokeToken(app.db, request.auth!.userId, request.params.id))) throw notFound("API token");
    reply.code(204);
  });
}
