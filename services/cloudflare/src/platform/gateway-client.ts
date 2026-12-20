import type { RequestContext } from '@provon/auth/request-context';
import type { GatewayUsageRuntimeStateStore } from '@provon/gateway/usage/limits';
import type {
  GatewayModelChatInput,
  GatewayModelChatResult,
  GatewayModelClient,
  GatewayModelDecisionInput,
  GatewayModelDecisionResult,
} from '@provon/api/gateway/runtime/model-invoker';
import {
  GatewayExecutionError,
  type GatewayExecutionClient,
  type GatewayExecutionInput,
  type GatewayExecutionResult,
} from '@provon/api/gateway/runtime/execution-client';
import { GatewayInvokeError } from '@provon/api/gateway/invoke-error';
import {
  GATEWAY_CONNECTION_TEST_SERVICE_PATH,
  GATEWAY_EXECUTION_ERROR_HEADER,
  GATEWAY_EXECUTION_REQUEST_ID_HEADER,
  GATEWAY_EXECUTION_SERVICE_PATH,
  GATEWAY_DEFAULT_DECISION_MODEL_SERVICE_PATH,
  GATEWAY_MODEL_DECISION_SERVICE_PATH,
  GATEWAY_MODEL_SERVICE_PATH,
  PROVON_GATEWAY_USAGE_STATE_SERVICE_PATH,
  type GatewayConnectionTestServiceRequest,
  type GatewayConnectionTestServiceResponse,
  type GatewayDefaultDecisionModelServiceResponse,
  type GatewayExecutionServiceRequest,
  type GatewayModelDecisionServiceRequest,
  type GatewayModelServiceErrorResponse,
  type GatewayModelServiceRequest,
  type GatewayRuntimeBinding,
  type GatewayUsageStateServiceRequest,
  type GatewayUsageStateServiceResponse,
} from '@provon/api/gateway/runtime/internal-api';
import type {
  GatewayProviderConnectionTestResult,
  TestGatewayProviderConnectionInput,
} from '@provon/api/gateway/management/provider-connection-test';

export class CloudflareGatewayRuntimeClient
  implements GatewayModelClient, GatewayExecutionClient, GatewayUsageRuntimeStateStore
{
  constructor(private readonly binding: GatewayRuntimeBinding) {}

  async chat(input: GatewayModelChatInput): Promise<GatewayModelChatResult> {
    const body: GatewayModelServiceRequest = {
      organizationId: input.requestContext.organizationId,
      projectId: input.requestContext.projectId,
      messages: [...input.messages],
      model: input.model,
      ...(input.jsonMode !== undefined ? { jsonMode: input.jsonMode } : {}),
      ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
      ...(input.maxTokens !== undefined ? { maxTokens: input.maxTokens } : {}),
      ...(input.trace ? { trace: input.trace } : {}),
    };
    const response = await this.binding.fetch(
      new Request(`https://provon-gateway.internal${GATEWAY_MODEL_SERVICE_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        ...(input.signal ? { signal: input.signal } : {}),
      }),
    );
    const raw = await response.text();
    if (!response.ok) {
      const failure = parseModelServiceError(raw);
      throw new GatewayInvokeError(
        failure?.error ?? 'gateway_model_service_failed',
        failure?.message ?? `Gateway model service HTTP ${response.status}: ${raw.slice(0, 300)}`,
        response.status,
      );
    }
    const result = JSON.parse(raw) as GatewayModelChatResult;
    if (
      typeof result.content !== 'string' ||
      typeof result.requestId !== 'string' ||
      typeof result.raw !== 'string'
    ) {
      throw new Error('Gateway model service returned an invalid response');
    }
    return result;
  }

  async decide(input: GatewayModelDecisionInput): Promise<GatewayModelDecisionResult> {
    const body: GatewayModelDecisionServiceRequest = {
      organizationId: input.requestContext.organizationId,
      projectId: input.requestContext.projectId,
      messages: [...input.messages],
      model: input.model,
      ...(input.decision ? { decision: input.decision } : {}),
      ...(input.answerProjection ? { answerProjection: input.answerProjection } : {}),
      ...(input.jsonMode !== undefined ? { jsonMode: input.jsonMode } : {}),
      ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
      ...(input.maxTokens !== undefined ? { maxTokens: input.maxTokens } : {}),
      ...(input.trace ? { trace: input.trace } : {}),
    };
    const response = await this.binding.fetch(
      new Request(`https://provon-gateway.internal${GATEWAY_MODEL_DECISION_SERVICE_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        ...(input.signal ? { signal: input.signal } : {}),
      }),
    );
    const raw = await response.text();
    if (!response.ok) {
      const failure = parseModelServiceError(raw);
      throw new GatewayInvokeError(
        failure?.error ?? 'gateway_model_decision_service_failed',
        failure?.message ??
          `Gateway model decision service HTTP ${response.status}: ${raw.slice(0, 300)}`,
        response.status,
      );
    }
    const result = JSON.parse(raw) as GatewayModelDecisionResult;
    if (
      typeof result.content !== 'string' ||
      typeof result.requestId !== 'string' ||
      typeof result.raw !== 'string' ||
      (result.answers !== undefined &&
        (typeof result.answers !== 'object' ||
          result.answers === null ||
          Array.isArray(result.answers)))
    ) {
      throw new Error('Gateway model decision service returned an invalid response');
    }
    return result;
  }

  async resolveDefaultDecisionModel(requestContext: RequestContext): Promise<string | null> {
    const response = await this.binding.fetch(
      new Request(`https://provon-gateway.internal${GATEWAY_DEFAULT_DECISION_MODEL_SERVICE_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          organizationId: requestContext.organizationId,
          projectId: requestContext.projectId,
        }),
      }),
    );
    const raw = await response.text();
    if (!response.ok) {
      throw new Error(
        `Gateway default decision model service HTTP ${response.status}: ${raw.slice(0, 300)}`,
      );
    }
    const result = JSON.parse(raw) as GatewayDefaultDecisionModelServiceResponse;
    return typeof result.model === 'string' && result.model.trim() ? result.model : null;
  }

  async execute(input: GatewayExecutionInput): Promise<GatewayExecutionResult> {
    const body: GatewayExecutionServiceRequest = {
      requestContext: input.requestContext,
      body: input.body,
      ...(input.path ? { path: input.path } : {}),
    };
    const response = await this.binding.fetch(
      new Request(`https://provon-gateway.internal${GATEWAY_EXECUTION_SERVICE_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        ...(input.signal ? { signal: input.signal } : {}),
      }),
    );
    if (response.headers.get(GATEWAY_EXECUTION_ERROR_HEADER) === 'true') {
      const error = (await response.json().catch(() => null)) as {
        error?: unknown;
        message?: unknown;
      } | null;
      throw new GatewayExecutionError(
        typeof error?.error === 'string' ? error.error : 'gateway_execution_failed',
        typeof error?.message === 'string' ? error.message : 'Gateway execution failed',
        response.status,
      );
    }
    const requestId = response.headers.get(GATEWAY_EXECUTION_REQUEST_ID_HEADER);
    if (!requestId) {
      throw new Error('Gateway execution service response is missing the request id');
    }
    const headers = new Headers(response.headers);
    headers.delete(GATEWAY_EXECUTION_REQUEST_ID_HEADER);
    headers.delete(GATEWAY_EXECUTION_ERROR_HEADER);
    return {
      requestId,
      response: new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      }),
    };
  }

  async testConnection(
    input: TestGatewayProviderConnectionInput,
  ): Promise<GatewayProviderConnectionTestResult> {
    const body: GatewayConnectionTestServiceRequest = { input };
    const response = await this.binding.fetch(
      new Request(`https://provon-gateway.internal${GATEWAY_CONNECTION_TEST_SERVICE_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
    const raw = await response.text();
    if (!response.ok) {
      const failure = parseConnectionTestError(raw);
      throw new Error(
        failure?.error ??
          `Gateway connection test service HTTP ${response.status}: ${raw.slice(0, 300)}`,
      );
    }
    return JSON.parse(raw) as GatewayConnectionTestServiceResponse;
  }

  async listPolicyUsage(input: Parameters<GatewayUsageRuntimeStateStore['listPolicyUsage']>[0]) {
    return this.usageStateRequest({ op: 'listPolicyUsage', input });
  }

  async reserve(input: Parameters<GatewayUsageRuntimeStateStore['reserve']>[0]) {
    return this.usageStateRequest({ op: 'reserve', input });
  }

  async settle(input: Parameters<GatewayUsageRuntimeStateStore['settle']>[0]): Promise<void> {
    await this.usageStateRequest({ op: 'settle', input });
  }

  async cancel(input: Parameters<GatewayUsageRuntimeStateStore['cancel']>[0]): Promise<void> {
    await this.usageStateRequest({ op: 'cancel', input });
  }

  async releaseStaleReservations(
    input: Parameters<GatewayUsageRuntimeStateStore['releaseStaleReservations']>[0],
  ) {
    return this.usageStateRequest({ op: 'releaseStaleReservations', input });
  }

  private async usageStateRequest<T extends GatewayUsageStateServiceRequest>(
    request: T,
  ): Promise<GatewayUsageStateServiceResponse<T>> {
    const response = await this.binding.fetch(
      new Request(`https://provon-gateway.internal${PROVON_GATEWAY_USAGE_STATE_SERVICE_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(request),
      }),
    );
    const body = await response.json().catch(() => null);
    if (!response.ok) {
      const error =
        body && typeof body === 'object' && 'error' in body
          ? (body as { error?: unknown }).error
          : null;
      throw new Error(
        typeof error === 'string' ? error : `Gateway usage state service HTTP ${response.status}`,
      );
    }
    return body as GatewayUsageStateServiceResponse<T>;
  }
}

function parseModelServiceError(raw: string): GatewayModelServiceErrorResponse | null {
  try {
    const value = JSON.parse(raw) as Partial<GatewayModelServiceErrorResponse>;
    return typeof value.error === 'string' && typeof value.message === 'string'
      ? { error: value.error, message: value.message }
      : null;
  } catch {
    return null;
  }
}

function parseConnectionTestError(raw: string): { error: string } | null {
  try {
    const value = JSON.parse(raw) as Partial<{ error?: string }>;
    return typeof value.error === 'string' ? { error: value.error } : null;
  } catch {
    return null;
  }
}
