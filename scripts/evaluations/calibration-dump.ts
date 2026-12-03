/**
 * Offline calibration dump for mechanically closed detector observations.
 *
 * Runs the deterministic detector registry over every ATD case and emits one JSON
 * row per closed observation after projecting it to the review signal shape.
 *
 * Usage:
 *   npx tsx scripts/evaluations/calibration-dump.ts [datasetDir] > /tmp/caldump.json
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { enrichTrajectoryEvidence } from '@provon/observability/conversation/trajectory-enrichment';
import { repositoryRoot } from '../tooling/repository.js';
import { diagnosticDetectors } from '../../packages/diagnostics/src/detectors/catalog.ts';
import { runDetectors } from '../../packages/diagnostics/src/detectors/run-detectors.ts';
import { observationToSignal } from '../../packages/diagnostics/src/detectors/review-bridge.ts';
import { buildLedger } from '../../packages/diagnostics/src/facts/ledger.ts';
import { lexiconCueMatcher } from '../../packages/diagnostics/src/trajectory/cue-matcher.ts';
import { projectDiagnosticTrajectory } from '../../packages/diagnostics/src/trajectory/projection.ts';
import { toTrajectory } from './trajectory-projection.js';
import { createAtdDetectorEnvironment, listCaseDirs, loadAtdCase } from './case-loader.js';
import { resolveEvaluationEnrichmentOptions } from './enrichment-defaults.js';

const datasetDir = process.argv[2] ?? resolve(repositoryRoot, '..', 'ATD-bench', 'data', 'v1');
const env = createAtdDetectorEnvironment();
const cueMatcher = lexiconCueMatcher(env.lexicon);

function goldByType(caseId: string): Map<string, Set<string>> {
  const gold = JSON.parse(
    readFileSync(`${datasetDir}/cases/${caseId}/annotations/diagnosis.json`, 'utf8'),
  );
  const byType = new Map<string, Set<string>>();
  for (const finding of gold.findings ?? []) {
    const evidenceIds = byType.get(finding.type) ?? new Set<string>();
    for (const evidence of finding.evidence ?? []) {
      if (evidence.eventId) evidenceIds.add(evidence.eventId);
    }
    byType.set(finding.type, evidenceIds);
  }
  return byType;
}

const rows: unknown[] = [];
for (const caseId of listCaseDirs(datasetDir)) {
  const { task, transcripts } = loadAtdCase(datasetDir, caseId);
  const source = enrichTrajectoryEvidence(
    toTrajectory(task, transcripts).trajectory,
    resolveEvaluationEnrichmentOptions({}, cueMatcher),
  );
  const trajectory = projectDiagnosticTrajectory(source, env);
  const ledger = buildLedger(trajectory, env);
  const gold = goldByType(caseId);
  const detection = runDetectors(diagnosticDetectors, trajectory, ledger, env);

  for (const observation of [...detection.published, ...detection.withheld]) {
    const signal = observationToSignal(observation, trajectory);
    const evidenceIds = signal.evidenceRefs
      .map((reference) => reference.eventId)
      .filter((id): id is string => Boolean(id));
    const goldEvidence = gold.get(signal.categoryKey);
    rows.push({
      type: signal.categoryKey,
      score: signal.score,
      confidence: signal.confidence,
      evidenceKind: signal.evidenceKind,
      published: observation.gateReason === null,
      gateReason: observation.gateReason,
      hit: goldEvidence ? evidenceIds.some((id) => goldEvidence.has(id)) : false,
    });
  }
}

process.stdout.write(JSON.stringify(rows));
