/**
 * Buyer questions.
 *
 * WORDING IS IMMUTABLE (DECISIONS.md D10). This service can create and deactivate questions,
 * and deliberately has no way to edit a question's text: a scan's metrics are only comparable
 * over time if "the same question" means the same words. To change wording, deactivate the old
 * question and add a new one; history stays attached to the old id. Questions are never
 * hard-deleted. Category and tags are labels, not wording, but are also fixed at creation in the
 * MVP to keep the rule simple.
 */
import { and, asc, eq, sql } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import { questions, type Question } from '../db/schema.js';
import { AppError } from '../errors.js';
import { requireBrand } from './brands.js';

export interface QuestionInput {
  text: string;
  /** Free-form grouping used by the metrics filter, e.g. "banners". Default "general". */
  category?: string | undefined;
  tags?: string[] | undefined;
}

export interface AddQuestionsResult {
  created: Question[];
  /** Questions not added because the same wording is already active for this brand. */
  skipped: { text: string; reason: 'duplicate'; existingQuestionId: string | null }[];
}

const normaliseText = (text: string) => text.trim().replace(/\s+/g, ' ');

/**
 * Adds questions in bulk. A question whose wording (case-insensitive) is already active for the
 * brand, or repeated in the request, is skipped and reported, so agents can resend a list safely.
 */
export async function addQuestions(
  ctx: AppContext,
  brandId: string,
  inputs: QuestionInput[],
): Promise<AddQuestionsResult> {
  await requireBrand(ctx, brandId);
  const active = await ctx.db
    .select({ id: questions.id, text: questions.text })
    .from(questions)
    .where(and(eq(questions.brandId, brandId), eq(questions.active, true)));
  const activeByText = new Map(active.map((q) => [q.text.toLowerCase(), q.id]));

  const toInsert: (typeof questions.$inferInsert)[] = [];
  const skipped: AddQuestionsResult['skipped'] = [];
  const seen = new Set<string>();
  for (const input of inputs) {
    const text = normaliseText(input.text);
    if (!text) throw new AppError('validation_error', 'Question text must not be empty');
    const key = text.toLowerCase();
    if (activeByText.has(key) || seen.has(key)) {
      skipped.push({
        text,
        reason: 'duplicate',
        existingQuestionId: activeByText.get(key) ?? null,
      });
      continue;
    }
    seen.add(key);
    toInsert.push({
      brandId,
      text,
      category: input.category?.trim() || 'general',
      tags: [...new Set((input.tags ?? []).map((t) => t.trim()).filter(Boolean))],
    });
  }
  const created = toInsert.length
    ? await ctx.db.insert(questions).values(toInsert).returning()
    : [];
  ctx.logger.info({ brandId, created: created.length, skipped: skipped.length }, 'questions added');
  return { created, skipped };
}

export interface ListQuestionsFilter {
  /** true (default) = active only, false = inactive only, 'all' = both. */
  active?: boolean | 'all' | undefined;
  category?: string | undefined;
}

export async function listQuestions(
  ctx: AppContext,
  brandId: string,
  filter: ListQuestionsFilter = {},
): Promise<Question[]> {
  await requireBrand(ctx, brandId);
  const conditions = [eq(questions.brandId, brandId)];
  const active = filter.active ?? true;
  if (active !== 'all') conditions.push(eq(questions.active, active));
  if (filter.category) conditions.push(eq(questions.category, filter.category));
  return ctx.db
    .select()
    .from(questions)
    .where(and(...conditions))
    .orderBy(asc(questions.createdAt), asc(questions.text));
}

/** Deactivates a question (idempotent). It stays in history and in past scans' metrics. */
export async function deactivateQuestion(
  ctx: AppContext,
  brandId: string,
  questionId: string,
): Promise<Question> {
  const [row] = await ctx.db
    .update(questions)
    .set({
      active: false,
      deactivatedAt: sql`coalesce(${questions.deactivatedAt}, now())`,
    })
    .where(and(eq(questions.id, questionId), eq(questions.brandId, brandId)))
    .returning();
  if (!row) throw new AppError('not_found', `Question ${questionId} not found for this brand`);
  return row;
}
