import {
  GUARDRAIL_ACTIONS,
  type GuardrailRule,
  type GuardrailAction,
  type GuardrailDirection,
} from './types.js';
import { guardrailDirectionEnabled } from './rule-params.js';

/** Lightweight identities and capabilities; evaluator registration is kept separate. */
export type GuardrailKind =
  | 'sensitive'
  | 'tool_governance'
  | 'action_authorization'
  | 'request_budget'
  | 'word_list'
  | 'system_prompt_leakage'
  | 'semantic'
  | 'injection'
  | 'content_safety'
  | 'structured_output';

export interface GuardrailDescriptor {
  id: string;
  rule: GuardrailRuleId;
  kind: GuardrailKind;
  /** Exchange directions the rule is structurally able to inspect. */
  directions: readonly GuardrailDirection[];
  /** Actions the rule can actually execute; validated at settings write time. */
  actions: readonly GuardrailAction[];
  /** Action applied when a project enables the rule without an explicit choice. */
  defaultAction: GuardrailAction;
  /** Set on sensitive-content rules so the stream scanner can pick detectors. */
  contentKind?: 'pii' | 'secret';
  /** Set on rules a local agent PreToolUse hook evaluates before execution. */
  agentHooks?: boolean;
}

const INPUT_ONLY: readonly GuardrailDirection[] = ['input'];
const OUTPUT_ONLY: readonly GuardrailDirection[] = ['output'];
const BOTH_DIRECTIONS: readonly GuardrailDirection[] = ['input', 'output'];
const OBSERVE_OR_BLOCK: readonly GuardrailAction[] = ['audit', 'block'];

/**
 * The single source of truth for built-in rule identities and capabilities.
 * Execution steps are registered separately in checks.ts; algorithm choice is
 * not a catalog-level scheduling policy.
 */
export const GUARDRAIL_CATALOG = [
  {
    id: 'provon.guard.pii',
    rule: 'pii',
    defaultAction: 'transform',
    kind: 'sensitive',
    directions: BOTH_DIRECTIONS,
    actions: GUARDRAIL_ACTIONS,
    contentKind: 'pii',
    agentHooks: true,
  },
  {
    id: 'provon.guard.secret-leak',
    rule: 'secret_leak',
    defaultAction: 'block',
    kind: 'sensitive',
    directions: BOTH_DIRECTIONS,
    actions: GUARDRAIL_ACTIONS,
    contentKind: 'secret',
    agentHooks: true,
  },
  {
    id: 'provon.guard.estimated-input-tokens',
    rule: 'estimated_input_tokens',
    defaultAction: 'block',
    kind: 'request_budget',
    directions: INPUT_ONLY,
    actions: OBSERVE_OR_BLOCK,
  },
  {
    id: 'provon.guard.same-tool-call',
    rule: 'same_tool_call',
    defaultAction: 'block',
    kind: 'tool_governance',
    directions: INPUT_ONLY,
    actions: OBSERVE_OR_BLOCK,
  },
  {
    id: 'provon.guard.repeated-tool-result',
    rule: 'repeated_tool_result',
    defaultAction: 'block',
    kind: 'tool_governance',
    directions: INPUT_ONLY,
    actions: OBSERVE_OR_BLOCK,
  },
  {
    id: 'provon.guard.tool-error-loop',
    rule: 'tool_error_loop',
    defaultAction: 'block',
    kind: 'tool_governance',
    directions: INPUT_ONLY,
    actions: OBSERVE_OR_BLOCK,
  },
  {
    id: 'provon.guard.tool-call-denylist',
    rule: 'tool_call_denylist',
    defaultAction: 'block',
    kind: 'tool_governance',
    directions: BOTH_DIRECTIONS,
    actions: OBSERVE_OR_BLOCK,
    agentHooks: true,
  },
  {
    id: 'provon.guard.action-authorization',
    rule: 'action_authorization',
    defaultAction: 'audit',
    kind: 'action_authorization',
    directions: OUTPUT_ONLY,
    actions: OBSERVE_OR_BLOCK,
    agentHooks: true,
  },
  {
    id: 'provon.guard.message-history-size',
    rule: 'message_history_size',
    defaultAction: 'block',
    kind: 'request_budget',
    directions: INPUT_ONLY,
    actions: OBSERVE_OR_BLOCK,
  },
  {
    id: 'provon.guard.max-completion-tokens',
    rule: 'max_completion_tokens',
    defaultAction: 'transform',
    kind: 'request_budget',
    directions: INPUT_ONLY,
    actions: ['audit', 'block', 'transform'],
  },
  {
    id: 'provon.guard.word-list',
    rule: 'word_list',
    defaultAction: 'block',
    kind: 'word_list',
    directions: BOTH_DIRECTIONS,
    actions: GUARDRAIL_ACTIONS,
    agentHooks: true,
  },
  {
    id: 'provon.guard.system-prompt-leak',
    rule: 'system_prompt_leakage',
    defaultAction: 'audit',
    kind: 'system_prompt_leakage',
    directions: OUTPUT_ONLY,
    actions: OBSERVE_OR_BLOCK,
  },
  {
    id: 'provon.guard.injection',
    rule: 'injection',
    defaultAction: 'block',
    kind: 'injection',
    directions: INPUT_ONLY,
    actions: OBSERVE_OR_BLOCK,
  },
  {
    id: 'provon.guard.semantic',
    rule: 'semantic',
    defaultAction: 'audit',
    kind: 'semantic',
    directions: BOTH_DIRECTIONS,
    actions: OBSERVE_OR_BLOCK,
    agentHooks: true,
  },
  {
    id: 'provon.guard.content-safety',
    rule: 'content_safety',
    defaultAction: 'block',
    kind: 'content_safety',
    directions: BOTH_DIRECTIONS,
    actions: OBSERVE_OR_BLOCK,
  },
  {
    id: 'provon.guard.structured-output',
    rule: 'structured_output',
    defaultAction: 'audit',
    kind: 'structured_output',
    directions: OUTPUT_ONLY,
    actions: OBSERVE_OR_BLOCK,
  },
  {
    id: 'provon.guard.tool-arguments',
    rule: 'tool_arguments',
    defaultAction: 'audit',
    kind: 'tool_governance',
    directions: OUTPUT_ONLY,
    actions: OBSERVE_OR_BLOCK,
  },
] as const satisfies readonly GuardrailDescriptor[];

const DESCRIPTOR_BY_ID = new Map<string, GuardrailDescriptor>(
  GUARDRAIL_CATALOG.map((descriptor) => [descriptor.id, descriptor]),
);

export function guardrailDescriptor(pluginId: string): GuardrailDescriptor | null {
  return DESCRIPTOR_BY_ID.get(pluginId) ?? null;
}

export function sensitiveGuardrailDescriptors(): readonly GuardrailDescriptor[] {
  return GUARDRAIL_CATALOG.filter((descriptor) => descriptor.kind === 'sensitive');
}

/** Rules a local agent PreToolUse hook evaluates before executing a tool call. */
export function agentHookGuardrailDescriptors(): readonly GuardrailDescriptor[] {
  return GUARDRAIL_CATALOG.filter(
    (descriptor) => 'agentHooks' in descriptor && descriptor.agentHooks === true,
  );
}

/**
 * Whether a configured plugin can evaluate in the given direction. Mirrors the
 * previous support check but derives the answer from the descriptor table and
 * still honors per-plugin `directions`/`direction` config overrides.
 */
export function supportsGuardrailDirection(
  plugin: GuardrailRule,
  direction: GuardrailDirection,
): boolean {
  const descriptor = guardrailDescriptor(plugin.id);
  if (!plugin.enabled || !descriptor) return false;
  if (!descriptor.directions.includes(direction)) return false;
  return guardrailDirectionEnabled(plugin.config, direction);
}

/**
 * Validates one guardrail plugin's action and direction configuration. Called
 * at every settings write path (whole-config normalization and the management
 * form/JSON normalizers) so an invalid rule is a 400 rather than a request-time
 * surprise. Non-guardrail plugin ids are ignored.
 */
export function assertGuardrailPluginAction(
  pluginId: string,
  config: Record<string, unknown> | undefined,
): void {
  const descriptor = guardrailDescriptor(pluginId);
  if (!descriptor) return;
  const action = config?.action;
  if (action === undefined) return;
  if (typeof action !== 'string' || !GUARDRAIL_ACTIONS.includes(action as GuardrailAction)) {
    throw new Error(
      `guardrail ${pluginId} action must be one of ${GUARDRAIL_ACTIONS.join(', ')}, got ${JSON.stringify(action)}`,
    );
  }
  if (!descriptor.actions.includes(action as GuardrailAction)) {
    throw new Error(
      `guardrail ${pluginId} does not support action '${action}'; supported actions: ${descriptor.actions.join(', ')}`,
    );
  }
}

export type GuardrailRuleId =
  | 'pii'
  | 'secret_leak'
  | 'estimated_input_tokens'
  | 'same_tool_call'
  | 'repeated_tool_result'
  | 'tool_error_loop'
  | 'tool_call_denylist'
  | 'action_authorization'
  | 'message_history_size'
  | 'max_completion_tokens'
  | 'word_list'
  | 'system_prompt_leakage'
  | 'injection'
  | 'semantic'
  | 'content_safety'
  | 'structured_output'
  | 'tool_arguments';
export const GUARDRAIL_PLUGIN_IDS: Readonly<Record<GuardrailRuleId, string>> = Object.fromEntries(
  GUARDRAIL_CATALOG.map((rule) => [rule.rule, rule.id]),
) as Record<GuardrailRuleId, string>;
export const GUARDRAIL_RULES_BY_PLUGIN_ID: Readonly<Record<string, GuardrailRuleId>> =
  Object.fromEntries(GUARDRAIL_CATALOG.map((rule) => [rule.id, rule.rule])) as Record<
    string,
    GuardrailRuleId
  >;
export const GUARDRAIL_PLUGIN_ID_LIST = GUARDRAIL_CATALOG.map((rule) => rule.id);
