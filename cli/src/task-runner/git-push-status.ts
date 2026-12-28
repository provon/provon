import type { AgentTaskMessageKind } from '@provon/tasks/tasks';

/** Track only the newest observed push, so a retry invalidates older failure evidence. */
export class GitPushStatus {
  private callId: string | null = null;
  private lastToolCall: string | null = null;
  authenticationFailed = false;

  get isTerminalAuthenticationFailure(): boolean {
    return this.authenticationFailed && this.callId === this.lastToolCall;
  }

  observe(kind: AgentTaskMessageKind, payload: Record<string, unknown>): void {
    const id = payload['call_id'];
    if (kind === 'tool_call') this.lastToolCall = typeof id === 'string' ? id : null;
    if (typeof id !== 'string' || !id) return;
    if (kind === 'tool_call' && isDirectGitPush(payload)) {
      this.callId = id;
      this.authenticationFailed = false;
    } else if (kind === 'tool_result' && id === this.callId) {
      const code = payload['exit_code'];
      const content = payload['content'];
      this.authenticationFailed =
        (typeof code === 'number' ? code !== 0 : payload['status'] === 'error') &&
        typeof content === 'string' &&
        isGitPushAuthenticationFailure(content);
    }
  }
}

function isDirectGitPush(payload: Record<string, unknown>): boolean {
  const name = payload['name'];
  if (typeof name !== 'string' || !['bash', 'command'].includes(name.toLowerCase())) return false;
  const input = payload['input'];
  if (!input || typeof input !== 'object') return false;
  const raw = (input as Record<string, unknown>)['command'];
  if (typeof raw !== 'string') return false;
  const command = raw
    .trim()
    .replace(/^\/(?:bin|usr\/bin)\/(?:bash|zsh|sh) -(?:lc|c) (['"])(.*)\1$/, '$2');
  return /^git[ \t]+push(?:[ \t]+[^;&|\r\n`$<>]*)?$/.test(command);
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
