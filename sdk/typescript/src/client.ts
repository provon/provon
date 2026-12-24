import { ProvonError } from './errors.js';
import { GuardApiImpl } from './guard-api.js';
import { GuardRuntime, registerGuardRuntime } from './guard-runtime.js';
import { HttpTransport } from './http.js';
import { MemoriesApiImpl } from './memories.js';
import { MemoryGuardSessionStore } from './session.js';
import { TracesApiImpl } from './traces.js';
import type { FailureHandling, GuardApi, MemoriesApi, ProvonOptions, TracesApi } from './types.js';

const DEFAULT_BASE_URL = 'https://api.provon.dev';
const DEFAULT_TIMEOUT_MS = 8_000;
const FAILURE_HANDLINGS: readonly FailureHandling[] = ['throw', 'open', 'closed'];

/**
 * Provon 公共 HTTP API 的根客户端。
 *
 * 按 HTTP 路由族暴露 `guard`、`memories`、`traces` 命名空间；每个命名空间
 * 在请求选项提供 `projectId` 时使用 /v1/projects/:projectId/... 路由。
 */
export class Provon {
  readonly guard: GuardApi;
  readonly memories: MemoriesApi;
  readonly traces: TracesApi;

  constructor(options: ProvonOptions) {
    if (!options || typeof options !== 'object') {
      throw new ProvonError('Provon requires options.', { code: 'invalid_configuration' });
    }
    if (typeof options.apiKey !== 'string' || options.apiKey.length === 0) {
      throw new ProvonError('Provon requires a non-empty apiKey.', {
        code: 'invalid_configuration',
      });
    }
    if (
      options.baseUrl !== undefined &&
      (typeof options.baseUrl !== 'string' || options.baseUrl.length === 0)
    ) {
      throw new ProvonError('baseUrl must be a non-empty string.', {
        code: 'invalid_configuration',
      });
    }
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new ProvonError('timeoutMs must be a positive finite number.', {
        code: 'invalid_configuration',
      });
    }
    const failureHandling = options.failureHandling ?? 'throw';
    if (!FAILURE_HANDLINGS.includes(failureHandling)) {
      throw new ProvonError("failureHandling must be 'throw', 'open' or 'closed'.", {
        code: 'invalid_configuration',
      });
    }
    if (
      options.sessionStore !== undefined &&
      (typeof options.sessionStore !== 'object' ||
        options.sessionStore === null ||
        typeof options.sessionStore.load !== 'function' ||
        typeof options.sessionStore.save !== 'function')
    ) {
      throw new ProvonError('sessionStore must implement load and save.', {
        code: 'invalid_configuration',
      });
    }

    const baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    if (baseUrl.length === 0) {
      throw new ProvonError('baseUrl must be a non-empty string.', {
        code: 'invalid_configuration',
      });
    }
    const fetchImpl =
      options.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
    const http = new HttpTransport({
      apiKey: options.apiKey,
      baseUrl,
      timeoutMs,
      fetch: fetchImpl,
      headers: { ...(options.headers ?? {}) },
    });
    const runtime = new GuardRuntime({
      http,
      failureHandling,
      recordDecision: options.recordDecision ?? true,
      sessionStore: options.sessionStore ?? new MemoryGuardSessionStore(),
    });
    registerGuardRuntime(this, runtime);
    this.guard = new GuardApiImpl(runtime, this);
    this.memories = new MemoriesApiImpl(http);
    this.traces = new TracesApiImpl(http);
  }
}
