/**
 * Unified Rules API client.
 *
 * The three rule families — Enforce (guardrails), Guide (guides), and
 * Learn (memory extraction) — live behind `/v1/projects/:projectId/rules`. The
 * wire DTOs stay native to each owning domain package; this module only
 * describes the document and patch envelopes the Rules routes return.
 */
import type { GuardrailConfig, GuardrailRule } from '@provon/guardrails/types';
import type { Guide, GuideConfiguration } from '@provon/guides/definitions';
import type { MemoryRule, MemoryRuleConfiguration } from '@provon/memory';
import { ApiError } from './errors';
import type { ApiClient } from './client';

export type {
  GuardrailConfig,
  GuardrailRule,
  Guide,
  GuideConfiguration,
  MemoryRule,
  MemoryRuleConfiguration,
};

export type RuleOwner = 'enforce' | 'guide' | 'learn' | (string & {});

/** `GET /rules` document: the three family views keyed by guarantee. */
export interface RulesDocument {
  enforce: {
    settings: GuardrailConfig;
    rules: GuardrailRule[];
  };
  guide: {
    rules: Guide[];
  };
  learn: {
    rules: MemoryRule[];
  };
}

/** `GET /rules/:ruleId` envelope. */
export interface RuleRevisionView {
  owner: RuleOwner;
  revision: number;
  rule: GuardrailRule | Guide | Record<string, unknown>;
}

/** `PATCH /rules/:ruleId` body for the enforce family. */
export interface EnforceRulePatch {
  enabled?: boolean;
  priority?: number | null;
  config?: Record<string, unknown>;
  expectedRevision?: number;
}

/** `PATCH /rules/:ruleId` body for the guide family. */
export interface GuidePatch {
  status?: 'enabled' | 'disabled';
  configuration?: GuideConfiguration;
  expectedRevision?: number;
}

/** `PATCH /rules/:ruleId` body for the learn family. */
export interface LearnRulePatch {
  status?: 'enabled' | 'disabled';
  configuration?: Partial<MemoryRuleConfiguration>;
  expectedRevision?: number;
}

export type RulePatch = EnforceRulePatch | GuidePatch | LearnRulePatch;

/** `PATCH /rules/:ruleId` response envelope. */
export type PatchedRule =
  | { revision: number; rule: GuardrailRule }
  | { revision: number; rule: Guide }
  | { revision: number; rule: MemoryRule };

/** `PUT /rules/family-settings/enforce` response. */
export interface EnforceSettingsResponse {
  owner: 'enforce';
  settings: GuardrailConfig;
}

export function getRulesDocument(client: ApiClient): Promise<RulesDocument> {
  return client.get<RulesDocument>('/rules');
}

/**
 * List one family's rules. Without an owner the full document is returned;
 * with an owner the matching native rule array is projected.
 */
export function listRules(client: ApiClient, owner: 'enforce'): Promise<GuardrailRule[]>;
export function listRules(client: ApiClient, owner: 'guide'): Promise<Guide[]>;
export function listRules(client: ApiClient, owner: 'learn'): Promise<MemoryRule[]>;
export function listRules(client: ApiClient): Promise<RulesDocument>;
export function listRules(
  client: ApiClient,
  owner?: 'enforce' | 'guide' | 'learn',
): Promise<GuardrailRule[] | Guide[] | MemoryRule[] | RulesDocument> {
  return getRulesDocument(client).then((document) => {
    if (owner === 'enforce') return document.enforce.rules;
    if (owner === 'guide') return document.guide.rules;
    if (owner === 'learn') return document.learn.rules;
    return document;
  });
}

export function getRule(client: ApiClient, ruleId: string): Promise<RuleRevisionView> {
  return client.get<RuleRevisionView>(`/rules/${encodeURIComponent(ruleId)}`);
}

export function patchRule(
  client: ApiClient,
  ruleId: string,
  patch: EnforceRulePatch,
): Promise<{ revision: number; rule: GuardrailRule }>;
export function patchRule(
  client: ApiClient,
  ruleId: string,
  patch: GuidePatch,
): Promise<{ revision: number; rule: Guide }>;
export function patchRule(
  client: ApiClient,
  ruleId: string,
  patch: RulePatch,
): Promise<PatchedRule> {
  return client.patch<PatchedRule>(`/rules/${encodeURIComponent(ruleId)}`, patch);
}

/**
 * Learn rules carry a partial configuration and a status toggle whose wire
 * shape overlaps guide; a dedicated function keeps the return type exact.
 */
export function patchLearnRule(
  client: ApiClient,
  ruleId: string,
  patch: LearnRulePatch,
): Promise<{ revision: number; rule: MemoryRule }> {
  return client.patch<{ revision: number; rule: MemoryRule }>(
    `/rules/${encodeURIComponent(ruleId)}`,
    patch,
  );
}

export function saveEnforceSettings(
  client: ApiClient,
  settings: GuardrailConfig,
): Promise<EnforceSettingsResponse> {
  return client.put<EnforceSettingsResponse>('/rules/family-settings/enforce', settings);
}

export function resetRules(client: ApiClient): Promise<RulesDocument> {
  return client.post<RulesDocument>('/rules/reset');
}

/** `POST /rules` body that creates a custom guide. */
export interface CreateGuidePatch {
  owner: 'guide';
  configuration: {
    title: string;
    instruction: string;
    include?: string[];
    exclude?: string[];
  };
}

export function createGuide(
  client: ApiClient,
  configuration: CreateGuidePatch['configuration'],
): Promise<{ revision: number; rule: Guide }> {
  return client.post<{ revision: number; rule: Guide }>('/rules', {
    owner: 'guide',
    configuration,
  });
}

export function deleteGuide(client: ApiClient, ruleId: string): Promise<void> {
  return client.delete<void>(`/rules/${encodeURIComponent(ruleId)}`);
}

/** Whether a failed PATCH is an optimistic-concurrency revision conflict. */
export function isRulesRevisionConflict(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'RULE_REVISION_CONFLICT';
}
