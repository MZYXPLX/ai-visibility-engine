/**
 * Loads a brand setup file (examples/vivid-ads.json) into the database: the brand, its
 * competitors and its buyer questions. Used by `npm run seed:example` (src/cli/seed-example.ts).
 *
 * The file is validated with the same zod schemas as create_brand, add_competitors and
 * add_questions, so anything the file accepts the API accepts too. Keys starting with "$" are
 * notes for people and are dropped before validation.
 *
 * Safe to run again (D61): an existing brand (same name, case-insensitive) is reused, not
 * changed; competitors whose name already exists are left alone; questions whose wording is
 * already active are skipped. Everything runs in one transaction, so a bad file adds nothing.
 */
import { readFileSync } from 'node:fs';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { brands, competitors } from '../db/schema.js';
import { AppError } from '../errors.js';
import { createBrandOp } from '../operations/create-brand.js';
import { CompetitorInput } from '../schemas/brands.js';
import { QuestionInput } from '../schemas/questions.js';
import { addCompetitors, createBrand } from '../services/brands.js';
import { addQuestions } from '../services/questions.js';

export const BrandSetupFile = z.strictObject({
  brand: createBrandOp.input.omit({ competitors: true }),
  competitors: z.array(CompetitorInput).max(50).default([]),
  questions: z.array(QuestionInput).max(200).default([]),
});
export type BrandSetup = z.output<typeof BrandSetupFile>;

export interface SeedResult {
  brandId: string;
  brandName: string;
  /** False when a brand with the same name already existed and was reused. */
  brandCreated: boolean;
  competitorsAdded: string[];
  /** Competitors already present for the brand (by name), so not added again. */
  competitorsExisting: string[];
  questionsAdded: number;
  /** Questions whose wording was already active for the brand. */
  questionsSkipped: number;
}

/** Removes every key starting with "$" (notes for people), at any depth. */
export function stripNoteKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripNoteKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !key.startsWith('$'))
        .map(([key, v]) => [key, stripNoteKeys(v)]),
    );
  }
  return value;
}

/** Reads and validates a setup file. Throws `validation_error` naming each bad field. */
export function readBrandSetup(path: string): BrandSetup {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    throw new AppError(
      'validation_error',
      `Cannot read ${path}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const parsed = BrandSetupFile.safeParse(stripNoteKeys(raw));
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
    throw new AppError('validation_error', `${path} is not a valid setup file`, { issues });
  }
  return parsed.data;
}

export async function seedBrandSetup(ctx: AppContext, setup: BrandSetup): Promise<SeedResult> {
  return ctx.db.transaction(async (tx) => {
    const txCtx: AppContext = { ...ctx, db: tx };

    const existing = await tx.query.brands.findFirst({
      where: sql`lower(${brands.name}) = lower(${setup.brand.name.trim()})`,
    });
    const brand = existing ?? (await createBrand(txCtx, setup.brand));

    const known = await tx
      .select({ name: competitors.name })
      .from(competitors)
      .where(eq(competitors.brandId, brand.id));
    const knownNames = new Set(known.map((c) => c.name.toLowerCase()));
    const toAdd = setup.competitors.filter((c) => !knownNames.has(c.name.trim().toLowerCase()));
    const competitorsExisting = setup.competitors
      .filter((c) => knownNames.has(c.name.trim().toLowerCase()))
      .map((c) => c.name);
    const added = await addCompetitors(txCtx, brand.id, toAdd);

    const questions = setup.questions.length
      ? await addQuestions(txCtx, brand.id, setup.questions)
      : { created: [], skipped: [] };

    return {
      brandId: brand.id,
      brandName: brand.name,
      brandCreated: !existing,
      competitorsAdded: added.map((c) => c.name),
      competitorsExisting,
      questionsAdded: questions.created.length,
      questionsSkipped: questions.skipped.length,
    };
  });
}
