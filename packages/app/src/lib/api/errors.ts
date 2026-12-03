/** Structured error thrown by the workspace API client for non-2xx responses. */
export interface ApiErrorOptions {
  status: number;
  code?: string;
  serverMessage?: string;
  body?: unknown;
}

export class ApiError extends Error {
  status: number;
  code?: string;
  serverMessage?: string;
  body?: unknown;

  constructor(message: string, opts: ApiErrorOptions) {
    super(message);
    this.name = 'ApiError';
    this.status = opts.status;
    this.code = opts.code;
    this.serverMessage = opts.serverMessage;
    this.body = opts.body;
  }
}

export function isUnauthorizedError(error: unknown): error is ApiError {
  return error instanceof ApiError && error.status === 401;
}
