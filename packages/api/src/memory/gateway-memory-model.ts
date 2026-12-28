import type { RequestContext } from '@provon/auth/request-context';
import type { OTelSpan } from '@provon/telemetry-schema';
import { GatewayInvokeError } from '../gateway/invoke-error.js';
import type {
  GatewayModelChatResult,
  GatewayModelClient,
} from '../gateway/runtime/model-invoker.js';
import { MemoryModelUnavailableError, type MemoryModelTraceContext } from './memory-extraction.js';

const AUTO_ROUTER_MODEL = 'auto';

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
 * Adapts the Gateway chat port to memory extraction. A policy may pin a model
 * ref; otherwise the call routes through Auto Router (`auto`). Extraction is a
 * text JSON task, so it uses the chat endpoint and a decision-only model can
 * never serve it. When a source trace is supplied, the Gateway collects the
 * call's GenAI spans (model, tokens, cost) and returns them for the caller to
 * attach under the memory extraction span.
 */
export class GatewayMemoryModel {
  constructor(private readonly opts: GatewayMemoryModelOptions) {}

  async extract(input: MemoryModelCallInput): Promise<string> {
    return this.invoke({
      ...input,
      maxTokens: input.maxTokens ?? this.opts.defaultMaxTokens ?? 4096,
    });
  }

  private async invoke(input: MemoryModelCallInput): Promise<string> {
    const requestContext = await systemRequestContext(
      input.projectId,
      this.opts.projectOrganizations,
    );
    const model = input.modelRef?.trim() || AUTO_ROUTER_MODEL;
    let result: GatewayModelChatResult;
    try {
      result = await this.opts.modelClient.chat({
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
    } catch (error) {
      // No chat-capable route for the requested model (Auto Router disabled or
      // without an eligible model, or a pinned route that cannot serve chat)
      // is a project configuration gap, not a transient model failure.
      if (error instanceof GatewayInvokeError && error.code === 'UPSTREAM_NOT_CONFIGURED') {
        throw new MemoryModelUnavailableError(
          `No usable extraction model is configured for the project (model: ${model}).`,
        );
      }
      throw error;
    }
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
