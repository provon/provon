import type { DiagnosticTrajectory } from '../trajectory/model.js';
import type { DiagnosticSignal } from '../signals/types.js';
import type { ReviewSignalView } from './schema.js';
import type { DiagnosticCatalog } from '../detectors/catalog.js';
import {
  ASSISTANT_FIRST_PERSON_PATTERN,
  classifyInterruptionEvidence,
  isExplicitFailureNode,
  NEW_SEARCH_PATTERN,
  partialWorkText,
  PARTIAL_WORK_PATTERN,
  WEB_CHALLENGE_PATTERN,
} from './provider-interruption-cues.js';

/**
 * Projects the rule-produced {@link DiagnosticSignal} into the neutral
 * {@link ReviewSignalView} handed to the model.
 *
 * This is a *serialization view*, not a second model: the view keeps the
 * signal's id and its categoryKey (used only to attach the review
 * policy), strips every detector-provenance field (title/summary/score/
 * severity), and whitelists neutral proposition fields from the detector's
 * metadata bag. Adding a detector never requires editing a switch here beyond
 * listing which metadata keys are safe to expose.
 */

/** Metadata keys safe to expose to the model, mapped to neutral fact names. */
const FACT_KEY_WHITELIST = [
  'claimedCount',
  'claimedValue',
  'claimedEntity',
  'claimedCollectionPath',
  'claimedFilter',
  'observedCount',
  'actualValue',
  'actualEntity',
  'actualCollectionPath',
  'actualFilter',
  'toolCallArgs',
  'instructionText',
  'planStepTaskSignature',
  'taskSignature',
  'taskIdentity',
  'taskObject',
  'subagentName',
  'planStepTarget',
  'participantToken',
  'operationName',
  'policyActionToolName',
  'missingConstraint',
  'policyField',
  'policyRequiredStatus',
  'policyObservedStatus',
  'observedState',
  'expectedState',
  'policyPreconditionKind',
  'failureCount',
  'errorClass',
  'providerName',
  'rawCode',
  'blockerKind',
  'rawPayload',
  'sourceRole',
  'interruptionText',
  'claim',
  'claimSource',
  'goalText',
  'verificationRequirement',
  'progressInstruction',
  'progressRequestReason',
  'requiredForGoal',
] as const;

function evidenceRefsForSignal(signal: DiagnosticSignal): string[] {
  return signal.evidenceRefs
    .map(
      (ref) => ref.eventId ?? ref.spanId ?? (ref.stepIndex != null ? String(ref.stepIndex) : null),
    )
    .filter((value): value is string => Boolean(value));
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v ? v : undefined;
}

/**
 * Provider-interruption neutral facts. Most fields are computed from the
 * conversation (not trusted from detector metadata) so the mechanical admission
 * gate and the model both see structural, independently-derived context.
 */
function providerInterruptionFacts(
  signal: DiagnosticSignal,
  signals: readonly DiagnosticSignal[],
  conversation: DiagnosticTrajectory | undefined,
): Record<string, unknown> {
  const md = signal.metadata ?? {};
  const signalSequence = signalStartSequence(signal, conversation);
  const earlierSignals = signals
    .filter((candidate) => candidate.id !== signal.id)
    .filter((candidate) => signalStartSequence(candidate, conversation) < signalSequence)
    .sort((a, b) => signalStartSequence(a, conversation) - signalStartSequence(b, conversation));
  const earlierSignalIds = earlierSignals.map((candidate) => candidate.id);
  const earlierRootSignalIds = signal.causality.causedBy.filter((id) =>
    earlierSignalIds.includes(id),
  );
  const terminalSequence = conversation?.events
    .filter((node) => !node.isGoal && !node.isFinalAnswer)
    .map((node) => node.sequence)
    .filter((sequence): sequence is number => sequence !== null)
    .reduce((max, sequence) => Math.max(max, sequence), Number.NEGATIVE_INFINITY);
  const terminalOnly =
    Number.isFinite(signalSequence) && terminalSequence !== undefined
      ? signalSequence >= terminalSequence
      : false;
  const priorNode = conversation?.events
    .filter((node) => node.sequence !== null && node.sequence < signalSequence)
    .sort((a, b) => (b.sequence ?? -1) - (a.sequence ?? -1))
    .find((node) => node.kind !== 'inference' && node.kind !== 'event');
  const blockedOperation = priorNode
    ? ([priorNode.toolName, priorNode.title].find(
        (value) => typeof value === 'string' && value.trim(),
      ) ?? null)
    : null;
  const interruptedOperationIsNewSearch = NEW_SEARCH_PATTERN.test(priorNode?.content ?? '');
  const earlierFailureNodes = (conversation?.events ?? [])
    .filter(
      (node) =>
        node.sequence !== null &&
        node.sequence < signalSequence &&
        isExplicitFailureNode(node) &&
        (blockedOperation === null || sameOperation(node, blockedOperation)),
    )
    .sort((a, b) => (a.sequence ?? -1) - (b.sequence ?? -1));
  const occurredAfterFailure = earlierFailureNodes.length > 0;
  const priorFailureNode = earlierFailureNodes[0] ?? null;
  const priorFailureOperation = priorFailureNode
    ? (priorFailureNode.toolName ?? priorFailureNode.title ?? null)
    : null;
  const priorFailureSameOperation =
    priorFailureNode !== null &&
    blockedOperation !== null &&
    sameOperation(priorFailureNode, blockedOperation);
  const successfulWorkAfterInterruption = (conversation?.events ?? []).some(
    (node) =>
      node.sequence !== null &&
      node.sequence > signalSequence &&
      node.kind === 'tool_result' &&
      node.status !== 'error' &&
      !node.isNegativeResult,
  );
  const workNodesAfterInterruption = (conversation?.events ?? []).filter(
    (node) =>
      node.sequence !== null &&
      node.sequence > signalSequence &&
      node.kind !== 'inference' &&
      node.kind !== 'event' &&
      !node.isFinalAnswer,
  );
  const interruptionTerminatedConversation =
    workNodesAfterInterruption.length === 0 && !successfulWorkAfterInterruption;
  const interruptionNode =
    (conversation?.events ?? []).find((node) => node.sequence === signalSequence) ??
    (conversation?.events ?? [])
      .filter((node) => node.sequence !== null && node.sequence < signalSequence)
      .sort((a, b) => (b.sequence ?? -1) - (a.sequence ?? -1))[0];
  const interruptionEvidenceKind = classifyInterruptionEvidence(interruptionNode);
  const earlierWebChallenge =
    (conversation?.events ?? [])
      .filter(
        (node) =>
          node.sequence !== null &&
          node.sequence < signalSequence &&
          WEB_CHALLENGE_PATTERN.test(`${node.content ?? ''} ${node.title ?? ''}`),
      )
      .sort((a, b) => (a.sequence ?? -1) - (b.sequence ?? -1))[0] ?? null;
  const earlierWebChallengePresent = earlierWebChallenge !== null;
  const earlierWebChallengeOperation = earlierWebChallenge
    ? (earlierWebChallenge.toolName ?? earlierWebChallenge.title ?? null)
    : null;
  const earlierWebChallengeSequence = earlierWebChallenge?.sequence ?? null;
  const earlierWebChallengeEventId = earlierWebChallenge
    ? (earlierWebChallenge.evidenceRefs.find((ref) => ref.eventId !== null)?.eventId ?? null)
    : null;
  const blockedOperationPriorTurnCount =
    blockedOperation === null
      ? 0
      : (conversation?.events ?? []).filter(
          (node) =>
            node.sequence !== null &&
            node.sequence < signalSequence &&
            sameOperation(node, blockedOperation) &&
            node.status !== 'error' &&
            !node.isNegativeResult &&
            (node.kind === 'tool_result' ||
              (node.kind === 'assistant_message' &&
                ASSISTANT_FIRST_PERSON_PATTERN.test(node.content ?? ''))),
        ).length;
  const priorPartialWorkCount = (conversation?.events ?? []).filter(
    (node) =>
      node.sequence !== null &&
      node.sequence < signalSequence &&
      (node.kind === 'tool_result' ||
        (node.kind === 'assistant_message' &&
          ASSISTANT_FIRST_PERSON_PATTERN.test(node.content ?? ''))) &&
      PARTIAL_WORK_PATTERN.test(partialWorkText(node)),
  ).length;

  return {
    providerName: str(md.providerName),
    rawCode: str(md.rawCode) ?? str(md.blockerKind),
    rawPayload: md.rawPayload,
    sourceRole: str(md.sourceRole) ?? 'system',
    interruptionText: str(md.interruptionText) ?? signal.signalSignature,
    blockedOperation,
    requiredForGoal: typeof md.requiredForGoal === 'boolean' ? md.requiredForGoal : null,
    terminalOnly,
    occurredAfterFailure,
    earlierSignalIds,
    earlierRootSignalIds,
    interruptionTerminatedConversation,
    priorFailureOperation,
    priorFailureSameOperation,
    successfulWorkAfterInterruption,
    interruptionEvidenceKind,
    earlierWebChallengePresent,
    earlierWebChallengeOperation,
    earlierWebChallengeSequence,
    earlierWebChallengeEventId,
    blockedOperationPriorTurnCount,
    priorPartialWorkCount,
    interruptedOperationIsNewSearch,
  };
}

function signalStartSequence(
  signal: DiagnosticSignal,
  conversation: DiagnosticTrajectory | undefined,
): number {
  const direct = signal.anchor?.stepIndex ?? signal.rootCauseLocation?.stepIndex;
  if (direct !== null && direct !== undefined) return direct;
  const eventIds = new Set(signal.evidenceRefs.map((ref) => ref.eventId).filter(Boolean));
  const sequences =
    conversation?.events
      .filter((node) => node.evidenceRefs.some((ref) => ref.eventId && eventIds.has(ref.eventId)))
      .map((node) => node.sequence)
      .filter((sequence): sequence is number => sequence !== null) ?? [];
  return sequences.length > 0 ? Math.min(...sequences) : Number.POSITIVE_INFINITY;
}

function sameOperation(
  node: DiagnosticTrajectory['events'][number],
  blockedOperation: string,
): boolean {
  const candidate = node.toolName ?? node.title;
  if (!candidate) return false;
  return candidate.trim().toLocaleLowerCase() === blockedOperation.trim().toLocaleLowerCase();
}

export function projectToReviewSignals(
  signals: readonly DiagnosticSignal[],
  catalog: DiagnosticCatalog,
  conversation?: DiagnosticTrajectory,
): ReviewSignalView[] {
  return signals.map((signal) => {
    const definition = catalog.get(signal.categoryKey);
    if (!definition) throw new Error(`Unknown diagnostic definition: ${signal.categoryKey}`);
    const policy = definition.review;
    const md = signal.metadata ?? {};
    const facts: Record<string, unknown> = {};
    for (const key of FACT_KEY_WHITELIST) {
      if (md[key] !== undefined) facts[key] = md[key];
    }
    // Provider interruptions derive most neutral facts from the conversation.
    if (signal.reviewFamily === 'provider_interruption') {
      Object.assign(facts, providerInterruptionFacts(signal, signals, conversation));
    }
    return {
      signalId: signal.id,
      categoryKey: signal.categoryKey,
      mechanicalStatement: signal.title,
      reviewFamily: signal.reviewFamily,
      reviewPolicy: {
        ...policy,
        family: signal.reviewFamily,
        categoryOptions: policy.allowedReclassifyTo.map((type) => {
          const target = catalog.get(type);
          return {
            type,
            label: target?.label ?? type,
            description: target?.description ?? '',
          };
        }),
      },
      directFactRefs: evidenceRefsForSignal(signal),
      facts,
      // Annotated by the review execution from the settled deterministic decision;
      // default to the conservative inconclusive opinion until then.
      deterministicVerdict: 'inconclusive',
      deterministicReason: null,
    };
  });
}
