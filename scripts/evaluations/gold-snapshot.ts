import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { listCaseDirs, readJson } from './case-loader.js';
import { args } from './args.js';

/** Gold state a run scored against: dataset provenance plus live gold counts. */
export interface GoldSnapshot {
  gitCommit: string | null;
  caseCount: number;
  annotatedFindingCount: number;
  scorableFindingCount: number;
  datasetManifestSha256: string | null;
  driftWarning: string | null;
}

/**
 * Snapshot the gold this run scored against: the dataset git commit (when
 * available), the manifest fingerprint, and the live annotated/scorable finding
 * counts. When the run is scoped (suite/cases/limit), the counts cover only the
 * selected cases so the snapshot matches what was actually scored; the git
 * commit and manifest fingerprint remain whole-dataset provenance.
 */
export function captureGoldSnapshot(scopedCaseIds: readonly string[] | null): GoldSnapshot {
  let gitCommit: string | null = null;
  try {
    const result = spawnSync('git', ['rev-parse', 'HEAD'], {
      cwd: args.atdBenchDir,
      encoding: 'utf8',
    });
    gitCommit = result.status === 0 ? result.stdout.trim() : null;
  } catch {
    gitCommit = null;
  }
  const caseIds = scopedCaseIds ?? listCaseDirs(args.datasetDir);
  let caseCount = 0;
  let annotatedFindingCount = 0;
  let scorableFindingCount = 0;
  for (const caseId of caseIds) {
    const diagnosisPath = join(args.datasetDir, 'cases', caseId, 'annotations', 'diagnosis.json');
    if (!existsSync(diagnosisPath)) continue;
    caseCount += 1;
    const diagnosis = readJson<{ findings?: Array<{ scorable?: boolean }> }>(diagnosisPath);
    for (const finding of diagnosis.findings ?? []) {
      annotatedFindingCount += 1;
      // Same predicate as the scorer: only an explicit scorable=true counts.
      if (finding.scorable === true) scorableFindingCount += 1;
    }
  }
  const manifestPath = join(args.datasetDir, 'manifest.json');
  const datasetManifestSha256 = existsSync(manifestPath)
    ? (readJson<{ contentSha256?: string }>(manifestPath).contentSha256 ?? null)
    : null;
  const driftWarning = datasetManifestSha256
    ? null
    : 'dataset manifest is missing; metrics do not have a stable content fingerprint';
  return {
    gitCommit,
    caseCount,
    annotatedFindingCount,
    scorableFindingCount,
    datasetManifestSha256,
    driftWarning,
  };
}
