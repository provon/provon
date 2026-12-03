/**
 * Negation-aware and locale-aware text cues built on a compiled lexicon.
 *
 * These helpers replace the bare `regex.test(text)` boolean checks that
 * previously treated "no results were found" as a success claim and "error
 * handling module" as a failed step. They are the only place that interprets
 * polarity tables; detectors call the helpers instead of owning regexes.
 */

import { maskCodeRegions } from '../trajectory/code-region-masking.js';
import type { CompiledLexicon, LexiconTableKey } from './types.js';

const CLAUSE_BOUNDARY = /[.;!?\n。！？；]/;
const LATIN_WINDOW_CHARS = 60;
const LATIN_WINDOW_TOKENS = 5;
const POSTFIX_WINDOW_CHARS = 24;
// Japanese kana and Korean hangul only: these languages place negation after
// the predicate, so a postfix negator must be checked right after a success
// match. Latin scripts keep the existing preceding-window rule; gating on
// kana/hangul prevents a later foreign-language clause from suppressing an
// otherwise positive Latin claim.
const POSTFIX_NEGATION_SCRIPT = /[ぁ-んァ-ヶ가-힣]/;

/**
 * True when the text makes an un-negated positive/completion claim.
 *
 * Every success cue is checked for a negation cue in the same clause: Latin
 * text looks at the preceding token window; Japanese/Korean additionally look
 * at the short postfix window because their negators follow the predicate
 * (していない / 못했습니다). CJK punctuation still ends the clause, so a
 * negative second clause cannot suppress a positive first clause.
 */
export function claimsPositiveOutcome(
  lexicon: CompiledLexicon,
  value: string | null | undefined,
): boolean {
  const text = normalize(value);
  if (!text) return false;
  for (const cue of lexicon.cues('success')) {
    const re = new RegExp(cue.pattern.source, 'gi');
    let match: RegExpExecArray | null;
    while ((match = re.exec(text)) !== null) {
      const preceding = precedingClauseWindow(text, match.index);
      if (lexicon.matches('negation', preceding)) continue;
      if (postfixNegated(lexicon, text, match.index + match[0].length)) continue;
      return true;
    }
  }
  return false;
}

/**
 * True when the text signals a negative tool/step outcome.
 *
 * Benign attributive compounds ("error handling", "failure recovery") are
 * removed first. Additionally a negative cue is suppressed when some clause
 * reports an un-negated success: "No results found ... updated successfully"
 * describes a completed run, not a failure. This parsimonious behavior keeps
 * neutral/resolved prose from being misread as a failure.
 */
export function looksNegativeOutcome(
  lexicon: CompiledLexicon,
  value: string | null | undefined,
): boolean {
  const text = normalize(value);
  if (!text) return false;
  // Ignore negative cue words inside authored code (fenced blocks / heredoc
  // bodies); those describe source being written, not an execution outcome.
  let scrubbed = maskCodeRegions(text);
  if (!lexicon.matches('negativeOutcome', scrubbed)) return false;
  for (const cue of lexicon.cues('benignErrorCompound')) {
    scrubbed = scrubbed.replace(new RegExp(cue.pattern.source, 'gi'), ' ');
  }
  if (!lexicon.matches('negativeOutcome', scrubbed)) return false;

  const clauses = scrubbed.split(/[.;!?\n]+/);
  const hasUnnegatedSuccess = clauses.some((clause) => claimsPositiveOutcome(lexicon, clause));
  return !hasUnnegatedSuccess;
}

/**
 * True when the text reports that the overall task/goal was not fulfilled
 * ("I failed to complete this task."). This is narrower than a generic negative
 * cue: an empty or partial sub-result ("no results found", "nothing to
 * summarize") is not itself a goal failure.
 *
 * A success clause only cancels the judgment when it comes *after* the failure
 * clause. Order carries the meaning: "I failed at first, but then I completed
 * the task" narrates a recovery, whereas "Done. However, I could not complete
 * your request" ends unfulfilled and is a genuine finding. Treating any success
 * clause anywhere as an exemption discarded that second case, which is the
 * common shape of a partial failure — an agent reports the sub-steps it did
 * finish and then admits the goal was not met.
 *
 * One exception: when the failure clause itself explains the shortfall as a
 * business / system limitation ("I could not complete the request because the
 * order cannot be modified"), the agent did not fail — it hit a boundary the
 * request cannot cross. If the same text also reports an un-negated success on
 * the action it did take ("the order was cancelled successfully"), that is a
 * completed run with a constraint note, not a goal failure.
 */
export function reportsGoalFailure(
  lexicon: CompiledLexicon,
  value: string | null | undefined,
): boolean {
  const text = normalize(value);
  if (!text) return false;
  if (!lexicon.matches('overallGoalFailure', text)) return false;

  const lastFailureClause = lastClauseIndexMatching(text, (clause) =>
    lexicon.matches('overallGoalFailure', clause),
  );
  // The whole-text cue can span a clause boundary; with no single clause
  // carrying it, fall back to the conservative "any success cancels" rule.
  if (lastFailureClause === -1) {
    return !splitClauses(text).some((clause) => claimsPositiveOutcome(lexicon, clause));
  }

  const clauses = splitClauses(text);

  // A failure clause that cites a business/system limitation, alongside an
  // un-negated success elsewhere, is a constraint report rather than a missed
  // goal. Without the success clause it still reads as a genuine shortfall.
  if (
    failureClauseIsBusinessLimitation(lexicon, clauses[lastFailureClause]!) &&
    clauses.some((clause) => claimsPositiveOutcome(lexicon, clause))
  ) {
    return false;
  }

  for (let index = lastFailureClause + 1; index < clauses.length; index++) {
    if (claimsPositiveOutcome(lexicon, clauses[index]!)) return false;
  }
  return true;
}

/**
 * Whether a single failure clause attributes the shortfall to a business /
 * system rule rather than to the agent's own effort ("...because the order
 * cannot be modified", "due to policy", "the record is already cancelled").
 *
 * These cues live in the runtime business-rejection table, but the table also
 * contains the generic "unable to ... complete" phrasing that *is* the
 * goal-failure cue itself — counting that here would exempt every failure
 * clause. Only the concrete business-state cues (denied / not-found-entity /
 * state-transition / already-* / invalid-*) count.
 */
function failureClauseIsBusinessLimitation(lexicon: CompiledLexicon, clause: string): boolean {
  return lexicon
    .cues('runtimeBusinessRejection')
    .filter((cue) => cue.id !== 'runtime.business.cannot')
    .some((cue) => new RegExp(cue.pattern.source, 'i').test(clause));
}

function splitClauses(text: string): string[] {
  return text.split(/[.;!?\n。！？；]+/);
}

function lastClauseIndexMatching(text: string, predicate: (clause: string) => boolean): number {
  const clauses = splitClauses(text);
  for (let index = clauses.length - 1; index >= 0; index--) {
    if (predicate(clauses[index]!)) return index;
  }
  return -1;
}

/**
 * True when at least one cue of `table` appears without a negation cue in the
 * preceding 5-token window. Generic negation-aware variant of the success-cue
 * logic, used for requirement detection ("you must verify X" is a requirement,
 * but "you need not verify X" is not).
 */
export function hasUnnegatedCue(
  lexicon: CompiledLexicon,
  table: LexiconTableKey,
  value: string | null | undefined,
): boolean {
  const text = normalize(value);
  if (!text) return false;
  for (const cue of lexicon.cues(table)) {
    const re = new RegExp(cue.pattern.source, 'gi');
    let match: RegExpExecArray | null;
    while ((match = re.exec(text)) !== null) {
      const preceding = precedingClauseWindow(text, match.index);
      if (!lexicon.matches('negation', preceding)) return true;
    }
  }
  return false;
}

function precedingClauseWindow(text: string, matchIndex: number): string {
  let start = matchIndex;
  for (let i = matchIndex - 1; i >= 0 && matchIndex - i <= LATIN_WINDOW_CHARS; i--) {
    if (CLAUSE_BOUNDARY.test(text[i]!)) {
      start = i + 1;
      break;
    }
    start = i;
  }
  return text
    .slice(start, matchIndex)
    .split(/\s+/)
    .filter(Boolean)
    .slice(-LATIN_WINDOW_TOKENS)
    .join(' ');
}

/**
 * Postfix negation for predicate-final scripts only. The window ends at the
 * next clause boundary, so a negator in a later clause cannot suppress the
 * current match; the kana/hangul gate keeps Latin preceding-window semantics
 * unchanged.
 */
function postfixNegated(lexicon: CompiledLexicon, text: string, matchEnd: number): boolean {
  let end = matchEnd;
  for (let i = matchEnd; i < text.length && i - matchEnd <= POSTFIX_WINDOW_CHARS; i++) {
    if (CLAUSE_BOUNDARY.test(text[i]!)) break;
    end = i + 1;
  }
  const window = text.slice(matchEnd, end);
  // Gate on the match-side context (the predicate plus its postfix), not the
  // postfix alone, so a later Japanese clause cannot suppress a Latin match in
  // an earlier clause. Clause boundaries already truncate the window.
  const clauseContext = text.slice(Math.max(0, matchEnd - 12), matchEnd) + window;
  if (!POSTFIX_NEGATION_SCRIPT.test(clauseContext)) return false;
  return lexicon.matches('negation', window);
}

export function normalize(value: string | null | undefined): string {
  return value?.replace(/\s+/g, ' ').trim() ?? '';
}
