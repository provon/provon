import { describe, expect, it } from 'vitest';
import { pendingToolCall, pendingToolCallKind } from './tool-action.js';

describe('pendingToolCall host tool names', () => {
  it('classifies shell and file tools used by newly supported hosts', () => {
    expect(pendingToolCallKind('Execute')).toBe('shell');
    expect(pendingToolCallKind('run_shell_command')).toBe('shell');
    expect(pendingToolCallKind('run_code')).toBe('shell');
    expect(pendingToolCallKind('code_action')).toBe('file_write');
  });

  it('extracts the Antigravity Path target for code_action', () => {
    const action = pendingToolCall({
      toolName: 'code_action',
      arguments: { Path: '/repo/src/index.ts' },
    });
    expect(action.kind).toBe('file_write');
    expect(action.files).toEqual(['/repo/src/index.ts']);
  });
});
