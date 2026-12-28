import { enrichTrajectoryEvidence } from '../../packages/observability/src/conversation/trajectory-enrichment.ts';
import { checkDetectors } from '../../packages/checks/src/detectors/catalog.ts';
import { buildLedger } from '../../packages/checks/src/facts/ledger.ts';
import { projectCheckTrajectory } from '../../packages/checks/src/trajectory/projection.ts';
import { lexiconCueMatcher } from '../../packages/checks/src/trajectory/cue-matcher.ts';
import { toTrajectory } from './trajectory-projection.js';
import { resolveEvaluationEnrichmentOptions } from './enrichment-defaults.js';
import { createAtdDetectorEnvironment, listCaseDirs, loadAtdCase } from './case-loader.js';
import { args } from './args.js';

const detectorEnv = createAtdDetectorEnvironment();
const cueMatcher = lexiconCueMatcher(detectorEnv.lexicon);
const cases = listCaseDirs(args.datasetDir);
const fireCount = new Map(checkDetectors.map((detector) => [detector.key, 0]));

for (const caseId of cases) {
  const { task, transcripts } = loadAtdCase(args.datasetDir, caseId);
  const source = enrichTrajectoryEvidence(
    toTrajectory(task, transcripts).trajectory,
    resolveEvaluationEnrichmentOptions(
      { enabled: args.enrichEnabled, inferProseDelegation: args.proseDelegationEnabled },
      cueMatcher,
    ),
  );
  const trajectory = projectCheckTrajectory(source, detectorEnv);
  const ledger = buildLedger(trajectory, detectorEnv);

  for (const detector of checkDetectors) {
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
