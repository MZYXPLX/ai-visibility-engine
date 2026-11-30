/**
 * MCP over Streamable HTTP at /mcp, inside the Fastify server (D12, D59).
 *
 * Stateless: every POST gets a fresh McpServer and transport, so any app replica can answer any
 * request and nothing is kept between calls. Responses are plain JSON (no SSE stream), which
 * every tool here allows because none of them streams progress. GET and DELETE (used only for
 * server-initiated streams and session teardown) answer 405, as the MCP spec allows.
 *
 * Auth: the bearer key is checked by the server's onRequest hook before this handler runs,
 * exactly as for /v1.
 *
 * The handler calls reply.hijack(): the SDK writes the response to the raw Node response itself,
 * so Fastify must not try to send one too. Fastify has already parsed the JSON body, so it is
 * passed to the transport as `parsedBody`.
 */
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import type { AppContext } from '../context.js';
import { createMcpServer } from './server.js';

export const MCP_PATH = '/mcp';

function jsonRpcError(code: number, message: string): string {
  return JSON.stringify({ jsonrpc: '2.0', error: { code, message }, id: null });
}

export function mcpHttpRoutes(ctx: AppContext): FastifyPluginAsync {
  return async (app) => {
    app.post(MCP_PATH, { schema: { hide: true } }, async (req, reply) => {
      reply.hijack();
      const server = createMcpServer(ctx);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      reply.raw.on('close', () => {
        void transport.close();
        void server.close();
      });
      try {
        await server.connect(transport);
        await transport.handleRequest(req.raw, reply.raw, req.body);
      } catch (err) {
        req.log.error({ err }, 'MCP request failed');
        if (!reply.raw.headersSent) {
          reply.raw
            .writeHead(500, { 'content-type': 'application/json' })
            .end(jsonRpcError(-32603, 'Internal error'));
        }
      }
    });

    const notAllowed = async (_req: unknown, reply: FastifyReply) =>
      reply
        .code(405)
        .header('allow', 'POST')
        .type('application/json')
        .send(jsonRpcError(-32000, 'Method not allowed: this MCP server is stateless (POST only)'));
    app.get(MCP_PATH, { schema: { hide: true } }, notAllowed);
    app.delete(MCP_PATH, { schema: { hide: true } }, notAllowed);
  };
}
