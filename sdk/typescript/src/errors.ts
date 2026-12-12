/**
 * Error raised for every failed evaluation call.
 *
 * `code` is one of the SDK-level codes (`timeout`, `network_error`,
 * `invalid_response`, `invalid_configuration`) or the server error code
 * (for example `INVALID_REQUEST`, `UNAUTHORIZED`, `PAYLOAD_TOO_LARGE`).
 */
export interface ProvonErrorOptions {
  code: string;
  /** HTTP status for non-2xx responses. */
  status?: number;
  /** Request field the server rejected, when reported. */
  field?: string;
  /** Underlying cause (fetch failure, abort reason, parse error). */
  cause?: unknown;
}

export class ProvonError extends Error {
  readonly code: string;
  readonly status?: number;
  readonly field?: string;

  constructor(message: string, options: ProvonErrorOptions) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'ProvonError';
    this.code = options.code;
    if (options.status !== undefined) this.status = options.status;
    if (options.field !== undefined) this.field = options.field;
  }
}
