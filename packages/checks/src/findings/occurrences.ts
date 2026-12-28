/**
 * One conversation in which a Finding cluster was detected.
 * `detectionTimestamps` is sorted ascending and is the single source of truth for
 * first seen, last seen, and detection count.
 */

export interface FindingConversationOccurrence {
  conversationId: string;
  /** Most recent trace the detection came from, used to open the conversation. */
  latestTraceId: string | null;
  detectionTimestamps: number[];
  /**
   * Detections dropped from `detectionTimestamps` by retention, so a trimmed
   * occurrence still reports a truthful total count.
   */
  trimmedDetectionCount: number;
}

/**
 * Retention bounds for the occurrence index.
 *
 * A cluster that keeps recurring would otherwise grow this JSON without limit,
 * and it is decoded on every list query. Both bounds keep the most recent
 * entries, which is what the UI shows.
 */
const MAX_FINDING_OCCURRENCE_CONVERSATIONS = 50;
const MAX_FINDING_OCCURRENCE_DETECTIONS_PER_CONVERSATION = 50;

export interface RecordFindingOccurrenceInput {
  conversationId: string | null;
  traceId: string | null;
  detectedAt: number;
}

/** Fold one detection into the per-conversation occurrence index. */
export function upsertFindingConversationOccurrence(
  existing: readonly FindingConversationOccurrence[],
  input: RecordFindingOccurrenceInput,
): FindingConversationOccurrence[] {
  if (!input.conversationId) return [...existing];

  let merged = false;
  const next = existing.map((occurrence) => {
    if (occurrence.conversationId !== input.conversationId) return occurrence;
    merged = true;
    const previousLastDetectedAt = getFindingOccurrenceLastDetectedAt(occurrence);
    return trimDetections({
      conversationId: occurrence.conversationId,
      latestTraceId:
        input.traceId && input.detectedAt >= previousLastDetectedAt
          ? input.traceId
          : occurrence.latestTraceId,
      detectionTimestamps: [...new Set([...occurrence.detectionTimestamps, input.detectedAt])].sort(
        (a, b) => a - b,
      ),
      trimmedDetectionCount: occurrence.trimmedDetectionCount,
    });
  });

  if (!merged) {
    next.push({
      conversationId: input.conversationId,
      latestTraceId: input.traceId,
      detectionTimestamps: [input.detectedAt],
      trimmedDetectionCount: 0,
    });
  }

  return next
    .sort(
      (a, b) =>
        getFindingOccurrenceLastDetectedAt(b) - getFindingOccurrenceLastDetectedAt(a) ||
        a.conversationId.localeCompare(b.conversationId),
    )
    .slice(0, MAX_FINDING_OCCURRENCE_CONVERSATIONS);
}

/** The total number of detections, including timestamps removed by retention. */
export function getFindingOccurrenceDetectionCount(
  occurrence: FindingConversationOccurrence,
): number {
  return occurrence.trimmedDetectionCount + occurrence.detectionTimestamps.length;
}

/** The latest detection timestamp retained for one conversation occurrence. */
export function getFindingOccurrenceLastDetectedAt(
  occurrence: FindingConversationOccurrence,
): number {
  return occurrence.detectionTimestamps.at(-1)!;
}

/** The most recently detected conversation occurrence, or null when none exist. */
export function getLatestFindingConversationOccurrence(
  occurrences: readonly FindingConversationOccurrence[],
): FindingConversationOccurrence | null {
  return (
    [...occurrences].sort(
      (a, b) =>
        getFindingOccurrenceLastDetectedAt(b) - getFindingOccurrenceLastDetectedAt(a) ||
        a.conversationId.localeCompare(b.conversationId),
    )[0] ?? null
  );
}

function trimDetections(occurrence: FindingConversationOccurrence): FindingConversationOccurrence {
  const overflow =
    occurrence.detectionTimestamps.length - MAX_FINDING_OCCURRENCE_DETECTIONS_PER_CONVERSATION;
  if (overflow <= 0) return occurrence;
  return {
    ...occurrence,
    detectionTimestamps: occurrence.detectionTimestamps.slice(overflow),
    trimmedDetectionCount: occurrence.trimmedDetectionCount + overflow,
  };
}
