import type {
  ConversationSummary,
  GetTraceStatsOptions,
  ListConversationOptions,
  ListObservedUserOptions,
  ListTraceOptions,
  ObservedUserSummary,
  TraceStats,
  TraceSummary,
} from './read-model.js';

export type {
  ConversationSummary,
  ConversationListCursor,
  GetTraceStatsOptions,
  ListConversationOptions,
  ListObservedUserOptions,
  ListTraceOptions,
  ObservedUserListCursor,
  ObservedUserSummary,
  TraceAnchorWindow,
  TraceLevelFilter,
  TraceListCursor,
  TraceIssueCounts,
  TraceRangeBounds,
  TraceSearchOptions,
  TraceSearchType,
  TraceStats,
  TraceStatsBucket,
  TraceSummary,
} from './read-model.js';

export interface TelemetrySummaryQueryService {
  listTraces(projectId: string, opts?: ListTraceOptions): Promise<TraceSummary[]>;
  getTraceStats(projectId: string, opts: GetTraceStatsOptions): Promise<TraceStats>;
  listConversations(
    projectId: string,
    opts?: ListConversationOptions,
  ): Promise<ConversationSummary[]>;
  listUsers(projectId: string, opts?: ListObservedUserOptions): Promise<ObservedUserSummary[]>;
}
