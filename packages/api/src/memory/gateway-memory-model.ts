import type { RequestContext } from '@provon/auth/request-context';
import type { OTelSpan } from '@provon/telemetry-schema';
import type { GatewayModelClient } from '../gateway/runtime/model-invoker.js';
import type { MemoryModelTraceContext } from './memory-extraction.js';

export interface GatewayMemoryModelOptions {
  modelClient: GatewayModelClient;
  projectOrganizations: { resolveOrganizationId(projectId: string): Promise<string> };
  defaultMaxTokens?: number;
}

interface MemoryModelCallInput {
  projectId: string;
  modelRef: string | null;
  system: string;
  prompt: string;
  maxTokens?: number;
  trace?: MemoryModelTraceContext;
  onTraceSpans?: (spans: readonly OTelSpan[]) => void;
}

/**
 * Adapts the Gateway model port to memory extraction. Both the relevance screen
 * and the extractor go through the same `decide` JSON path as diagnostic
 * review; a policy may pin a model per stage, otherwise the project default
 * decision model is used. When a source trace is supplied, the Gateway collects
 * the call's GenAI spans (model, tokens, cost) and returns them for the caller
 * to attach under the memory extraction span.
 */
export class GatewayMemoryModel {
  constructor(private readonly opts: GatewayMemoryModelOptions) {}

  async extract(input: MemoryModelCallInput): Promise<string> {
    return this.invoke({
      ...input,
      maxTokens: input.maxTokens ?? this.opts.defaultMaxTokens ?? 4096,
    });
  }

  async screen(input: MemoryModelCallInput): Promise<string> {
    return this.invoke({
      ...input,
      maxTokens: input.maxTokens ?? 256,
    });
  }

  private async invoke(input: MemoryModelCallInput): Promise<string> {
    const requestContext = await systemRequestContext(
      input.projectId,
      this.opts.projectOrganizations,
    );
    const model =
      input.modelRef?.trim() ||
      (await this.opts.modelClient.resolveDefaultDecisionModel(requestContext)) ||
      '';
    if (!model) throw new Error('No extraction model is configured for the project.');
    const result = await this.opts.modelClient.decide({
      requestContext,
      model,
      jsonMode: true,
      temperature: 0,
      maxTokens: input.maxTokens,
      messages: [
        { role: 'system', content: input.system },
        { role: 'user', content: input.prompt },
      ],
      ...(input.trace
        ? {
            trace: {
              traceId: input.trace.traceId,
              parentSpanId: input.trace.parentSpanId,
              purpose: 'memory' as const,
            },
          }
        : {}),
    });
    if (result.traceSpans && result.traceSpans.length > 0) {
      input.onTraceSpans?.(result.traceSpans);
    }
    return result.content;
  }
}

async function systemRequestContext(
  projectId: string,
  projectOrganizations: { resolveOrganizationId(projectId: string): Promise<string> },
): Promise<RequestContext> {
  return {
    organizationId: await projectOrganizations.resolveOrganizationId(projectId),
    projectId,
    actor: { type: 'system' },
  };
}
