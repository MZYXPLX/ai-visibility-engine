/**
 * Structured logging with pino. Secrets are redacted by path so API keys and bearer tokens never
 * reach the logs, even if a whole config object or request is logged by mistake.
 */
import { pino, type Logger } from 'pino';

export type { Logger };

export const REDACT_PATHS = [
  'req.headers.authorization',
  'headers.authorization',
  'authorization',
  'apiKey',
  '*.apiKey',
  'API_KEY',
  '*.API_KEY',
  'OPENAI_API_KEY',
  '*.OPENAI_API_KEY',
  'GEMINI_API_KEY',
  '*.GEMINI_API_KEY',
  'PERPLEXITY_API_KEY',
  '*.PERPLEXITY_API_KEY',
  'DATABASE_URL',
  '*.DATABASE_URL',
];

/**
 * @param destination 'stdout' (default) or 'stderr'. The MCP stdio server logs to stderr,
 * because its stdout carries only MCP protocol messages.
 */
export function createLogger(level: string, destination: 'stdout' | 'stderr' = 'stdout'): Logger {
  return pino(
    {
      level,
      redact: { paths: REDACT_PATHS, censor: '[redacted]' },
      base: { service: 'ai-visibility-engine' },
    },
    pino.destination(destination === 'stderr' ? 2 : 1),
  );
}
