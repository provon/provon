import { ApiError } from './errors';
import { apiRequestInit, apiUrl } from './origin';

export type Query = Record<string, string | number | boolean | undefined | null>;

export type ApiClientScope = 'project' | 'organization' | 'root';

export interface ApiClientOptions {
  fetch?: typeof fetch;
  projectId?: string | (() => string | undefined);
  organizationId?: string | (() => string | undefined);
  baseUrl?: string;
  scope?: ApiClientScope;
}

export interface RequestOptions {
  query?: Query;
  scope?: ApiClientScope;
  signal?: AbortSignal;
}

const DEFAULT_BASE_PATH = '/v1';

/** Encode a single path segment for use in an API URL. */
export function encodePath(value: string): string {
  return encodeURIComponent(value);
}

/** Options for endpoints that are always resolved against the API root. */
export const ROOT_SCOPE = { scope: 'root' } as const satisfies RequestOptions;

function resolveProjectId(source: ApiClientOptions['projectId']): string | undefined {
  if (typeof source === 'function') {
    const value = source();
    return value && value.length > 0 ? value : undefined;
  }
  if (typeof source === 'string' && source.length > 0) return source;
  return undefined;
}

function resolveOrganizationId(source: ApiClientOptions['organizationId']): string | undefined {
  if (typeof source === 'function') {
    const value = source();
    return value && value.length > 0 ? value : undefined;
  }
  if (typeof source === 'string' && source.length > 0) return source;
  return undefined;
}

function buildQuery(query: Query | undefined): string {
  if (!query) return '';
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    params.set(key, String(value));
  }
  return params.size === 0 ? '' : `?${params.toString()}`;
}

function readField(data: unknown, field: 'error' | 'message' | 'code'): string | undefined {
  if (!data || typeof data !== 'object' || !(field in data)) return undefined;
  const value = (data as Record<typeof field, unknown>)[field];
  return typeof value === 'string' && value.trim() ? value : undefined;
}

async function parseResponse<T>(response: Response): Promise<T> {
  const text = await response.text();
  let data: unknown = null;

  if (text.trim()) {
    try {
      data = JSON.parse(text);
    } catch {
      if (response.ok) {
        throw new ApiError('The server returned an unexpected response.', {
          status: response.status,
          body: text,
        });
      }
      throw new ApiError(`Request failed: ${response.status} ${response.statusText}`.trim(), {
        status: response.status,
        body: text,
      });
    }
  }

  if (!response.ok) {
    const apiError = data && typeof data === 'object' ? (data as { error?: unknown }).error : null;
    const serverMessage =
      readField(apiError, 'message') ?? readField(data, 'message') ?? readField(data, 'error');
    const message =
      serverMessage ??
      (response.statusText
        ? `${response.status} ${response.statusText}`
        : `Request failed with status ${response.status}`);
    throw new ApiError(message, {
      status: response.status,
      code: readField(apiError, 'code') ?? readField(data, 'code'),
      serverMessage,
      body: data,
    });
  }

  return data as T;
}

export class ApiClient {
  readonly baseUrl: string;
  private readonly injectedFetch: typeof fetch | undefined;
  private readonly projectIdSource: ApiClientOptions['projectId'];
  private readonly organizationIdSource: ApiClientOptions['organizationId'];
  private readonly defaultScope: ApiClientScope;

  constructor(opts: ApiClientOptions = {}) {
    this.baseUrl = opts.baseUrl ?? apiUrl(DEFAULT_BASE_PATH);
    this.injectedFetch = opts.fetch;
    this.projectIdSource = opts.projectId;
    this.organizationIdSource = opts.organizationId;
    this.defaultScope = opts.scope ?? 'project';
  }

  /**
   * Resolve `fetch` per request rather than at construction time. Module-level
   * clients are built at import time, so capturing the ambient `fetch` eagerly
   * would pin whatever binding existed then and ignore later replacements.
   */
  private get fetchImpl(): typeof fetch {
    return this.injectedFetch ?? fetch;
  }

  withProject(projectId: string): ApiClient {
    return new ApiClient({
      ...(this.injectedFetch ? { fetch: this.injectedFetch } : {}),
      projectId,
      baseUrl: this.baseUrl,
      scope: 'project',
    });
  }

  /** Client bound to organization-scoped configuration routes. */
  withOrganization(organizationId: string): ApiClient {
    return new ApiClient({
      ...(this.injectedFetch ? { fetch: this.injectedFetch } : {}),
      organizationId,
      baseUrl: this.baseUrl,
      scope: 'organization',
    });
  }

  withFetch(fetchImpl: typeof fetch): ApiClient {
    return new ApiClient({
      fetch: fetchImpl,
      projectId: this.projectIdSource,
      organizationId: this.organizationIdSource,
      baseUrl: this.baseUrl,
      scope: this.defaultScope,
    });
  }

  /**
   * Resolve the effective projectId at call time. Throws when the path is
   * project-scoped but no projectId is configured (mirrors prior projectPath()).
   */
  resolveProjectId(): string {
    const value = resolveProjectId(this.projectIdSource);
    if (!value) {
      throw new Error('projectId is required for workspace API requests');
    }
    return value;
  }

  resolveOrganizationId(): string {
    const value = resolveOrganizationId(this.organizationIdSource);
    if (!value) {
      throw new Error('organizationId is required for organization API requests');
    }
    return value;
  }

  private buildUrl(path: string, options: RequestOptions): string {
    const scope = options.scope ?? this.defaultScope;
    let prefix = this.baseUrl;
    if (scope === 'project') {
      prefix = `${this.baseUrl}/projects/${encodeURIComponent(this.resolveProjectId())}`;
    } else if (scope === 'organization') {
      prefix = `${this.baseUrl}/organizations/${encodeURIComponent(this.resolveOrganizationId())}`;
    }
    const normalizedPath = path.length === 0 ? '' : path.startsWith('/') ? path : `/${path}`;
    return `${prefix}${normalizedPath}${buildQuery(options.query)}`;
  }

  get<T>(path: string, query?: Query, options: Omit<RequestOptions, 'query'> = {}): Promise<T> {
    return this.request<T>('GET', path, undefined, { query, ...options });
  }

  post<T>(
    path: string,
    body?: unknown,
    query?: Query,
    options: Omit<RequestOptions, 'query'> = {},
  ): Promise<T> {
    return this.request<T>('POST', path, body, { query, ...options });
  }

  patch<T>(path: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
    return this.request<T>('PATCH', path, body, options);
  }

  put<T>(path: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
    return this.request<T>('PUT', path, body, options);
  }

  delete<T>(path: string, options: RequestOptions = {}): Promise<T> {
    return this.request<T>('DELETE', path, undefined, options);
  }

  rawRequest(
    method: string,
    path: string,
    init: Omit<RequestInit, 'method'> = {},
    options: RequestOptions = {},
  ): Promise<Response> {
    return this.fetchImpl(this.buildUrl(path, options), apiRequestInit({ ...init, method }));
  }

  parseResponse<T>(response: Response): Promise<T> {
    return parseResponse<T>(response);
  }

  private async request<T>(
    method: string,
    path: string,
    body: unknown,
    options: RequestOptions,
  ): Promise<T> {
    const url = this.buildUrl(path, options);
    const init: RequestInit = {
      method,
      ...(options.signal ? { signal: options.signal } : {}),
    };
    if (body !== undefined) {
      init.headers = { 'content-type': 'application/json' };
      init.body = JSON.stringify(body);
    }
    const response = await this.fetchImpl(url, apiRequestInit(init));
    return this.parseResponse<T>(response);
  }
}
