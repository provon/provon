import type { FindingCandidate } from '../../packages/diagnostics/src/types.ts';

/**
 * How evidence event ids are resolved before submission. The ATD trajectory
 * projection owns the ONLY span→turn mapping: it returns a `resolveEventId`
 * callback that maps any projected event id (including an exploded parallel-call
 * span id like `<turnId>__call_00`) onto its turn-anchor id. Submission
 * always stays on turn-level anchor ids. The runner and export never rebuild
 * an alias map themselves.
 */
export interface EvidenceResolution {
  resolveEventId?: (projectedEventId: string) => string;
}

/**
 * Semantic-priority evidence for one finding, ordered for export.
 *
 * The anchor leads: it is the event the detector chose as the predicate-
 * establishing root-cause location. Related ids follow in the detector's own ref
 * order. This is the evidence-export wire shape: internal collection keeps
 * EVERY id (no early drop); the export boundary intersects with the scorer's
 * known-id set and keeps the anchor plus the first two related ids.
 */
export interface FindingEvidenceIds {
  /** The predicate-establishing anchor id, resolved to its turn-anchor id; null when none. */
  anchor: string | null;
  /** Related evidence ids in detector ref order, resolved; never includes the anchor. */
  related: string[];
}

/**
 * Projection layer between Provon's published Finding and the ATD submission
 * contract. Provon and ATD share one finding-type set with exactly ONE
 * exception (see exportFindingType), so a finding is projected straight onto
 * the schema apart from that single type rename — there is no prose-based
 * classification or rejection step:
 *
 *   internal Finding --buildPredictedFinding--> AtdPredictedFinding
 *   entries         --serializeSubmissionJsonl / reloadSubmissionJsonl--> scorer view
 *
 * The hard invariants asserted here are the export contract:
 *   internal published == serialized == scorerLoaded.
 *
 * Nothing here reads transcript prose, case text, or source data; it only
 * projects the already-published findings onto the ATD schema.
 */

export interface AtdPredictedFinding {
  type: string;
  stage: string;
  attribution: string;
  summary: string;
  reason: string;
  evidence: Array<{ eventId: string; role?: 'anchor' | 'related' }>;
  /**
   * The finding's diagnosis status: a strict `confirmed` conclusion, or an
   * unclosed `lead` routed to the review queue and kept out of precision scoring.
   */
  status?: 'confirmed' | 'lead';
}

export interface AtdSubmissionEntry {
  caseId: string;
  summary?: string;
  rootCauseFindingIndex?: number;
  findings: AtdPredictedFinding[];
}

/**
 * Assert the scorer's reload view equals what was serialized: one entry per
 * case with the same id and finding count. The projection is deterministic, so
 * this single guard is the whole export-correctness check.
 */
export function assertSubmissionRoundTrip(
  entries: readonly AtdSubmissionEntry[],
  reloaded: readonly AtdSubmissionEntry[],
): void {
  if (entries.length !== reloaded.length) {
    throw new Error(
      `ATD round-trip count mismatch: wrote ${entries.length}, reloaded ${reloaded.length}`,
    );
  }
  const reloadedByCase = new Map(reloaded.map((entry) => [entry.caseId, entry]));
  for (const entry of entries) {
    const reloadedEntry = reloadedByCase.get(entry.caseId);
    if (!reloadedEntry) {
      throw new Error(`ATD round-trip missing reloaded entry: ${entry.caseId}`);
    }
    if (reloadedEntry.findings.length !== entry.findings.length) {
      throw new Error(
        `ATD round-trip finding mismatch for ${entry.caseId}: wrote ${entry.findings.length}, reloaded ${reloadedEntry.findings.length}`,
      );
    }
  }
}

/**
 * Project one internal published finding directly onto the ATD schema. Evidence
 * event ids are intersected with the known set and capped, exactly as the
 * submission contract requires.
 */
/**
 * The single type-level divergence between Provon's taxonomy and ATD's 13-type
 * set: Provon's `capability-unavailable` (environment-attributed) has no ATD
 * counterpart. ATD annotates the same concept as `capability-mismatch` with
 * attribution `environment`, so the export renames only the type and keeps
 * stage/attribution verbatim. Every other type is exported unchanged.
 */
function exportFindingType(categoryKey: string): string {
  return categoryKey === 'capability-unavailable' ? 'capability-mismatch' : categoryKey;
}

export function buildPredictedFinding(
  knownEventIds: ReadonlySet<string>,
  finding: FindingCandidate,
  resolution?: EvidenceResolution,
): AtdPredictedFinding {
  // One anchor (the event that establishes the predicate) plus at most two
  // related anchors. A finding is credited on a single anchor; related anchors
  // can ground the match without inflating the evidence-precision denominator.
  const evidence = selectExportEvidence(knownEventIds, finding, resolution);
  return {
    type: exportFindingType(finding.categoryKey),
    stage: finding.stage,
    attribution: finding.attribution,
    summary: `${finding.title}. ${finding.summary ?? ''}`.trim(),
    // ATD requires a non-empty reason. Fall back to the finding summary, then
    // its title, when a finding carries neither a root-cause note nor a fix.
    reason:
      [finding.rootCauseSummary, finding.suggestedFix].filter(Boolean).join('\n') ||
      finding.summary ||
      finding.title,
    evidence,
    ...(finding.status === 'lead' ? { status: 'lead' as const } : {}),
  };
}

/**
 * Collect every evidence id a finding references, resolved to its turn-anchor id.
 * This is the internal, unbounded retention path: it never intersects with the
 * scorer's known-id set and never caps. Export selection happens on top of it.
 *
 * Order is semantic-priority: the root-cause location leads as the anchor, then
 * the detector's evidence refs in their ref order (which already place the
 * predicate-establishing anchor and relevant boundary turns first). Quote-bearing
 * locations follow their parent ref.
 */
export function collectFindingEvidenceIds(
  finding: FindingCandidate,
  resolution?: EvidenceResolution,
): FindingEvidenceIds {
  const resolve = (eventId: string): string => resolution?.resolveEventId?.(eventId) ?? eventId;
  const anchor = finding.rootCauseLocation?.eventId
    ? resolve(finding.rootCauseLocation.eventId)
    : null;
  const related: string[] = [];
  const seen = new Set<string>(anchor ? [anchor] : []);
  const push = (eventId: string | null | undefined): void => {
    if (!eventId) return;
    const anchorId = resolve(eventId);
    if (seen.has(anchorId)) return;
    seen.add(anchorId);
    related.push(anchorId);
  };
  for (const evidence of finding.evidence) {
    if (evidence.location?.eventId) push(evidence.location.eventId);
    for (const quote of evidence.location?.quotes ?? []) {
      if (quote.eventId) push(quote.eventId);
    }
  }
  return { anchor, related };
}

/**
 * Export-boundary evidence selection: intersect the retained semantic-priority
 * ids with the scorer's known-id set, then keep the anchor plus at most two
 * related ids. The anchor is credited first; related ids carry `related`.
 */
function selectExportEvidence(
  knownEventIds: ReadonlySet<string>,
  finding: FindingCandidate,
  resolution?: EvidenceResolution,
): Array<{ eventId: string; role: 'anchor' | 'related' }> {
  const { anchor, related } = collectFindingEvidenceIds(finding, resolution);
  const out: Array<{ eventId: string; role: 'anchor' | 'related' }> = [];
  if (anchor !== null && knownEventIds.has(anchor)) {
    out.push({ eventId: anchor, role: 'anchor' });
  }
  for (const eventId of related) {
    if (out.length >= 3) break;
    if (!knownEventIds.has(eventId)) continue;
    // When the detector declared no root-cause anchor, the first known related
    // ref takes the anchor slot so a finding is still credited on a single anchor.
    out.push({ eventId, role: out.length === 0 ? ('anchor' as const) : ('related' as const) });
  }
  return out;
}

export function serializeSubmissionJsonl(entries: readonly AtdSubmissionEntry[]): string {
  return `${entries.map((entry) => JSON.stringify(entry)).join('\n')}\n`;
}

/**
 * Reload submission entries exactly as the ATD scorer does: one JSON object per
 * non-empty line. This is the scorer's view of the serialized file; the count
 * must equal what was written.
 */
export function reloadSubmissionJsonl(jsonl: string): AtdSubmissionEntry[] {
  return jsonl
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as AtdSubmissionEntry);
}
