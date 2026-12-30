import { afterEach, describe, expect, it } from 'vitest';
import type { TraceListItem } from '$lib/api/observability-read-model';
import {
  closeTraceExplorer,
  openTraceExplorerList,
  openTraceExplorerTrace,
  openTraceExplorerUser,
  popTraceExplorerView,
  pushTraceExplorerView,
  traceExplorer,
  updateTraceExplorerListFilters,
} from './trace-explorer.svelte';

const trace = { key: 'conversation:conv-1', traceId: 'trace-1' } as TraceListItem;

afterEach(() => closeTraceExplorer());

describe('trace explorer view stack', () => {
  it('keeps the list as the root layer while pushing trace/user layers above it', () => {
    openTraceExplorerList('project-1', { query: 'timeout', issue: 'errors' });
    expect(traceExplorer.current?.stack).toHaveLength(1);
    const listLayer = traceExplorer.current?.stack[0];
    expect(listLayer).toMatchObject({
      kind: 'list',
      filters: { query: 'timeout', issue: 'errors' },
    });

    pushTraceExplorerView({ kind: 'trace', trace, requestedView: 'trajectory' });
    pushTraceExplorerView({ kind: 'user', userId: 'user-1' });
    expect(traceExplorer.current?.stack.map((view) => view.kind)).toEqual([
      'list',
      'trace',
      'user',
    ]);
    expect(traceExplorer.current?.stack[0]).toBe(listLayer);

    popTraceExplorerView();
    expect(traceExplorer.current?.stack.map((view) => view.kind)).toEqual(['list', 'trace']);
    expect(traceExplorer.current?.stack[0]).toBe(listLayer);
    popTraceExplorerView();
    expect(traceExplorer.current?.stack).toEqual([listLayer]);
    popTraceExplorerView();
    expect(traceExplorer.current).toBeNull();
  });

  it('preserves list filters while a detail view is open', () => {
    openTraceExplorerList('project-1');
    updateTraceExplorerListFilters(0, {
      query: 'retry',
      searchMode: 'all',
      dateRange: '7d',
      facetState: { level: ['error'] },
      filterState: [],
      issue: 'errors',
    });
    pushTraceExplorerView({ kind: 'trace', trace });
    popTraceExplorerView();
    expect(traceExplorer.current?.stack[0]).toMatchObject({
      kind: 'list',
      filters: { query: 'retry', dateRange: '7d', facetState: { level: ['error'] } },
    });
  });

  it('opens a trace or user view directly and closes the drawer at the root', () => {
    openTraceExplorerTrace('project-1', trace);
    expect(traceExplorer.current?.stack).toEqual([{ kind: 'trace', trace, requestedView: null }]);
    popTraceExplorerView();
    expect(traceExplorer.current).toBeNull();

    openTraceExplorerUser('project-1', 'user-1');
    expect(traceExplorer.current?.stack).toEqual([{ kind: 'user', userId: 'user-1', user: null }]);
  });
});
