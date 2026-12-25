import { parseTraceAnchorParams } from '$lib/observability/trace-anchor';
import type { Load } from '@sveltejs/kit';

export const load: Load<Record<string, string>> = async ({ params, parent, url }) => {
  const { projectId, projectSlug } = (await parent()) as {
    projectId: string;
    projectSlug: string;
  };
  const { eventId: anchorEventId, stepIndex: anchorStepIndex } = parseTraceAnchorParams(
    url.searchParams,
  );
  const anchorTraceId = url.searchParams.get('trace')?.trim() || null;

  return {
    projectId,
    projectSlug,
    conversationId: params.conversationId,
    spanId: params.spanId ?? null,
    anchorTraceId,
    anchorEventId,
    anchorStepIndex,
    scrollMode: 'contained' as const,
  };
};
