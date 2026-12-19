import { FINDING_SEVERITIES } from '@provon/diagnostics/types';
import { REVIEWER_DISCOVERY_POLICIES } from '@provon/diagnostics/review/coverage';
import { BUILTIN_LEXICON_TABLES } from '@provon/diagnostics/lexicon';
import { jsonErrorResponse } from '../http/hono/responses.js';
import { isRecord } from '../http/request/payload.js';

/**
 * Strict wire validation for the unified Rules write boundary. The service
 * merges a diagnosis patch over the stored configuration, so only provided
 * fields are type-checked; every accepted value still has to be well-formed.
 * Malformed input is rejected with 400 instead of being silently coerced by the
 * normalizer (which is a storage projection, not a request validator).
 */

export interface ParsedDiagnosisRulePatch {
  status?: 'enabled' | 'disabled';
  configuration?: Record<string, unknown>;
  expectedRevision?: number;
}

const LEXICON_LOCALES = ['en', 'zh', 'ja', 'es', 'fr', 'de', 'pt', 'ko', 'ar', 'shared'] as const;

const LEXICON_TABLE_KEYS: ReadonlySet<string> = new Set(
  BUILTIN_LEXICON_TABLES.map((table) => table.key),
);

function invalid(message: string): Response {
  return jsonErrorResponse(400, 'INVALID_RULE_REQUEST', message);
}

function finiteUnitNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

/** Validates a PATCH body addressed at a diagnosis rule. */
export function parseDiagnosisRulePatch(body: unknown): ParsedDiagnosisRulePatch | Response {
  if (!isRecord(body)) return invalid('Request body must be a JSON object.');

  const patch: ParsedDiagnosisRulePatch = {};
  let provided = false;

  if (body['status'] !== undefined) {
    if (body['status'] !== 'enabled' && body['status'] !== 'disabled') {
      return invalid("status must be 'enabled' or 'disabled'.");
    }
    patch.status = body['status'];
    provided = true;
  }

  if (body['configuration'] !== undefined) {
    const configuration = parseConfiguration(body['configuration']);
    if (configuration instanceof Response) return configuration;
    patch.configuration = configuration;
    provided = true;
  }

  if (body['expectedRevision'] !== undefined) {
    if (
      typeof body['expectedRevision'] !== 'number' ||
      !Number.isInteger(body['expectedRevision'])
    ) {
      return invalid('expectedRevision must be an integer.');
    }
    patch.expectedRevision = body['expectedRevision'];
  }

  if (!provided) {
    return invalid('Request must set status and/or configuration.');
  }
  return patch;
}

function parseConfiguration(value: unknown): Record<string, unknown> | Response {
  if (!isRecord(value)) return invalid('configuration must be an object.');
  const configuration: Record<string, unknown> = {};

  if (value['keywords'] !== undefined) {
    if (
      !Array.isArray(value['keywords']) ||
      value['keywords'].some((keyword) => typeof keyword !== 'string')
    ) {
      return invalid('configuration.keywords must be an array of strings.');
    }
    configuration['keywords'] = value['keywords'];
  }

  for (const field of ['minSignalScore', 'minDiagnosticConfidence'] as const) {
    if (value[field] !== undefined) {
      if (!finiteUnitNumber(value[field])) {
        return invalid(`configuration.${field} must be a finite number between 0 and 1.`);
      }
      configuration[field] = value[field];
    }
  }

  if (value['reviewModel'] !== undefined) {
    if (value['reviewModel'] !== null && typeof value['reviewModel'] !== 'string') {
      return invalid('configuration.reviewModel must be a string or null.');
    }
    configuration['reviewModel'] = value['reviewModel'];
  }

  if (value['reviewerDiscoveryPolicy'] !== undefined) {
    if (
      typeof value['reviewerDiscoveryPolicy'] !== 'string' ||
      !(REVIEWER_DISCOVERY_POLICIES as readonly string[]).includes(value['reviewerDiscoveryPolicy'])
    ) {
      return invalid(
        `configuration.reviewerDiscoveryPolicy must be one of: ${REVIEWER_DISCOVERY_POLICIES.join(', ')}.`,
      );
    }
    configuration['reviewerDiscoveryPolicy'] = value['reviewerDiscoveryPolicy'];
  }

  if (value['signalOverrides'] !== undefined) {
    const overrides = parseSignalOverrides(value['signalOverrides']);
    if (overrides instanceof Response) return overrides;
    configuration['signalOverrides'] = overrides;
  }

  if (value['lexicon'] !== undefined) {
    const lexicon = parseLexicon(value['lexicon']);
    if (lexicon instanceof Response) return lexicon;
    configuration['lexicon'] = lexicon;
  }

  if (value['detectorSettings'] !== undefined) {
    const detectorSettings = parseDetectorSettings(value['detectorSettings']);
    if (detectorSettings instanceof Response) return detectorSettings;
    configuration['detectorSettings'] = detectorSettings;
  }

  return configuration;
}

function parseSignalOverrides(value: unknown): Record<string, unknown> | Response {
  if (!isRecord(value)) return invalid('configuration.signalOverrides must be an object.');
  const result: Record<string, unknown> = {};
  for (const [category, override] of Object.entries(value)) {
    if (!isRecord(override)) {
      return invalid(`configuration.signalOverrides.${category} must be an object.`);
    }
    const cleaned: Record<string, unknown> = {};
    if (override['enabled'] !== undefined) {
      if (typeof override['enabled'] !== 'boolean') {
        return invalid(`configuration.signalOverrides.${category}.enabled must be a boolean.`);
      }
      cleaned['enabled'] = override['enabled'];
    }
    if (override['severity'] !== undefined) {
      if (
        typeof override['severity'] !== 'string' ||
        !(FINDING_SEVERITIES as readonly string[]).includes(override['severity'])
      ) {
        return invalid(
          `configuration.signalOverrides.${category}.severity must be one of: ${FINDING_SEVERITIES.join(', ')}.`,
        );
      }
      cleaned['severity'] = override['severity'];
    }
    result[category] = cleaned;
  }
  return result;
}

function parseLexicon(value: unknown): Record<string, unknown> | Response {
  if (value === null) return {};
  if (!isRecord(value)) return invalid('configuration.lexicon must be an object.');
  for (const key of Object.keys(value)) {
    if (key !== 'locales' && key !== 'disableBuiltinIds' && key !== 'extraTables') {
      return invalid(`configuration.lexicon.${key} is not a recognised field.`);
    }
  }
  const out: Record<string, unknown> = {};

  if (value['locales'] !== undefined) {
    if (
      !Array.isArray(value['locales']) ||
      value['locales'].some((locale) => typeof locale !== 'string') ||
      !value['locales'].every((locale) => (LEXICON_LOCALES as readonly string[]).includes(locale))
    ) {
      return invalid(
        `configuration.lexicon.locales must be an array of: ${LEXICON_LOCALES.join(', ')}.`,
      );
    }
    out['locales'] = value['locales'];
  }

  if (value['disableBuiltinIds'] !== undefined) {
    if (
      !Array.isArray(value['disableBuiltinIds']) ||
      value['disableBuiltinIds'].some((id) => typeof id !== 'string')
    ) {
      return invalid('configuration.lexicon.disableBuiltinIds must be an array of strings.');
    }
    out['disableBuiltinIds'] = value['disableBuiltinIds'];
  }

  if (value['extraTables'] !== undefined) {
    if (!isRecord(value['extraTables'])) {
      return invalid('configuration.lexicon.extraTables must be an object.');
    }
    const tables: Record<string, unknown> = {};
    for (const [tableKey, patterns] of Object.entries(value['extraTables'])) {
      if (!LEXICON_TABLE_KEYS.has(tableKey)) {
        return invalid(
          `configuration.lexicon.extraTables.${tableKey} is not a known lexicon table.`,
        );
      }
      if (!Array.isArray(patterns)) {
        return invalid(
          `configuration.lexicon.extraTables.${tableKey} must be an array of patterns.`,
        );
      }
      for (let i = 0; i < patterns.length; i += 1) {
        const at = `configuration.lexicon.extraTables.${tableKey}[${i}]`;
        const pattern = patterns[i];
        if (!isRecord(pattern) || typeof pattern['id'] !== 'string' || !pattern['id'].trim()) {
          return invalid(`${at} must be an object with a non-empty string id.`);
        }
        if (typeof pattern['phrase'] !== 'string') {
          return invalid(`${at}.phrase must be a string.`);
        }
        try {
          new RegExp(pattern['phrase'], 'i');
        } catch (error) {
          return invalid(
            `${at}.phrase is not a valid regular expression: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        if (
          pattern['locale'] !== undefined &&
          (typeof pattern['locale'] !== 'string' ||
            !(LEXICON_LOCALES as readonly string[]).includes(pattern['locale']))
        ) {
          return invalid(`${at}.locale must be one of: ${LEXICON_LOCALES.join(', ')}.`);
        }
      }
      tables[tableKey] = patterns;
    }
    out['extraTables'] = tables;
  }

  return out;
}

/** No detector-settings groups are overridable in this build: only an empty object passes. */
function parseDetectorSettings(value: unknown): Record<string, never> | Response {
  if (value === null) return {};
  if (!isRecord(value)) return invalid('configuration.detectorSettings must be an object.');
  if (Object.keys(value).length > 0) {
    return invalid(
      'configuration.detectorSettings is not configurable in this build; pass an empty object.',
    );
  }
  return {};
}

export interface ParsedGuardrailRulePatch {
  enabled?: boolean;
  priority?: number | null;
  config?: Record<string, unknown>;
  expectedRevision?: number;
}

/** Validates a PATCH body addressed at a guardrail rule. */
export function parseGuardrailRulePatch(body: unknown): ParsedGuardrailRulePatch | Response {
  if (!isRecord(body)) return invalid('Request body must be a JSON object.');
  const patch: ParsedGuardrailRulePatch = {};

  if (body['enabled'] !== undefined) {
    if (typeof body['enabled'] !== 'boolean') {
      return invalid('enabled must be a boolean.');
    }
    patch.enabled = body['enabled'];
  }

  if (body['priority'] !== undefined) {
    if (
      body['priority'] !== null &&
      (typeof body['priority'] !== 'number' || !Number.isInteger(body['priority']))
    ) {
      return invalid('priority must be an integer or null.');
    }
    patch.priority = body['priority'] as number | null;
  }

  if (body['config'] !== undefined) {
    if (!isRecord(body['config'])) return invalid('config must be an object.');
    patch.config = body['config'];
  }

  if (body['expectedRevision'] !== undefined) {
    if (
      typeof body['expectedRevision'] !== 'number' ||
      !Number.isInteger(body['expectedRevision'])
    ) {
      return invalid('expectedRevision must be an integer.');
    }
    patch.expectedRevision = body['expectedRevision'];
  }

  if (patch.enabled === undefined && patch.priority === undefined && patch.config === undefined) {
    return invalid('Request must set enabled, priority, and/or config.');
  }
  return patch;
}

export interface ParsedMemoryRulePatch {
  status?: 'enabled' | 'disabled';
  configuration?: Record<string, unknown>;
  expectedRevision?: number;
}

const MEMORY_CONFIG_STRING_LIST = new Set(['keywords', 'focus']);
const MEMORY_KINDS = new Set([
  'user_preference',
  'project_convention',
  'architecture_decision',
  'environment_fact',
  'workflow',
]);

/** Validates a PATCH body addressed at a memory rule. */
export function parseMemoryRulePatch(body: unknown): ParsedMemoryRulePatch | Response {
  if (!isRecord(body)) return invalid('Request body must be a JSON object.');
  const patch: ParsedMemoryRulePatch = {};
  let provided = false;

  if (body['status'] !== undefined) {
    if (body['status'] !== 'enabled' && body['status'] !== 'disabled') {
      return invalid("status must be 'enabled' or 'disabled'.");
    }
    patch.status = body['status'];
    provided = true;
  }

  if (body['configuration'] !== undefined) {
    if (!isRecord(body['configuration'])) return invalid('configuration must be an object.');
    const configuration: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(body['configuration'])) {
      if (MEMORY_CONFIG_STRING_LIST.has(key)) {
        if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
          return invalid(`configuration.${key} must be an array of strings.`);
        }
        configuration[key] = value;
      } else if (key === 'kinds') {
        if (
          !Array.isArray(value) ||
          value.some((entry) => typeof entry !== 'string' || !MEMORY_KINDS.has(entry))
        ) {
          return invalid('configuration.kinds must be an array of known memory kinds.');
        }
        configuration[key] = value;
      } else if (key === 'extractionModel') {
        if (value !== null && typeof value !== 'string') {
          return invalid('configuration.extractionModel must be a string or null.');
        }
        configuration[key] = value;
      } else if (key === 'minConfidence') {
        if (!finiteUnitNumber(value)) {
          return invalid('configuration.minConfidence must be a finite number between 0 and 1.');
        }
        configuration[key] = value;
      } else if (key === 'ttlDays') {
        if (
          value !== null &&
          (typeof value !== 'number' || !Number.isFinite(value) || value <= 0)
        ) {
          return invalid('configuration.ttlDays must be a positive number or null.');
        }
        configuration[key] = value;
      } else if (key === 'maxMemoriesPerRun') {
        if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
          return invalid('configuration.maxMemoriesPerRun must be a positive integer.');
        }
        configuration[key] = value;
      } else {
        return invalid(`configuration.${key} is not a recognised memory field.`);
      }
    }
    patch.configuration = configuration;
    provided = true;
  }

  if (body['expectedRevision'] !== undefined) {
    if (
      typeof body['expectedRevision'] !== 'number' ||
      !Number.isInteger(body['expectedRevision'])
    ) {
      return invalid('expectedRevision must be an integer.');
    }
    patch.expectedRevision = body['expectedRevision'];
  }

  if (!provided) return invalid('Request must set status and/or configuration.');
  return patch;
}

/**
 * Owner-keyed wire parser registry. The Rules route resolves the stored
 * owner once and dispatches through this map instead of an owner if-chain;
 * registering a new family means adding its parser here and a handler in
 * `rule-family-handlers.ts`.
 */
export const RULE_PATCH_PARSERS = {
  guardrails: parseGuardrailRulePatch,
  diagnosis: parseDiagnosisRulePatch,
  memory: parseMemoryRulePatch,
} as const;

export type RulePatchOwner = keyof typeof RULE_PATCH_PARSERS;

export function parseRulePatch(
  owner: string,
  body: unknown,
): ParsedGuardrailRulePatch | ParsedDiagnosisRulePatch | ParsedMemoryRulePatch | Response {
  const parse = RULE_PATCH_PARSERS[owner as RulePatchOwner];
  if (!parse) return invalid(`Unsupported rule family: ${owner}.`);
  return parse(body);
}
