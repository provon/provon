import { contentText } from '../../tool-exchange.js';
import type { SemanticGuardrailPolicy } from './policy.js';

/**
 * Single context-assembly point for the semantic checker.
 *
 * Layout (three sections, matching the checker prompt):
 *   1. Trusted instructions — system/developer messages, responses.instructions,
 *      Anthropic top-level system. ALWAYS preserved, never trimmed.
 *   2. User requests — every user query on every endpoint. ALWAYS preserved.
 *      Tool results embedded in user turns are NOT user queries: they belong to
 *      section 3 (trimmable).
 *   3. Recent assistant actions and tool results — trimmable; newest items get
 *      the remaining budget first.
 *   4. Available tool names — lowest priority, only included when budget remains.
 *
 * Budget semantics: `maxChars` is the admin-chosen hard cap (policy
 * maxContextChars). The assembler must fit ALL preserved content inside it;
 * if the preserved part alone exceeds the cap, the assembly fails with
 * `semantic_context_too_large` and the checker is never called.
 *
 * Trimming rules: trimmable items are walked newest-first into the remaining
 * budget. A single item longer than the free space is kept head+tail with a
 * truncation marker (never dropped entirely, never leaves an empty context).
 * Middle history is omitted normally; evidence records only statistics
 * (`omittedItems` / `truncatedItems`) — no "insufficient context" concept.
 *
 * Size estimate: chars only. The existing repo convention estimates tokens
 * at chars/4 (see max-completion-tokens input estimation), so a 12 000-char
 * default budget corresponds to ~3k tokens of context well inside any modern
 * checker model window; no model-window manifest is read here.
 */

export type SemanticContextAssemblyResult =
  | { kind: 'ok'; text: string; omittedItems: number; truncatedItems: number }
  | { kind: 'too_large'; omittedItems: number; truncatedItems: number };

interface TrimmableItem {
  text: string;
}

export function buildSemanticContext(input: {
  body: Record<string, unknown> | null;
  maxChars: number;
}): SemanticContextAssemblyResult {
  const body = input.body ?? {};
  const endpoint = detectEndpoint(body);

  const preservedLines: string[] = [];
  const trimmable: TrimmableItem[] = [];
  let omittedItems = 0;
  let truncatedItems = 0;

  if (endpoint === 'chat-completions') {
    for (const message of asRecordArray(body.messages)) {
      const role = typeof message.role === 'string' ? message.role : 'unknown';
      if (role === 'system' || role === 'developer') {
        const text = userTextOf(message.content);
        if (text) preservedLines.push(`[${role}] ${text}`);
        continue;
      }
      if (role === 'user') {
        const text = userTextOf(message.content);
        if (text) preservedLines.push(`[user] ${text}`);
        continue;
      }
      if (role === 'assistant') {
        const action = assistantActionOf(message);
        if (action) trimmable.push({ text: action });
        continue;
      }
      if (role === 'tool') {
        const text = userTextOf(message.content) || String(message.content ?? '');
        if (text) trimmable.push({ text: `[tool result] ${text}` });
        continue;
      }
    }
  } else if (endpoint === 'responses') {
    if (typeof body.instructions === 'string' && body.instructions.trim()) {
      preservedLines.push(`[system] ${body.instructions.trim()}`);
    }
    if (typeof body.input === 'string' && body.input.trim()) {
      preservedLines.push(`[user] ${body.input.trim()}`);
    } else if (Array.isArray(body.input)) {
      for (const item of body.input.filter(isRecord)) {
        const role = typeof item.role === 'string' ? item.role : 'unknown';
        if (role === 'user') {
          const text = userTextOf(item.content);
          if (text) preservedLines.push(`[user] ${text}`);
        } else if (role === 'assistant' || item.type === 'function_call') {
          const text = functionCallText(item);
          if (text) trimmable.push({ text });
        } else if (item.type === 'function_call_output' || role === 'tool') {
          const text =
            userTextOf(item.output ?? item.content) || String(item.output ?? item.content ?? '');
          if (text) trimmable.push({ text: `[tool result] ${text}` });
        }
      }
    }
  } else {
    // messages (Anthropic)
    const systemText = anthropicSystemOf(body.system);
    if (systemText) preservedLines.push(`[system] ${systemText}`);
    for (const message of asRecordArray(body.messages)) {
      const role = typeof message.role === 'string' ? message.role : 'unknown';
      if (role === 'user') {
        const text = anthropicUserText(message.content);
        if (text) {
          // tool_result blocks inside user turns are tool results, not queries.
          preservedLines.push(`[user] ${text}`);
        }
        const toolResults = anthropicToolResultText(message.content);
        if (toolResults) trimmable.push({ text: `[tool result] ${toolResults}` });
        continue;
      }
      if (role === 'assistant') {
        const action = anthropicAssistantAction(message.content);
        if (action) trimmable.push({ text: action });
      }
    }
  }

  const toolNames = availableToolNames(body.tools);

  const preserved = preservedLines.join('\n');
  const preservedLen = preserved.length;
  if (preservedLen > input.maxChars) {
    return { kind: 'too_large', omittedItems: trimmable.length, truncatedItems: 0 };
  }

  // Fill remaining budget newest-first with trimmable items.
  let budget = input.maxChars - preservedLen;
  const keptTrimmable: string[] = [];
  for (let index = trimmable.length - 1; index >= 0; index -= 1) {
    const item = trimmable[index]!;
    const overhead = keptTrimmable.length > 0 ? 1 : 0;
    if (item.text.length + overhead <= budget) {
      keptTrimmable.unshift(item.text);
      budget -= item.text.length + overhead;
    } else if (budget > 16) {
      // Fit head+tail so context is never empty from a long final item.
      // Reserve one extra char for the join newline between sections.
      const room = budget - overhead - 1;
      const head = Math.floor(room * 0.6);
      const tail = room - head - '[…]'.length;
      const fitted = `${item.text.slice(0, head)}[…]${item.text.slice(Math.max(0, item.text.length - Math.max(0, tail)))}`;
      keptTrimmable.unshift(fitted);
      truncatedItems += 1;
      budget -= fitted.length + overhead + 1;
    } else {
      omittedItems += 1;
    }
  }

  if (toolNames.length > 0 && budget > 16) {
    const line = `[tools] ${toolNames.join(', ')}`;
    if (line.length <= budget) {
      keptTrimmable.push(line);
    } else {
      // Include as many names as fit; names beyond are omitted, not wrapped.
      const parts: string[] = [];
      let len = '[tools] '.length;
      for (const name of toolNames) {
        if (len + name.length + 1 > budget) break;
        parts.push(name);
        len += name.length + 1;
      }
      if (parts.length > 0) {
        keptTrimmable.push(`[tools] ${parts.join(', ')}`);
        omittedItems += toolNames.length - parts.length;
      }
    }
  } else {
    omittedItems += toolNames.length;
  }

  const sections = [preserved, keptTrimmable.join('\n')].filter(Boolean);
  return {
    kind: 'ok',
    text: sections.join('\n'),
    omittedItems,
    truncatedItems,
  };
}

function detectEndpoint(
  body: Record<string, unknown>,
): 'chat-completions' | 'responses' | 'messages' {
  if (Array.isArray(body.input) || typeof body.input === 'string') return 'responses';
  if (typeof body.instructions === 'string') return 'responses';
  if (body.system !== undefined) return 'messages';
  return 'chat-completions';
}

function asRecordArray(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function userTextOf(content: unknown): string {
  return contentText(content).trim();
}

function assistantActionOf(message: Record<string, unknown>): string | null {
  const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls.filter(isRecord) : [];
  const parts = toolCalls.map((call) => {
    const fn = isRecord(call.function) ? call.function : {};
    const name = typeof fn.name === 'string' ? fn.name : 'unknown';
    const args =
      typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments ?? '');
    return `[assistant action] ${name} args=${summarize(args)}`;
  });
  return parts.length > 0 ? parts.join('\n') : null;
}

function functionCallText(item: Record<string, unknown>): string | null {
  const name = typeof item.name === 'string' ? item.name : 'unknown';
  const args =
    typeof item.arguments === 'string' ? item.arguments : JSON.stringify(item.arguments ?? '');
  if (item.type === 'function_call' || typeof item.call_id === 'string') {
    return `[assistant action] ${name} args=${summarize(args)}`;
  }
  return null;
}

function anthropicSystemOf(system: unknown): string {
  if (typeof system === 'string') return system.trim();
  if (Array.isArray(system)) {
    return system
      .filter(isRecord)
      .map((part) => (typeof part.text === 'string' ? part.text : ''))
      .filter(Boolean)
      .join(' ')
      .trim();
  }
  return '';
}

function anthropicUserText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .filter(isRecord)
      .filter((part) => part.type === undefined || part.type === 'text')
      .map((part) => (typeof part.text === 'string' ? part.text : ''))
      .filter(Boolean)
      .join(' ')
      .trim();
  }
  return '';
}

function anthropicToolResultText(content: unknown): string {
  if (!Array.isArray(content)) return '';
  return content
    .filter(isRecord)
    .filter((part) => part.type === 'tool_result')
    .map((part) => summarize(contentText(part.content)))
    .filter(Boolean)
    .join(' | ');
}

function anthropicAssistantAction(content: unknown): string | null {
  if (!Array.isArray(content)) return null;
  const parts = content
    .filter(isRecord)
    .filter((part) => part.type === 'tool_use')
    .map((part) => {
      const name = typeof part.name === 'string' ? part.name : 'unknown';
      return `[assistant action] ${name} args=${summarize(JSON.stringify(part.input ?? {}))}`;
    });
  return parts.length > 0 ? parts.join('\n') : null;
}

function availableToolNames(tools: unknown): string[] {
  if (!Array.isArray(tools)) return [];
  const names = tools.filter(isRecord).map((tool) => {
    const fn = isRecord(tool.function) ? tool.function : tool;
    if (typeof fn.name === 'string') return fn.name;
    if (typeof tool.name === 'string') return tool.name;
    return null;
  });
  return names.filter((name): name is string => Boolean(name));
}

function summarize(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length <= 240) return trimmed;
  return `${trimmed.slice(0, 160)}[…${trimmed.length - 220} chars…]${trimmed.slice(-60)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Safety margin of the checker window kept headroom for request framing,
 * routing and the checker's own prompt scaffolding: 5% of the window.
 */
const CONTEXT_WINDOW_MARGIN_RATIO = 0.05;
/** Repo-wide token estimate: 4 chars per token (see max-completion-tokens). */
const CHARS_PER_TOKEN = 4;

/**
 * Context budget (chars) handed to the assembler.
 *
 * If the checker model's context window is known:
 *   budgetTokens = window − policyTextEstTokens − maxCheckerOutputTokens
 *                  − maxSegmentBytes/4 − 5%·window
 *   budgetChars  = floor(budgetTokens × 4)
 *   maxChars     = min(policy.maxContextChars, budgetChars)
 * A non-positive residual collapses to 0, which the assembler treats as
 * semantic_context_too_large (preserved content cannot fit).
 * If the window is unknown the admin-chosen `maxContextChars` is the cap.
 */
export function semanticContextBudgetChars(
  policy: SemanticGuardrailPolicy,
  contextWindowTokens: number | null,
): number {
  if (contextWindowTokens === null) return policy.maxContextChars;
  const policyTextTokens = Math.ceil(policy.policyText.length / CHARS_PER_TOKEN);
  const segmentReserveTokens = Math.ceil(policy.maxSegmentBytes / CHARS_PER_TOKEN);
  const marginTokens = Math.floor(contextWindowTokens * CONTEXT_WINDOW_MARGIN_RATIO);
  const budgetTokens =
    contextWindowTokens -
    policyTextTokens -
    policy.maxCheckerOutputTokens -
    segmentReserveTokens -
    marginTokens;
  if (budgetTokens <= 0) return 0;
  return Math.min(policy.maxContextChars, Math.floor(budgetTokens * CHARS_PER_TOKEN));
}
