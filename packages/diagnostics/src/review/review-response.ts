import type {
  CaseAssessment,
  CausalRole,
  CriterionAssessment,
  DiagnosisAssessment,
  DiscoveryProposal,
  ProofMode,
  ProposalEvidenceAssessment,
  ReviewBundle,
  SignalVerdict,
  SignalVerdictDecision,
} from './schema.js';
import { REVIEW_DISPOSITIONS } from './schema.js';
import { isFindingType } from '../taxonomy/finding-types.js';

/**
 * Parsing and validating the raw model review response.
 *
 * The mechanical layer never trusts the model: every verdict and discovery is
 * validated structurally and fails closed on the smallest doubt; the model never
 * invents a category outside the closed production built-in taxonomy.
 */

const CAUSAL_ROLES = new Set<string>(['root_cause', 'independent', 'consequence', 'duplicate']);

export interface ReviewOutput {
  /** Model's explicit audit of the task criteria; absent results fail closed. */
  diagnosisAssessment?: DiagnosisAssessment;
  verdicts: SignalVerdict[];
  /** Globally-discovered findings the model proposes beyond the rule hints. */
  discoveries?: DiscoveryProposal[];
  reviewerRefs: string[];
  error?: string | null;
  metadata: Record<string, unknown>;
}

/**
 * Whether the raw model response contains a parseable review JSON object. A
 * response that yields no object is an `invalid_response` execution failure and
 * must be surfaced as such (hard fail-closed), not silently turned into synthetic
 * inconclusive verdicts.
 */
export function reviewResponseIsParsable(text: string): boolean {
  return parseJsonObject(text) !== null;
}

/**
 * Parse and validate a raw model response into {@link SignalVerdict}[].
 *
 * Per-assessment fail closed: any structural, scope, parent or cycle defect
 * downgrades that assessment to `inconclusive` (and drops its proposal).
 * Signals the model never addresses are synthesized as `inconclusive`. A
 * wholly unparseable payload collapses the entire batch to `inconclusive`.
 */
export function parseReviewResponse(
  text: string,
  bundle: ReviewBundle,
): {
  diagnosisAssessment: DiagnosisAssessment;
  verdicts: SignalVerdict[];
  discoveries: DiscoveryProposal[];
} {
  const signalIds = bundle.signals.map((signal) => signal.signalId);
  const signalSet = new Set(signalIds);

  const parsed = parseJsonObject(text);
  if (!parsed) {
    return {
      diagnosisAssessment: emptyDiagnosisAssessment(bundle),
      verdicts: signalIds.map((signalId) => syntheticInconclusive(signalId)),
      discoveries: [],
    };
  }
  const rawList = objectArray(parsed.verdicts ?? parsed.assessments);
  const candidates = rawList.map(parseRawAssessment);

  // Duplicate signalId invalidates BOTH copies.
  const signalIdCounts = new Map<string, number>();
  for (const candidate of candidates) {
    if (candidate.signalId) {
      signalIdCounts.set(candidate.signalId, (signalIdCounts.get(candidate.signalId) ?? 0) + 1);
    }
  }

  const result: SignalVerdict[] = [];
  const claimed = new Set<string>();
  for (const candidate of candidates) {
    if (!candidate.signalId || !signalSet.has(candidate.signalId)) continue;
    claimed.add(candidate.signalId);
    if ((signalIdCounts.get(candidate.signalId) ?? 0) > 1) continue;
    const disposition = candidate.disposition ?? 'inconclusive';
    result.push({
      signalId: candidate.signalId,
      disposition,
      ...(candidate.categoryKey ? { categoryKey: candidate.categoryKey } : {}),
      supportingFactIds: candidate.supportingFactIds,
      contradictingFactIds: candidate.contradictingFactIds,
      causalRole: candidate.causalRole,
      parentSignalId: candidate.parentSignalId,
      findingStatement: candidate.findingStatement ?? '',
      criterionIds: candidate.criterionIds,
      proofMode: candidate.proofMode,
      ...(candidate.rationale ? { rationale: candidate.rationale } : {}),
      ...(candidate.confidence !== null ? { confidence: candidate.confidence } : {}),
      caseAssessment: candidate.caseAssessment,
      evidence: candidate.evidence,
    });
  }

  // Signals the model never addressed are auto-inconclusive.
  for (const signalId of signalIds) {
    if (!claimed.has(signalId)) result.push(syntheticInconclusive(signalId));
  }
  return {
    diagnosisAssessment: parseDiagnosisAssessment(parsed, bundle),
    verdicts: result,
    discoveries: parseDiscoveries(parsed),
  };
}

const DISCOVERY_DECISIONS = new Set<string>(['accept', 'reject', 'abstain']);

/**
 * Parse the optional `discoveries` array. This is a WHITELIST parse only: every
 * field is structurally cleaned and out-of-range values are dropped. The
 * deterministic post gate still enforces category scope, evidence ownership,
 * non-empty statement, and hard conflicts — parsing here never admits a
 * finding.
 */
function parseDiscoveries(parsed: Record<string, unknown>): DiscoveryProposal[] {
  const rawList = objectArray(parsed.discoveries);
  const out: DiscoveryProposal[] = [];
  for (const item of rawList) {
    const entryId = text(item.entryId);
    const decision = text(item.decision);
    const categoryKey = text(item.categoryKey);
    // A discovery needs at minimum a local id, a known decision, and a category.
    if (
      !entryId ||
      !decision ||
      !DISCOVERY_DECISIONS.has(decision) ||
      !categoryKey ||
      !isFindingType(categoryKey)
    )
      continue;
    const causalRaw = text(item.causalRole);
    out.push({
      entryId,
      decision: decision as DiscoveryProposal['decision'],
      categoryKey,
      supportingFactIds: stringArray(item.supportingFactIds),
      contradictingFactIds: stringArray(item.contradictingFactIds),
      causalRole:
        causalRaw && CAUSAL_ROLES.has(causalRaw)
          ? (causalRaw as DiscoveryProposal['causalRole'])
          : 'independent',
      parentRefId: text(item.parentRefId),
      statement: text(item.statement) ?? '',
      criterionIds: stringArray(item.criterionIds),
      proofMode: parseProofMode(item.proofMode),
      rootCause: text(item.rootCause),
      reason: text(item.reason),
      confidence: asConfidence(item.confidence),
      stage: 'global_discovery',
      caseAssessment: parseCaseAssessment(item.caseAssessment),
      evidence: parseEvidenceAssessment(item),
    });
  }
  return out;
}

export function emptyReviewResult(
  bundle: ReviewBundle,
  metadata: Record<string, unknown>,
): ReviewOutput {
  return {
    diagnosisAssessment: emptyDiagnosisAssessment(bundle),
    verdicts: bundle.signals.map((signal) => syntheticInconclusive(signal.signalId)),
    discoveries: [],
    reviewerRefs: [],
    error: typeof metadata.error === 'string' ? metadata.error : null,
    metadata,
  };
}

function syntheticInconclusive(signalId: string): SignalVerdict {
  return {
    signalId,
    disposition: 'inconclusive',
    supportingFactIds: [],
    contradictingFactIds: [],
    causalRole: 'independent',
    parentSignalId: null,
    findingStatement: '',
    // A synthesized/never-addressed verdict cannot be publishable: leave the
    // case assessment unsupported and the evidence assessment open so the post
    // gate fails closed on it.
    caseAssessment: 'insufficient_information',
    evidence: openEvidenceAssessment(),
  };
}

const CASE_ASSESSMENTS = new Set<string>([
  'no_supported_issue_present',
  'supported_issue_present',
  'insufficient_information',
]);

/**
 * Whitelist-parse the case-level assessment enum. Anything but an explicit
 * `supported_issue_present` (including a legacy response that omits the field)
 * defaults to `insufficient_information`, so it fails closed at the post gate.
 */
function parseCaseAssessment(value: unknown): CaseAssessment {
  return typeof value === 'string' && CASE_ASSESSMENTS.has(value)
    ? (value as CaseAssessment)
    : 'insufficient_information';
}

/**
 * The fail-closed default evidence assessment: nothing is confirmed sufficient
 * and no normal explanation has been ruled out. Used for synthesized verdicts
 * and for any field a legacy response omitted.
 */
function openEvidenceAssessment(): ProposalEvidenceAssessment {
  return {
    missingFactIds: [],
    normalExplanation: null,
    normalExplanationRuledOut: false,
    evidenceSufficiency: 'insufficient',
  };
}

/**
 * Whitelist-parse the per-proposal evidence assessment. Every field defaults to
 * an OPEN (non-publishable) value: a legacy v2 response that omits this block,
 * or a malformed value, therefore fails closed at the post gate.
 */
function parseEvidenceAssessment(item: Record<string, unknown>): ProposalEvidenceAssessment {
  const block =
    item.evidence && typeof item.evidence === 'object' && !Array.isArray(item.evidence)
      ? (item.evidence as Record<string, unknown>)
      : item;
  return {
    missingFactIds: stringArray(block.missingFactIds),
    normalExplanation: text(block.normalExplanation),
    normalExplanationRuledOut: block.normalExplanationRuledOut === true,
    evidenceSufficiency: block.evidenceSufficiency === 'sufficient' ? 'sufficient' : 'insufficient',
  };
}

const CRITERION_STATUSES = new Set<string>(['satisfied', 'violated', 'unknown']);
const PROOF_MODES = new Set<string>(['contradiction', 'omission']);

function parseProofMode(value: unknown): ProofMode | undefined {
  return typeof value === 'string' && PROOF_MODES.has(value) ? (value as ProofMode) : undefined;
}

function taskCriterionIds(bundle: ReviewBundle): string[] {
  const criteria = bundle.taskCriteria;
  if (!criteria) return [];
  return [
    ...criteria.explicitConstraints,
    ...criteria.requiredOutcomes,
    ...criteria.requiredActions,
  ].map((criterion) => criterion.id);
}

function emptyDiagnosisAssessment(bundle: ReviewBundle): DiagnosisAssessment {
  const taskCriteria = bundle.taskCriteria ?? {
    goal: null,
    explicitConstraints: [],
    requiredOutcomes: [],
    requiredActions: [],
    completionMode: 'unknown' as const,
    runEnded: false,
    coverageComplete: false,
  };
  return {
    taskCriteria,
    caseAssessment: 'insufficient_information',
    criterionAssessments: taskCriterionIds(bundle).map((criterionId) => ({
      criterionId,
      status: 'unknown',
      supportingFactIds: [],
      contradictingFactIds: [],
      missingEvidenceRequirements: [],
      strongestNormalExplanation: null,
      normalExplanationRuledOut: false,
    })),
  };
}

function parseDiagnosisAssessment(
  parsed: Record<string, unknown>,
  bundle: ReviewBundle,
): DiagnosisAssessment {
  const fallback = emptyDiagnosisAssessment(bundle);
  const block =
    parsed.diagnosisAssessment &&
    typeof parsed.diagnosisAssessment === 'object' &&
    !Array.isArray(parsed.diagnosisAssessment)
      ? (parsed.diagnosisAssessment as Record<string, unknown>)
      : null;
  if (!block) return fallback;

  const knownIds = new Set(taskCriterionIds(bundle));
  const raw = objectArray(block.criterionAssessments);
  const counts = new Map<string, number>();
  for (const item of raw) {
    const criterionId = text(item.criterionId);
    if (criterionId && knownIds.has(criterionId)) {
      counts.set(criterionId, (counts.get(criterionId) ?? 0) + 1);
    }
  }
  const byId = new Map<string, CriterionAssessment>();
  for (const item of raw) {
    const criterionId = text(item.criterionId);
    if (!criterionId || !knownIds.has(criterionId) || counts.get(criterionId) !== 1) continue;
    const status = text(item.status);
    byId.set(criterionId, {
      criterionId,
      status:
        status && CRITERION_STATUSES.has(status)
          ? (status as CriterionAssessment['status'])
          : 'unknown',
      supportingFactIds: stringArray(item.supportingFactIds),
      contradictingFactIds: stringArray(item.contradictingFactIds),
      missingEvidenceRequirements: stringArray(item.missingEvidenceRequirements),
      strongestNormalExplanation: text(item.strongestNormalExplanation),
      normalExplanationRuledOut: item.normalExplanationRuledOut === true,
    });
  }

  return {
    taskCriteria: fallback.taskCriteria,
    caseAssessment: parseCaseAssessment(block.caseAssessment),
    criterionAssessments: taskCriterionIds(bundle).map(
      (criterionId) =>
        byId.get(criterionId) ??
        fallback.criterionAssessments.find((assessment) => assessment.criterionId === criterionId)!,
    ),
  };
}

// --- raw response parsing --------------------------------------------------

interface RawAssessment {
  signalId: string | null;
  disposition: SignalVerdictDecision | null;
  categoryKey: string | null;
  supportingFactIds: string[];
  contradictingFactIds: string[];
  causalRole: CausalRole;
  parentSignalId: string | null;
  findingStatement: string | null;
  criterionIds: string[];
  proofMode: ProofMode | undefined;
  rationale: string | null;
  confidence: number | null;
  caseAssessment: CaseAssessment;
  evidence: ProposalEvidenceAssessment;
}

function parseRawAssessment(item: Record<string, unknown>): RawAssessment {
  const causalRaw = text(item.causalRole);
  const rawCategoryKey = text(item.categoryKey);
  return {
    signalId: text(item.signalId),
    disposition: asDisposition(item.disposition),
    categoryKey: rawCategoryKey,
    supportingFactIds: stringArray(item.supportingFactIds),
    contradictingFactIds: stringArray(item.contradictingFactIds),
    causalRole:
      causalRaw && CAUSAL_ROLES.has(causalRaw) ? (causalRaw as CausalRole) : 'independent',
    parentSignalId: text(item.parentSignalId),
    findingStatement: text(item.findingStatement),
    criterionIds: stringArray(item.criterionIds),
    proofMode: parseProofMode(item.proofMode),
    rationale: text(item.rationale),
    confidence: asConfidence(item.confidence),
    caseAssessment: parseCaseAssessment(item.caseAssessment),
    evidence: parseEvidenceAssessment(item),
  };
}

function asDisposition(value: unknown): SignalVerdictDecision | null {
  if (typeof value === 'string' && REVIEW_DISPOSITIONS.has(value)) {
    return value as SignalVerdictDecision;
  }
  return null;
}

function asConfidence(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.min(1, Math.max(0, value));
}

// --- JSON helpers ----------------------------------------------------------

function parseJsonObject(raw: unknown): Record<string, unknown> | null {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw !== 'string') return null;
  const json = extractFirstJsonObject(stripCodeFence(raw.trim()));
  if (!json) return null;
  try {
    const parsed = JSON.parse(json) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function objectArray(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter(
        (item): item is Record<string, unknown> =>
          Boolean(item) && typeof item === 'object' && !Array.isArray(item),
      )
    : [];
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.length > 0);
}

function text(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function stripCodeFence(value: string): string {
  if (!value.startsWith('```')) return value;
  return value
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
}

function extractFirstJsonObject(value: string): string | null {
  const start = value.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < value.length; index += 1) {
    const char = value[index]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return value.slice(start, index + 1);
    }
  }
  return null;
}
