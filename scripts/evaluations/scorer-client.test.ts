import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  assertScorerPredictionTotal,
  resolveAtdBenchEntry,
  type BenchmarkScoreLike,
} from './scorer-client.js';

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function createAtdBenchCheckout(): string {
  const directory = mkdtempSync(join(tmpdir(), 'provon-atd-bench-'));
  temporaryDirectories.push(directory);
  return directory;
}

function touch(path: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, '');
}

/** Build a minimal aggregate score whose per-case predicted counts sum to the given total. */
function scoreWithPredictedTotals(perCase: number[]): BenchmarkScoreLike {
  return {
    confirmedPrecision: 0,
    confirmedRecall: 0,
    confirmedF1: 0,
    evidencePrecision: 0,
    evidenceRecall: 0,
    evidenceGroundingF1: 0,
    evidenceHitCount: 0,
    leadCount: 0,
    leadHitRate: null,
    cleanConfirmedAccuracy: null,
    predictedFindingCount: perCase.reduce((a, b) => a + b, 0),
    matchedFindingCount: 0,
    expectedFindingCount: perCase.length,
    findingMatchPolicy: {
      admission: { minTextSimilarity: 0.25, minUngroundedTextSimilarity: 0.35 },
      assignment: {
        baseMatchWeight: 1_000_000,
        signalCountWeight: 10,
        evidenceHitWeight: 3,
        typeSimilarityWeight: 2,
        stageAgreementWeight: 1,
        attributionAgreementWeight: 1,
        textSimilarityWeight: 1,
        leadPenalty: 900_000,
      },
    },
    cases: perCase.map((predictedFindingCount, index) => ({
      caseId: `case-${index}`,
      outcome: 'ok',
      expectedFindingCount: 1,
      predictedFindingCount,
      matchedFindingCount: 0,
      matches: [],
    })),
  };
}

describe('resolveAtdBenchEntry', () => {
  it('prefers the checkout-local workspace executable over the built entry', () => {
    const checkout = createAtdBenchCheckout();
    const workspaceBin = join(checkout, 'node_modules', '.bin', 'atd-bench');
    const builtEntry = join(checkout, 'dist', 'src', 'cli', 'index.js');
    touch(workspaceBin);
    touch(builtEntry);

    expect(resolveAtdBenchEntry(checkout, 'darwin')).toEqual({
      command: workspaceBin,
      prefix: [],
      label: workspaceBin,
    });
  });

  it('runs the checkout-local built entry through the current Node executable', () => {
    const checkout = createAtdBenchCheckout();
    const builtEntry = join(checkout, 'dist', 'src', 'cli', 'index.js');
    touch(builtEntry);

    expect(resolveAtdBenchEntry(checkout, 'linux')).toEqual({
      command: process.execPath,
      prefix: [builtEntry],
      label: builtEntry,
    });
  });

  it('uses the Windows command shim name', () => {
    const checkout = createAtdBenchCheckout();
    const workspaceBin = join(checkout, 'node_modules', '.bin', 'atd-bench.cmd');
    touch(workspaceBin);

    expect(resolveAtdBenchEntry(checkout, 'win32').command).toBe(workspaceBin);
  });

  it('fails rather than using a scorer outside the selected checkout', () => {
    const checkout = createAtdBenchCheckout();

    expect(() => resolveAtdBenchEntry(checkout, 'darwin')).toThrow(
      `No atd-bench CLI found in ${checkout}`,
    );
  });
});

describe('assertScorerPredictionTotal', () => {
  it('passes when the scorer per-case predicted total equals the serialized finding count', () => {
    const score = scoreWithPredictedTotals([3, 0, 2]);
    expect(() => assertScorerPredictionTotal(score, 5)).not.toThrow();
  });

  it('throws when the scorer predicted total disagrees with what was serialized', () => {
    const score = scoreWithPredictedTotals([3, 1]);
    expect(() => assertScorerPredictionTotal(score, 5)).toThrow(/reload mismatch/i);
  });

  it('accepts a score whose optional capability-gated metrics are omitted', () => {
    // Rule-signals shape: no lead / root-cause / publication fields set at all.
    const score = scoreWithPredictedTotals([1]);
    expect(() => assertScorerPredictionTotal(score, 1)).not.toThrow();
  });
});
