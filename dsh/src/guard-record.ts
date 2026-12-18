import {
  GUARDRAIL_MATCH_EVENT,
  GUARDRAIL_PLUGIN_ID_ATTRIBUTE,
} from '@provon/observability/guardrails/hits';
import type { AttributeValue, OTelSpan, SpanEvent } from '@provon/telemetry-schema';
import { boundReason } from './content.js';

/** One synchronous guard decision, recorded on the tool call it governed. */
export interface GuardDecisionRecord {
  /** Decision settlement time in epoch milliseconds. */
  at: number;
  startedAt: number;
  decision: 'allow' | 'deny' | 'ask' | 'error';
  mode: 'off' | 'audit' | 'enforce' | null;
  matched: boolean;
  wouldBlock: boolean;
  wouldAsk: boolean;
  rule: { pluginId: string; action: string } | null;
  reason: string | null;
  failed: boolean;
  /** Authorization failures are configuration errors; protect always denies them. */
  authorization: boolean;
  /** The evidence envelope exceeded the evaluation limit and could not be inspected. */
  payloadTooLarge: boolean;
  cwd: string;
}

export function guardAttributes(record: GuardDecisionRecord): Record<string, AttributeValue> {
  const attributes: Record<string, AttributeValue> = {
    'provon.guard.decision': record.decision,
    'provon.guard.matched': record.matched,
    'provon.guard.would_block': record.wouldBlock,
    'provon.guard.would_ask': record.wouldAsk,
  };
  if (record.mode) attributes['provon.guard.mode'] = record.mode;
  if (record.rule) {
    attributes['provon.guard.rule'] = record.rule.pluginId;
    attributes['provon.guard.action'] = record.rule.action;
  }
  if (record.reason) attributes['provon.guard.reason'] = boundReason(record.reason);
  if (record.failed) attributes['provon.guard.failed'] = true;
  if (record.payloadTooLarge) attributes['provon.guard.payload_too_large'] = true;
  return attributes;
}

/** A guardrail match event so the trace is counted in guardrail statistics. */
export function guardEvents(record: GuardDecisionRecord): SpanEvent[] {
  if (!record.matched || !record.rule) return [];
  return [
    {
      name: GUARDRAIL_MATCH_EVENT,
      time_ms: record.at,
      attributes: {
        [GUARDRAIL_PLUGIN_ID_ATTRIBUTE]: record.rule.pluginId,
        'provon.guard.action': record.rule.action,
      },
    },
  ];
}

/**
 * Attach a guard decision to the tool span it governs. A denied or gated call
 * makes the span an error even when the runtime still materialized a tool
 * result; a failed evaluation does not, because the tool may have run normally.
 */
export function applyGuardDecision(span: OTelSpan, record: GuardDecisionRecord): void {
  Object.assign(span.attributes, guardAttributes(record));
  span.events.push(...guardEvents(record));
  if (record.decision !== 'deny' && record.decision !== 'ask') return;
  span.status = 'ERROR';
  const current = span.attributes['error.type'];
  if (!current || current === 'tool_result_missing') {
    span.attributes['error.type'] =
      record.decision === 'ask' ? 'provon_guard_asked' : 'provon_guard_denied';
  }
}
