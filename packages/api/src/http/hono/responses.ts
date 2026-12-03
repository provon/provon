export type ApiErrorDetails = Record<string, unknown>;

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details: ApiErrorDetails;
  };
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: ApiErrorDetails;

  constructor(status: number, code: string, message: string, details: ApiErrorDetails = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function apiErrorBody(error: ApiError): ApiErrorBody {
  return {
    error: {
      code: error.code,
      message: error.message,
      details: error.details,
    },
  };
}

export function apiErrorResponse(error: ApiError): Response {
  return new Response(JSON.stringify(apiErrorBody(error)), {
    status: error.status,
    headers: { 'content-type': 'application/json' },
  });
}

export function jsonErrorResponse(
  status: number,
  code: string,
  message: string,
  details: ApiErrorDetails = {},
): Response {
  return apiErrorResponse(new ApiError(status, code, message, details));
}

/**
 * Named helpers for the statuses routes reach for most often.
 *
 * Route modules previously each defined private `badRequest` / `notFound`
 * helpers, several of which emitted non-standard error bodies. Every API error
 * response must go through {@link jsonErrorResponse} so the shape stays
 * `{ error: { code, message, details } }`.
 */
export function badRequestResponse(
  message: string,
  code = 'BAD_REQUEST',
  details: ApiErrorDetails = {},
): Response {
  return jsonErrorResponse(400, code, message, details);
}

export function notFoundResponse(
  message: string,
  code = 'NOT_FOUND',
  details: ApiErrorDetails = {},
): Response {
  return jsonErrorResponse(404, code, message, details);
}

export function conflictResponse(
  message: string,
  code = 'CONFLICT',
  details: ApiErrorDetails = {},
): Response {
  return jsonErrorResponse(409, code, message, details);
}

export function internalErrorResponse(
  message = 'Internal Server Error',
  code = 'INTERNAL',
  details: ApiErrorDetails = {},
): Response {
  return jsonErrorResponse(500, code, message, details);
}
