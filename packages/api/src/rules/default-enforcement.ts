/**
 * Secure-by-default enforcement for newly provisioned projects.
 *
 * The catalog seeds every plugin disabled so the product never blocks on an
 * untrusted default. A small, high-precision subset is enabled out of the box:
 * deterministic checks with near-zero false positives that protect against the
 * highest-impact, irreversible agent actions. Model-backed / semantic rules
 * stay audit-or-off because they need a model and carry false-positive cost.
 *
 * Only NEW projects receive these rows (`ensureRules` never overwrites an
 * existing project). Owners can disable or extend every rule in the Rules
 * Workbench; the baseline denylist is an editable floor, not a complete shell
 * parser.
 */

export interface DefaultEnforcementSeed {
  enabled: boolean;
  config?: Record<string, unknown>;
}

const DENYLIST_ID = 'provon.guard.tool-call-denylist';
const SECRET_LEAK_ID = 'provon.guard.secret-leak';

/**
 * Catastrophic-command floor for the tool-call denylist. The rule uses the
 * denylist's shell-aware operator rather than literal suffixes: it understands
 * separators, wrappers, flag order, root path aliases and argv arrays while
 * keeping ordinary commands such as `echo rm -rf /` out of the baseline.
 */
export function baselineDangerousCommandRules(): readonly Record<string, unknown>[] {
  return [
    {
      id: 'baseline.shell-catastrophic',
      toolPattern: '*',
      op: 'shell_dangerous',
      category: 'destructive_command',
      reason:
        'Recursive root deletion, filesystem formatting, block-device writes, or a fork bomb.',
    },
  ];
}

/** Plugin id -> seed applied when a project's enforcement rules are created. */
function defaultEnforcementSeeds(): Readonly<Record<string, DefaultEnforcementSeed>> {
  return {
    [SECRET_LEAK_ID]: { enabled: true, config: { action: 'block' } },
    [DENYLIST_ID]: {
      enabled: true,
      config: {
        action: 'block',
        rules: baselineDangerousCommandRules().map((rule) => ({ ...rule })),
      },
    },
  };
}

/**
 * Builds the per-plugin seed for the whole catalog. Every plugin is present;
 * only the curated high-precision set is enabled.
 */
export function enforcementSeedFor(pluginId: string): DefaultEnforcementSeed {
  return defaultEnforcementSeeds()[pluginId] ?? { enabled: false };
}
