import { ProvonError } from './errors.js';
import { buildGuardrailEvaluationRequest } from './envelope.js';
import type {
  EvaluateResult,
  EvaluateToolCallInput,
  GuardrailEvaluationRequest,
  GuardrailEvaluationResponseBody,
  ProvonOptions,
} from './types.js';

export const DEFAULT_BASE_URL = 'https://api.provon.dev';
export const DEFAULT_TIMEOUT_MS = 8_000;

const EVALUATE_PATH = '/v1/eval';

interface ErrorBodyInfo {
  code?: string;
  message?: string;
  field?: string;
}

/**
 * Official client for the Provon guardrail evaluation API.
 *
 * Works in Node 18+ and modern browsers because it only relies on the global
 * `fetch` and `AbortController`. A custom `fetch` can be injected for tests or
 * alternative runtimes.
 */
export class Provon {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: ProvonOptions) {
    if (!options || typeof options.apiKey !== 'string' || options.apiKey.length === 0) {
      throw new ProvonError('Provon requires a non-empty apiKey.', {
        code: 'invalid_configuration',
      });
    }
    this.apiKey = options.apiKey;
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl =
      options.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  }

  /**
   * Evaluates the pending tool call described by the friendly camelCase input.
   * The returned decision is `allow`, `deny`, or `ask`.
   */
  evaluateToolCall(input: EvaluateToolCallInput): Promise<EvaluateResult> {
    return this.evaluate(buildGuardrailEvaluationRequest(input));
  }

  /**
   * Sends a fully assembled snake_case envelope. Use this as an escape hatch
   * when a host adapter already builds the wire contract.
   */
  async evaluate(envelope: GuardrailEvaluationRequest): Promise<EvaluateResult> {
    const url = `${this.baseUrl}${EVALUATE_PATH}`;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The racing promise guarantees the call rejects on timeout even when an
    // injected fetch ignores the abort signal. The controller still aborts so
    // spec-compliant fetch implementations cancel the underlying request.
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(
          new ProvonError(`Provon guardrail evaluation timed out after ${this.timeoutMs}ms.`, {
            code: 'timeout',
          }),
        );
      }, this.timeoutMs);
    });

    let response: Response;
    let bodyText = '';
    try {
      response = await Promise.race([
        this.fetchImpl(url, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify(envelope),
          signal: controller.signal,
        }),
        timeout,
      ]);
      bodyText = await Promise.race([response.text(), timeout]);
    } catch (error) {
      if (error instanceof ProvonError && error.code === 'timeout') throw error;
      throw new ProvonError('Unable to reach the Provon guardrail API.', {
        code: 'network_error',
        cause: error,
      });
    } finally {
      if (timer !== undefined) clearTimeout(timer);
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
}

/** Projects the canonical response onto the SDK result shape. */
export function projectEvaluationResponse(wire: GuardrailEvaluationResponseBody): EvaluateResult {
  return {
    evaluationId: wire.evaluationId,
    status: wire.status,
    cursor: wire.cursor ?? null,
    decision: wire.decision,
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
