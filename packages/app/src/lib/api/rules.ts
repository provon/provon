/**
 * Unified Rules API client.
 *
 * Both rule families (enforcement guardrail plugins and diagnosis families)
 * live behind `/v1/projects/:projectId/rules`. The wire DTOs stay native to
 * each owning domain package; this module only describes the document and
 * patch envelopes the Rules routes return.
 */
import type { GuardrailConfig, GuardrailRule } from '@provon/guardrails/types';
import type {
  DiagnosticRule,
  DiagnosticRuleConfiguration,
} from '@provon/diagnostics/rules/definitions';
import { ApiError } from './errors';
import type { ApiClient } from './client';

export type { GuardrailConfig, GuardrailRule, DiagnosticRule, DiagnosticRuleConfiguration };

export type RuleOwner = 'enforcement' | 'diagnosis' | (string & {});

/** `GET /rules` document: the two native family views. */
export interface RulesDocument {
  enforcement: {
    settings: GuardrailConfig;
    rules: GuardrailRule[];
  };
  diagnosis: {
    rules: DiagnosticRule[];
  };
}

/** `GET /rules/:ruleId` envelope. */
export interface RuleRevisionView {
  owner: RuleOwner;
  revision: number;
  rule: GuardrailRule | DiagnosticRule | Record<string, unknown>;
}

/** `PATCH /rules/:ruleId` body for the enforcement owner. */
export interface EnforcementRulePatch {
  enabled?: boolean;
  priority?: number | null;
  config?: Record<string, unknown>;
  recordDestination?: 'trace' | 'finding';
  expectedRevision?: number;
}

/** `PATCH /rules/:ruleId` body for the diagnosis owner. */
export interface DiagnosisRulePatch {
  status?: 'enabled' | 'disabled';
  configuration?: DiagnosticRuleConfiguration;
  expectedRevision?: number;
}

export type RulePatch = EnforcementRulePatch | DiagnosisRulePatch;

/** `PATCH /rules/:ruleId` response envelope. */
export type PatchedRule =
  | { revision: number; rule: GuardrailRule }
  | { revision: number; rule: DiagnosticRule };

/** `PUT /rules/family-settings/enforcement` response. */
export interface EnforcementSettingsResponse {
  owner: 'enforcement';
  settings: GuardrailConfig;
}

export function getRulesDocument(client: ApiClient): Promise<RulesDocument> {
  return client.get<RulesDocument>('/rules');
}

/**
 * List one family's rules. Without an owner the full document is returned;
 * with an owner the matching native rule array is projected.
 */
export function listRules(client: ApiClient, owner: 'enforcement'): Promise<GuardrailRule[]>;
export function listRules(client: ApiClient, owner: 'diagnosis'): Promise<DiagnosticRule[]>;
export function listRules(client: ApiClient): Promise<RulesDocument>;
export function listRules(
  client: ApiClient,
  owner?: 'enforcement' | 'diagnosis',
): Promise<GuardrailRule[] | DiagnosticRule[] | RulesDocument> {
  return getRulesDocument(client).then((document) => {
    if (owner === 'enforcement') return document.enforcement.rules;
    if (owner === 'diagnosis') return document.diagnosis.rules;
    return document;
  });
}

export function getRule(client: ApiClient, ruleId: string): Promise<RuleRevisionView> {
  return client.get<RuleRevisionView>(`/rules/${encodeURIComponent(ruleId)}`);
}

export function patchRule(
  client: ApiClient,
  ruleId: string,
  patch: EnforcementRulePatch,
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

export function saveEnforcementSettings(
  client: ApiClient,
  settings: GuardrailConfig,
): Promise<EnforcementSettingsResponse> {
  return client.put<EnforcementSettingsResponse>('/rules/family-settings/enforcement', settings);
}

export function resetRules(client: ApiClient): Promise<RulesDocument> {
  return client.post<RulesDocument>('/rules/reset');
}

/** Whether a failed PATCH is an optimistic-concurrency revision conflict. */
export function isRulesRevisionConflict(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'RULE_REVISION_CONFLICT';
}
