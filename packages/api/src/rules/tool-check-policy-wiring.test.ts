import { describe, expect, it } from 'vitest';
import { createMcpGuardrail } from '@provon/mcp/guardrail';
import type { AuthResolver } from '@provon/auth/resolver';
import type { RequestContext } from '@provon/auth/request-context';
import type { Rule, RuleFamilySettings, RuleStore, StoredRule } from '@provon/rules';
import { createEvalRoutes } from '../eval/eval-routes.js';
import { createProjectToolChecks } from '../mcp/project-tool-checks.js';
import { createRuleBackedToolCheckPolicySource } from '../mcp/tool-check-settings.js';
import { provisionProjectRules } from './builtin-rules.js';
import { RulesService } from './rules-service.js';

const PROJECT = 'wiring-project';
const DENYLIST_ID = 'provon.guard.tool-call-denylist';

/** Local in-memory RuleStore; the test exercises the real service + projections. */
class MemoryRuleStore implements RuleStore {
  private rules = new Map<string, StoredRule>();
  private family = new Map<string, RuleFamilySettings>();

  private static key(projectId: string, id: string): string {
    return `${projectId}:${id}`;
  }

  async listRules(projectId: string, filter: { owner?: string; enabled?: boolean } = {}) {
    const prefix = `${projectId}:`;
    return [...this.rules.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .map(([, entry]) => entry)
      .filter(
        (entry) =>
          (!filter.owner || entry.owner === filter.owner) &&
          (filter.enabled === undefined || entry.rule.enabled === filter.enabled),
      );
  }

  async getRule(projectId: string, ruleId: string) {
    return this.rules.get(MemoryRuleStore.key(projectId, ruleId)) ?? null;
  }

  async getRuleByKey(projectId: string, owner: string, ruleKey: string) {
    return (
      [...this.rules.entries()]
        .filter(([key]) => key.startsWith(`${projectId}:`))
        .map(([, entry]) => entry)
        .find((entry) => entry.owner === owner && entry.rule.key === ruleKey) ?? null
    );
  }

  async ensureRules(projectId: string, rules: readonly StoredRule[]) {
    for (const stored of rules) {
      const key = MemoryRuleStore.key(projectId, stored.rule.id);
      if (!this.rules.has(key)) this.rules.set(key, { ...stored, rule: { ...stored.rule } });
    }
  }

  async updateRule(
    projectId: string,
    ruleId: string,
    rule: Rule,
    options?: { expectedRevision?: number },
  ) {
    const key = MemoryRuleStore.key(projectId, ruleId);
    const current = this.rules.get(key);
    if (!current) return null;
    if (options?.expectedRevision !== undefined && options.expectedRevision !== current.revision) {
      return null;
    }
    const updated: StoredRule = {
      ...current,
      rule,
      revision: current.revision + 1,
      updatedAt: Date.now(),
    };
    this.rules.set(key, updated);
    return updated;
  }

  async listFamilySettings(projectId: string) {
    const result: Record<string, RuleFamilySettings> = {};
    for (const [key, value] of this.family) {
      if (key.startsWith(`${projectId}:`)) result[key.slice(projectId.length + 1)] = value;
    }
    return result;
  }

  async getFamilySettings(projectId: string, owner: string) {
    return this.family.get(`${projectId}:${owner}`) ?? null;
  }

  async putFamilySettings(projectId: string, owner: string, settings: RuleFamilySettings) {
    this.family.set(`${projectId}:${owner}`, settings);
    return settings;
  }

  async ensureFamilySettings(projectId: string, settings: Record<string, RuleFamilySettings>) {
    for (const [owner, value] of Object.entries(settings)) {
      const key = `${projectId}:${owner}`;
      if (!this.family.has(key)) this.family.set(key, value);
    }
  }
}

function hookAuthResolver(): AuthResolver {
  return {
    async resolve(): Promise<RequestContext> {
      return {
        organizationId: 'org_1',
        projectId: PROJECT,
        actor: {
          type: 'api_key',
          apiKeyId: 'key_1',
          apiKeyCapabilities: ['evaluations:invoke'],
          apiKeyScope: { type: 'project', orgId: 'org_1', projectId: PROJECT },
          accessState: 'active',
        },
      };
    },
  };
}

function hookEnvelope(): Record<string, unknown> {
  return {
    stage: 'tool_call_pre',
    source: 'claude',
    conversationId: 'conversation_1',
    delta: [{ id: 'msg_1', kind: 'user', source: 'root_user', text: 'Run the shell command.' }],
    toolCall: {
      callId: 'call_1',
      kind: 'shell',
      name: 'Bash',
      arguments: { command: 'ls' },
    },
    workspace: { cwd: '/repo' },
  };
}

describe('rule-backed enforcement policy reaches the synchronous execution planes', () => {
  it('exposes off posture before any enforcement rule is enabled', async () => {
    // An unprovisioned project has no rule rows at all, hence no enabled rule.
    const store = new MemoryRuleStore();
    const source = createRuleBackedToolCheckPolicySource(store);

    const policy = await source.get({ projectId: PROJECT });
    expect(policy.posture).toBe('off');
    expect(policy.rules.every((rule) => rule.enabled === false)).toBe(true);
  });

  it('provisions the secure-by-default baseline as enforce posture', async () => {
    const store = new MemoryRuleStore();
    await provisionProjectRules(store, PROJECT);
    const source = createRuleBackedToolCheckPolicySource(store);

    const policy = await source.get({ projectId: PROJECT });
    expect(policy.posture).toBe('enforce');
    expect(policy.rules.filter((rule) => rule.enabled)).toHaveLength(2);
  });

  it('lets RulesService-enabled rules block the agent-hook evaluation endpoint', async () => {
    const store = new MemoryRuleStore();
    await provisionProjectRules(store, PROJECT);
    const service = new RulesService(store);
    const source = createRuleBackedToolCheckPolicySource(store);

    const patched = await service.patchEnforcementRule(PROJECT, DENYLIST_ID, {
      enabled: true,
      config: { action: 'block', rules: [{ tool: 'Bash' }] },
    });
    expect(patched).not.toBeNull();

    const policy = await source.get({ projectId: PROJECT });
    expect(policy.posture).toBe('enforce');
    expect(policy.rules.find((rule) => rule.id === DENYLIST_ID)?.enabled).toBe(true);

    const route = createEvalRoutes({
      authResolver: hookAuthResolver(),
      toolCallPre: {
        settings: source,
        newReviewId: () => 'rev_test',
        now: () => 1_000,
      },
    });
    const response = await route.request(`/v1/projects/${PROJECT}/eval`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(hookEnvelope()),
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      status: 'completed',
      decision: 'deny',
      mode: 'enforce',
      matched: true,
      decisionSource: 'rule',
    });
  });

  it('lets the same rule back the MCP project tool checks', async () => {
    const store = new MemoryRuleStore();
    await provisionProjectRules(store, PROJECT);
    const service = new RulesService(store);
    const source = createRuleBackedToolCheckPolicySource(store);

    await service.patchEnforcementRule(PROJECT, DENYLIST_ID, {
      enabled: true,
      config: { action: 'block', rules: [{ tool: 'Bash' }] },
    });

    const checks = createProjectToolChecks({
      caller: {
        organizationId: 'org_1',
        projectId: PROJECT,
        principal: { kind: 'api_key', ref: 'key_1' },
      },
      payloadChecks: createMcpGuardrail(),
      settings: source,
    });
    const tool = {
      normalizedToolName: 'Bash',
      title: 'Bash',
      description: '',
      inputSchema: {},
    };
    await expect(checks.scanInput(tool, { command: 'ls' })).resolves.toMatchObject({
      allowed: false,
    });
  });
});
