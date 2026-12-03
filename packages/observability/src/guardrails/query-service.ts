import type { TraceRangeBounds } from '../trace-summary/read-model.js';

export interface GuardrailStatsOptions {
  range: TraceRangeBounds;
  pluginIds: readonly string[];
}

export interface GuardrailStats {
  range: TraceRangeBounds;
  rules: { pluginId: string; hitCount: number; traceCount: number }[];
}

export interface GuardrailQueryService {
  getGuardrailStats(projectId: string, opts: GuardrailStatsOptions): Promise<GuardrailStats>;
}
