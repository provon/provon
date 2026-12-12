import {
  GUARDRAIL_PROFILE_SCHEMA,
  type GuardrailProfile,
  type GuardrailProfileEntry,
} from '@provon/guardrails/profile';

/**
 * The single deterministic rule the onboarding path creates. It needs no
 * checker model or provider key, so a new project can block a concrete phrase
 * and verify the loop immediately.
 */
export const FIRST_RULE_TERM = 'confidential';

/** Split the free-form term field on commas, semicolons and line breaks. */
export function parsePolicyTerms(raw: string): string[] {
  const seen = new Set<string>();
  for (const part of raw.split(/[\n,;]+/)) {
    const term = part.trim();
    if (term) seen.add(term);
  }
  return [...seen];
}

/** Read the configured word_list terms from a profile, whatever shape stored. */
export function existingWordTerms(profile: GuardrailProfile | null): string[] {
  const entry = profile?.rules.find((rule) => rule.rule === 'word_list');
  const words = entry?.params?.words;
  if (Array.isArray(words)) return words.map((word) => String(word).trim()).filter(Boolean);
  if (typeof words === 'string') return parsePolicyTerms(words);
  return [];
}

/**
 * Merge one enabled blocking word_list rule into the current profile without
 * touching the project's other rules or its global mode. Mode is an
 * independent setting owned by the Guardrails page: adding a rule must never
 * silently promote an audit/off project to enforce. A missing profile (new
 * project) defaults to enforce so the golden path blocks immediately.
 *
 * The configured fuzzy edit distance survives the merge; only a project
 * without a valid value gets the default.
 */
export function withFirstWordListRule(
  profile: GuardrailProfile | null,
  terms: readonly string[],
): GuardrailProfile {
  const existingWordList = profile?.rules.find((rule) => rule.rule === 'word_list');
  const entry: GuardrailProfileEntry = {
    rule: 'word_list',
    enabled: true,
    action: 'block',
    params: {
      words: [...terms],
      maxEditDistance: configuredMaxEditDistance(existingWordList),
    },
  };
  return {
    schema: GUARDRAIL_PROFILE_SCHEMA,
    mode: profile?.mode ?? 'enforce',
    ...(profile?.parallelChecks === undefined ? {} : { parallelChecks: profile.parallelChecks }),
    ...(profile?.onEvaluationFailure === undefined
      ? {}
      : { onEvaluationFailure: profile.onEvaluationFailure }),
    rules: [...(profile?.rules ?? []).filter((rule) => rule.rule !== 'word_list'), entry],
  };
}

/** 0/1/2 are the values the guardrail configuration accepts. */
function configuredMaxEditDistance(entry: GuardrailProfileEntry | undefined): number {
  const value = entry?.params.maxEditDistance;
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 2
    ? value
    : 1;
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
