import { describe, expect, it } from 'vitest';
import {
  extractMemoryContextQuery,
  memoryContextEventKind,
  memoryContextHost,
  renderMemoryContextOutput,
} from './memory-context-output.js';

describe('memoryContextEventKind', () => {
  it('recognizes session start tokens across host spellings', () => {
    expect(memoryContextEventKind('sessionstart')).toBe('session_start');
  });

  it('recognizes prompt submit tokens including Cursor beforeSubmitPrompt', () => {
    expect(memoryContextEventKind('userpromptsubmit')).toBe('user_prompt_submit');
    expect(memoryContextEventKind('beforesubmitprompt')).toBe('user_prompt_submit');
  });

  it('ignores unrelated events', () => {
    expect(memoryContextEventKind('pretooluse')).toBeNull();
    expect(memoryContextEventKind('stop')).toBeNull();
    expect(memoryContextEventKind('')).toBeNull();
  });
});

describe('memoryContextHost', () => {
  it('maps Claude aliases', () => {
    expect(memoryContextHost('claude')).toBe('claude');
    expect(memoryContextHost('Claude-Code')).toBe('claude');
  });

  it('maps Cursor aliases', () => {
    expect(memoryContextHost('cursor')).toBe('cursor');
    expect(memoryContextHost('cursor-agent')).toBe('cursor');
  });

  it('keeps plugin-based and unverified hosts on MCP', () => {
    expect(memoryContextHost('codex')).toBeNull();
    expect(memoryContextHost('opencode')).toBeNull();
    expect(memoryContextHost('pi')).toBeNull();
    expect(memoryContextHost('dsh')).toBeNull();
  });
});

describe('renderMemoryContextOutput', () => {
  it('renders the Claude SessionStart nested contract', () => {
    const output = JSON.parse(
      renderMemoryContextOutput('claude', 'session_start', 'remember pnpm')!,
    );
    expect(output).toEqual({
      hookSpecificOutput: {
        hookEventName: 'SessionStart',
        additionalContext: 'remember pnpm',
      },
    });
  });

  it('renders UserPromptSubmit with the matching event name for Cursor', () => {
    const output = JSON.parse(renderMemoryContextOutput('cursor', 'user_prompt_submit', 'ctx')!);
    expect(output.hookSpecificOutput.hookEventName).toBe('UserPromptSubmit');
    expect(output.hookSpecificOutput.additionalContext).toBe('ctx');
  });

  it('returns null for empty or whitespace-only context', () => {
    expect(renderMemoryContextOutput('claude', 'session_start', '   ')).toBeNull();
  });

  it('preserves untrusted memory text verbatim (no re-interpolation)', () => {
    const context = '{{not a template}} <script>x</script>';
    const raw = renderMemoryContextOutput('cursor', 'session_start', context)!;
    expect(JSON.parse(raw).hookSpecificOutput.additionalContext).toBe(context);
  });
});

describe('extractMemoryContextQuery', () => {
  it('reads the common prompt fields and bounds length', () => {
    expect(extractMemoryContextQuery({ prompt: '  hello  ' })).toBe('hello');
    expect(extractMemoryContextQuery({ text: 'from text' })).toBe('from text');
    expect(extractMemoryContextQuery({ message: 'from message' })).toBe('from message');
    expect(extractMemoryContextQuery({ prompt: 'x'.repeat(300) })).toHaveLength(200);
  });

  it('returns undefined for session-start payloads and non-objects', () => {
    expect(extractMemoryContextQuery({ session_id: 's1' })).toBeUndefined();
    expect(extractMemoryContextQuery(null)).toBeUndefined();
    expect(extractMemoryContextQuery('nope')).toBeUndefined();
  });
});
