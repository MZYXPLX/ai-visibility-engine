/**
 * MCP over Streamable HTTP, end to end: a real listening server and the official SDK client
 * with a bearer token. Covers auth, the tool list (names, descriptions, schemas, annotations),
 * the core loop through tools only, error results, and that MCP returns the same JSON as REST.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { MCP_INSTRUCTIONS } from '../../src/mcp/server.js';
import { OPERATIONS } from '../../src/operations/index.js';
import { callTool } from '../helpers/mcp.js';
import { createTestApp, TEST_API_KEY, type TestApp } from '../helpers/test-app.js';

let t: TestApp | undefined;
let client: Client | undefined;
afterEach(async () => {
  await client?.close();
  await t?.close();
  client = undefined;
  t = undefined;
});

async function serve(overrides: Record<string, string> = {}) {
  t = await createTestApp(overrides);
  await t.app.listen({ host: '127.0.0.1', port: 0 });
  const { port } = t.app.server.address() as AddressInfo;
  return { t, url: new URL(`http://127.0.0.1:${port}/mcp`) };
}

async function connect(url: URL, key: string | null = TEST_API_KEY) {
  const c = new Client({ name: 'e2e-test', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: key ? { headers: { authorization: `Bearer ${key}` } } : {},
  });
  await c.connect(transport);
  return c;
}

const INIT = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'raw', version: '1' },
  },
};

describe('MCP over HTTP: auth and transport', () => {
  it('needs the bearer key, and allows POST only', async () => {
    const { url } = await serve();
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    };

    const anon = await fetch(url, { method: 'POST', headers, body: JSON.stringify(INIT) });
    expect(anon.status).toBe(401);
    expect(await anon.json()).toMatchObject({ error: { code: 'unauthorized' } });
    await expect(connect(url, null)).rejects.toThrow();
    await expect(connect(url, 'wrong-key-wrong-key-wrong')).rejects.toThrow();

    const authed = { ...headers, authorization: `Bearer ${TEST_API_KEY}` };
    const ok = await fetch(url, { method: 'POST', headers: authed, body: JSON.stringify(INIT) });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({
      jsonrpc: '2.0',
      id: 1,
      result: { serverInfo: { name: 'ai-visibility-engine' } },
    });

    const get = await fetch(url, { method: 'GET', headers: authed });
    expect(get.status).toBe(405);
    expect(get.headers.get('allow')).toBe('POST');
  });
});

describe('MCP over HTTP: tools', () => {
  it('lists every operation as a tool, with descriptions, examples and annotations', async () => {
    const { url } = await serve();
    client = await connect(url);
    expect(client.getInstructions()).toBe(MCP_INSTRUCTIONS);

    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual(OPERATIONS.map((o) => o.name).sort());
    expect(tools).toHaveLength(13);
    for (const tool of tools) {
      expect(tool.description, tool.name).toContain('Example arguments: {');
      expect(tool.inputSchema.type).toBe('object');
    }
    const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
    expect(byName.list_brands?.annotations).toMatchObject({ readOnlyHint: true });
    expect(byName.run_scan?.annotations).toMatchObject({
      readOnlyHint: false,
      openWorldHint: true,
    });
    // The input schema shows the shorthands agents may use (D55).
    const aliases = (
      byName.create_brand?.inputSchema.properties as Record<string, { items: unknown }>
    ).aliases;
    expect(JSON.stringify(aliases)).toContain('"anyOf"');
    expect(byName.get_scan_status?.inputSchema.required).toEqual(['scanId']);
    // Integer limits show their bounds in the JSON Schema agents see, not just in validation.
    const limitSchema = JSON.stringify(
      (byName.get_metrics?.inputSchema.properties as Record<string, unknown>).limit,
    );
    expect(limitSchema).toContain('"minimum":1');
    expect(limitSchema).toContain('"maximum":100');
    // Agent-facing text names the cost limit in plain words, not by its environment variable.
    for (const tool of tools)
      expect(tool.description, tool.name).not.toContain('MAX_SCAN_COST_USD');
    expect(client.getInstructions()).not.toContain('MAX_SCAN_COST_USD');
  });

  it('lists every engine with its availability, model and reason', async () => {
    const { url } = await serve();
    client = await connect(url);
    const engines = await callTool<{
      engines: { id: string; available: boolean; isMock: boolean; reason: string | null }[];
    }>(client, 'list_engines');
    expect(engines.json.engines.map((e) => e.id)).toEqual([
      'openai',
      'gemini',
      'perplexity',
      'mock',
    ]);
    expect(engines.json.engines.find((e) => e.id === 'mock')).toMatchObject({
      available: true,
      isMock: true,
      reason: null,
    });
    expect(engines.json.engines.find((e) => e.id === 'openai')).toMatchObject({
      available: false,
      isMock: false,
      reason: 'not enabled on this server (ENGINES setting)',
    });
    expect(engines.summary).toMatch(
      /^Available: mock \(MOCK, test data only\)\. Unavailable: openai: /,
    );
  });

  it('runs the core loop through tools only, with the same JSON as REST', async () => {
    const { t, url } = await serve();
    client = await connect(url);

    const created = await callTool<{ brand: { id: string }; competitors: { id: string }[] }>(
      client,
      'create_brand',
      {
        name: 'Vivid Ads',
        domains: ['vividads.com.au'],
        competitors: [{ name: 'Competitor One', domains: ['competitor-one.example'] }],
      },
    );
    expect(created.isError).toBe(false);
    expect(created.summary).toMatch(/^Created brand "Vivid Ads" \(.+\) with 1 competitor\.$/);
    const brandId = created.json.brand.id;

    const more = await callTool(client, 'add_competitors', {
      brandId,
      competitors: [{ name: 'Competitor Two', domains: ['competitor-two.example'] }],
    });
    expect(more.summary).toBe('Added 1 competitor.');
    const brand = await callTool<{ competitors: unknown[] }>(client, 'get_brand', { brandId });
    expect(brand.json.competitors).toHaveLength(2);

    const added = await callTool<{ created: { id: string }[] }>(client, 'add_questions', {
      brandId,
      questions: [
        'Who does the best banner printing in Melbourne?',
        { text: 'Where can I get corflute signs printed in Brisbane?', category: 'signage' },
        'Cheap pull-up banners in Australia?',
      ],
    });
    expect(added.summary).toBe('Added 3 questions; skipped 0 duplicates.');
    expect((await callTool(client, 'list_questions', { brandId })).summary).toBe('3 questions.');
    expect((await callTool(client, 'list_brands')).summary).toBe('1 brand: Vivid Ads');

    const estimate = await callTool<{
      withinCap: boolean;
      isMock: boolean;
      enginesNotRunning: { id: string }[];
    }>(client, 'estimate_scan_cost', { brandId, engines: 'mock' });
    expect(estimate.json).toMatchObject({ withinCap: true, isMock: true });
    expect(estimate.json.enginesNotRunning.map((e) => e.id)).toEqual([
      'openai',
      'gemini',
      'perplexity',
    ]);
    expect(estimate.summary).toMatch(/^MOCK DATA: 3 questions × 1 engine \(mock\)/);
    expect(estimate.summary).toContain('within the per-scan cost limit of $15.00');
    expect(estimate.summary).toContain('Not running: openai: not enabled on this server');

    const started = await callTool<{ scanId: string; seq: number; isMock: boolean }>(
      client,
      'run_scan',
      { brandId },
    );
    expect(started.summary).toMatch(/^MOCK DATA: Scan #1 queued/);
    expect(started.json.isMock).toBe(true);
    const { scanId } = started.json;
    await t.worker.drain();

    const status = await callTool<Record<string, unknown>>(client, 'get_scan_status', { scanId });
    expect(status.json).toMatchObject({
      status: 'completed',
      triggeredBy: 'mcp',
      stopReason: null,
      isMock: true,
    });
    expect(status.summary).toBe('MOCK DATA: Scan #1 completed: 3/3 done, cost $0.00.');

    // Every scan, metrics and sources result from the mock engine is labelled (D65).
    const metrics = await callTool<{ isMock: boolean; scans: { isMock: boolean }[] }>(
      client,
      'get_metrics',
      { brandId },
    );
    expect(metrics.summary).toMatch(/^MOCK DATA: Scan #1: mentioned in \d+% of 3 answers/);
    expect(metrics.json.isMock).toBe(true);
    expect(metrics.json.scans[0]!.isMock).toBe(true);
    const sources = await callTool<{ isMock: boolean }>(client, 'get_cited_sources', {
      brandId,
      limit: 5,
    });
    expect(sources.summary).toMatch(/^MOCK DATA: Scan #1: \d+ domains? cited across 3 answers\./);
    expect(sources.json.isMock).toBe(true);

    // Identical to the REST responses for the same operations.
    for (const [path, mcpJson] of [
      [`/v1/brands/${brandId}/metrics`, metrics.json],
      [`/v1/brands/${brandId}/sources?limit=5`, sources.json],
      [`/v1/scans/${scanId}`, status.json],
    ] as const) {
      const rest = await t.app.inject({ method: 'GET', url: path, headers: t.authHeader });
      expect(mcpJson, path).toEqual(rest.json());
    }

    const deactivated = await callTool(client, 'deactivate_question', {
      brandId,
      questionId: added.json.created[0]!.id,
    });
    expect(deactivated.summary).toBe(
      'Deactivated "Who does the best banner printing in Melbourne?".',
    );
    expect((await callTool(client, 'list_questions', { brandId })).summary).toBe('2 questions.');
  });

  it('returns errors as tool errors with the REST error body', async () => {
    const { url } = await serve({ MOCK_COST_PER_CALL_USD: '1', MAX_SCAN_COST_USD: '1' });
    client = await connect(url);
    const created = await callTool<{ brand: { id: string } }>(client, 'create_brand', {
      name: 'Vivid Ads',
    });
    const brandId = created.json.brand.id;

    const dup = await callTool<{ error: { code: string; details: { brandId: string } } }>(
      client,
      'create_brand',
      { name: 'vivid ads' },
    );
    expect(dup.isError).toBe(true);
    expect(dup.summary).toBe('Error (conflict): A brand named "Vivid Ads" already exists');
    expect(dup.json.error).toMatchObject({ code: 'conflict', details: { brandId } });

    const missing = await callTool(client, 'get_scan_status', {
      scanId: '00000000-0000-4000-8000-000000000000',
    });
    expect(missing).toMatchObject({ isError: true });
    expect(missing.summary).toMatch(/^Error \(not_found\)/);

    // Invalid input is rejected by the SDK with the zod message, before the operation runs.
    const bad = await client.callTool({ name: 'get_scan_status', arguments: { scanId: 'nope' } });
    expect(bad.isError).toBe(true);
    expect(JSON.stringify(bad.content)).toContain('Input validation error');
    const typo = await client.callTool({
      name: 'create_brand',
      arguments: { name: 'X', website: 'x.example' },
    });
    expect(typo.isError).toBe(true);

    await callTool(client, 'add_questions', { brandId, questions: ['A?', 'B?'] });
    const capped = await callTool<{ error: { details: { estimate: { totalUsd: number } } } }>(
      client,
      'run_scan',
      { brandId },
    );
    expect(capped.isError).toBe(true);
    expect(capped.summary).toMatch(/^Error \(cost_cap_exceeded\)/);
    expect(capped.summary).toContain(
      "the server's per-scan cost limit of $1.00, set by the operator",
    );
    expect(capped.json.error.details.estimate.totalUsd).toBe(2);
  });
});
