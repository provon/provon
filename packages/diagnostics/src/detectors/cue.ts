import { hashDiagnosticsId } from '../identities/derived.js';
import type { DiagnosticTrajectory, DiagnosticTrajectoryEvent } from '../trajectory/model.js';

/**
 * Neutral evidence cues (deterministic detection layer).
 *
 * An {@link EvidenceCue} is a cheap, objective annotation pinned to ONE event:
 * "this event carries negative wording", "this event declares completion",
 * "this test run reports N deselected". It describes only what is literally or
 * structurally present in the trace. It deliberately:
 *
 *  - carries NO {@link FindingType} verdict (it never says "this is a defect of
 *    class X");
 *  - carries NO score / confidence / severity;
 *  - is NEVER published as a finding or a "lead" on the rule-signals profile.
 *
 * Cues are bundled for the model-review stage (see `review-bridge.ts`), which is
 * the only place allowed to decide whether an objective marker constitutes a
 * defect, of which type, with what confidence.
 *
 * The cue marker vocabulary is intentionally small and objective. Wording-based
 * markers must be backed by the injectable lexicon (never a benchmark-specific
 * word list in a detector); numeric markers carry their parsed numbers in `payload`.
 */
export const CUE_MARKERS = [
  /** The event text carries negative / failure / refusal wording. */
  'negative_wording',
  /** The event text declares completion, success, or "all tests pass". */
  'completion_claim_wording',
  /** The event text hedges or self-reports uncertainty ("not sure", "maybe"). */
  'uncertainty_wording',
  /** A test run structurally reports deselected/skipped tests (numeric). */
  'tests_deselected',
  /** An explicit delegation / handoff instruction was emitted. */
  'handoff_instruction',
  /** A delegated turn ended without an obvious result being adopted. */
  'handoff_result_unclear',
  /** Wording that a planned/required step or verification was not performed. */
  'missing_step_wording',
  /** A terminal claim whose supporting evidence is not obviously present. */
  'unsupported_claim_wording',
  /** The event text states the requested outcome was not obtained. */
  'non_completion_wording',
] as const;

export type CueMarker = (typeof CUE_MARKERS)[number];

export interface EvidenceCue {
  /** Stable derived id (conversation + detector + marker + event), never clock-based. */
  id: string;
  /**
   * The detector that emitted the cue. Provenance only; the review bridge
   * uses the emitting detector's static `reviewLens` for review routing. The cue
   * itself never names a finding type.
   */
  detectorKey: string;
  marker: CueMarker;
  /** The anchored event id (cues are always event-scoped). */
  eventId: string;
  spanId: string | null;
  stepIndex: number | null;
  /** A short verbatim excerpt justifying the cue, when wording-based. */
  quote: string | null;
  /** Parsed objective facts (e.g. `{ deselected: 34, collected: 37 }`). */
  payload: Record<string, unknown> | null;
}

/** Input for emitting a cue from within a detector. */
export interface EmitCueInput {
  marker: CueMarker;
  event: DiagnosticTrajectoryEvent;
  quote?: string | null;
  payload?: Record<string, unknown> | null;
}

/**
 * Build the stable id for a cue. Exported so the review bridge can de-duplicate
 * equivalent cues deterministically.
 */
export function hashCueId(
  conversationId: string,
  detectorKey: string,
  marker: CueMarker,
  eventId: string,
  payloadKey = '',
): string {
  return hashDiagnosticsId('dgcq', [conversationId, detectorKey, marker, eventId, payloadKey]);
}

/** Construct an {@link EvidenceCue} from a detector emission. Pure. */
export function buildCue(
  conversation: DiagnosticTrajectory,
  detectorKey: string,
  input: EmitCueInput,
): EvidenceCue {
  const payload = input.payload ?? null;
  const payloadKey = payload ? stablePayloadKey(payload) : '';
  return {
    id: hashCueId(
      conversation.conversationId,
      detectorKey,
      input.marker,
      input.event.eventId,
      payloadKey,
    ),
    detectorKey,
    marker: input.marker,
    eventId: input.event.eventId,
    spanId: input.event.spanId,
    stepIndex: input.event.stepIndex,
    quote: input.quote ?? null,
    payload,
  };
}

/** Deterministic, order-independent key for a small cue payload. */
function stablePayloadKey(payload: Record<string, unknown>): string {
  return Object.keys(payload)
    .sort()
    .map((key) => `${key}=${String(payload[key])}`)
    .join('|');
}
