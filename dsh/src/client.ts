import { encodeOtlpTraceExport } from '@provon/observability/otlp/encode';
import { actionHash } from '@provon/guardrails/agent-tool-evidence';
import { pendingToolCall as buildPendingToolCall } from '@provon/guardrails/tool-action';
import type { PendingToolAction } from '@provon/guardrails/types';
import type { OTelSpan } from '@provon/telemetry-schema';
import type { ReviewTranscriptEntry } from './conversation-window.js';
import { asRecord, stringField } from './content.js';
import { guardEndpoint, projectsEndpoint } from './endpoints.js';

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
    const response = await fetch(guardEndpoint(this.options.apiOrigin), {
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
    // A decision the client cannot recognize is a protocol/integrity failure,
    // not an allow: let the guard map it through the configured fail mode.
    const decision = parseGuardAction(body?.decision);
    if (!decision) {
      throw new Error(`Provon returned an unrecognized guard decision: ${String(body?.decision)}`);
    }
    return {
      decision,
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

  /**
   * Fetch the bounded, already-framed project-memory context block for the
   * current prompt. Returns null when unconfigured, unauthorized, or unreachable;
   * memory injection is best-effort and must never block the agent.
   */
  async fetchMemoryContext(query: string, timeoutMs = 4_000): Promise<string | null> {
    if (!this.projectId) return null;
    const params = new URLSearchParams({ limit: '8' });
    const trimmed = query.trim();
    if (trimmed) params.set('q', trimmed.slice(0, 200));
    const url = `${this.options.apiOrigin}/v1/projects/${encodeURIComponent(
      this.projectId,
    )}/memories/context?${params.toString()}`;
    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: this.headers(),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) return null;
      const body = asRecord(await response.json());
      const context = body?.context;
      return typeof context === 'string' && context.trim() ? context : null;
    } catch {
      return null;
    }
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

export function isPayloadTooLargeError(error: unknown): boolean {
  return error instanceof ProvonHttpError && error.status === 413;
}

/**
 * Wire form of the pending action. Classification and target extraction are
 * shared with the CLI so both hosts hash and review the same action identically.
 */
function pendingToolCall(input: GuardRequest): Record<string, unknown> {
  return buildPendingToolCall({
    toolName: input.toolName,
    arguments: input.arguments,
    ...(input.cwd ? { cwd: input.cwd } : {}),
  }) as unknown as Record<string, unknown>;
}

/** The exact action the request asked the server to review, rebuilt for hashing. */
function actionForHash(pending: Record<string, unknown>, toolName: string): PendingToolAction {
  return {
    kind: pending.kind as PendingToolAction['kind'],
    name: toolName,
    arguments: pending.arguments,
    argumentsTruncated: false,
  };
}

function guardAction(value: unknown): GuardAction {
  return parseGuardAction(value) ?? 'allow';
}

/** Strict parser: an unrecognized decision must not be treated as allow. */
function parseGuardAction(value: unknown): GuardAction | null {
  return value === 'deny' || value === 'ask' || value === 'allow' ? value : null;
}
