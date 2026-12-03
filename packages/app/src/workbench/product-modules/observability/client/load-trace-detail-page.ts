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
  const rawStartedAt = Number(url.searchParams.get('startedAt'));
  const anchorStartedAt =
    Number.isFinite(rawStartedAt) && rawStartedAt > 0 ? rawStartedAt : undefined;
  const anchorConversationId = url.searchParams.get('conversationId')?.trim() || undefined;

  return {
    projectId,
    projectSlug,
    traceId: params.traceId,
    spanId: params.spanId ?? null,
    anchorStartedAt,
    anchorConversationId,
    anchorEventId,
    anchorStepIndex,
    scrollMode: 'contained' as const,
  };
};
