/**
 * Cited sources: which websites the AI answers cite, with the URLs behind each domain.
 *
 * Scope: one scan (`scanId`, or the brand's latest finished scan), with the same engine and
 * category filters as the metrics. Only analysed answers count (succeeded and extracted), and a
 * domain counts once per answer, so `domains[].answers` matches the metrics' `topCitedDomains`.
 *
 * Domains come from the same rule extraction uses (D41): an adapter-set `citation.domain` wins,
 * `null` means unknown (some Gemini sources, D36) and is counted in `unknownDomainCitations`,
 * otherwise the URL's registrable domain. For Gemini the listed URL is the provider's redirect
 * link, because that is what the API returns.
 */
import { and, eq, exists, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import type { EngineId } from '../config/env.js';
import type { Db } from '../db/client.js';
import { answers, extractions, questions, type Scan } from '../db/schema.js';
import { AppError } from '../errors.js';
import { citationDomain, normalizeDomainInput, registrableDomain } from '../extraction/domains.js';
import { domainOwners } from '../metrics/compute.js';
import { enginesInScope, loadSubject, selectScans } from './metrics.js';

export const MAX_SOURCE_DOMAINS = 100;
export const MAX_URLS_PER_DOMAIN = 50;

export interface CitedSourcesQuery {
  brandId: string;
  scanId?: string | undefined;
  engines?: EngineId[] | undefined;
  category?: string | undefined;
  /** Only this domain (normalised to its registrable domain). */
  domain?: string | undefined;
  /** Domains to return, most cited first. Default 20. */
  limit?: number | undefined;
  /** URLs to list per domain, most cited first. Default 5. */
  urlsPerDomain?: number | undefined;
}

export interface CitedUrl {
  url: string;
  title: string | null;
  /** Analysed answers citing this URL. */
  answers: number;
  engines: EngineId[];
}

export interface CitedDomain {
  domain: string;
  owner: 'brand' | 'competitor' | null;
  competitorId: string | null;
  answers: number;
  /** Distinct URLs cited for this domain (before `urlsPerDomain` is applied). */
  urlCount: number;
  urls: CitedUrl[];
}

export interface CitedSourcesResult {
  brandId: string;
  /** True when the answers in scope include mock-engine answers (D65). */
  isMock: boolean;
  /** null when the brand has no finished scan yet (and no scanId was given). */
  scan: (Pick<Scan, 'seq' | 'status' | 'createdAt'> & { scanId: string }) | null;
  analysedAnswers: number;
  unknownDomainCitations: number;
  /** Distinct domains cited (before `limit` is applied). */
  totalDomains: number;
  domains: CitedDomain[];
}

export async function getCitedSources(
  db: Db,
  query: CitedSourcesQuery,
): Promise<CitedSourcesResult> {
  const { brand, subject } = await loadSubject(db, query.brandId);
  let onlyDomain: string | null = null;
  if (query.domain) {
    const host = normalizeDomainInput(query.domain);
    onlyDomain = host ? (registrableDomain(host) ?? host) : null;
    if (!onlyDomain) {
      throw new AppError('validation_error', `"${query.domain}" is not a valid domain`);
    }
  }

  const [scan] = await selectScans(db, { brandId: brand.id, scanId: query.scanId, limit: 1 });
  const empty: CitedSourcesResult = {
    brandId: brand.id,
    isMock: false,
    scan: null,
    analysedAnswers: 0,
    unknownDomainCitations: 0,
    totalDomains: 0,
    domains: [],
  };
  if (!scan) return empty;
  const scanInfo = {
    scanId: scan.id,
    seq: scan.seq,
    status: scan.status,
    createdAt: scan.createdAt,
  };

  const conditions: SQL[] = [
    eq(answers.scanId, scan.id),
    isNull(answers.error),
    isNull(answers.skipReason),
    exists(
      db
        .select({ one: sql`1` })
        .from(extractions)
        .where(eq(extractions.answerId, answers.id)),
    ),
  ];
  if (query.engines && query.engines.length > 0) {
    conditions.push(inArray(answers.engine, query.engines));
  }
  if (query.category) conditions.push(eq(questions.category, query.category));
  const rows = await db
    .select({ engine: answers.engine, citations: answers.citations })
    .from(answers)
    .innerJoin(questions, eq(questions.id, answers.questionId))
    .where(and(...conditions));

  interface UrlAcc {
    title: string | null;
    answers: number;
    engines: Set<EngineId>;
  }
  const byDomain = new Map<string, { answers: number; urls: Map<string, UrlAcc> }>();
  let unknown = 0;
  for (const row of rows) {
    const domainsInAnswer = new Set<string>();
    const urlsInAnswer = new Set<string>();
    for (const c of row.citations) {
      const domain = citationDomain(c);
      if (domain === null) {
        unknown += 1;
        continue;
      }
      if (onlyDomain && domain !== onlyDomain) continue;
      let acc = byDomain.get(domain);
      if (!acc) {
        acc = { answers: 0, urls: new Map() };
        byDomain.set(domain, acc);
      }
      if (!domainsInAnswer.has(domain)) {
        domainsInAnswer.add(domain);
        acc.answers += 1;
      }
      let url = acc.urls.get(c.url);
      if (!url) {
        url = { title: null, answers: 0, engines: new Set() };
        acc.urls.set(c.url, url);
      }
      url.title ??= c.title?.trim() || null;
      url.engines.add(row.engine);
      if (!urlsInAnswer.has(c.url)) {
        urlsInAnswer.add(c.url);
        url.answers += 1;
      }
    }
  }

  const owners = domainOwners(subject);
  const urlLimit = query.urlsPerDomain ?? 5;
  const domains: CitedDomain[] = [...byDomain.entries()]
    .sort((a, b) => b[1].answers - a[1].answers || a[0].localeCompare(b[0]))
    .slice(0, query.limit ?? 20)
    .map(([domain, acc]) => ({
      domain,
      owner: owners.get(domain)?.owner ?? null,
      competitorId: owners.get(domain)?.competitorId ?? null,
      answers: acc.answers,
      urlCount: acc.urls.size,
      urls: [...acc.urls.entries()]
        .sort((a, b) => b[1].answers - a[1].answers || a[0].localeCompare(b[0]))
        .slice(0, urlLimit)
        .map(([url, u]) => ({
          url,
          title: u.title,
          answers: u.answers,
          engines: [...u.engines].sort(),
        })),
    }));

  return {
    brandId: brand.id,
    isMock: enginesInScope(scan.engines, query.engines).includes('mock'),
    scan: scanInfo,
    analysedAnswers: rows.length,
    unknownDomainCitations: unknown,
    totalDomains: byDomain.size,
    domains,
  };
}
