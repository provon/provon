import { signatureToken, spanIdForEvent, truncate } from '../../trajectory/projection.js';
import type { DiagnosticTrajectoryEvent } from '../../trajectory/model.js';
import type { Observation, DiagnosticDetector, DetectorContext } from '../index.js';
import { buildObservation } from '../index.js';
import { eventRef, nodeEvidenceText } from '../signal-builder.js';
import { assessRecovery } from '../../trajectory/recovery.js';
import type { LexiconTableKey } from '../../lexicon/types.js';
import type { RuntimeErrorClassName } from '../settings.js';

/**
 * Mechanical state detector (detection-layer replacement for `runtime-error.ts`).
 *
 * A runtime interruption is CLOSED from a *structurally* failed execution state:
 * an event whose span `status === 'error'` or whose kind is `error` (excluding
 * pure user/assistant chat messages), plus the explicit harness budget marker
 * ("Max time/rounds ... reached"), which is deterministic even when the carrying
 * event's status is unknown or it arrives as a chat message.
 *
 * The closed fact is then routed by the objective publication gates:
 *  - `requirePreciseEvidence`   — the observation anchors a concrete event;
 *  - `requireTerminalImpact`     — an early transient error that did not reach the
 *      terminal state (e.g. a mid-run UserWarning on a long successful run) is
 *      withheld as `no_terminal_impact`; only an error whose evidence is the
 *      terminal tail event (or a failed / no-terminal-answer run) publishes;
 *  - `suppressIfRecovered`       — an error demonstrably recovered later (same-tool
 *      retry / verification / alternative path) is withheld. The rule marks that
 *      fact via {@link Observation.recovered} instead of silently dropping it.
 *
 * Which error *classes* are operational faults is resolved against the injected
 * lexicon tables (never free prose success regex): guardrails, business rejections
 * and legitimate empty results belong elsewhere and are filtered out. The old
 * score / confidence / remediationHint are gone (review-stage).
 */

const BASE_EMITTED_CLASSES: ReadonlySet<RuntimeErrorClassName> = new Set([
  'exception',
  'timeout',
  'process_failure',
  'network_failure',
  'provider_failure',
  'resource_exhausted',
]);

const LEXICAL_CLASSIFICATION: ReadonlyArray<{
  readonly className: RuntimeErrorClassName;
  readonly table: LexiconTableKey;
}> = [
  { className: 'guardrail', table: 'apiGuardrail' },
  { className: 'resource_exhausted', table: 'runtimeResourceExhausted' },
  { className: 'timeout', table: 'runtimeTimeout' },
  { className: 'process_failure', table: 'runtimeProcessFailure' },
  { className: 'network_failure', table: 'runtimeNetworkFailure' },
  { className: 'provider_failure', table: 'runtimeProviderFailure' },
  { className: 'exception', table: 'runtimeException' },
  { className: 'business_rejection', table: 'runtimeBusinessRejection' },
  { className: 'legal_empty_result', table: 'runtimeLegalEmptyResult' },
];

interface ErrorEntry {
  node: DiagnosticTrajectoryEvent;
  cls: RuntimeErrorClassName;
  recovered: boolean;
}

interface ErrorGroup {
  toolName: string;
  entries: ErrorEntry[];
}

export const runtimeErrorDetector: DiagnosticDetector = {
  key: 'runtime-error',
  findingType: 'runtime-interruption',
  stage: 'runtime',

  evaluate(ctx: DetectorContext): Observation[] {
    const conversation = ctx.trajectory;
    const settings = ctx.env.settings.runtimeError;
    const emittedClasses = emittedClassesFor(settings);

    const groups = new Map<string, ErrorGroup>();
    for (const node of conversation.events) {
      const text = nodeEvidenceText(node);
      const limitReached = ctx.env.lexicon.matches('runtimeLimitReached', text);
      if (!limitReached && !isExecutionErrorNode(node)) continue;

      const cls = limitReached
        ? ('resource_exhausted' as RuntimeErrorClassName)
        : classifyRuntimeError(ctx, node, text);
      if (!emittedClasses.has(cls)) continue;

      const recovered = assessRecovery(node, {
        trajectory: conversation,
        lexicon: ctx.env.lexicon,
      }).recovered;

      const toolName = node.toolName ?? 'step';
      const groupKey = `${cls}:${toolName}`;
      const group = groups.get(groupKey) ?? { toolName, entries: [] };
      group.entries.push({ node, cls, recovered });
      groups.set(groupKey, group);
    }

    const observations: Observation[] = [];
    for (const group of groups.values()) {
      // Recovered sub-errors do not keep a group silent: when every error in the
      // group was later recovered the whole group is marked recovered and the
      // recovered gate withholds it; otherwise the group publishes from its
      // unrecovered members (a recovered sibling just drops out of the evidence).
      const unrecovered = group.entries.filter((entry) => !entry.recovered);
      const allRecovered = unrecovered.length === 0;
      const pool = allRecovered ? group.entries : unrecovered;

      const primary = [...pool].sort(byConcreteness)[0]!;
      const isResourceExhausted = primary.cls === 'resource_exhausted';
      const toolName = group.toolName;

      observations.push(
        buildObservation(conversation, {
          detectorKey: runtimeErrorDetector.key,
          categoryKey: runtimeErrorDetector.findingType,
          stage: runtimeErrorDetector.stage,
          signature: signatureToken(`${primary.cls}:${toolName}`),
          severity: pool.length >= settings.criticalCountThreshold ? 'critical' : 'high',
          title: isResourceExhausted
            ? 'Agent stopped after exhausting its step/round budget'
            : `Runtime error in ${toolName}`,
          summary: isResourceExhausted
            ? `The run was cut off by a step/round/iteration budget, starting at step ${
                primary.node.sequence ?? '?'
              }: "${truncate(primary.node.title, 120)}"`
            : `${pool.length} unrecovered error step(s) detected, starting at step ${
                primary.node.sequence ?? '?'
              }: "${truncate(primary.node.title, 120)}"`,
          basis: isResourceExhausted
            ? `Budget exhaustion at ${spanIdForEvent(primary.node) ?? 'unknown'}: ${truncate(
                primary.node.content ?? primary.node.title,
                200,
              )}`
            : `Error at ${spanIdForEvent(primary.node) ?? 'unknown'}: ${truncate(
                primary.node.content ?? primary.node.title,
                200,
              )}`,
          evidenceRefs: pool.map((entry) => eventRef(conversation, entry.node)),
          anchorNode: primary.node,
          recovered: allRecovered,
          metadata: {
            runtimeErrorCount: pool.length,
            primarySequence: primary.node.sequence,
            errorClass: primary.cls,
          },
        }),
      );
    }
    return observations;
  },
};

/** Prefer the most concrete failure as primary (an unclassified bucket ranks lowest). */
function byConcreteness(a: ErrorEntry, b: ErrorEntry): number {
  const rank = (entry: ErrorEntry) => (entry.cls === 'unclassified' ? 0 : 1);
  return rank(b) - rank(a);
}

function emittedClassesFor(settings: {
  emitUnclassified: boolean;
  emitBusinessRejection: boolean;
}): ReadonlySet<RuntimeErrorClassName> {
  const set = new Set(BASE_EMITTED_CLASSES);
  if (settings.emitUnclassified) set.add('unclassified');
  if (settings.emitBusinessRejection) {
    set.add('business_rejection');
    set.add('legal_empty_result');
  }
  return set;
}

function classifyRuntimeError(
  ctx: DetectorContext,
  node: DiagnosticTrajectoryEvent,
  text: string,
): RuntimeErrorClassName {
  const matched = LEXICAL_CLASSIFICATION.filter(({ table }) =>
    ctx.env.lexicon.matches(table, text),
  ).map(({ className }) => className);
  if (matched.length === 0) return 'unclassified';
  if (matched.length === 1) return matched[0]!;

  const priority = ctx.env.settings.runtimeError.classificationPriority;
  const rankOf = (className: RuntimeErrorClass) => {
    const index = priority.indexOf(className);
    return index === -1 ? priority.length + LEXICAL_CLASSIFICATION.length : index;
  };
  return [...matched].sort((a, b) => rankOf(a) - rankOf(b))[0]!;
}

type RuntimeErrorClass = RuntimeErrorClassName;

/**
 * A runtime error is an error-status execution event. Its structural kind stays
 * intact (tool_result, inference, invoke_agent, span, and so on) so other family
 * rules can reason about the same failed operation. User and assistant chat
 * messages that merely report failure are narrative responses, not crashes —
 * except the explicit budget marker, handled by the caller before this check.
 */
function isExecutionErrorNode(node: DiagnosticTrajectoryEvent): boolean {
  if (node.status !== 'error' && node.kind !== 'error') return false;
  return node.kind !== 'user_message' && node.kind !== 'assistant_message';
}
