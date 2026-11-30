/**
 * Deterministic detection: the source of truth for "mentioned" and "cited" (spec, Extraction §1).
 *
 * Mentions: each tracked entity (the brand and its competitors) is searched for by name, alias
 * and domain in the answer text, case-insensitively (except aliases marked caseSensitive), with
 * Unicode-aware word boundaries:
 *   "Vivid" matches "Vivid", "vivid's", "(VIVID)" but not "Vividly" or "TriVivid".
 *   Whitespace inside a name matches any whitespace ("Vivid  Ads" ≈ "Vivid Ads").
 *   A domain also matches with a subdomain in front ("www.vividads.com.au").
 *
 * Overlaps: when two entities match overlapping text, the longer match wins. So with a brand
 * "Vivid" and a competitor "Vivid Signs", the text "Vivid Signs" counts for the competitor only.
 * On an exact tie the brand wins, then competitors in list order.
 *
 * Citations: cited URLs are normalised to registrable domains (see domains.ts). The brand is
 * cited when one of its own domains is among them.
 *
 * Known limit: a case-insensitive alias that is also an everyday word ("Vivid" in "vivid
 * colours") is counted. Avoid generic single-word aliases, or mark them caseSensitive; see
 * docs/metrics.md.
 */
import type { Alias, Citation } from '../db/schema.js';
import { citedDomains, registrableDomain } from './domains.js';

/** Key of the brand in detection results; competitors use their id. */
export const BRAND_KEY = 'brand';

export interface EntityTerms {
  name: string;
  aliases: readonly Alias[];
  domains: readonly string[];
}

export interface DetectInput {
  text: string;
  citations: readonly Citation[];
  brand: EntityTerms;
  competitors: readonly (EntityTerms & { id: string })[];
}

export interface EntityMention {
  /** BRAND_KEY or the competitor id. */
  key: string;
  /** Character offset of the entity's first accepted match. */
  firstIndex: number;
  /** The text that matched first, as written in the answer. */
  matched: string;
}

export interface Detection {
  brandMentioned: boolean;
  brandCited: boolean;
  /** Tracked entities found in the text, ordered by first occurrence. */
  mentioned: EntityMention[];
  /** Registrable domains of the citations, de-duplicated, in citation order. */
  citedDomains: string[];
}

interface Match {
  key: string;
  start: number;
  end: number;
  text: string;
  /** Entity order (brand = 0), used to break exact ties. */
  rank: number;
}

const WORD = String.raw`[\p{L}\p{N}_]`;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Regex for a name or alias: word-bounded, flexible inner whitespace, case-insensitive by default. */
export function namePattern(term: string, caseSensitive = false): RegExp {
  const body = escapeRegExp(term.trim()).replace(/\s+/g, String.raw`\s+`);
  return new RegExp(`(?<!${WORD})${body}(?!${WORD})`, caseSensitive ? 'gu' : 'giu');
}

/** Regex for a domain in running text, optionally with subdomains in front. */
export function domainPattern(domain: string): RegExp {
  const body = escapeRegExp(domain.trim().toLowerCase());
  const label = String.raw`[\p{L}\p{N}-]+\.`;
  return new RegExp(
    `(?<![\\p{L}\\p{N}_.-])(?:${label})*${body}(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}])`,
    'giu',
  );
}

/** The name (always case-insensitive) and the aliases, de-duplicated. */
function nameTerms(terms: EntityTerms): Alias[] {
  const out: Alias[] = [];
  const seen = new Set<string>();
  for (const t of [{ value: terms.name }, ...terms.aliases]) {
    const value = t.value.trim();
    const caseSensitive = t.caseSensitive === true;
    const key = caseSensitive ? `cs:${value}` : `ci:${value.toLowerCase()}`;
    if (value && !seen.has(key)) {
      seen.add(key);
      out.push({ value, caseSensitive });
    }
  }
  return out;
}

function uniqueTerms(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of values) {
    const t = v.trim();
    if (t && !seen.has(t.toLowerCase())) {
      seen.add(t.toLowerCase());
      out.push(t);
    }
  }
  return out;
}

function findMatches(text: string, key: string, rank: number, terms: EntityTerms): Match[] {
  const patterns = [
    ...nameTerms(terms).map((t) => namePattern(t.value, t.caseSensitive)),
    ...uniqueTerms(terms.domains).map(domainPattern),
  ];
  const out: Match[] = [];
  for (const re of patterns) {
    for (const m of text.matchAll(re)) {
      out.push({ key, start: m.index, end: m.index + m[0].length, text: m[0], rank });
    }
  }
  return out;
}

/** Keeps the longest non-overlapping matches (ties: earlier start, then entity order). */
function resolveOverlaps(matches: Match[]): Match[] {
  const sorted = [...matches].sort(
    (a, b) => b.end - b.start - (a.end - a.start) || a.start - b.start || a.rank - b.rank,
  );
  const accepted: Match[] = [];
  for (const m of sorted) {
    if (!accepted.some((a) => m.start < a.end && a.start < m.end)) accepted.push(m);
  }
  return accepted;
}

export function detect(input: DetectInput): Detection {
  const all = [
    ...findMatches(input.text, BRAND_KEY, 0, input.brand),
    ...input.competitors.flatMap((c, i) => findMatches(input.text, c.id, i + 1, c)),
  ];

  const first = new Map<string, Match>();
  for (const m of resolveOverlaps(all)) {
    const current = first.get(m.key);
    if (!current || m.start < current.start) first.set(m.key, m);
  }
  const mentioned = [...first.values()]
    .sort((a, b) => a.start - b.start || a.rank - b.rank)
    .map((m) => ({ key: m.key, firstIndex: m.start, matched: m.text }));

  const domains = citedDomains(input.citations);
  const brandDomains = new Set(
    input.brand.domains.map(registrableDomain).filter((d): d is string => d !== null),
  );

  return {
    brandMentioned: first.has(BRAND_KEY),
    brandCited: domains.some((d) => brandDomains.has(d)),
    mentioned,
    citedDomains: domains,
  };
}

/** Rank (1-based) of each key in the given order. */
export function ranksOf(order: readonly string[]): Map<string, number> {
  return new Map(order.map((key, i) => [key, i + 1]));
}
