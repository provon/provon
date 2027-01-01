import {
  AGENT_CATALOG,
  type AgentCatalogTarget,
  type AgentLaunchModel,
  type AgentLaunchPermission,
  type AgentLaunchProfile,
  type AgentLaunchStream,
  type DispatchableAgentId,
} from '@provon/agent-catalog';
import type {
  AgentTaskContextRef,
  AgentTaskMessageKind,
  TaskSourceFolder,
} from '@provon/tasks/tasks';
import { dshCredentialRefs } from '../agent-hooks/dsh.js';

export interface RunnerAgentModelOption {
  id: string;
  label: string;
  reasoning_efforts: string[];
}

export interface AgentInvocationInput {
  /** Executable selected by the claimed run's launch profile. */
  command: string;
  /** Server-managed additions placed before the adapter-owned arguments. */
  additionalArguments?: readonly string[];
  prompt: string;
  model: string | null;
  reasoningEffort: string | null;
  workspaceDir: string;
  /** Previous session to continue, when the adapter's headless CLI supports it. */
  resumeAgentSessionId?: string | null;
  /** Per-task plugin config overlay written by the runner, when the adapter uses one. */
  provonPluginPatchPath?: string;
}

/** Connection the runner hands to an agent's in-process Provon plugin. */
export interface ProvonPluginConnection {
  apiUrl: string;
  apiKey: string;
}

export interface AgentInvocation {
  command: string;
  args: string[];
}

export interface ParsedAgentEvent {
  kind: AgentTaskMessageKind;
  payload: Record<string, unknown>;
}

export interface ParsedAgentLine {
  events: ParsedAgentEvent[];
  agentSessionId?: string;
  finalText?: string;
  error?: string;
}

export interface DispatchableAgentAdapter {
  /** Stable catalog id used on runners and tasks. */
  id: DispatchableAgentId;
  /** Hook/plugin target key used to discover the CLI executable. */
  target: AgentCatalogTarget;
  label: string;
  /** Catalog models offered when live discovery fails or is unsupported. */
  fallbackModels: RunnerAgentModelOption[];
  /** Catalog launch profile this adapter executes. */
  launch: AgentLaunchProfile;
  buildInvocation(input: AgentInvocationInput): AgentInvocation;
  parseLine(line: string): ParsedAgentLine | null;
  /**
   * Plugin config overlay for CLIs with an in-process Provon plugin. The host
   * writes it per task so dispatched work always reports to the task's own
   * project, regardless of what the user's profile config contains.
   */
  provonPluginConfig?(connection: ProvonPluginConnection): string;
  /**
   * Launch environment needed by a headless CLI to run under the user's
   * existing setup. Additions never override variables already exported.
   */
  launchEnvironment?(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
}

/** An adapter paired with the CLI executable discovered on this machine. */
export interface DetectedDispatchableAgent {
  adapter: DispatchableAgentAdapter;
  command: string;
}

/** Permission value each host CLI reads for a launch posture; `none` emits no flag. */
const PERMISSION_MODE_VALUES: Record<AgentLaunchPermission, string | null> = {
  'accept-edits': 'acceptEdits',
  'workspace-write': 'workspace-write',
  none: null,
};

function permissionModeArgs(flag: string, permission: AgentLaunchPermission): string[] {
  const value = PERMISSION_MODE_VALUES[permission];
  return value ? [flag, value] : [];
}

const RESERVED_ADDITIONAL_ARGUMENTS: Record<DispatchableAgentId, readonly string[]> = {
  'claude-code': [
    '-p',
    '--print',
    '--output-format',
    '--verbose',
    '--permission-mode',
    '--model',
    '--effort',
    '--resume',
  ],
  codex: [
    'exec',
    '--json',
    '--skip-git-repo-check',
    '--sandbox',
    '-m',
    '--model',
    '-c',
    '--config',
  ],
  'deepseek-harness': ['--profile', '--patch', '--session-id', '--permission-mode', '--json'],
  pi: ['-p', '--print', '--mode'],
};

/** Reject launch arguments that could replace behavior owned by a runner adapter. */
export function validateAdditionalAgentArguments(
  adapter: Pick<DispatchableAgentAdapter, 'id' | 'label'>,
  args: readonly string[],
): void {
  const reserved = new Set(RESERVED_ADDITIONAL_ARGUMENTS[adapter.id]);
  const reservedOptions = RESERVED_ADDITIONAL_ARGUMENTS[adapter.id];
  for (const arg of args) {
    const option = arg.startsWith('--') ? arg.split('=', 1)[0]! : arg;
    const attachedShortOption = reservedOptions.some(
      (candidate) => candidate.length === 2 && arg.length > 2 && arg.startsWith(candidate),
    );
    if (!reserved.has(option) && !attachedShortOption) continue;
    throw new Error(
      `Invalid ${adapter.label} launch profile: "${arg}" is reserved by the runner. Remove it from the launch profile; Provon controls the prompt, model, reasoning effort, output format, session resume, permission mode, and plugin patch.`,
    );
  }
}

/** How one dispatchable agent's CLI is launched and extended, keyed by catalog id. */
interface AgentLauncher {
  buildInvocation(input: AgentInvocationInput, launch: AgentLaunchProfile): AgentInvocation;
  provonPluginConfig?(connection: ProvonPluginConnection): string;
  launchEnvironment?(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
}

const AGENT_LAUNCHERS: Record<DispatchableAgentId, AgentLauncher> = {
  'claude-code': {
    buildInvocation(input, launch) {
      const args = ['-p', input.prompt, '--output-format', 'stream-json', '--verbose'];
      args.push(...permissionModeArgs('--permission-mode', launch.permission));
      if (input.model) args.push('--model', input.model);
      if (input.reasoningEffort) args.push('--effort', input.reasoningEffort);
      if (launch.resume && input.resumeAgentSessionId)
        args.push('--resume', input.resumeAgentSessionId);
      return { command: input.command, args };
    },
  },
  codex: {
    buildInvocation(input, launch) {
      const args = ['exec', '--json', '--skip-git-repo-check'];
      args.push(...permissionModeArgs('--sandbox', launch.permission));
      if (input.model) args.push('-m', input.model);
      if (input.reasoningEffort) args.push('-c', `model_reasoning_effort=${input.reasoningEffort}`);
      args.push(input.prompt);
      return { command: input.command, args };
    },
  },
  'deepseek-harness': {
    buildInvocation(input, launch) {
      const args = ['--profile', 'headless'];
      if (input.provonPluginPatchPath) args.push('--patch', input.provonPluginPatchPath);
      if (launch.resume && input.resumeAgentSessionId)
        args.push('--session-id', input.resumeAgentSessionId);
      args.push(
        ...permissionModeArgs('--permission-mode', launch.permission),
        '--json',
        input.prompt,
      );
      return { command: input.command, args };
    },
    provonPluginConfig(connection) {
      return [
        '- id: provon',
        '  config:',
        `    apiOrigin: ${JSON.stringify(connection.apiUrl)}`,
        `    apiKey: ${JSON.stringify(connection.apiKey)}`,
        '    mode: protect',
        '    memoryMode: inject',
        '',
      ].join('\n');
    },
    launchEnvironment(env) {
      return { ...dshCredentialRefs(env), ...env };
    },
  },
  pi: {
    buildInvocation(input) {
      return { command: input.command, args: ['-p', input.prompt, '--mode', 'json'] };
    },
  },
};

const STREAM_PARSERS: Record<AgentLaunchStream, (line: string) => ParsedAgentLine | null> = {
  'claude-stream-json': parseClaudeLine,
  'codex-exec-json': parseCodexLine,
  'dsh-headless-json': parseDshLine,
  'pi-json': parsePiLine,
};

function runnerModelOption(model: AgentLaunchModel): RunnerAgentModelOption {
  return { id: model.id, label: model.label, reasoning_efforts: [...model.reasoningEfforts] };
}

/** Adapters whose headless CLI can be spawned by a runner, derived from catalog launch profiles. */
export const DISPATCHABLE_AGENTS: readonly DispatchableAgentAdapter[] = (() => {
  const adapters: DispatchableAgentAdapter[] = [];
  for (const entry of AGENT_CATALOG) {
    if (!entry.launch) continue;
    const launch = entry.launch;
    const launcher = AGENT_LAUNCHERS[entry.id];
    adapters.push({
      id: entry.id,
      target: entry.target,
      label: entry.label,
      fallbackModels: launch.fallbackModels.map(runnerModelOption),
      launch,
      buildInvocation: (input) => {
        const additionalArguments = input.additionalArguments ?? [];
        validateAdditionalAgentArguments(entry, additionalArguments);
        const invocation = launcher.buildInvocation(input, launch);
        return { command: invocation.command, args: [...additionalArguments, ...invocation.args] };
      },
      parseLine: STREAM_PARSERS[launch.stream],
      ...(launcher.provonPluginConfig ? { provonPluginConfig: launcher.provonPluginConfig } : {}),
      ...(launcher.launchEnvironment ? { launchEnvironment: launcher.launchEnvironment } : {}),
    });
  }
  return adapters;
})();

export function dispatchableAgent(id: string): DispatchableAgentAdapter | null {
  return DISPATCHABLE_AGENTS.find((adapter) => adapter.id === id) ?? null;
}

export function dispatchableAgentIds(): string[] {
  return DISPATCHABLE_AGENTS.map((adapter) => adapter.id);
}

/** Marker line an agent ends its reply with when it needs a decision from the team. */
export const TASK_QUESTION_MARKER = 'PROVON_QUESTION:';

/** Extract the last question an agent wrote with the marker line, if any. */
export function extractTaskQuestion(text: string | undefined): string | null {
  if (!text) return null;
  const lines = text.split(/\r?\n/);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]?.trim() ?? '';
    if (!line.startsWith(TASK_QUESTION_MARKER)) continue;
    const body = line.slice(TASK_QUESTION_MARKER.length).trim();
    if (body) return body.slice(0, 4_000);
  }
  return null;
}

/** Assemble the brief handed to the local agent: context refs, working folders, attachments, the prompt, then how to ask the team. */
export function buildTaskPrompt(input: {
  prompt: string;
  contextRefs: readonly AgentTaskContextRef[];
  sourceFolders?: readonly TaskSourceFolder[];
  workingDir?: string;
  attachments?: readonly { path: string; filename: string | null }[];
}): string {
  const parts: string[] = [];
  if (input.contextRefs.length > 0) {
    const lines = input.contextRefs.map((ref) => {
      const label = ref.label ? ` (${ref.label})` : '';
      return `- ${ref.kind} ${ref.id}${label}`;
    });
    parts.push(`Related Provon context:\n${lines.join('\n')}`);
  }
  if (input.sourceFolders && input.sourceFolders.length > 0) {
    const lines = input.sourceFolders.map(
      (folder) => `- ${folder.path}${folder.primary ? ' (primary working directory)' : ''}`,
    );
    parts.push(`Working folders on this computer:\n${lines.join('\n')}`);
  } else if (input.workingDir) {
    parts.push(`Working folder on this computer:\n- ${input.workingDir} (task workspace)`);
  }
  if (input.attachments && input.attachments.length > 0) {
    const lines = input.attachments.map((attachment) => {
      const label = attachment.filename?.trim();
      return `- ${attachment.path}${label ? ` (${label})` : ''}`;
    });
    parts.push(
      `Images attached to the task thread (open these local files to view them):\n${lines.join('\n')}`,
    );
  }
  if (input.prompt.trim()) parts.push(input.prompt);
  parts.push(
    `If you need a decision from the team before you can continue, stop and end your reply with one line:\n${TASK_QUESTION_MARKER} <your one question>\nThe task will wait for the team's answer and continue in a new run.`,
  );
  return parts.join('\n\n');
}

function parseJsonLine(line: string): Record<string, unknown> | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function tokenCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : undefined;
}

/**
 * Canonical usage payload shared by every adapter and the Workbench:
 * `input_tokens` is uncached prompt input; cache buckets and reasoning are
 * optional when the provider reports them.
 */
function usagePayload(fields: {
  input?: unknown;
  output?: unknown;
  cacheRead?: unknown;
  cacheWrite?: unknown;
  reasoning?: unknown;
  total?: unknown;
}): Record<string, unknown> | null {
  const input = tokenCount(fields.input);
  const output = tokenCount(fields.output);
  const cacheRead = tokenCount(fields.cacheRead);
  const cacheWrite = tokenCount(fields.cacheWrite);
  const reasoning = tokenCount(fields.reasoning);
  if (input === undefined || output === undefined) return null;
  const reportedTotal = tokenCount(fields.total);
  const computedTotal = input + output + (cacheRead ?? 0) + (cacheWrite ?? 0);
  const total =
    reportedTotal !== undefined && reportedTotal >= input + output ? reportedTotal : computedTotal;
  return {
    input_tokens: input,
    output_tokens: output,
    total_tokens: total,
    ...(cacheRead !== undefined ? { cache_read_tokens: cacheRead } : {}),
    ...(cacheWrite !== undefined ? { cache_write_tokens: cacheWrite } : {}),
    ...(reasoning !== undefined ? { reasoning_tokens: reasoning } : {}),
  };
}

function claudeUsage(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const usage = raw as Record<string, unknown>;
  return usagePayload({
    input: usage['input_tokens'],
    output: usage['output_tokens'],
    cacheRead: usage['cache_read_input_tokens'],
    cacheWrite: usage['cache_creation_input_tokens'],
  });
}

function codexUsage(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const usage = raw as Record<string, unknown>;
  const totalInput = tokenCount(usage['input_tokens']);
  const cacheRead = tokenCount(usage['cached_input_tokens']);
  if (totalInput === undefined) return null;
  return usagePayload({
    input: Math.max(0, totalInput - (cacheRead ?? 0)),
    output: usage['output_tokens'],
    cacheRead,
    reasoning: usage['reasoning_output_tokens'],
    total: totalInput + (tokenCount(usage['output_tokens']) ?? 0),
  });
}

function dshUsage(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const usage = raw as Record<string, unknown>;
  return usagePayload({
    input: usage['inputTokens'],
    output: usage['outputTokens'],
    cacheRead: usage['cacheReadTokens'],
    cacheWrite: usage['cacheWriteTokens'],
    reasoning: usage['reasoningTokens'],
    total: usage['totalTokens'],
  });
}

function piUsage(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const usage = raw as Record<string, unknown>;
  return usagePayload({
    input: usage['input'],
    output: usage['output'],
    cacheRead: usage['cacheRead'],
    cacheWrite: usage['cacheWrite'],
    reasoning: usage['reasoning'],
    total: usage['totalTokens'],
  });
}

function claudeToolResultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content))
    return content === null || content === undefined ? '' : JSON.stringify(content);
  const parts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    const record = block as Record<string, unknown>;
    if (record['type'] === 'text' && typeof record['text'] === 'string') {
      parts.push(record['text']);
    } else {
      parts.push(JSON.stringify(record));
    }
  }
  return parts.join('\n');
}

function parseClaudeLine(line: string): ParsedAgentLine | null {
  const event = parseJsonLine(line);
  if (!event) return null;
  const type = event['type'];
  const agentSessionId = typeof event['session_id'] === 'string' ? event['session_id'] : undefined;
  const events: ParsedAgentEvent[] = [];
  if (type === 'system') {
    return { events, ...(agentSessionId ? { agentSessionId } : {}) };
  }
  if (type === 'assistant' || type === 'user') {
    const message = event['message'];
    const content =
      message &&
      typeof message === 'object' &&
      Array.isArray((message as { content?: unknown }).content)
        ? (message as { content: unknown[] }).content
        : [];
    for (const block of content) {
      if (!block || typeof block !== 'object') continue;
      const record = block as Record<string, unknown>;
      const blockType = record['type'];
      if (blockType === 'text' && typeof record['text'] === 'string') {
        events.push({ kind: 'text', payload: { text: record['text'] } });
      } else if (blockType === 'thinking' && typeof record['thinking'] === 'string') {
        events.push({ kind: 'thinking', payload: { text: record['thinking'] } });
      } else if (blockType === 'tool_use') {
        events.push({
          kind: 'tool_call',
          payload: {
            ...(typeof record['id'] === 'string' && record['id'] ? { call_id: record['id'] } : {}),
            name: typeof record['name'] === 'string' ? record['name'] : 'tool',
            input: record['input'] ?? {},
          },
        });
      } else if (blockType === 'tool_result') {
        const isError = record['is_error'] === true;
        events.push({
          kind: 'tool_result',
          payload: {
            call_id: typeof record['tool_use_id'] === 'string' ? record['tool_use_id'] : null,
            status: isError ? 'error' : 'completed',
            content: claudeToolResultText(record['content']),
          },
        });
      }
    }
    return { events, ...(agentSessionId ? { agentSessionId } : {}) };
  }
  if (type === 'result') {
    const finalText = typeof event['result'] === 'string' ? event['result'] : undefined;
    const isError = event['is_error'] === true;
    const usage = claudeUsage(event['usage']);
    if (usage) {
      events.push({ kind: 'usage', payload: usage });
    }
    events.push({
      kind: 'result',
      payload: {
        text: finalText ?? null,
        subtype: event['subtype'] ?? null,
        ...(agentSessionId ? { agent_session_id: agentSessionId } : {}),
      },
    });
    return {
      events,
      ...(agentSessionId ? { agentSessionId } : {}),
      ...(finalText !== undefined ? { finalText } : {}),
      ...(isError ? { error: finalText ?? 'Claude Code reported an error.' } : {}),
    };
  }
  return null;
}

function parseCodexLine(line: string): ParsedAgentLine | null {
  const event = parseJsonLine(line);
  if (!event) return null;
  const type = event['type'];
  if (type === 'thread.started' || type === 'session.created') {
    const threadId = event['thread_id'] ?? event['session_id'];
    return typeof threadId === 'string' ? { events: [], agentSessionId: threadId } : { events: [] };
  }
  if (type === 'item.started' || type === 'item.updated') return null;
  if (type === 'item.completed') {
    const item = event['item'];
    if (!item || typeof item !== 'object') return null;
    const record = item as Record<string, unknown>;
    const itemType = record['type'];
    const callId =
      typeof record['id'] === 'string' && record['id'] ? { call_id: record['id'] } : {};
    if (itemType === 'agent_message' || itemType === 'assistant_message') {
      const text = typeof record['text'] === 'string' ? record['text'] : '';
      if (!text) return null;
      return {
        events: [{ kind: 'text', payload: { text } }],
        finalText: text,
      };
    }
    if (itemType === 'reasoning' || itemType === 'thinking') {
      const text = typeof record['text'] === 'string' ? record['text'] : '';
      return text ? { events: [{ kind: 'thinking', payload: { text } }] } : null;
    }
    if (itemType === 'command_execution') {
      const exitCode = typeof record['exit_code'] === 'number' ? record['exit_code'] : null;
      const status = record['status'] === 'failed' ? 'error' : 'completed';
      const output =
        typeof record['aggregated_output'] === 'string' ? record['aggregated_output'] : '';
      return {
        events: [
          {
            kind: 'tool_call',
            payload: {
              ...callId,
              name: 'command',
              input: { command: record['command'] ?? '' },
            },
          },
          {
            kind: 'tool_result',
            payload: {
              ...callId,
              status,
              content: output,
              ...(exitCode !== null ? { exit_code: exitCode } : {}),
            },
          },
        ],
      };
    }
    if (itemType === 'mcp_tool_call') {
      const error = record['error'];
      const errorText =
        typeof error === 'string'
          ? error
          : error &&
              typeof error === 'object' &&
              typeof (error as Record<string, unknown>)['message'] === 'string'
            ? ((error as Record<string, unknown>)['message'] as string)
            : undefined;
      const rawResult = record['result'];
      const content =
        typeof rawResult === 'string'
          ? rawResult
          : rawResult !== undefined && rawResult !== null
            ? JSON.stringify(rawResult)
            : (errorText ?? '');
      const isError = record['status'] === 'failed' || errorText !== undefined;
      return {
        events: [
          {
            kind: 'tool_call',
            payload: {
              ...callId,
              name: typeof record['tool'] === 'string' ? record['tool'] : 'mcp_tool',
              input: record['arguments'] ?? {},
            },
          },
          {
            kind: 'tool_result',
            payload: {
              ...callId,
              status: isError ? 'error' : 'completed',
              content,
            },
          },
        ],
      };
    }
    if (itemType === 'file_change') {
      const changes = Array.isArray(record['changes']) ? record['changes'] : [];
      const paths = changes
        .map((change) =>
          change && typeof change === 'object'
            ? (change as Record<string, unknown>)['path']
            : undefined,
        )
        .filter((value): value is string => typeof value === 'string' && value.length > 0);
      return {
        events: [
          {
            kind: 'tool_call',
            payload: { ...callId, name: 'file_change', input: { changes } },
          },
          {
            kind: 'tool_result',
            payload: {
              ...callId,
              status: record['status'] === 'failed' ? 'error' : 'completed',
              content: paths.join('\n'),
            },
          },
        ],
      };
    }
    return null;
  }
  if (type === 'turn.completed') {
    const usage = codexUsage(event['usage']);
    return { events: usage ? [{ kind: 'usage', payload: usage }] : [] };
  }
  if (type === 'error' || type === 'turn.failed') {
    const message =
      typeof event['message'] === 'string'
        ? event['message']
        : typeof event['error'] === 'string'
          ? event['error']
          : 'Codex reported an error.';
    return { events: [{ kind: 'error', payload: { message } }], error: message };
  }
  return null;
}

/** Parses `dsh --profile headless --json` records: session, status, text, tool, and final events. */
function parseDshLine(line: string): ParsedAgentLine | null {
  const event = parseJsonLine(line);
  if (!event) return null;
  const type = event['type'];
  if (type === 'session') {
    const agentSessionId = typeof event['sessionId'] === 'string' ? event['sessionId'] : undefined;
    return agentSessionId ? { events: [], agentSessionId } : { events: [] };
  }
  if (type === 'text') {
    const text = typeof event['text'] === 'string' ? event['text'] : undefined;
    return text !== undefined
      ? { events: [{ kind: 'text', payload: { text } }], finalText: text }
      : null;
  }
  if (type === 'tool_call') {
    return {
      events: [
        {
          kind: 'tool_call',
          payload: {
            ...(typeof event['callId'] === 'string' && event['callId']
              ? { call_id: event['callId'] }
              : {}),
            name: typeof event['tool'] === 'string' ? event['tool'] : 'tool',
            input: event['input'] ?? {},
          },
        },
      ],
    };
  }
  if (type === 'tool_result') {
    const rawResult = event['result'];
    const content =
      typeof rawResult === 'string'
        ? rawResult
        : rawResult === undefined || rawResult === null
          ? ''
          : JSON.stringify(rawResult);
    const error = event['error'];
    return {
      events: [
        {
          kind: 'tool_result',
          payload: {
            call_id: typeof event['callId'] === 'string' ? event['callId'] : null,
            status: event['status'] === 'error' ? 'error' : (event['status'] ?? 'completed'),
            content,
            ...(error !== undefined && error !== null ? { error } : {}),
          },
        },
      ],
    };
  }
  if (type === 'status') {
    if (event['phase'] !== 'step_end') return null;
    const usage = dshUsage(event['usage']);
    return usage ? { events: [{ kind: 'usage', payload: usage }] } : null;
  }
  if (type === 'final') {
    const agentSessionId = typeof event['sessionId'] === 'string' ? event['sessionId'] : undefined;
    const text = typeof event['text'] === 'string' && event['text'] ? event['text'] : undefined;
    const reason = event['reason'];
    const reasonRecord =
      reason && typeof reason === 'object' && !Array.isArray(reason)
        ? (reason as Record<string, unknown>)
        : null;
    const reasonKind = typeof reasonRecord?.['kind'] === 'string' ? reasonRecord['kind'] : null;
    const failure = reasonKind === 'error' ? reasonRecord?.['error'] : undefined;
    let error: string | undefined;
    if (reasonKind === 'error') {
      error =
        failure &&
        typeof failure === 'object' &&
        typeof (failure as Record<string, unknown>)['message'] === 'string'
          ? ((failure as Record<string, unknown>)['message'] as string)
          : failure
            ? 'DeepSeek Harness reported an error.'
            : undefined;
    } else if (reasonKind !== null && reasonKind !== 'completed') {
      error =
        reasonKind === 'max-tokens'
          ? 'The agent reached the output token limit.'
          : reasonKind === 'aborted'
            ? 'The agent run was aborted.'
            : reasonKind === 'blocked'
              ? 'The agent run was blocked.'
              : reasonKind === 'interrupted'
                ? 'The agent run was interrupted.'
                : `DeepSeek Harness ended the turn: ${reasonKind}.`;
    }
    const events: ParsedAgentEvent[] = [];
    if (error) events.push({ kind: 'error', payload: { message: error } });
    events.push({
      kind: 'result',
      payload: {
        text: text ?? null,
        ...(agentSessionId ? { agent_session_id: agentSessionId } : {}),
      },
    });
    return {
      events,
      ...(agentSessionId ? { agentSessionId } : {}),
      ...(text ? { finalText: text } : {}),
      ...(error ? { error } : {}),
    };
  }
  if (type === 'error') {
    const message =
      typeof event['message'] === 'string'
        ? event['message']
        : 'DeepSeek Harness reported an error.';
    return { events: [{ kind: 'error', payload: { message } }], error: message };
  }
  return null;
}

/** Parses `pi --mode json` records: session header, message_end, and retry/error events. */
function parsePiLine(line: string): ParsedAgentLine | null {
  const event = parseJsonLine(line);
  if (!event) return null;
  const type = event['type'];
  if (type === 'session') {
    const id = typeof event['id'] === 'string' ? event['id'] : undefined;
    return id ? { events: [], agentSessionId: id } : { events: [] };
  }
  if (type === 'message_end') {
    return parsePiMessage(event['message']);
  }
  if (type === 'auto_retry_end') {
    if (event['success'] !== false) return null;
    const message =
      typeof event['finalError'] === 'string' ? event['finalError'] : 'Pi retries failed.';
    return { events: [{ kind: 'error', payload: { message } }], error: message };
  }
  if (type === 'error') {
    const message =
      typeof event['message'] === 'string' ? event['message'] : 'Pi reported an error.';
    return { events: [{ kind: 'error', payload: { message } }], error: message };
  }
  return null;
}

function parsePiMessage(value: unknown): ParsedAgentLine | null {
  if (!value || typeof value !== 'object') return null;
  const message = value as Record<string, unknown>;
  const role = message['role'];
  if (role === 'toolResult') {
    const isError = message['isError'] === true;
    return {
      events: [
        {
          kind: 'tool_result',
          payload: {
            call_id: typeof message['toolCallId'] === 'string' ? message['toolCallId'] : null,
            ...(typeof message['toolName'] === 'string' ? { name: message['toolName'] } : {}),
            status: isError ? 'error' : 'completed',
            content: piTextContent(message['content']) ?? '',
          },
        },
      ],
    };
  }
  if (role !== 'assistant') return null;
  const content = Array.isArray(message['content']) ? message['content'] : [];
  const events: ParsedAgentEvent[] = [];
  let finalText: string | undefined;
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    const item = block as Record<string, unknown>;
    if (item['type'] === 'text' && typeof item['text'] === 'string') {
      events.push({ kind: 'text', payload: { text: item['text'] } });
      finalText = item['text'];
    } else if (item['type'] === 'thinking' && typeof item['thinking'] === 'string') {
      events.push({ kind: 'thinking', payload: { text: item['thinking'] } });
    } else if (item['type'] === 'toolCall') {
      events.push({
        kind: 'tool_call',
        payload: {
          ...(typeof item['id'] === 'string' && item['id'] ? { call_id: item['id'] } : {}),
          name: typeof item['name'] === 'string' ? item['name'] : 'tool',
          input: item['arguments'] ?? {},
        },
      });
    }
  }
  const usage = piUsage(message['usage']);
  if (usage) {
    events.push({ kind: 'usage', payload: usage });
  }
  const errorMessage =
    message['stopReason'] === 'error' && typeof message['errorMessage'] === 'string'
      ? message['errorMessage']
      : undefined;
  if (errorMessage) events.push({ kind: 'error', payload: { message: errorMessage } });
  if (events.length === 0) return null;
  return {
    events,
    ...(finalText !== undefined ? { finalText } : {}),
    ...(errorMessage !== undefined ? { error: errorMessage } : {}),
  };
}

function piTextContent(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return null;
  const parts: string[] = [];
  for (const block of value) {
    if (!block || typeof block !== 'object') continue;
    const item = block as Record<string, unknown>;
    if (item['type'] === 'text' && typeof item['text'] === 'string') parts.push(item['text']);
  }
  return parts.length > 0 ? parts.join('\n') : null;
}
