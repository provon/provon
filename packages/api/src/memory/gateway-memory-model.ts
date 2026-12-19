import type { RequestContext } from '@provon/auth/request-context';
import type { GatewayModelClient } from '../gateway/runtime/model-invoker.js';
import type { MemoryExtractionModel } from './memory-extraction.js';

export interface GatewayMemoryModelOptions {
  modelClient: GatewayModelClient;
  projectOrganizations: { resolveOrganizationId(projectId: string): Promise<string> };
  defaultMaxTokens?: number;
}

/**
 * Adapts the Gateway model port to memory extraction. The call goes through the
 * same `decide` JSON path as diagnostic review; a rule may pin a chat model via
 * `extractionModel`, otherwise the project default decision model is used.
 */
export class GatewayMemoryModel implements MemoryExtractionModel {
  constructor(private readonly opts: GatewayMemoryModelOptions) {}

  async extract(input: {
    projectId: string;
    modelRef: string | null;
    system: string;
    prompt: string;
  }): Promise<string> {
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
      maxTokens: this.opts.defaultMaxTokens ?? 4096,
      messages: [
        { role: 'system', content: input.system },
        { role: 'user', content: input.prompt },
      ],
    });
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
