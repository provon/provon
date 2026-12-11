import { buildReviewRequest, type ReviewInput } from '@provon/diagnostics/review/review-request';
import {
  emptyReviewResult,
  parseReviewResponse,
  reviewResponseIsParsable,
  type ReviewOutput,
} from '@provon/diagnostics/review/review-response';
import { buildDecisionReviewRequest } from '@provon/diagnostics/review/decision-request';
import { parseDecisionReviewAnswers } from '@provon/diagnostics/review/decision-response';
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

const AUTO_ROUTER_MODEL = 'auto';

/**
 * Model-backed {@link SignalReviewer}. One checker call per conversation
 * reviews the whole neutral {@link ReviewBundle}; the mechanical admission gate
 * downstream validates every returned {@link SignalVerdict}.
 *
 * The call goes through the Gateway checker port (`decide`), so the same review
 * runs on a text model (the chat prompt) or a decision model (typed choice
 * questions), exactly like gateway guardrails. A decision model cannot author
 * text or cite fact ids: its confirmed votes compile the finding statement from
 * the detector's mechanical headline and cite the signal's own evidence closure.
 */
export class ModelSignalReviewer implements SignalReviewer<string> {
  constructor(private readonly opts: ModelSignalReviewerOptions) {}

  async evaluate(input: ReviewInput, projectId: string): Promise<ReviewOutput> {
    const bundle = input.bundle;
    try {
      const requestContext = await systemRequestContext(projectId, this.opts.projectOrganizations);
      const model = await this.resolveModel(input.model, projectId, requestContext);
      // Fail closed: a missing model is a deployment/configuration error, not a
      // judgment call. Surface it as `error` so the engine withholds every
      // candidate as a review failure (not a silent model abstention).
      if (!model)
        return emptyReviewResult(bundle, { error: 'no_review_model', reason: 'no_model' });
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
      const decision = buildDecisionReviewRequest(bundle, request.user);
      const result = await this.opts.modelInvoker.decide({
        requestContext,
        model,
        jsonMode: true,
        temperature: this.opts.temperature ?? 0,
        maxTokens: this.opts.maxTokens ?? DEFAULT_REVIEW_MAX_TOKENS,
        messages: [
          { role: 'system', content: request.system },
          { role: 'user', content: request.user },
        ],
        answerProjection: 'named-answers',
        ...(decision ? { decision } : {}),
      });
      if (result.answers) {
        // A decision model served the call. An empty answer set is an execution
        // failure (the provider answered no question), not an abstention.
        if (Object.keys(result.answers).length === 0) {
          return emptyReviewResult(bundle, {
            error: 'invalid_response',
            reason: 'invalid_response',
            model,
            reviewMode: 'decision',
          });
        }
        const verdicts = parseDecisionReviewAnswers(result.answers, bundle);
        if (process.env.PROVON_REVIEW_DEBUG === '1') {
          console.error(
            JSON.stringify({
              conversationId: bundle.conversationId,
              reviewMode: 'decision',
              request: JSON.parse(request.user),
              decision,
              rawAnswers: result.answers,
              verdicts,
            }),
          );
        }
        return {
          verdicts,
          discoveries: [],
          reviewerRefs: [`model:${model}`],
          error: null,
          metadata: { model, reviewMode: 'decision' },
        };
      }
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
            reviewMode: 'chat',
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
        metadata: { model, reviewMode: 'chat' },
      };
    } catch (error) {
      // Fail closed: the engine withholds every finding on error.
      return emptyReviewResult(bundle, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Resolve the requested review route. `'auto'` (the deployment default) keeps
   * using Auto Router while a chat model is ready; when no chat model is
   * connected it falls back to the project's default decision model, so a
   * decision-only project still runs model review instead of failing setup.
   */
  private async resolveModel(
    requested: string | null | undefined,
    projectId: string,
    requestContext: RequestContext,
  ): Promise<string> {
    const candidate = modelFor(requested, this.opts.defaultModel);
    if (candidate && candidate.toLowerCase() !== AUTO_ROUTER_MODEL) return candidate;
    if (candidate.toLowerCase() === AUTO_ROUTER_MODEL) {
      const readiness = await this.opts.modelReadiness?.resolve(projectId, {
        model: candidate,
        features: ['json-mode'],
      });
      if (!readiness || readiness.status === 'ready') return candidate;
    }
    const decisionModel = await this.opts.modelInvoker
      .resolveDefaultDecisionModel(requestContext)
      .catch(() => null);
    return decisionModel?.trim() || candidate;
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
