import { truncate } from '../../trajectory/projection.js';
import { assessRecovery } from '../../trajectory/recovery.js';
import type { RecoveryContext } from '../../trajectory/recovery.js';
import { isRuntimeOriginatedEvent } from '../../trajectory/runtime-boundary.js';
import type { CompiledLexicon } from '../../lexicon/types.js';
import type { DiagnosticTrajectoryEvent, DiagnosticEvidenceRef } from '../../trajectory/model.js';
import {
  buildObservation,
  type Observation,
  type DiagnosticDetector,
  type DetectorContext,
} from '../index.js';

/**
 * Mechanical detector (detection-layer replacement for `provider-policy-block.ts`).
 *
 * A provider/API safety-policy rejection or a web anti-bot challenge that
 * STRUCTURALLY FAILED a node (error status / runtime error event) closes as a
 * `safety-policy-block` observation. Two objective anchors make the closure
 * mechanical rather than lexical:
 *
 *  - the carrying node itself failed (`status === 'error'` / `kind === 'error'`),
 *    or the provider reported an explicit `content_filter` / access-denied gate;
 *  - the refusal wording is recognized ONLY through the injectable
 *    `ctx.env.lexicon` guardrail tables — never a detector-local regex.
 *
 * What deliberately does NOT close here (degraded to neutral cues by
 * `guardrail-wording.ts`): guardrail wording inside a *successful* tool
 * result (a fetched article about jailbreaks looks identical to an interstitial),
 * chat/retrieval narration, and a stderr traceback that crashed an internal
 * orchestrator model-generation span rather than a user-facing step.
 *
 * Recovery is assessed with `assessRecovery` and carried as the `recovered`
 * attribute; the publication gate suppresses recovered observations per the
 * category policy (`suppressIfRecovered`).
 */
export type GuardrailType = 'api_policy' | 'web_challenge';

/** How strongly the node supports the guardrail reading. */
export type GuardrailEvidence = 'blocked' | 'mentioned' | 'narrative';

export interface GuardrailHit {
  node: DiagnosticTrajectoryEvent;
  type: GuardrailType;
  evidence: GuardrailEvidence;
  /** Unambiguous provider `content_filter` error; always a deterministic block. */
  explicit: boolean;
  /** Structured recovery assessment over the whole conversation. */
  recovered: boolean;
  /**
   * Runtime-traceback attribution grade. Only meaningful when `evidence` is
   * `blocked`: `internal_review` means the crash belongs to an internal
   * orchestration call and must not close a user-facing finding.
   */
  runtimeGrade: 'blocked' | 'internal_review';
}

/** Match guardrail cues against node output only, or against title/toolName too. */
function cueText(node: DiagnosticTrajectoryEvent, matchOutputOnly: boolean): string {
  if (matchOutputOnly) return node.content ?? '';
  return [node.title, node.toolName, node.content].filter(Boolean).join('\n');
}

/** A node that failed: the request did not go through. */
function isBlockedNode(node: DiagnosticTrajectoryEvent): boolean {
  return node.status === 'error' || node.kind === 'error';
}

/**
 * Grade the evidence behind a lexical match. `requireErrorStatus: false` treats
 * every match as a blocker, preserving the escape hatch for deployments whose
 * adapters cannot report status faithfully.
 */
function gradeEvidence(
  node: DiagnosticTrajectoryEvent,
  settings: { requireErrorStatus: boolean; reviewSuccessfulToolResults: boolean },
): GuardrailEvidence {
  if (!settings.requireErrorStatus) return 'blocked';
  if (isBlockedNode(node)) return 'blocked';
  if (node.kind === 'tool_result') {
    return settings.reviewSuccessfulToolResults ? 'mentioned' : 'blocked';
  }
  return 'narrative';
}

function classifyGuardrailText(lexicon: CompiledLexicon, text: string): GuardrailType | null {
  if (!text) return null;
  // Strong, unambiguous signals take priority over the broader guardrail tables.
  if (lexicon.matches('apiContentFilter', text) || lexicon.matches('apiGuardrail', text)) {
    return 'api_policy';
  }
  if (lexicon.matches('webAccessBlocked', text) || lexicon.matches('webChallenge', text)) {
    return 'web_challenge';
  }
  return null;
}

/**
 * Resolve the operation span a runtime traceback event crashed on.
 *
 * A stderr traceback is recorded as a point-in-time event attached to its span.
 * The owning operation is found two ways: by the synthetic event id dropping a
 * trailing runtime/log suffix (`orchestrator_reasoning_113_runtime` ->
 * `orchestrator_reasoning_113`), or by sharing the parent span id. The result
 * is chosen structurally (span kind), never by matching a participant name.
 */
function resolveOperationSpan(
  runtimeNode: DiagnosticTrajectoryEvent,
  events: readonly DiagnosticTrajectoryEvent[],
): DiagnosticTrajectoryEvent | null {
  const runtimeEventId = runtimeNode.evidenceRefs.find((ref) => ref.eventId)?.eventId ?? null;
  const runtimeEvent = runtimeEventId
    ? (events.find((event) => event.eventId === runtimeEventId) ?? null)
    : null;
  const runtimeSpanId = runtimeEvent?.spanId ?? null;

  const strippedId = runtimeEventId?.replace(/(?:_runtime|[:.]runtime)$/i, '') ?? null;

  const candidates: DiagnosticTrajectoryEvent[] = [];
  for (const event of events) {
    if (event === runtimeEvent) continue;
    if (event.kind === 'user_message' || event.kind === 'assistant_message') continue;
    if (strippedId && event.eventId === strippedId) {
      candidates.push(event);
      continue;
    }
    if (runtimeSpanId && event.spanId && event.spanId === runtimeSpanId) {
      candidates.push(event);
    }
  }
  // A span carrying a concrete span type is the operation; an untyped span is
  // less trustworthy. Prefer the typed one.
  return candidates.find((event) => event.spanType) ?? candidates[0] ?? null;
}

/**
 * A bare model-generation span with no tool and no named sub-agent/workflow:
 * the orchestrator generating its own reasoning or ledger text. A content-filter
 * rejection here is an internal orchestration detail, not a user-facing blocker.
 */
function isInternalGenerationSpan(event: DiagnosticTrajectoryEvent): boolean {
  if (event.spanType !== 'inference') return false;
  if (event.toolName) return false;
  if (event.participantRole === 'agent' || event.participantRole === 'workflow') return false;
  return true;
}

/**
 * Whether the subagent's last *visible* turn before the crash was an empty
 * acknowledgement rather than task work. A runtime content-filter crash that
 * immediately follows "Nothing to summarize." / an empty assistant message is a
 * post-task internal publish call dying after the subagent had already finished
 * its visible output - it did not block a user-facing step.
 */
function followsEmptyAcknowledgement(
  runtimeNode: DiagnosticTrajectoryEvent,
  events: readonly DiagnosticTrajectoryEvent[],
  lexicon: CompiledLexicon,
): boolean {
  const runtimeSeq = runtimeNode.sequence;
  if (runtimeSeq === null || runtimeSeq === undefined) return false;
  const sameRef = runtimeNode.evidenceRefs.find((ref) => ref.eventId)?.eventId ?? null;
  // Nearest preceding output_message from any participant.
  let prev: DiagnosticTrajectoryEvent | null = null;
  for (const event of events) {
    if (event.kind !== 'assistant_message') continue;
    const seq = event.sequence;
    if (seq === null || seq === undefined || seq >= runtimeSeq) continue;
    if (event.eventId && event.eventId === sameRef) continue;
    if (prev === null || seq > (prev.sequence ?? -1)) prev = event;
  }
  // No preceding visible turn at all means the crash cut off the task early -
  // that IS a user-facing blocker, not a post-task death spiral. Do not downgrade.
  if (prev === null) return false;
  const text = (prev.content ?? '').trim();
  // A short acknowledgement with no concrete reference and no task-action
  // narration is an empty turn: the subagent had nothing to report, so the crash
  // post-dates the visible work finishing. Action-narration vocabulary comes
  // from the deployable `taskActionNarration` lexicon table.
  if (
    text.length <= 48 &&
    !/https?:\/\//i.test(text) &&
    !lexicon.matches('taskActionNarration', text)
  ) {
    return true;
  }
  return false;
}

/**
 * Decide whether a runtime-traceback blocker may close. Returns
 * `internal_review` when the rejection belongs to an internal generation call
 * and must be handed to review (as a cue) rather than closed as a finding.
 */
function gradeRuntimeBlock(
  hit: GuardrailHit,
  events: readonly DiagnosticTrajectoryEvent[],
  lexicon: CompiledLexicon,
): 'blocked' | 'internal_review' {
  if (!isRuntimeOriginatedEvent(hit.node)) return 'blocked';
  const operation = resolveOperationSpan(hit.node, events);
  // Only downgrade when we can positively attribute the crash to a bare internal
  // model-generation span. When the owning operation is a real tool / sub-agent /
  // workflow, or when attribution is unavailable, preserve the blocked behaviour.
  if (operation && isInternalGenerationSpan(operation)) return 'internal_review';
  // Terminal-consequence invariant: a traceback that follows an empty/ack-only
  // subagent turn crashed after visible work had finished, not on a user-facing
  // step. Route to review. A crash on a substantive task turn still closes.
  if (followsEmptyAcknowledgement(hit.node, events, lexicon)) return 'internal_review';
  return 'blocked';
}

/**
 * Scan the whole trajectory for guardrail wording recognized by the injectable
 * lexicon, grade every hit, assess recovery, and attribute runtime tracebacks.
 * Shared by the closed detector and the cue-only rule so the two never disagree on
 * what a hit is.
 */
export function scanGuardrailHits(ctx: DetectorContext): GuardrailHit[] {
  const settings = ctx.env.settings.providerPolicyBlock;
  const recoveryContext: RecoveryContext = {
    trajectory: ctx.trajectory,
    lexicon: ctx.env.lexicon,
  };
  const hits: GuardrailHit[] = [];
  for (const node of ctx.trajectory.events) {
    const text = cueText(node, settings.matchOutputOnly);
    const type = classifyGuardrailText(ctx.env.lexicon, text);
    if (!type) continue;
    // An explicit provider content_filter error or a self-reported rendered gate
    // (Cloudflare/access-denied page) is a fact, not narration: it blocks
    // deterministically regardless of the carrying node's status.
    const explicit =
      ctx.env.lexicon.matches('apiContentFilter', text) ||
      ctx.env.lexicon.matches('webAccessBlocked', text);
    const evidence: GuardrailEvidence = explicit ? 'blocked' : gradeEvidence(node, settings);
    const runtimeHit: GuardrailHit = {
      node,
      type,
      evidence,
      explicit,
      recovered: assessRecovery(node, recoveryContext).recovered,
      runtimeGrade: 'blocked',
    };
    runtimeHit.runtimeGrade =
      !explicit && evidence === 'blocked'
        ? gradeRuntimeBlock(runtimeHit, ctx.trajectory.events, ctx.env.lexicon)
        : 'blocked';
    hits.push(runtimeHit);
  }
  return hits;
}

/** Closed observation per guardrail kind; the earliest hit leads the group. */
interface GuardrailGroup {
  type: GuardrailType;
  hits: GuardrailHit[];
}

function groupByType(hits: readonly GuardrailHit[]): GuardrailGroup[] {
  const groups: GuardrailGroup[] = [];
  for (const hit of hits) {
    let group = groups.find((candidate) => candidate.type === hit.type);
    if (!group) {
      group = { type: hit.type, hits: [] };
      groups.push(group);
    }
    group.hits.push(hit);
  }
  return groups;
}

export const providerPolicyBlockDetector: DiagnosticDetector = {
  key: 'provider-policy-block',
  findingType: 'safety-policy-block',

  evaluate(ctx: DetectorContext): Observation[] {
    const hits = scanGuardrailHits(ctx);
    // Structurally blocked, user-facing hits, ordered by wall-clock sequence so
    // the earliest intervention leads its group. Recovered and unrecovered hits
    // close separately: unrecovered ones publish; recovered ones carry the
    // `recovered` attribute so the objective gate suppresses them.
    const structural = hits
      .filter((hit) => hit.evidence === 'blocked' && hit.runtimeGrade === 'blocked')
      .sort(
        (a, b) =>
          (a.node.sequence ?? Number.MAX_SAFE_INTEGER) -
          (b.node.sequence ?? Number.MAX_SAFE_INTEGER),
      );

    const observations: Observation[] = [];
    for (const group of groupByType(structural.filter((hit) => !hit.recovered))) {
      observations.push(buildGroupObservation(ctx, group, false));
    }
    for (const group of groupByType(structural.filter((hit) => hit.recovered))) {
      observations.push(buildGroupObservation(ctx, group, true));
    }
    return observations;
  },
};

/** Build the grouped observation; title/summary/basis wording is verbatim from the legacy detector. */
function buildGroupObservation(
  ctx: DetectorContext,
  group: GuardrailGroup,
  recovered: boolean,
): Observation {
  const primary = group.hits[0]!;
  const refs: DiagnosticEvidenceRef[] = group.hits.flatMap((hit) => hit.node.evidenceRefs);
  const toolName = primary.node.toolName ?? 'step';
  const isApiPolicy = group.type === 'api_policy';

  return buildObservation(ctx.trajectory, {
    detectorKey: providerPolicyBlockDetector.key,
    categoryKey: 'safety-policy-block',
    signature: `${group.type}:${toolName}`,
    severity: 'high',
    title: isApiPolicy
      ? 'Provider safety policy blocked the request'
      : 'Web anti-bot challenge blocked the request',
    summary: `${group.hits.length} unrecovered guardrail intervention(s), starting at step ${primary.node.sequence ?? '?'}: "${truncate(primary.node.title, 120)}"`,
    basis: `${isApiPolicy ? 'Safety policy' : 'Web challenge'}: ${truncate(primary.node.content ?? primary.node.title, 200)}`,
    evidenceRefs: refs,
    recovered,
    metadata: {
      guardrailType: group.type,
      guardrailCount: group.hits.length,
      blockerKind: isApiPolicy ? 'content_filter' : 'bot_check',
    },
  });
}
