import { encodeOtlpTraceExport } from '@provon/observability/otlp/encode';
import { actionHash } from '@provon/guardrails/agent-tool-evidence';
import type {
  PendingToolAction,
  PendingToolCallKind,
  PendingToolNetworkTarget,
} from '@provon/guardrails/types';
import type { OTelSpan } from '@provon/telemetry-schema';
import type { ReviewTranscriptEntry } from './conversation-window.js';
import { asRecord, stringField } from './content.js';
import { evaluationEndpoint, projectsEndpoint } from './endpoints.js';

export type GuardAction = 'allow' | 'deny' | 'ask';

export interface GuardAssessment {
  outcome: GuardAction;
  riskLevel: string;
  userAuthorization: string;
  pDeny: number;
}

export interface GuardEvaluation {
  decision: GuardAction;
  status: string;
  mode: 'off' | 'audit' | 'enforce';
  matched: boolean;
  wouldBlock: boolean;
  wouldAsk: boolean;
  assessment: GuardAssessment | null;
  rule: { pluginId: string; action: string; category?: string } | null;
  reason: string | null;
  /** Opaque server watermark to echo on the next delta; null when absent. */
  cursor: string | null;
}

export interface GuardRequest {
  toolName: string;
  arguments: unknown;
  /** Stable conversation identity; identical to the OTLP gen_ai.conversation.id. */
  conversationId: string;
  /** Last cursor from the server for this conversation. */
  cursor?: string | null;
  /** New entries since the last acknowledged send. */
  delta?: readonly ReviewTranscriptEntry[];
  retainedUserInstructions?: readonly string[];
  isCompacted?: boolean;
  cwd?: string;
  /**
   * The turn trace the guard decision belongs to. Sending it lets the server
   * attach its model-review spans to that trace instead of creating a trace.
   */
  trace?: { traceId: string; parentSpanId: string };
  /** Caller cancellation; aborts the decision with the tool call. */
  signal?: AbortSignal;
}

export interface ProjectProbe {
  projectId?: string;
  projectSlug?: string;
  projectName?: string;
}

export class ProvonHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ProvonHttpError';
  }
}

export interface ProvonClientOptions {
  apiOrigin: string;
  otelOrigin: string;
  apiKey: string;
  projectId?: string;
  guardTimeoutMs: number;
}

/** Thin HTTP client for the three Provon boundaries this plugin uses. */
export class ProvonClient {
  private projectId?: string;

  constructor(private readonly options: ProvonClientOptions) {
    this.projectId = options.projectId;
  }

  updateProjectId(projectId: string | undefined): void {
    if (projectId) this.projectId = projectId;
  }

  /** Validate the key and discover its project. */
  async probe(): Promise<ProjectProbe> {
    const response = await fetch(projectsEndpoint(this.options.apiOrigin), {
      method: 'GET',
      headers: this.headers(),
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) {
      throw new ProvonHttpError(response.status, `Provon returned HTTP ${response.status}.`);
    }
    const body = (await response.json()) as unknown;
    const projects = Array.isArray(body) ? body : [];
    const first = asRecord(projects[0]);
    return {
      projectId: stringField(first, 'id'),
      projectSlug: stringField(first, 'slug'),
      projectName: stringField(first, 'name'),
    };
  }

  async evaluate(input: GuardRequest): Promise<GuardEvaluation> {
    const pending = pendingToolCall(input);
    const response = await fetch(evaluationEndpoint(this.options.apiOrigin), {
      method: 'POST',
      headers: {
        ...this.headers(),
        'content-type': 'application/json',
        ...(input.trace
          ? {
              'x-otel-trace-id': input.trace.traceId,
              'x-otel-parent-span-id': input.trace.parentSpanId,
            }
          : {}),
      },
      body: JSON.stringify({
        stage: 'tool_call_pre',
        source: 'dsh',
        conversationId: input.conversationId,
        ...(input.cursor ? { cursor: input.cursor } : {}),
        delta: input.delta ?? [],
        ...(input.retainedUserInstructions
          ? { retainedUserInstructions: input.retainedUserInstructions }
          : {}),
        ...(input.isCompacted === true ? { isCompacted: true } : {}),
        toolCall: pending,
        ...(input.cwd ? { workspace: { cwd: input.cwd } } : {}),
      }),
      signal: input.signal
        ? AbortSignal.any([input.signal, AbortSignal.timeout(this.options.guardTimeoutMs)])
        : AbortSignal.timeout(this.options.guardTimeoutMs),
    });

    if (!response.ok) {
      throw new ProvonHttpError(response.status, `Provon guard returned HTTP ${response.status}.`);
    }

    const body = asRecord((await response.json()) as unknown);
    const cursor = stringField(body, 'cursor') ?? null;
    // The action hash is the server's echo of what it reviewed. A mismatch
    // means the decision was not made for this action, so it must not run.
    if (body?.actionHash !== (await actionHash(actionForHash(pending, input.toolName)))) {
      return {
        decision: 'deny',
        status: 'failed',
        mode:
          body?.mode === 'enforce' || body?.mode === 'audit' || body?.mode === 'off'
            ? body.mode
            : 'off',
        matched: false,
        wouldBlock: true,
        wouldAsk: false,
        assessment: null,
        rule: null,
        reason: 'Provon guard returned a decision for a different action.',
        cursor,
      };
    }
    const status = stringField(body, 'status') ?? 'completed';
    const rule = asRecord(body?.rule);
    const assessment = asRecord(body?.assessment);
    return {
      decision: guardAction(body?.decision),
      status,
      mode:
        body?.mode === 'enforce' || body?.mode === 'audit' || body?.mode === 'off'
          ? body.mode
          : 'off',
      matched: body?.matched === true,
      wouldBlock: body?.wouldBlock === true,
      wouldAsk: body?.wouldAsk === true,
      assessment: assessment
        ? {
            outcome: guardAction(assessment.outcome),
            riskLevel: stringField(assessment, 'riskLevel') ?? 'unknown',
            userAuthorization: stringField(assessment, 'userAuthorization') ?? 'unknown',
            pDeny: typeof assessment.pDeny === 'number' ? assessment.pDeny : 0,
          }
        : null,
      rule: rule
        ? {
            pluginId: stringField(rule, 'pluginId') ?? 'unknown',
            action: stringField(rule, 'action') ?? 'unknown',
            ...(stringField(rule, 'category')
              ? { category: stringField(rule, 'category') as string }
              : {}),
          }
        : null,
      reason: stringField(body, 'reason') ?? null,
      cursor,
    };
  }

  async exportSpans(spans: readonly OTelSpan[]): Promise<void> {
    if (spans.length === 0) return;
    const payload = encodeOtlpTraceExport(spans);
    const response = await fetch(`${this.options.otelOrigin}/traces`, {
      method: 'POST',
      headers: { ...this.headers(), 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      throw new ProvonHttpError(
        response.status,
        `Provon OTLP ingest returned HTTP ${response.status}.`,
      );
    }
  }

  private headers(): Record<string, string> {
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.options.apiKey}`,
    };
    if (this.projectId) headers['x-provon-project-id'] = this.projectId;
    return headers;
  }
}

export function isAuthorizationError(error: unknown): boolean {
  return error instanceof ProvonHttpError && (error.status === 401 || error.status === 403);
}

const SHELL_TOOLS = new Set([
  'bash',
  'shell',
  'shell_command',
  'exec',
  'exec_command',
  'run_terminal_cmd',
  'terminal',
]);

const FILE_WRITE_TOOLS = new Set(['write', 'edit', 'multiedit', 'apply_patch', 'write_file']);

const NETWORK_TOOLS = new Set(['webfetch', 'web_fetch', 'websearch', 'web_search', 'fetch']);

/**
 * Wire form of the pending action. A tool that declares `mcp` or `network` must
 * carry the matching target object, so a target that cannot be derived falls
 * back to a generic native tool instead of a request the server rejects.
 */
function pendingToolCall(input: GuardRequest): Record<string, unknown> {
  const mcp = mcpTarget(input.toolName);
  const network = networkTarget(input.arguments);
  const declared = pendingKind(input.toolName);
  const kind: PendingToolCallKind =
    (declared === 'mcp' && !mcp) || (declared === 'network' && !network) ? 'native_tool' : declared;
  return {
    kind,
    name: input.toolName,
    arguments: input.arguments ?? {},
    ...(input.cwd ? { cwd: input.cwd } : {}),
    ...(kind === 'mcp' && mcp ? { mcp } : {}),
    ...(kind === 'network' && network ? { network } : {}),
    argumentsTruncated: false,
  };
}

/** The exact action the request asked the server to review, rebuilt for hashing. */
function actionForHash(pending: Record<string, unknown>, toolName: string): PendingToolAction {
  return {
    kind: pending.kind as PendingToolCallKind,
    name: toolName,
    arguments: pending.arguments,
    argumentsTruncated: false,
  };
}

/** Host tool name to the action class the review protocol understands. */
function pendingKind(toolName: string): PendingToolCallKind {
  if (toolName.startsWith('mcp__')) return 'mcp';
  const name = toolName.toLowerCase();
  if (SHELL_TOOLS.has(name)) return 'shell';
  if (FILE_WRITE_TOOLS.has(name)) return 'file_write';
  if (NETWORK_TOOLS.has(name)) return 'network';
  return 'native_tool';
}

/** Claude-style MCP names: `mcp__<server>__<tool>`. */
function mcpTarget(toolName: string): Record<string, string> | null {
  const parts = toolName.split('__');
  if (parts.length < 3 || parts[0] !== 'mcp') return null;
  const server = parts[1];
  const tool = parts.slice(2).join('__');
  return server ? { server, ...(tool ? { tool } : {}) } : null;
}

function networkTarget(arguments_: unknown): PendingToolNetworkTarget | null {
  const record = asRecord(arguments_);
  const raw = record?.url ?? record?.host;
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const url = new URL(raw.includes('://') ? raw : `https://${raw}`);
    return {
      host: url.host,
      protocol: url.protocol.replace(':', ''),
      ...(url.port ? { port: Number(url.port) } : {}),
    };
  } catch {
    return { host: raw.trim().slice(0, 1024) };
  }
}

function guardAction(value: unknown): GuardAction {
  return value === 'deny' || value === 'ask' ? value : 'allow';
}
