import { describe, expect, it } from 'vitest';
import { hookPhaseForEvent, tracePolicyForEvent } from './hook-event-phase.js';

describe('hookPhaseForEvent', () => {
  it.each(['preToolUse', 'PreToolUse', 'pre_tool_use', 'pre-tool-use', 'preTool'])(
    'classifies decision token %s as decision',
    (event) => {
      expect(hookPhaseForEvent(event)).toBe('decision');
    },
  );

  it.each([
    'postToolUse',
    'PostToolUse',
    'postToolUseFailure',
    'stop',
    'Stop',
    'sessionEnd',
    'session_idle',
    'preCompact',
    'SubagentStop',
    '',
  ])('classifies evidence token %j as evidence', (event) => {
    expect(hookPhaseForEvent(event)).toBe('evidence');
  });

  it('treats missing tokens as evidence', () => {
    expect(hookPhaseForEvent(undefined)).toBe('evidence');
    expect(hookPhaseForEvent(null)).toBe('evidence');
  });
});

describe('tracePolicyForEvent', () => {
  it('keeps decision events out of trace delivery policy', () => {
    expect(tracePolicyForEvent('PreToolUse')).toEqual({
      phase: 'decision',
      delivery: 'detached',
      root: 'normal',
    });
  });

  it.each(['PreCompact', 'pre_compact', 'pre-compact'])(
    'makes %s a bounded barrier that forces the root',
    (event) => {
      expect(tracePolicyForEvent(event)).toMatchObject({
        phase: 'evidence',
        delivery: 'barrier',
        root: 'force',
      });
    },
  );

  it.each([
    ['Stop', 'force'],
    ['sessionEnd', 'force'],
    ['session_shutdown', 'force'],
    ['agent_settled', 'force'],
    ['session.idle', 'force'],
    ['turn_end', 'force'],
    ['SubagentStop', 'force'],
    ['PostCompact', 'force'],
  ])('forces root for lifecycle token %s', (event, root) => {
    expect(tracePolicyForEvent(event).root).toBe(root);
  });

  it.each(['PostToolUse', 'postToolUseFailure', 'tool_result', 'tool_execution_end'])(
    'uses normal root policy for result token %s',
    (event) => {
      expect(tracePolicyForEvent(event)).toMatchObject({
        phase: 'evidence',
        delivery: 'detached',
        root: 'normal',
      });
    },
  );
});
