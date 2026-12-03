/**
 * Source-agnostic trajectory enrichment at the collection-adapter layer.
 *
 * This module is NOT a detector and owns no vocabulary. It runs after a source
 * has been projected into the standard `ConversationTrajectoryEvidence` and
 * before the diagnostics engine builds its conversation. Its only job is to fill
 * structural fields the source omitted but that are deterministically implied by
 * the payload, so detectors that consume standard OTel-shaped fields can fire.
 *
 * Two enrichments, both conservative:
 * - error status: when an event's status is `unknown` (the source expressed no
 *   opinion) and its text carries a concrete execution-failure cue, set status
 *   to `error`. An explicit `ok`/`error` is never overwritten.
 * - agent handoff: when an assistant event has no tool/agent span type and its
 *   text carries an unambiguous handoff cue, mark it as `invoke_agent`.
 *
 * Guarantees (required by the architecture):
 * - Optional and fully disable-able via options.
 * - Deterministic: no clocks, randomness, or source-specific fields. The cue
 *   vocabulary is supplied by an injected {@link TrajectoryCueMatcher} (the
 *   composition root adapts the compiled lexicon to this interface), so this
 *   package never depends on a keyword table or on any source product.
 * - Auditable: every change is recorded in the event's metadata with the
 *   `provon.inferred` marker and the list of inferred fields, and is traceable
 *   to the cue matcher's reason. Downstream consumers can distinguish inferred
 *   structure from native structure.
 */
import type { ConversationTrajectoryEvent, ConversationTrajectoryEvidence } from './trajectory.js';

/** Injected vocabulary probe. Each method is a pure predicate over event text. */
export interface TrajectoryCueMatcher {
  /**
   * True when the text expresses a concrete execution failure (crash, exception,
   errno, timeout, negative tool result) rather than a business/eligibility
   refusal or prose merely discussing an error.
   */
  isExecutionFailure(text: string): boolean;
  /** True when the text reports an agent/human handoff actually performed. */
  isHandoff(text: string): boolean;
  /**
   * True when the text only *names* the next agent in a multi-agent round
   * ("Next speaker X") but carries no handoff verb itself.
   */
  isSpeakerSelection?(text: string): boolean;
  /** Short, stable label for the failure cue (audit only); null when unknown. */
  failureReason?(text: string): string | null;
  /** Name of the target participant for a handoff (audit only); null when unknown. */
  handoffTarget?(text: string): string | null;
  /** Name of the agent a speaker-selection cue names (audit only); null when unknown. */
  speakerSelectionTarget?(text: string): string | null;
  /**
   * Optional, more aggressive prose-delegation probe. Unlike {@link isHandoff}
   * (an explicit handoff cue) this recognizes a polite/imperative instruction
   * that merely *names* a participant which demonstrably exists in the trace.
   * Only used when the pluggable prose-delegation adapter is explicitly enabled.
   * Returns the addressed participant, or null.
   */
  proseDelegationTarget?(text: string, knownParticipants: readonly string[]): string | null;
}

export interface TrajectoryEnrichmentOptions {
  /** Master switch. When false the evidence is returned unchanged. */
  enabled: boolean;
  /** Infer an `error` status from failure cues. Defaults to true. */
  inferError: boolean;
  /** Infer an `invoke_agent` span type from handoff cues. Defaults to true. */
  inferHandoff: boolean;
  /**
   * Pluggable prose-delegation adapter. When true (explicit opt-in; defaults to
   * false), additionally rebuild an `invoke_agent` span from a polite instruction
   * that names a participant present in the trace, even without an explicit
   * handoff/speaker-selection cue. Every synthesized span is marked inferred and
   * still passes through the deterministic/proof gates downstream.
   */
  inferProseDelegation?: boolean;
  /** Vocabulary probe supplied by the composition root. */
  cueMatcher: TrajectoryCueMatcher;
}

/** Metadata keys used to mark inferred structure. */
export const INFERRED_MARKER = 'provon.inferred';
export const INFERRED_FIELDS = 'provon.inferred.fields';
const INFERRED_REASONS = 'provon.inferred.reasons';

/** Enrich every event in a piece of trajectory evidence. */
export function enrichTrajectoryEvidence(
  evidence: ConversationTrajectoryEvidence,
  options: TrajectoryEnrichmentOptions,
): ConversationTrajectoryEvidence {
  if (!options.enabled) return evidence;
  const events = enrichTrajectoryEvents(evidence.events, options);
  if (events === evidence.events) return evidence;
  return { ...evidence, events };
}

/** Enrich a list of events, returning the same logical content when nothing changed. */
export function enrichTrajectoryEvents(
  events: readonly ConversationTrajectoryEvent[],
  options: TrajectoryEnrichmentOptions,
): ConversationTrajectoryEvent[] {
  if (!options.enabled) return [...events];
  // Sequence-aware pass: pair speaker-selection cues ("Next speaker X") with the
  // instruction message that precedes them, so the instruction can be rebuilt as
  // an invoke_agent handoff even though its own text has no handoff verb.
  const speakerPlan = options.inferHandoff
    ? buildSpeakerSelectionPlan(events, options.cueMatcher)
    : EMPTY_SPEAKER_PLAN;
  // Participants that demonstrably exist in the trace. The opt-in prose-
  // delegation adapter may only address one of these, so a polite instruction
  // cannot invent a delegatee that never appears.
  const knownParticipants = options.inferProseDelegation
    ? collectKnownParticipants(events)
    : EMPTY_PARTICIPANTS;
  let changed = false;
  const result = events.map((event) => {
    const enriched = enrichEvent(event, options, speakerPlan, knownParticipants);
    if (enriched !== event) changed = true;
    return enriched;
  });
  return changed ? result : [...events];
}

interface SpeakerInstruction {
  /** Delegate named by the speaker-selection cue. */
  target: string | null;
  /** The cue event that produced this pairing (audit trail). */
  selectionId: string;
}

const EMPTY_SPEAKER_PLAN: ReadonlyMap<string, SpeakerInstruction> = new Map();
const EMPTY_PARTICIPANTS: readonly string[] = [];

/**
 * Rebuild the instruction -> next-agent relation from speaker-selection cues.
 *
 * An orchestrator round in a prose multi-agent trace looks, in event order, like
 * `[ledger/plan spans] instruction output_message(s) "Next speaker X"`. The
 * selection cue names the target but is a separate span from the instruction.
 * For each selection event, walk back to the previous selection event (or the
 * start) and take the last output message in that window as the instruction for
 * target X. Events are already ordered by the projection (transcript container,
 * then local index), so no clocks or source fields are needed.
 */
function buildSpeakerSelectionPlan(
  events: readonly ConversationTrajectoryEvent[],
  cueMatcher: TrajectoryCueMatcher,
): Map<string, SpeakerInstruction> {
  const plan = new Map<string, SpeakerInstruction>();
  if (typeof cueMatcher.isSpeakerSelection !== 'function') return plan;
  let previousSelectionIndex = -1;
  for (let index = 0; index < events.length; index += 1) {
    const selectionEvent = events[index]!;
    const selectionText = eventCueText(selectionEvent);
    if (!selectionText || !cueMatcher.isSpeakerSelection(selectionText)) continue;
    const target = cueMatcher.speakerSelectionTarget?.(selectionText) ?? null;
    // Walk back to the previous cue; the closest output message is the final
    // instruction for this round (an instruction can span several messages, and
    // the one nearest the cue carries the complete ask).
    let instruction: ConversationTrajectoryEvent | null = null;
    for (let back = index - 1; back > previousSelectionIndex; back -= 1) {
      if (events[back]!.kind === 'output_message') {
        instruction = events[back]!;
        break;
      }
    }
    if (instruction) plan.set(instruction.id, { target, selectionId: selectionEvent.id });
    previousSelectionIndex = index;
  }
  return plan;
}

function enrichEvent(
  event: ConversationTrajectoryEvent,
  options: TrajectoryEnrichmentOptions,
  speakerPlan: ReadonlyMap<string, SpeakerInstruction>,
  knownParticipants: readonly string[],
): ConversationTrajectoryEvent {
  const text = eventCueText(event);
  if (!text) return event;

  const inferredFields: string[] = [];
  const reasons: string[] = [];

  let status = event.status;
  let genAi = event.genAi;

  // Only fill an explicit gap ('unknown'); never overturn a declared ok/error.
  // Tool spans are left to the tool layer: a tool's output payload (e.g. a failed
  // test run the agent deliberately executed) is not itself an event-level
  // interruption. Only non-tool assistant prose carrying a concrete failure cue
  // is promoted to an event-level error.
  if (
    options.inferError &&
    event.status === 'unknown' &&
    !isToolExecutionEvent(event) &&
    options.cueMatcher.isExecutionFailure(text)
  ) {
    status = 'error';
    inferredFields.push('status');
    reasons.push(options.cueMatcher.failureReason?.(text) ?? 'execution_failure');
  }

  // Only synthesize a handoff when no tool/agent/workflow span type is declared.
  // Two equivalent cues admit it: an explicit handoff verb in this event's text,
  // or a speaker-selection cue ("Next speaker X") that the sequence pass paired
  // with this instruction event.
  const alreadyDelegated =
    genAi.spanType === 'invoke_agent' ||
    genAi.spanType === 'create_agent' ||
    genAi.spanType === 'execute_tool' ||
    genAi.spanType === 'invoke_workflow';
  const speakerInstruction = speakerPlan.get(event.id) ?? null;
  const handoffCueHit = options.cueMatcher.isHandoff(text);
  if (
    options.inferHandoff &&
    !alreadyDelegated &&
    isAssistantOutput(event) &&
    (handoffCueHit || speakerInstruction !== null)
  ) {
    const target = speakerInstruction
      ? speakerInstruction.target
      : (options.cueMatcher.handoffTarget?.(text) ?? null);
    genAi = {
      ...genAi,
      spanType: 'invoke_agent',
      operationName: 'invoke_agent',
      agent: { ...genAi.agent, name: target ?? genAi.agent.name },
    };
    inferredFields.push('genAi.spanType', 'genAi.operationName');
    // NOTE: the event's top-level kind is intentionally left unchanged. The
    // diagnostics layer can still recognize this handoff via genAi.spanType
    // (DiagnosticEvent.spanType). Reclassifying the kind to a span would remove
    // the message from the "last assistant message" fallback that anchors the
    // terminal answer, mis-anchoring incoherent-answer detection; keeping the
    // kind decouples handoff reconstruction from final-answer selection.
    reasons.push(
      speakerInstruction
        ? `speaker_selection:${target ?? 'unknown'} via ${speakerInstruction.selectionId}`
        : target
          ? `handoff:${target}`
          : 'handoff',
    );
  }

  // Opt-in prose-delegation adapter: a polite/imperative instruction that names
  // a participant present in the trace but carries no explicit handoff cue. It
  // runs only when the conservative block above did not already rebuild a span.
  const spanAlreadyInferred = inferredFields.includes('genAi.spanType');
  if (
    options.inferProseDelegation &&
    !alreadyDelegated &&
    !spanAlreadyInferred &&
    isAssistantOutput(event) &&
    typeof options.cueMatcher.proseDelegationTarget === 'function'
  ) {
    const proseTarget = options.cueMatcher.proseDelegationTarget(text, knownParticipants);
    if (proseTarget) {
      genAi = {
        ...genAi,
        spanType: 'invoke_agent',
        operationName: 'invoke_agent',
        agent: { ...genAi.agent, name: proseTarget },
      };
      inferredFields.push('genAi.spanType', 'genAi.operationName');
      // As with the conservative handoff path, the top-level kind is kept.
      reasons.push(`prose_delegation:${proseTarget}`);
    }
  }

  if (inferredFields.length === 0) return event;

  return {
    ...event,
    status,
    genAi,
    metadata: {
      ...event.metadata,
      [INFERRED_MARKER]: true,
      [INFERRED_FIELDS]: inferredFields,
      [INFERRED_REASONS]: reasons,
    },
  };
}

/** Collect the text a cue matcher should inspect from one event. */
function eventCueText(event: ConversationTrajectoryEvent): string {
  const parts: string[] = event.title ? [event.title] : [];
  if (event.content.text) parts.push(event.content.text);
  const outputMessages = event.genAi.content.outputMessages;
  const output = Array.isArray(outputMessages) ? outputMessages : [];
  for (const message of output) {
    if (typeof message.content === 'string') parts.push(message.content);
  }
  const result = event.genAi.tool.callResult;
  if (result !== null && result !== undefined) {
    parts.push(typeof result === 'string' ? result : safeStringify(result));
  }
  return parts.filter((part) => Boolean(part && part.trim())).join('\n');
}

function isAssistantOutput(event: ConversationTrajectoryEvent): boolean {
  return (
    event.kind === 'output_message' || event.kind === 'span' || event.genAi.spanType === 'inference'
  );
}

/**
 * Names of participants that demonstrably appear in the trace (the agent name
 * declared on each event). The opt-in prose-delegation adapter can address only
 * these, so an instruction cannot be linked to a delegatee that never appears.
 */
function collectKnownParticipants(events: readonly ConversationTrajectoryEvent[]): string[] {
  const names = new Set<string>();
  for (const event of events) {
    const name = event.genAi.agent.name;
    if (name && name.trim()) names.add(name.trim());
  }
  return [...names].sort();
}

/**
 * Whether the event is a tool call/result span. Tool output is a payload: its
 * business success/failure is read by tool-use detectors from the text, and is
 * not promoted to an event-level runtime error by enrichment.
 */
function isToolExecutionEvent(event: ConversationTrajectoryEvent): boolean {
  return (
    event.genAi.spanType === 'execute_tool' ||
    event.genAi.tool.callResult !== null ||
    event.genAi.tool.callArguments !== null
  );
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
