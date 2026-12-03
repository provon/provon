import type { TrajectoryCueMatcher } from '@provon/observability/conversation/trajectory-enrichment';
import type { CompiledLexicon, LexiconTableKey } from '../lexicon/types.js';

/**
 * Adapt the compiled lexicon to the observability enrichment layer's
 * {@link TrajectoryCueMatcher} interface.
 *
 * This is the dependency-inversion seam: the enrichment mechanism lives in
 * `@provon/observability` and owns no vocabulary, while the actual cue *choice*
 * (which generic tables imply an execution failure or a handoff) is assembled
 * here from compiled, overridable lexicon tables. Nothing here is source- or
 * benchmark-specific.
 */

/** Concrete operational-failure tables, in the order used for the audit label. */
const FAILURE_CLASSES: readonly { readonly table: LexiconTableKey; readonly reason: string }[] = [
  { table: 'runtimeLimitReached', reason: 'budget_limit' },
  { table: 'runtimeTimeout', reason: 'timeout' },
  { table: 'runtimeResourceExhausted', reason: 'resource_exhausted' },
  { table: 'runtimeProcessFailure', reason: 'process_failure' },
  { table: 'runtimeNetworkFailure', reason: 'network_failure' },
  { table: 'runtimeProviderFailure', reason: 'provider_failure' },
  { table: 'runtimeException', reason: 'exception' },
];

/** Safety/anti-bot interventions belong to another category, not runtime errors. */
const GUARDRAIL_TABLES: readonly LexiconTableKey[] = [
  'apiGuardrail',
  'apiContentFilter',
  'webChallenge',
  'webAccessBlocked',
];

export function lexiconCueMatcher(lexicon: CompiledLexicon): TrajectoryCueMatcher {
  const isGuardrail = (text: string) =>
    GUARDRAIL_TABLES.some((table) => lexicon.matches(table, text));

  return {
    isExecutionFailure(text) {
      if (isGuardrail(text)) return false;
      return FAILURE_CLASSES.some(({ table }) => lexicon.matches(table, text));
    },
    isHandoff(text) {
      return lexicon.matches('handoffCue', text);
    },
    failureReason(text) {
      if (isGuardrail(text)) return null;
      const hit = FAILURE_CLASSES.find(({ table }) => lexicon.matches(table, text));
      return hit ? hit.reason : null;
    },
    handoffTarget(text) {
      return captureTableTarget(lexicon, 'handoffCue', text);
    },
    isSpeakerSelection(text) {
      return lexicon.matches('speakerSelectionCue', text);
    },
    speakerSelectionTarget(text) {
      return captureTableTarget(lexicon, 'speakerSelectionCue', text);
    },
    proseDelegationTarget(text, knownParticipants) {
      return captureProseDelegationTarget(text, knownParticipants);
    },
  };
}

/**
 * Generic polite-request register. These are source-agnostic conversational
 * function words that mark an instruction addressed to someone (as opposed to a
 * retrospective summary that merely mentions an agent). Kept tiny and generic;
 * it is not a finding detector and adds no case/source vocabulary.
 */
const PROSE_REQUEST_CUE = /\b(?:please|kindly|could you|can you|would you)\b/i;

/**
 * Recognize a polite instruction that names a participant present in the trace.
 * The conservative handoff/speaker-selection paths run first; this only backs
 * them up when the adapter is explicitly enabled. Returns the addressed
 * participant, preferring a leading vocative address ("<Agent>, please …").
 */
function captureProseDelegationTarget(
  text: string,
  knownParticipants: readonly string[],
): string | null {
  if (!PROSE_REQUEST_CUE.test(text)) return null;

  const leading = /^\s*([A-Za-z][A-Za-z0-9 _-]{0,40}?)\s*[,:]/.exec(text);
  if (leading) {
    const addressed = leading[1]!.trim();
    const match = knownParticipants.find(
      (participant) => participant.toLowerCase() === addressed.toLowerCase(),
    );
    if (match) return match;
  }

  for (const participant of knownParticipants) {
    const re = new RegExp(`\\b${escapeRegExp(participant)}\\b`, 'i');
    if (re.test(text)) return participant;
  }
  return null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** First capture group of the first matching cue in a table (the named target). */
function captureTableTarget(
  lexicon: CompiledLexicon,
  table: LexiconTableKey,
  text: string,
): string | null {
  for (const cue of lexicon.cues(table)) {
    // Drop the global flag so exec starts at the beginning and reports the
    // first capture group (the target participant).
    const re = new RegExp(cue.pattern.source, 'i');
    const match = re.exec(text);
    if (match && match[1]) return match[1].trim();
  }
  return null;
}
