import { enrichTrajectoryEvidence } from '../../packages/observability/src/conversation/trajectory-enrichment.ts';
import { diagnosticDetectors } from '../../packages/diagnostics/src/detectors/catalog.ts';
import { buildLedger } from '../../packages/diagnostics/src/facts/ledger.ts';
import { projectDiagnosticTrajectory } from '../../packages/diagnostics/src/trajectory/projection.ts';
import { lexiconCueMatcher } from '../../packages/diagnostics/src/trajectory/cue-matcher.ts';
import { toTrajectory } from './trajectory-projection.js';
import { resolveEvaluationEnrichmentOptions } from './enrichment-defaults.js';
import { createAtdDetectorEnvironment, listCaseDirs, loadAtdCase } from './case-loader.js';
import { args } from './args.js';

const detectorEnv = createAtdDetectorEnvironment();
const cueMatcher = lexiconCueMatcher(detectorEnv.lexicon);
const cases = listCaseDirs(args.datasetDir);
const fireCount = new Map(diagnosticDetectors.map((detector) => [detector.key, 0]));

for (const caseId of cases) {
  const { task, transcripts } = loadAtdCase(args.datasetDir, caseId);
  const source = enrichTrajectoryEvidence(
    toTrajectory(task, transcripts).trajectory,
    resolveEvaluationEnrichmentOptions(
      { enabled: args.enrichEnabled, inferProseDelegation: args.proseDelegationEnabled },
      cueMatcher,
    ),
  );
  const trajectory = projectDiagnosticTrajectory(source, detectorEnv);
  const ledger = buildLedger(trajectory, detectorEnv);

  for (const detector of diagnosticDetectors) {
    let cueCount = 0;
    const observations = detector.evaluate({
      trajectory,
      ledger,
      env: detectorEnv,
      cue: () => {
        cueCount += 1;
      },
    });
    fireCount.set(
      detector.key,
      (fireCount.get(detector.key) ?? 0) + observations.length + cueCount,
    );
  }
}

const rows = [...fireCount.entries()].sort((left, right) => left[1] - right[1]);
for (const [key, count] of rows) console.log(`${count}\t${key}`);
