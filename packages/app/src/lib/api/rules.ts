/**
 * Unified Rules API client.
 *
 * All three rule families (guardrail plugins, diagnosis families, and memory
 * extraction rules) live behind `/v1/projects/:projectId/rules`. The wire DTOs
 * stay native to each owning domain package; this module only describes the
 * document and patch envelopes the Rules routes return.
 */
import type { GuardrailConfig, GuardrailRule } from '@provon/guardrails/types';
import type {
  DiagnosticRule,
  DiagnosticRuleConfiguration,
} from '@provon/diagnostics/rules/definitions';
import type { MemoryRule, MemoryRuleConfiguration } from '@provon/memory';
import { ApiError } from './errors';
import type { ApiClient } from './client';

export type {
  GuardrailConfig,
  GuardrailRule,
  DiagnosticRule,
  DiagnosticRuleConfiguration,
  MemoryRule,
  MemoryRuleConfiguration,
};

export type RuleOwner = 'guardrails' | 'diagnosis' | 'memory' | (string & {});

/** `GET /rules` document: the three native family views. */
export interface RulesDocument {
  guardrails: {
    settings: GuardrailConfig;
    rules: GuardrailRule[];
  };
  diagnosis: {
    rules: DiagnosticRule[];
  };
  memory: {
    rules: MemoryRule[];
  };
}

/** `GET /rules/:ruleId` envelope. */
export interface RuleRevisionView {
  owner: RuleOwner;
  revision: number;
  rule: GuardrailRule | DiagnosticRule | Record<string, unknown>;
}

/** `PATCH /rules/:ruleId` body for the guardrails owner. */
export interface GuardrailRulePatch {
  enabled?: boolean;
  priority?: number | null;
  config?: Record<string, unknown>;
  expectedRevision?: number;
}

/** `PATCH /rules/:ruleId` body for the diagnosis owner. */
export interface DiagnosisRulePatch {
  status?: 'enabled' | 'disabled';
  configuration?: DiagnosticRuleConfiguration;
  expectedRevision?: number;
}

/** `PATCH /rules/:ruleId` body for the memory owner. */
export interface MemoryRulePatch {
  status?: 'enabled' | 'disabled';
  configuration?: Partial<MemoryRuleConfiguration>;
  expectedRevision?: number;
}

export type RulePatch = GuardrailRulePatch | DiagnosisRulePatch | MemoryRulePatch;

/** `PATCH /rules/:ruleId` response envelope. */
export type PatchedRule =
  | { revision: number; rule: GuardrailRule }
  | { revision: number; rule: DiagnosticRule }
  | { revision: number; rule: MemoryRule };

/** `PUT /rules/family-settings/guardrails` response. */
export interface GuardrailSettingsResponse {
  owner: 'guardrails';
  settings: GuardrailConfig;
}

export function getRulesDocument(client: ApiClient): Promise<RulesDocument> {
  return client.get<RulesDocument>('/rules');
}

/**
 * List one family's rules. Without an owner the full document is returned;
 * with an owner the matching native rule array is projected.
 */
export function listRules(client: ApiClient, owner: 'guardrails'): Promise<GuardrailRule[]>;
export function listRules(client: ApiClient, owner: 'diagnosis'): Promise<DiagnosticRule[]>;
export function listRules(client: ApiClient, owner: 'memory'): Promise<MemoryRule[]>;
export function listRules(client: ApiClient): Promise<RulesDocument>;
export function listRules(
  client: ApiClient,
  owner?: 'guardrails' | 'diagnosis' | 'memory',
): Promise<GuardrailRule[] | DiagnosticRule[] | MemoryRule[] | RulesDocument> {
  return getRulesDocument(client).then((document) => {
    if (owner === 'guardrails') return document.guardrails.rules;
    if (owner === 'diagnosis') return document.diagnosis.rules;
    if (owner === 'memory') return document.memory.rules;
    return document;
  });
}

export function getRule(client: ApiClient, ruleId: string): Promise<RuleRevisionView> {
  return client.get<RuleRevisionView>(`/rules/${encodeURIComponent(ruleId)}`);
}

export function patchRule(
  client: ApiClient,
  ruleId: string,
  patch: GuardrailRulePatch,
): Promise<{ revision: number; rule: GuardrailRule }>;
export function patchRule(
  client: ApiClient,
  ruleId: string,
  patch: DiagnosisRulePatch,
): Promise<{ revision: number; rule: DiagnosticRule }>;
export function patchRule(
  client: ApiClient,
  ruleId: string,
  patch: RulePatch,
): Promise<PatchedRule> {
  return client.patch<PatchedRule>(`/rules/${encodeURIComponent(ruleId)}`, patch);
}

/**
 * Memory rules carry a partial configuration and a status toggle whose wire
 * shape overlaps diagnosis; a dedicated function keeps the return type exact.
 */
export function patchMemoryRule(
  client: ApiClient,
  ruleId: string,
  patch: MemoryRulePatch,
): Promise<{ revision: number; rule: MemoryRule }> {
  return client.patch<{ revision: number; rule: MemoryRule }>(
    `/rules/${encodeURIComponent(ruleId)}`,
    patch,
  );
}

export function saveGuardrailSettings(
  client: ApiClient,
  settings: GuardrailConfig,
): Promise<GuardrailSettingsResponse> {
  return client.put<GuardrailSettingsResponse>('/rules/family-settings/guardrails', settings);
}

export function resetRules(client: ApiClient): Promise<RulesDocument> {
  return client.post<RulesDocument>('/rules/reset');
}

/** Whether a failed PATCH is an optimistic-concurrency revision conflict. */
export function isRulesRevisionConflict(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'RULE_REVISION_CONFLICT';
}
