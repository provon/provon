import { dedupeEvidenceRefs } from '../../trajectory/projection.js';
import type { EvaluatedSignal } from '../../signals/types.js';
import type { DiagnosticCatalog } from '../../detectors/catalog.js';
import type { ConversationDiagnosisOptions } from '../types.js';
import {
  DEFAULT_CAUSAL_INFERENCE_OPTIONS,
  buildCausalGraph,
  reachableFrom,
  rootCauses,
} from './signal-graph.js';
import type { CausalInferenceOptions } from './signal-graph.js';
import { isConfirmed, withheld } from '../signal-decision.js';

/** Resolve per-call causal inference policy against the runtime detector catalog. */
export function resolveCausalOptions(
  catalog: DiagnosticCatalog,
  options: ConversationDiagnosisOptions,
): CausalInferenceOptions {
  const base = options.causalInference ?? DEFAULT_CAUSAL_INFERENCE_OPTIONS;
  return { ...base, causalRoleFor: (key) => catalog.get(key)?.causalRole };
}

/**
 * Pure publication suppression, deliberately decoupled from the causal graph /
 * root-symptom observation-role adjudication.
 *
 * A `consequence` signal that declares `causedBy` but whose causal parent never
 * published (confirmed) is withheld as `causal_parent_not_published` rather than
 * surfaced. It builds no graph, assigns no root/symptom roles, selects no root,
 * and runs no diversity tiering.
 *
 * It runs on BOTH diagnosis profiles: detectors (e.g. explicit-non-completion)
 * emit `consequence` + `causedBy` edges during detection independent of the
 * reviewed-only lifecycle linker, and confirming such a consequence while its
 * parent is absent would be a false positive on the flat rule-signals profile too.
 */
export function suppressUnpublishedParentConsequences(assessments: EvaluatedSignal[]): void {
  const published = assessments.filter(isConfirmed);
  const publishedIds = new Set(published.map((assessment) => assessment.signal.id));
  for (const assessment of published) {
    if (
      assessment.signal.causality.kind === 'consequence' &&
      assessment.signal.causality.causedBy.length > 0 &&
      !assessment.signal.causality.causedBy.some((id) => publishedIds.has(id))
    ) {
      assessment.decision = withheld('causal_parent_not_published');
    }
  }
}

/**
 * Assign observation-scoped root/symptom roles to published signals. Reviewed
 * profile only: it first applies the same orphan-consequence publication
 * suppression, then builds the causal graph and labels roots/symptoms.
 */
export function assignCausalObservationRoles(
  assessments: EvaluatedSignal[],
  causalOptions: CausalInferenceOptions,
): void {
  suppressUnpublishedParentConsequences(assessments);
  const published = assessments.filter(isConfirmed);
  if (published.length === 0) return;

  const signals = published.map((assessment) => assessment.signal);
  const graph = buildCausalGraph(signals, causalOptions);
  const roots = rootCauses(signals, causalOptions);
  const rootIds = new Set(roots.map((root) => root.id));
  const assessmentById = new Map(published.map((assessment) => [assessment.signal.id, assessment]));

  for (const assessment of published) {
    assessment.observationRole = 'independent';
    assessment.rootSignalId = null;
  }

  for (const root of roots) {
    const reachable = reachableFrom([root.id], graph);
    const symptoms = published.filter(
      (assessment) =>
        assessment.signal.id !== root.id &&
        !rootIds.has(assessment.signal.id) &&
        reachable.has(assessment.signal.id) &&
        assessment.signal.causality.kind === 'consequence',
    );
    if (symptoms.length === 0) continue;

    const rootAssessment = assessmentById.get(root.id);
    if (!rootAssessment) continue;
    rootAssessment.observationRole = 'root';

    for (const symptom of symptoms) {
      if (symptom.rootSignalId) continue;
      symptom.observationRole = 'symptom';
      symptom.rootSignalId = root.id;
      root.evidenceRefs = dedupeEvidenceRefs([
        ...root.evidenceRefs,
        ...symptom.signal.evidenceRefs,
      ]);
    }
  }
}

/** Return the unique root cause explicitly declared by review; ambiguity fails closed. */
export function selectRootCause(assessments: readonly EvaluatedSignal[]): EvaluatedSignal | null {
  const reviewDeclaredRoots = assessments.filter((assessment) => {
    if (assessment.decision.status !== 'confirmed' || assessment.decision.source !== 'review') {
      return false;
    }
    const review = assessment.signal.metadata.review as { causalRole?: string } | undefined;
    return review?.causalRole === 'root_cause';
  });
  return reviewDeclaredRoots.length === 1 ? reviewDeclaredRoots[0]! : null;
}
