/**
 * Source-agnostic classification of a terminal candidate message's *role*.
 *
 * The fact layer only reports an explicit final answer when the runtime protocol
 * marks one. When it does not, the diagnostics layer must decide what the tail of
 * the root transcript actually is before treating it as an answer:
 *
 * - an {@link isImperativeInstruction} — the root agent is still telling a
 *   participant to act ("Please apply …", "Check …", "Navigate to …"), i.e. the
 *   run ended on an internal delegation rather than a user-facing answer;
 * - a {@link isNonAnswerStatus} — a short runtime/harness status with no answer
 *   content ("… reached", "… interrupted", "no agent …");
 * - an {@link isActionNarration} — a first-person action agent report whose
 *   vocabulary lives in the `taskActionNarration` lexicon table, which must not
 *   be scored as a degenerate answer;
 * - otherwise a user-facing prose answer.
 *
 * Outcome/action vocabulary is read from the injectable lexicon, not hardcoded;
 * the register framing (first person, imperative mood) is generic.
 */
import type { CompiledLexicon } from '../lexicon/types.js';

export type AnswerRole =
  | 'imperative_instruction'
  | 'non_answer_status'
  | 'action_narration'
  | 'prose_answer';

const IMPERATIVE_LEAD_RE =
  /^\s*(?:please\s+|kindly\s+)?(?:apply|check|click|search|visit|draft|navigate|locate|scroll|input|proceed|continue|ensure|perform|explore|scan|set|extract|open|refresh|press|submit|gather|develop|use|find|identify|inspect|verify|retrieve|calculate|look|go|take|move|select|close|switch|download|upload|review|read|fill|create|add|run|repeat|consider|ask|call|email)\b/i;

const FIRST_PERSON_ACTION_RE =
  /\bI (?:typed|clicked|scrolled|navigated|opened|searched|refreshed|pressed|swiped|closed|input)\b/i;
const SCREENSHOT_RE = /\bscreenshot\b/i;

const VOCATIVE_PREFIX_RE =
  /^(?:assistant|agent|coordinator|manager|planner|orchestrator|delegate|worker)\s*[,:]\s*/i;

// A first-person process-status hedge: the whole message only says the agent
// reviewed/summarized a generic object (request/task/background/notes), naming
// no finding. It is a status report, not the requested result.
const PROCESS_HEDGE_SENTENCE_RE =
  /^\s*I\s+(?:have\s+)?[^.!?\n]*\b(?:reviewed?|summarized?|examined?|inspected?|checked|looked into|analy[sz]ed|gone over)\b[^.!?\n]*[.!?]?\s*$/i;
const PROCESS_HEDGE_OBJECT_RE =
  /\b(?:request|task|background|notes?|situation|materials?|details?|context|information)\b/i;
const PROCESS_HEDGE_DELIVERY_RE =
  /\b(?:found that|here(?:'s| is| are)|the answer|results?:|concluded that|shows that|identified|located|determined)\b|[\d][%$]/i;

/** True when the text explicitly declares the requested outcome was not obtained. */
export function declaresNonCompletion(
  text: string | null | undefined,
  lexicon: CompiledLexicon,
): boolean {
  if (!text || !text.trim()) return false;
  return lexicon.matches('terminalNonCompletion', text);
}

/** True when the whole message is a process-status hedge with no delivered result. */
export function isProcessStatusHedge(
  text: string | null | undefined,
  lexicon: CompiledLexicon,
): boolean {
  if (!text || !text.trim()) return false;
  const trimmed = text.trim();
  if (!/^I\b/i.test(trimmed)) return false;
  const sentences = trimmed
    .split(/[.!?]+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
  if (sentences.length === 0) return false;
  return sentences.every(
    (sentence) =>
      PROCESS_HEDGE_SENTENCE_RE.test(`${sentence}.`) &&
      PROCESS_HEDGE_OBJECT_RE.test(sentence) &&
      !PROCESS_HEDGE_DELIVERY_RE.test(sentence) &&
      !lexicon.matches('terminalNonCompletion', sentence),
  );
}

/** True when text is an imperative instruction addressed to a participant. */
export function isImperativeInstruction(text: string | null | undefined): boolean {
  if (!text || !text.trim()) return false;
  // Drop a leading role vocative ("Assistant, please verify …").
  const body = text.trim().replace(VOCATIVE_PREFIX_RE, '');
  // A first-person report ("I checked …") describes completed work, not an order.
  if (/^\s*I\b/.test(body)) return false;
  return IMPERATIVE_LEAD_RE.test(body);
}

/** True when text is a short runtime/harness status carrying no answer content. */
export function isNonAnswerStatus(
  text: string | null | undefined,
  lexicon: CompiledLexicon,
): boolean {
  if (!text || !text.trim()) return false;
  if (isProcessStatusHedge(text, lexicon)) return true;
  if (
    lexicon.matches('runtimeLimitReached', text) ||
    lexicon.matches('runtimeTimeout', text) ||
    lexicon.matches('runtimeException', text) ||
    lexicon.matches('prematureTermination', text)
  ) {
    return true;
  }
  // Generic selection/boundary status. Inspect the leading clause only, so a
  // status prefix followed by a code/debug fragment ("No agent selected. response
  // = await …") is still recognised. The phrasing is a terminal selection
  // status, not a delivered result.
  const leadClause = text.trim().split(/[\n.]/)[0]!.trim();
  const statusPhrase =
    /^(?:no [a-z ]+(?:selected|available)|max [a-z ]+reached|task (?:interrupted|stopped|aborted)|stopped|terminated|aborted)\b/i;
  if (!isImperativeInstruction(leadClause) && statusPhrase.test(leadClause)) {
    return true;
  }
  return false;
}

/**
 * True when text is an action agent report. The action vocabulary is the
 * `taskActionNarration` lexicon table; the register must be a first-person
 * action or an explicit screenshot report, so a prose answer that merely uses an
 * action word is not mislabeled.
 */
export function isActionNarration(
  text: string | null | undefined,
  lexicon: CompiledLexicon,
): boolean {
  if (!text || !text.trim()) return false;
  if (!lexicon.matches('taskActionNarration', text)) return false;
  return FIRST_PERSON_ACTION_RE.test(text) || SCREENSHOT_RE.test(text);
}

/** Classify a single message's role. Prose is the safe fallback. */
export function classifyAnswerRole(
  text: string | null | undefined,
  lexicon: CompiledLexicon,
): AnswerRole {
  if (!text || !text.trim()) return 'prose_answer';
  if (isActionNarration(text, lexicon)) return 'action_narration';
  if (isImperativeInstruction(text)) return 'imperative_instruction';
  if (isNonAnswerStatus(text, lexicon)) return 'non_answer_status';
  return 'prose_answer';
}
