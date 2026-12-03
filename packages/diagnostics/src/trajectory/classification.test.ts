import { describe, expect, it } from 'vitest';
import { BUILTIN_LEXICON_TABLES, compileLexicon } from '../lexicon/index.js';
import { createDiagnosticTrajectoryClassifier } from './classification.js';
import type { DiagnosticTrajectoryEvent } from './model.js';

const lexicon = compileLexicon(BUILTIN_LEXICON_TABLES);
const classifier = createDiagnosticTrajectoryClassifier({ lexicon });

function event(partial: Partial<DiagnosticTrajectoryEvent>): DiagnosticTrajectoryEvent {
  return partial as unknown as DiagnosticTrajectoryEvent;
}

describe('classifier.isNegative', () => {
  it('marks an explicit error status negative', () => {
    expect(classifier.isNegative(event({ status: 'error' }))).toBe(true);
  });

  it('marks a genuine failure in execution text negative', () => {
    expect(classifier.isNegative(event({ content: 'Traceback: command failed' }))).toBe(true);
  });

  it('does not classify a think tool quoting an error as negative', () => {
    expect(
      classifier.isNegative(
        event({ toolName: 'think', content: 'The error indicates I should recalculate.' }),
      ),
    ).toBe(false);
  });

  it('does not classify a reasoning scratchpad tool as negative', () => {
    expect(
      classifier.isNegative(
        event({ toolName: 'inner_monologue', content: 'reflection on a failure' }),
      ),
    ).toBe(false);
  });

  it('still honors an explicit error status on a reasoning tool', () => {
    expect(classifier.isNegative(event({ toolName: 'think', status: 'error' }))).toBe(true);
  });
});
