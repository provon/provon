import { enrichTrajectoryEvidence } from '../../packages/observability/src/conversation/trajectory-enrichment.ts';
import { lexiconCueMatcher } from '../../packages/diagnostics/src/trajectory/cue-matcher.ts';
import { builtinDiagnosticCatalog } from '../../packages/diagnostics/src/detectors/catalog.ts';
import { diagnoseConversation } from '../../packages/diagnostics/src/diagnosis/diagnose.ts';
import { toTrajectory } from './trajectory-projection.js';
import { resolveEvaluationEnrichmentOptions } from './enrichment-defaults.js';
import { createAtdDetectorEnvironment, listCaseDirs, loadAtdCase } from './case-loader.js';
import { args } from './args.js';
const env = createAtdDetectorEnvironment();
const cue = lexiconCueMatcher(env.lexicon);
for (const caseId of listCaseDirs(args.datasetDir)) {
  const { task, transcripts } = loadAtdCase(args.datasetDir, caseId);
  const p = toTrajectory(task, transcripts);
  const trajectory = enrichTrajectoryEvidence(
    p.trajectory,
    resolveEvaluationEnrichmentOptions(
      { enabled: args.enrichEnabled, inferProseDelegation: args.proseDelegationEnabled },
      cue,
    ),
  );
  const r = await diagnoseConversation(
    {
      trajectory,
      window: {
        startMs: trajectory.startedAt,
        endMs: trajectory.finishedAt ?? trajectory.startedAt + 1,
        conversationIds: [trajectory.conversationId],
      },
      options: { profile: 'rule-signals', env },
    },
    { catalog: builtinDiagnosticCatalog, env },
  );
  for (const a of r.signalAssessments) {
    if (a.signal.evidenceKind === 'verifiable_predicate' && a.decision.status === 'confirmed')
      console.log(caseId, a.signal.categoryKey, '|', a.signal.summary.slice(0, 120));
  }
}
