/**
 * Builds the Fastify app: zod validation and serialisation, OpenAPI at /docs, bearer auth and
 * a single error shape `{ error: { code, message, details? } }`. Route modules are registered
 * here; each one is a small plugin under src/api/routes.
 */
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import {
  hasZodFastifySchemaValidationErrors,
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import type { AppContext } from '../context.js';
import { AppError } from '../errors.js';
import { isAuthorized, isPublicPath } from './auth.js';
import { healthRoutes } from './routes/health.js';

export async function buildServer(ctx: AppContext): Promise<FastifyInstance> {
  // pino's Logger is a superset of FastifyBaseLogger; widening keeps FastifyInstance at its default type.
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- needed for inference
  const app = Fastify({ loggerInstance: ctx.logger as FastifyBaseLogger });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  await app.register(swagger, {
    openapi: {
      info: {
        title: 'AI Visibility Engine',
        description:
          'Measures how visible a brand is in AI answer engines. Every /v1 route needs `Authorization: Bearer <API_KEY>`.',
        version: '0.1.0',
      },
      components: {
        securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer' } },
      },
      security: [{ bearerAuth: [] }],
    },
    transform: jsonSchemaTransform,
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });

  app.addHook('onRequest', async (req, reply) => {
    if (isPublicPath(req.url)) return;
    if (!isAuthorized(req.headers.authorization, ctx.env.API_KEY)) {
      return reply
        .code(401)
        .send({ error: { code: 'unauthorized', message: 'Missing or invalid bearer token' } });
    }
  });

  app.setErrorHandler((err, req, reply) => {
    if (hasZodFastifySchemaValidationErrors(err)) {
      return reply.code(400).send({
        error: { code: 'validation_error', message: 'Invalid request', details: err.validation },
      });
    }
    if (err instanceof AppError) {
      return reply
        .code(err.httpStatus)
        .send({ error: { code: err.code, message: err.message, details: err.details } });
    }
    req.log.error({ err }, 'unhandled error');
    return reply.code(500).send({ error: { code: 'internal_error', message: 'Internal error' } });
  });

  app.setNotFoundHandler((req, reply) =>
    reply
      .code(404)
      .send({ error: { code: 'not_found', message: `No route for ${req.method} ${req.url}` } }),
  );

  const routes = app.withTypeProvider<ZodTypeProvider>();
  await routes.register(healthRoutes(ctx));

  return app;
}
