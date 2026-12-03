import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { resolveSuitePath } from './case-loader.js';
import { args, type ProgressLog } from './args.js';

export type BenchmarkScoreCase = {
  caseId: string;
  outcome: string;
  expectedFindingCount: number;
  predictedFindingCount: number;
  matchedFindingCount: number;
  matches: Array<{ predictedIndex: number }>;
};

/**
 * The admission thresholds the ATD-bench matcher uses to admit a candidate match.
 * Mirrored verbatim from the scorer's `findingMatchPolicy.admission`; numeric.
 */
export type AtdMatchAdmissionPolicy = {
  minTextSimilarity: number;
  minUngroundedTextSimilarity: number;
};

/**
 * The assignment weights the ATD-bench matcher uses to resolve competing alignments.
 * Mirrored verbatim from the scorer's `findingMatchPolicy.assignment`; numeric.
 */
export type AtdMatchAssignmentPolicy = {
  /** Base weight per admitted match. */
  baseMatchWeight: number;
  /** Added weight per fired match signal (type / text / evidence). */
  signalCountWeight: number;
  /** Added weight when the match's predicted evidence fully anchors it. */
  evidenceHitWeight: number;
  /** Added weight scaled by the taxonomy type similarity (0 / 0.5 / 1). */
  typeSimilarityWeight: number;
  /** Added weight when the failure stage agrees. */
  stageAgreementWeight: number;
  /** Added weight when the finding attribution agrees. */
  attributionAgreementWeight: number;
  /** Added weight scaled by the diagnosis-text similarity (0..1). */
  textSimilarityWeight: number;
  /** Penalty for a match whose predicted side is an unconfirmed `lead`. */
  leadPenalty: number;
};

/**
 * The scorer embeds the full finding-match policy snapshot verbatim in every
 * score (`findingMatchPolicy`). Modeled precisely (not an opaque bag) so the
 * parsed JSON is self-describing; it carries no version string and no compat
 * alias.
 */
export type AtdFindingMatchPolicy = {
  admission: AtdMatchAdmissionPolicy;
  assignment: AtdMatchAssignmentPolicy;
};

/**
 * The aggregate score the ATD-bench scorer writes.
 * audit (candidateCount / gateFilteredCount / gateReasonDistribution / the two
 * rates) are ALWAYS present now that candidate audit is attached on the wire for
 * every run; the two rates are `number | null` when a denominator is empty.
 * Root-cause end-to-end / selection metrics remain OPTIONAL: they are present
 * only when the run declares `rootCauseSelection`; a missing key means N/A.
 * Evidence grounding is reported only as `evidenceGroundingF1` (there is no
 * separate `evidenceF1`).
 */
export type BenchmarkScoreLike = {
  // Core (always present).
  confirmedPrecision: number;
  confirmedRecall: number;
  confirmedF1: number;
  evidencePrecision: number;
  evidenceRecall: number;
  predictedFindingCount: number;
  matchedFindingCount: number;
  expectedFindingCount: number;
  // Lead tier (always present).
  leadCount: number;
  leadHitRate: number | null;
  // Evidence grounding (the only evidence F1 the scorer reports).
  evidenceGroundingF1: number;
  /** Fully-grounded confirmed matches (anchor hits). Always present. */
  evidenceHitCount: number;
  // Clean-case false-positive guard.
  cleanConfirmedAccuracy: number | null;
  // Root cause; present only when the submission declares a root cause.
  rootCauseAccuracy?: number;
  /** Verbatim matcher + assignment policy snapshot this score was produced with. */
  findingMatchPolicy: AtdFindingMatchPolicy;
  cases: BenchmarkScoreCase[];
};

export interface AtdBenchEntry {
  command: string;
  /** Prepended to the score args (e.g. a built .js entry run under node). */
  prefix: string[];
  label: string;
}

/**
 * Resolve the `atd-bench` CLI from one checkout. The checkout directory is
 * the benchmark identity: its dataset, Git revision, working directory, and
 * scorer must stay together.
 *
 * Resolution order:
 *   1. workspace-linked <atdBenchDir>/node_modules/.bin/atd-bench
 *   2. built package entry <atdBenchDir>/dist/src/cli/index.js, run via node
 *
 * We deliberately neither execute `src/cli/score.ts` through tsx nor fall back
 * to PATH, because either could score one checkout's data with another
 * checkout's implementation.
 */
export function resolveAtdBenchEntry(
  atdBenchDir: string,
  platform: NodeJS.Platform = process.platform,
): AtdBenchEntry {
  const binName = platform === 'win32' ? 'atd-bench.cmd' : 'atd-bench';
  const workspaceBin = join(atdBenchDir, 'node_modules', '.bin', binName);
  if (existsSync(workspaceBin)) {
    return { command: workspaceBin, prefix: [], label: workspaceBin };
  }
  const builtEntry = join(atdBenchDir, 'dist', 'src', 'cli', 'index.js');
  if (existsSync(builtEntry)) {
    return { command: process.execPath, prefix: [builtEntry], label: builtEntry };
  }
  throw new Error(
    `No atd-bench CLI found in ${atdBenchDir}. Install workspace dependencies or run npm run build in that checkout.`,
  );
}

/** Options for one scorer invocation. */
export interface RunAtdScorerOptions {
  /**
   * Opt into diagnostic-only partial scoring (the submission may omit selected
   * cases). The scorer marks the result partial and warns; such a run must
   * never be published.
   */
  allowPartial?: boolean;
}

/** Spawn the atd-bench scorer, persist its JSON output, and return it. */
export function runAtdScorer(
  submissionPath: string,
  scorePath: string,
  runStartedAt: number,
  log: ProgressLog,
  options: RunAtdScorerOptions = {},
): BenchmarkScoreLike {
  const entry = resolveAtdBenchEntry(args.atdBenchDir);
  // `--json` is a valueless boolean in the atd-bench CLI (presence => JSON stdout).
  const scorerArgs = [
    ...entry.prefix,
    'score',
    '--dataset',
    args.datasetDir,
    '--submission',
    submissionPath,
  ];
  if (args.suite && args.suite !== 'all') {
    // A path-like suite is passed as an absolute path: the scorer spawns with a
    // different cwd (atdBenchDir), so a relative token could resolve elsewhere.
    const suiteArg =
      args.suite.endsWith('.json') || args.suite.includes('/')
        ? resolveSuitePath(args.datasetDir, args.suite)
        : args.suite;
    scorerArgs.push('--suite', suiteArg);
  }
  if (options.allowPartial) {
    scorerArgs.push('--allow-partial', 'true');
  }
  scorerArgs.push('--json');
  const result = spawnSync(entry.command, scorerArgs, {
    cwd: args.atdBenchDir,
    encoding: 'utf8',
  });
  if (result.error) {
    throw new Error(
      `Failed to launch the atd-bench CLI via ${entry.label}. Reinstall dependencies or rebuild it in ${args.atdBenchDir}. ` +
        `Underlying error: ${result.error.message}`,
    );
  }
  if (result.status !== 0) {
    if (result.stderr) process.stderr.write(result.stderr);
    throw new Error(`ATD-bench scorer exited with status ${result.status ?? 'unknown'}`);
  }
  if (result.stderr) process.stderr.write(result.stderr);
  const score = JSON.parse(result.stdout) as BenchmarkScoreLike;
  writeFileSync(scorePath, `${JSON.stringify(score, null, 2)}\n`);
  const { cases: _cases, ...aggregate } = score;
  console.log(JSON.stringify({ scorePath, score: aggregate }, null, 2));
  log('score_done', { durationMs: Date.now() - runStartedAt });
  return score;
}

/** Assert the scorer's per-case predicted counts sum to the findings we serialized. */
export function assertScorerPredictionTotal(
  score: BenchmarkScoreLike,
  serializedFindingCount: number,
): void {
  const scorerPredictedTotal = score.cases.reduce(
    (total, caseScore) => total + caseScore.predictedFindingCount,
    0,
  );
  if (scorerPredictedTotal !== serializedFindingCount) {
    throw new Error(
      `ATD-bench scorer reload mismatch: scorer predictedFindingCount sum=${scorerPredictedTotal} ` +
        `but serialized finding count=${serializedFindingCount}`,
    );
  }
}
