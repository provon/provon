import { hashDiagnosticsId } from '../identities/derived.js';
import type { DiagnosticTrajectoryEvent } from '../trajectory/model.js';
import { nodeEventId } from '../trajectory/evidence-references.js';
import type { EvidenceFact, EvidenceRef } from './schema.js';
import type { RoleTag } from './evidence-closure.js';

export const DEFAULT_MAX_FACT_CHARS = 500;

export function truncateEvidenceContent(value: string, limit: number): string {
  if (value.length <= limit) return value;
  const marker = '\n...[middle omitted]...\n';
  const remaining = Math.max(0, limit - marker.length);
  const headLength = Math.ceil(remaining / 2);
  const tailLength = Math.floor(remaining / 2);
  return `${value.slice(0, headLength)}${marker}${value.slice(-tailLength)}`;
}

export function materializeEvidenceFact(
  index: number,
  events: readonly DiagnosticTrajectoryEvent[],
  tag: RoleTag,
  maxChars = DEFAULT_MAX_FACT_CHARS,
): EvidenceFact {
  const event = events[index]!;
  const evidenceRefs: EvidenceRef[] = event.evidenceRefs
    .filter((ref) => ref.eventId !== null)
    .map((ref) => ({
      eventId: ref.eventId as string,
      ...(ref.spanId ? { spanId: ref.spanId } : {}),
      ...(ref.stepIndex !== null && ref.stepIndex !== undefined
        ? { stepIndex: ref.stepIndex }
        : {}),
    }));
  const sourceEventId = nodeEventId(event);
  return {
    factId: hashDiagnosticsId('dgft', [sourceEventId]),
    kind: event.kind,
    polarity: tag.polarity,
    evidenceRole: tag.evidenceRole,
    title: event.title,
    content: event.content ? truncateEvidenceContent(event.content, maxChars) : event.content,
    sequence: event.sequence,
    sourceEventId,
    evidenceRefs,
  };
}
