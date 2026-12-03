/**
 * Delegated-task semantics used by both the plan-step and cross-agent
 * coordination detectors.
 *
 * The module is vocabulary-driven (all action/contact/artifact/narration cues
 * come from the compiled lexicon) and owns no trajectory scanning. It answers
 * two questions: what task an instruction declared, and how far a response
 * lexically covered it. Numeric coverage thresholds are passed in by callers
 * from detector settings, never hardcoded here.
 *
 * Layering note: the term-coverage routines below are the *lexical* matching
 * layer for a task — they measure whether the response mentions the task's key
 * terms. They are a weak signal (a term can be named without the work being
 * done, and a paraphrase can omit it). The source-agnostic task reconciliation
 * (declared -> delegated -> worked -> completed-with-artifact) consumes spans
 * and artifacts and is the authoritative completion check; until that is in
 * place, callers treat lexical coverage as a review lead rather than proof.
 */

import { normalizedText, signatureToken } from '../projection.js';
import type { DetectorEnvironment } from '../../detectors/types.js';
import type { CompiledLexicon } from '../../lexicon/types.js';
import {
  claimKeyTerms,
  isStrongIdentifierTerm,
  isModelIdentifierTerm,
} from '../../claims/term-extraction.js';

export interface DelegatedTask {
  kind: 'information_retrieval' | 'artifact_inspection' | 'contact_strategy';
  keyTerms: string[];
  signature: string;
  /**
   * The concrete deliverable/target the task is about, extracted
   * source-agnostically from the instruction (a strong identifier such as a
   * ticket/SKU/product id). Distinct from {@link signature}: two delegations can
   * share the same action/key terms but aim at different objects, and those are
   * independent tasks. Undefined when the instruction names no concrete
   * identifier.
   */
  object?: string;
}

export type TaskResponseCategory =
  | 'action_log_only'
  | 'partial_answer'
  | 'blocked'
  | 'satisfied_answer';

export interface TaskResponseThresholds {
  /** Coverage required for a generic retrieval response to read as an answer. */
  readonly retrievalCoverage: number;
  /** Coverage required for an artifact-inspection response. */
  readonly artifactCoverage: number;
  /** Coverage below which an action-log narration still reads as an answer. */
  readonly actionLogCoverage: number;
}

/**
 * True when a token is a grammatical or task-narration function word and must
 * not become a task key term. The vocabulary lives in the compiled
 * `functionWords` lexicon table (also used by the repetition detector), so a
 * deployment extends it in one place instead of maintaining a second stop list.
 */
function isFunctionWord(lexicon: CompiledLexicon, token: string): boolean {
  return lexicon.matches('functionWords', token);
}

/**
 * Reconstruct a delegated task from a handoff instruction, or null when the
 * instruction does not describe a concrete retrievable/inspectable task.
 */
export function reconstructDelegatedTask(
  env: DetectorEnvironment,
  instruction: string,
  minKeyTerms: number,
  maxKeyTerms: number,
): DelegatedTask | null {
  const text = normalizedText(instruction);
  const lexicon = env.lexicon;
  if (!lexicon.matches('planAction', text)) return null;

  const kind: DelegatedTask['kind'] = lexicon.matches('planContactObject', text)
    ? 'contact_strategy'
    : lexicon.matches('planArtifactAction', text) && lexicon.matches('planArtifactObject', text)
      ? 'artifact_inspection'
      : 'information_retrieval';

  const keyTerms = taskKeyTerms(text, lexicon).slice(0, maxKeyTerms);
  if (keyTerms.length < minKeyTerms) return null;

  const object = taskObject(text, lexicon);
  return { kind, keyTerms, signature: termsSignature(keyTerms), object };
}

/**
 * The concrete deliverable/target of an instruction: the strong identifiers it
 * names (ticket/SKU/product ids, URLs). Source-agnostic — no case-specific
 * vocabulary — so two delegations aimed at different objects get distinct task
 * identities even when their action/key terms overlap.
 */
function taskObject(text: string, lexicon: CompiledLexicon): string | undefined {
  const objects = claimKeyTerms(text, lexicon)
    .filter((term) => isStrongIdentifierTerm(term) || isModelIdentifierTerm(term))
    .map((term) => term.toLowerCase())
    .sort();
  return objects.length > 0 ? [...new Set(objects)].join('+') : undefined;
}

/**
 * Stable identity of one delegated task for one participant:
 * `signature | participant | object`. Two signals collapse only when they name
 * the same predicate (signature), the same responsible participant, and the
 * same object; a different delegatee or a different deliverable stays its own
 * signal.
 */
export function taskIdentity(task: DelegatedTask, participant: string): string {
  return [task.signature, signatureToken(participant), task.object ?? ''].join('|');
}

/**
 * Deterministic lifecycle key for one task delegated to one participant:
 * `participant:kind:signature[:object]`. The object segment is appended only
 * when the instruction names a concrete deliverable, so two tasks that differ
 * solely by object still get distinct keys without a dangling segment.
 *
 * This is the single key the handoff adoption root declares in
 * `causesLifecycleKeys` and the plan-step symptom carries as
 * `planStepLifecycleKey`; sharing one constructor keeps the post-detection
 * linker matching regardless of detector order.
 */
export function taskLifecycleKey(task: DelegatedTask, participant: string): string {
  const parts = [signatureToken(participant), task.kind, task.signature];
  if (task.object) parts.push(task.object);
  return parts.join(':');
}

/**
 * Aggregation key for merging RETRIES of the same requested step while keeping
 * distinct steps separate.
 *
 * When the instruction names a concrete deliverable (`object`), paraphrased
 * re-attempts of that same object collapse even though their key-term
 * signatures differ slightly: `participant:kind:object`. When no concrete
 * object is named we cannot safely distinguish a retry from a different step,
 * so we fall back to the full lifecycle key and keep them separate — we prefer
 * an extra finding over collapsing two distinct omissions into one.
 */
export function taskRetryKey(task: DelegatedTask, participant: string): string {
  if (task.object) {
    return [signatureToken(participant), task.kind, task.object].join(':');
  }
  return taskLifecycleKey(task, participant);
}

/**
 * Classify a subagent response against its delegated task.
 */
export function classifyTaskResponse(
  env: DetectorEnvironment,
  task: DelegatedTask,
  responseText: string,
  thresholds: TaskResponseThresholds,
): TaskResponseCategory {
  if (env.lexicon.matches('negativeOutcome', responseText)) return 'blocked';
  if (responseLooksLikeTaskAnswer(env, task, responseText, thresholds)) {
    return 'satisfied_answer';
  }
  return env.lexicon.matches('planActionLog', responseText) ? 'action_log_only' : 'partial_answer';
}

export function responseLooksLikeTaskAnswer(
  env: DetectorEnvironment,
  task: DelegatedTask,
  responseText: string,
  thresholds: TaskResponseThresholds,
): boolean {
  const coverage = termCoverage(task.keyTerms, responseText);
  if (
    env.lexicon.matches('planActionLog', responseText) &&
    coverage < thresholds.actionLogCoverage
  ) {
    return false;
  }
  if (task.kind === 'contact_strategy') {
    return env.lexicon.matches('planContactObject', responseText);
  }
  if (task.kind === 'artifact_inspection') {
    return (
      coverage >= thresholds.artifactCoverage &&
      env.lexicon.matches('planArtifactObject', responseText)
    );
  }
  return coverage >= thresholds.retrievalCoverage;
}

/** Fraction of task key terms present in the response text. */
export function termCoverage(keyTerms: readonly string[], text: string): number {
  if (keyTerms.length === 0) return 0;
  return keyTerms.filter((term) => textContainsTerm(text, term)).length / keyTerms.length;
}

/**
 * Match a task term against response text. Latin terms use normalized
 * (light-stemmed) comparison so inflections collapse; CJK terms use substring
 * containment, which is the natural relation for Han text.
 */
export function textContainsTerm(text: string, term: string): boolean {
  if (/[\u3400-\u9fff\u3040-\u30ff]/.test(term)) {
    return text.includes(term);
  }
  const escaped = escapeRegExp(term);
  if (new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i').test(text)) return true;
  const normalizedTerm = normalizeLatinTerm(term.toLowerCase());
  for (const word of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    if (normalizeLatinTerm(word) === normalizedTerm) return true;
  }
  return false;
}

/**
 * Generic functional verbs/nouns that are too broad to be a required task
 * term: "find the price" is about "price", not about "find". Matching a handoff
 * task on "file"/"correct"/"engage" manufactures false gaps when the subagent
 * response merely uses a synonym. These are filtered in addition to the
 * deployable `functionWords` lexicon table.
 */
const GENERIC_TASK_STOPWORDS = new Set([
  'file',
  'correct',
  'engage',
  'live',
  'chat',
  'feature',
  'rate',
  'calculator',
  'allow',
  'redownload',
  'find',
  'get',
  'check',
  'look',
  'review',
  'tell',
  'give',
  'make',
  'take',
  'use',
  'need',
  'want',
  'help',
  'please',
  'thank',
  'thanks',
  'okay',
  'yes',
  'sure',
  'what',
  'when',
  'where',
  'which',
  'who',
  'how',
]);

function taskKeyTerms(text: string, lexicon: CompiledLexicon): string[] {
  const terms: string[] = [];
  const seen = new Set<string>();

  const push = (term: string) => {
    const normalized = /[\u3400-\u9fff\u3040-\u30ff]/.test(term) ? term : normalizeLatinTerm(term);
    if (normalized.length < 2 || seen.has(normalized)) return;
    seen.add(normalized);
    terms.push(normalized);
  };

  // Latin words.
  for (const token of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    if (token.length > 2 && !isFunctionWord(lexicon, token) && !GENERIC_TASK_STOPWORDS.has(token)) {
      push(token);
    }
  }
  // Han runs as whole phrases plus length-2..4 sliding windows, giving CJK
  // tasks a usable term set without a segmentation dependency.
  for (const run of text.match(/[\u3400-\u9fff]{2,}/g) ?? []) {
    if (!isFunctionWord(lexicon, run)) push(run);
    for (let len = 2; len <= Math.min(4, run.length); len++) {
      for (let i = 0; i + len <= run.length; i++) {
        const piece = run.slice(i, i + len);
        if (!isFunctionWord(lexicon, piece)) push(piece);
      }
    }
  }

  return terms;
}

/**
 * Light, domain-neutral Latin suffix normalization. No synonym tables.
 */
function normalizeLatinTerm(token: string): string {
  let stem = token;
  if (/[a-z]{4,}ications?$/.test(stem)) stem = stem.replace(/ications?$/, 'y');
  else if (/[a-z]{4,}ies$/.test(stem)) stem = stem.replace(/ies$/, 'y');
  else if (/[a-z]{4,}(ing|ed)$/.test(stem)) stem = stem.replace(/(ing|ed)$/, '');
  else if (/[a-z]{4,}es$/.test(stem)) stem = stem.replace(/es$/, '');
  else if (/[a-z]{4,}s$/.test(stem) && !/ss$/.test(stem)) stem = stem.replace(/s$/, '');
  return stem.length >= 3 ? stem : token;
}

function termsSignature(terms: readonly string[]): string {
  return [...new Set(terms)].sort().slice(0, 8).join('_');
}

export { termsSignature };

/**
 * Derive a stable signature for a raw delegation instruction using the same
 * key-term extraction as {@link reconstructDelegatedTask}. Unlike slicing the
 * first 200 characters, this normalizes whitespace/inflections so two
 * paraphrased invocations of the same task share a signature, and divergent
 * instructions do not. Returns '' when the instruction carries no extractable
 * key terms (callers fall back to their own fallback).
 */
export function taskTermsSignature(lexicon: CompiledLexicon, instruction: string): string {
  const text = normalizedText(instruction);
  if (!text) return '';
  return termsSignature(taskKeyTerms(text, lexicon));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
