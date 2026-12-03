import { buildReviewRequest, type ReviewInput } from '@provon/diagnostics/review/review-request';
import {
  emptyReviewResult,
  parseReviewResponse,
  reviewResponseIsParsable,
  type ReviewOutput,
} from '@provon/diagnostics/review/review-response';
import type { SignalReviewer } from '@provon/diagnostics/review/schema';
import type { DiagnosticModelReadinessResolver } from '@provon/api/diagnostics/model-readiness';
import type { RequestContext } from '@provon/auth/request-context';
import type { GatewayModelClient } from '../gateway/runtime/model-invoker.js';

export interface ModelSignalReviewerOptions {
  modelInvoker: GatewayModelClient;
  modelReadiness?: DiagnosticModelReadinessResolver;
  defaultModel?: string;
  temperature?: number;
  maxTokens?: number;
  projectOrganizations: { resolveOrganizationId(projectId: string): Promise<string> };
}

// The single call now returns both rule verdicts AND global discoveries, so the
// output cap is raised. Still a hard budget ceiling (override via opts.maxTokens).
const DEFAULT_REVIEW_MAX_TOKENS = 8192;

/**
 * Model-backed {@link SignalReviewer}. One chat call per conversation
 * reviews the whole neutral {@link ReviewBundle}; the mechanical
 * admission gate downstream validates every returned {@link SignalVerdict}.
 */
export class ModelSignalReviewer implements SignalReviewer<string> {
  constructor(private readonly opts: ModelSignalReviewerOptions) {}

  async evaluate(input: ReviewInput, projectId: string): Promise<ReviewOutput> {
    const bundle = input.bundle;
    const model = modelFor(input.model, this.opts.defaultModel);
    // Fail closed: a missing model is a deployment/configuration error, not a
    // judgment call. Surface it as `error` so the engine withholds every
    // candidate as a review failure (not a silent model abstention).
    if (!model) return emptyReviewResult(bundle, { error: 'no_review_model', reason: 'no_model' });
    try {
      const readiness = await this.opts.modelReadiness?.resolve(projectId, {
        model,
        features: ['json-mode'],
      });
      if (readiness && readiness.status !== 'ready') {
        // Model is not available (cold/unprovisioned/quota). Treat as an
        // infra failure that fails closed, distinct from the model abstaining.
        return emptyReviewResult(bundle, {
          error: `model_unavailable:${readiness.reason}`,
          reason: 'model_unavailable',
          model,
          blockedReason: readiness.reason,
        });
      }
      const request = buildReviewRequest(bundle);
      const result = await this.opts.modelInvoker.chat({
        requestContext: await systemRequestContext(projectId, this.opts.projectOrganizations),
        model,
        jsonMode: true,
        temperature: this.opts.temperature ?? 0,
        maxTokens: this.opts.maxTokens ?? DEFAULT_REVIEW_MAX_TOKENS,
        messages: [
          { role: 'system', content: request.system },
          { role: 'user', content: request.user },
        ],
      });
      // An unparseable/non-JSON response is an execution failure, not a model
      // abstention: fail closed as invalid_response and withhold everything.
      if (!reviewResponseIsParsable(result.content)) {
        return emptyReviewResult(bundle, {
          error: 'invalid_response',
          reason: 'invalid_response',
          model,
        });
      }
      const { diagnosisAssessment, verdicts, discoveries } = parseReviewResponse(
        result.content,
        bundle,
      );
      if (process.env.PROVON_REVIEW_DEBUG === '1') {
        console.error(
          JSON.stringify({
            conversationId: bundle.conversationId,
            request: JSON.parse(request.user),
            rawResponse: result.content,
            diagnosisAssessment,
            verdicts,
            discoveries,
          }),
        );
      }
      return {
        diagnosisAssessment,
        verdicts,
        discoveries,
        reviewerRefs: [`model:${model}`],
        error: null,
        metadata: { model },
      };
    } catch (error) {
      // Fail closed: the engine withholds every finding on error.
      return emptyReviewResult(bundle, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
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

function modelFor(model: string | null | undefined, fallback: string | undefined): string {
  return model?.trim() || fallback?.trim() || '';
}
