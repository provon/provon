import { ACTION_VERBS, type PolicyAction, type UnrecognizedAction } from './rule.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Coerces an untrusted action value into the action union. Known verbs pass
 * through without structural validation (the API boundary owns schema
 * validation); unknown verbs are wrapped as {@link UnrecognizedAction} with
 * their raw payload preserved. A value without a string verb is preserved as
 * an unparseable action rather than thrown away.
 */
export function coerceAction(value: unknown): PolicyAction {
  if (!isRecord(value)) {
    return { verb: '', raw: { value } };
  }
  const verb = typeof value.verb === 'string' ? value.verb : '';
  if ((ACTION_VERBS as readonly string[]).includes(verb)) {
    return value as unknown as PolicyAction;
  }
  const unrecognized: UnrecognizedAction = { verb, raw: { ...value } };
  return unrecognized;
}
