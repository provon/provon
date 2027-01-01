import {
  parseTaskChanges,
  type AgentTaskRun,
  type AgentTaskMessage,
  type TaskChanges,
} from '@provon/tasks/tasks';
import {
  deriveToolPresentation,
  type TodoItemView,
  type ToolCard,
  type ToolOutput,
  type ToolRowState,
} from './task-tools';

export interface TaskUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  reasoningTokens: number | null;
}

export interface TaskReasoningItem {
  kind: 'reasoning';
  id: string;
  at: number;
  text: string;
}

export interface TaskTextItem {
  kind: 'text';
  id: string;
  at: number;
  text: string;
}

export interface TaskErrorItem {
  kind: 'error';
  id: string;
  at: number;
  message: string;
}

export interface TaskToolItem {
  kind: 'tool';
  id: string;
  callId: string | null;
  at: number;
  name: string;
  input: unknown;
  output: ToolOutput | null;
  state: ToolRowState;
  title: string;
  summary: string;
  summarySuffix: string | null;
  card: ToolCard;
  errorSummary: string | null;
  exitLabel: string | null;
  diffTotals: { added: number; removed: number } | null;
}

export type TaskTranscriptItem = TaskReasoningItem | TaskTextItem | TaskErrorItem | TaskToolItem;

export interface TaskTranscript {
  cwd: string | null;
  items: TaskTranscriptItem[];
  hasProcess: boolean;
  finalText: string;
  resultText: string;
  usage: TaskUsage | null;
  todos: TodoItemView[] | null;
  changes: TaskChanges | null;
  agentSessionId: string | null;
  baseCommit: string | null;
  durationMs: number | null;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function flattenToolContent(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  if (!Array.isArray(value)) {
    try {
      return JSON.stringify(value, null, 2);
    } catch {
      return String(value);
    }
  }
  const parts: string[] = [];
  for (const block of value) {
    if (!block || typeof block !== 'object') {
      if (typeof block === 'string') parts.push(block);
      continue;
    }
    const record = block as Record<string, unknown>;
    if (record['type'] === 'text' && typeof record['text'] === 'string') {
      parts.push(record['text']);
    } else {
      try {
        parts.push(JSON.stringify(record));
      } catch {
        parts.push(String(record));
      }
    }
  }
  return parts.join('\n');
}

function toolCallFromPayload(payload: Record<string, unknown>): {
  callId: string | null;
  name: string;
  input: unknown;
} {
  const callId = stringValue(payload['call_id']) ?? stringValue(payload['tool_use_id']) ?? null;
  const name = stringValue(payload['name']) ?? 'tool';
  const input = payload['input'] ?? payload['arguments'] ?? {};
  return { callId, name, input };
}

function toolOutputFromPayload(payload: Record<string, unknown>): ToolOutput {
  const errorValue = payload['error'];
  const error =
    typeof errorValue === 'string'
      ? errorValue
      : errorValue && typeof errorValue === 'object'
        ? flattenToolContent(errorValue)
        : undefined;
  const content = flattenToolContent(payload['content']);
  const isError = payload['status'] === 'error' || payload['is_error'] === true;
  return {
    content: content || error || '',
    isError,
    ...(error ? { error } : {}),
    ...(typeof payload['exit_code'] === 'number' || payload['exit_code'] === null
      ? { exitCode: payload['exit_code'] as number | null }
      : {}),
    ...(typeof payload['signal'] === 'string' ? { signal: payload['signal'] } : {}),
  };
}

function addDefined(
  target: Partial<Record<keyof TaskUsage, number>>,
  key: keyof TaskUsage,
  value: unknown,
): void {
  const parsed = numberValue(value);
  if (parsed === undefined) return;
  target[key] = (target[key] ?? 0) + parsed;
}

/** Parse one usage payload from any adapter generation into shared buckets. */
export function parseUsagePayload(payload: Record<string, unknown>): TaskUsage | null {
  const input =
    numberValue(payload['input_tokens']) ??
    numberValue(payload['inputTokens']) ??
    numberValue(payload['input']) ??
    numberValue(payload['prompt_tokens']);
  const output =
    numberValue(payload['output_tokens']) ??
    numberValue(payload['outputTokens']) ??
    numberValue(payload['output']) ??
    numberValue(payload['completion_tokens']);
  const cacheRead =
    numberValue(payload['cache_read_tokens']) ??
    numberValue(payload['cacheReadTokens']) ??
    numberValue(payload['cache_read_input_tokens']) ??
    numberValue(payload['cacheRead']) ??
    numberValue(payload['cached_input_tokens']);
  const cacheWrite =
    numberValue(payload['cache_write_tokens']) ??
    numberValue(payload['cacheWriteTokens']) ??
    numberValue(payload['cache_creation_input_tokens']) ??
    numberValue(payload['cacheWrite']);
  const reasoning =
    numberValue(payload['reasoning_tokens']) ??
    numberValue(payload['reasoningTokens']) ??
    numberValue(payload['reasoning_output_tokens']);
  const reportedTotal =
    numberValue(payload['total_tokens']) ??
    numberValue(payload['totalTokens']) ??
    numberValue(payload['total']);
  if (input === undefined && output === undefined && reportedTotal === undefined) return null;
  const inputTokens = input ?? null;
  const outputTokens = output ?? null;
  const totalTokens =
    reportedTotal ??
    (inputTokens ?? 0) + (outputTokens ?? 0) + (cacheRead ?? 0) + (cacheWrite ?? 0);
  return {
    inputTokens,
    outputTokens,
    totalTokens,
    cacheReadTokens: cacheRead ?? null,
    cacheWriteTokens: cacheWrite ?? null,
    reasoningTokens: reasoning ?? null,
  };
}

function mergeUsage(
  totals: Partial<Record<keyof TaskUsage, number>>,
  payload: Record<string, unknown>,
): void {
  const usage = parseUsagePayload(payload);
  if (!usage) return;
  addDefined(totals, 'inputTokens', usage.inputTokens);
  addDefined(totals, 'outputTokens', usage.outputTokens);
  addDefined(totals, 'totalTokens', usage.totalTokens);
  addDefined(totals, 'cacheReadTokens', usage.cacheReadTokens);
  addDefined(totals, 'cacheWriteTokens', usage.cacheWriteTokens);
  addDefined(totals, 'reasoningTokens', usage.reasoningTokens);
}

function finishUsage(totals: Partial<Record<keyof TaskUsage, number>>): TaskUsage | null {
  if (totals.totalTokens === undefined) return null;
  return {
    inputTokens: totals.inputTokens ?? null,
    outputTokens: totals.outputTokens ?? null,
    totalTokens: totals.totalTokens,
    cacheReadTokens: totals.cacheReadTokens ?? null,
    cacheWriteTokens: totals.cacheWriteTokens ?? null,
    reasoningTokens: totals.reasoningTokens ?? null,
  };
}

function appendText(items: TaskTranscriptItem[], text: string, id: string, at: number): void {
  const trimmed = text.trim();
  if (!trimmed) return;
  const last = items[items.length - 1];
  if (last?.kind === 'text') {
    last.text = `${last.text}\n\n${text}`;
    return;
  }
  items.push({ kind: 'text', id, at, text });
}

function appendReasoning(items: TaskTranscriptItem[], text: string, id: string, at: number): void {
  if (!text.trim()) return;
  const last = items[items.length - 1];
  if (last?.kind === 'reasoning') {
    last.text = `${last.text}\n\n${text}`;
    return;
  }
  items.push({ kind: 'reasoning', id, at, text });
}

function taskOutputState(run: AgentTaskRun | null, output: ToolOutput | null): ToolRowState {
  if (output) return output.isError ? 'error' : 'ok';
  if (run?.status === 'running' || run?.status === 'dispatched') return 'running';
  return 'stopped';
}

/**
 * Fold raw run messages into the ordered conversation the detail view renders:
 * paired tool calls with derived presentation cards, merged reasoning/reply
 * blocks, workspace changes, to-dos, and aggregated token usage.
 */
export function buildTaskTranscript(
  run: AgentTaskRun | null,
  messages: readonly AgentTaskMessage[],
): TaskTranscript {
  const items: TaskTranscriptItem[] = [];
  const toolItems: TaskToolItem[] = [];
  const pendingTools: TaskToolItem[] = [];
  const toolsByCallId = new Map<string, TaskToolItem[]>();
  const usageTotals: Partial<Record<keyof TaskUsage, number>> = {};
  let cwd: string | null = null;
  let liveAgentSessionId: string | null = null;
  let lastText = '';

  const registerPending = (item: TaskToolItem) => {
    pendingTools.push(item);
    if (item.callId) {
      const list = toolsByCallId.get(item.callId) ?? [];
      list.push(item);
      toolsByCallId.set(item.callId, list);
    }
  };

  const takePending = (callId: string | null, name: string | null): TaskToolItem | null => {
    const remove = (target: TaskToolItem): TaskToolItem | null => {
      const index = pendingTools.indexOf(target);
      if (index < 0) return null;
      pendingTools.splice(index, 1);
      return target;
    };
    if (callId) {
      const list = toolsByCallId.get(callId) ?? [];
      const exact = list.find((item) => item.output === null);
      if (exact) return remove(exact);
    }
    const unkeyed = pendingTools.filter((item) => item.callId === null);
    if (name) {
      const named = unkeyed.find((item) => item.name === name);
      if (named) return remove(named);
    }
    const fallback = unkeyed[0] ?? pendingTools[0];
    return fallback ? remove(fallback) : null;
  };

  for (const message of messages) {
    const payload = message.payload ?? {};
    switch (message.kind) {
      case 'session': {
        const sessionCwd = stringValue(payload['cwd']);
        if (sessionCwd) cwd = sessionCwd;
        const messageAgentSessionId = stringValue(payload['agent_session_id']);
        if (messageAgentSessionId) liveAgentSessionId = messageAgentSessionId;
        break;
      }
      case 'text': {
        const text = typeof payload['text'] === 'string' ? payload['text'] : '';
        if (text.trim()) {
          lastText = text.trim();
          appendText(items, text, message.id, message.created_at);
        }
        break;
      }
      case 'thinking': {
        const text = typeof payload['text'] === 'string' ? payload['text'] : '';
        appendReasoning(items, text, message.id, message.created_at);
        break;
      }
      case 'tool_call': {
        const call = toolCallFromPayload(payload);
        const item: TaskToolItem = {
          kind: 'tool',
          id: message.id,
          callId: call.callId,
          at: message.created_at,
          name: call.name,
          input: call.input,
          output: null,
          state: 'running',
          title: call.name,
          summary: '',
          summarySuffix: null,
          card: { kind: 'io', input: null, output: null },
          errorSummary: null,
          exitLabel: null,
          diffTotals: null,
        };
        items.push(item);
        toolItems.push(item);
        registerPending(item);
        break;
      }
      case 'tool_result': {
        const output = toolOutputFromPayload(payload);
        const callId =
          stringValue(payload['call_id']) ?? stringValue(payload['tool_use_id']) ?? null;
        const name = stringValue(payload['name']) ?? stringValue(payload['tool_name']) ?? null;
        const target = takePending(callId, name);
        if (target) {
          target.output = output;
        } else {
          const item: TaskToolItem = {
            kind: 'tool',
            id: message.id,
            callId,
            at: message.created_at,
            name: name ?? 'tool',
            input: {},
            output,
            state: output.isError ? 'error' : 'ok',
            title: name ?? 'tool',
            summary: '',
            summarySuffix: null,
            card: { kind: 'io', input: null, output: null },
            errorSummary: null,
            exitLabel: null,
            diffTotals: null,
          };
          items.push(item);
          toolItems.push(item);
        }
        break;
      }
      case 'error': {
        const messageText =
          typeof payload['message'] === 'string' && payload['message'].trim()
            ? payload['message']
            : JSON.stringify(payload);
        items.push({ kind: 'error', id: message.id, at: message.created_at, message: messageText });
        break;
      }
      case 'usage': {
        mergeUsage(usageTotals, payload);
        break;
      }
      case 'result': {
        const text = typeof payload['text'] === 'string' ? payload['text'] : '';
        const trimmed = text.trim();
        if (trimmed && trimmed !== lastText) {
          lastText = trimmed;
          appendText(items, text, message.id, message.created_at);
        }
        break;
      }
    }
  }

  let previousTodos: readonly TodoItemView[] | null = null;
  let latestTodos: TodoItemView[] | null = null;
  for (const tool of toolItems) {
    const state = taskOutputState(run, tool.output);
    const derived = deriveToolPresentation({
      name: tool.name,
      input: tool.input,
      output: tool.output,
      state,
      cwd,
      previousTodos,
    });
    tool.state = state;
    tool.title = derived.presentation.title;
    tool.summary = derived.presentation.summary;
    tool.summarySuffix = derived.presentation.summarySuffix;
    tool.card = derived.presentation.card;
    tool.errorSummary = derived.presentation.errorSummary;
    tool.exitLabel = derived.presentation.exitLabel;
    tool.diffTotals = derived.presentation.diffTotals;
    if (derived.todos) {
      previousTodos = derived.todos;
      latestTodos = [...derived.todos];
    }
  }

  const resultRecord = asRecord(run?.result);
  const resultText = typeof resultRecord['text'] === 'string' ? resultRecord['text'] : '';
  const terminal =
    run !== null &&
    run.status !== 'queued' &&
    run.status !== 'dispatched' &&
    run.status !== 'running';
  if (terminal) {
    const hasReply = items.some((item) => item.kind === 'text');
    if (!hasReply && resultText.trim()) {
      appendText(items, resultText, 'task-result', run.completed_at ?? run.updated_at);
    }
  }
  const reply = [...items].reverse().find((item): item is TaskTextItem => item.kind === 'text');
  // The run result carries the adapter's final reply; prefer it for terminal
  // runs so truncated message pages never surface an intermediate reply.
  const finalText = terminal && resultText.trim() ? resultText : (reply?.text ?? resultText);
  const startedAt = run?.started_at ?? null;
  const completedAt = run?.completed_at ?? null;
  const reportedDuration = numberValue(resultRecord['duration_ms']);
  const durationMs =
    reportedDuration ??
    (startedAt !== null && completedAt !== null ? Math.max(0, completedAt - startedAt) : null);

  return {
    cwd,
    items,
    hasProcess: items.some((item) => item.kind === 'reasoning' || item.kind === 'tool'),
    finalText,
    resultText,
    usage: finishUsage(usageTotals),
    todos: latestTodos,
    changes: parseTaskChanges(resultRecord['changes']),
    agentSessionId: stringValue(resultRecord['agent_session_id']) ?? liveAgentSessionId,
    baseCommit: stringValue(resultRecord['base_commit']) ?? null,
    durationMs,
  };
}

export interface TaskRunTranscript {
  run: AgentTaskRun;
  transcript: TaskTranscript;
}

/**
 * One transcript per run, in run order, from the messages of every run. The
 * detail view renders this as one continuous timeline instead of switching
 * between runs.
 */
export function buildTaskTimeline(
  runs: readonly AgentTaskRun[],
  messages: readonly AgentTaskMessage[],
): TaskRunTranscript[] {
  const messagesByRun = new Map<string, AgentTaskMessage[]>();
  for (const message of messages) {
    const list = messagesByRun.get(message.run_id) ?? [];
    list.push(message);
    messagesByRun.set(message.run_id, list);
  }
  return [...runs]
    .sort((left, right) => left.created_at - right.created_at || left.id.localeCompare(right.id))
    .map((run) => ({
      run,
      transcript: buildTaskTranscript(
        run,
        (messagesByRun.get(run.id) ?? []).slice().sort((left, right) => left.seq - right.seq),
      ),
    }));
}

/**
 * Items shown for a completed task: its process folds behind the completion
 * header, keeping replies and errors visible; everything else stays flat.
 */
export function visibleTranscriptItems(
  transcript: TaskTranscript,
  options: { folded: boolean },
): TaskTranscriptItem[] {
  if (!options.folded) return transcript.items;
  return transcript.items.filter((item) => item.kind === 'text' || item.kind === 'error');
}
