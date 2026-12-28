import { describe, expect, it } from 'vitest';
import { GitPushStatus } from './git-push-status.js';

describe('terminal Git push authentication', () => {
  it('requires paired shell evidence and stops flagging the run when a retry succeeds', () => {
    const push = new GitPushStatus();
    const failure = { status: 'error', content: 'remote: Invalid username or token.' };
    push.observe('tool_result', { call_id: 'missing', ...failure });
    expect(push.isTerminalAuthenticationFailure).toBe(false);
    push.observe('tool_call', {
      call_id: 'first',
      name: 'Bash',
      input: { command: 'git push origin HEAD' },
    });
    push.observe('tool_result', { call_id: 'first', ...failure });
    expect(push.isTerminalAuthenticationFailure).toBe(true);
    push.observe('tool_call', {
      call_id: 'retry',
      name: 'command',
      input: { command: '/bin/zsh -lc "git push origin HEAD"' },
    });
    expect(push.isTerminalAuthenticationFailure).toBe(false);
    push.observe('tool_result', {
      call_id: 'retry',
      status: 'completed',
      exit_code: 0,
      content: 'Done',
    });
    expect(push.isTerminalAuthenticationFailure).toBe(false);
  });

  it('leaves optional pushes superseded by further tool work out of the blocker', () => {
    const push = new GitPushStatus();
    push.observe('tool_call', { call_id: 'first', name: 'Bash', input: { command: 'git push' } });
    push.observe('tool_result', {
      call_id: 'first',
      status: 'error',
      content: 'git@example.test: Permission denied (publickey).',
    });
    expect(push.isTerminalAuthenticationFailure).toBe(true);
    push.observe('tool_call', { call_id: 'other', name: 'publish_branch', input: {} });
    expect(push.isTerminalAuthenticationFailure).toBe(false);
  });
});
