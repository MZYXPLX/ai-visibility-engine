/**
 * Every operation the engine offers. REST registers all of them (src/api/routes/v1.ts); MCP
 * registers those with `mcp: true` (src/mcp/server.ts). Add a new operation file here.
 */
import { addCompetitorsOp } from './add-competitors.js';
import { addQuestionsOp } from './add-questions.js';
import { createBrandOp } from './create-brand.js';
import { deactivateQuestionOp } from './deactivate-question.js';
import { estimateScanCostOp } from './estimate-scan-cost.js';
import { getBrandOp } from './get-brand.js';
import { getCitedSourcesOp } from './get-cited-sources.js';
import { getMetricsOp } from './get-metrics.js';
import { getScanStatusOp } from './get-scan-status.js';
import { listBrandsOp } from './list-brands.js';
import { listEnginesOp } from './list-engines.js';
import { listQuestionsOp } from './list-questions.js';
import { runScanOp } from './run-scan.js';
import type { Operation } from './types.js';

export const OPERATIONS: readonly Operation[] = [
  listEnginesOp,
  listBrandsOp,
  createBrandOp,
  getBrandOp,
  addCompetitorsOp,
  addQuestionsOp,
  listQuestionsOp,
  deactivateQuestionOp,
  estimateScanCostOp,
  runScanOp,
  getScanStatusOp,
  getMetricsOp,
  getCitedSourcesOp,
];

export {
  addCompetitorsOp,
  addQuestionsOp,
  createBrandOp,
  deactivateQuestionOp,
  estimateScanCostOp,
  getBrandOp,
  getCitedSourcesOp,
  getMetricsOp,
  getScanStatusOp,
  listBrandsOp,
  listEnginesOp,
  listQuestionsOp,
  runScanOp,
};
export type { Operation, OperationMeta } from './types.js';
