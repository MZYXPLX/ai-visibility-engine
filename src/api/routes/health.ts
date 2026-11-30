import { sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppContext } from '../../context.js';

const HealthResponse = z.object({
  status: z.enum(['ok', 'degraded']),
  db: z.enum(['ok', 'error']),
});

/** GET /health: unauthenticated liveness + database check, for Docker and load balancers. */
export function healthRoutes(ctx: AppContext): FastifyPluginAsyncZod {
  return async (app) => {
    app.get(
      '/health',
      {
        schema: {
          tags: ['system'],
          summary: 'Liveness and database check',
          security: [],
          response: { 200: HealthResponse, 503: HealthResponse },
        },
      },
      async (_req, reply) => {
        try {
          await ctx.db.execute(sql`select 1`);
          return { status: 'ok' as const, db: 'ok' as const };
        } catch (err) {
          ctx.logger.error({ err }, 'health check: database unreachable');
          return reply.code(503).send({ status: 'degraded', db: 'error' });
        }
      },
    );
  };
}
