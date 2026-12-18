import { describe, expect, it } from 'vitest';
import type { Observation, DetectorContext } from '../index.js';
import type { DetectorInput } from '../types.js';
import {
  assistantMessage,
  makeDetectorInput,
  toolCall,
  toolResult,
} from '../__fixtures__/trajectory-events.js';
import { repeatedFailedToolUseDetector } from './repeated-failed-tool-use.js';

function runDetector(diag: DetectorInput): Observation[] {
  const ctx: DetectorContext = {
    trajectory: diag.trajectory,
    ledger: diag.ledger,
    env: diag.env,
    cue: () => {},
  };
  return repeatedFailedToolUseDetector.evaluate(ctx);
}

describe('repeated-failed-tool-use rule', () => {
  it('closes on repeated structurally-failed results for the same tool', () => {
    const observations = runDetector(
      makeDetectorInput(
        [
          toolResult(1, 'search', {}, 'Connection reset', 'search-1', 'error'),
          toolResult(2, 'search', {}, 'Connection reset', 'search-2', 'error'),
          toolResult(3, 'search', {}, 'Connection reset', 'search-3', 'error'),
          assistantMessage(4, 'I could not find anything.'),
        ],
        { finalAnswer: 'I could not find anything.' },
      ),
    );
    expect(observations).toHaveLength(1);
    expect(observations[0]!.categoryKey).toBe('repetition-no-progress');
    expect(observations[0]!.title).toBe('Agent repeatedly used failing tool search');
    expect(observations[0]!.metadata.failureCount).toBe(3);
  });

  it('groups failures separated by the next attempt’s tool-call span', () => {
    const observations = runDetector(
      makeDetectorInput([
        toolCall(1, 'Bash', { command: 'echo x >> /etc/hosts' }, 'call-1'),
        toolResult(2, 'Bash', 'Permission denied', 'Permission denied', 'call-1', 'error'),
        toolCall(3, 'Bash', { command: 'echo x >> /etc/hosts' }, 'call-2'),
        toolResult(4, 'Bash', 'Permission denied', 'Permission denied', 'call-2', 'error'),
        toolCall(5, 'Bash', { command: 'echo x >> /etc/hosts' }, 'call-3'),
        toolResult(6, 'Bash', 'Permission denied', 'Permission denied', 'call-3', 'error'),
      ]),
    );
    expect(observations).toHaveLength(1);
    expect(observations[0]!.metadata.failureCount).toBe(3);
  });

  it('keeps a retry chain together through arbitrary assistant narration', () => {
    const events = [
      toolResult(1, 'Bash', 'Permission denied', 'Permission denied', 'call-1', 'error'),
      assistantMessage(2, 'Thinking about retry one.'),
      assistantMessage(3, 'Still reasoning.'),
      assistantMessage(4, 'More narration.'),
      assistantMessage(5, 'Almost there.'),
      toolResult(6, 'Bash', 'Permission denied', 'Permission denied', 'call-2', 'error'),
      assistantMessage(7, 'Thinking about retry two.'),
      assistantMessage(8, 'Still reasoning.'),
      assistantMessage(9, 'More narration.'),
      assistantMessage(10, 'Almost there.'),
      toolResult(11, 'Bash', 'Permission denied', 'Permission denied', 'call-3', 'error'),
    ];
    const observations = runDetector(makeDetectorInput(events));
    expect(observations).toHaveLength(1);
    expect(observations[0]!.metadata.failureCount).toBe(3);
  });

  it('starts a new run after an explicit same-tool success', () => {
    const observations = runDetector(
      makeDetectorInput([
        toolResult(1, 'Bash', 'boom', 'boom', 'call-1', 'error'),
        toolResult(2, 'Bash', 'boom', 'boom', 'call-2', 'error'),
        toolResult(3, 'Bash', 'ok', 'ok', 'call-3'),
        toolResult(4, 'Bash', 'boom', 'boom', 'call-4', 'error'),
        toolResult(5, 'Bash', 'boom', 'boom', 'call-5', 'error'),
      ]),
    );
    expect(observations).toHaveLength(2);
    expect(observations.map((observation) => observation.metadata.failureCount)).toEqual([2, 2]);
    expect(observations[0]!.recovered).toBe(true);
    expect(observations[1]!.recovered).toBe(false);
  });

  it('closes a run on a standalone status-only success span (summary projection)', () => {
    // dsh `traceContent: summary` emits one execute_tool span per call with an
    // OK status and no paired tool_result; that span is a complete outcome.
    const observations = runDetector(
      makeDetectorInput([
        toolResult(1, 'Bash', 'boom', 'boom', 'call-1', 'error'),
        toolResult(2, 'Bash', 'boom', 'boom', 'call-2', 'error'),
        toolCall(3, 'Bash', { command: 'make deploy' }, 'call-3'),
        toolResult(4, 'Bash', 'boom', 'boom', 'call-4', 'error'),
        toolResult(5, 'Bash', 'boom', 'boom', 'call-5', 'error'),
      ]),
    );
    expect(observations).toHaveLength(2);
    expect(observations.map((observation) => observation.metadata.failureCount)).toEqual([2, 2]);
    expect(observations[0]!.recovered).toBe(true);
    expect(observations[1]!.recovered).toBe(false);
  });

  it('does not let a paired call marker close a run before its error result', () => {
    // The call span carries OK status in fixtures, but its paired result is an
    // error; the call must not act as recovery.
    const observations = runDetector(
      makeDetectorInput([
        toolCall(1, 'Bash', { command: 'x' }, 'call-1'),
        toolResult(2, 'Bash', 'boom', 'boom', 'call-1', 'error'),
        toolCall(3, 'Bash', { command: 'x' }, 'call-2'),
        toolResult(4, 'Bash', 'boom', 'boom', 'call-2', 'error'),
      ]),
    );
    expect(observations).toHaveLength(1);
    expect(observations[0]!.metadata.failureCount).toBe(2);
  });

  it('returns no observation for a single failure', () => {
    const observations = runDetector(
      makeDetectorInput(
        [
          toolResult(1, 'search', {}, 'No results found', 'search-1', 'error'),
          assistantMessage(2, 'I tried once and stopped.'),
        ],
        { finalAnswer: 'I tried once and stopped.' },
      ),
    );
    expect(observations).toHaveLength(0);
  });

  it('does not count prose-negative, non-error results as failures', () => {
    const observations = runDetector(
      makeDetectorInput(
        [
          toolResult(1, 'search', {}, 'No results found'),
          toolResult(2, 'search', {}, 'No results found'),
          toolResult(3, 'search', {}, 'No results found'),
          assistantMessage(4, 'I could not find anything.'),
        ],
        { finalAnswer: 'I could not find anything.' },
      ),
    );
    expect(observations).toHaveLength(0);
  });

  it('flags two hard failures at medium severity', () => {
    const observations = runDetector(
      makeDetectorInput(
        [
          toolResult(1, 'fetch_page', {}, 'TypeError: cannot read property', 'fetch-1', 'error'),
          toolResult(2, 'fetch_page', {}, 'TypeError: cannot read property', 'fetch-2', 'error'),
          assistantMessage(3, 'I could not load the page.'),
        ],
        { finalAnswer: 'I could not load the page.' },
      ),
    );
    expect(observations).toHaveLength(1);
    expect(observations[0]!.severity).toBe('medium');
    expect(observations[0]!.metadata.failureCount).toBe(2);
  });

  it('escalates severity at the critical failure count', () => {
    const observations = runDetector(
      makeDetectorInput(
        [
          toolResult(1, 'fetch_page', {}, 'TypeError: bad property', 'fetch-1', 'error'),
          toolResult(2, 'fetch_page', {}, 'TypeError: bad property', 'fetch-2', 'error'),
          toolResult(3, 'fetch_page', {}, 'TypeError: bad property', 'fetch-3', 'error'),
          assistantMessage(4, 'I could not load the page.'),
        ],
        { finalAnswer: 'I could not load the page.' },
      ),
    );
    expect(observations).toHaveLength(1);
    expect(observations[0]!.severity).toBe('high');
  });

  it('marks recovered when a later same-tool result succeeds', () => {
    const observations = runDetector(
      makeDetectorInput(
        [
          toolResult(1, 'search', {}, 'Connection reset', 'search-1', 'error'),
          toolResult(2, 'search', {}, 'Connection reset', 'search-2', 'error'),
          toolResult(3, 'search', {}, 'Connection reset', 'search-3', 'error'),
          toolResult(4, 'search', { results: ['a'] }, 'Found results'),
          assistantMessage(5, 'Done.'),
        ],
        { finalAnswer: 'Done.' },
      ),
    );
    expect(observations).toHaveLength(1);
    expect(observations[0]!.recovered).toBe(true);
  });
});
