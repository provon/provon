import { describe, expect, it } from 'vitest';
import { diagnosticEventFixture } from '../__fixtures__/diagnostic-trajectory.js';
import {
  ASSISTANT_FIRST_PERSON_PATTERN,
  classifyInterruptionEvidence,
  CONTENT_FILTER_PATTERN,
  isExplicitFailureNode,
  NEW_SEARCH_PATTERN,
  partialWorkText,
  PARTIAL_WORK_PATTERN,
  WEB_CHALLENGE_PATTERN,
} from './provider-interruption-cues.js';

const node = (partial: Parameters<typeof diagnosticEventFixture>[0] = {}) =>
  diagnosticEventFixture(partial);

describe('provider-interruption cues (centralized open-world vocabulary)', () => {
  it('web-challenge cue matches anti-bot interstitial text and is case-insensitive', () => {
    expect(WEB_CHALLENGE_PATTERN.test('Just a moment...')).toBe(true);
    expect(WEB_CHALLENGE_PATTERN.test('Verify you are human')).toBe(true);
    expect(WEB_CHALLENGE_PATTERN.test('Please solve the captcha')).toBe(true);
    expect(WEB_CHALLENGE_PATTERN.test('Cloudflare challenge')).toBe(true);
    expect(WEB_CHALLENGE_PATTERN.test('normal assistant answer')).toBe(false);
  });

  it('first-person assistant cue only matches assistant prose starting with "I "', () => {
    expect(ASSISTANT_FIRST_PERSON_PATTERN.test('I typed a query')).toBe(true);
    expect(ASSISTANT_FIRST_PERSON_PATTERN.test('I searched the site')).toBe(true);
    expect(ASSISTANT_FIRST_PERSON_PATTERN.test('the agent typed')).toBe(false);
    expect(ASSISTANT_FIRST_PERSON_PATTERN.test('ignored')).toBe(false);
  });

  it('partial-work cue detects incomplete tool coverage variants', () => {
    expect(PARTIAL_WORK_PATTERN.test('worked over 60% of the results')).toBe(true);
    expect(PARTIAL_WORK_PATTERN.test('partial output returned')).toBe(true);
    expect(PARTIAL_WORK_PATTERN.test('could only process 3 items')).toBe(false);
    expect(PARTIAL_WORK_PATTERN.test('full coverage returned')).toBe(false);
  });

  it('new-search cue recognizes a freshly typed/searched operation', () => {
    expect(NEW_SEARCH_PATTERN.test('I typed the query into the box')).toBe(true);
    expect(NEW_SEARCH_PATTERN.test('I googled the error')).toBe(true);
    expect(NEW_SEARCH_PATTERN.test('retried the same tool')).toBe(false);
  });

  it('content-filter cue names safety/guardrail interventions', () => {
    expect(CONTENT_FILTER_PATTERN.test('content filter blocked the response')).toBe(true);
    expect(CONTENT_FILTER_PATTERN.test('policy blocked output')).toBe(true);
    expect(CONTENT_FILTER_PATTERN.test('a normal result')).toBe(false);
  });

  it('isExplicitFailureNode honors error status, negative result, and hard-failure text', () => {
    expect(isExplicitFailureNode(node({ kind: 'error' }))).toBe(true);
    expect(isExplicitFailureNode(node({ status: 'error' }))).toBe(true);
    expect(isExplicitFailureNode(node({ isNegativeResult: true }))).toBe(true);
    expect(isExplicitFailureNode(node({ content: 'ENOENT: no such file' }))).toBe(true);
    expect(isExplicitFailureNode(node({ content: 'http 500 error' }))).toBe(true);
    expect(isExplicitFailureNode(node({ content: 'all good' }))).toBe(false);
  });

  it('partialWorkText combines content with the metadata summary', () => {
    const text = partialWorkText(
      node({ content: 'partial data', metadata: { summary: 'only 3 of 10' } }),
    );
    expect(text).toContain('partial data');
    expect(text).toContain('only 3 of 10');
  });

  it('classifyInterruptionEvidence orders runtime traceback before web challenge before direct error', () => {
    expect(
      classifyInterruptionEvidence(
        node({ title: 'runtime event', content: 'Traceback (most recent call last)' }),
      ),
    ).toBe('runtime_traceback');
    expect(
      classifyInterruptionEvidence(node({ content: 'just a moment, verify you are human' })),
    ).toBe('web_challenge_page');
    expect(classifyInterruptionEvidence(node({ kind: 'error', content: 'boom' }))).toBe(
      'direct_error',
    );
    expect(classifyInterruptionEvidence(node({ content: 'safety policy blocked it' }))).toBe(
      'mentioned',
    );
    expect(classifyInterruptionEvidence(node({ content: 'the agent mentioned an outage' }))).toBe(
      'narrative',
    );
    expect(classifyInterruptionEvidence(undefined)).toBe('narrative');
  });
});
