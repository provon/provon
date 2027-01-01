import { CliApiError, CliConfigError, errorMessage } from '../cli-errors.js';

export interface CliApiClientOptions {
  apiUrl: string;
  otlpTracesUrl: string;
  accessToken: string;
  credentialType: 'project_api_key' | 'user_access';
  projectId?: string;
  organizationId?: string;
  fetchImpl: typeof fetch;
}

export interface QueryValue {
  toString(): string;
}

export type Query = Record<string, QueryValue | undefined | null>;

export interface RawRequestInit {
  json?: unknown;
  body?: BodyInit;
  headers?: Record<string, string>;
  query?: Query;
}

/**
 * Low-level HTTP client for the Provon API.
 *
 * Holds the state common to every domain-specific client (base URL, token, fetch) and provides the request helpers used
 * by all domain-specific clients. Domain routes live in their own client
 * modules rather than being declared here.
 */
export class BaseApiClient {
  protected readonly opts: CliApiClientOptions;
  protected readonly apiUrl: string;
  protected readonly otlpTracesUrl: string;
  protected readonly accessToken: string;
  protected readonly projectId?: string;
  protected readonly organizationId?: string;
  protected readonly fetchImpl: typeof fetch;

  constructor(opts: CliApiClientOptions) {
    this.opts = opts;
    this.apiUrl = stripTrailingSlash(opts.apiUrl);
    this.otlpTracesUrl = stripTrailingSlash(opts.otlpTracesUrl);
    this.accessToken = opts.accessToken;
    this.projectId = opts.projectId;
    this.organizationId = opts.organizationId;
    this.fetchImpl = opts.fetchImpl;
  }

  get resolvedApiUrl(): string {
    return this.apiUrl;
  }

  get resolvedProjectId(): string | undefined {
    return this.projectId;
  }

  get resolvedOrganizationId(): string | undefined {
    return this.organizationId;
  }

  get resolvedCredentialType(): CliApiClientOptions['credentialType'] {
    return this.opts.credentialType;
  }

  /** The raw project API key, only when that is the resolved credential type. */
  get resolvedProjectApiKey(): string | undefined {
    return this.opts.credentialType === 'project_api_key' ? this.accessToken : undefined;
  }

  requireProjectId(): string {
    if (this.projectId) return this.projectId;
    throw new CliConfigError(
      'auth.missing_project_id',
      'Missing project id. Run "provon auth login" or pass --project.',
    );
  }

  protected apiPath(path: string): string {
    if (!this.projectId) return `/v1${path}`;
    return `/v1/projects/${encodeURIComponent(this.projectId)}${path}`;
  }

  /** Organization-qualified path for organization-scoped management routes. */
  protected organizationApiPath(path: string): string {
    if (!this.organizationId) return this.apiPath(path);
    return `/v1/organizations/${encodeURIComponent(this.organizationId)}${path}`;
  }

  protected async requestJson<T>(
    method: string,
    path: string,
    init: RawRequestInit = {},
  ): Promise<T> {
    const response = await this.requestResponse(method, path, init);
    return parseJsonResponse<T>(response);
  }

  protected async requestResponse(
    method: string,
    path: string,
    init: RawRequestInit,
  ): Promise<Response> {
    let response: Response;
    try {
      response = await this.fetchImpl(this.url(path, init.query), {
        method,
        headers: {
          authorization: `Bearer ${this.accessToken}`,
          accept: 'application/json',
          ...(init.json === undefined || init.body !== undefined
            ? {}
            : { 'content-type': 'application/json' }),
          ...init.headers,
        },
        ...(init.body !== undefined
          ? { body: init.body }
          : init.json === undefined
            ? {}
            : { body: JSON.stringify(init.json) }),
      });
    } catch (error) {
      throw new CliApiError(`Network request failed: ${errorMessage(error)}`, {
        code: 'api.network_error',
        retryable: true,
      });
    }
    return response;
  }

  protected url(path: string, query: Query | undefined): string {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value === undefined || value === null) continue;
      params.set(key, value.toString());
    }
    const url = isAbsoluteHttpUrl(path) ? path : `${this.apiUrl}${path}`;
    return `${url}${params.size > 0 ? `?${params.toString()}` : ''}`;
  }
}

export async function parseJsonResponse<T>(response: Response): Promise<T> {
  const text = await response.text();
  const body = parseJsonBody(text);
  if (body instanceof InvalidJsonBody) {
    if (response.ok) {
      throw new CliApiError('The server returned invalid JSON.', {
        code: 'api.invalid_json',
        retryable: false,
        body: text,
      });
    }
    throw new CliApiError(
      response.statusText
        ? `Request failed: ${response.status} ${response.statusText}`
        : `Request failed with status ${response.status}`,
      {
        status: response.status,
        body: text,
      },
    );
  }
  if (!response.ok) {
    const error = errorRecord(body);
    const sessionRequired =
      error.code === 'UNAUTHORIZED' && error.message === 'workspace session required';
    throw new CliApiError(
      sessionRequired
        ? 'This command requires a browser session. Run "provon auth login" and retry; project API keys cannot access it.'
        : (error.message ?? response.statusText ?? `Request failed with status ${response.status}`),
      {
        status: response.status,
        code: sessionRequired ? 'auth.session_required' : error.code,
        body,
      },
    );
  }
  return body as T;
}

class InvalidJsonBody {}

function parseJsonBody(text: string): unknown | InvalidJsonBody {
  if (!text.trim()) return null;
  try {
    return JSON.parse(text);
  } catch {
    return new InvalidJsonBody();
  }
}

function errorRecord(body: unknown): { code?: string; message?: string } {
  if (!body || typeof body !== 'object') return {};
  const record = body as Record<string, unknown>;
  const nested = record['error'];
  const source =
    nested && typeof nested === 'object' ? (nested as Record<string, unknown>) : record;
  return {
    code: stringField(source['code']) ?? stringField(record['error']),
    message: stringField(source['message']) ?? stringField(record['error']),
  };
}

function stringField(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function stripTrailingSlash(value: string): string {
  return value.replace(/\/+$/, '');
}

function isAbsoluteHttpUrl(value: string): boolean {
  return value.startsWith('https://') || value.startsWith('http://');
}
