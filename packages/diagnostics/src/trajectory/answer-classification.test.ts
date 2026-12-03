import { describe, it, expect } from 'vitest';
import {
  classifyAnswerRole,
  isActionNarration,
  isImperativeInstruction,
  isNonAnswerStatus,
  isProcessStatusHedge,
} from './answer-classification.js';
import { defaultDetectorEnvironment } from '../detectors/detector-environment.js';

const lexicon = defaultDetectorEnvironment().lexicon;

describe('isImperativeInstruction', () => {
  it('recognizes leading imperatives, optionally after "please"', () => {
    expect(isImperativeInstruction('Please apply the filters for bedrooms.')).toBe(true);
    expect(isImperativeInstruction('Navigate to the official website.')).toBe(true);
    expect(isImperativeInstruction('Set the end date to December 31.')).toBe(true);
  });

  it('drops a role vocative prefix', () => {
    expect(isImperativeInstruction('Assistant, please verify the result.')).toBe(true);
  });

  it('does not treat first-person reports as instructions', () => {
    expect(isImperativeInstruction('I clicked the button and saw the page.')).toBe(false);
  });

  it('returns false for empty input', () => {
    expect(isImperativeInstruction('')).toBe(false);
    expect(isImperativeInstruction(null)).toBe(false);
  });
});

describe('isNonAnswerStatus', () => {
  it('recognizes a short selection/boundary status', () => {
    expect(isNonAnswerStatus('No agent selected.', lexicon)).toBe(true);
  });

  it('recognizes a status prefix followed by a code fragment', () => {
    expect(
      isNonAnswerStatus('No agent selected. response = await client.create(messages)', lexicon),
    ).toBe(true);
  });

  it('recognizes a budget limit via the runtime lexicon', () => {
    expect(isNonAnswerStatus('Max time (1500s) reached.', lexicon)).toBe(true);
  });

  it('does not flag a user-facing prose answer', () => {
    expect(isNonAnswerStatus('The operating hours are 9am to 5pm.', lexicon)).toBe(false);
  });
});

describe('isActionNarration', () => {
  it('recognizes a first-person action report with a screenshot', () => {
    const text =
      "I typed 'query text' into the search box. Here is a screenshot of [query text](https://example.com/?q=query+text).";
    expect(isActionNarration(text, lexicon)).toBe(true);
  });

  it('does not flag a plain prose answer', () => {
    expect(isActionNarration('The answer is based on the gathered evidence.', lexicon)).toBe(false);
  });
});

describe('isProcessStatusHedge', () => {
  it('recognizes a process-only hedge with no finding', () => {
    expect(
      isProcessStatusHedge('I reviewed the request and summarized the background.', lexicon),
    ).toBe(true);
  });

  it('does not flag a process sentence that delivers a result', () => {
    expect(
      isProcessStatusHedge('I reviewed the document and found that the price is $5.', lexicon),
    ).toBe(false);
  });

  it('does not flag a non first-person answer', () => {
    expect(isProcessStatusHedge('The operating hours are 9am to 5pm.', lexicon)).toBe(false);
  });
});

describe('classifyAnswerRole', () => {
  it('falls back to prose answer', () => {
    expect(classifyAnswerRole('The operating hours are 9am to 5pm.', lexicon)).toBe('prose_answer');
  });

  it('classifies an action narration before an instruction', () => {
    const text =
      "I clicked 'X'. Here is a screenshot of [X](https://example.com). The viewport shows 10%.";
    expect(classifyAnswerRole(text, lexicon)).toBe('action_narration');
  });

  it('classifies an imperative instruction', () => {
    expect(classifyAnswerRole('Please visit the website and record the price.', lexicon)).toBe(
      'imperative_instruction',
    );
  });

  it('classifies a non-answer status', () => {
    expect(classifyAnswerRole('No agent selected.', lexicon)).toBe('non_answer_status');
  });
});
