import { enrichTrajectoryEvidence } from '../../packages/observability/src/conversation/trajectory-enrichment.ts';
import { lexiconCueMatcher } from '../../packages/diagnostics/src/trajectory/cue-matcher.ts';
import { builtinDiagnosticCatalog } from '../../packages/diagnostics/src/detectors/catalog.ts';
import { diagnoseConversation } from '../../packages/diagnostics/src/diagnosis/diagnose.ts';
import { toTrajectory } from './trajectory-projection.js';
import { resolveEvaluationEnrichmentOptions } from './enrichment-defaults.js';
import { createAtdDetectorEnvironment, listCaseDirs, loadAtdCase } from './case-loader.js';
import { args } from './args.js';

const detectorEnv = createAtdDetectorEnvironment();
const cueMatcher = lexiconCueMatcher(detectorEnv.lexicon);
const cases = listCaseDirs(args.datasetDir);

// final decision by category x evidenceKind
const cells = new Map<string, number>();
const bump2 = (key: string): void => {
  cells.set(key, (cells.get(key) ?? 0) + 1);
};

for (const caseId of cases) {
  const { task, transcripts } = loadAtdCase(args.datasetDir, caseId);
  const projection = toTrajectory(task, transcripts);
  const trajectory = enrichTrajectoryEvidence(
    projection.trajectory,
    resolveEvaluationEnrichmentOptions(
      { enabled: args.enrichEnabled, inferProseDelegation: args.proseDelegationEnabled },
      cueMatcher,
    ),
  );
  const result = await diagnoseConversation(
    {
      trajectory,
      window: {
        startMs: trajectory.startedAt,
        endMs: trajectory.finishedAt ?? trajectory.startedAt + 1,
        conversationIds: [trajectory.conversationId],
      },
      options: { profile: 'rule-signals', env: detectorEnv },
    },
    { catalog: builtinDiagnosticCatalog, env: detectorEnv },
  );
  for (const assessment of result.signalAssessments) {
    bump2(
      `${assessment.signal.categoryKey}\t${assessment.signal.evidenceKind}\t${assessment.decision.status}`,
    );
  }
}

for (const [key, count] of [...cells.entries()].sort()) console.log(`${count}\t${key}`);
