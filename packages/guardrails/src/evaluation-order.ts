import type { GuardrailRule } from './types.js';

/**
 * Engine-owned evaluation order for configurations that omit an explicit
 * priority. Non-model checks run first — budgets, output contracts, tool
 * governance, read-only detections and redaction — so model reviews only ever
 * see redacted content. Model reviews run last.
 */
const NON_MODEL_ORDER = [
  'provon.guard.estimated-input-tokens',
  'provon.guard.message-history-size',
  'provon.guard.max-completion-tokens',
  'provon.guard.structured-output',
  'provon.guard.tool-arguments',
  'provon.guard.tool-call-denylist',
  'provon.guard.same-tool-call',
  'provon.guard.repeated-tool-result',
  'provon.guard.tool-error-loop',
  'provon.guard.system-prompt-leak',
  'provon.guard.pii',
  'provon.guard.secret-leak',
  'provon.guard.word-list',
] as const;

const MODEL_ORDER = [
  'provon.guard.semantic',
  'provon.guard.injection',
  'provon.guard.content-safety',
] as const;

/**
 * Numeric defaults leave room for an explicit priority to interleave with the
 * engine order. They are an implementation detail; callers only observe the
 * resulting ordering.
 */
const DEFAULT_PRIORITY = new Map<string, number>([
  ...NON_MODEL_ORDER.map((id, index) => [id, 1000 - index * 10] as const),
  ...MODEL_ORDER.map((id, index) => [id, 700 - index * 10] as const),
]);

/** Explicit finite priority wins; otherwise the rule's engine slot applies. */
export function guardrailRulePriority(rule: Pick<GuardrailRule, 'id' | 'priority'>): number {
  if (rule.priority !== undefined && Number.isFinite(rule.priority)) return rule.priority;
  return DEFAULT_PRIORITY.get(rule.id) ?? 0;
}

/** Higher priority first, with a stable rule-id tie-break. */
export function compareGuardrailRules(
  a: Pick<GuardrailRule, 'id' | 'priority'>,
  b: Pick<GuardrailRule, 'id' | 'priority'>,
): number {
  return guardrailRulePriority(b) - guardrailRulePriority(a) || a.id.localeCompare(b.id);
}
