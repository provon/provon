import type { RequestContext } from '@provon/auth/request-context';
import type { JsonValue } from '@provon/telemetry-schema';

export interface GatewayExecutionInput {
  requestContext: RequestContext;
  body: JsonValue;
  path?: string;
  /** Caller context forwarded into Gateway trace boundary and span attributes. */
  headers?: HeadersInit;
  signal?: AbortSignal;
}

export interface GatewayExecutionResult {
  response: Response;
  requestId: string;
}

export interface GatewayExecutionClient {
  execute(input: GatewayExecutionInput): Promise<GatewayExecutionResult>;
}

export class GatewayExecutionError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'GatewayExecutionError';
  }
}
