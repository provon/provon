import type { DiagnosticTrajectory } from '../trajectory/model.js';

/**
 * Provider-interruption *cue* lexicon.
 *
 * These open-world English patterns were previously scattered as inline regex
 * literals inside `signal-projection.ts`. They are NOT rule-signals hard gates:
 * they only classify conversation nodes into the neutral facts handed to the
 * model review bundle (web-challenge page, runtime traceback, partial work, a
 * brand-new search, an explicit failure). Centralizing them here gives them one
 * named, testable vocabulary instead of ad-hoc inline semantics.
 *
 * Behavior is byte-for-byte preserved: `signal-projection.ts` consumes these
 * predicates unchanged, so neither the deterministic rule-signals output nor the
 * reviewed facts values shift. If a future change wants to *demote* one of these
 * from a model fact to a softer prompt hint, that is a separate, measurable
 * change — see batch3 notes.
 */

/** Anti-bot / "verify you are human" interstitial pages. */
export const WEB_CHALLENGE_PATTERN =
  /just a moment|verify you are human|captcha|cloudflare challenge/i;

/**
 * First-person assistant prose turn ("I typed ...", "I searched ..."). Used to
 * count prior turns that look like the agent narrated its own actions.
 */
export const ASSISTANT_FIRST_PERSON_PATTERN = /^i\s/i;

/** Evidence that a tool call returned only partial coverage. */
export const PARTIAL_WORK_PATTERN =
  /worked over \d+%|partial (?:result|output|data|coverage|information)|only (?:processed|covered|scraped|read|viewed) \d+%|incomplete (?:data|result|output|information)|could only (?:process|cover|scrape|read|view) \d+%/i;

/** The interrupted operation was itself a brand-new search/typed query. */
export const NEW_SEARCH_PATTERN =
  /^i (?:typed|entered|searched|looked up|queried|googled|submitted)\b/i;

/** A node that, by its text, is an explicit hard failure. */
export const EXPLICIT_FAILURE_TEXT_PATTERN =
  /(?:verify you are human|captcha|cloudflare|access denied|permission denied|file not found|no such file|\benoent\b|\bhttp\s*[45]\d\d\b)/i;

/** Content that looks like a runtime traceback rather than a narrative. */
export const RUNTIME_TRACEBACK_TITLE_PATTERN = /runtime event/i;
export const RUNTIME_TRACEBACK_ID_PATTERN = /_runtime$/i;
export const RUNTIME_TRACEBACK_CONTENT_PATTERN = /^(Error processing publish message|Traceback)/m;

/** A content-filter / safety / guardrail intervention. */
export const CONTENT_FILTER_PATTERN = /content.?filter|safety|policy.?blocked|guardrail/i;

type InterruptionNode = DiagnosticTrajectory['events'][number];

/** A node is an explicit failure (error status, negative result, or hard-failure text). */
export function isExplicitFailureNode(node: InterruptionNode): boolean {
  if (node.kind === 'error' || node.status === 'error') return true;
  if (node.isNegativeResult) return true;
  const content = node.content ?? '';
  return EXPLICIT_FAILURE_TEXT_PATTERN.test(content);
}

/** Text that counts toward "prior partial work" (content + optional summary). */
export function partialWorkText(node: InterruptionNode): string {
  const summary = node.metadata?.summary;
  return `${node.content ?? ''} ${typeof summary === 'string' ? summary : ''}`;
}

export type InterruptionEvidenceKind =
  | 'direct_error'
  | 'runtime_traceback'
  | 'web_challenge_page'
  | 'mentioned'
  | 'narrative';

/**
 * Classify the interruption node's evidence kind. Order matters: runtime
 * traceback is detected before the generic web-challenge check, and direct_error
 * before the softer "mentioned" content-filter bucket.
 */
export function classifyInterruptionEvidence(
  node: InterruptionNode | undefined,
): InterruptionEvidenceKind {
  if (!node) return 'narrative';
  const content = node.content ?? '';
  const title = node.title ?? '';
  const eventIds = node.evidenceRefs.map((ref) => ref.eventId ?? '');
  const looksRuntimeTraceback =
    RUNTIME_TRACEBACK_TITLE_PATTERN.test(title) ||
    RUNTIME_TRACEBACK_ID_PATTERN.test(title) ||
    eventIds.some((id) => RUNTIME_TRACEBACK_ID_PATTERN.test(id)) ||
    RUNTIME_TRACEBACK_CONTENT_PATTERN.test(content);
  if (looksRuntimeTraceback) return 'runtime_traceback';
  if (WEB_CHALLENGE_PATTERN.test(content)) return 'web_challenge_page';
  if (node.kind === 'error' || node.status === 'error') return 'direct_error';
  if (CONTENT_FILTER_PATTERN.test(content)) return 'mentioned';
  return 'narrative';
}
