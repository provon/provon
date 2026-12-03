import { enrichTrajectoryEvidence } from '../../packages/observability/src/conversation/trajectory-enrichment.ts';
import { detectSignals } from '../../packages/diagnostics/src/diagnosis/detection.ts';
import { observationToSignal } from '../../packages/diagnostics/src/detectors/review-bridge.ts';
import { lexiconCueMatcher } from '../../packages/diagnostics/src/trajectory/cue-matcher.ts';
import { toTrajectory } from './trajectory-projection.js';
import { resolveEvaluationEnrichmentOptions } from './enrichment-defaults.js';
import { createAtdDetectorEnvironment, listCaseDirs, loadAtdCase } from './case-loader.js';
import { args } from './args.js';

const detectorEnv = createAtdDetectorEnvironment();
const cueMatcher = lexiconCueMatcher(detectorEnv.lexicon);
const cases = listCaseDirs(args.datasetDir);

const rawByType = new Map<string, Map<string, number>>();
const gatedByType = new Map<string, Map<string, number>>();
let totalRaw = 0;

function bump(map: Map<string, Map<string, number>>, type: string, key: string): void {
  const bucket = map.get(type) ?? new Map<string, number>();
  bucket.set(key, (bucket.get(key) ?? 0) + 1);
  map.set(type, bucket);
}

for (const caseId of cases) {
  const { task, transcripts } = loadAtdCase(args.datasetDir, caseId);
  const source = enrichTrajectoryEvidence(
    toTrajectory(task, transcripts).trajectory,
    resolveEvaluationEnrichmentOptions(
      { enabled: args.enrichEnabled, inferProseDelegation: args.proseDelegationEnabled },
      cueMatcher,
    ),
  );
  const prepared = detectSignals({ env: detectorEnv }, source, { env: detectorEnv });
  const observations = [...prepared.detection.published, ...prepared.detection.withheld];

  for (const observation of observations) {
    totalRaw += 1;
    const signal = observationToSignal(observation, prepared.trajectory);
    bump(rawByType, signal.categoryKey, signal.evidenceKind);

    if (observation.gateReason) {
      bump(gatedByType, signal.categoryKey, observation.gateReason);
      if (signal.categoryKey === 'incoherent-answer') {
        console.log(
          'gated incoherent',
          caseId,
          prepared.trajectory.terminalState,
          prepared.trajectory.finalAnswerEventIndex === null
            ? null
            : (prepared.trajectory.events[prepared.trajectory.finalAnswerEventIndex]?.eventId ??
                null),
          signal.evidenceRefs.map((reference) => reference.eventId),
        );
      }
    }
  }
}

console.log('total raw observations:', totalRaw);
for (const type of [...rawByType.keys()].sort()) {
  console.log(
    type,
    'raw:',
    Object.fromEntries(rawByType.get(type)!),
    'gated:',
    Object.fromEntries(gatedByType.get(type) ?? new Map()),
  );
}
