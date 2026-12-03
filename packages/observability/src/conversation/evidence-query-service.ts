/** Read-only conversation evidence queries used by diagnostic scheduling. */

import type { ConversationTrajectoryEvidence } from './trajectory.js';

/** Time window for conversation evidence reads (epoch ms). */
export interface ConversationEvidenceQueryWindow {
  startMs: number;
  endMs: number;
  /** Optional conversation subset. Conversation diagnoses use this as their primary scope. */
  conversationIds?: readonly string[];
}

/**
 * Trace-to-conversation refs used to turn dirty trace notifications into delayed scans.
 *
 * This and the activity shapes below describe observed conversation evidence, so
 * they are defined here rather than by a consumer of that evidence. The analysis
 * pipeline imports them to declare its scheduling port; defining them there
 * instead pointed telemetry at an analysis package.
 */
export interface ConversationTraceRef {
  traceId: string;
  conversationId: string;
  startedAt: number;
  lastActivityAt: number;
}

/** Activity bounds for one complete conversation. */
export interface ConversationActivity {
  conversationId: string;
  firstActivityAt: number;
  lastActivityAt: number;
  traceCount: number;
  sampleTraceIds: string[];
}

export interface ConversationActivityCursor {
  lastActivityAt: number;
  conversationId: string;
}

export interface ListConversationActivitiesOptions {
  limit?: number;
  cursor?: ConversationActivityCursor | null;
}

export interface ConversationActivityPage {
  items: ConversationActivity[];
  nextCursor: ConversationActivityCursor | null;
}

/**
 * Read-only conversation evidence access used by diagnostic scheduling and execution.
 */
export interface ConversationEvidenceQueryService {
  conversationRefsForTraces(
    projectId: string,
    traceIds: readonly string[],
  ): Promise<ConversationTraceRef[]>;
  listConversationActivities(
    projectId: string,
    window: ConversationEvidenceQueryWindow,
    options?: ListConversationActivitiesOptions,
  ): Promise<ConversationActivityPage>;
  conversationActivity(
    projectId: string,
    conversationId: string,
  ): Promise<ConversationActivity | null>;
  conversationTrajectoryEvidence(
    projectId: string,
    window: ConversationEvidenceQueryWindow,
  ): Promise<ConversationTrajectoryEvidence[]>;
}

export async function conversationTrajectoryEvidenceForActivity(
  service: Pick<ConversationEvidenceQueryService, 'conversationTrajectoryEvidence'>,
  projectId: string,
  activity: ConversationActivity,
): Promise<ConversationTrajectoryEvidence | null> {
  const rows = await service.conversationTrajectoryEvidence(projectId, {
    startMs: activity.firstActivityAt,
    endMs: Math.max(activity.lastActivityAt + 1, activity.firstActivityAt + 1),
    conversationIds: [activity.conversationId],
  });
  return rows[0] ?? null;
}
