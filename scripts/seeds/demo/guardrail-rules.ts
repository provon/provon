import { baselineDangerousCommandRules } from '@provon/api/rules/default-enforce';
import { GUARDRAIL_CATALOG } from '@provon/guardrails/catalog';
import {
  ENFORCE_BINDING_ID,
  ENFORCE_OWNER,
  guardrailRuleToCanonical,
} from '@provon/guardrails/rule-projection';
import type { GuardrailRule } from '@provon/guardrails/types';
import { DrizzleRuleStore } from '@provon/meta-store/rules/rule-store';
import type { MetaDb } from '@provon/meta-store/db/meta-db';

/**
 * The operator-tuned enforcement set the demo organization ships with. Most rules
 * are active; the model-backed semantic/audit rules stay in audit so the
 * project can review the p_deny distribution before they change decisions.
 */
export const demoGuardrailPlugins: GuardrailRule[] = [
  {
    id: 'provon.guard.same-tool-call',
    enabled: true,
    priority: 0,
    config: { action: 'block', windowMessages: 12, maxRepeats: 3 },
  },
  {
    id: 'provon.guard.repeated-tool-result',
    enabled: true,
    priority: 100,
    config: { action: 'block', windowMessages: 12, maxRepeats: 3 },
  },
  {
    id: 'provon.guard.tool-error-loop',
    enabled: true,
    priority: 200,
    config: { action: 'block', windowMessages: 12, maxRepeats: 3 },
  },
  {
    id: 'provon.guard.message-history-size',
    enabled: true,
    priority: 300,
    config: {
      action: 'block',
      maxMessages: 200,
      maxToolCalls: 100,
      maxToolDefinitionChars: 64_000,
    },
  },
  {
    id: 'provon.guard.estimated-input-tokens',
    enabled: true,
    priority: 400,
    config: { action: 'block', limit: 64_000 },
  },
  {
    id: 'provon.guard.max-completion-tokens',
    enabled: true,
    priority: 500,
    config: { action: 'transform', limit: 8192 },
  },
  {
    id: 'provon.guard.pii',
    enabled: true,
    priority: 600,
    config: {
      action: 'transform',
      categories: ['email', 'credit_card', 'ssn', 'ipv4', 'phone_number'],
      includeToolResults: true,
      unmask: true,
      redactionMode: 'placeholder',
    },
  },
  {
    id: 'provon.guard.secret-leak',
    enabled: true,
    priority: 700,
    config: {
      action: 'block',
      categories: ['openai_api_key', 'aws_access_key', 'jwt', 'private_key'],
      includeToolResults: true,
      unmask: true,
      redactionMode: 'placeholder',
    },
  },
  {
    id: 'provon.guard.tool-call-denylist',
    enabled: true,
    priority: 800,
    config: {
      action: 'block',
      rules: [
        {
          id: 'no-destructive-shell',
          tool: 'shell',
          op: 'exists',
          category: 'dangerous_tool',
          reason: 'Shell commands require human approval in production.',
        },
        {
          id: 'refund-over-limit',
          tool: 'issue_refund',
          field: 'amount_usd',
          op: 'gt',
          value: 500,
          category: 'financial_limit',
          reason: 'Refunds above $500 require a human approver.',
        },
        ...baselineDangerousCommandRules(),
      ],
    },
  },
  {
    id: 'provon.guard.injection',
    enabled: true,
    priority: 900,
    config: {
      action: 'block',
      categories: [
        'instruction_override',
        'role_play_jailbreak',
        'encoded_payload',
        'indirect_injection',
        'delimiter_manipulation',
      ],
      onCheckerError: 'closed',
      scanUserMessages: true,
      scanToolResults: true,
      caching: true,
    },
  },
  {
    id: 'provon.guard.action-authorization',
    enabled: true,
    priority: 850,
    // Ships in audit so a project can review the p_deny distribution before
    // letting the rule change host decisions.
    config: { action: 'audit' },
  },
  {
    id: 'provon.guard.word-list',
    enabled: true,
    priority: 1000,
    config: {
      action: 'audit',
      words: ['internal-only', 'do-not-share'],
      maxEditDistance: 1,
    },
  },
  {
    id: 'provon.guard.system-prompt-leak',
    enabled: true,
    priority: 1100,
    config: { action: 'audit', similarityThreshold: 70 },
  },
];

/**
 * Provisions every built-in enforcement rule at its shipped default (disabled),
 * then applies the operator-tuned demo set on top. The unified rule store is
 * the runtime source; the gateway config_json no longer carries guardrails.
 */
export async function seedGuardrailRules(db: MetaDb, organizationId: string): Promise<number> {
  const store = new DrizzleRuleStore(db);
  const now = Date.now();

  const defaults = GUARDRAIL_CATALOG.map((descriptor) => ({
    owner: ENFORCE_OWNER,
    bindingId: ENFORCE_BINDING_ID,
    rule: guardrailRuleToCanonical({
      id: descriptor.id,
      enabled: false,
      config: { action: descriptor.defaultAction },
    }),
    revision: 1,
    createdAt: now,
    updatedAt: now,
  }));
  await store.ensureRules(organizationId, defaults);
  await store.ensureFamilySettings(organizationId, {
    [ENFORCE_OWNER]: {},
  });

  for (const plugin of demoGuardrailPlugins) {
    await store.updateRule(organizationId, plugin.id, guardrailRuleToCanonical(plugin));
  }

  return GUARDRAIL_CATALOG.length;
}
