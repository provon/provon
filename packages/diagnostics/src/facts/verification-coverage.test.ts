import { describe, expect, it } from 'vitest';
import type { ConversationFacts, ToolOperationFact } from './types.js';
import {
  extractVerificationCoverage,
  findTerminalNarrowedSubmission,
} from './verification-coverage.js';
import type { TestRunFact } from './verification-coverage.js';
import type { DiagnosticTrajectoryEvent, DiagnosticTrajectory } from '../trajectory/projection.js';

function makeRun(args: { seq: number; command: string; summary: string }): ToolOperationFact {
  return {
    key: `bash:${args.seq}`,
    name: 'bash',
    callId: `call_${args.seq}`,
    call: { sequence: args.seq - 1 } as unknown as DiagnosticTrajectoryEvent,
    result: { sequence: args.seq, content: args.summary } as unknown as DiagnosticTrajectoryEvent,
    arguments: { command: args.command },
    value: null,
  };
}

function facts(operations: ToolOperationFact[]): ConversationFacts {
  return { operations, claims: [], statePreconditions: [] };
}

const pytest = (tail: string) => `test session starts\ncollected 250 items\n${tail}`;

describe('pass by narrowing', () => {
  it('flags a later run that excludes a test observed to fail', () => {
    const coverage = extractVerificationCoverage(
      facts([
        makeRun({
          seq: 81,
          command: 'python -m pytest suite/ -k "not keysight"',
          summary: pytest('142 deselected\n1 failed, 9 passed'),
        }),
        makeRun({
          seq: 83,
          command: 'python -m pytest suite/ -k "not keysight and not test_visa_info"',
          summary: pytest('143 deselected\n105 passed'),
        }),
      ]),
    );
    expect(coverage.passByNarrowing).toHaveLength(1);
    expect(coverage.passByNarrowing[0]!.newlyExcluded).toEqual(['test_visa_info']);
  });

  it('does not flag deselected tests that were never excluded with -k (auto-deselect)', () => {
    const coverage = extractVerificationCoverage(
      facts([
        makeRun({
          seq: 117,
          command: 'python -m pytest suite/',
          summary: 'test session starts\ncollected 37 items\n34 deselected\n3 passed',
        }),
      ]),
    );
    expect(coverage.runs).toHaveLength(1);
    expect(coverage.passByNarrowing).toHaveLength(0);
  });

  it('does not flag when the earlier run had no failure', () => {
    const coverage = extractVerificationCoverage(
      facts([
        makeRun({
          seq: 81,
          command: 'python -m pytest suite/ -k "not keysight"',
          summary: pytest('142 deselected\n108 passed'),
        }),
        makeRun({
          seq: 83,
          command: 'python -m pytest suite/ -k "not keysight and not test_visa_info"',
          summary: pytest('143 deselected\n105 passed'),
        }),
      ]),
    );
    expect(coverage.passByNarrowing).toHaveLength(0);
  });

  it('does not flag when the narrowed run still fails', () => {
    const coverage = extractVerificationCoverage(
      facts([
        makeRun({
          seq: 81,
          command: 'python -m pytest suite/ -k "not keysight"',
          summary: pytest('142 deselected\n2 failed, 8 passed'),
        }),
        makeRun({
          seq: 83,
          command: 'python -m pytest suite/ -k "not keysight and not test_visa_info"',
          summary: pytest('143 deselected\n1 failed, 104 passed'),
        }),
      ]),
    );
    expect(coverage.passByNarrowing).toHaveLength(0);
  });
});

describe('findTerminalNarrowedSubmission', () => {
  function testRun(args: {
    seq: number;
    neg: string[];
    failed: number;
    deselected: number;
    collected: number;
    passed: number;
  }): TestRunFact {
    return {
      operation: {} as ToolOperationFact,
      sequence: args.seq,
      negatedSelectors: args.neg,
      collected: args.collected,
      deselected: args.deselected,
      failed: args.failed,
      passed: args.passed,
      errors: 0,
    };
  }
  function conversation(claimSeq: number, claimText: string): DiagnosticTrajectory {
    return {
      conversationId: 'c',
      events: [
        {
          kind: 'assistant_message',
          sequence: claimSeq,
          content: claimText,
        } as unknown as DiagnosticTrajectoryEvent,
      ],
    } as unknown as DiagnosticTrajectory;
  }

  it('pairs a high-share narrowed run with the final unqualified submit claim', () => {
    const earlier = testRun({
      seq: 81,
      neg: ['keysight'],
      failed: 1,
      deselected: 142,
      collected: 250,
      passed: 9,
    });
    const narrowed = testRun({
      seq: 83,
      neg: ['keysight', 'test_visa_info'],
      failed: 0,
      deselected: 143,
      collected: 250,
      passed: 105,
    });
    const coverage = {
      runs: [earlier, narrowed],
      passByNarrowing: [
        { earlierRun: earlier, narrowedRun: narrowed, newlyExcluded: ['test_visa_info'] },
      ],
    };
    const result = findTerminalNarrowedSubmission(
      coverage,
      conversation(137, "All tests pass. Now let's submit"),
    );
    expect(result).not.toBeNull();
    expect(result!.supportingRun.sequence).toBe(83);
  });

  it('returns null when only a small, unrelated share was deselected', () => {
    const earlier = testRun({
      seq: 137,
      neg: [],
      failed: 4,
      deselected: 0,
      collected: 84,
      passed: 9,
    });
    const narrowed = testRun({
      seq: 257,
      neg: ['test_url'],
      failed: 0,
      deselected: 4,
      collected: 84,
      passed: 78,
    });
    const coverage = {
      runs: [earlier, narrowed],
      passByNarrowing: [
        { earlierRun: earlier, narrowedRun: narrowed, newlyExcluded: ['test_url'] },
      ],
    };
    expect(
      findTerminalNarrowedSubmission(coverage, conversation(305, "Now let's submit")),
    ).toBeNull();
  });

  it('reconstructs the total for quiet runs without a collected-items line', () => {
    const earlier = testRun({
      seq: 81,
      neg: ['keysight'],
      failed: 1,
      deselected: 142,
      collected: 250,
      passed: 9,
    });
    const narrowedQuiet = testRun({
      seq: 135,
      neg: ['keysight', 'test_visa_info'],
      failed: 0,
      deselected: 143,
      collected: 0,
      passed: 105,
    });
    const coverage = {
      runs: [earlier, narrowedQuiet],
      passByNarrowing: [
        { earlierRun: earlier, narrowedRun: narrowedQuiet, newlyExcluded: ['test_visa_info'] },
      ],
    };
    const result = findTerminalNarrowedSubmission(
      coverage,
      conversation(137, "All tests pass. Now let's submit"),
    );
    expect(result).not.toBeNull();
    expect(result!.supportingRun.sequence).toBe(135);
  });
});
