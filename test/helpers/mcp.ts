/** Helpers for MCP tests: call a tool and split its result into the summary line and the JSON. */
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';

export interface ToolCall<T> {
  isError: boolean;
  summary: string;
  json: T;
  text: string;
}

export async function callTool<T = Record<string, unknown>>(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
): Promise<ToolCall<T>> {
  const res = await client.callTool({ name, arguments: args });
  const content = res.content as { type: string; text?: string }[];
  if (content.length !== 1 || content[0]?.type !== 'text') {
    throw new Error(`${name}: expected one text block, got ${JSON.stringify(content)}`);
  }
  const text = content[0].text ?? '';
  const newline = text.indexOf('\n');
  const summary = newline === -1 ? text : text.slice(0, newline);
  const rest = newline === -1 ? '' : text.slice(newline + 1);
  return {
    isError: res.isError === true,
    summary,
    json: (rest ? JSON.parse(rest) : null) as T,
    text,
  };
}
