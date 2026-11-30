/**
 * Bearer API-key auth shared by REST and MCP HTTP. Compares SHA-256 digests with timingSafeEqual,
 * so neither the key's content nor its length leaks through response timing.
 */
import { createHash, timingSafeEqual } from 'node:crypto';

const digest = (value: string) => createHash('sha256').update(value).digest();

/** True when the Authorization header is exactly `Bearer <expectedKey>`. */
export function isAuthorized(header: string | undefined, expectedKey: string): boolean {
  if (!header) return false;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match?.[1]) return false;
  return timingSafeEqual(digest(match[1]), digest(expectedKey));
}

/** Paths reachable without a key: liveness and the API docs. Everything else needs the key. */
export function isPublicPath(url: string): boolean {
  const path = url.split('?')[0] ?? url;
  return path === '/health' || path === '/docs' || path.startsWith('/docs/');
}
