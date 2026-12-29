import type { GatewayModelOption } from '$lib/gateway/provider-catalog';
import type { ApiClient } from '$lib/api/client';
import { getGatewayModelSelectionManifest } from '$lib/api/gateway';
import { getRulesDocument, type RulesDocument } from '$lib/api/rules';
import type { GuardrailStats } from '@provon/observability/guardrails/query-service';
import { GUARDRAIL_HITS_RANGE, loadGuardrailHits } from '../guardrails/guardrail-hits';
import { mergeReviewModelOptions } from './check/review-model-options';

export interface RulesPanelData {
  projectId: string;
  projectSlug: string;
  rulesDocument: RulesDocument;
  initialHitStats: GuardrailStats | null;
  initialHitsError: string | null;
  modelOptions: GatewayModelOption[];
  memoryModelOptions: GatewayModelOption[];
  modelSelectionLoaded: boolean;
  reviewModelOptions: GatewayModelOption[];
}

export async function loadRulesPanelData(
  client: ApiClient,
  project: { id: string; slug: string },
): Promise<RulesPanelData> {
  const [rulesDocument, hits, textModels, decisionModels] = await Promise.all([
    getRulesDocument(client),
    loadGuardrailHits({ client, range: GUARDRAIL_HITS_RANGE })
      .then((stats) => ({ stats, error: null as string | null }))
      .catch((cause: unknown) => ({
        stats: null,
        error: cause instanceof Error ? cause.message : 'Could not load guardrail hits.',
      })),
    // Text checkers need a model that can emit a structured verdict; the picker
    // still accepts any saved gateway route when this read fails.
    getGatewayModelSelectionManifest(client, {
      endpoint: 'chat-completions',
      features: ['json-mode'],
    }).catch(() => null),
    // Decision models answer the same checkers through typed choice questions.
    getGatewayModelSelectionManifest(client, { endpoint: 'decisions' }).catch(() => null),
  ]);
  const decisionOptions = decisionModels?.options ?? [];
  const textOptions = textModels?.options ?? [];
  const modelOptions = [
    ...decisionOptions,
    ...textOptions.filter(
      (option) => !decisionOptions.some((entry) => entry.value === option.value),
    ),
  ];
  return {
    projectId: project.id,
    projectSlug: project.slug,
    rulesDocument,
    initialHitStats: hits.stats,
    initialHitsError: hits.error,
    modelOptions,
    // Memory extraction is a chat JSON task: Auto Router plus chat/json-mode models,
    // never decision-only routes or other checkers.
    memoryModelOptions: textOptions,
    reviewModelOptions: mergeReviewModelOptions(textOptions, decisionOptions),
    // Coverage verdicts only judge references when both manifests resolved;
    // a failed read stays "unknown" instead of producing a false gap alarm.
    modelSelectionLoaded: textModels !== null && decisionModels !== null,
  };
}
