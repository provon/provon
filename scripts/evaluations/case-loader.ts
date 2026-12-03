import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

import { createDetectorEnvironment } from '../../packages/diagnostics/src/detectors/detector-environment.ts';
import { firstString, isRecord, stableId } from './record-helpers.js';
import { normalizeAtdEvent, type AtdTask, type AtdTranscript } from './trajectory-projection.js';
import type { OutcomeFieldMapping } from '../../packages/diagnostics/src/facts/ledger.ts';

/**
 * Schema-level outcome-status mappings for the ATD evaluation runner.
 *
 * These are injected by the evaluation composition root — not baked into the
 * diagnostics facts layer. They declare how reader operations expose entity
 * status fields for contradiction detection. No case/source/gold IDs.
 */
const atdOutcomeStatusMappings: readonly OutcomeFieldMapping[] = [
  {
    readerToolNames: ['get_order_details'],
    entityArg: 'order_id',
    statusField: 'status',
    terminalWords: ['delivered'],
  },
];

/**
 * Task kind a benchmark case carries diagnosis annotations for. Copied here (no
 * cross-repo import) so this shared loader stays self-contained.
 */
export type BenchmarkTaskKind = 'diagnosis';

/**
 * Presence-based annotation holder. Only the annotation file present on disk is
 * populated; an absent task leaves its slot `undefined`.
 */
export interface CaseAnnotations {
  diagnosis?: unknown;
}

const ANNOTATION_FILES: readonly { kind: BenchmarkTaskKind; file: string }[] = [
  { kind: 'diagnosis', file: 'diagnosis.json' },
];

/**
 * Load every present `annotations/<task>.json` for one case. Returns an empty
 * object when no annotations directory exists. This is task-neutral: it does
 * not assume diagnosis always exists and does no task-specific projection.
 */
export function loadCaseAnnotations(caseDir: string): CaseAnnotations {
  const annotationsDir = join(caseDir, 'annotations');
  const annotations: CaseAnnotations = {};
  if (!existsSync(annotationsDir)) return annotations;
  for (const { kind, file } of ANNOTATION_FILES) {
    const path = join(annotationsDir, file);
    if (existsSync(path)) {
      annotations[kind] = readJson<unknown>(path);
    }
  }
  return annotations;
}

/**
 * Load one ATD case from the flat dataset layout `data/v1/cases/<caseId>`.
 * The dataset no longer has a `split` tier; all cases live directly under
 * `cases/`. Suite scoping (e.g. `smoke`) is handled by the runner/scorer, not
 * by the on-disk path. Present task annotations are loaded generically.
 */
export function loadAtdCase(
  datasetDir: string,
  caseId: string,
): { task: AtdTask; transcripts: AtdTranscript[]; annotations: CaseAnnotations } {
  const caseDir = join(datasetDir, 'cases', caseId);
  return {
    task: readJson<AtdTask>(join(caseDir, 'task.json')),
    transcripts: loadAtdTranscripts(caseDir),
    annotations: loadCaseAnnotations(caseDir),
  };
}

export function loadAtdTranscripts(caseDir: string): AtdTranscript[] {
  const paths = [
    'transcript.jsonl',
    ...transcriptFiles(caseDir).map((path) => `transcripts/${path}`),
  ];
  return paths.map((relativePath, order) => {
    const rows = readJsonl<unknown>(join(caseDir, relativePath));
    const transcriptId = transcriptIdForPath(relativePath, rows);
    return {
      id: transcriptId,
      path: relativePath,
      order,
      events: rows.map((row, localIndex) =>
        normalizeAtdEvent(row, {
          transcriptId,
          transcriptPath: relativePath,
          transcriptOrder: order,
          localIndex,
        }),
      ),
    };
  });
}

export function createAtdDetectorEnvironment(): ReturnType<typeof createDetectorEnvironment> {
  // Deliberately bare, format-faithful environment. Benchmark/GUI narration
  // vocabulary is observation text and must not leak into core diagnostics.
  // Outcome-status mappings are injected here by the evaluation composition root.
  return createDetectorEnvironment({
    toolBehavior: {
      outcomeStatusMappings: atdOutcomeStatusMappings,
    },
  });
}

/**
 * List every case id present on disk under the flat layout `data/v1/cases/<caseId>`.
 * Sorted in natural/numeric order for deterministic full runs.
 */
export function listCaseDirs(datasetDir: string): string[] {
  return readdirSync(join(datasetDir, 'cases'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort(compareAtdCaseIdsNaturalOrder);
}

/** Case selection every evaluation driver resolves identically (suite / --cases / --limit). */
export interface EvaluationCaseSelection {
  /** Suite token (`smoke`, `all`, a path); null = full dataset. */
  suite: string | null;
  explicitCaseIds: readonly string[];
  limit: number;
}

/**
 * List the cases a suite permits, in the suite file's declared order. Without a
 * suite (or `all`) every on-disk case is returned in natural order. Unknown
 * suite members fail loudly instead of being silently dropped.
 */
export function listSuiteCases(datasetDir: string, suite: string | null): string[] {
  if (!suite || suite === 'all') return listCaseDirs(datasetDir);
  const suiteCaseIds = readSuiteCaseIds(datasetDir, suite);
  const onDisk = new Set(listCaseDirs(datasetDir));
  const missing = suiteCaseIds.filter((id) => !onDisk.has(id));
  if (missing.length > 0) {
    throw new Error(`Suite '${suite}' references unknown cases: ${missing.join(', ')}`);
  }
  return suiteCaseIds;
}

/**
 * Resolve the runnable case ids for one evaluation driver.
 *
 * Suite membership is resolved first (only from the suite file, never from
 * task.json); explicit `--cases` then validate against the permitted set and
 * run in natural order; `--limit` truncates the resulting list. A partial
 * selection (explicit cases or a limit) cannot be formally scored — the caller
 * must distinguish that via {@link isCompleteCaseSelection}.
 */
export function selectEvaluationCases(
  datasetDir: string,
  selection: EvaluationCaseSelection,
): string[] {
  const permitted = listSuiteCases(datasetDir, selection.suite);
  if (selection.explicitCaseIds.length > 0) {
    const permittedSet = new Set(permitted);
    const missing = selection.explicitCaseIds.filter((id) => !permittedSet.has(id));
    if (missing.length > 0) throw new Error(`Unknown case IDs: ${missing.join(', ')}`);
    return [...selection.explicitCaseIds].sort(compareAtdCaseIdsNaturalOrder);
  }
  return selection.limit > 0 ? permitted.slice(0, selection.limit) : permitted;
}

/** Formal scoring requires the full permitted set: no explicit cases, no limit. */
export function isCompleteCaseSelection(selection: EvaluationCaseSelection): boolean {
  return selection.explicitCaseIds.length === 0 && selection.limit === 0;
}

/**
 * Resolve a `--suite` argument to an absolute suite file path, matching the
 * atd-bench CLI semantics (see ATD-bench src/dataset/suite.ts):
 *   - 'all' is not a suite file (the caller treats it as the full dataset);
 *   - a token ending in `.json` or containing `/` is an explicit file —
 *     relative paths resolve against the current working directory;
 *   - anything else resolves to `<dataset>/suites/<name>.json`.
 */
export function resolveSuitePath(datasetDir: string, suite: string): string {
  if (suite === 'all') {
    throw new Error('resolveSuitePath: "all" is not a suite file');
  }
  if (suite.endsWith('.json') || suite.includes('/')) {
    return isAbsolute(suite) ? suite : resolve(process.cwd(), suite);
  }
  return join(datasetDir, 'suites', `${suite}.json`);
}

/**
 * Read a suite's member case ids. Suite membership lives ONLY in the suite file
 * — task.json carries no `suites` field. The file must declare a non-empty
 * `name` and a non-empty `caseIds` string list, exactly as the scorer requires.
 * Returns the caseIds in the order the suite file declares them.
 */
export function readSuiteCaseIds(datasetDir: string, suite: string): string[] {
  const suitePath = resolveSuitePath(datasetDir, suite);
  if (!existsSync(suitePath)) {
    throw new Error(`ATD suite not found: ${suitePath}`);
  }
  const parsed = readJson<{ name?: unknown; caseIds?: unknown }>(suitePath);
  if (typeof parsed.name !== 'string' || parsed.name.trim().length === 0) {
    throw new Error(`ATD suite file ${suitePath} must declare a non-empty "name"`);
  }
  if (
    !Array.isArray(parsed.caseIds) ||
    parsed.caseIds.length === 0 ||
    !parsed.caseIds.every((id) => typeof id === 'string' && id.length > 0)
  ) {
    throw new Error(`ATD suite '${suite}' has an invalid caseIds list: ${suitePath}`);
  }
  return parsed.caseIds;
}

/**
 * Natural-order comparator for ATD case ids / case directory names. Numeric-aware
 * so `issue-2` sorts before `issue-10` (a plain lexicographic sort would put
 * `issue-10` first). Shared by on-disk case listing and explicit `--cases`
 * selection so both order a run identically.
 */
export function compareAtdCaseIdsNaturalOrder(left: string, right: string): number {
  return left.localeCompare(right, undefined, { numeric: true });
}

export function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

export function readJsonl<T>(path: string): T[] {
  return readFileSync(path, 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as T);
}

function transcriptFiles(caseDir: string): string[] {
  const dir = join(caseDir, 'transcripts');
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.jsonl'))
    .map((entry) => entry.name)
    .sort();
}

function transcriptIdForPath(relativePath: string, rows: readonly unknown[]): string {
  if (relativePath !== 'transcript.jsonl') {
    return relativePath.slice('transcripts/'.length, -'.jsonl'.length).replace(/^agent-/, '');
  }
  // Mirror the atd-bench loader (ATD-bench src/dataset/load-case.ts): the root
  // transcript owner is the first assistant-role event with a named participant,
  // then any event with a named participant, then the first event. This generic
  // set is system/user/runtime — it intentionally excludes 'assistant', since a
  // named agent speaks in the assistant role. That differs deliberately from
  // record-helpers's isGenericParticipant, which serves a different projection.
  const records = rows.filter(isRecord);
  const namedParticipant = (row: Record<string, unknown>): string | null => {
    const participant = firstString(row.participant);
    if (!participant) return null;
    return ['system', 'user', 'runtime'].includes(stableId(participant)) ? null : participant;
  };
  const owner =
    records.find((row) => row.role === 'assistant' && namedParticipant(row)) ??
    records.find((row) => namedParticipant(row)) ??
    records[0];
  if (!owner) return 'root';
  return stableId(firstString(owner.participant) ?? 'root');
}
