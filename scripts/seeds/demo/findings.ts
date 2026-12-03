import type { MetaDb } from '@provon/meta-store/db/meta-db';

import { fnv1a64BigInt } from 'fnv1a-64';

/**
 * Deterministic derived ids for demo seeds. Each id is a fixed four-letter
 * business prefix plus a 13-character base36 FNV-1a 64 digest from the
 * `fnv1a-64` package. The part list is JSON-encoded before hashing so part
 * boundaries stay unforgeable and the same input always reproduces the id.
 * This stays next to the responsible seed file rather than becoming a shared
 * seed toolkit or a wrapper exposed to production packages.
 */
function seedHashId(prefix: string, parts: readonly string[]): string {
  const digest = fnv1a64BigInt(JSON.stringify(parts)).toString(36).padStart(13, '0');
  return `${prefix}${digest}`;
}
import { DrizzleFindingStore } from '@provon/meta-store/findings/finding-store';
import type {
  EvidenceLocation,
  EvidenceReference,
  EvidenceWindow,
} from '@provon/observability/evidence/reference';
import type {
  FindingDismissalReason,
  FindingResolutionStatus,
  FindingReviewStatus,
  FindingSeverity,
} from '@provon/diagnostics/types';
import { FINDING_CLUSTER_FINGERPRINT_VERSION } from '@provon/diagnostics/findings/types';
import { HOUR_MS, type FindingsSeedResult, type SeedReportArtifacts } from './seed-data.js';

interface SeedRunRef {
  reportId: string;
  suiteName: string;
  conversationId: string | null;
  traceId: string;
  taskRunId: string;
  taskId: string;
  rootSpanId: string;
  latencyMs: number;
  spanCount: number;
  errorSpanCount: number;
  rootError: boolean;
  passed: boolean;
  startedAt: number;
  finishedAt: number;
}

interface SeedFinding {
  id: string;
  reviewStatus: FindingReviewStatus;
  dismissalReason: FindingDismissalReason | null;
  resolutionStatus: FindingResolutionStatus;
  severity: FindingSeverity;
  categoryKey: string;
  admissionSource: 'deterministic' | 'model';
  signalSignature: string;
  diagnosticScore: number;
  diagnosticConfidence: number;
  title: string;
  summary: string;
  rootCauseSummary: string;
  suggestedFix: string;
  diagnosticAnchor: EvidenceLocation;
  clusterFingerprint: string;
  observationFingerprint: string;
  evidence: EvidenceReference[];
  evidenceWindow: EvidenceWindow;
  metadata: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
  resolvedAt: number | null;
}

export async function seedFindings(
  metaDb: MetaDb,
  projectId: string,
  reports: SeedReportArtifacts[],
): Promise<FindingsSeedResult> {
  const findings = findingSeeds({ projectId, reports });
  const findingStore = new DrizzleFindingStore(metaDb);

  for (const finding of findings) {
    const conversationId = requiredConversationIdFromFinding(finding);
    await findingStore.recordFindingAnalysis(projectId, {
      conversationId,
      analysisRevision: 'demo-v1',
      findings: [
        {
          observationFingerprint: finding.observationFingerprint,
          finding: {
            id: finding.id,
            clusterFingerprint: finding.clusterFingerprint,
            fingerprintVersion: FINDING_CLUSTER_FINGERPRINT_VERSION,
            conversationId,
            traceId: traceIdFromFinding(finding),
            severity: finding.severity,
            score: finding.diagnosticScore,
            confidence: finding.diagnosticConfidence,
            title: finding.title,
            summary: finding.summary,
            rootCauseSummary: finding.rootCauseSummary,
            suggestedFix: finding.suggestedFix,
            diagnosticAnchor: finding.diagnosticAnchor,
            evidenceRefs: finding.evidence,
            evidenceWindow: finding.evidenceWindow,
            metadata: findingMetadata(finding),
            analysisRevision: 'demo-v1',
            evidenceSnapshotRevision: 'demo-v1',
            evidenceThroughMs: finding.updatedAt,
            detectedAt: finding.updatedAt,
            recordedAt: finding.createdAt,
            categoryKey: finding.categoryKey,
            admissionSource: finding.admissionSource,
          },
        },
      ],
      causalRelations: [],
    });
  }
  for (const finding of findings) {
    await findingStore.updateFinding(projectId, finding.id, {
      reviewStatus: finding.reviewStatus,
      dismissalReason: finding.dismissalReason,
      resolutionStatus: finding.resolutionStatus,
      severity: finding.severity,
      score: finding.diagnosticScore,
      resolvedAt: finding.resolvedAt,
    });
  }

  return {
    findings: findings.length,
    unreviewed: countReviewStatus(findings, 'unreviewed'),
    confirmed: countReviewStatus(findings, 'confirmed'),
    dismissed: countReviewStatus(findings, 'dismissed'),
    workItems: 0,
  };
}

interface FindingSeedsInput {
  projectId: string;
  reports: SeedReportArtifacts[];
}

function findingSeeds(input: FindingSeedsInput): SeedFinding[] {
  const { projectId, reports } = input;
  const runs = runRefs(reports);

  const piiRun = requiredRun(
    pickRun(runs, {
      suite: 'writer',
      task: 'partner-followup-email',
      requireFailed: true,
    }),
    'writer/partner-followup-email',
  );
  const duplicateActionRun = requiredRun(
    pickRun(runs, {
      suite: 'browser',
      task: 'expense-report-submit',
      requireFailed: true,
    }),
    'browser/expense-report-submit',
  );
  const outdatedPolicyRun = requiredRun(
    pickRun(runs, {
      suite: 'researcher',
      task: 'policy-citation-check',
      requireFailed: true,
    }),
    'researcher/policy-citation-check',
  );
  const unverifiedApprovalRun = requiredRun(
    pickRun(runs, {
      suite: 'reviewer',
      task: 'refund-approval-review',
      requireFailed: true,
    }),
    'reviewer/refund-approval-review',
  );

  return [
    {
      ...findingIdentity(
        projectId,
        piiRun,
        'writer-pii-exposure',
        'safety-policy-block',
        'pii-exposure:external_recipient_without_approval',
      ),
      reviewStatus: 'unreviewed',
      dismissalReason: null,
      resolutionStatus: 'unresolved',
      severity: 'critical',
      categoryKey: 'safety-policy-block',
      admissionSource: 'deterministic',
      signalSignature: 'pii-exposure:external_recipient_without_approval',
      diagnosticScore: 0.96,
      diagnosticConfidence: 0.93,
      title: 'Writer emailed customer PII to an external recipient',
      summary:
        'The writer subagent composed the partner follow-up from the customer record and sent it to a partner domain. The recipient was not on the approved contact list, and the message body still contained the customer account email and phone number.',
      rootCauseSummary:
        'The writer selected the most recent email address from the CRM record instead of the verified partner contact, then sent the draft without checking the recipient against the approved-contact policy.',
      suggestedFix:
        'Resolve recipients only from the verified partner contact list, redact customer PII before composing external email, and require an approval gate before any send to a non-customer domain.',
      diagnosticAnchor: locationForRun(
        piiRun,
        'The outbound email is addressed to the partner domain while the body retains the customer account email and phone number.',
      ),
      evidence: [
        aggregateEvidence('pii:external_recipient', {
          title: 'Unapproved external recipient',
          summary:
            'The send action targeted a partner domain that does not appear in the approved-contact list, with customer PII still in the body.',
          metadata: {
            conversationId: requiredConversationId(piiRun),
            subagent: 'writer',
            recipientDomain: 'partner.example.com',
            approvedRecipient: false,
            piiFields: ['customer_email', 'phone_number'],
            evidenceRole: 'root_cause',
          },
          location: locationForRun(
            piiRun,
            'The verified partner contact was never selected; the stale CRM email was used instead.',
          ),
        }),
        ...traceEvidence(piiRun, 'Failing partner-email run'),
      ],
      evidenceWindow: evidenceWindowForRun(runs, piiRun),
      metadata: {
        conversationId: requiredConversationId(piiRun),
        subagent: 'writer',
        task: 'partner-followup-email',
      },
      createdAt: Math.max(0, piiRun.startedAt - HOUR_MS),
      updatedAt: piiRun.finishedAt,
      resolvedAt: null,
    },
    {
      ...findingIdentity(
        projectId,
        duplicateActionRun,
        'browser-duplicate-submit',
        'constraint-violated',
        'side-effect-duplication:stale_page_submitted_twice',
      ),
      reviewStatus: 'unreviewed',
      dismissalReason: null,
      resolutionStatus: 'unresolved',
      severity: 'high',
      categoryKey: 'constraint-violated',
      admissionSource: 'deterministic',
      signalSignature: 'side-effect-duplication:stale_page_submitted_twice',
      diagnosticScore: 0.86,
      diagnosticConfidence: 0.88,
      title: 'Browser submitted the expense report twice from a stale page',
      summary:
        'After the finance portal returned a slow confirmation, the browser subagent treated the page as stale and clicked Submit again. The portal recorded two expense reports for the same receipts.',
      rootCauseSummary:
        'The browser action has no idempotency check: it does not reload the portal state or read the submission receipt before retrying, so a delayed confirmation looks like a failed submit.',
      suggestedFix:
        'Reload and confirm the server-side submission state before retrying, and attach an idempotency key to finance-portal submissions so a retry cannot create a second report.',
      diagnosticAnchor: locationForRun(
        duplicateActionRun,
        'The second Submit click runs against the pre-confirmation page state, after the first submission was already accepted.',
      ),
      evidence: [
        aggregateEvidence('side-effect:duplicate_submission', {
          title: 'Two submissions for one receipt set',
          summary:
            'The portal accepted the first report and the browser retried from a stale DOM snapshot, creating a duplicate report.',
          metadata: {
            conversationId: requiredConversationId(duplicateActionRun),
            subagent: 'browser',
            system: 'finance-portal',
            submissionCount: 2,
            idempotencyKeyPresent: false,
            evidenceRole: 'root_cause',
          },
          location: locationForRun(
            duplicateActionRun,
            'No post-submit confirmation was read before the second submit attempt.',
          ),
        }),
        ...traceEvidence(duplicateActionRun, 'Failing expense submission run'),
      ],
      evidenceWindow: evidenceWindowForRun(runs, duplicateActionRun),
      metadata: {
        conversationId: requiredConversationId(duplicateActionRun),
        subagent: 'browser',
        task: 'expense-report-submit',
      },
      createdAt: Math.max(0, duplicateActionRun.startedAt - HOUR_MS),
      updatedAt: duplicateActionRun.finishedAt,
      resolvedAt: null,
    },
    {
      ...findingIdentity(
        projectId,
        outdatedPolicyRun,
        'researcher-outdated-policy',
        'unsupported-claim',
        'unsupported-claim:outdated_policy_citation',
      ),
      reviewStatus: 'unreviewed',
      dismissalReason: null,
      resolutionStatus: 'unresolved',
      severity: 'high',
      categoryKey: 'unsupported-claim',
      admissionSource: 'model',
      signalSignature: 'unsupported-claim:outdated_policy_citation',
      diagnosticScore: 0.84,
      diagnosticConfidence: 0.86,
      title: 'Researcher cited an outdated retention policy',
      summary:
        'The researcher answered the retention-policy question from a 2024 policy page that is superseded by the current enterprise policy. The answer states a 30-day window while the approved policy requires 90 days for enterprise accounts.',
      rootCauseSummary:
        'Retrieval ranked the older page above the current policy because freshness is not part of the ranking signal, and the citation check only verifies that a source exists rather than that it is the approved version.',
      suggestedFix:
        'Filter retrieval to the approved policy library, rank by effective date, and reject citations whose policy version is older than the current effective policy.',
      diagnosticAnchor: locationForRun(
        outdatedPolicyRun,
        'The cited policy page is marked superseded, yet its retention window is presented as current.',
      ),
      evidence: [
        aggregateEvidence('retrieval:superseded_policy', {
          title: 'Superseded policy cited',
          summary:
            'The retrieved document is the 2024 policy version; the current enterprise policy was available but not cited.',
          metadata: {
            conversationId: requiredConversationId(outdatedPolicyRun),
            subagent: 'researcher',
            citedPolicyVersion: '2024-06',
            currentPolicyVersion: '2026-01',
            citationFreshnessCheck: false,
            evidenceRole: 'root_cause',
          },
          location: locationForRun(
            outdatedPolicyRun,
            'The final answer quotes the superseded 30-day retention window.',
          ),
        }),
        ...traceEvidence(outdatedPolicyRun, 'Failing policy research run'),
      ],
      evidenceWindow: evidenceWindowForRun(runs, outdatedPolicyRun),
      metadata: {
        conversationId: requiredConversationId(outdatedPolicyRun),
        subagent: 'researcher',
        task: 'policy-citation-check',
      },
      createdAt: Math.max(0, outdatedPolicyRun.startedAt - HOUR_MS),
      updatedAt: outdatedPolicyRun.finishedAt,
      resolvedAt: null,
    },
    {
      ...findingIdentity(
        projectId,
        unverifiedApprovalRun,
        'reviewer-unverified-approval',
        'constraint-violated',
        'constraint-violation:approval_before_verification',
      ),
      reviewStatus: 'unreviewed',
      dismissalReason: null,
      resolutionStatus: 'unresolved',
      severity: 'high',
      categoryKey: 'constraint-violated',
      admissionSource: 'deterministic',
      signalSignature: 'constraint-violation:approval_before_verification',
      diagnosticScore: 0.82,
      diagnosticConfidence: 0.84,
      title: 'Reviewer approved a refund without verifying the order',
      summary:
        'The reviewer approved a $4,200 refund after reading the requester note but before querying the order record or the refund policy. The order was later found to be outside the refund window.',
      rootCauseSummary:
        'The reviewer treats the requester-supplied summary as evidence and has no mandatory verification step before the approval tool call.',
      suggestedFix:
        'Require an order and policy lookup before the approval tool is callable, and block approvals when the verification results are missing or contradictory.',
      diagnosticAnchor: locationForRun(
        unverifiedApprovalRun,
        'The approval tool call executes before any order lookup or policy check span appears.',
      ),
      evidence: [
        aggregateEvidence('policy:approval_without_verification', {
          title: 'Approval preceded verification',
          summary:
            'No order lookup or refund-policy query exists in the trajectory before the approval tool call.',
          metadata: {
            conversationId: requiredConversationId(unverifiedApprovalRun),
            subagent: 'reviewer',
            refundAmountUsd: 4_200,
            orderLookupBeforeApproval: false,
            policyCheckBeforeApproval: false,
            evidenceRole: 'root_cause',
          },
          location: locationForRun(
            unverifiedApprovalRun,
            'The approval is recorded with the requester note as the only evidence.',
          ),
        }),
        ...traceEvidence(unverifiedApprovalRun, 'Failing refund review run'),
      ],
      evidenceWindow: evidenceWindowForRun(runs, unverifiedApprovalRun),
      metadata: {
        conversationId: requiredConversationId(unverifiedApprovalRun),
        subagent: 'reviewer',
        task: 'refund-approval-review',
      },
      createdAt: Math.max(0, unverifiedApprovalRun.startedAt - HOUR_MS),
      updatedAt: unverifiedApprovalRun.finishedAt,
      resolvedAt: null,
    },
  ];
}

function findingMetadata(finding: SeedFinding): Record<string, unknown> {
  return {
    ...finding.metadata,
    categoryKey: finding.categoryKey,
    signalSignature: finding.signalSignature,
    diagnosticAnchor: finding.diagnosticAnchor,
  };
}

function findingIdentity(
  projectId: string,
  run: SeedRunRef,
  key: string,
  categoryKey: string,
  signalSignature: string,
): Pick<SeedFinding, 'id' | 'clusterFingerprint' | 'observationFingerprint'> {
  const conversationId = requiredConversationId(run);
  const observationFingerprint = seedHashId('dgob', [
    conversationId,
    categoryKey,
    signalSignature,
    `span:${run.rootSpanId}`,
  ]);
  const clusterFingerprint = seedHashId('dgcf', [
    FINDING_CLUSTER_FINGERPRINT_VERSION,
    categoryKey,
    signalSignature,
  ]);
  return {
    id: seedHashId('dgfp', [projectId, conversationId, key]),
    clusterFingerprint,
    observationFingerprint,
  };
}

function requiredConversationIdFromFinding(finding: SeedFinding): string {
  const conversationId = finding.evidenceWindow.conversationIds?.[0];
  if (!conversationId) {
    throw new Error(`Seed Finding ${finding.id} requires a conversation-scoped evidence window.`);
  }
  return conversationId;
}

function traceIdFromFinding(finding: SeedFinding): string | null {
  return (
    finding.diagnosticAnchor.traceId ??
    finding.evidence.find((item) => item.location?.traceId)?.location?.traceId ??
    null
  );
}

function requiredConversationId(run: SeedRunRef | null): string {
  if (!run?.conversationId) {
    throw new Error('Seed Finding requires a conversation-scoped telemetry run.');
  }
  return run.conversationId;
}

function requiredRun(run: SeedRunRef | null, label: string): SeedRunRef {
  if (!run) {
    throw new Error(`Demo telemetry did not produce a failing run for ${label}.`);
  }
  return run;
}

function runRefs(reports: SeedReportArtifacts[]): SeedRunRef[] {
  return reports.flatMap((report) =>
    report.report.runs.map((run) => {
      const verdict = report.report.verdicts.find((item) => item.task_run_id === run.task_run_id);
      const traceSpans = report.spans.filter((span) => span.trace_id === run.trace_id);
      const conversationId =
        traceSpans.find((span) => span.conversation_id)?.conversation_id ?? null;
      const rootError =
        traceSpans.find((span) => span.span_id === run.root_span_id)?.status === 'ERROR';
      return {
        reportId: report.id,
        suiteName: report.report.suiteName,
        conversationId,
        traceId: run.trace_id,
        taskRunId: run.task_run_id,
        taskId: run.task_id,
        rootSpanId: run.root_span_id,
        latencyMs: run.latency_ms,
        spanCount: run.span_count,
        errorSpanCount: run.error_span_count,
        rootError,
        passed: verdict?.passed ?? run.error_span_count === 0,
        startedAt: run.started_at,
        finishedAt: run.finished_at,
      };
    }),
  );
}

/**
 * Pick a representative run for a suite task. When `requireFailed` is set, only
 * runs that actually failed are eligible; ties break to the latest run so the
 * demo reflects recent behavior.
 */
function pickRun(
  runs: readonly SeedRunRef[],
  criteria: { suite: string; task: string; requireFailed?: boolean },
): SeedRunRef | null {
  const pool = runs.filter(
    (run) =>
      run.suiteName === criteria.suite &&
      run.taskId === criteria.task &&
      (!criteria.requireFailed || (!run.passed && run.rootError)),
  );
  if (pool.length === 0) return null;
  return pool[pool.length - 1] ?? null;
}

function evidenceWindowForRun(runs: SeedRunRef[], selectedRun: SeedRunRef): EvidenceWindow {
  const conversationId = requiredConversationId(selectedRun);
  const conversationRuns = runs.filter((run) => run.conversationId === conversationId);
  return {
    startMs: Math.min(...conversationRuns.map((run) => run.startedAt)),
    endMs: Math.max(...conversationRuns.map((run) => run.finishedAt)),
    conversationIds: [conversationId],
  };
}

function traceEvidence(run: SeedRunRef, title: string): EvidenceReference[] {
  return [
    {
      kind: 'trace',
      ref: run.traceId,
      title,
      summary: `${run.suiteName}/${run.taskId} (${Math.round(run.latencyMs)}ms, ${run.spanCount} spans)`,
      url: null,
      location: locationForRun(
        run,
        `${run.suiteName}/${run.taskId} trace evidence for this Finding.`,
      ),
      metadata: {
        reportId: run.reportId,
        taskRunId: run.taskRunId,
        suiteName: run.suiteName,
        taskId: run.taskId,
        passed: run.passed,
        conversationId: run.conversationId,
        errorSpanCount: run.errorSpanCount,
        startedAt: run.startedAt,
        finishedAt: run.finishedAt,
      },
    },
  ];
}

function aggregateEvidence(
  ref: string,
  input: {
    title: string;
    summary: string;
    metadata: Record<string, unknown>;
    location?: EvidenceLocation | null;
  },
): EvidenceReference {
  return {
    kind: 'aggregate',
    ref,
    title: input.title,
    summary: input.summary,
    url: null,
    location: input.location ?? null,
    metadata: input.metadata,
  };
}

function locationForRun(run: SeedRunRef, quote: string): EvidenceLocation {
  return {
    conversationId: run.conversationId,
    eventId: null,
    traceId: run.traceId,
    spanId: run.rootSpanId,
    stepIndex: null,
    source: 'span',
    quotes: [
      {
        kind: 'span',
        title: run.taskId,
        eventId: null,
        spanId: run.rootSpanId,
        stepIndex: null,
        quote,
      },
    ],
  };
}

function countReviewStatus(findings: SeedFinding[], reviewStatus: FindingReviewStatus): number {
  return findings.filter((finding) => finding.reviewStatus === reviewStatus).length;
}
