import { ProvonError } from './errors.js';
import { buildGuardrailEvaluationRequest } from './envelope.js';
import { classifyEvaluation, failureEnforcement, isCursorRejection } from './enforcement.js';
import type {
  CallOptions,
  EnforceOptions,
  EnforcementResult,
  EvaluateResult,
  EvaluateToolCallInput,
  FailMode,
  GuardrailEvaluationRequest,
  GuardrailEvaluationResponseBody,
  MemoryContextOptions,
  MemoryContextResult,
  ProvonOptions,
} from './types.js';

export const DEFAULT_BASE_URL = 'https://api.provon.dev';
export const DEFAULT_TIMEOUT_MS = 8_000;

const GUARD_PATH = '/v1/guard';
const RECORD_DECISION_HEADER = 'x-provon-record-decision';
const TRACE_ID_HEADER = 'x-otel-trace-id';
const PARENT_SPAN_ID_HEADER = 'x-otel-parent-span-id';
const MEMORY_CONTEXT_TIMEOUT_MS = 4_000;
const MAX_MEMORY_QUERY_CHARS = 200;

interface ErrorBodyInfo {
  code?: string;
  message?: string;
  field?: string;
}

/**
 * Official client for the Provon guardrail evaluation API.
 *
 * Works in Node 22+ and modern browsers because it only relies on the global
 * `fetch`, `AbortController` and Web Crypto. A custom `fetch` can be injected
 * for tests or alternative runtimes.
 */
export class Provon {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly headers: Record<string, string>;
  private readonly recordDecision: boolean;
  private readonly projectId: string | undefined;
  /** Transport failure policy used by the `enforce*` helpers. */
  readonly failMode: FailMode;

  constructor(options: ProvonOptions) {
    if (!options || typeof options.apiKey !== 'string' || options.apiKey.length === 0) {
      throw new ProvonError('Provon requires a non-empty apiKey.', {
        code: 'invalid_configuration',
      });
    }
    const failMode = options.failMode ?? 'open';
    if (failMode !== 'open' && failMode !== 'closed') {
      throw new ProvonError("failMode must be 'open' or 'closed'.", {
        code: 'invalid_configuration',
      });
    }
    this.apiKey = options.apiKey;
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl =
      options.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
    this.headers = { ...(options.headers ?? {}) };
    this.failMode = failMode;
    this.recordDecision = options.recordDecision ?? true;
    this.projectId = options.projectId;
  }

  /**
   * Evaluates the pending tool call described by the friendly camelCase input.
   * The returned decision is `allow`, `deny`, or `ask`.
   */
  evaluateToolCall(input: EvaluateToolCallInput, options?: CallOptions): Promise<EvaluateResult> {
    return this.evaluate(buildGuardrailEvaluationRequest(input), options);
  }

  /**
   * Sends a fully assembled camelCase envelope. Use this as an escape hatch
   * when a host adapter already builds the wire contract.
   */
  async evaluate(
    envelope: GuardrailEvaluationRequest,
    options: CallOptions = {},
  ): Promise<EvaluateResult> {
    const url = `${this.baseUrl}${GUARD_PATH}`;
    const controller = new AbortController();
    const timeoutMs = options.timeoutMs ?? this.timeoutMs;
    const abortError = new ProvonError('Provon guardrail evaluation was aborted.', {
      code: 'aborted',
      ...(options.signal?.reason !== undefined ? { cause: options.signal.reason } : {}),
    });
    if (options.signal?.aborted) throw abortError;
    const timeoutError = new ProvonError(
      `Provon guardrail evaluation timed out after ${timeoutMs}ms.`,
      { code: 'timeout' },
    );

    // The racing promise guarantees the call rejects on timeout/abort even when
    // an injected fetch ignores the abort signal. The controller still aborts
    // so spec-compliant fetch implementations cancel the underlying request.
    let rejectInterrupted!: (error: unknown) => void;
    const interrupted = new Promise<never>((_resolve, reject) => {
      rejectInterrupted = reject;
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      rejectInterrupted(timeoutError);
      controller.abort();
    }, timeoutMs);
    const onAbort = () => {
      rejectInterrupted(abortError);
      controller.abort(options.signal?.reason);
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });

    const headers = mergeHeaders(
      {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      this.headers,
      options.traceId ? { [TRACE_ID_HEADER]: options.traceId } : undefined,
      options.parentSpanId ? { [PARENT_SPAN_ID_HEADER]: options.parentSpanId } : undefined,
      options.headers,
    );
    if (
      (options.recordDecision ?? this.recordDecision) &&
      !hasHeader(headers, RECORD_DECISION_HEADER)
    ) {
      headers[RECORD_DECISION_HEADER] = '1';
    }

    let response: Response;
    let bodyText = '';
    try {
      response = await Promise.race([
        this.fetchImpl(url, {
          method: 'POST',
          headers,
          body: JSON.stringify(envelope),
          signal: controller.signal,
        }),
        interrupted,
      ]);
      bodyText = await Promise.race([response.text(), interrupted]);
    } catch (error) {
      if (error instanceof ProvonError && (error.code === 'timeout' || error.code === 'aborted')) {
        throw error;
      }
      if (timedOut || options.signal?.aborted) throw timedOut ? timeoutError : abortError;
      throw new ProvonError('Unable to reach the Provon guardrail API.', {
        code: 'network_error',
        cause: error,
      });
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
    }

    const body = parseJsonBody(bodyText);

    if (!response.ok) {
      const info = readErrorBody(body);
      throw new ProvonError(
        info.message ?? `Provon guardrail evaluation failed with HTTP ${response.status}.`,
        {
          code: info.code ?? `HTTP_${response.status}`,
          status: response.status,
          ...(info.field !== undefined ? { field: info.field } : {}),
        },
      );
    }

    if (!isRecord(body)) {
      throw new ProvonError('Provon returned an invalid or empty evaluation response.', {
        code: 'invalid_response',
        status: response.status,
      });
    }

    return projectEvaluationResponse(body as unknown as GuardrailEvaluationResponseBody);
  }

  /**
   * Evaluates a tool call and applies the fail mode, status semantics, action
   * hash verification and ask policy. Never throws for transport or API errors.
   */
  enforceToolCall(
    input: EvaluateToolCallInput,
    options?: EnforceOptions,
  ): Promise<EnforcementResult> {
    return this.enforce(buildGuardrailEvaluationRequest(input), options);
  }

  /** Raw-envelope equivalent of {@link enforceToolCall}. */
  async enforce(
    envelope: GuardrailEvaluationRequest,
    options: EnforceOptions = {},
  ): Promise<EnforcementResult> {
    const { onAsk, ...callOptions } = options;
    let request = envelope;
    try {
      let result: EvaluateResult;
      try {
        result = await this.evaluate(request, callOptions);
      } catch (error) {
        if (request.cursor !== undefined && isCursorRejection(error)) {
          const { cursor: _cursor, ...withoutCursor } = request;
          request = withoutCursor;
          result = await this.evaluate(request, callOptions);
        } else {
          throw error;
        }
      }
      return await classifyEvaluation(result, request.toolCall, {
        failMode: this.failMode,
        ...(onAsk !== undefined ? { onAsk } : {}),
      });
    } catch (error) {
      return failureEnforcement(error, this.failMode);
    }
  }

  /**
   * Fetches the bounded, pre-framed project memory context for session-start
   * (`baseline`) or per-prompt (`recall`) injection. Uses the key-derived
   * `/v1/memories/context` route by default; an explicit `projectId` selects
   * the project-qualified twin. Best-effort like agent hooks: returns null on
   * failure. Defaults to a 4000ms timeout.
   */
  async memoryContext(options: MemoryContextOptions = {}): Promise<MemoryContextResult | null> {
    const projectId = options.projectId ?? this.projectId;
    const layer = options.layer ?? 'recall';
    if (layer !== 'baseline' && layer !== 'recall') {
      throw new ProvonError("layer must be 'baseline' or 'recall'.", {
        code: 'invalid_configuration',
      });
    }
    const params = new URLSearchParams({ layer });
    const query = options.query?.trim().slice(0, MAX_MEMORY_QUERY_CHARS);
    if (query) params.set('q', query);
    const limit = options.limit ?? (layer === 'recall' ? 8 : undefined);
    if (limit !== undefined) params.set('limit', String(limit));
    const contextPath = projectId
      ? `/v1/projects/${encodeURIComponent(projectId)}/memories/context`
      : '/v1/memories/context';
    const url = `${this.baseUrl}${contextPath}?${params.toString()}`;
    const headers = mergeHeaders(
      { Authorization: `Bearer ${this.apiKey}`, Accept: 'application/json' },
      this.headers,
      options.headers,
    );
    const timeoutMs = options.timeoutMs ?? MEMORY_CONTEXT_TIMEOUT_MS;
    const controller = new AbortController();
    if (options.signal?.aborted) return null;
    let rejectInterrupted!: (error: unknown) => void;
    const interrupted = new Promise<never>((_resolve, reject) => {
      rejectInterrupted = reject;
    });
    const timer = setTimeout(() => {
      rejectInterrupted(
        new ProvonError(`Memory context timed out after ${timeoutMs}ms.`, { code: 'timeout' }),
      );
      controller.abort();
    }, timeoutMs);
    const onAbort = () => {
      rejectInterrupted(new ProvonError('Memory context was aborted.', { code: 'aborted' }));
      controller.abort(options.signal?.reason);
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const response = await Promise.race([
        this.fetchImpl(url, { method: 'GET', headers, signal: controller.signal }),
        interrupted,
      ]);
      if (!response.ok) return null;
      const raw: unknown = await Promise.race([response.json().catch(() => null), interrupted]);
      if (!isRecord(raw)) return null;
      const context = typeof raw.context === 'string' && raw.context.trim() ? raw.context : null;
      const memories = Array.isArray(raw.memories) ? raw.memories.filter(isRecord) : [];
      return { context, memories, raw };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
    }
  }
}

/** Projects the canonical response onto the SDK result shape. */
export function projectEvaluationResponse(wire: GuardrailEvaluationResponseBody): EvaluateResult {
  return {
    evaluationId: wire.evaluationId,
    status: wire.status,
    cursor: wire.cursor ?? null,
    decision: wire.decision,
    allowed: wire.status === 'completed' && wire.decision === 'allow',
    denied: wire.decision === 'deny',
    requiresConfirmation: wire.decision === 'ask',
    mode: wire.mode,
    callId: wire.callId,
    actionHash: wire.actionHash,
    matched: wire.matched,
    wouldBlock: wire.wouldBlock,
    wouldAsk: wire.wouldAsk,
    decisionSource: wire.decisionSource,
    assessment: wire.assessment
      ? {
          outcome: wire.assessment.outcome,
          riskLevel: wire.assessment.riskLevel,
          userAuthorization: wire.assessment.userAuthorization,
          pDeny: wire.assessment.pDeny,
          rationale: wire.assessment.rationale,
        }
      : null,
    rule: wire.rule
      ? {
          pluginId: wire.rule.pluginId,
          ...(wire.rule.policyId !== undefined ? { policyId: wire.rule.policyId } : {}),
          action: wire.rule.action,
          direction: wire.rule.direction,
          ...(wire.rule.category !== undefined ? { category: wire.rule.category } : {}),
          ...(wire.rule.metric !== undefined ? { metric: wire.rule.metric } : {}),
          ...(wire.rule.value !== undefined ? { value: wire.rule.value } : {}),
          ...(wire.rule.limit !== undefined ? { limit: wire.rule.limit } : {}),
          ...(wire.rule.reason !== undefined ? { reason: wire.rule.reason } : {}),
          ...(wire.rule.location !== undefined
            ? {
                location: {
                  path: wire.rule.location.path,
                  ...(wire.rule.location.start !== undefined
                    ? { start: wire.rule.location.start }
                    : {}),
                  ...(wire.rule.location.end !== undefined ? { end: wire.rule.location.end } : {}),
                },
              }
            : {}),
        }
      : null,
    reason: wire.reason,
    failure: wire.failure
      ? {
          kind: wire.failure.kind,
          retryable: wire.failure.retryable,
          message: wire.failure.message,
        }
      : null,
    durationMs: wire.durationMs,
    ...(wire.notEvaluatedReason !== undefined
      ? { notEvaluatedReason: wire.notEvaluatedReason }
      : {}),
    raw: wire,
  };
}

function hasHeader(headers: Record<string, string>, name: string): boolean {
  const lower = name.toLowerCase();
  return Object.keys(headers).some((key) => key.toLowerCase() === lower);
}

/** Merges header sources with case-insensitive replacement so later values win. */
function mergeHeaders(
  ...sources: Array<Record<string, string> | undefined>
): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const source of sources) {
    for (const [name, value] of Object.entries(source ?? {})) {
      const lower = name.toLowerCase();
      for (const key of Object.keys(merged)) {
        if (key.toLowerCase() === lower) delete merged[key];
      }
      merged[name] = value;
    }
  }
  return merged;
}

function parseJsonBody(text: string): unknown {
  if (text.trim().length === 0) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/**
 * Tolerates the canonical `{ error: { code, message, details: { field } } }`
 * body as well as the flat `{ error: { code, message, field } }` and
 * `{ code, message }` variants.
 */
function readErrorBody(body: unknown): ErrorBodyInfo {
  if (!isRecord(body)) return {};

  const error = body.error;
  if (isRecord(error)) {
    const details = isRecord(error.details) ? error.details : undefined;
    return {
      ...(typeof error.code === 'string' ? { code: error.code } : {}),
      ...(typeof error.message === 'string' ? { message: error.message } : {}),
      ...(typeof error.field === 'string'
        ? { field: error.field }
        : typeof details?.field === 'string'
          ? { field: details.field }
          : {}),
    };
  }

  return {
    ...(typeof body.code === 'string' ? { code: body.code } : {}),
    ...(typeof body.message === 'string' ? { message: body.message } : {}),
    ...(typeof body.field === 'string' ? { field: body.field } : {}),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
