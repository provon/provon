import type { JsonValue, OTelSpan } from '@provon/telemetry-schema';
import type { RequestContext } from '@provon/auth/request-context';
import type { GuardrailDecisionRequest } from '@provon/guardrails/model-call';
import type { GatewayProviderRegistry } from '@provon/gateway/providers/registry';
import type { GatewayProviderManifest } from '@provon/gateway/providers/types';
import type { GatewayProjectRuntimeSnapshot } from '@provon/gateway/routing/types';
import type {
  GatewayModelChatInput,
  GatewayModelChatResult,
  GatewayModelClient,
  GatewayModelDecisionAnswerProjection,
  GatewayModelDecisionInput,
  GatewayModelDecisionResult,
  GatewayModelMessage,
} from '../../host-adapters/gateway-model-client.js';
import { invokeGateway, type GatewayInvokeDependencies } from './invoker.js';

export type {
  GatewayModelChatInput,
  GatewayModelChatResult,
  GatewayModelClient,
  GatewayModelDecisionAnswerProjection,
  GatewayModelDecisionInput,
  GatewayModelDecisionResult,
  GatewayModelMessage,
};

const CHAT_ENDPOINTS = new Set(['chat-completions', 'responses', 'messages']);

export class GatewayModelInvoker implements GatewayModelClient {
  constructor(private readonly deps: GatewayInvokeDependencies) {}

  async chat(input: GatewayModelChatInput): Promise<GatewayModelChatResult> {
    input.signal?.throwIfAborted();
    const body = buildGatewayChatCompletionBody(input);
    const result = await invokeGateway(this.deps, {
      requestContext: input.requestContext,
      path: '/chat/completions',
      ...(input.signal ? { signal: input.signal } : {}),
      ...(input.trace ? { trace: input.trace } : {}),
      body,
    });
    input.signal?.throwIfAborted();

    const raw = await result.response.text();
    if (!result.response.ok) {
      throw new Error(
        `Gateway model invocation HTTP ${result.response.status}: ${raw.slice(0, 300)}`,
      );
    }
    const traceSpans = await awaitModelTraceSpans(result.traceSpans, input.signal);

    const parsed = parseGatewayChatCompletionResponse(raw);
    return {
      content: parsed.content,
      modelName: parsed.modelName ?? body.model,
      requestId: result.requestId,
      raw,
      ...(traceSpans.length > 0 ? { traceSpans } : {}),
    };
  }

  /**
   * Guardrail checker invocation. Decision models answer the typed questions
   * natively through `/decisions`; text models keep the chat prompt. An empty
   * model selects the project's default decision model, so model-backed
   * guardrail rules use the decision model by default.
   */
  async decide(input: GatewayModelDecisionInput): Promise<GatewayModelDecisionResult> {
    input.signal?.throwIfAborted();
    const snapshot = await this.projectRuntimeSnapshot(input.requestContext);
    const requested = input.model.trim();
    const model =
      requested ||
      defaultDecisionModel({
        runtimeSnapshot: snapshot,
        ...(this.deps.providerRegistry ? { providerRegistry: this.deps.providerRegistry } : {}),
      });
    if (!model) {
      throw new Error(
        'No guardrail decision model is configured. Connect a decision model or choose a checker model.',
      );
    }
    if (
      input.decision &&
      isDecisionModelRoute({
        model,
        runtimeSnapshot: snapshot,
        ...(this.deps.providerRegistry ? { providerRegistry: this.deps.providerRegistry } : {}),
      })
    ) {
      return this.invokeDecision({ ...input, model, decision: input.decision });
    }
    return this.chat({ ...input, model });
  }

  async resolveDefaultDecisionModel(requestContext: RequestContext): Promise<string | null> {
    const snapshot = await this.projectRuntimeSnapshot(requestContext);
    return defaultDecisionModel({
      runtimeSnapshot: snapshot,
      ...(this.deps.providerRegistry ? { providerRegistry: this.deps.providerRegistry } : {}),
    });
  }

  private async projectRuntimeSnapshot(
    requestContext: RequestContext,
  ): Promise<GatewayProjectRuntimeSnapshot | null> {
    const resolver = this.deps.projectRuntimeResolver;
    if (!resolver) return null;
    return (
      (await resolver({
        requestContext,
        path: '/decisions',
        request: new Request('https://invoke.local/gateway/v1/decisions', { method: 'POST' }),
      })) ?? null
    );
  }

  private async invokeDecision(
    input: GatewayModelDecisionInput & { model: string; decision: GuardrailDecisionRequest },
  ): Promise<GatewayModelDecisionResult> {
    const body = buildDecisionRequest(input.model, input.decision);
    const result = await invokeGateway(this.deps, {
      requestContext: input.requestContext,
      path: '/decisions',
      ...(input.signal ? { signal: input.signal } : {}),
      ...(input.trace ? { trace: input.trace } : {}),
      body,
    });
    const raw = await result.response.text();
    if (!result.response.ok) {
      throw new Error(
        `Gateway decision invocation HTTP ${result.response.status}: ${raw.slice(0, 300)}`,
      );
    }
    const traceSpans = await awaitModelTraceSpans(result.traceSpans, input.signal);
    const answers = decisionAnswers(raw);
    return {
      // The guardrail contract projects the verdict/category answer keys; a
      // caller with its own decision contract asks for the named answers.
      content: decisionContent(answers, input.decision, input.answerProjection),
      answers,
      modelName: decisionResponseModel(raw) ?? input.model,
      requestId: result.requestId,
      raw,
      ...(traceSpans.length > 0 ? { traceSpans } : {}),
    };
  }
}

/**
 * Waits for auxiliary review spans without letting evidence collection delay
 * the model decision. The gateway already settles `traceSpans` (resolving to an
 * empty list on collection failure); a caller deadline abort additionally stops
 * waiting for a slow collection so the already-parsed answer is returned on
 * time. Spans that finish later are simply not attached to this result.
 */
export function awaitModelTraceSpans(
  traceSpans: Promise<readonly OTelSpan[]>,
  signal?: AbortSignal,
): Promise<readonly OTelSpan[]> {
  const settled = traceSpans.then(
    (spans) => spans,
    () => [] as readonly OTelSpan[],
  );
  if (!signal) return settled;
  if (signal.aborted) return Promise.resolve([]);
  return new Promise<readonly OTelSpan[]>((resolve) => {
    const onAbort = () => {
      signal.removeEventListener('abort', onAbort);
      resolve([]);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    void settled.then((spans) => {
      signal.removeEventListener('abort', onAbort);
      resolve(spans);
    });
  });
}

export function buildGatewayChatCompletionBody(input: {
  messages: readonly GatewayModelMessage[];
  model: string;
  jsonMode?: boolean;
  temperature?: number;
  maxTokens?: number;
}): JsonValue & { model: string } {
  const model = input.model.trim();
  if (!model) {
    throw new Error('gateway model invocation requires an explicit Gateway model');
  }
  return {
    model,
    messages: input.messages.map((message) => ({
      role: message.role,
      content:
        input.jsonMode && message.role === 'system'
          ? `${message.content}\n\nRespond with a single JSON object and nothing else.`
          : message.content,
    })),
    temperature: input.temperature ?? 0,
    max_tokens: input.maxTokens ?? 1024,
    ...(input.jsonMode ? { response_format: { type: 'json_object' } } : {}),
  };
}

export function parseGatewayChatCompletionResponse(raw: string): {
  content: string;
  modelName: string | null;
} {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const choices = Array.isArray(parsed.choices) ? parsed.choices : [];
    const first = choices[0];
    const message =
      first && typeof first === 'object' && !Array.isArray(first)
        ? (first as Record<string, unknown>).message
        : null;
    const content =
      message && typeof message === 'object' && !Array.isArray(message)
        ? (message as Record<string, unknown>).content
        : null;
    const model =
      typeof parsed.model === 'string' && parsed.model.trim() ? parsed.model.trim() : null;
    return {
      content: typeof content === 'string' ? content : '',
      modelName: model,
    };
  } catch {
    return { content: raw, modelName: null };
  }
}

/** Typed System One request body for one decision-model checker call. */
export function buildDecisionRequest(
  model: string,
  decision: GuardrailDecisionRequest,
): JsonValue & { model: string } {
  return {
    model,
    state: decision.state,
    questions: Object.fromEntries(
      Object.entries(decision.questions).map(([name, question]) => [
        name,
        {
          type: question.type,
          instructions: question.instructions,
          ...(question.criteria ? { criteria: question.criteria } : {}),
        } satisfies JsonValue,
      ]),
    ) as JsonValue,
  };
}

/**
 * The `content` a decision result exposes. `guardrail-verdict` (the default)
 * projects the request's verdict/category answer keys into the checker JSON; a
 * caller with its own decision shape asks for `named-answers` and reads
 * {@link GatewayModelDecisionResult.answers} itself.
 */
export function decisionContent(
  answers: Record<string, unknown>,
  decision: GuardrailDecisionRequest,
  projection: GatewayModelDecisionAnswerProjection | undefined,
): string {
  return projection === 'named-answers'
    ? JSON.stringify(answers)
    : projectGuardrailVerdict(answers, decision);
}

/** The provider's named answers object, validated as a record. */
export function decisionAnswers(raw: string): Record<string, unknown> {
  const parsed = parseJsonRecord(raw);
  const answers = parseRecord(parsed?.answers);
  if (!answers) throw new Error('decision response is missing answers');
  return answers;
}

function projectGuardrailVerdict(
  answers: Record<string, unknown>,
  decision: GuardrailDecisionRequest,
): string {
  const verdictAnswer = parseRecord(answers[decision.verdictQuestion ?? 'verdict']);
  const rawVerdict = stringValue(verdictAnswer?.choice)?.toLowerCase();
  if (rawVerdict !== 'allow' && rawVerdict !== 'block') {
    throw new Error('decision response did not answer the verdict question');
  }
  const categoryAnswer = decision.categoryQuestion
    ? parseRecord(answers[decision.categoryQuestion])
    : null;
  const rawCategory = categoryAnswer ? stringValue(categoryAnswer.choice) : null;
  const category = rawCategory && rawCategory !== 'none' ? rawCategory : null;
  return JSON.stringify({ verdict: rawVerdict, category });
}

function decisionResponseModel(raw: string): string | null {
  const parsed = parseJsonRecord(raw);
  return stringValue(parsed?.model);
}

function parseJsonRecord(raw: string): Record<string, unknown> | null {
  try {
    return parseRecord(JSON.parse(raw) as unknown);
  } catch {
    return null;
  }
}

/**
 * Classifies a Gateway model route by endpoint family. Explicit model bindings
 * win; otherwise the provider manifest decides. Custom providers are matched
 * through their runtime driver.
 */
export function isDecisionModelRoute(input: {
  model: string;
  runtimeSnapshot?: GatewayProjectRuntimeSnapshot | null;
  providerRegistry?: GatewayProviderRegistry;
}): boolean {
  const model = input.model.trim();
  if (!model) return false;
  const normalized = model.toLowerCase();
  const targets = input.runtimeSnapshot?.targets ?? [];
  for (const target of targets) {
    for (const binding of target.modelBindings) {
      if (
        !binding.enabled ||
        (binding.normalizedGatewayModelId !== normalized &&
          binding.gatewayModelId.toLowerCase() !== normalized)
      )
        continue;
      const endpoints = binding.endpointTypes;
      if (endpoints.length === 0) continue;
      const decisions = endpoints.includes('decisions');
      const chat = endpoints.some((endpoint) => CHAT_ENDPOINTS.has(endpoint));
      if (decisions && !chat) return true;
      if (chat && !decisions) return false;
    }
  }

  const provider = providerPrefix(model);
  const registry = input.providerRegistry;
  const manifest = provider ? registry?.manifest(provider) : null;
  if (manifest) return isDecisionOnlyManifest(manifest);

  const target = provider
    ? targets.find(
        (item) =>
          normalizeProvider(item.provider, registry) === normalizeProvider(provider, registry),
      )
    : undefined;
  if (target) {
    if (target.driverId === 'systemone') return true;
    const endpoints =
      target.endpointConfig?.mode === 'base-url'
        ? target.endpointConfig.enabledEndpoints
        : target.endpointConfig?.mode === 'exact-url'
          ? Object.keys(target.endpointConfig.endpointUrls)
          : [];
    if (endpoints.length > 0 && endpoints.every((endpoint) => endpoint === 'decisions'))
      return true;
  }

  if (!provider && registry) {
    const inferred = registry.inferProviders(model);
    if (inferred.length > 0) {
      return inferred.every((candidate) => {
        const candidateManifest = registry.manifest(candidate);
        return candidateManifest ? isDecisionOnlyManifest(candidateManifest) : false;
      });
    }
  }
  return false;
}

/**
 * The project's default decision model: the first enabled decision binding,
 * otherwise the catalog example model of an enabled decision-only provider.
 */
export function defaultDecisionModel(input: {
  runtimeSnapshot?: GatewayProjectRuntimeSnapshot | null;
  providerRegistry?: GatewayProviderRegistry;
}): string | null {
  const targets = [...(input.runtimeSnapshot?.targets ?? [])]
    .filter(
      (target) => target.enabled && target.credentials.some((credential) => credential.enabled),
    )
    .sort((left, right) => left.priority - right.priority);
  for (const target of targets) {
    const binding = target.modelBindings.find(
      (candidate) =>
        candidate.enabled &&
        candidate.endpointTypes.includes('decisions') &&
        !candidate.endpointTypes.some((endpoint) => CHAT_ENDPOINTS.has(endpoint)),
    );
    if (binding) return binding.gatewayModelId;
    const manifest = input.providerRegistry?.manifest(target.provider);
    if (manifest) {
      if (!isDecisionOnlyManifest(manifest)) continue;
      return manifest.catalog?.exampleModel ?? decisionCatalogModel(manifest);
    }
    if (target.driverId === 'systemone') {
      const custom = target.modelBindings.find((candidate) => candidate.enabled);
      if (custom) return custom.gatewayModelId;
    }
  }
  return null;
}

function decisionCatalogModel(manifest: GatewayProviderManifest): string | null {
  const model = manifest.catalog?.models.find((entry) => entry.category === 'decision');
  return model?.id ?? null;
}

function isDecisionOnlyManifest(manifest: GatewayProviderManifest): boolean {
  const endpoints = manifest.capabilities.endpoints.map((capability) => capability.endpoint);
  return endpoints.length > 0 && endpoints.every((endpoint) => endpoint === 'decisions');
}

function providerPrefix(model: string): string | null {
  const parts = model.split('/').filter(Boolean);
  return parts.length > 1 ? parts[0]!.trim() || null : null;
}

function normalizeProvider(provider: string, registry?: GatewayProviderRegistry): string {
  return registry?.normalize(provider) ?? provider.trim().toLowerCase();
}

function parseRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function stringValue(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
