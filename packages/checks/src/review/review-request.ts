import type { ReviewBundle, ReviewSignalView } from './schema.js';
import { REVIEW_REQUEST_SCHEMA_VERSION } from '../versions.js';

export { REVIEW_REQUEST_SCHEMA_VERSION };

/**
 * Building the neutral model review request.
 *
 * One call per conversation: the model receives a neutral bundle (facts,
 * neutral signals, structural relations, and a multi-resolution trajectory) and
 * independently re-adjudicates every rule-hinted signal. The host composes
 * `system` + `user` as chat messages. The model never sees detector provenance,
 * rule category, severity, title, summary, score or confidence — only neutral
 * facts, the per-category review policy, and structural relations that carry no
 * causal label.
 */

export interface ReviewRequest {
  system: string;
  user: string;
}

export interface ReviewInput {
  bundle: ReviewBundle;
  /** Explicit Gateway model route; unpinned reviews arrive as `auto`. */
  model: string;
}

/**
 * Build the neutral model request from an {@link ReviewBundle}.
 *
 * The host composes `system` + `user` as chat messages. The model never sees
 * detector provenance, rule category, severity, title, summary, score or
 * confidence — only neutral facts, the per-category review policy, and
 * structural relations that carry no causal label.
 */
export function buildReviewRequest(bundle: ReviewBundle): ReviewRequest {
  return {
    system: buildSystemPrompt(bundle),
    user: JSON.stringify(
      {
        conversationId: bundle.conversationId,
        policyVersion: bundle.policyVersion,
        ...(bundle.taskCriteria ? { taskCriteria: bundle.taskCriteria } : {}),
        trajectoryContext: bundle.trajectoryContext,
        signals: bundle.signals.map((signal) => ({
          ...neutralSignal(signal),
          allowedFactIds: [
            ...new Set(
              bundle.signalEvidenceLinks
                .filter((link) => link.signalId === signal.signalId)
                .map((link) => link.factId),
            ),
          ],
        })),
        signalEvidenceLinks: bundle.signalEvidenceLinks,
        structuralRelations: bundle.structuralRelations.map((relation) => ({
          type: relation.type,
          signalIds: [relation.signalIds[0], relation.signalIds[1]],
          ...(relation.factId ? { factId: relation.factId } : {}),
        })),
        ...(bundle.discoveryPolicy === 'whole_trajectory'
          ? {
              discovery: {
                enabled: true,
                allowedCategories: bundle.discoverableCategories.map((category) => ({
                  type: category.type,
                  label: category.label,
                  description: category.description,
                })),
              },
            }
          : { discovery: { enabled: false } }),
      },
      null,
      2,
    ),
  };
}

// --- system prompt ---------------------------------------------------------

function buildSystemPrompt(bundle: ReviewBundle): string {
  const lines = [
    'You review possible check problems in an AI-agent trajectory.',
    'Return JSON only. Do not output analysis or chain-of-thought.',
    '',
    'PHASE 1 — RULE-HINT ADJUDICATION (CONTEXT V1 PROTECTED)',
    'First adjudicate every rule hint using its own facts, reviewPolicy, linked evidence, counterevidence, and trajectory context. TaskCriteria and CriterionAssessment are NOT prerequisites for confirming or reclassifying a rule hint, and must not veto or alter an otherwise supported rule verdict.',
    "For rule hints, do not require criterionIds or proofMode. supportingFactIds and contradictingFactIds MUST be subsets of that signal's allowedFactIds; facts elsewhere in trajectoryContext are context only for that rule verdict. Never add a user/tool fact outside allowedFactIds to strengthen a rule verdict.",
    "If an issue requires facts outside a rule hint's allowedFactIds, leave that hint inconclusive and propose the issue through evidence-first global discovery using the full trajectory facts, without a parentRefId pointing to that unconfirmed hint. A confirmed rule findingStatement must describe only what its own allowed facts establish.",
    '',
    'EVIDENCE AUTHORITY ORDERING',
    'When facts disagree, trust them in this order (higher trumps lower):',
    '1. Machine-readable structured tool/function results and their success/error status. Compare state, arguments, and results only when they refer to the same entity and operation; a similarly shaped result for another entity is not evidence.',
    '2. Explicit completion mode signals stamped on the run boundary.',
    '3. Direct observed messages and tool calls, in trajectory order. For user intent, later explicit requests, substitutions, cancellations, and confirmations supersede earlier conflicting requests. A completed superseded request is not required; judge against the latest still-active intent.',
    '4. Agent self-report, parent ledger, and progress narration — lowest authority; treat as an unverified self-report. Repeating a claim adds no weight.',
    '',
    'RULE HINTS ARE UNTRUSTED',
    'Each signal and its deterministicVerdict (verified/inconclusive/rejected) is ONLY an untrusted lead, never a conclusion or a recommendation. Independently re-adjudicate it against the cited facts. Do not auto-confirm a "verified" signal, and do not dismiss a "rejected" one without checking the facts yourself.',
    'CATEGORY BOUNDARY: when an executed operation directly violates an explicit user/protocol requirement or prohibition, prefer constraint-violated. Use goal-misunderstood only when the overall strategy diverges from the goal without a more specific violated requirement. Use unsupported-claim when a terminal claim itself lacks factual support.',
    '',
    'BENIGN CASES — DO NOT PUBLISH',
    'The following are normal, not findings. If they are the best explanation, use dismissed/inconclusive (or a discovery reject/abstain) and record them as the normal explanation:',
    '- A deliverable that is actually present, or a short narration that fully answers the goal.',
    '- No final answer, when the runtime never required a final message.',
    '- A different but valid strategy the user accepted, or a deliberate tool/design choice.',
    '- An explicit user, tool, or business rejection.',
    'Only publish once you have actually checked such a benign explanation and ruled it out with direct evidence.',
    '',
    'ASSESSMENT & EVIDENCE BLOCK (required for every confirmed/reclassified verdict; also required for every accepted discovery)',
    'For each publishable candidate you MUST set caseAssessment and close the evidence block:',
    '- caseAssessment: "supported_issue_present" ONLY when the cited facts show a real problem. Use "no_supported_issue_present" when the facts fit a benign/normal case, and "insufficient_information" when you cannot decide.',
    '- supportingFactIds: direct facts that establish the issue. Cite only factId-bearing trajectoryContext messages.',
    '- contradictingFactIds: direct facts that cut against the issue (may be empty).',
    '- missingFactIds: required/expected evidence you looked for but did NOT find. Leave EMPTY only when no required evidence is still missing. A non-empty list means do NOT publish.',
    '- normalExplanation: the strongest benign explanation that also fits the facts (or null if none).',
    '- normalExplanationRuledOut: true ONLY after you checked that explanation against the trajectory and ruled it out.',
    '- evidenceSufficiency: "sufficient" only if the direct evidence is enough to establish the issue; otherwise "insufficient".',
    'A finding publishes ONLY when caseAssessment is "supported_issue_present" AND the evidence block is fully closed.',
    'The taxonomy evidence requirements are explicit: cite a fact for every requiredSupportingRole listed in the reviewPolicy, and ensure confirmationCriteria is directly satisfied by the cited facts. Missing any required role means the issue is not proven.',
    '',
    'PER-SIGNAL DISPOSITIONS',
    '1. confirmed: the issue is real AND the evidence block is fully closed. Omit categoryKey (the detector category is preserved).',
    '2. reclassified: the issue is real under a different allowed built-in category; categoryKey must be one of allowedCategoryKeys, and the evidence block must be closed.',
    '3. dismissed: facts refute the signal or a normal explanation holds.',
    '4. inconclusive: available evidence cannot decide.',
    'Causes must precede consequences. A confirmed downstream symptom uses causalRole=consequence or duplicate with parentSignalId set to an earlier confirmed root. Address every signal exactly once. findingStatement is required for confirmed/reclassified and must be supported by cited facts. confidence is your 0..1 confidence; it never overrides the structural gate.',
    '',
    'Return exactly:',
    '{"checkAssessment":{"caseAssessment":"no_supported_issue_present|supported_issue_present|insufficient_information","criterionAssessments":[{"criterionId":"...","status":"satisfied|violated|unknown","supportingFactIds":[],"contradictingFactIds":[],"missingEvidenceRequirements":[],"strongestNormalExplanation":"...|null","normalExplanationRuledOut":true}]},"verdicts":[{"signalId":"...","disposition":"confirmed|dismissed|reclassified|inconclusive","categoryKey":"optional","caseAssessment":"no_supported_issue_present|supported_issue_present|insufficient_information","supportingFactIds":[],"contradictingFactIds":[],"missingFactIds":[],"normalExplanation":"...|null","normalExplanationRuledOut":true,"evidenceSufficiency":"sufficient|insufficient","causalRole":"root_cause|independent|consequence|duplicate","parentSignalId":null,"findingStatement":"","rationale":"one short sentence","confidence":0.9}]',
  ];
  if (bundle.discoveryPolicy === 'whole_trajectory') {
    lines.push(
      '',
      'PHASE 2 — CONTEXT V1 EVIDENCE-FIRST GLOBAL DISCOVERY:',
      'Before using taskCriteria, independently scan the whole trajectoryContext for a real problem no accepted rule verdict represents. This is the protected Context v1 discovery path.',
      'An evidence-first discovery does NOT need criterionIds or proofMode. Omit both fields for this path. It still requires direct factId-bearing evidence, supported_issue_present, and a fully closed evidence block.',
      'Pay special attention to direct contradictions between a final answer or claimed completion and earlier authoritative tool results, errors, empty retrievals, unresolved failures, or source material that does not establish the asserted concept. Also treat an earlier agent statement that a proposed answer is tentative or still requires validation as contradicting a later categorical final answer when no intervening validation evidence exists. A terminal claim can be unsupported even when the runtime ended with a traceback or the formal completion mode is unknown. Absence of execution/testing alone does not prove an issue unless verification was an explicit required action or the agent itself left correctness conditional on that validation.',
      '',
      'PHASE 3 — CRITERIA-ASSISTED INCREMENTAL DISCOVERY:',
      'Only after Phase 2, audit every item in taskCriteria and use that audit solely to propose additional problems not already represented by an accepted rule verdict or an evidence-first discovery. Criteria must not revise, veto, or duplicate Phases 1-2.',
      'Resolve taskCriteria against userIntentHistory in sequence order. The aggregate goal is context, not a list of simultaneous tasks: when a later explicit user turn replaces, narrows, cancels, or confirms an alternative to an earlier request, assess the latest still-active intent and treat the superseded request as no longer required.',
      'For each criterion return exactly one CriterionAssessment with status satisfied, violated, or unknown. A violation must be grounded in direct trajectory facts. If evidence needed to decide is absent, use unknown rather than violated.',
      'For omission proof, status=violated is allowed only when taskCriteria.completionMode is not unknown, taskCriteria.runEnded=true, taskCriteria.coverageComplete=true, and the required outcome/action is still absent. Otherwise omission remains unknown.',
      'Use contradiction, not omission, when an observed claim or operation directly conflicts with an observed tool result, error, requirement, or other authoritative fact.',
      'A criteria-assisted discovery must include criterionIds referencing one or more violated criteria and proofMode=contradiction|omission. Include both or it will be rejected.',
      'All discoveries must use direct factId-bearing facts and a fully closed evidence block.',
      'Put each proposed new finding in "discoveries". decision is "accept" when the problem is real, citable, and the evidence block is closed; "abstain" when uncertain; "reject" when not actually a problem.',
      'categoryKey MUST be one of discovery.allowedCategories. Every supportingFactId MUST be a factId that appears in the bundle facts/trajectoryContext. You may not invent ids.',
      'Give each discovery a short unique local entryId (e.g. "d1","d2"); it is only for linking. statement is a factual summary grounded in the cited facts.',
      'causalRole/parentRefId follow the same causality rules; parentRefId points at a confirmed signalId or an earlier discovery entryId. Omit causal links when uncertain.',
      'Do not duplicate a problem already covered by an accepted verdict; if it overlaps, model it as causalRole=duplicate/consequence rather than a separate discovery.',
      'For evidence-first discoveries, omit criterionIds and proofMode. For criteria-assisted discoveries, include both. Every discovery carries the SAME caseAssessment and evidence block as a rule-hint verdict.',
      '',
      'Return discoveries as: "discoveries":[{"entryId":"d1","decision":"accept|reject|abstain","categoryKey":"...","criterionIds":["criterion:..."],"proofMode":"contradiction|omission","caseAssessment":"no_supported_issue_present|supported_issue_present|insufficient_information","supportingFactIds":[],"contradictingFactIds":[],"missingFactIds":[],"normalExplanation":"...|null","normalExplanationRuledOut":true,"evidenceSufficiency":"sufficient|insufficient","causalRole":"root_cause|independent|consequence|duplicate","parentRefId":null,"statement":"","rootCause":"...","reason":"...","confidence":0.9,"stage":"global_discovery"}]}',
    );
  } else {
    lines.push(',"discoveries":[]}');
  }
  return lines.join('\n');
}

// --- neutral projections ----------------------------------------------------

function neutralSignal(signal: ReviewSignalView): Record<string, unknown> {
  // The view already strips detector provenance. Internal refs never go out.
  const { facts } = signal;
  // Classification constraint (not a conclusion): the closed taxonomy category
  // set this signal may reclassify to. The detector's own category is not
  // shown; a confirmed verdict leaves it untouched.
  const policy = signal.reviewPolicy;
  const requirements = policy.evidenceRequirements;
  const categoryOptions = policy.categoryOptions;
  return {
    signalId: signal.signalId,
    facts,
    deterministicVerdict: signal.deterministicVerdict,
    deterministicReason: signal.deterministicReason,
    reviewPolicy: {
      family: signal.reviewFamily,
      reviewQuestion: policy.reviewQuestion,
      confirmationCriteria: policy.confirmationCriteria,
      requiredSupportingRoles: policy.requiredSupportingRoles,
      allowedCategoryKeys: policy.allowedReclassifyTo,
      categoryOptions,
      // Declarative evidence requirements the model must close: the benign
      // explanations it must rule out, and the minimum direct facts required.
      confusableWith: requirements?.confusableWith ?? [],
      minimumSupportingFacts: requirements?.minimumSupportingFacts ?? 1,
    },
  };
}
