import type { GuardrailProfile, GuardrailProfileEntry } from '@provon/guardrails/profile';
import type { GuardrailRuleId } from './guardrail-rules';

export interface GuardrailProfileRuleChange {
  rule: GuardrailRuleId;
  before: GuardrailProfileEntry;
  after: GuardrailProfileEntry;
  actionChanged: boolean;
  enabledChanged: boolean;
  changedParamKeys: string[];
}

export interface GuardrailProfileDiff {
  added: GuardrailProfileEntry[];
  updated: GuardrailProfileRuleChange[];
  unchanged: GuardrailProfileEntry[];
  removed: GuardrailProfileEntry[];
  modeChanged: boolean;
  beforeMode: GuardrailProfile['mode'];
  afterMode: GuardrailProfile['mode'];
  parallelChecksChanged: boolean;
}

/** Compares two profiles by rule type; Workbench previews use the result. */
export function diffGuardrailProfiles(
  current: GuardrailProfile,
  incoming: GuardrailProfile,
): GuardrailProfileDiff {
  const currentByRule = new Map(current.rules.map((entry) => [entry.rule, entry]));
  const incomingByRule = new Map(incoming.rules.map((entry) => [entry.rule, entry]));

  const added: GuardrailProfileEntry[] = [];
  const updated: GuardrailProfileRuleChange[] = [];
  const unchanged: GuardrailProfileEntry[] = [];

  for (const entry of incoming.rules) {
    const before = currentByRule.get(entry.rule);
    if (!before) {
      added.push(entry);
      continue;
    }
    const actionChanged = before.action !== entry.action;
    const enabledChanged = before.enabled !== entry.enabled;
    const changedParamKeys = changedParams(before.params, entry.params);
    if (!actionChanged && !enabledChanged && changedParamKeys.length === 0) {
      unchanged.push(entry);
      continue;
    }
    updated.push({
      rule: entry.rule,
      before,
      after: entry,
      actionChanged,
      enabledChanged,
      changedParamKeys,
    });
  }

  const removed = current.rules.filter((entry) => !incomingByRule.has(entry.rule));

  return {
    added,
    updated,
    unchanged,
    removed,
    modeChanged: current.mode !== incoming.mode,
    beforeMode: current.mode,
    afterMode: incoming.mode,
    parallelChecksChanged: Boolean(current.parallelChecks) !== Boolean(incoming.parallelChecks),
  };
}

export function guardrailProfileEntry(
  profile: GuardrailProfile,
  rule: GuardrailRuleId,
): GuardrailProfileEntry | null {
  return profile.rules.find((entry) => entry.rule === rule) ?? null;
}

export function changedParams(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): string[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys].filter((key) => canonicalJson(before[key]) !== canonicalJson(after[key])).sort();
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, entry]) => entry !== undefined)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, entry]) => [key, sortValue(entry)]),
    );
  }
  return value;
}
