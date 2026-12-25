import type { EvidenceLocation } from '@provon/observability/evidence/reference';
import { workspaceProjectRoutes } from '$lib/workspace/project-routes';

/**
 * Session page link for one piece of Finding evidence.
 *
 * The session page selects a span through its `/spans/:spanId` route segment;
 * event and trajectory-step anchors travel as search params. Event and step
 * anchors also carry the owning trace as an anchor hint because they are
 * resolved against that trace's spans.
 */
export function evidenceSessionHref(
  projectSlug: string,
  evidence: { url?: string | null; location?: EvidenceLocation | null },
): string | null {
  if (evidence.url) return evidence.url;
  const location = evidence.location;
  const sessionId = location?.conversationId || location?.traceId;
  if (!location || !sessionId) return null;

  const search = new URLSearchParams();
  if (location.eventId) search.set('eventId', location.eventId);
  if (location.stepIndex != null) search.set('stepIndex', String(location.stepIndex));
  if (!location.spanId && location.traceId && (location.eventId || location.stepIndex != null)) {
    search.set('trace', location.traceId);
  }
  const options = search.size > 0 ? { search } : undefined;

  return location.spanId
    ? workspaceProjectRoutes.sessionSpan(projectSlug, sessionId, location.spanId, options)
    : workspaceProjectRoutes.session(projectSlug, sessionId, options);
}
