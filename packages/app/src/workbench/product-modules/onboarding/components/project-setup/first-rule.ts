import { GUARDRAIL_PLUGIN_IDS } from '@provon/guardrails/catalog';
import type { GuardrailRule } from '@provon/guardrails/types';

/**
 * The single deterministic rule the onboarding path creates. It needs no
 * checker model or provider key, so a new project can block a concrete phrase
 * and verify the loop immediately.
 */
export const FIRST_RULE_TERM = 'confidential';

export const FIRST_WORD_LIST_PLUGIN_ID = GUARDRAIL_PLUGIN_IDS.word_list;

/** Split the free-form term field on commas, semicolons and line breaks. */
export function parsePolicyTerms(raw: string): string[] {
  const seen = new Set<string>();
  for (const part of raw.split(/[\n,;]+/)) {
    const term = part.trim();
    if (term) seen.add(term);
  }
  return [...seen];
}

/** Locate the unified Rules document's word-list plugin row. */
export function firstWordListRule(rules: readonly GuardrailRule[]): GuardrailRule | undefined {
  return rules.find((rule) => rule.id === FIRST_WORD_LIST_PLUGIN_ID);
}

/** Read the configured word_list terms from a native plugin config. */
export function existingWordTerms(rule: GuardrailRule | null | undefined): string[] {
  const words = rule?.config?.words;
  if (Array.isArray(words)) {
    return words.map((word) => String(word).trim()).filter(Boolean);
  }
  if (typeof words === 'string') return parsePolicyTerms(words);
  return [];
}

/** 0/1/2 are the values the guardrail configuration accepts. */
export function configuredMaxEditDistance(rule: GuardrailRule | null | undefined): number {
  const value = rule?.config?.maxEditDistance;
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 2
    ? value
    : 1;
}

/**
 * Build the full native plugin config for the first rule. The fuzzy edit
 * distance survives the merge; only a rule without a valid value gets the
 * default. Other plugin config keys are carried through untouched.
 */
export function firstWordListConfig(
  rule: GuardrailRule | null | undefined,
  terms: readonly string[],
): Record<string, unknown> {
  return {
    ...(rule?.config ?? {}),
    action: 'block',
    words: [...terms],
    maxEditDistance: configuredMaxEditDistance(rule),
  };
}

/** Dry-run profile entry shape accepted by the guardrail test endpoint. */
export function firstRuleDryRunRules(
  terms: readonly string[],
  maxEditDistance: number,
): Array<{
  rule: 'word_list';
  enabled: true;
  action: 'block';
  params: { words: string[]; maxEditDistance: number };
}> {
  return [
    {
      rule: 'word_list',
      enabled: true,
      action: 'block',
      params: { words: [...terms], maxEditDistance },
    },
  ];
}

/** A realistic tool-call sample that contains the configured term. */
export function firstRuleSample(term: string): {
  toolName: string;
  arguments: Record<string, string>;
} {
  return {
    toolName: 'send_email',
    arguments: {
      to: 'team@example.com',
      subject: 'Project update',
      body: `Please keep the ${term} draft inside the team.`,
    },
  };
}
