import { classifyGuardEvaluation, handleGuardFailure } from './enforcement.js';
import { ProvonError } from './errors.js';
import { parseEvaluation } from './evaluation.js';
import { prepareGuardEnvelope, prepareGuardRequest } from './guard-request.js';
import type { HttpTransport } from './http.js';
import type {
  AskPolicy,
  FailureHandling,
  GuardEvaluation,
  GuardOptions,
  GuardRequest,
  GuardSessionStore,
  GuardVerdict,
  JsonObject,
} from './types.js';

const CURSOR_REJECTION_CODE = 'INVALID_GUARD_REQUEST';

export interface GuardRuntimeConfig {
  http: HttpTransport;
  failureHandling: FailureHandling;
  recordDecision: boolean;
  sessionStore: GuardSessionStore;
}

export interface ResolvedGuardOptions {
  onAsk: AskPolicy;
  onFailure: FailureHandling;
}

export interface EvaluationAttempt {
  evaluation: GuardEvaluation;
  cursorCleared: boolean;
}

const runtimes = new WeakMap<object, GuardRuntime>();

export function registerGuardRuntime(client: object, runtime: GuardRuntime): void {
  runtimes.set(client, runtime);
}

export function guardRuntimeFor(client: object): GuardRuntime {
  const runtime = runtimes.get(client);
  if (!runtime) {
    throw new ProvonError('GuardSession requires a Provon client.', {
      code: 'invalid_configuration',
    });
  }
  return runtime;
}

export function resolveGuardOptions(
  options: GuardOptions,
  defaultHandling: FailureHandling,
): ResolvedGuardOptions {
  const onAsk = options.onAsk ?? 'deny';
  if (onAsk !== 'deny' && onAsk !== 'return') {
    throw new ProvonError("onAsk must be 'deny' or 'return'.", { code: 'invalid_request' });
  }
  const onFailure = options.onFailure ?? defaultHandling;
  if (onFailure !== 'throw' && onFailure !== 'open' && onFailure !== 'closed') {
    throw new ProvonError("onFailure must be 'throw', 'open' or 'closed'.", {
      code: 'invalid_request',
    });
  }
  if (
    options.timeoutMs !== undefined &&
    (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0)
  ) {
    throw new ProvonError('timeoutMs must be a positive finite number.', {
      code: 'invalid_request',
    });
  }
  if (
    options.projectId !== undefined &&
    (typeof options.projectId !== 'string' || options.projectId.length === 0)
  ) {
    throw new ProvonError('projectId must be a non-empty string.', {
      code: 'invalid_request',
    });
  }
  return { onAsk, onFailure };
}

function isCursorRejection(error: unknown): boolean {
  return (
    error instanceof ProvonError &&
    error.status === 400 &&
    error.code === CURSOR_REJECTION_CODE &&
    error.field === 'cursor'
  );
}

function guardPath(projectId: string | undefined): string {
  if (projectId !== undefined && projectId.length > 0) {
    return `/v1/projects/${encodeURIComponent(projectId)}/guard`;
  }
  return '/v1/guard';
}

/** 单个 client 的 guard 运行时：共享默认策略、默认 session store 与会话队列。 */
export class GuardRuntime {
  readonly failureHandling: FailureHandling;
  readonly recordDecision: boolean;
  readonly sessionStore: GuardSessionStore;
  private readonly http: HttpTransport;
  private readonly queues = new Map<string, Promise<void>>();

  constructor(config: GuardRuntimeConfig) {
    this.http = config.http;
    this.failureHandling = config.failureHandling;
    this.recordDecision = config.recordDecision;
    this.sessionStore = config.sessionStore;
  }

  resolveOptions(options: GuardOptions): ResolvedGuardOptions {
    return resolveGuardOptions(options, this.failureHandling);
  }

  async decide(request: GuardRequest, options: GuardOptions = {}): Promise<GuardVerdict> {
    const resolved = this.resolveOptions(options);
    try {
      const prepared = prepareGuardRequest(request);
      const { evaluation } = await this.evaluateBody(prepared.body, options);
      return await classifyGuardEvaluation(evaluation, prepared.toolCall, resolved);
    } catch (error) {
      return handleGuardFailure(error, resolved.onFailure);
    }
  }

  async decideEnvelope(envelope: JsonObject, options: GuardOptions = {}): Promise<GuardVerdict> {
    const resolved = this.resolveOptions(options);
    try {
      const prepared = prepareGuardEnvelope(envelope);
      const { evaluation } = await this.evaluateBody(prepared.body, options);
      return await classifyGuardEvaluation(evaluation, prepared.toolCall, resolved);
    } catch (error) {
      return handleGuardFailure(error, resolved.onFailure);
    }
  }

  /**
   * 发送一份已规范化的 guard 请求体；遇到游标拒绝时去掉 cursor 重试一次。
   * 返回评估结果以及是否发生了游标清理（供会话状态使用）。
   */
  async evaluateBody(body: JsonObject, options: GuardOptions): Promise<EvaluationAttempt> {
    const path = guardPath(options.projectId);
    const recordDecision = options.recordDecision ?? this.recordDecision;
    const trace = { traceId: options.traceId, parentSpanId: options.parentSpanId };
    try {
      const response = await this.http.requestJson({
        method: 'POST',
        path,
        json: body,
        options,
        trace,
        recordDecision,
      });
      return { evaluation: parseEvaluation(response), cursorCleared: false };
    } catch (error) {
      if (body.cursor !== undefined && body.cursor !== null && isCursorRejection(error)) {
        const retried: JsonObject = { ...body };
        delete retried.cursor;
        const response = await this.http.requestJson({
          method: 'POST',
          path,
          json: retried,
          options,
          trace,
          recordDecision,
        });
        return { evaluation: parseEvaluation(response), cursorCleared: true };
      }
      throw error;
    }
  }

  handleFailure(error: unknown, onFailure: FailureHandling): GuardVerdict {
    return handleGuardFailure(error, onFailure);
  }

  enqueue<T>(conversationId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(conversationId) ?? Promise.resolve();
    const run = previous.then(task, task);
    const settled = run.then(
      () => undefined,
      () => undefined,
    );
    this.queues.set(conversationId, settled);
    void settled.then(() => {
      if (this.queues.get(conversationId) === settled) this.queues.delete(conversationId);
    });
    return run;
  }
}
