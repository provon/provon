import type { GatewayModelOption } from '$lib/gateway/provider-catalog';
import type { ApiClient } from '$lib/api/client';
import { getGatewayModelSelectionManifest } from '$lib/api/gateway';
import { getRulesDocument, type RulesDocument } from '$lib/api/rules';

export interface RulesPanelData {
  organizationId: string;
  organizationSlug: string;
  rulesDocument: RulesDocument;
  modelOptions: GatewayModelOption[];
  memoryModelOptions: GatewayModelOption[];
  modelSelectionLoaded: boolean;
}

export async function loadRulesPanelData(
  client: ApiClient,
  organization: { id: string; slug: string },
): Promise<RulesPanelData> {
  const [rulesDocument, textModels, decisionModels] = await Promise.all([
    getRulesDocument(client),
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
    organizationId: organization.id,
    organizationSlug: organization.slug,
    rulesDocument,
    modelOptions,
    // Memory extraction is a chat JSON task: Auto Router plus chat/json-mode models,
    // never decision-only routes or other checkers.
    memoryModelOptions: textOptions,
    // Coverage verdicts only judge references when both manifests resolved;
    // a failed read stays "unknown" instead of producing a false gap alarm.
    modelSelectionLoaded: textModels !== null && decisionModels !== null,
  };
}
