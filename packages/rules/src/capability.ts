import type { ActionVerb, Trigger } from './rule.js';

/**
 * A capability describes one executable binding: which triggers it runs on and
 * which action verbs/targets it can consume. Capabilities are registered by the
 * composition root with concrete executors; this package only defines the shape
 * and resolves rules against a supplied registry.
 */

export interface ActionCapability {
  verb: ActionVerb;
  /**
   * Targets this binding owns for verbs that carry a target. Absent or empty
   * means the verb is accepted without target restriction.
   */
  targets?: readonly string[];
}

export interface RuleCapability {
  /** Unique binding identifier, for example a concrete executor name. */
  bindingId: string;
  /**
   * Open ownership label used for storage routing and UI grouping only. The
   * neutral rule contract never reads this field.
   */
  owner: string;
  triggers: readonly Trigger[];
  actions: readonly ActionCapability[];
  /**
   * Synchronous bindings sit on a request/tool path with a deadline and must
   * honor fail-closed adjudication; asynchronous bindings run after settlement.
   */
  synchronous: boolean;
}
