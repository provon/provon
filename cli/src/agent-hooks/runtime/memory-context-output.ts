/**
 * Host-specific stdout contracts for automatic memory injection.
 *
 * A hook can only inject context where the host documents an output channel.
 * Claude Code and Cursor both accept the nested Claude-style
 * `hookSpecificOutput.additionalContext` response (Cursor documents nested
 * `hookSpecificOutput` compatibility and maps `SessionStart`/
 * `UserPromptSubmit` to its native `sessionStart`/`beforeSubmitPrompt`
 * events). Other hosts (Codex, OpenCode, Pi) do not expose a verified
 * synchronous context-output contract through these JSON hooks, so they read
 * MEMORY.md or the Memory REST API and return `null` here.
 *
 * This module is pure and side-effect free so each host contract is unit
 * testable without spawning a process.
 */

export type MemoryContextHost = 'claude' | 'cursor';

export type MemoryContextEventKind = 'session_start' | 'user_prompt_submit';

/** Compacted event tokens that carry a fresh context contribution. */
const SESSION_START_TOKENS = new Set(['sessionstart']);
const USER_PROMPT_SUBMIT_TOKENS = new Set(['userpromptsubmit', 'beforesubmitprompt']);

/** Resolve a compacted hook event token to the context event kind, if any. */
export function memoryContextEventKind(compactEventToken: string): MemoryContextEventKind | null {
  if (SESSION_START_TOKENS.has(compactEventToken)) return 'session_start';
  if (USER_PROMPT_SUBMIT_TOKENS.has(compactEventToken)) return 'user_prompt_submit';
  return null;
}

/** Map a runtime source identifier to a host with a verified output contract. */
export function memoryContextHost(source: string): MemoryContextHost | null {
  switch (source.trim().toLowerCase()) {
    case 'claude':
    case 'claude-code':
    case 'codebuddy':
    case 'droid':
    case 'qwen':
    case 'qoder':
    case 'kimi':
    case 'zcode':
    case 'minimax':
    case 'trae':
    case 'workbuddy':
      return 'claude';
    case 'cursor':
    case 'cursor-agent':
      return 'cursor';
    default:
      return null;
  }
}

/** Canonical Claude event name carried inside `hookSpecificOutput`. */
export function memoryContextHookEventName(kind: MemoryContextEventKind): string {
  return kind === 'session_start' ? 'SessionStart' : 'UserPromptSubmit';
}

/**
 * Render the stdout JSON the host reads as additional context. Returns `null`
 * for an empty contribution; callers must skip writing in that case.
 */
export function renderMemoryContextOutput(
  _host: MemoryContextHost,
  kind: MemoryContextEventKind,
  context: string,
): string | null {
  const trimmed = context.trim();
  if (!trimmed) return null;
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: memoryContextHookEventName(kind),
      additionalContext: context,
    },
  });
}

/**
 * Extract the user query used to rank memory context from a host payload.
 * Session-start payloads carry no prompt; prompt-submit payloads name it
 * differently across hosts, so accept the common fields defensively.
 */
export function extractMemoryContextQuery(payload: unknown): string | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const record = payload as Record<string, unknown>;
  for (const key of ['prompt', 'text', 'message', 'userPrompt']) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 200);
  }
  return undefined;
}
