import type { ListPagination } from '$lib/api/traces';
import type { ConversationListItem, TraceListItem } from '$lib/api/observability-read-model';

export type ObservabilityListScope = { kind: 'project' } | { kind: 'user'; userId: string };

export type TraceListSource =
  | { kind: 'remote'; scope: ObservabilityListScope }
  | {
      kind: 'initialSummaries';
      summaries: readonly TraceListItem[];
      pagination?: ListPagination;
      scope?: ObservabilityListScope;
      error?: string | null;
    };

export type ConversationListSource =
  | { kind: 'remote'; scope: ObservabilityListScope }
  | {
      kind: 'initialSummaries';
      summaries: readonly ConversationListItem[];
      pagination?: ListPagination;
      scope?: ObservabilityListScope;
      error?: string | null;
    };

export function userIdForScope(scope: ObservabilityListScope | undefined): string | null {
  return scope?.kind === 'user' ? scope.userId : null;
}
