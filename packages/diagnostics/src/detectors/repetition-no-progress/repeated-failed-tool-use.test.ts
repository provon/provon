import { describe, expect, it } from 'vitest';
import type { Observation, DetectorContext } from '../index.js';
import type { DetectorInput } from '../types.js';
import {
  assistantMessage,
  makeDetectorInput,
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
