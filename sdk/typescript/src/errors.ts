/**
 * SDK 抛出的统一错误类型。
 *
 * SDK 级错误码为小写（`invalid_configuration`、`invalid_request`、`aborted`、
 * `timeout`、`network_error`、`invalid_response`、`session_conflict`、
 * `session_store_error`）；服务端错误保留服务端错误码（如 `INVALID_GUARD_REQUEST`）。
 */
export interface ProvonErrorOptions {
  code: string;
  /** HTTP 状态码，仅非 2xx 响应设置。 */
  status?: number;
  /** 服务端指出的出错字段。 */
  field?: string;
  /** 底层原因。 */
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

const CALLER_ERROR_CODES = new Set([
  'invalid_configuration',
  'invalid_request',
  'aborted',
  'INVALID_GUARD_REQUEST',
]);

/** 是否为调用方错误：这类错误不进入 failureHandling 策略。 */
export function isCallerError(error: ProvonError): boolean {
  return CALLER_ERROR_CODES.has(error.code);
}
