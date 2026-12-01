/**
 * MCP over stdio, end to end: spawns the real entry point (src/cli/mcp-stdio.ts, through tsx)
 * the way Claude Code would, with the mock engine and an in-memory database, and runs a scan to
 * completion through its own worker. Also checks that logs go to stderr, never stdout (stdout
 * carrying anything but MCP messages would break the connection).
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { callTool } from '../helpers/mcp.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

describe('MCP over stdio', () => {
  it('runs a scan end to end, logging to stderr only', { timeout: 60_000 }, async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['--import', 'tsx', 'src/cli/mcp-stdio.ts'],
      cwd: ROOT,
      env: {
        ...getDefaultEnvironment(),
        NODE_ENV: 'test',
        DATABASE_URL: 'pglite://memory',
        ENGINES: 'mock',
        EXTRACTOR_PROVIDER: 'mock',
        LOG_LEVEL: 'info',
        WORKER_POLL_MS: '50',
      },
      stderr: 'pipe',
    });
    let stderr = '';
    transport.stderr?.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    const client = new Client({ name: 'e2e-stdio', version: '1.0.0' });
    try {
      await client.connect(transport);
      expect((await client.listTools()).tools).toHaveLength(13);

      const created = await callTool<{ brand: { id: string } }>(client, 'create_brand', {
        name: 'Vivid Ads',
        domains: ['vividads.com.au'],
        competitors: [{ name: 'Competitor One' }],
      });
      const brandId = created.json.brand.id;
      await callTool(client, 'add_questions', {
        brandId,
        questions: ['Best banner printing in Melbourne?', 'Corflute signs in Brisbane?'],
      });
      const started = await callTool<{ scanId: string }>(client, 'run_scan', { brandId });

      let status = '';
      for (let i = 0; i < 100 && !['completed', 'partial', 'failed'].includes(status); i++) {
        await new Promise((r) => setTimeout(r, 100));
        const res = await callTool<{ status: string; triggeredBy: string }>(
          client,
          'get_scan_status',
          { scanId: started.json.scanId },
        );
        status = res.json.status;
        if (status === 'completed') expect(res.json.triggeredBy).toBe('mcp');
      }
      expect(status).toBe('completed');
      const metrics = await callTool(client, 'get_metrics', { brandId });
      expect(metrics.summary).toMatch(/^MOCK DATA: Scan #1: mentioned in \d+% of 2 answers/);

      // Logs went to stderr (and the protocol on stdout kept working throughout).
      expect(stderr).toContain('MCP stdio server ready');
      expect(stderr).toContain('scan finished');
    } finally {
      await client.close();
    }
  });
});
