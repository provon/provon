import { loadGuardrailHits, GUARDRAIL_HITS_RANGE } from '../../../../../guardrails/guardrail-hits';
import { ApiClient } from '$lib/api/client';
import { getRulesDocument } from '$lib/api/rules';
import { getGatewayModelSelectionManifest } from '$lib/api/gateway';
import type { Load } from '@sveltejs/kit';
import { mergeReviewModelOptions } from '../../../../diagnosis/review-model-options';

export const load = (async ({ fetch, parent }) => {
  const { projectId, projectSlug } = (await parent()) as {
    projectId: string;
    projectSlug: string;
  };
  const client = new ApiClient({ fetch }).withProject(projectId);
  const [documentResult, hits, textModels, decisionModels] = await Promise.all([
    getRulesDocument(client).then(
      (document) => ({ document, error: null }),
      (cause: unknown) => ({
        document: null,
        error: cause instanceof Error ? cause.message : 'Could not load rules.',
      }),
    ),
    loadGuardrailHits({ client, range: GUARDRAIL_HITS_RANGE })
      .then((stats) => ({ stats, error: null }))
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
  const modelOptions = [
    ...decisionOptions,
    ...(textModels?.options ?? []).filter(
      (option) => !decisionOptions.some((entry) => entry.value === option.value),
    ),
  ];
  return {
    projectId,
    projectSlug,
    rulesDocument: documentResult.document,
    rulesLoadError: documentResult.error,
    initialHitStats: hits.stats,
    initialHitsError: hits.error,
    modelOptions,
    reviewModelOptions: mergeReviewModelOptions(textModels?.options ?? [], decisionOptions),
    // Coverage verdicts only judge references when both manifests resolved;
    // a failed read stays "unknown" instead of producing a false gap alarm.
    modelSelectionLoaded: textModels !== null && decisionModels !== null,
    // Model-backed guardrails default to the project's first ready decision model.
    defaultCheckerModel: decisionOptions.find((option) => option.available !== false)?.value ?? '',
  };
}) satisfies Load<Record<string, string>>;
