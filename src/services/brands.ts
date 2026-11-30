/**
 * Brands and their competitors. Nothing is hard-coded to one brand: Vivid Ads is set up through
 * this service like any other brand (see examples/vivid-ads.json).
 *
 * Names are unique case-insensitively (per brand for competitors). Domains are stored as typed
 * hosts, lower-case and without "www." (vividads.com.au); detection compares registrable domains.
 */
import { and, asc, count, desc, eq, inArray, sql } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import {
  brands,
  competitors,
  questions,
  scans,
  type Alias,
  type Brand,
  type Competitor,
  type Scan,
} from '../db/schema.js';
import { AppError } from '../errors.js';
import { normalizeDomainInput } from '../extraction/domains.js';

export interface EntityInput {
  name: string;
  aliases?: Alias[] | undefined;
  domains?: string[] | undefined;
}

export interface BrandInput extends EntityInput {
  /** ISO 3166-1 alpha-2, default AU. */
  country?: string | undefined;
  /** ISO 639-1, default en. */
  language?: string | undefined;
}

export interface BrandSummary {
  brand: Brand;
  competitorCount: number;
  activeQuestionCount: number;
  latestScan: Pick<Scan, 'id' | 'seq' | 'status' | 'createdAt' | 'finishedAt'> | null;
}

export interface BrandDetail {
  brand: Brand;
  competitors: Competitor[];
}

function cleanName(name: string, what: string): string {
  const value = name.trim().replace(/\s+/g, ' ');
  if (!value) throw new AppError('validation_error', `${what} name must not be empty`);
  return value;
}

function cleanAliases(aliases: Alias[] | undefined): Alias[] {
  const out: Alias[] = [];
  for (const a of aliases ?? []) {
    const value = a.value.trim().replace(/\s+/g, ' ');
    if (!value) continue;
    const alias: Alias = a.caseSensitive ? { value, caseSensitive: true } : { value };
    if (!out.some((o) => o.value === alias.value && !!o.caseSensitive === !!alias.caseSensitive)) {
      out.push(alias);
    }
  }
  return out;
}

function cleanDomains(domains: string[] | undefined): string[] {
  const out: string[] = [];
  for (const d of domains ?? []) {
    const domain = normalizeDomainInput(d);
    if (!domain) throw new AppError('validation_error', `"${d}" is not a valid domain`);
    if (!out.includes(domain)) out.push(domain);
  }
  return out;
}

export async function createBrand(ctx: AppContext, input: BrandInput): Promise<Brand> {
  const name = cleanName(input.name, 'Brand');
  const existing = await ctx.db.query.brands.findFirst({
    where: sql`lower(${brands.name}) = lower(${name})`,
  });
  if (existing) {
    throw new AppError('conflict', `A brand named "${existing.name}" already exists`, {
      brandId: existing.id,
    });
  }
  const [brand] = await ctx.db
    .insert(brands)
    .values({
      name,
      aliases: cleanAliases(input.aliases),
      domains: cleanDomains(input.domains),
      country: (input.country ?? 'AU').toUpperCase(),
      language: (input.language ?? 'en').toLowerCase(),
    })
    .returning();
  if (!brand) throw new Error('insert returned no row');
  ctx.logger.info({ brandId: brand.id, name: brand.name }, 'brand created');
  return brand;
}

export async function getBrand(ctx: AppContext, brandId: string): Promise<BrandDetail> {
  const brand = await ctx.db.query.brands.findFirst({ where: eq(brands.id, brandId) });
  if (!brand) throw new AppError('not_found', `Brand ${brandId} not found`);
  const comps = await ctx.db
    .select()
    .from(competitors)
    .where(eq(competitors.brandId, brandId))
    .orderBy(asc(competitors.createdAt), asc(competitors.name));
  return { brand, competitors: comps };
}

/** Throws not_found unless the brand exists. */
export async function requireBrand(ctx: AppContext, brandId: string): Promise<Brand> {
  return (await getBrand(ctx, brandId)).brand;
}

export async function listBrands(ctx: AppContext): Promise<BrandSummary[]> {
  const rows = await ctx.db.select().from(brands).orderBy(asc(brands.name));
  if (rows.length === 0) return [];
  const ids = rows.map((b) => b.id);

  const compCounts = await ctx.db
    .select({ brandId: competitors.brandId, n: count() })
    .from(competitors)
    .where(inArray(competitors.brandId, ids))
    .groupBy(competitors.brandId);
  const questionCounts = await ctx.db
    .select({ brandId: questions.brandId, n: count() })
    .from(questions)
    .where(and(inArray(questions.brandId, ids), eq(questions.active, true)))
    .groupBy(questions.brandId);
  const scanRows = await ctx.db
    .selectDistinctOn([scans.brandId], {
      brandId: scans.brandId,
      id: scans.id,
      seq: scans.seq,
      status: scans.status,
      createdAt: scans.createdAt,
      finishedAt: scans.finishedAt,
    })
    .from(scans)
    .where(inArray(scans.brandId, ids))
    .orderBy(scans.brandId, desc(scans.seq));

  return rows.map((brand) => {
    const latest = scanRows.find((s) => s.brandId === brand.id);
    return {
      brand,
      competitorCount: compCounts.find((c) => c.brandId === brand.id)?.n ?? 0,
      activeQuestionCount: questionCounts.find((q) => q.brandId === brand.id)?.n ?? 0,
      latestScan: latest
        ? {
            id: latest.id,
            seq: latest.seq,
            status: latest.status,
            createdAt: latest.createdAt,
            finishedAt: latest.finishedAt,
          }
        : null,
    };
  });
}

/**
 * Adds competitors to a brand. All-or-nothing: a name that already exists for this brand (or
 * appears twice in the request) fails the whole call with `conflict`.
 */
export async function addCompetitors(
  ctx: AppContext,
  brandId: string,
  inputs: EntityInput[],
): Promise<Competitor[]> {
  await requireBrand(ctx, brandId);
  if (inputs.length === 0) return [];
  const cleaned = inputs.map((c) => ({
    brandId,
    name: cleanName(c.name, 'Competitor'),
    aliases: cleanAliases(c.aliases),
    domains: cleanDomains(c.domains),
  }));
  const lowerNames = cleaned.map((c) => c.name.toLowerCase());
  const repeated = lowerNames.filter((n, i) => lowerNames.indexOf(n) !== i);
  if (repeated.length > 0) {
    throw new AppError(
      'conflict',
      `Competitor names repeated in the request: ${repeated.join(', ')}`,
    );
  }
  const existing = await ctx.db
    .select({ name: competitors.name })
    .from(competitors)
    .where(
      and(eq(competitors.brandId, brandId), inArray(sql`lower(${competitors.name})`, lowerNames)),
    );
  if (existing.length > 0) {
    throw new AppError(
      'conflict',
      `Competitors already exist for this brand: ${existing.map((e) => e.name).join(', ')}`,
    );
  }
  const rows = await ctx.db.insert(competitors).values(cleaned).returning();
  ctx.logger.info({ brandId, added: rows.length }, 'competitors added');
  return rows;
}

/**
 * Creates a brand and its competitors in one transaction: if a competitor is rejected (for
 * example a repeated name), the brand is not created either, so the call can simply be retried.
 */
export async function createBrandWithCompetitors(
  ctx: AppContext,
  input: BrandInput & { competitors?: EntityInput[] | undefined },
): Promise<BrandDetail> {
  return ctx.db.transaction(async (tx) => {
    const txCtx: AppContext = { ...ctx, db: tx };
    const brand = await createBrand(txCtx, input);
    const comps = await addCompetitors(txCtx, brand.id, input.competitors ?? []);
    return { brand, competitors: comps };
  });
}
