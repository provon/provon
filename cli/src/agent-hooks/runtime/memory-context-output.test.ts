import { describe, expect, it } from 'vitest';
import { isSessionStartEvent, renderMemoryContextOutput } from './memory-context-output.js';

describe('isSessionStartEvent', () => {
  it('recognizes only the compacted session-start token', () => {
    expect(isSessionStartEvent('sessionstart')).toBe(true);
    expect(isSessionStartEvent('userpromptsubmit')).toBe(false);
    expect(isSessionStartEvent('pretooluse')).toBe(false);
    expect(isSessionStartEvent('')).toBe(false);
  });
});

describe('renderMemoryContextOutput', () => {
  it('renders the SessionStart nested contract', () => {
    const output = JSON.parse(renderMemoryContextOutput('remember pnpm')!);
    expect(output).toEqual({
      hookSpecificOutput: {
        hookEventName: 'SessionStart',
        additionalContext: 'remember pnpm',
      },
    });
  });

  it('returns null for empty or whitespace-only context', () => {
    expect(renderMemoryContextOutput('   ')).toBeNull();
  });

  it('preserves untrusted memory text verbatim (no re-interpolation)', () => {
    const context = '{{not a template}} <script>x</script>';
    const raw = renderMemoryContextOutput(context)!;
    expect(JSON.parse(raw).hookSpecificOutput.additionalContext).toBe(context);
  });
});
