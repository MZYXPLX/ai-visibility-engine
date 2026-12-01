/**
 * The MCP server: every operation in src/operations with `mcp: true` becomes a tool, with the
 * operation's own name, description (plus its example), zod input schema and annotations. The
 * tools call the same `run` as the REST routes, so MCP and REST can never disagree.
 *
 * A tool result is one text block: a one-line summary, then the operation's output as compact
 * JSON, serialised through the same zod output schema REST uses (D59). Errors are tool errors
 * (`isError: true`) with the same `{ error: { code, message, details } }` body as REST.
 *
 * Transports: src/mcp/http.ts (Streamable HTTP at /mcp, inside the Fastify server) and
 * src/cli/mcp-stdio.ts (stdio, for local agents).
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { AppError } from '../errors.js';
import { OPERATIONS, type Operation } from '../operations/index.js';

export const MCP_SERVER_NAME = 'ai-visibility-engine';
export const MCP_SERVER_VERSION = '0.1.0';

/** Sent to the agent when it connects: the workflow in a few lines. */
export const MCP_INSTRUCTIONS = `Measures how visible a brand is in AI answer engines (ChatGPT, Gemini, Perplexity).
Workflow: list_engines (which engines this server can use) → list_brands (or create_brand with its competitors) → add_questions (buyer questions, with the location in the wording) → estimate_scan_cost → run_scan (returns a scanId at once) → get_scan_status every few seconds until completed, partial or failed → get_metrics and get_cited_sources.
Each result starts with a one-line summary, followed by the full result as JSON. Rates are 0–1. Scans cost real money on real engines; run_scan refuses scans above the server's per-scan cost limit, set by the operator. Results with isMock: true (summaries start with "MOCK DATA:") come from the mock engine and are made up: never present them as real visibility data.`;

export function createMcpServer(ctx: AppContext): McpServer {
  const server = new McpServer(
    { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION },
    { instructions: MCP_INSTRUCTIONS },
  );
  for (const op of OPERATIONS) {
    if (!op.mcp) continue;
    server.registerTool(
      op.name,
      {
        title: op.title,
        description: `${op.description}\n\nExample arguments: ${JSON.stringify(op.example)}`,
        inputSchema: op.input,
        annotations: {
          title: op.title,
          readOnlyHint: op.readOnly,
          destructiveHint: false,
          openWorldHint: op.openWorld ?? false,
        },
      },
      (args: unknown) => callOperation(ctx, op, args),
    );
  }
  return server;
}

/** Runs one operation for MCP. `args` were already validated and parsed by the SDK. */
export async function callOperation(
  ctx: AppContext,
  op: Operation,
  args: unknown,
): Promise<CallToolResult> {
  try {
    const out = await op.run(ctx, args as z.output<typeof op.input>, { via: 'mcp' });
    // Same shape as the REST response: encode through the output schema (drops unknown keys),
    // then JSON (Dates become ISO strings).
    const json = JSON.stringify(z.encode(op.output, out));
    return { content: [{ type: 'text', text: `${op.summarize(out)}\n${json}` }] };
  } catch (err) {
    if (err instanceof AppError) {
      const body = { error: { code: err.code, message: err.message, details: err.details } };
      return {
        isError: true,
        content: [
          { type: 'text', text: `Error (${err.code}): ${err.message}\n${JSON.stringify(body)}` },
        ],
      };
    }
    ctx.logger.error({ err, tool: op.name }, 'MCP tool failed');
    return {
      isError: true,
      content: [
        { type: 'text', text: 'Error (internal_error): Internal error. See the server logs.' },
      ],
    };
  }
}
