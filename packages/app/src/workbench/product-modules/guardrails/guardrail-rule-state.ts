/**
 * Editable state for one guardrail rule plus the tool-call deny-condition draft
 * format used by the configuration form.
 *
 * The state stays forgiving while editing; the settings endpoint performs
 * strict validation when the page saves.
 */

import type { GuardrailAction, GuardrailRuleDef } from './guardrail-rules';

export interface RuleState {
  enabled: boolean;
  action: GuardrailAction;
  params: Record<string, number | string | boolean | string[]>;
  /** Where rule hits are recorded; the saved rule omits this for `trace`. */
  recordDestination: 'trace' | 'finding';
}

export type ToolCallDenylistOperator =
  | 'exists'
  | 'not_exists'
  | 'eq'
  | 'neq'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'contains'
  | 'not_contains'
  | 'starts_with'
  | 'ends_with'
  | 'any_of'
  | 'none_of';

export interface ToolCallDenylistRuleDraft {
  key: string;
  id: string;
  toolPattern: string;
  fieldPath: string;
  op: ToolCallDenylistOperator;
  value: string;
  reason: string;
  category: string;
}

export const TOOL_CALL_DENYLIST_OPERATOR_LABELS: Record<ToolCallDenylistOperator, string> = {
  exists: 'Exists',
  not_exists: 'Does not exist',
  eq: 'Equals',
  neq: 'Does not equal',
  gt: 'Greater than',
  gte: 'Greater than or equal',
  lt: 'Less than',
  lte: 'Less than or equal',
  contains: 'Contains',
  not_contains: 'Does not contain',
  starts_with: 'Starts with',
  ends_with: 'Ends with',
  any_of: 'Is one of',
  none_of: 'Is none of',
};

export const TOOL_CALL_DENYLIST_OPERATORS = Object.entries(
  TOOL_CALL_DENYLIST_OPERATOR_LABELS,
) as Array<[ToolCallDenylistOperator, string]>;

/** Actions the rule exposes, labelled for the rule's domain. */
export function ruleActionChoices(
  rule: GuardrailRuleDef,
): Array<{ value: GuardrailAction; label: string; description: string }> {
  return rule.actions.map((action) => ({
    value: action,
    label: ruleActionLabel(rule, action),
    description:
      action === 'audit'
        ? 'Record matches without changing traffic.'
        : action === 'block'
          ? 'Reject matching traffic.'
          : rule.group === 'data'
            ? 'Replace matched values before the model sees them.'
            : 'Rewrite matching output before delivery.',
  }));
}

export function ruleActionLabel(rule: GuardrailRuleDef, action: GuardrailAction): string {
  if (action === 'audit') return 'Log';
  if (action === 'block') return 'Block';
  return rule.group === 'data' ? 'Redact' : 'Limit';
}

export function guardrailActionBadgeClass(action: GuardrailAction): string {
  if (action === 'block') return 'border-destructive/20 bg-destructive/10 text-destructive';
  if (action === 'transform') return 'border-warning/20 bg-warning/10 text-warning';
  return 'border-border bg-muted text-muted-foreground';
}

let nextToolCallDenylistRuleKey = 0;

export function createToolCallDenylistRuleDraft(
  draft: Partial<ToolCallDenylistRuleDraft> = {},
): ToolCallDenylistRuleDraft {
  return {
    key: draft.key ?? `tool-call-denylist-new-${nextToolCallDenylistRuleKey++}`,
    id: draft.id ?? '',
    toolPattern: draft.toolPattern ?? '',
    fieldPath: draft.fieldPath ?? '',
    op: draft.op ?? 'exists',
    value: draft.value ?? '',
    reason: draft.reason ?? '',
    category: draft.category ?? 'tool_call_denylist',
  };
}

export function parseToolCallDenylistRuleDrafts(value: string): ToolCallDenylistRuleDraft[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item, index) => {
      if (!isRecord(item)) return [];
      const toolPattern =
        stringValue(item.toolPattern) ??
        stringValue(item.toolNamePattern) ??
        stringValue(item.tool) ??
        stringValue(item.toolName) ??
        '';
      const fieldPath = normalizeToolCallDenylistFieldPath(
        stringValue(item.field) ?? stringValue(item.path) ?? stringValue(item.argument) ?? '',
      );
      return [
        createToolCallDenylistRuleDraft({
          key: `tool-call-denylist-${index}`,
          id: stringValue(item.id) ?? '',
          toolPattern,
          fieldPath,
          op: isToolCallDenylistOperator(item.op) ? item.op : fieldPath ? 'eq' : 'exists',
          value: formatToolCallDenylistValue(item.value),
          reason: stringValue(item.reason) ?? '',
          category: stringValue(item.category) ?? 'tool_call_denylist',
        }),
      ];
    });
  } catch {
    return [];
  }
}

export function serializeToolCallDenylistRules(
  drafts: readonly ToolCallDenylistRuleDraft[],
): string {
  return JSON.stringify(
    drafts.flatMap((draft) => {
      const toolPattern = draft.toolPattern.trim();
      if (!toolPattern) return [];
      const field = normalizeToolCallDenylistFieldPath(draft.fieldPath);
      const id = draft.id.trim();
      const reason = draft.reason.trim();
      const category = draft.category.trim();
      return [
        {
          ...(id ? { id } : {}),
          toolPattern,
          ...(field ? { field } : {}),
          op: draft.op,
          ...(toolCallDenylistOperatorRequiresValue(draft.op)
            ? { value: parseToolCallDenylistValue(draft.value, draft.op) }
            : {}),
          ...(reason ? { reason } : {}),
          ...(category && category !== 'tool_call_denylist' ? { category } : {}),
        },
      ];
    }),
  );
}

export function toolCallDenylistOperatorRequiresValue(op: ToolCallDenylistOperator): boolean {
  return op !== 'exists' && op !== 'not_exists';
}

export function isToolCallDenylistOperator(value: unknown): value is ToolCallDenylistOperator {
  return typeof value === 'string' && value in TOOL_CALL_DENYLIST_OPERATOR_LABELS;
}

export function normalizeToolCallDenylistFieldPath(value: string): string {
  const trimmed = value.trim();
  return trimmed.startsWith('arguments.') ? trimmed.slice('arguments.'.length) : trimmed;
}

function parseToolCallDenylistValue(value: string, op: ToolCallDenylistOperator): unknown {
  if (op === 'any_of' || op === 'none_of') {
    return value
      .split(/[\n,]/)
      .map((entry) => parsePrimitiveToolCallDenylistValue(entry))
      .filter((entry) => entry !== '');
  }
  if (op === 'gt' || op === 'gte' || op === 'lt' || op === 'lte') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : value.trim();
  }
  return parsePrimitiveToolCallDenylistValue(value);
}

function parsePrimitiveToolCallDenylistValue(value: string): string | number | boolean {
  const trimmed = value.trim();
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (trimmed && Number.isFinite(Number(trimmed))) return Number(trimmed);
  return trimmed;
}

function formatToolCallDenylistValue(value: unknown): string {
  if (Array.isArray(value))
    return value.map((entry) => formatToolCallDenylistValue(entry)).join(', ');
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  return JSON.stringify(value);
}

function stringValue(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
