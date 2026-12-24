import { ProvonError } from './errors.js';
import { isRecord, stringifyJson } from './json.js';
import type { JsonValue, RequestOptions } from './types.js';

const RECORD_DECISION_HEADER = 'x-provon-record-decision';
const TRACE_ID_HEADER = 'x-otel-trace-id';
const PARENT_SPAN_ID_HEADER = 'x-otel-parent-span-id';

export interface HttpTransportConfig {
  apiKey: string;
  baseUrl: string;
  timeoutMs: number;
  fetch: typeof fetch;
  headers: Record<string, string>;
}

export interface HttpRequestInput {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  path: string;
  query?: Record<
    string,
    string | number | boolean | readonly string[] | readonly number[] | undefined | null
  >;
  json?: JsonValue;
  bytes?: Uint8Array;
  contentType?: string;
  contentEncoding?: 'identity' | 'gzip' | 'deflate';
  headers?: Record<string, string>;
  options?: RequestOptions;
  defaultTimeoutMs?: number;
  trace?: { traceId?: string; parentSpanId?: string };
  recordDecision?: boolean;
}

interface ErrorBodyInfo {
  code?: string;
  message?: string;
  field?: string;
}

/** 内部 HTTP 传输层：统一超时、取消、header 合并与错误映射。 */
export class HttpTransport {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly staticHeaders: Record<string, string>;

  constructor(config: HttpTransportConfig) {
    this.apiKey = config.apiKey;
    this.baseUrl = config.baseUrl;
    this.timeoutMs = config.timeoutMs;
    this.fetchImpl = config.fetch;
    this.staticHeaders = { ...config.headers };
  }

  async requestJson(input: HttpRequestInput): Promise<unknown> {
    return this.request(input);
  }

  private async request(input: HttpRequestInput): Promise<unknown> {
    const requestedTimeout = input.options?.timeoutMs;
    if (
      requestedTimeout !== undefined &&
      (!Number.isFinite(requestedTimeout) || requestedTimeout <= 0)
    ) {
      throw new ProvonError('timeoutMs must be a positive finite number.', {
        code: 'invalid_request',
      });
    }
    if (
      input.bytes !== undefined &&
      (typeof input.contentType !== 'string' || input.contentType.length === 0)
    ) {
      throw new ProvonError('contentType is required for byte request bodies.', {
        code: 'invalid_request',
      });
    }

    const timeoutMs = requestedTimeout ?? input.defaultTimeoutMs ?? this.timeoutMs;
    const signal = input.options?.signal;

    const url = `${this.baseUrl}${input.path}${buildQuery(input.query)}`;
    const body = buildBody(input);
    const headers = this.buildHeaders(input);

    const abortError = new ProvonError('Provon request was aborted.', {
      code: 'aborted',
      ...(signal?.reason !== undefined ? { cause: signal.reason } : {}),
    });
    if (signal?.aborted) throw abortError;
    const timeoutError = new ProvonError(`Provon request timed out after ${timeoutMs}ms.`, {
      code: 'timeout',
    });

    const controller = new AbortController();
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
      controller.abort(signal?.reason);
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    let response: Response;
    let bodyText: string;
    try {
      const init: RequestInit = {
        method: input.method,
        headers,
        signal: controller.signal,
        ...(body !== undefined ? { body } : {}),
      };
      response = await Promise.race([this.fetchImpl(url, init), interrupted]);
      bodyText = await Promise.race([response.text(), interrupted]);
    } catch (error) {
      if (error instanceof ProvonError && (error.code === 'timeout' || error.code === 'aborted')) {
        throw error;
      }
      if (timedOut || signal?.aborted) throw timedOut ? timeoutError : abortError;
      throw new ProvonError('Unable to reach the Provon API.', {
        code: 'network_error',
        cause: error,
      });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }

    if (!response.ok) {
      const info = readErrorBody(parseJsonOrNull(bodyText));
      throw new ProvonError(info.message ?? `Provon request failed with HTTP ${response.status}.`, {
        code: info.code ?? `HTTP_${response.status}`,
        status: response.status,
        ...(info.field !== undefined ? { field: info.field } : {}),
      });
    }

    if (bodyText.trim().length === 0) {
      throw new ProvonError('Provon returned an empty response.', {
        code: 'invalid_response',
        status: response.status,
      });
    }
    try {
      return JSON.parse(bodyText) as unknown;
    } catch (error) {
      throw new ProvonError('Provon returned a response that is not valid JSON.', {
        code: 'invalid_response',
        status: response.status,
        cause: error,
      });
    }
  }

  private buildHeaders(input: HttpRequestInput): Record<string, string> {
    const defaults: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      Accept: 'application/json',
    };
    if (input.json !== undefined) {
      defaults['Content-Type'] = input.contentType ?? 'application/json';
    }
    if (input.bytes !== undefined) {
      defaults['Content-Type'] = input.contentType ?? 'application/octet-stream';
      if (input.contentEncoding && input.contentEncoding !== 'identity') {
        defaults['Content-Encoding'] = input.contentEncoding;
      }
    }

    const traceHeaders: Record<string, string> = {};
    if (input.trace?.traceId) traceHeaders[TRACE_ID_HEADER] = input.trace.traceId;
    if (input.trace?.parentSpanId) {
      traceHeaders[PARENT_SPAN_ID_HEADER] = input.trace.parentSpanId;
    }

    const headers = mergeHeaders(
      defaults,
      this.staticHeaders,
      traceHeaders,
      input.options?.headers,
      input.headers,
    );
    if (input.recordDecision === true && !hasHeader(headers, RECORD_DECISION_HEADER)) {
      headers[RECORD_DECISION_HEADER] = '1';
    }
    return headers;
  }
}

function buildBody(input: HttpRequestInput): BodyInit | undefined {
  if (input.json !== undefined) return stringifyJson(input.json);
  if (input.bytes !== undefined) return input.bytes as unknown as BodyInit;
  return undefined;
}

function buildQuery(query: HttpRequestInput['query']): string {
  if (!query) return '';
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      if (value.length === 0) continue;
      params.set(key, value.map(String).join(','));
    } else {
      params.set(key, String(value));
    }
  }
  const text = params.toString();
  return text ? `?${text}` : '';
}

function parseJsonOrNull(text: string): unknown {
  if (text.trim().length === 0) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function readErrorBody(body: unknown): ErrorBodyInfo {
  if (!isRecord(body)) return {};
  const nested = isRecord(body.error) ? body.error : undefined;
  const details = nested && isRecord(nested.details) ? nested.details : undefined;
  const code =
    typeof nested?.code === 'string'
      ? nested.code
      : typeof body.code === 'string'
        ? body.code
        : undefined;
  const message =
    typeof nested?.message === 'string'
      ? nested.message
      : typeof body.error === 'string'
        ? body.error
        : typeof body.message === 'string'
          ? body.message
          : undefined;
  const field =
    typeof nested?.field === 'string'
      ? nested.field
      : typeof details?.field === 'string'
        ? details.field
        : typeof body.field === 'string'
          ? body.field
          : undefined;
  return {
    ...(code !== undefined ? { code } : {}),
    ...(message !== undefined ? { message } : {}),
    ...(field !== undefined ? { field } : {}),
  };
}

function hasHeader(headers: Record<string, string>, name: string): boolean {
  const lower = name.toLowerCase();
  return Object.keys(headers).some((key) => key.toLowerCase() === lower);
}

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
