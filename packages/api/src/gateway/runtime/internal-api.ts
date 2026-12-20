import type { RequestContext } from '@provon/auth/request-context';
import type { GuardrailDecisionRequest } from '@provon/guardrails/model-call';
import type { GatewayModelUsageHook } from '@provon/gateway/usage/types';
import type { GatewayUsageRuntimeStateStore } from '@provon/gateway/usage/limits';
import type { JsonValue } from '@provon/telemetry-schema';
import type {
  GatewayProviderConnectionTestResult,
  TestGatewayProviderConnectionInput,
} from '../management/provider-connection-test.js';
import type { GatewayModelDecisionAnswerProjection, GatewayModelMessage } from './model-invoker.js';

export const GATEWAY_MODEL_SERVICE_PATH = '/_internal/gateway/models/chat';
export const GATEWAY_MODEL_DECISION_SERVICE_PATH = '/_internal/gateway/models/decision';
export const GATEWAY_DEFAULT_DECISION_MODEL_SERVICE_PATH =
  '/_internal/gateway/models/default-decision-model';
export const GATEWAY_EXECUTION_SERVICE_PATH = '/_internal/gateway/execute';
export const GATEWAY_CREDITS_SERVICE_PATH = '/_internal/gateway/credits';
export const GATEWAY_CONNECTION_TEST_SERVICE_PATH = '/_internal/gateway/connection-test';
export const PROVON_GATEWAY_USAGE_STATE_SERVICE_PATH = '/_internal/gateway/usage-state';
export const GATEWAY_EXECUTION_REQUEST_ID_HEADER = 'x-provon-gateway-request-id';
export const GATEWAY_EXECUTION_ERROR_HEADER = 'x-provon-gateway-service-error';

export interface GatewayRuntimeBinding {
  fetch(request: Request): Promise<Response>;
}

export interface GatewayModelTraceWire {
  traceId: string;
  parentSpanId: string;
  purpose?: 'guardrail' | 'memory';
}

export interface GatewayModelServiceRequest {
  organizationId: string;
  projectId: string;
  messages: GatewayModelMessage[];
  model: string;
  jsonMode?: boolean;
  temperature?: number;
  maxTokens?: number;
  trace?: GatewayModelTraceWire;
}

export interface GatewayModelDecisionServiceRequest {
  organizationId: string;
  projectId: string;
  messages: GatewayModelMessage[];
  model: string;
  decision?: GuardrailDecisionRequest;
  answerProjection?: GatewayModelDecisionAnswerProjection;
  jsonMode?: boolean;
  temperature?: number;
  maxTokens?: number;
  trace?: GatewayModelTraceWire;
}

export interface GatewayDefaultDecisionModelServiceResponse {
  model: string | null;
}

export interface GatewayModelServiceErrorResponse {
  error: string;
  message: string;
}

export interface GatewayExecutionServiceRequest {
  requestContext: RequestContext;
  body: JsonValue;
  path?: string;
}

export type GatewayUsageStatusStore = Pick<GatewayModelUsageHook, 'getUsageStatus'>;

export type GatewayUsageStatusServiceRequest = { op: 'getUsageStatus'; organizationId: string };

export type GatewayUsageStateServiceRequest =
  | {
      op: 'listPolicyUsage';
      input: Parameters<GatewayUsageRuntimeStateStore['listPolicyUsage']>[0];
    }
  | { op: 'reserve'; input: Parameters<GatewayUsageRuntimeStateStore['reserve']>[0] }
  | { op: 'settle'; input: Parameters<GatewayUsageRuntimeStateStore['settle']>[0] }
  | { op: 'cancel'; input: Parameters<GatewayUsageRuntimeStateStore['cancel']>[0] }
  | {
      op: 'releaseStaleReservations';
      input: Parameters<GatewayUsageRuntimeStateStore['releaseStaleReservations']>[0];
    };

export type GatewayUsageStateServiceResponse<T extends GatewayUsageStateServiceRequest> =
  T extends { op: 'listPolicyUsage' }
    ? Awaited<ReturnType<GatewayUsageRuntimeStateStore['listPolicyUsage']>>
    : T extends { op: 'reserve' }
      ? Awaited<ReturnType<GatewayUsageRuntimeStateStore['reserve']>>
      : T extends { op: 'releaseStaleReservations' }
        ? Awaited<ReturnType<GatewayUsageRuntimeStateStore['releaseStaleReservations']>>
        : null;

export interface GatewayConnectionTestServiceRequest {
  input: TestGatewayProviderConnectionInput;
}

export type GatewayConnectionTestServiceResponse = GatewayProviderConnectionTestResult;
