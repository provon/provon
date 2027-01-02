import { apiClient } from '$lib/api/browser-client';
import { executeInstantAgent, executeInstantPlay } from '$lib/api/playground';
import type {
  AgentToolSnapshot,
  PlaygroundAgentRequest,
  PlaygroundMessage,
  PlaygroundModelResult,
} from '@provon/playground/playground';
import type { McpCatalogToolView } from '@provon/mcp/catalog-view';
import type { GatewayModelOption } from '$lib/gateway/provider-catalog';
import { isGatewayModelSelectionReady } from '$lib/gateway/provider-catalog';
import { RunMetricsCollector, type RunMetrics } from './run-metrics';
import {
  buildPlaygroundToolGroups,
  toggleEnabledToolName,
  type PlaygroundToolGroup,
} from './playground-tool-catalog';

const MAX_COLUMNS = 4;

export const DEFAULT_TEMPERATURE = 0.7;
export const DEFAULT_TOP_P = 1;

/**
 * A single comparison column in the chat playground.
 *
 * The column exists only in browser memory: the playground has no saved
 * canvas or history, so its shape mirrors the request-facing fields of a
 * PlaygroundAgent without any server-side identity.
 */
export interface ChatColumn {
  /** Locally-generated id, stable for the lifetime of the canvas. */
  localId: string;
  model: string;
  request: PlaygroundAgentRequest;
  lastResult: PlaygroundModelResult | null;
}

export interface ChatPlaygroundOptions {
  initialModels?: string[];
  initialPrompt?: string | null;
  tools?: AgentToolSnapshot[];
  catalog?: McpCatalogToolView[];
  gatewayEnabled?: boolean;
  initialEnabledToolNames?: string[];
}

export interface ChatPlaygroundState {
  readonly columns: ChatColumn[];
  readonly modelOptions: GatewayModelOption[];
  readonly runningColumnIds: ReadonlySet<string>;
  readonly streamedOutputs: Readonly<Record<string, string>>;
  readonly columnErrors: Readonly<Record<string, string>>;
  readonly columnMetrics: Readonly<Record<string, RunMetrics>>;
  readonly fastestDurationMs: number | null;
  readonly canAddColumn: boolean;
  readonly hasExecuted: boolean;
  /** Whether any column holds a message or a completed answer. */
  readonly hasConversation: boolean;
  readonly toolGroups: PlaygroundToolGroup[];
  readonly enabledToolCount: number;
  readonly gatewayEnabled: boolean;

  addColumn(model: string): void;
  removeColumn(localId: string): void;
  setColumnModel(localId: string, model: string): void;
  updateColumnMessages(localId: string, messages: PlaygroundAgentRequest['messages']): void;

  setSystemPrompt(value: string): void;
  setTemperature(value: number): void;
  setTopP(value: number): void;
  setMaxTokens(value: number | null): void;

  setEnabledToolNames(toolNames: string[]): void;
  toggleTool(toolName: string): void;

  sendMessage(content: string): Promise<void>;
  executeColumn(localId: string): Promise<void>;
  regenerateColumn(localId: string): Promise<void>;
  stopColumn(localId: string): void;
  stopAll(): void;
  /** Clear every column's conversation while keeping models, params and tools. */
  clearConversation(): void;
  dismissColumnError(localId: string): void;

  close(): void;
}

export function createChatPlaygroundState(
  getProjectId: () => string,
  modelOptions: GatewayModelOption[],
  options: ChatPlaygroundOptions = {},
): ChatPlaygroundState {
  let columns = $state<ChatColumn[]>([]);
  const modelSelections = $state<GatewayModelOption[]>([...modelOptions]);
  const running = $state({
    ids: new Set<string>(),
    outputs: {} as Record<string, string>,
    errors: {} as Record<string, string>,
    metrics: {} as Record<string, RunMetrics>,
  });
  const abortControllers = new Map<string, AbortController>();
  let hasExecuted = $state(false);
  let disposed = false;
  // Bumped when the conversation is cleared, so in-flight runs cannot write
  // their output, metrics, or errors into the fresh conversation.
  let conversationGeneration = 0;

  const availableTools: AgentToolSnapshot[] = [...(options.tools ?? [])];
  const catalog: McpCatalogToolView[] = [...(options.catalog ?? [])];
  const gatewayEnabled = options.gatewayEnabled ?? true;
  const callableToolNames = new Set(availableTools.map((tool) => tool.name));
  let enabledToolNames = $state<string[]>(
    [...new Set(options.initialEnabledToolNames ?? [])].filter((name) =>
      callableToolNames.has(name),
    ),
  );

  // Shared variables. Every column always shares the same system prompt and
  // sampling params — the canvas exists for clean model comparisons.
  let systemPrompt = $state('');
  let temperature = $state(DEFAULT_TEMPERATURE);
  let topP = $state(DEFAULT_TOP_P);
  let maxTokens = $state<number | null>(null);

  let localIdCounter = 0;
  function nextLocalId(): string {
    localIdCounter += 1;
    return `chat-${localIdCounter}`;
  }

  function buildRequest(messages: PlaygroundMessage[] = []): PlaygroundAgentRequest {
    return {
      system_prompt: systemPrompt.trim() || null,
      messages,
      params: {
        temperature,
        top_p: topP,
        ...(maxTokens !== null ? { max_tokens: maxTokens } : {}),
      },
    };
  }

  function client() {
    return apiClient.withProject(getProjectId());
  }

  function setColumnRunning(localId: string, isRunning: boolean): void {
    const next = new Set(running.ids);
    if (isRunning) next.add(localId);
    else next.delete(localId);
    running.ids = next;
  }

  function appendStream(localId: string, delta: string): void {
    running.outputs = {
      ...running.outputs,
      [localId]: (running.outputs[localId] ?? '') + delta,
    };
  }

  function clearStream(localId: string): void {
    const next = { ...running.outputs };
    delete next[localId];
    running.outputs = next;
  }

  function setColumnError(localId: string, message: string | null): void {
    const next = { ...running.errors };
    if (message) next[localId] = message;
    else delete next[localId];
    running.errors = next;
  }

  function setColumnMetrics(localId: string, metrics: RunMetrics): void {
    running.metrics = { ...running.metrics, [localId]: metrics };
  }

  function clearColumnMetrics(localId: string): void {
    const next = { ...running.metrics };
    delete next[localId];
    running.metrics = next;
  }

  function patchColumn(localId: string, patch: Partial<ChatColumn>): void {
    columns = columns.map((col) => (col.localId === localId ? { ...col, ...patch } : col));
  }

  function stopColumn(localId: string): void {
    abortControllers.get(localId)?.abort();
  }

  async function executeColumn(localId: string): Promise<void> {
    const column = columns.find((c) => c.localId === localId);
    if (!column || disposed) return;

    // Guard against a model that was selected but is no longer ready.
    if (!isGatewayModelSelectionReady(modelSelections, column.model)) {
      setColumnError(localId, 'This model is not available. Choose a different model.');
      return;
    }

    stopColumn(localId);
    const controller = new AbortController();
    abortControllers.set(localId, controller);
    setColumnRunning(localId, true);
    setColumnError(localId, null);
    running.outputs = { ...running.outputs, [localId]: '' };

    const collector = new RunMetricsCollector();
    setColumnMetrics(localId, collector.snapshot());
    const tools = [...enabledToolNames];
    const runGeneration = conversationGeneration;
    const isCurrentRun = () => runGeneration === conversationGeneration;

    try {
      let assistantContent: string;
      if (tools.length > 0) {
        // Tool calls need the server-side agent loop; the run stays ephemeral.
        const execution = await executeInstantAgent(client(), {
          model: column.model,
          request: column.request,
          enabledToolNames: tools,
          onEvent: (event) => {
            if (!isCurrentRun()) return;
            if (event.kind === 'assistant.output' && typeof event.payload.output === 'string') {
              const output = event.payload.output;
              collector.recordToken(output);
              appendStream(localId, output);
              setColumnMetrics(localId, collector.snapshot());
            }
          },
          signal: controller.signal,
        });
        if (!isCurrentRun()) return;
        assistantContent = execution.final_output ?? running.outputs[localId] ?? '';
      } else {
        const output = await executeInstantPlay(client(), {
          model: column.model,
          request: column.request,
          onToken: (delta) => {
            if (!isCurrentRun()) return;
            collector.recordToken(delta);
            appendStream(localId, delta);
            setColumnMetrics(localId, collector.snapshot());
          },
          signal: controller.signal,
        });
        if (!isCurrentRun()) return;
        assistantContent = output || running.outputs[localId] || '';
      }

      collector.finish();
      const metrics = collector.snapshot();
      setColumnMetrics(localId, metrics);

      const nextMessages: PlaygroundAgentRequest['messages'] = [
        ...column.request.messages,
        { role: 'assistant', content: assistantContent },
      ];
      const lastResult: PlaygroundModelResult = {
        output: assistantContent,
        ...(metrics.durationMs === null ? {} : { duration_ms: metrics.durationMs }),
      };

      patchColumn(localId, {
        request: { ...column.request, messages: nextMessages },
        lastResult,
      });

      clearStream(localId);
      hasExecuted = true;
    } catch (cause) {
      if (!isCurrentRun()) return;
      if (cause instanceof Error && cause.name === 'AbortError') {
        collector.finish();
        setColumnMetrics(localId, collector.snapshot());
        return;
      }
      // A failed request has no comparable latency; showing its instant
      // failure duration as "fastest" would read as a successful result.
      clearColumnMetrics(localId);
      setColumnError(localId, cause instanceof Error ? cause.message : 'Run failed');
    } finally {
      setColumnRunning(localId, false);
      abortControllers.delete(localId);
    }
  }

  function addColumn(model: string, messages: PlaygroundMessage[] = []): void {
    if (columns.length >= MAX_COLUMNS) return;
    const localId = nextLocalId();
    // A new column inherits the shared conversation history so it can be
    // compared against columns that already hold messages.
    const sharedMessages = messages.length > 0 ? messages : (columns[0]?.request.messages ?? []);
    columns = [
      ...columns,
      {
        localId,
        model,
        request: buildRequest([...sharedMessages]),
        lastResult: null,
      },
    ];
  }

  function seedInitialColumns(): void {
    const readyModels =
      options.initialModels?.filter((model) =>
        isGatewayModelSelectionReady(modelSelections, model),
      ) ?? [];
    const seeds = readyModels.length > 0 ? readyModels : pickDefaultModels();
    const prompt = options.initialPrompt?.trim();
    const seededMessages: PlaygroundMessage[] = prompt ? [{ role: 'user', content: prompt }] : [];
    for (const model of seeds) {
      addColumn(model, seededMessages);
    }
  }

  function pickDefaultModels(): string[] {
    const ready = modelSelections.filter((option) => option.status === 'ready');
    if (ready.length === 0) return [];
    // Prefer two distinct providers for a meaningful first comparison.
    const seen = new Set<string>();
    const picked: string[] = [];
    for (const option of ready) {
      const provider = option.value.split('/')[0];
      if (!seen.has(provider)) {
        seen.add(provider);
        picked.push(option.value);
        if (picked.length === 2) break;
      }
    }
    if (picked.length < 2 && ready.length > picked.length) {
      picked.push(ready.find((option) => !picked.includes(option.value))!.value);
    }
    return picked;
  }

  function normalizeToolSelection(toolNames: readonly string[]): string[] {
    return [...new Set(toolNames)].filter((name) => callableToolNames.has(name));
  }

  seedInitialColumns();

  return {
    get columns() {
      return columns;
    },
    get modelOptions() {
      return modelSelections;
    },
    get runningColumnIds() {
      return running.ids;
    },
    get streamedOutputs() {
      return running.outputs;
    },
    get columnErrors() {
      return running.errors;
    },
    get columnMetrics() {
      return running.metrics;
    },
    get fastestDurationMs() {
      const durations = columns
        .filter((col) => !running.errors[col.localId])
        .map(
          (col) => running.metrics[col.localId]?.durationMs ?? col.lastResult?.duration_ms ?? null,
        )
        .filter((value): value is number => typeof value === 'number');
      return durations.length > 1 ? Math.min(...durations) : null;
    },
    get canAddColumn() {
      return columns.length < MAX_COLUMNS;
    },
    get hasExecuted() {
      return hasExecuted;
    },
    get hasConversation() {
      return columns.some(
        (column) => column.request.messages.length > 0 || column.lastResult !== null,
      );
    },
    get toolGroups() {
      return buildPlaygroundToolGroups({
        catalog,
        callable: availableTools,
        enabledToolNames,
      });
    },
    get enabledToolCount() {
      return this.toolGroups.reduce(
        (sum, group) => sum + group.rows.filter((row) => row.enabled).length,
        0,
      );
    },
    get gatewayEnabled() {
      return gatewayEnabled;
    },

    addColumn: (model: string) => addColumn(model),

    removeColumn(localId: string): void {
      stopColumn(localId);
      columns = columns.filter((column) => column.localId !== localId);
    },

    setColumnModel(localId: string, model: string): void {
      patchColumn(localId, { model });
    },

    updateColumnMessages(localId: string, messages: PlaygroundAgentRequest['messages']): void {
      patchColumn(localId, {
        request: {
          ...(columns.find((column) => column.localId === localId)?.request ?? buildRequest()),
          messages,
        },
      });
    },

    setSystemPrompt(value: string): void {
      systemPrompt = value;
      const trimmed = value.trim();
      columns = columns.map((column) => ({
        ...column,
        request: { ...column.request, system_prompt: trimmed || null },
      }));
    },

    setTemperature(value: number): void {
      temperature = value;
      columns = columns.map((column) => ({
        ...column,
        request: { ...column.request, params: { ...column.request.params, temperature: value } },
      }));
    },

    setTopP(value: number): void {
      topP = value;
      columns = columns.map((column) => ({
        ...column,
        request: { ...column.request, params: { ...column.request.params, top_p: value } },
      }));
    },

    setMaxTokens(value: number | null): void {
      maxTokens = value;
      columns = columns.map((column) => ({
        ...column,
        request: {
          ...column.request,
          params: { ...column.request.params, ...(value !== null ? { max_tokens: value } : {}) },
        },
      }));
    },

    setEnabledToolNames(toolNames: string[]): void {
      enabledToolNames = normalizeToolSelection(toolNames);
    },

    toggleTool(toolName: string): void {
      if (!callableToolNames.has(toolName)) return;
      enabledToolNames = toggleEnabledToolName(enabledToolNames, toolName);
    },

    async sendMessage(content: string): Promise<void> {
      if (columns.length === 0 || !content.trim() || disposed) return;
      const trimmed = content.trim();

      // Append the user turn to every column in parallel.
      columns = columns.map((column) => ({
        ...column,
        request: {
          ...column.request,
          messages: [...column.request.messages, { role: 'user' as const, content: trimmed }],
        },
      }));

      await Promise.all(columns.map((column) => executeColumn(column.localId)));
    },

    executeColumn,

    async regenerateColumn(localId: string): Promise<void> {
      const column = columns.find((c) => c.localId === localId);
      if (!column) return;
      const messages = column.request.messages;
      let cutIndex = messages.length;
      while (cutIndex > 0 && messages[cutIndex - 1].role === 'assistant') {
        cutIndex--;
      }
      if (cutIndex === messages.length) return;
      patchColumn(localId, {
        request: { ...column.request, messages: messages.slice(0, cutIndex) },
      });
      await executeColumn(localId);
    },

    stopColumn,

    stopAll(): void {
      for (const controller of abortControllers.values()) {
        controller.abort();
      }
    },

    clearConversation(): void {
      conversationGeneration += 1;
      for (const controller of abortControllers.values()) {
        controller.abort();
      }
      abortControllers.clear();
      running.ids = new Set();
      running.outputs = {};
      running.errors = {};
      running.metrics = {};
      columns = columns.map((column) => ({
        ...column,
        request: { ...column.request, messages: [] },
        lastResult: null,
      }));
      hasExecuted = false;
    },

    dismissColumnError(localId: string): void {
      setColumnError(localId, null);
    },

    close(): void {
      disposed = true;
      for (const controller of abortControllers.values()) {
        controller.abort();
      }
    },
  };
}
