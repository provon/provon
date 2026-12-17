import { hashPersistedFindingId } from '@provon/diagnostics/identities';
import {
  FINDING_CLUSTER_FINGERPRINT_VERSION,
  type FindingSeverity,
} from '@provon/diagnostics/types';
import type { FindingCommandStore } from '@provon/diagnostics/findings/store';
import { ENFORCEMENT_OWNER } from '@provon/guardrails/rule-projection';
import type { RuleStore } from '@provon/rules';
import type { OTelSpan } from '@provon/telemetry-schema';
import {
  guardrailMatchFactsFromSpans,
  type GuardrailMatchFact,
} from '@provon/observability/guardrails/match-facts';
import type {
  EvidenceLocation,
  EvidenceReference,
  EvidenceWindow,
} from '@provon/observability/evidence/reference';

/**
 * Server-side projection of structured guardrail decisions into deterministic
 * Findings for rules configured with `recordDestination: 'finding'`.
 *
 * It is deliberately surface-agnostic: every entry point (gateway, agent hooks,
 * SDK/DSH uploads) reports the same `provon.guard.match` span events, so the
 * policy is enforced once after trace materialization rather than per
 * integration. The decision is an already-executed closed enforcement fact,
 * so Findings are admitted `deterministic` without the model review gate that
 * governs diagnostic candidates.
 */

export interface GuardrailMatchSpanReader {
  listTraceSpans(projectId: string, traceId: string): Promise<readonly OTelSpan[]>;
}

export interface GuardrailFindingRecorderDependencies {
  ruleStore: RuleStore;
  findingStore: FindingCommandStore;
  spanReader: GuardrailMatchSpanReader;
  now?: () => number;
}

export interface GuardrailFindingRecordResult {
  tracesScanned: number;
  factsMatched: number;
  findingsRecorded: number;
}

export interface FindingRulePolicy {
  ruleId: string;
  label: string;
}

/**
 * Load the guardrail rules that own Findings for this project: enabled rules
 * explicitly configured with `recordDestination: 'finding'`. The diagnostic
 * pipeline uses the same set so it never double-reports a trace the guardrail
 * dimension owns.
 */
export async function loadGuardrailFindingPolicies(
  ruleStore: RuleStore,
  projectId: string,
): Promise<Map<string, FindingRulePolicy>> {
  const stored = await ruleStore.listRules(projectId, { owner: ENFORCEMENT_OWNER });
  const policies = new Map<string, FindingRulePolicy>();
  for (const entry of stored) {
    const rule = entry.rule;
    if (!rule.enabled || rule.recordDestination !== 'finding') continue;
    const ruleId = rule.key ?? rule.id;
    policies.set(ruleId, { ruleId, label: guardrailRuleLabel(ruleId) });
  }
  return policies;
}

/**
 * Trace ids that contain at least one structured match from a finding-owned
 * guardrail rule. These traces are owned by the guardrail recording dimension;
 * the diagnostic safety detector must not emit a second Finding for them.
 */
export async function collectGuardrailOwnedTraceIds(input: {
  ruleStore: RuleStore;
  spanReader: GuardrailMatchSpanReader;
  projectId: string;
  traceIds: readonly string[];
}): Promise<Set<string>> {
  const ids = [...new Set(input.traceIds.filter((id) => typeof id === 'string' && id.length > 0))];
  if (ids.length === 0) return new Set();
  const policies = await loadGuardrailFindingPolicies(input.ruleStore, input.projectId);
  if (policies.size === 0) return new Set();
  const owned = new Set<string>();
  for (const traceId of ids) {
    const spans = await input.spanReader.listTraceSpans(input.projectId, traceId);
    const facts = guardrailMatchFactsFromSpans(spans);
    if (facts.some((fact) => policies.has(fact.pluginId))) owned.add(traceId);
  }
  return owned;
}

const ACTION_SEVERITY: Record<string, FindingSeverity> = {
  block: 'high',
  ask: 'medium',
  transform: 'medium',
  audit: 'low',
};

const ACTION_SCORE: Record<string, number> = {
  block: 0.9,
  ask: 0.75,
  transform: 0.6,
  audit: 0.4,
};

const ACTION_LABEL: Record<string, string> = {
  block: 'blocked',
  ask: 'asked for approval on',
  transform: 'redacted',
  audit: 'logged a match on',
};

export class GuardrailFindingRecorder {
  constructor(private readonly deps: GuardrailFindingRecorderDependencies) {}

  /**
   * Promotes finding-destination guardrail matches for the given traces. Safe
   * to re-run after materialization: findings cluster by stable fingerprint
   * and occurrences dedupe.
   */
  async recordTraces(
    projectId: string,
    traceIds: readonly string[],
  ): Promise<GuardrailFindingRecordResult> {
    const ids = [...new Set(traceIds.filter((id) => typeof id === 'string' && id.length > 0))];
    if (ids.length === 0) return { tracesScanned: 0, factsMatched: 0, findingsRecorded: 0 };

    const policies = await loadGuardrailFindingPolicies(this.deps.ruleStore, projectId);
    if (policies.size === 0)
      return { tracesScanned: ids.length, factsMatched: 0, findingsRecorded: 0 };

    let factsMatched = 0;
    let findingsRecorded = 0;
    for (const traceId of ids) {
      const spans = await this.deps.spanReader.listTraceSpans(projectId, traceId);
      const facts = guardrailMatchFactsFromSpans(spans).filter((fact) =>
        policies.has(fact.pluginId),
      );
      if (facts.length === 0) continue;
      factsMatched += facts.length;
      const conversationId = spans.find((span) => span.conversation_id)?.conversation_id ?? null;
      const recorded = await this.recordTraceFacts(projectId, conversationId, facts);
      findingsRecorded += recorded;
    }

    return { tracesScanned: ids.length, factsMatched, findingsRecorded };
  }

  private async recordTraceFacts(
    projectId: string,
    conversationId: string | null,
    facts: readonly GuardrailMatchFact[],
  ): Promise<number> {
    const recordedAt = this.deps.now?.() ?? Date.now();
    // One deterministic revision per trace: reprocessing the same trace rewrites
    // the same analysis batch rather than creating a new one.
    const analysisRevision = `guardrail-recording-v1:${facts[0]?.traceId ?? 'trace'}`;
    const findings = facts.map((fact) => {
      const policy = this.policyFor(fact.pluginId);
      const fingerprint = clusterFingerprint(fact);
      // Stable across redeliveries so occurrence dedup collapses reprocessing
      // of the same event; never fall back to wall-clock for the detection time.
      const detectedAt = fact.eventTimeMs || fact.spanStartMs || 0;
      const severity = ACTION_SEVERITY[fact.action] ?? 'medium';
      const score = ACTION_SCORE[fact.action] ?? 0.5;
      const location = evidenceLocation(fact, conversationId);
      const evidenceRefs: EvidenceReference[] = [
        {
          kind: 'trace',
          ref: fact.traceId,
          title: policy.label,
          summary: null,
          url: null,
          location,
          metadata: { source: 'guardrail-rule', ruleId: fact.pluginId, action: fact.action },
        },
      ];
      const evidenceWindow: EvidenceWindow = { startMs: detectedAt, endMs: detectedAt };
      return {
        observationFingerprint: observationFingerprint(fact),
        finding: {
          id: hashPersistedFindingId({ projectId, clusterFingerprint: fingerprint }),
          clusterFingerprint: fingerprint,
          fingerprintVersion: FINDING_CLUSTER_FINGERPRINT_VERSION,
          conversationId,
          traceId: fact.traceId,
          severity,
          score,
          confidence: 1,
          title: `${policy.label} ${ACTION_LABEL[fact.action] ?? 'enforced a decision on'} a request`,
          summary: summarize(fact, policy.label),
          rootCauseSummary: null,
          suggestedFix: null,
          diagnosticAnchor: location,
          evidenceRefs,
          evidenceWindow,
          metadata: {
            source: 'guardrail-rule',
            ruleId: fact.pluginId,
            ruleLabel: policy.label,
            action: fact.action,
            direction: fact.direction,
            category: fact.category,
          },
          categoryKey: 'safety-policy-block',
          admissionSource: 'deterministic' as const,
          analysisRevision,
          evidenceSnapshotRevision: null,
          evidenceThroughMs: detectedAt,
          detectedAt,
          recordedAt,
        },
      };
    });

    const recorded = await this.deps.findingStore.recordFindingAnalysis(projectId, {
      // The batch key only scopes causal-relation replacement (none here);
      // each Finding keeps the real nullable conversation id.
      conversationId: conversationId ?? facts[0]?.traceId ?? 'unassigned',
      analysisRevision,
      findings,
      causalRelations: [],
    });
    return recorded.length;
  }

  private policyFor(ruleId: string): FindingRulePolicy {
    return { ruleId, label: guardrailRuleLabel(ruleId) };
  }
}

/** Human-readable label derived from the stable plugin id, e.g. pii -> Pii. */
function guardrailRuleLabel(ruleId: string): string {
  const tail = ruleId.startsWith('provon.guard.') ? ruleId.slice('provon.guard.'.length) : ruleId;
  return tail
    .split(/[._-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function clusterFingerprint(fact: GuardrailMatchFact): string {
  // Stable across repeated occurrences of the same rule/action/category so the
  // Finding clusters; trace/span/location are intentionally excluded.
  return [
    'guardrail-enforcement',
    fact.pluginId,
    fact.action,
    fact.category ?? 'any-category',
    fact.direction ?? 'any-direction',
  ].join(':');
}

function observationFingerprint(fact: GuardrailMatchFact): string {
  return [
    'guardrail-observation',
    fact.traceId,
    fact.spanId ?? 'no-span',
    String(fact.eventTimeMs),
    fact.pluginId,
    fact.action,
    fact.locationPath ?? 'no-path',
    String(fact.locationStart ?? -1),
  ].join(':');
}

function evidenceLocation(
  fact: GuardrailMatchFact,
  conversationId: string | null,
): EvidenceLocation {
  return {
    conversationId,
    eventId: null,
    traceId: fact.traceId,
    spanId: fact.spanId,
    stepIndex: null,
    ...(fact.locationPath ? { blockPath: fact.locationPath } : {}),
    source: 'span',
    quotes: [],
  };
}

function summarize(fact: GuardrailMatchFact, label: string): string {
  const outcome = ACTION_LABEL[fact.action] ?? fact.action;
  const scope = fact.category ? ` (${fact.category})` : '';
  const location = fact.locationPath ? ` at ${fact.locationPath}` : '';
  return `Guardrail "${label}" ${outcome}${scope}${location}.`;
}
