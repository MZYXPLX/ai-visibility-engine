/**
 * An operation is one thing the engine can do, defined once and exposed twice: as a REST route
 * (src/api/routes/v1.ts) and as an MCP tool (src/mcp/server.ts). Each operation file holds:
 *
 *   - name         snake_case; the MCP tool name and the OpenAPI operationId
 *   - description  written for an AI agent: when to use it and what it returns
 *   - example      one example input, shown to agents
 *   - input        zod object; validates REST params+query/body and MCP arguments alike
 *   - output       zod schema; serialises the REST response and documents it in OpenAPI
 *   - run          calls the service layer (src/services); no business logic here
 *   - summarize    one line for MCP results, so agents can skip the JSON when it's enough
 *
 * Adding an operation: docs/extending.md ("Add an operation / MCP tool").
 */
import type { z } from 'zod';
import type { AppContext } from '../context.js';

export interface OperationMeta {
  /** Which interface called the operation (recorded on scans as triggered_by). */
  via: 'api' | 'mcp';
}

export interface Operation<I extends z.ZodObject = z.ZodObject, O extends z.ZodType = z.ZodType> {
  name: string;
  /** Short summary for OpenAPI and tool titles. */
  title: string;
  description: string;
  /** OpenAPI tag. */
  tag: 'brands' | 'questions' | 'scans' | 'insights';
  /** Exposed as an MCP tool. REST exposes every operation. All 12 are exposed today (D58). */
  mcp: boolean;
  /** Changes nothing (MCP readOnlyHint), so agents may call it freely. */
  readOnly: boolean;
  /** Reaches outside the engine: calls external AI engines and spends money (MCP openWorldHint). */
  openWorld?: boolean;
  example: z.input<I>;
  input: I;
  output: O;
  // Method syntax (not arrow properties) keeps Operation<Specific> assignable to Operation.
  run(ctx: AppContext, input: z.output<I>, meta: OperationMeta): Promise<z.input<O>>;
  summarize(output: z.input<O>): string;
}

/** Identity helper that infers I and O, so each operation file is fully typed. */
export function defineOperation<I extends z.ZodObject, O extends z.ZodType>(
  op: Operation<I, O>,
): Operation<I, O> {
  return op;
}

export const plural = (n: number, word: string, many = `${word}s`) =>
  `${n} ${n === 1 ? word : many}`;
