import { hashDiagnosticsId } from '../identities/derived.js';
import { dedupeEvidenceRefs } from '../trajectory/projection.js';
import { evidenceRefStableKey } from '../trajectory/evidence-references.js';
import { refsForFactId } from '../review/fact-references.js';
import type { DiagnosticCatalog } from '../detectors/catalog.js';
import type { DiagnosticTrajectory } from '../trajectory/model.js';
import type { DiagnosticSignal, EvaluatedSignal } from '../signals/types.js';
import type { DiscoveryAdmission, DiscoveryProposal, EvidenceFact } from '../review/schema.js';

export interface DiscoveryMaterializationResult {
  signals: EvaluatedSignal[];
  admittedCount: number;
  postGateRejected: number;
  declined: number;
}

export function materializeDiscoveries(input: {
  proposals: readonly DiscoveryProposal[];
  admissions: readonly DiscoveryAdmission[];
  facts: readonly EvidenceFact[];
  trajectory: DiagnosticTrajectory;
  catalog: DiagnosticCatalog;
  admittedSignalIds: ReadonlySet<string>;
}): DiscoveryMaterializationResult {
  const signals: EvaluatedSignal[] = [];
  const systemIdByEntry = new Map<string, string>();
  let admittedCount = 0;
  let postGateRejected = 0;
  let declined = 0;

  input.proposals.forEach((proposal, index) => {
    const admission = input.admissions[index]!;
    if (!admission.admitted || !admission.draft) {
      if (proposal.decision === 'accept') postGateRejected += 1;
      else declined += 1;
      return;
    }
    const draft = admission.draft;
    const categoryKey = draft.categoryKey ?? proposal.categoryKey;
    const systemId = hashDiagnosticsId('dgdy', [
      input.trajectory.conversationId,
      proposal.entryId,
      categoryKey,
    ]);
    const evidenceRefs = dedupeEvidenceRefs(
      draft.evidenceFactIds.flatMap((factId) =>
        refsForFactId(factId, input.facts, input.trajectory),
      ),
    );
    const parent = draft.parentSignalId;
    const parentSystemId = parent
      ? (systemIdByEntry.get(parent) ?? (input.admittedSignalIds.has(parent) ? parent : null))
      : null;
    const definition = input.catalog.get(categoryKey);
    const signal: DiagnosticSignal = {
      id: systemId,
      categoryKey,
      stage: definition?.stage ?? 'execution',
      attribution: definition?.attribution ?? 'agent',
      reviewFamily: definition?.primaryReviewFamily ?? 'operation_state',
      evidenceKind: 'lexical_lead',
      observedParticipant: null,
      title: draft.statement,
      summary: draft.statement,
      severity:
        definition?.publication.minScore && definition.publication.minScore >= 0.5
          ? 'high'
          : 'medium',
      score: proposal.confidence ?? 0.5,
      confidence: proposal.confidence ?? 0.5,
      signalSignature: [
        categoryKey,
        'discovery',
        ...evidenceRefs.map(evidenceRefStableKey).filter(Boolean).sort(),
      ]
        .filter(Boolean)
        .join(':'),
      evidenceRefs,
      causality:
        draft.causalRole === 'consequence' && parentSystemId
          ? { kind: 'consequence', causedBy: [parentSystemId] }
          : { kind: 'independent', causedBy: [] },
      anchor: null,
      rootCauseLocation: null,
      diagnosticRationale: proposal.rootCause ?? draft.statement,
      remediationHint: null,
      relatedEventIds: [
        ...new Set(
          evidenceRefs.map((ref) => ref.eventId).filter((id): id is string => Boolean(id)),
        ),
      ],
      metadata: {
        review: {
          discovery: true,
          decision: proposal.decision,
          stage: proposal.stage,
          supportingFactIds: [...draft.evidenceFactIds],
          contradictingFactIds: [...draft.contradictingFactIds],
          causalRole: draft.causalRole,
          parentSignalId: parentSystemId,
          reason: proposal.reason,
          rootCause: proposal.rootCause,
          ...(typeof proposal.confidence === 'number' ? { confidence: proposal.confidence } : {}),
        },
      },
      handoff: {
        aggregationKey: `${categoryKey}:discovery`,
        evidenceChain: evidenceRefs,
        anchor: null,
        tool: null,
      },
    };

    systemIdByEntry.set(proposal.entryId, systemId);
    signals.push({
      signal,
      decision: { status: 'confirmed', source: 'review' },
      observationRole: 'independent',
      rootSignalId: parentSystemId,
      pendingReview: false,
    });
    admittedCount += 1;
  });

  return { signals, admittedCount, postGateRejected, declined };
}
