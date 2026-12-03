import type { EvidenceLocation } from '@provon/observability/evidence/reference';
import { workspaceProjectRoutes } from '$lib/workspace/project-routes';

/**
 * Trace page link for one piece of Finding evidence.
 *
 * The trace page selects a span only through its `/spans/:spanId` route
 * segment; event and trajectory-step anchors travel as search params.
 */
export function evidenceTraceHref(
  projectSlug: string,
  evidence: { url?: string | null; location?: EvidenceLocation | null },
): string | null {
  if (evidence.url) return evidence.url;
  const location = evidence.location;
  if (!location?.traceId) return null;

  const search = new URLSearchParams();
  if (location.eventId) search.set('eventId', location.eventId);
  if (location.stepIndex != null) search.set('stepIndex', String(location.stepIndex));
  const options = search.size > 0 ? { search } : undefined;

  return location.spanId
    ? workspaceProjectRoutes.traceSpan(projectSlug, location.traceId, location.spanId, options)
    : workspaceProjectRoutes.trace(projectSlug, location.traceId, options);
}
