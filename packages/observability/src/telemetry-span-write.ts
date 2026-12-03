import type { OTelSpan, OTelSpanInput } from '@provon/telemetry-schema';
import { enrichSpanWithModelCost } from '@provon/model-pricing/service';
import { normalizeTelemetrySpan } from './telemetry-normalizer.js';
import type { PreparedSpanWrite } from './trace/store.js';

/**
 * Ingest-side span preparation.
 *
 * Kept separate from `telemetry-normalizer.ts` so read-only consumers that only
 * normalize stored spans do not bundle the model price catalog.
 */
export function prepareTelemetrySpanForWrite(span: OTelSpanInput): PreparedSpanWrite {
  const sourceSpan = normalizeTelemetrySpan(span);
  return prepareNormalizedTelemetrySpanForWrite(sourceSpan);
}

export function prepareNormalizedTelemetrySpanForWrite(sourceSpan: OTelSpan): PreparedSpanWrite {
  return {
    sourceSpan,
    enrichedSpan: enrichSpanWithModelCost(sourceSpan),
  };
}
