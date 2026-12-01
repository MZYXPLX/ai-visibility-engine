/**
 * REST API v1: one line per route, each mapping an HTTP method and path onto an operation
 * (src/operations). The operation's zod input is split between the path parameters (named in
 * the path) and the rest, which comes from the query string (GET) or the JSON body (POST).
 * Validation, serialisation and the OpenAPI spec all come from the same schemas.
 *
 * Adding a route: add the operation (src/operations), then one line here.
 */
import type { FastifyPluginAsync } from 'fastify';
import type { AppContext } from '../../context.js';
import {
  addCompetitorsOp,
  addQuestionsOp,
  createBrandOp,
  deactivateQuestionOp,
  estimateScanCostOp,
  getBrandOp,
  getCitedSourcesOp,
  getMetricsOp,
  getScanStatusOp,
  listBrandsOp,
  listEnginesOp,
  listQuestionsOp,
  runScanOp,
  type Operation,
} from '../../operations/index.js';
import { ErrorBody } from '../../schemas/common.js';

export interface RestRoute {
  method: 'GET' | 'POST';
  url: string;
  op: Operation;
  /** Success status. Default 200. */
  status?: 200 | 201 | 202;
}

export const V1_ROUTES: readonly RestRoute[] = [
  { method: 'GET', url: '/v1/engines', op: listEnginesOp },
  { method: 'GET', url: '/v1/brands', op: listBrandsOp },
  { method: 'POST', url: '/v1/brands', op: createBrandOp, status: 201 },
  { method: 'GET', url: '/v1/brands/:brandId', op: getBrandOp },
  { method: 'POST', url: '/v1/brands/:brandId/competitors', op: addCompetitorsOp, status: 201 },
  { method: 'GET', url: '/v1/brands/:brandId/questions', op: listQuestionsOp },
  { method: 'POST', url: '/v1/brands/:brandId/questions', op: addQuestionsOp },
  {
    method: 'POST',
    url: '/v1/brands/:brandId/questions/:questionId/deactivate',
    op: deactivateQuestionOp,
  },
  { method: 'POST', url: '/v1/scans/estimate', op: estimateScanCostOp },
  { method: 'POST', url: '/v1/scans', op: runScanOp, status: 202 },
  { method: 'GET', url: '/v1/scans/:scanId', op: getScanStatusOp },
  { method: 'GET', url: '/v1/brands/:brandId/metrics', op: getMetricsOp },
  { method: 'GET', url: '/v1/brands/:brandId/sources', op: getCitedSourcesOp },
];

/** Error responses documented on every route (the shape is the same for all of them). */
const ERROR_RESPONSES = {
  400: ErrorBody.describe('Invalid input (validation_error)'),
  401: ErrorBody.describe('Missing or invalid bearer token'),
  404: ErrorBody.describe('Unknown brand, question or scan'),
  409: ErrorBody.describe('Name already exists (conflict)'),
  422: ErrorBody.describe('cost_cap_exceeded or no_engines_available'),
};

const pathParams = (url: string) => [...url.matchAll(/:(\w+)/g)].map((m) => m[1] as string);

function mask(keys: string[]): Record<string, true> {
  return Object.fromEntries(keys.map((k) => [k, true]));
}

export function v1Routes(ctx: AppContext): FastifyPluginAsync {
  return async (app) => {
    for (const route of V1_ROUTES) {
      const { op } = route;
      const input = op.input;
      const params = pathParams(route.url);
      const missing = params.filter((p) => !(p in input.shape));
      if (missing.length > 0) {
        throw new Error(`${route.url}: ${op.name} input has no field ${missing.join(', ')}`);
      }
      const rest = Object.keys(input.shape).filter((k) => !params.includes(k));
      const restSchema = rest.length > 0 ? input.omit(mask(params) as never) : undefined;
      const status = route.status ?? 200;

      app.route({
        method: route.method,
        url: route.url,
        schema: {
          operationId: op.name,
          tags: [op.tag],
          summary: op.title,
          description: op.description,
          ...(params.length > 0 ? { params: input.pick(mask(params) as never) } : {}),
          ...(restSchema ? { [route.method === 'GET' ? 'querystring' : 'body']: restSchema } : {}),
          response: { [status]: op.output, ...ERROR_RESPONSES },
        },
        handler: async (req, reply) => {
          const source = route.method === 'GET' ? req.query : req.body;
          const value = {
            ...(req.params as Record<string, unknown>),
            ...((source ?? {}) as Record<string, unknown>),
          };
          const out = await op.run(ctx, value, { via: 'api' });
          return reply.code(status).send(out);
        },
      });
    }
  };
}
