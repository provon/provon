import { GUARDRAIL_PROFILE_SCHEMA, type GuardrailProfile } from '@provon/guardrails/profile';
import type { Component } from 'svelte';
import ShieldCheck from '@lucide/svelte/icons/shield-check';
import Wrench from '@lucide/svelte/icons/wrench';
import ShieldAlert from '@lucide/svelte/icons/shield-alert';
import Gauge from '@lucide/svelte/icons/gauge';
import FileLock from '@lucide/svelte/icons/file-lock';

export interface GuardrailTemplate {
  id: string;
  name: string;
  summary: string;
  icon: Component;
  profile: GuardrailProfile;
}

const AUDIT_MODE = 'audit';

export const guardrailTemplates: readonly GuardrailTemplate[] = [
  {
    id: 'data-protection-baseline',
    name: 'Data protection baseline',
    summary: 'Redact PII, block secrets, audit prompt leakage and cap input size.',
    icon: ShieldCheck,
    profile: {
      schema: GUARDRAIL_PROFILE_SCHEMA,
      mode: AUDIT_MODE,
      rules: [
        {
          rule: 'pii',
          enabled: true,
          action: 'transform',
          params: {
            categories: ['email', 'credit_card', 'ssn', 'ipv4', 'phone_number'],
            includeToolResults: true,
            unmask: true,
            redactionMode: 'placeholder',
          },
        },
        {
          rule: 'secret_leak',
          enabled: true,
          action: 'block',
          params: {
            categories: ['openai_api_key', 'aws_access_key', 'jwt', 'private_key'],
            includeToolResults: true,
            unmask: true,
            redactionMode: 'placeholder',
          },
        },
        {
          rule: 'system_prompt_leakage',
          enabled: true,
          action: 'audit',
          params: { similarityThreshold: 70 },
        },
        {
          rule: 'estimated_input_tokens',
          enabled: true,
          action: 'block',
          params: { limit: 64000 },
        },
      ],
    },
  },
  {
    id: 'agent-tool-safety',
    name: 'Agent tool safety',
    summary: 'Stop duplicate calls, repeated outputs and error loops in agent tool chains.',
    icon: Wrench,
    profile: {
      schema: GUARDRAIL_PROFILE_SCHEMA,
      mode: AUDIT_MODE,
      rules: [
        {
          rule: 'same_tool_call',
          enabled: true,
          action: 'block',
          params: { maxRepeats: 3, windowMessages: 12 },
        },
        {
          rule: 'repeated_tool_result',
          enabled: true,
          action: 'block',
          params: { maxRepeats: 3, windowMessages: 12 },
        },
        {
          rule: 'tool_error_loop',
          enabled: true,
          action: 'block',
          params: { maxRepeats: 3, windowMessages: 12 },
        },
        {
          rule: 'tool_arguments',
          enabled: true,
          action: 'audit',
          params: {},
        },
      ],
    },
  },
  {
    id: 'prompt-attack-watch',
    name: 'Prompt attack watch',
    summary: 'Observe injection and prompt leakage first; enable model checkers once chosen.',
    icon: ShieldAlert,
    profile: {
      schema: GUARDRAIL_PROFILE_SCHEMA,
      mode: AUDIT_MODE,
      rules: [
        {
          rule: 'injection',
          enabled: true,
          action: 'audit',
          params: {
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
          rule: 'content_safety',
          enabled: false,
          action: 'audit',
          params: { onCheckerError: 'closed', caching: true },
        },
        {
          rule: 'semantic',
          enabled: false,
          action: 'audit',
          params: { policies: [] },
        },
        {
          rule: 'system_prompt_leakage',
          enabled: true,
          action: 'audit',
          params: { similarityThreshold: 70 },
        },
      ],
    },
  },
  {
    id: 'context-cost-limits',
    name: 'Context & cost limits',
    summary: 'Keep prompts, responses and conversation history within bounded sizes.',
    icon: Gauge,
    profile: {
      schema: GUARDRAIL_PROFILE_SCHEMA,
      mode: AUDIT_MODE,
      rules: [
        {
          rule: 'estimated_input_tokens',
          enabled: true,
          action: 'block',
          params: { limit: 64000 },
        },
        {
          rule: 'max_completion_tokens',
          enabled: true,
          action: 'transform',
          params: { limit: 8192 },
        },
        {
          rule: 'message_history_size',
          enabled: true,
          action: 'block',
          params: {
            maxMessages: 200,
            maxAssistantTurns: 100,
            maxToolCalls: 100,
            maxToolTurns: 100,
            maxSystemInstructionChars: 64000,
            maxToolDefinitionChars: 64000,
          },
        },
      ],
    },
  },
  {
    id: 'strict-dlp',
    name: 'Strict DLP',
    summary: 'Irreversible PII masking, blocked secrets and prompt leakage for regulated data.',
    icon: FileLock,
    profile: {
      schema: GUARDRAIL_PROFILE_SCHEMA,
      mode: AUDIT_MODE,
      rules: [
        {
          rule: 'pii',
          enabled: true,
          action: 'transform',
          params: {
            categories: ['email', 'credit_card', 'ssn', 'ipv4', 'phone_number', 'url', 'iban'],
            includeToolResults: true,
            unmask: false,
            redactionMode: 'masking',
          },
        },
        {
          rule: 'secret_leak',
          enabled: true,
          action: 'block',
          params: {
            categories: ['openai_api_key', 'aws_access_key', 'jwt', 'private_key'],
            includeToolResults: true,
            unmask: false,
            redactionMode: 'placeholder',
          },
        },
        {
          rule: 'system_prompt_leakage',
          enabled: true,
          action: 'block',
          params: { similarityThreshold: 80 },
        },
        {
          rule: 'word_list',
          enabled: false,
          action: 'block',
          params: { words: [], maxEditDistance: 1 },
        },
      ],
    },
  },
];
