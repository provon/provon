import type { ApiClient } from '$lib/api/client';
import { listTraces, type ListPagination, type ListTracesParams } from '$lib/api/traces';
import type { TraceListItem } from '$lib/api/observability-read-model';

export const DEFAULT_TRACE_PAGE_SIZE = 20;

export interface TracePageSnapshot {
  traces: TraceListItem[];
  page: number;
  pageSize: number;
  cursors: (string | null)[];
  nextCursor: string | null;
  query: Omit<ListTracesParams, 'limit' | 'cursor'>;
}

/** One server page, with cursor history for Previous. Never appends or slices rows. */
export function createTracePagination(client: () => ApiClient) {
  let traces = $state<TraceListItem[]>([]);
  let page = $state(0);
  let pageSize = $state(DEFAULT_TRACE_PAGE_SIZE);
  let nextCursor = $state<string | null>(null);
  let loading = $state(false);
  let hasLoaded = $state(false);
  let error = $state<string | null>(null);
  let cursors: (string | null)[] = [null];
  let query: TracePageSnapshot['query'] = {};
  let requestId = 0;
  let failedRequest: {
    target: number;
    size: number;
    params: TracePageSnapshot['query'];
    reset: boolean;
  } | null = null;

  async function request(
    target: number,
    size: number,
    params: TracePageSnapshot['query'],
    reset: boolean,
  ): Promise<void> {
    const id = ++requestId;
    const cursor = reset ? null : cursors[target];
    loading = true;
    error = null;
    try {
      const result = await listTraces(client(), { ...params, limit: size, cursor });
      if (id !== requestId) return;
      failedRequest = null;
      traces = result.traces;
      page = target;
      pageSize = size;
      query = { ...params };
      if (reset) cursors = [null];
      nextCursor = result.pagination?.nextCursor ?? null;
      cursors = [...cursors.slice(0, target + 1), nextCursor];
    } catch (cause) {
      if (id === requestId) {
        error = cause instanceof Error ? cause.message : 'Failed to load traces.';
        failedRequest = { target, size, params, reset };
      }
    } finally {
      if (id === requestId) {
        loading = false;
        hasLoaded = true;
      }
    }
  }

  return {
    get traces() {
      return traces;
    },
    get page() {
      return page;
    },
    get pageSize() {
      return pageSize;
    },
    get nextCursor() {
      return nextCursor;
    },
    get loading() {
      return loading;
    },
    get hasLoaded() {
      return hasLoaded;
    },
    get error() {
      return error;
    },
    invalidate() {
      requestId += 1;
      loading = true;
      failedRequest = null;
    },
    retry(params = query) {
      if (loading) return Promise.resolve();
      if (!failedRequest) return request(0, pageSize, params, true);
      const { target, size, params: failedParams, reset } = failedRequest;
      return request(target, size, failedParams, reset);
    },
    hydrate(
      rows: readonly TraceListItem[],
      pagination: ListPagination | undefined,
      params: TracePageSnapshot['query'],
      cause: string | null = null,
    ) {
      requestId += 1;
      failedRequest = null;
      traces = [...rows];
      page = 0;
      pageSize = pagination?.limit ?? DEFAULT_TRACE_PAGE_SIZE;
      nextCursor = pagination?.nextCursor ?? null;
      cursors = [null, nextCursor];
      query = { ...params };
      error = cause;
      loading = false;
      hasLoaded = true;
    },
    load(params: TracePageSnapshot['query']) {
      return request(0, pageSize, params, true);
    },
    changePage(target: number) {
      if (loading || target < 0 || Math.abs(target - page) !== 1) return Promise.resolve();
      if (target > page && nextCursor === null) return Promise.resolve();
      if (target > 0 && !cursors[target]) return Promise.resolve();
      return request(target, pageSize, query, false);
    },
    changePageSize(size: number) {
      if (loading || ![10, 20, 50, 100].includes(size) || size === pageSize)
        return Promise.resolve();
      return request(0, size, query, true);
    },
    capture(): TracePageSnapshot {
      return {
        traces: [...traces],
        page,
        pageSize,
        cursors: [...cursors],
        nextCursor,
        query: { ...query },
      };
    },
    restore(snapshot: TracePageSnapshot) {
      requestId += 1;
      failedRequest = null;
      traces = snapshot.traces;
      page = snapshot.page;
      pageSize = snapshot.pageSize;
      cursors = snapshot.cursors;
      nextCursor = snapshot.nextCursor;
      query = snapshot.query;
      loading = false;
      error = null;
      hasLoaded = true;
    },
  };
}
