import type { AgentTaskMessageKind } from '@provon/tasks/tasks';

const SHELL_TOOL_NAMES = new Set(['bash', 'command', 'shell', 'terminal']);

/**
 * Tracks the newest `git push` attempt so a later successful push clears an
 * older rejected one. Unrelated tool calls after the push do not invalidate
 * its failure evidence — agents routinely run other commands before they stop.
 */
export class GitPushStatus {
  private pushCallId: string | null = null;
  authenticationFailed = false;

  get isTerminalAuthenticationFailure(): boolean {
    return this.authenticationFailed;
  }

  observe(kind: AgentTaskMessageKind, payload: Record<string, unknown>): void {
    const id = payload['call_id'];
    if (kind === 'tool_call') {
      if (typeof id === 'string' && id && isDirectGitPush(payload)) {
        this.pushCallId = id;
        this.authenticationFailed = false;
      }
      return;
    }
    if (kind !== 'tool_result') return;
    if (typeof id !== 'string' || !id || id !== this.pushCallId) return;
    const code = payload['exit_code'];
    const content = payload['content'];
    this.authenticationFailed =
      (typeof code === 'number' ? code !== 0 : payload['status'] === 'error') &&
      typeof content === 'string' &&
      isGitPushAuthenticationFailure(content);
  }
}

function isDirectGitPush(payload: Record<string, unknown>): boolean {
  const name = payload['name'];
  if (typeof name !== 'string' || !SHELL_TOOL_NAMES.has(name.toLowerCase())) return false;
  const input = payload['input'];
  if (!input || typeof input !== 'object') return false;
  const raw = (input as Record<string, unknown>)['command'];
  if (typeof raw !== 'string') return false;
  const command = raw
    .trim()
    .replace(/^\/(?:bin|usr\/bin)\/(?:bash|zsh|sh) -(?:lc|c) (['"])(.*)\1$/, '$2')
    .replace(/\s*2>&1\s*/g, ' ');
  return /^(?:cd\s+[^;&|]+\s*&&\s*)?git(?:\s+(?:-C\s+[^\s;&|]+|-c\s+[^\s;&|]+))*\s+push(?:\s+[^;&|\r\n`$<>]*)?$/.test(
    command,
  );
}

/** Normalize a paired Git tool result before it reaches the checks domain. */
function isGitPushAuthenticationFailure(output: string): boolean {
  return (
    /(?:^|\n)(?:(?:remote|fatal):[ \t]*)+(?:authentication failed\b|invalid username or token\b|support for password authentication was removed\b|could not read (?:username|password)\b)/i.test(
      output,
    ) ||
    /(?:^|\n)(?:[^ \t\r\n]+@[^ \t\r\n]+: )?Permission denied \(publickey(?:,[^)\r\n]+)?\)\.?[ \t]*(?:\r?\n|$)/i.test(
      output,
    )
  );
}
