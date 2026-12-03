import type { InjectionScanScope, InjectionCategory } from './heuristics.js';
import { contentText, extractToolExchange, type ToolResultLocation } from '../../tool-exchange.js';
import { integerParam } from '../../rule-params.js';

export interface InjectionTarget {
  scope: InjectionScanScope;
  text: string;
  /** Location of a tool result in the request body; null for direct user text. */
  location: ToolResultLocation | null;
}

export interface InjectionCheckerRequest extends InjectionTarget {
  signal?: AbortSignal;
}

export interface InjectionCheckerVerdict {
  verdict: 'allow' | 'block';
  category: InjectionCategory | null;
  cached?: boolean;
}

/** Layer 2: LLM checker with a dedicated injection prompt. */
export interface InjectionChecker {
  check(request: InjectionCheckerRequest): Promise<InjectionCheckerVerdict>;
}

export const DEFAULT_MAX_INJECTION_TARGETS = 16;

export function collectInjectionTargets(
  body: Record<string, unknown> | null | undefined,
  params: Record<string, unknown> | undefined,
): InjectionTarget[] {
  const record = body ?? {};
  const maxTargets = integerParam(params, 'maxTargets', DEFAULT_MAX_INJECTION_TARGETS);
  const includeUser = params?.scanUserMessages !== false;
  const includeToolResults = params?.scanToolResults !== false;
  const targets: InjectionTarget[] = [];

  if (includeUser) {
    for (const text of latestUserTexts(record)) {
      targets.push({ scope: 'user_message', text, location: null });
    }
  }
  if (includeToolResults) {
    for (const result of extractToolExchange(record).results) {
      if (result.text.trim()) {
        targets.push({ scope: 'tool_result', text: result.text, location: result.location });
      }
    }
  }

  // Newest targets win when the bound is exceeded.
  return targets.slice(-Math.max(1, maxTargets));
}

function latestUserTexts(body: Record<string, unknown>): string[] {
  const protocol = extractToolExchange(body).protocol;
  if (protocol === 'responses') {
    if (typeof body.input === 'string') return body.input.trim() ? [body.input] : [];
    const items = Array.isArray(body.input) ? body.input.filter(isRecord) : [];
    const userItems = items.filter((item) => item.role === 'user');
    const latest = userItems[userItems.length - 1];
    return latest ? [contentText(latest.content ?? latest.input ?? '')].filter(Boolean) : [];
  }

  const messages = Array.isArray(body.messages) ? body.messages.filter(isRecord) : [];
  const texts: string[] = [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role !== 'user') continue;
    // Anthropic user turns may pair text blocks with tool_result blocks; only
    // the prose blocks are direct user input.
    if (Array.isArray(message.content)) {
      const prose = message.content
        .filter(isRecord)
        .filter((part) => part.type === undefined || part.type === 'text')
        .map((part) => (typeof part.text === 'string' ? part.text : ''))
        .join('\n')
        .trim();
      if (prose) texts.push(prose);
    } else if (typeof message.content === 'string' && message.content.trim()) {
      texts.push(message.content);
    }
    break; // latest user turn only
  }
  return texts;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
