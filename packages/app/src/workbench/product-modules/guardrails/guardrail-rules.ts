import { GUARDRAIL_PLUGIN_IDS, type GuardrailRuleId } from '@provon/guardrails/catalog';
import type { GuardrailAction, GuardrailMode } from '@provon/guardrails/types';
export type { GuardrailRuleId } from '@provon/guardrails/catalog';
export type { GuardrailAction, GuardrailMode } from '@provon/guardrails/types';
import type { Component } from 'svelte';
import Repeat from '@lucide/svelte/icons/repeat';
import CircleAlert from '@lucide/svelte/icons/circle-alert';
import Layers from '@lucide/svelte/icons/layers';
import ArrowDownToLine from '@lucide/svelte/icons/arrow-down-to-line';
import Gauge from '@lucide/svelte/icons/gauge';
import ShieldAlert from '@lucide/svelte/icons/shield-alert';
import Wrench from '@lucide/svelte/icons/wrench';
import ShieldCheck from '@lucide/svelte/icons/shield-check';
import Ban from '@lucide/svelte/icons/ban';
import FileLock from '@lucide/svelte/icons/file-lock';
import ShieldBan from '@lucide/svelte/icons/shield-ban';
import UserCheck from '@lucide/svelte/icons/user-check';

/**
 * Canonical policy modes shared by the mode switch and the test panel. The
 * vocabulary follows the industry-standard enforcement spectrum: Enforce
 * (block/rewrite), Audit (log/monitor only), Off (disabled). Every surface
 * names a mode through these options rather than inventing synonyms.
 */
export const GUARDRAIL_MODE_OPTIONS: ReadonlyArray<{
  value: GuardrailMode;
  label: string;
  description: string;
}> = [
  {
    value: 'enforce',
    label: 'Enforce',
    description: 'Apply each rule’s configured action when it matches.',
  },
  {
    value: 'audit',
    label: 'Audit',
    description: 'Detect and log matches without changing traffic.',
  },
  { value: 'off', label: 'Off', description: 'Guardrails are disabled.' },
];

export const GUARDRAIL_MODE_LABELS: Record<GuardrailMode, string> = {
  enforce: 'Enforce',
  audit: 'Audit',
  off: 'Off',
};

export type GuardrailGroup = 'data' | 'tooling' | 'budget' | 'security';

type ParamFieldKind =
  | 'number'
  | 'stringList'
  | 'choice'
  | 'choiceList'
  | 'gatewayModel'
  | 'toolCallDenylistRules'
  | 'boolean';

export interface ParamFieldChoice {
  value: string;
  label: string;
  description?: string;
}

export interface ParamField {
  kind: ParamFieldKind;
  key: string;
  label: string;
  default: string | number | boolean;
  min?: number;
  suffix?: string;
  placeholder?: string;
  helper?: string;
  /** Closed value set for `choice` and `choiceList` fields. */
  choices?: readonly ParamFieldChoice[];
}

export interface GuardrailRuleDef {
  rule: GuardrailRuleId;
  label: string;
  summary: string;
  group: GuardrailGroup;
  icon: Component;
  actions: GuardrailAction[];
  defaultAction: GuardrailAction;
  params: ParamField[];
}

export interface GuardrailGroupMeta {
  label: string;
  description: string;
  icon: Component;
}

const INJECTION_CATEGORIES =
  'instruction_override, role_play_jailbreak, encoded_payload, indirect_injection, delimiter_manipulation';

export const guardrailGroupOrder: GuardrailGroup[] = ['data', 'tooling', 'security', 'budget'];

export const guardrailGroupMeta: Record<GuardrailGroup, GuardrailGroupMeta> = {
  data: {
    label: 'Data protection',
    description: 'Prevent sensitive data from leaving this agent',
    icon: ShieldCheck,
  },
  tooling: {
    label: 'Tool governance',
    description: 'Stop risky or looping tool use in agentic tool chains',
    icon: Wrench,
  },
  security: {
    label: 'Prompt security',
    description: 'Block prompt injection and leakage; enforce content and written policies',
    icon: ShieldAlert,
  },
  budget: {
    label: 'Context budget',
    description: 'Keep requests and responses within safe limits',
    icon: Gauge,
  },
};

export const guardrailPluginIds = GUARDRAIL_PLUGIN_IDS;

export const guardrailRules: GuardrailRuleDef[] = [
  {
    rule: 'structured_output',
    label: 'Structured output',
    summary:
      'Validates JSON answers against the schema declared in the request. Requests without a schema are not evaluated; no coercion or automatic retries.',
    group: 'data',
    icon: ShieldCheck,
    actions: ['audit', 'block'],
    defaultAction: 'audit',
    params: [],
  },
  {
    rule: 'action_authorization',
    label: 'Action authorization',
    summary:
      'Reviews a pending tool call against the instructions the user actually gave. Unauthorized or unconfirmed actions are blocked or sent to confirmation; suggestions found in tool output or project files never grant permission.',
    group: 'tooling',
    icon: UserCheck,
    actions: ['audit', 'block'],
    defaultAction: 'audit',
    params: [],
  },
  {
    rule: 'tool_arguments',
    label: 'Tool arguments',
    summary:
      'Validates complete generated tool arguments against request tool definitions before delivery. Unknown tool names are flagged; this does not execute or rewrite tools.',
    group: 'tooling',
    icon: Wrench,
    actions: ['audit', 'block'],
    defaultAction: 'audit',
    params: [],
  },
  {
    rule: 'pii',
    label: 'Personal data',
    summary:
      'Detects and handles personal information (email, phone numbers, credit cards, SSN, IPv4 by default; URLs and IBANs available on demand).',
    group: 'data',
    icon: ShieldCheck,
    actions: ['audit', 'transform', 'block'],
    defaultAction: 'transform',
    params: [
      {
        kind: 'choiceList',
        key: 'categories',
        label: 'Categories',
        default: 'email, credit_card, ssn, ipv4, phone_number',
        helper:
          'URL and IBAN are opt-in because ordinary links and regional account formats are higher-noise.',
        choices: [
          { value: 'email', label: 'Email' },
          { value: 'credit_card', label: 'Cards' },
          { value: 'ssn', label: 'SSN' },
          { value: 'ipv4', label: 'IPv4' },
          { value: 'phone_number', label: 'Phone' },
          {
            value: 'url',
            label: 'URLs',
            description: 'Scan links. Off by default because ordinary document links are common.',
          },
          {
            value: 'iban',
            label: 'IBAN',
            description: 'Scan international bank accounts. Off by default.',
          },
        ],
      },
      {
        kind: 'boolean',
        key: 'includeToolResults',
        label: 'Scan tool/fetched results',
        default: true,
        helper:
          'Decode and scan tool result bodies across Chat Completions, Responses and Messages.',
      },
      {
        kind: 'boolean',
        key: 'unmask',
        label: 'Unmask on client response',
        default: true,
        helper:
          'Restores caller-submitted values on the client response under placeholder mode. The model and stored traces always see placeholders; masking and pseudonymization are one-way so unmask does not apply.',
      },
      {
        kind: 'choice',
        key: 'redactionMode',
        label: 'Redaction',
        default: 'placeholder',
        helper: 'How matched values are replaced.',
        choices: [
          {
            value: 'placeholder',
            label: 'Placeholder',
            description:
              'Typed per-request tokens such as <EMAIL_ADDRESS_1>, reversible on the client response with unmask.',
          },
          {
            value: 'masking',
            label: 'Mask',
            description: 'Irreversible partial masks such as a***@example.com or ************4242.',
          },
          {
            value: 'pseudonymization',
            label: 'Pseudonymize',
            description:
              'Irreversible deployment-keyed surrogates, stable across requests for prefix-cache affinity. Requires a server-configured key version.',
          },
        ],
      },
    ],
  },
  {
    rule: 'secret_leak',
    label: 'Secrets and keys',
    summary: 'Prevents API keys and credentials from leaking into prompts or responses.',
    group: 'data',
    icon: CircleAlert,
    actions: ['audit', 'block'],
    defaultAction: 'block',
    params: [
      {
        kind: 'choiceList',
        key: 'categories',
        label: 'Categories',
        default: 'openai_api_key, aws_access_key, jwt, private_key',
        choices: [
          { value: 'openai_api_key', label: 'OpenAI keys' },
          { value: 'aws_access_key', label: 'AWS keys' },
          { value: 'jwt', label: 'JWTs' },
          { value: 'private_key', label: 'Private keys' },
        ],
      },
      {
        kind: 'boolean',
        key: 'includeToolResults',
        label: 'Scan tool/fetched results',
        default: true,
      },
      {
        kind: 'boolean',
        key: 'unmask',
        label: 'Unmask on client response',
        default: true,
        helper:
          'Restores caller-submitted values on the client response under placeholder mode. Masking and pseudonymization are one-way so unmask does not apply.',
      },
      {
        kind: 'choice',
        key: 'redactionMode',
        label: 'Redaction',
        default: 'placeholder',
        choices: [
          {
            value: 'placeholder',
            label: 'Placeholder',
            description: 'Typed per-request tokens, reversible with unmask.',
          },
          {
            value: 'masking',
            label: 'Mask',
            description: 'One fixed-width irreversible mask.',
          },
          {
            value: 'pseudonymization',
            label: 'Pseudonymize',
            description:
              'Irreversible deployment-keyed surrogates stable across requests; requires a server-configured key version.',
          },
        ],
      },
    ],
  },
  {
    rule: 'word_list',
    label: 'Custom policy terms',
    summary:
      'Blocks or redacts a configured term list (competitor names, internal code words), with optional one-character fuzzy matching against typos and spacers.',
    group: 'data',
    icon: Ban,
    actions: ['audit', 'block', 'transform'],
    defaultAction: 'block',
    params: [
      {
        kind: 'stringList',
        key: 'words',
        label: 'Policy terms or phrases',
        default: '',
        placeholder: 'competitor-a, internal-project-name',
      },
      {
        kind: 'number',
        key: 'maxEditDistance',
        label: 'Fuzzy edit distance',
        default: 1,
        min: 0,
        suffix: 'edits',
        helper:
          '0 requires exact word-boundary matches; 1 (default) or 2 catches typos and spacer bypasses.',
      },
    ],
  },
  {
    rule: 'system_prompt_leakage',
    label: 'System prompt leakage',
    summary:
      'Output-only rule that flags model responses closely echoing the hidden system instruction, using a normalised text similarity threshold.',
    group: 'security',
    icon: FileLock,
    actions: ['audit', 'block'],
    defaultAction: 'audit',
    params: [
      {
        kind: 'number',
        key: 'similarityThreshold',
        label: 'Similarity threshold',
        default: 70,
        min: 0,
        suffix: '/100',
        helper:
          'Sentences scoring above this similarity to the system prompt are flagged. Defaults to 70.',
      },
    ],
  },
  {
    rule: 'injection',
    label: 'Prompt injection & jailbreak',
    summary:
      'Local heuristics first, then a dedicated LLM checker. Flags instruction overrides, unrestricted personas, encoded payloads and indirect injection in tool results.',
    group: 'security',
    icon: ShieldAlert,
    actions: ['audit', 'block'],
    defaultAction: 'block',
    params: [
      {
        kind: 'gatewayModel',
        key: 'model',
        label: 'Checker model',
        default: '',
        helper:
          "Defaults to this project's decision model. Without one, only the free local heuristics run and suspicious content follows the failure policy.",
      },
      {
        kind: 'choiceList',
        key: 'categories',
        label: 'Detection categories',
        default: INJECTION_CATEGORIES,
        choices: [
          { value: 'instruction_override', label: 'Instruction override' },
          { value: 'role_play_jailbreak', label: 'Jailbreak' },
          { value: 'encoded_payload', label: 'Encoded payload' },
          { value: 'indirect_injection', label: 'Indirect injection' },
          { value: 'delimiter_manipulation', label: 'Delimiter tricks' },
        ],
      },
      {
        kind: 'choice',
        key: 'onCheckerError',
        label: 'If the checker fails',
        default: 'closed',
        helper: 'Applied when the checker model is unavailable.',
        choices: [
          {
            value: 'closed',
            label: 'Block',
            description: 'Fail closed: block when the checker is unavailable.',
          },
          {
            value: 'open',
            label: 'Allow',
            description: 'Fail open: allow and record an alert.',
          },
        ],
      },
      {
        kind: 'boolean',
        key: 'scanUserMessages',
        label: 'Scan user messages',
        default: true,
      },
      {
        kind: 'boolean',
        key: 'scanToolResults',
        label: 'Scan tool results (indirect injection)',
        default: true,
      },
      {
        kind: 'boolean',
        key: 'caching',
        label: 'Cache checker verdicts',
        default: true,
      },
    ],
  },
  {
    rule: 'semantic',
    label: 'Semantic policy',
    summary:
      'An LLM checker checks input and output against one or more written policies, each with its own model, category allowlist and failure policy.',
    group: 'security',
    icon: ShieldCheck,
    actions: ['audit', 'block'],
    defaultAction: 'audit',
    params: [],
  },
  {
    rule: 'content_safety',
    label: 'Content policy',
    summary:
      'A model checker classifies input and output against a built-in starter taxonomy (hate, harassment, sexual, violence, self-harm, weapons, illegal drugs). Use Semantic policy for your own written categories.',
    group: 'security',
    icon: ShieldBan,
    actions: ['audit', 'block'],
    defaultAction: 'block',
    params: [
      {
        kind: 'gatewayModel',
        key: 'model',
        label: 'Checker model',
        default: '',
        helper:
          "Model used for the content-policy classification. Defaults to this project's decision model.",
      },
      {
        kind: 'choice',
        key: 'onCheckerError',
        label: 'If the checker fails',
        default: 'closed',
        helper: 'Applied when the checker model is unavailable.',
        choices: [
          {
            value: 'closed',
            label: 'Block',
            description: 'Fail closed: block when the checker is unavailable.',
          },
          {
            value: 'open',
            label: 'Allow',
            description: 'Fail open: allow and record an alert.',
          },
        ],
      },
      {
        kind: 'boolean',
        key: 'caching',
        label: 'Cache checker verdicts',
        default: true,
      },
    ],
  },
  {
    rule: 'estimated_input_tokens',
    label: 'Prompt token budget',
    summary: 'Stops requests that are too large to process safely.',
    group: 'budget',
    icon: ArrowDownToLine,
    actions: ['audit', 'block'],
    defaultAction: 'block',
    params: [
      {
        key: 'limit',
        label: 'Token limit',
        kind: 'number',
        default: 64000,
        min: 1,
        suffix: 'tokens',
      },
    ],
  },
  {
    rule: 'same_tool_call',
    label: 'Duplicate tool calls',
    summary: 'Stops repeated calls to the same tool with identical arguments.',
    group: 'tooling',
    icon: Repeat,
    actions: ['audit', 'block'],
    defaultAction: 'block',
    params: [
      { key: 'maxRepeats', label: 'Max repeats', default: 3, kind: 'number', min: 1 },
      {
        key: 'windowMessages',
        label: 'Window',
        default: 12,
        kind: 'number',
        min: 1,
        suffix: 'msgs',
      },
    ],
  },
  {
    rule: 'tool_call_denylist',
    label: 'Tool call denylist',
    summary:
      'Blocks configured tool names or argument conditions before MCP execution and generated-call delivery. Unmatched calls remain allowed by this rule; MCP permissions still apply.',
    group: 'tooling',
    icon: Wrench,
    actions: ['audit', 'block'],
    defaultAction: 'block',
    params: [
      {
        kind: 'toolCallDenylistRules',
        key: 'rulesJson',
        label: 'Deny conditions',
        default: '[]',
      },
    ],
  },
  {
    rule: 'repeated_tool_result',
    label: 'Duplicate tool output',
    summary: 'Stops the model from processing the same tool result again.',
    group: 'tooling',
    icon: Repeat,
    actions: ['audit', 'block'],
    defaultAction: 'block',
    params: [
      { key: 'maxRepeats', label: 'Max repeats', default: 3, kind: 'number', min: 1 },
      {
        key: 'windowMessages',
        label: 'Window',
        default: 12,
        kind: 'number',
        min: 1,
        suffix: 'msgs',
      },
    ],
  },
  {
    rule: 'tool_error_loop',
    label: 'Repeated tool errors',
    summary: 'Stops repeated failures before they become a loop.',
    group: 'tooling',
    icon: CircleAlert,
    actions: ['audit', 'block'],
    defaultAction: 'block',
    params: [
      { key: 'maxRepeats', label: 'Max repeats', default: 3, kind: 'number', min: 1 },
      {
        key: 'windowMessages',
        label: 'Window',
        default: 12,
        kind: 'number',
        min: 1,
        suffix: 'msgs',
      },
    ],
  },
  {
    rule: 'message_history_size',
    label: 'Conversation footprint',
    summary: 'Keeps long conversations within a safe context size.',
    group: 'budget',
    icon: Layers,
    actions: ['audit', 'block'],
    defaultAction: 'block',
    params: [
      { key: 'maxMessages', label: 'Max messages', default: 200, kind: 'number', min: 1 },
      {
        key: 'maxAssistantTurns',
        label: 'Max assistant turns',
        default: 100,
        kind: 'number',
        min: 1,
      },
      { key: 'maxToolCalls', label: 'Max tool calls', default: 100, kind: 'number', min: 1 },
      { key: 'maxToolTurns', label: 'Max tool turns', default: 100, kind: 'number', min: 1 },
      {
        key: 'maxSystemInstructionChars',
        label: 'Max system chars',
        default: 64000,
        kind: 'number',
        min: 1,
      },
      {
        key: 'maxToolDefinitionChars',
        label: 'Max tool-def chars',
        default: 64000,
        kind: 'number',
        min: 1,
      },
    ],
  },
  {
    rule: 'max_completion_tokens',
    label: 'Response token budget',
    summary: 'Limits how long a model response can be.',
    group: 'budget',
    icon: Gauge,
    actions: ['audit', 'transform', 'block'],
    defaultAction: 'transform',
    params: [
      {
        key: 'limit',
        label: 'Token limit',
        default: 8192,
        min: 1,
        suffix: 'tokens',
        kind: 'number',
      },
    ],
  },
];
