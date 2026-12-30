import { renderCheckContext, renderCheckSkill } from '@provon/checks/rules/context';
import type { CheckRule } from '@provon/checks/rules/definitions';
import type { CheckRuleStore } from '@provon/checks/rules/store';

export interface CheckServiceOptions {
  checkRuleStore: CheckRuleStore;
}

export interface CheckContext {
  /** Enabled check rules delivered to the agent. */
  rules: CheckRule[];
  /** Bounded session-context block, or null when no enabled rule is actionable. */
  context: string | null;
  /** Markdown skill document rendering the same rules, or null. */
  skill: string | null;
}

/**
 * Renders the project's enabled check rules as agent context and a skill
 * document. The agent decides which rules apply to its current task; Provon
 * does not evaluate work or collect check results.
 */
export class CheckService {
  constructor(private readonly opts: CheckServiceOptions) {}

  /** Enabled rules rendered as the session context and skill agents consume. */
  async getContext(projectId: string): Promise<CheckContext> {
    await this.opts.checkRuleStore.ensureProject(projectId);
    const rules = (await this.opts.checkRuleStore.listRules(projectId)).filter(
      (rule) => rule.status === 'enabled',
    );
    return {
      rules,
      context: renderCheckContext(rules),
      skill: renderCheckSkill(rules),
    };
  }
}
