/**
 * Host-specific stdout contract for automatic session-start context injection.
 *
 * A hook can only inject context where the host documents an output channel.
 * Claude Code, Codex, and Cursor all accept the nested Claude-style
 * `hookSpecificOutput.additionalContext` response. The agent catalog's
 * `sessionContextOutput` capability records which hosts accept it; every other
 * host reads project memory and check rules through the API.
 *
 * This module is pure and side-effect free so each host contract is unit
 * testable without spawning a process.
 */

/** Compacted event token that carries a session-start context contribution. */
const SESSION_START_TOKEN = 'sessionstart';

/** Whether a compacted hook event token asks for the session-start context. */
export function isSessionStartEvent(compactEventToken: string): boolean {
  return compactEventToken === SESSION_START_TOKEN;
}

/**
 * Render the stdout JSON the host reads as additional context. Returns `null`
 * for an empty contribution; callers must skip writing in that case.
 */
export function renderSessionContextOutput(context: string): string | null {
  const trimmed = context.trim();
  if (!trimmed) return null;
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'SessionStart',
      additionalContext: context,
    },
  });
}
