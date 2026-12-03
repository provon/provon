import { describe, expect, it } from 'vitest';
import { createDetectorEnvironment } from '../../detectors/detector-environment.js';
import { reconstructDelegatedTask, taskTermsSignature } from './task-lifecycle.js';

/**
 * The task key-term filter consults the compiled `functionWords` lexicon
 * table rather than a hardcoded stop set. These tests lock in that the
 * narration/function vocabulary (also used by the repetition detector) is what
 * gets dropped, so a deployment extends one table instead of two.
 */
describe('delegated-tasks key-term filtering', () => {
  const env = createDetectorEnvironment();

  it('drops plan-narration verbs and grammatical function words from key terms', () => {
    const task = reconstructDelegatedTask(
      env,
      'please search the official website for the X100 model price',
      2,
      14,
    );
    expect(task).not.toBeNull();
    const terms = task!.keyTerms;
    // Narration text must not become a key term.
    expect(terms).not.toContain('please');
    expect(terms).not.toContain('search');
    expect(terms).not.toContain('official');
    expect(terms).not.toContain('website');
    // The actual subject survives.
    expect(terms).toContain('x100');
    expect(terms).toContain('model');
  });

  it('treats every narration/function word as a drop via the functionWords lexicon table', () => {
    // Previously hardcoded STOP_TOKENS words must now resolve through the
    // compiled functionWords table so tasks and the repetition detector
    // agree on what counts as content.
    for (const word of [
      'please',
      'search',
      'find',
      'check',
      'retrieve',
      'review',
      'open',
      'click',
      'information',
      'website',
      'link',
      'source',
      'where',
      'through',
      'within',
      'current',
    ]) {
      expect(env.lexicon.matches('functionWords', word), word).toBe(true);
    }
  });

  it('taskTermsSignature takes the lexicon and drops function words', () => {
    const signature = taskTermsSignature(
      env.lexicon,
      'please search the annual revenue report for details',
    );
    expect(signature).not.toContain('search');
    expect(signature).not.toContain('please');
    expect(signature).not.toContain('details');
    expect(signature).toContain('annual');
    expect(signature).toContain('revenue');
  });
});
