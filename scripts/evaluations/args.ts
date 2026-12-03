import { join, resolve } from 'node:path';

import { normalizeGatewayProviderBaseUrl } from '@provon/gateway/providers/base-url-policy';
import {
  DIAGNOSIS_PROFILES,
  isDiagnosisProfile,
  type DiagnosisProfile,
} from '../../packages/diagnostics/src/diagnosis/diagnosis-profile.ts';
import { repositoryRoot } from '../tooling/repository.js';
import { EVAL_TRAJECTORY_ENRICHMENT_DEFAULTS } from './enrichment-defaults.js';

/** Sink for structured `[atd]` progress lines (stderr); gated by --progress. */
export type ProgressLog = (event: string, fields: Record<string, unknown>) => void;

/**
 * Dispositions the benchmark CLI can force on its deterministic in-process
 * reviewer. The reclassification mode belongs to package unit tests; evaluation
 * runs stay on these three dispositions so a mock run exercises the same
 * finding-type set as the production model modes.
 */
export type MockReviewMode = 'confirm-all' | 'reject-all' | 'abstain-all';

const MOCK_REVIEW_MODES: readonly MockReviewMode[] = ['confirm-all', 'reject-all', 'abstain-all'];

/**
 * All resolved CLI/env configuration for one evaluation run. Parsing happens
 * once at module load; malformed arguments throw here rather than being
 * silently repaired downstream.
 */
export interface EvaluationArgs {
  atdBenchDir: string;
  datasetDir: string;
  /** Per-pass output stem; artifacts are `<outputStem>.<pass>.{jsonl,meta.json,score.json}`. */
  outputStem: string;
  /** Suite token as passed (`smoke`, `all`, or a path); null = full dataset. */
  suite: string | null;
  explicitCaseIds: string[];
  limit: number;
  shouldScore: boolean;
  progress: boolean;
  enrichEnabled: boolean;
  proseDelegationEnabled: boolean;
  reviewModel: string | null;
  /** Optional cheap first-pass model; when set, review escalates from fast to reviewModel. */
  reviewFastModel: string | null;
  useMockReview: boolean;
  mockReview: MockReviewMode | null;
  modelBaseUrl: string | null;
  modelTimeoutMs: number;
  reviewMaxTokens: number;
  modelApiKey: string | null;
  /**
   * The passes this run executes, in run order. Always includes the
   * deterministic `rule-signals` baseline; `reviewed-diagnosis` is added only
   * when explicitly requested (and a review backend is available).
   */
  requestedPasses: readonly DiagnosisProfile[];
  /** A review backend is actually available (mock, or model name + API key). */
  autoEnabled: boolean;
}

export const args: EvaluationArgs = parseArgs();

function parseArgs(): EvaluationArgs {
  // Configurable ATD-bench checkout. Defaults to the sibling ../ATD-bench repo
  // but can be redirected via --atd-bench-dir / PROVON_ATD_BENCH_DIR.
  const atdBenchDir =
    argValue('--atd-bench-dir') ??
    envValue('PROVON_ATD_BENCH_DIR') ??
    resolve(repositoryRoot, '..', 'ATD-bench');
  const datasetDir =
    argValue('--dataset') ?? envValue('PROVON_ATD_DATASET_DIR') ?? join(atdBenchDir, 'data', 'v1');
  // --output-stem is the per-pass output path stem; artifacts are written as
  // `<stem>.<pass>.jsonl/meta.json/score.json`. A trailing `.jsonl` is stripped
  // so the suffixes don't read `...jsonl.rule-signals.jsonl`.
  const outputStem = resolve(
    argValue('--output-stem') ??
      envValue('PROVON_ATD_OUTPUT_STEM') ??
      join(atdBenchDir, 'results', 'provon-baseline.jsonl'),
  ).replace(/\.jsonl$/i, '');
  // Optional suite scoping (e.g. `smoke`). A suite is a named subset of cases,
  // NOT a dataset split; omitting it runs/scores the full dataset.
  const suite = argValue('--suite') ?? envValue('PROVON_ATD_SUITE') ?? null;
  const explicitCaseIds = parseCaseIds(argValue('--cases') ?? envValue('PROVON_ATD_CASES') ?? '');
  const limit = parsePositiveInteger(argValue('--limit')) ?? 0;
  const shouldScore = cliBoolean('--score', true);
  const progress = flagEnabled('--progress', 'PROVON_ATD_PROGRESS', true);
  // Source-agnostic, keyword-based OTel enrichment at the collection-adapter
  // layer (fills unknown error status / missing handoff, marked inferred). On
  // by default; disable with --enrich false to reproduce the format-faithful
  // baseline.
  const enrichEnabled = flagEnabled(
    '--enrich',
    'PROVON_ATD_ENRICH',
    EVAL_TRAJECTORY_ENRICHMENT_DEFAULTS.enabled,
  );
  // Opt-in prose-delegation adapter (P2): rebuild an invoke_agent span from a
  // polite instruction naming a trace participant, even without an explicit
  // handoff cue. Default OFF (the evaluation default for every mode); requires enrichment, and
  // every synthesized span stays marked inferred and gated.
  const proseDelegationRequested = flagEnabled(
    '--infer-prose-delegation',
    'PROVON_ATD_INFER_PROSE_DELEGATION',
    EVAL_TRAJECTORY_ENRICHMENT_DEFAULTS.inferProseDelegation,
  );
  if (proseDelegationRequested && !enrichEnabled) {
    throw new Error(
      '--infer-prose-delegation requires enrichment; do not combine it with --enrich false.',
    );
  }
  const proseDelegationEnabled = enrichEnabled && proseDelegationRequested;
  const reviewModel = argValue('--review-model') ?? envValue('PROVON_ATD_REVIEW_MODEL') ?? null;
  const reviewFastModel =
    argValue('--review-fast-model') ?? envValue('PROVON_ATD_REVIEW_FAST_MODEL') ?? null;
  // Mock review backend: run the reviewed pass against a deterministic in-process
  // reviewer instead of a model gateway. Mutually exclusive with --review-model
  // so a run cannot silently fall back to the wrong backend.
  const mockReview = parseMockReview(argValue('--mock-review'));
  if (reviewModel && mockReview) {
    throw new Error(
      '--mock-review and --review-model are mutually exclusive; pick one review backend.',
    );
  }
  const modelBaseUrl =
    normalizeGatewayProviderBaseUrl(
      'deepseek',
      envValue('PROVON_ATD_MODEL_BASE_URL') ??
        envValue('DEEPSEEK_BASE_URL') ??
        'https://api.deepseek.com/v1',
    ) ?? null;
  const modelTimeoutMs = parsePositiveInteger(envValue('PROVON_ATD_MODEL_TIMEOUT_MS')) ?? 60_000;
  const reviewMaxTokens = parsePositiveInteger(envValue('PROVON_ATD_REVIEW_MAX_TOKENS')) ?? 8192;
  const modelApiKey =
    envValue('PROVON_ATD_MODEL_API_KEY') ??
    envValue('DEEPSEEK_API_KEY') ??
    envValue('OPENAI_API_KEY');
  const useMockReview = mockReview !== null;
  const autoEnabled = useMockReview || (Boolean(reviewModel) && Boolean(modelApiKey));

  // Which passes to run. The old `--mode` token conflated the product profile
  // with "which passes execute", so it is replaced by an explicit, additive
  // declaration:
  //   --passes <a,b>          comma-separated subset of the profiles to run.
  //                           The rule-signals baseline always runs; default is
  //                           `rule-signals` (baseline only).
  //   --with-reviewed-pass    add the reviewed-diagnosis pass on top of the
  //                           baseline. Equivalent to including
  //                           `reviewed-diagnosis` in --passes.
  // There is no backward-compat alias for the removed --mode: a mistake here
  // must fail loudly rather than silently run the wrong pass.
  const requestedPasses = parseRequestedPasses(
    argValue('--passes'),
    flagEnabled('--with-reviewed-pass', 'PROVON_ATD_WITH_REVIEWED_PASS', false),
  );
  if (requestedPasses.includes('reviewed-diagnosis') && !autoEnabled) {
    throw new Error(
      'requested the reviewed-diagnosis pass but no review backend is available: ' +
        'pass --review-model together with an API key, or --mock-review. ' +
        '(The deterministic rule-signals baseline needs no backend.)',
    );
  }

  return {
    atdBenchDir,
    datasetDir,
    outputStem,
    suite,
    explicitCaseIds,
    limit,
    shouldScore,
    progress,
    enrichEnabled,
    proseDelegationEnabled,
    reviewModel,
    reviewFastModel,
    useMockReview,
    mockReview,
    modelBaseUrl,
    modelTimeoutMs,
    reviewMaxTokens,
    modelApiKey,
    requestedPasses,
    autoEnabled,
  };
}

/**
 * Resolve the requested pass set. The rule-signals baseline always runs. The
 * reviewed pass is added either by naming it in `--passes` or via the explicit
 * `--with-reviewed-pass` flag. Unknown tokens fail loudly.
 */
function parseRequestedPasses(
  passesRaw: string | null,
  withReviewedPass: boolean,
): DiagnosisProfile[] {
  const requested = new Set<DiagnosisProfile>(['rule-signals']);
  if (passesRaw !== null) {
    for (const token of passesRaw.split(',')) {
      const trimmed = token.trim();
      if (!trimmed) continue;
      if (!isDiagnosisProfile(trimmed)) {
        throw new Error(
          `--passes entries must be one of ${DIAGNOSIS_PROFILES.join(' | ')}, got "${trimmed}".`,
        );
      }
      requested.add(trimmed);
    }
  }
  if (withReviewedPass) requested.add('reviewed-diagnosis');
  // Run the deterministic baseline first, then the reviewed pass.
  return DIAGNOSIS_PROFILES.filter((profile) => requested.has(profile));
}

/**
 * Parse --mock-review. Present without a value (argValue returns 'true')
 * defaults to `confirm-all`; an explicit value must be one of the three modes.
 * Returns null when the flag is absent.
 */
function parseMockReview(raw: string | null): MockReviewMode | null {
  if (raw === null) return null;
  if (raw === 'true') return 'confirm-all';
  if ((MOCK_REVIEW_MODES as readonly string[]).includes(raw)) {
    return raw as MockReviewMode;
  }
  throw new Error(`--mock-review must be one of ${MOCK_REVIEW_MODES.join(' | ')}, got "${raw}".`);
}

function argValue(name: string): string | null {
  const index = process.argv.indexOf(name);
  if (index < 0) return null;
  const value = process.argv[index + 1];
  return value && !value.startsWith('--') ? value : 'true';
}

function envValue(name: string): string | null {
  return process.env[name]?.trim() || null;
}

function parseCaseIds(value: string): string[] {
  return [
    ...new Set(
      value
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
}

/**
 * Parse a positive integer. Returns null when unset so callers can apply a
 * default; any non-numeric or non-positive value is a malformed argument and
 * throws instead of being silently ignored.
 */
function parsePositiveInteger(value: string | null): number | null {
  if (value === null) return null;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`Expected a positive integer, got "${value}".`);
  }
  return parsed;
}

/**
 * Read a CLI boolean flag. Absent => defaultValue; a valueless flag (or an
 * explicit `true`) => true; an explicit `false` => false.
 */
function cliBoolean(name: string, defaultValue: boolean): boolean {
  const raw = argValue(name);
  if (raw === null) return defaultValue;
  return raw !== 'false';
}

/** Read an env var as a boolean. Only the strings 'true'/'false' are accepted. */
function envBoolean(name: string, defaultValue: boolean): boolean {
  const raw = envValue(name);
  if (raw === null) return defaultValue;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  throw new Error(`${name} must be 'true' or 'false', got "${raw}".`);
}

/** Boolean flag with an env fallback; the CLI flag wins when it is present. */
function flagEnabled(cliName: string, envName: string, defaultValue: boolean): boolean {
  return argValue(cliName) !== null
    ? cliBoolean(cliName, defaultValue)
    : envBoolean(envName, defaultValue);
}
