/**
 * URL → registrable domain ("eTLD+1"), using the Public Suffix List via tldts.
 *
 *   https://www.vividads.com.au/quote  → vividads.com.au
 *   shop.example.co.uk                 → example.co.uk
 *   myshop.myshopify.com               → myshop.myshopify.com   (private suffixes are respected,
 *                                                                so hosted sites stay distinct)
 *
 * IP addresses, localhost and unparsable input give null.
 */
import { getDomain, getHostname } from 'tldts';
import type { Citation } from '../db/schema.js';

/** Registrable domain of a URL or bare host, lower-case; null when there is none. */
export function registrableDomain(urlOrHost: string): string | null {
  const input = urlOrHost.trim();
  if (!input) return null;
  const domain = getDomain(input, { allowPrivateDomains: true });
  return domain ? domain.toLowerCase() : null;
}

/**
 * The source domain of one citation:
 *  - `citation.domain` is a string → that (normalised); the adapter knew the source
 *  - `citation.domain` is null     → null; the adapter could not tell (e.g. a Gemini redirect
 *                                    whose title is not a domain), so nothing is counted
 *  - otherwise                     → the registrable domain of the URL
 */
export function citationDomain(citation: Citation): string | null {
  if (citation.domain === null) return null;
  if (citation.domain !== undefined) return registrableDomain(citation.domain);
  return registrableDomain(citation.url);
}

/** Registrable domains of the citations, de-duplicated, in citation order. */
export function citedDomains(citations: readonly Citation[]): string[] {
  const out: string[] = [];
  for (const c of citations) {
    const d = citationDomain(c);
    if (d && !out.includes(d)) out.push(d);
  }
  return out;
}

/**
 * Normalises a domain typed by a person or agent ("https://www.VividAds.com.au/", "vividads.com.au")
 * to a lower-case host without "www.". Returns null when it is not a usable domain.
 */
export function normalizeDomainInput(input: string): string | null {
  const host = getHostname(input.trim(), { allowPrivateDomains: true });
  if (!host || !registrableDomain(host)) return null;
  return host.toLowerCase().replace(/^www\./, '');
}
