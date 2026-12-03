import { guardrailVerdictCache } from '../gateway/plugins/guardrails/verdict-cache.js';
import { guardrailCheckEvents, guardrailEvents } from '@provon/guardrails/telemetry';
import {
  checkToolCall,
  checkToolResult,
  type ToolCheckResult,
} from '@provon/guardrails/tool-checks';
import type { GuardrailConfig, GuardrailRule } from '@provon/guardrails/types';
import type { McpGuardrail } from '@provon/mcp/guardrail';
import type { GatewayModelClient } from '../host-adapters/gateway-model-client.js';
import { guardrailModelCapabilities } from '../host-adapters/guardrail-model-invoker.js';
import type { McpToolCaller } from './tool-gateway.js';

/** Reads the guardrail rule policy applied to MCP tool calls. */
export interface ToolCheckPolicySource {
  get(input: { projectId: string }): Promise<{
    config: GuardrailConfig;
    rules: readonly GuardrailRule[];
  }>;
}

/** Request-scoped project policy wiring. Payload budgets and authorization remain with MCP. */
export function createProjectToolChecks(input: {
  caller: McpToolCaller;
  payloadChecks: McpGuardrail;
  settings: ToolCheckPolicySource;
  modelClient?: GatewayModelClient;
  onChecks?: (result: ToolCheckResult) => void;
}): McpGuardrail {
  let configuredPromise:
    | Promise<{
        config: GuardrailConfig;
        rules: readonly GuardrailRule[];
      }>
    | undefined;
  const configured = () =>
    (configuredPromise ??= input.settings.get({ projectId: input.caller.projectId }));
  return {
    async scanInput(tool, args) {
      const payload = await input.payloadChecks.scanInput(tool, args);
      if (!payload.allowed) return payload;
      let result: ToolCheckResult;
      try {
        result = await checkToolCall({
          ...(await configured()),
          toolName: tool.normalizedToolName,
          arguments: args,
        });
      } catch {
        return { allowed: false, reason: 'Tool call protection could not be evaluated.' };
      }
      input.onChecks?.(result);
      const events = [
        ...guardrailCheckEvents(result.checks),
        ...guardrailEvents(result.decisions, Date.now()),
      ];
      return result.blockingDecision
        ? { allowed: false, reason: 'Tool call matched a configured deny condition.', events }
        : { allowed: true, events };
    },
    async scanOutput(output, tool) {
      const payload = await input.payloadChecks.scanOutput(output);
      if (!payload.allowed) return payload;
      let result: ToolCheckResult;
      try {
        result = await checkToolResult({
          ...(await configured()),
          toolName: tool?.normalizedToolName ?? '',
          content: output.content,
          structuredContent: output.structuredContent,
          services: {
            verdictCache: guardrailVerdictCache(
              JSON.stringify([input.caller.organizationId, input.caller.projectId]),
            ),
            ...guardrailModelCapabilities({
              ...(input.modelClient ? { modelClient: input.modelClient } : {}),
              requestContext: () => ({
                organizationId: input.caller.organizationId,
                projectId: input.caller.projectId,
                actor: { type: 'system' },
              }),
            }),
          },
        });
      } catch {
        return { allowed: false, reason: 'Tool result protection could not be evaluated.' };
      }
      input.onChecks?.(result);
      const events = [
        ...guardrailCheckEvents(result.checks),
        ...guardrailEvents(result.decisions, Date.now()),
      ];
      return result.blockingDecision
        ? {
            allowed: false,
            reason: 'Tool result was withheld by the configured prompt-injection protection.',
            events,
          }
        : { allowed: true, events };
    },
  };
}
