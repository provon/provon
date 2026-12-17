import type { AttributeValue, OTelSpan, SpanEvent } from '@provon/telemetry-schema';
import { GUARDRAIL_MATCH_EVENT } from './hits.js';

/**
 * Structured guardrail match facts projected from `provon.guard.match` span
 * events. Unlike {@link guardrailHitsFromSpans} (rule counts only), these keep
 * the decision action and evidence location so a recording policy can promote
 * specific rules to Findings with traceable evidence. The projection is
 * source-agnostic: gateway, agent-hook, SDK and DSH traces all emit the same
 * event vocabulary.
 */
export interface GuardrailMatchFact {
  traceId: string;
  spanId: string | null;
  spanStartMs: number;
  eventTimeMs: number;
  pluginId: string;
  action: string;
  direction: string | null;
  category: string | null;
  locationPath: string | null;
  locationStart: number | null;
  locationEnd: number | null;
  attributes: Record<string, AttributeValue>;
}

const PLUGIN_ID = 'provon.guard.plugin.id';
const ACTION = 'provon.guard.action';
const DIRECTION = 'provon.guard.direction';
const CATEGORY = 'provon.guard.category';
const LOCATION_PATH = 'provon.guard.location.path';
const LOCATION_START = 'provon.guard.location.start';
const LOCATION_END = 'provon.guard.location.end';

function asString(value: AttributeValue | undefined): string | null {
  if (typeof value === 'string' && value.length > 0) return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return null;
}

function asNumber(value: AttributeValue | undefined): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function eventTimeMs(event: SpanEvent): number {
  const time = event.time_ms;
  return typeof time === 'number' && Number.isFinite(time) ? time : 0;
}

/** Extracts every structured guardrail match fact from a set of spans. */
export function guardrailMatchFactsFromSpans(
  spans: readonly Pick<OTelSpan, 'trace_id' | 'span_id' | 'start_ms' | 'events'>[],
): GuardrailMatchFact[] {
  const facts: GuardrailMatchFact[] = [];
  for (const span of spans) {
    for (const event of span.events ?? []) {
      if (event.name !== GUARDRAIL_MATCH_EVENT) continue;
      const attributes = event.attributes ?? {};
      const pluginId = asString(attributes[PLUGIN_ID]);
      const action = asString(attributes[ACTION]);
      // Only well-formed policy matches with a rule id and action are facts.
      if (!pluginId || !action) continue;
      facts.push({
        traceId: span.trace_id,
        spanId: span.span_id ?? null,
        spanStartMs:
          typeof span.start_ms === 'number' && Number.isFinite(span.start_ms) ? span.start_ms : 0,
        eventTimeMs: eventTimeMs(event),
        pluginId,
        action,
        direction: asString(attributes[DIRECTION]),
        category: asString(attributes[CATEGORY]),
        locationPath: asString(attributes[LOCATION_PATH]),
        locationStart: asNumber(attributes[LOCATION_START]),
        locationEnd: asNumber(attributes[LOCATION_END]),
        attributes,
      });
    }
  }
  return facts;
}
