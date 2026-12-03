import {
  previewGuardrails,
  type GuardrailPreviewTarget,
  type GuardrailPreviewResult,
} from '@provon/guardrails/preview';
import { rewriteResponseContent } from '@provon/gateway/request/response-content';
import { dryRunGuardrails, type GuardrailDryRunResult } from '@provon/guardrails/dry-run';
import { guardrailRulePriority } from '@provon/guardrails/evaluation-order';
import { createGuardrailJsonValidator } from '../plugins/guardrails/json-schema.js';
import { responseContent } from '@provon/gateway/request/response-content';
import type { GuardrailEndpoint } from '@provon/guardrails/types';
import type { GatewayIntegrationConfig } from '@provon/gateway/settings/schema';
import {
  applyGatewayGuardrails,
  normalizeGatewayGuardrailsFromJson,
} from '../management/form-inputs.js';
import type { GatewayModelClient } from '../../host-adapters/gateway-model-client.js';
import { guardrailModelCapabilities } from '../../host-adapters/guardrail-model-invoker.js';
import type { RequestContext } from '@provon/auth/request-context';

export type GatewayGuardrailDryRunDirection = 'input' | 'output';
export interface GatewayGuardrailDryRunInput {
  direction: GatewayGuardrailDryRunDirection;
  sample: unknown;
  requestBody?: Record<string, unknown> | null;
  endpoint?: GuardrailEndpoint;
  guardrails?: unknown;
  target?: GuardrailPreviewTarget;
  toolName?: string;
  expected?: 'allow' | 'block';
}
export interface GatewayGuardrailDryRunResponse {
  direction: GatewayGuardrailDryRunDirection;
  results: GuardrailDryRunResult[];
  preview: GuardrailPreviewResult;
}
export interface GatewayGuardrailDryRunServices {
  modelClient?: GatewayModelClient;
  requestContext?: RequestContext;
}

/** API configuration/identity wiring; rule semantics live in the guardrails package. */
export async function runGatewayGuardrailDryRun(
  baseConfig: GatewayIntegrationConfig,
  input: GatewayGuardrailDryRunInput,
  services: GatewayGuardrailDryRunServices = {},
): Promise<GatewayGuardrailDryRunResponse> {
  const config = input.guardrails
    ? applyGatewayGuardrails(baseConfig, normalizeGatewayGuardrailsFromJson(input.guardrails))
    : baseConfig;
  const rulePriorities = new Map(
    (config.plugins ?? []).map((rule) => [rule.id, guardrailRulePriority(rule)]),
  );
  const modelResults = new Map<string, Promise<string>>();
  const capabilities =
    services.modelClient && services.requestContext
      ? guardrailModelCapabilities({
          modelClient: services.modelClient,
          requestContext: () => services.requestContext!,
        })
      : {};
  const invokeModel = capabilities.invokeModel
    ? (request: import('@provon/guardrails/model-call').GuardrailModelRequest) => {
        const key = JSON.stringify({ ...request, signal: undefined });
        let pending = modelResults.get(key);
        if (!pending) {
          pending = capabilities.invokeModel!(request);
          modelResults.set(key, pending);
        }
        return pending;
      }
    : undefined;
  let parsed = input.sample;
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      parsed = null;
    }
  }
  const content =
    input.direction === 'output' &&
    input.endpoint &&
    parsed &&
    typeof parsed === 'object' &&
    !Array.isArray(parsed)
      ? responseContent(input.endpoint, parsed as Record<string, unknown>)
      : undefined;
  const preview = await previewGuardrails({
    config: config.guardrails ?? { mode: 'enforce' },
    rules: config.plugins ?? [],
    target: input.target ?? input.direction,
    sample: input.sample,
    endpoint: input.endpoint ?? null,
    requestBody: input.requestBody,
    content,
    toolName: input.toolName,
    expected: input.expected,
    services: {
      invokeModel,
      resolveDefaultModel: capabilities.resolveDefaultModel,
      validateJsonSchema: createGuardrailJsonValidator(),
    },
  });
  if (input.endpoint && preview.finalContent && input.direction === 'output')
    preview.finalText = rewriteResponseContent(
      preview.finalText,
      input.endpoint,
      preview.finalContent.map((item) => ({ location: item.location, text: item.text })),
    );
  const toolTarget = input.target === 'tool_call' || input.target === 'tool_result';
  if (toolTarget)
    return {
      direction: input.direction,
      preview,
      results: preview.checks.map((check) => ({
        pluginId: check.pluginId,
        policyId: check.policyId,
        priority: rulePriorities.get(check.pluginId) ?? 0,
        verdict: check.status === 'not_evaluated' ? 'not_evaluated' : (check.action ?? 'pass'),
        decision: check.action
          ? (preview.decisions.find(
              (decision) =>
                decision.pluginId === check.pluginId && decision.action === check.action,
            ) ?? null)
          : null,
        checks: [check],
      })),
    };
  const independent = await dryRunGuardrails({
    config: config.guardrails ?? { mode: 'enforce' },
    rules: config.plugins ?? [],
    direction: input.direction,
    sample: input.sample,
    requestBody: input.requestBody,
    endpoint: input.endpoint,
    content,
    validateJsonSchema: createGuardrailJsonValidator(),
    ...(invokeModel ? { invokeModel } : {}),
    ...(capabilities.resolveDefaultModel
      ? { resolveDefaultModel: capabilities.resolveDefaultModel }
      : {}),
  });
  return { ...independent, preview };
}
