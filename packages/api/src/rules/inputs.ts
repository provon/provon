import { jsonErrorResponse } from '../http/hono/responses.js';
import { isRecord } from '../http/request/payload.js';

/**
 * Strict wire validation for the unified Rules write boundary. The service
 * merges a check patch over the stored configuration and normalizes it per
 * rule key; this parser validates the patch envelope so malformed input is
 * rejected with 400 instead of being silently coerced.
 */

export interface ParsedCheckRulePatch {
  status?: 'enabled' | 'disabled';
  configuration?: Record<string, unknown>;
  expectedRevision?: number;
}

function invalid(message: string): Response {
  return jsonErrorResponse(400, 'INVALID_RULE_REQUEST', message);
}

/** Validates a PATCH body addressed at a check rule. */
export function parseCheckRulePatch(body: unknown): ParsedCheckRulePatch | Response {
  if (!isRecord(body)) return invalid('Request body must be a JSON object.');

  const patch: ParsedCheckRulePatch = {};
  let provided = false;

  if (body['status'] !== undefined) {
    if (body['status'] !== 'enabled' && body['status'] !== 'disabled') {
      return invalid("status must be 'enabled' or 'disabled'.");
    }
    patch.status = body['status'];
    provided = true;
  }

  if (body['configuration'] !== undefined) {
    if (!isRecord(body['configuration'])) {
      return invalid('configuration must be an object.');
    }
    patch.configuration = body['configuration'];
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

/** Validates a PATCH body addressed at the memory policy. */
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
      if (key === 'focusPoints') {
        if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
          return invalid('configuration.focusPoints must be an array of strings.');
        }
        configuration[key] = value;
      } else if (key === 'extractionModel') {
        if (value !== null && typeof value !== 'string') {
          return invalid(`configuration.${key} must be a string or null.`);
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
  checks: parseCheckRulePatch,
  memory: parseMemoryRulePatch,
} as const;

export type RulePatchOwner = keyof typeof RULE_PATCH_PARSERS;

export function parseRulePatch(
  owner: string,
  body: unknown,
): ParsedGuardrailRulePatch | ParsedCheckRulePatch | ParsedMemoryRulePatch | Response {
  const parse = RULE_PATCH_PARSERS[owner as RulePatchOwner];
  if (!parse) return invalid(`Unsupported rule family: ${owner}.`);
  return parse(body);
}
