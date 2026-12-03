import { guardrailDecision } from '../../decision.js';
import {
  CONTENT_SAFETY_PLUGIN_ID,
  type ContentSafetyChecker,
  type ContentSafetyVerdict,
} from './types.js';
import { ContentSafetyCheckerError } from './model-checker.js';
import type { GuardrailDecision, GuardrailMode } from '../../types.js';
import type { ContentSafetySettings } from './settings.js';

export function contentSafetyDecision(
  direction: 'input' | 'output',
  mode: GuardrailMode,
  settings: ContentSafetySettings,
  verdict: ContentSafetyVerdict,
  cached = false,
): GuardrailDecision {
  return guardrailDecision({
    pluginId: CONTENT_SAFETY_PLUGIN_ID,
    mode: mode === 'enforce' ? 'enforce' : 'audit',
    action: settings.action,
    direction,
    category: verdict.category,
    evidence: {
      'provon.guard.content_safety.layer': 'llm_checker',
      ...(cached ? { 'provon.guard.cached': true } : {}),
    },
  });
}

export function contentSafetyFailureDecision(
  direction: 'input' | 'output',
  mode: GuardrailMode,
  settings: ContentSafetySettings,
  reason: 'content_safety_checker_unavailable' | 'content_safety_checker_parse_failed',
): GuardrailDecision {
  const closedBlock =
    settings.failOpen === false && mode === 'enforce' && settings.action === 'block';
  return {
    ...guardrailDecision({
      pluginId: CONTENT_SAFETY_PLUGIN_ID,
      mode: closedBlock ? 'enforce' : 'audit',
      action: settings.action,
      direction,
    }),
    evidence: {
      'provon.guard.content_safety.layer': 'llm_checker',
      'provon.guard.content_safety.reason': reason,
      'provon.guard.content_safety.fail_open': settings.failOpen,
    },
  };
}

export function latestUserMessageText(body: Record<string, unknown>): string | null {
  if (typeof body.input === 'string') return body.input.trim() || null;
  const items: unknown[] = Array.isArray(body.messages)
    ? body.messages
    : Array.isArray(body.input)
      ? body.input
      : [];
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const message = items[index];
    if (!isRecord(message) || message.role !== 'user') continue;
    if (Array.isArray(message.content)) {
      const prose = message.content
        .filter(isRecord)
        .filter(
          (part) => part.type === undefined || part.type === 'text' || part.type === 'input_text',
        )
        .map((part) => (typeof part.text === 'string' ? part.text : ''))
        .join('\n')
        .trim();
      return prose || null;
    }
    if (typeof message.content === 'string' && message.content.trim()) {
      return message.content;
    }
    return null;
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export async function evaluateContentSafety(input: {
  direction: 'input' | 'output';
  mode: GuardrailMode;
  settings: ContentSafetySettings;
  text: string;
  checker: ContentSafetyChecker | null;
  signal: AbortSignal;
  onVerdict?: (cached: boolean) => void;
}): Promise<GuardrailDecision | null> {
  try {
    if (!input.checker) throw new ContentSafetyCheckerError('content_safety_checker_unavailable');
    const verdict = await input.checker.check({ text: input.text, signal: input.signal });
    input.onVerdict?.(verdict.cached === true);
    return verdict.verdict === 'block'
      ? contentSafetyDecision(
          input.direction,
          input.mode,
          input.settings,
          verdict,
          'cached' in verdict && verdict.cached === true,
        )
      : null;
  } catch (error) {
    return contentSafetyFailureDecision(
      input.direction,
      input.mode,
      input.settings,
      error instanceof ContentSafetyCheckerError
        ? error.code
        : 'content_safety_checker_unavailable',
    );
  }
}
