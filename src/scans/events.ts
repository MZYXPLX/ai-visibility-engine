/**
 * In-process scan events. Today nothing outside tests listens; this is the seam for webhooks
 * (docs/extending.md, "Webhooks"): subscribe to `scan.finished` and POST the payload.
 */
import { EventEmitter } from 'node:events';
import type { Scan } from '../db/schema.js';

export interface ScanFinishedEvent {
  scanId: string;
  brandId: string;
  seq: number;
  /** 'cost_cap' when the scan stopped because spend reached MAX_SCAN_COST_USD. */
  stopReason: 'cost_cap' | null;
  status: Extract<Scan['status'], 'completed' | 'partial' | 'failed'>;
  actualCostUsd: number;
}

interface ScanEventMap {
  'scan.finished': [ScanFinishedEvent];
}

export class ScanEvents extends EventEmitter<ScanEventMap> {}
