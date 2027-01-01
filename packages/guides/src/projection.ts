import type { Rule } from '@provon/rules';
import {
  describeCustomGuide,
  guideDefinition,
  isBuiltinGuideKey,
  normalizeGuideConfiguration,
  type BuiltinGuideKey,
  type CustomGuideConfiguration,
  type Guide,
  type GuideConfiguration,
  type GuideKey,
  type GuideStatus,
} from './definitions.js';

/**
 * Lossless projection between a neutral {@link Rule} and the guide-native
 * {@link GuideConfiguration}.
 *
 * Guides are delivered to the user's agent as session context or a skill, so
 * the canonical trigger is `agent_context` and the evaluator kind is `agent`.
 * The concrete guide configuration rides the evaluator params; guides carry no
 * adjudication, action, or telemetry recording of their own.
 */

export const GUIDE_OWNER = 'guide';
export const GUIDE_BINDING_ID = 'guides-context';
const CUSTOM_GUIDE_KEY_PREFIX = 'custom:';

export interface GuideProjection {
  id: string;
  key: GuideKey;
  status: GuideStatus;
  configuration: GuideConfiguration;
}

function storedRuleKey(input: { id: string; key: GuideKey }): string {
  return input.key === 'custom' ? `${CUSTOM_GUIDE_KEY_PREFIX}${input.id}` : input.key;
}

export function isStoredGuideKey(key: string | undefined): key is string {
  return Boolean(key && (isBuiltinGuideKey(key) || key.startsWith(CUSTOM_GUIDE_KEY_PREFIX)));
}

export function guideToCanonical(input: GuideProjection): Rule {
  return {
    id: input.id,
    key: storedRuleKey(input),
    enabled: input.status === 'enabled',
    trigger: 'agent_context',
    evaluators: [
      {
        kind: 'agent',
        params: { configuration: input.configuration },
      },
    ],
    adjudication: { failPolicy: 'skip' },
    actions: [],
  };
}

/**
 * Joins a canonical rule with its built-in definition metadata (or the custom
 * title and instruction carried by its configuration) to reconstruct the full
 * guide-native guide the runtime and UI consume.
 */
export function canonicalToGuide(rule: Rule): Guide {
  const key = rule.key;
  if (!key || !isStoredGuideKey(key)) {
    throw new Error(`Canonical guide has an unknown key: ${String(key)}`);
  }
  const raw = rule.evaluators[0]?.params?.['configuration'];
  const status: GuideStatus = rule.enabled ? 'enabled' : 'disabled';

  if (key.startsWith(CUSTOM_GUIDE_KEY_PREFIX)) {
    const configuration = normalizeGuideConfiguration('custom', raw) as CustomGuideConfiguration;
    return {
      id: rule.id,
      key: 'custom',
      name: configuration.title,
      description: describeCustomGuide(configuration.instruction),
      status,
      configuration,
    };
  }

  const builtinKey = key as BuiltinGuideKey;
  const definition = guideDefinition(builtinKey);
  return {
    id: rule.id,
    key: builtinKey,
    name: definition.name,
    description: definition.description,
    status,
    configuration: normalizeGuideConfiguration(builtinKey, raw),
  };
}
