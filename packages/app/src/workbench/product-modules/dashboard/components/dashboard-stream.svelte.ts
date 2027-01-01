import { apiClient } from '$lib/api/browser-client';
import { streamDashboard } from '$lib/api/dashboard';
import { maxDashboardWidgets } from '@provon/observability/dashboards/constants';
import type {
  DashboardWidgetQueryResult,
  QueryWidgetDefinition,
} from '@provon/observability/dashboards/definition';
import { serializeWidgetQueries } from './widget-config';

export interface WidgetDataCache extends DashboardWidgetQueryResult {
  status: 'loading' | 'success' | 'error';
  error?: string;
}

export function createDashboardStream() {
  const widgetData = $state<Record<string, WidgetDataCache>>({});
  const streamStatus = $state({
    active: false,
  });
  let abortController: AbortController | null = null;
  let activeRequestId = 0;
  let activeRequestKey = '';
  let lastCompletedRequestKey = '';

  function close() {
    activeRequestId += 1;
    if (abortController) {
      abortController.abort();
      abortController = null;
    }
    activeRequestKey = '';
    streamStatus.active = false;
  }

  function removeWidgetData(widgetId: string) {
    delete widgetData[widgetId];
  }

  async function load(
    projectId: string,
    range: string,
    widgets: QueryWidgetDefinition[],
    options: { enabled?: boolean; force?: boolean; clearPrevious?: boolean } = {},
  ) {
    if (!projectId || widgets.length === 0) {
      close();
      lastCompletedRequestKey = '';
      return;
    }
    if (options.enabled === false) {
      close();
      lastCompletedRequestKey = '';
      for (const widget of widgets) {
        widgetData[widget.id] = { status: 'success', rows: [], trend: null };
      }
      return;
    }
    if (widgets.length > maxDashboardWidgets) {
      close();
      const message = `Dashboard stream supports at most ${maxDashboardWidgets} widgets per request.`;
      for (const widget of widgets) {
        widgetData[widget.id] = { status: 'error', error: message, rows: [] };
      }
      return;
    }

    const requestKey = dashboardStreamRequestKey(projectId, range, widgets);
    if (
      !options.force &&
      (requestKey === activeRequestKey || requestKey === lastCompletedRequestKey)
    ) {
      return;
    }

    close();
    const requestId = ++activeRequestId;
    const controller = new AbortController();
    abortController = controller;
    activeRequestKey = requestKey;

    for (const widget of widgets) {
      if (options.clearPrevious || !widgetData[widget.id]) {
        widgetData[widget.id] = { status: 'loading', rows: [] };
      }
    }

    streamStatus.active = true;

    const receivedWidgets = new Set<string>();
    let completed = false;
    try {
      const response = await streamDashboard(
        apiClient.withProject(projectId),
        { range, widgets },
        { signal: controller.signal },
      );
      if (!response.ok || !response.body)
        throw new Error(`Dashboard stream failed: ${response.status}`);
      await consumeEventStream(response.body, (event, data) => {
        if (requestId !== activeRequestId) return;
        if (event === 'widget_data') receivedWidgets.add((data as { widgetId: string }).widgetId);
        if (event === 'complete') completed = true;
        handleStreamEvent(event, data);
      });
      if (!completed || receivedWidgets.size < widgets.length) {
        throw new Error('Dashboard stream ended early');
      }
    } catch {
      if (controller.signal.aborted || requestId !== activeRequestId) return;
      for (const widget of widgets) {
        if (!receivedWidgets.has(widget.id)) widgetData[widget.id] = { status: 'error', rows: [] };
      }
      lastCompletedRequestKey = '';
      streamStatus.active = false;
      activeRequestKey = '';
      if (abortController === controller) {
        close();
      }
    } finally {
      if (abortController === controller && !controller.signal.aborted) {
        abortController = null;
      }
    }
  }

  function handleStreamEvent(event: string, data: unknown) {
    if (event === 'init' || event === 'progress') {
      void data;
      return;
    }
    if (event === 'widget_data') {
      const payload = data as WidgetDataCache & { widgetId: string };
      widgetData[payload.widgetId] = {
        status: payload.status,
        error: payload.error,
        rows: payload.rows,
        secondaryRows: payload.secondaryRows,
        timeBucket: payload.timeBucket,
        trend: payload.trend,
      };
      return;
    }
    if (event === 'complete') {
      streamStatus.active = false;
      abortController = null;
      lastCompletedRequestKey = activeRequestKey;
      activeRequestKey = '';
    }
  }

  async function consumeEventStream(
    body: ReadableStream<Uint8Array>,
    onEvent: (event: string, data: unknown) => void,
  ) {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const chunks = buffer.split('\n\n');
      buffer = chunks.pop() ?? '';
      for (const chunk of chunks) dispatchEventChunk(chunk, onEvent);
    }
    if (buffer.trim()) dispatchEventChunk(buffer, onEvent);
  }

  function dashboardStreamRequestKey(
    projectId: string,
    range: string,
    widgets: QueryWidgetDefinition[],
  ): string {
    return JSON.stringify([projectId, range, serializeWidgetQueries(widgets)]);
  }

  function dispatchEventChunk(chunk: string, onEvent: (event: string, data: unknown) => void) {
    const eventLine = chunk.split('\n').find((line) => line.startsWith('event: '));
    const dataLine = chunk.split('\n').find((line) => line.startsWith('data: '));
    if (!eventLine || !dataLine) return;
    onEvent(eventLine.slice(7), JSON.parse(dataLine.slice(6)));
  }

  return {
    get widgetData() {
      return widgetData;
    },
    get streamStatus() {
      return streamStatus;
    },
    load,
    close,
    removeWidgetData,
  };
}
