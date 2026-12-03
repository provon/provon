import type { OTelSpan, SpanEvent } from '@provon/telemetry-schema';

export const GUARDRAIL_MATCH_EVENT = 'provon.guard.match';
export const GUARDRAIL_PLUGIN_ID_ATTRIBUTE = 'provon.guard.plugin.id';
export type GuardrailHits = Record<string, number>;

/** Count actual match events; evidence counts and actions have different meanings. */
export function guardrailHitsFromEvents(events: readonly SpanEvent[]): GuardrailHits {
  const hits: GuardrailHits = {};
  for (const event of events) {
    if (event.name !== GUARDRAIL_MATCH_EVENT) continue;
    const pluginId = event.attributes[GUARDRAIL_PLUGIN_ID_ATTRIBUTE];
    if (typeof pluginId !== 'string' || !isGuardrailPluginId(pluginId)) continue;
    hits[pluginId] = (hits[pluginId] ?? 0) + 1;
  }
  return hits;
}

export function guardrailHitsFromSpans(spans: readonly Pick<OTelSpan, 'events'>[]): GuardrailHits {
  return mergeGuardrailHits(spans.map((span) => guardrailHitsFromEvents(span.events)));
}

/** Namespaced ids, including unknown historical rules, are valid query values. */
export function isGuardrailPluginId(value: string): boolean {
  return /^provon\.guard\.[a-z0-9][a-z0-9-]{0,127}$/.test(value);
}

export function readGuardrailHits(value: unknown): GuardrailHits {
  const parsed: unknown = typeof value === 'string' ? JSON.parse(value) : value;
  if (parsed == null) return {};
  if (typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid guardrail hit projection');
  }
  const hits: GuardrailHits = {};
  for (const [pluginId, count] of Object.entries(parsed)) {
    if (
      !isGuardrailPluginId(pluginId) ||
      typeof count !== 'number' ||
      !Number.isSafeInteger(count) ||
      count <= 0
    ) {
      throw new Error('Invalid guardrail hit projection entry');
    }
    hits[pluginId] = count;
  }
  return hits;
}

export function mergeGuardrailHits(value: unknown): GuardrailHits {
  if (!Array.isArray(value)) return readGuardrailHits(value);
  const hits: GuardrailHits = {};
  for (const entry of value) {
    for (const [pluginId, count] of Object.entries(readGuardrailHits(entry))) {
      const total = (hits[pluginId] ?? 0) + count;
      if (!Number.isSafeInteger(total))
        throw new Error('Guardrail hit count exceeds safe integer range');
      hits[pluginId] = total;
    }
  }
  return hits;
}
