import { z } from 'zod';
import { judgeVerdictSchema, type JudgeProvider, type JudgeVerdict } from './types.js';

/** The judge call or its output could not be used; extraction falls back to deterministic. */
export class JudgeError extends Error {
  constructor(
    public readonly provider: JudgeProvider,
    message: string,
  ) {
    super(`${provider} judge: ${message}`);
    this.name = 'JudgeError';
  }
}

/** Parses and validates the model's JSON text. Throws JudgeError when it is not a valid verdict. */
export function parseVerdict(provider: JudgeProvider, text: string): JudgeVerdict {
  let json: unknown;
  try {
    json = JSON.parse(text.trim());
  } catch {
    throw new JudgeError(provider, 'output is not JSON');
  }
  const result = judgeVerdictSchema.safeParse(json);
  if (!result.success) {
    throw new JudgeError(
      provider,
      `output does not match the schema: ${z.prettifyError(result.error)}`,
    );
  }
  return result.data;
}
