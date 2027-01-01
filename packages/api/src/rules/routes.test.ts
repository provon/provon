import {
  SingleTenantAuthResolver,
  UnauthorizedError,
  type AuthResolver,
} from '@provon/auth/resolver';
import type { RequestContext } from '@provon/auth/request-context';
import {
  RuleRevisionConflictError,
  type Rule,
  type RuleFamilySettings,
  type RuleStore,
  type StoredRule,
} from '@provon/rules';
import { describe, expect, it } from 'vitest';
import { RulesService } from './rules-service.js';
import { createRulesRoutes } from './routes.js';
import { provisionOrganizationRules } from './builtin-rules.js';
import { RuleBackedGuideStore } from './guide-store-adapter.js';

const ORG = 'orgtest';
const PROJECT = 'protest';

class InMemoryRuleStore implements RuleStore {
  private rules = new Map<string, StoredRule>();
  private family = new Map<string, RuleFamilySettings>();

  private static key(projectId: string, id: string) {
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
    return this.rules.get(InMemoryRuleStore.key(projectId, ruleId)) ?? null;
  }

  async getRuleByKey(projectId: string, owner: string, ruleKey: string) {
    const prefix = `${projectId}:`;
    return (
      [...this.rules.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .map(([, entry]) => entry)
        .find((entry) => entry.owner === owner && entry.rule.key === ruleKey) ?? null
    );
  }

  async ensureRules(projectId: string, rules: readonly StoredRule[]) {
    for (const stored of rules) {
      const key = InMemoryRuleStore.key(projectId, stored.rule.id);
      if (!this.rules.has(key)) this.rules.set(key, { ...stored, rule: { ...stored.rule } });
    }
  }

  async updateRule(
    projectId: string,
    ruleId: string,
    rule: Rule,
    options?: { expectedRevision?: number },
  ) {
    const key = InMemoryRuleStore.key(projectId, ruleId);
    const current = this.rules.get(key);
    if (!current) return null;
    if (options?.expectedRevision !== undefined && options.expectedRevision !== current.revision) {
      throw new RuleRevisionConflictError(options.expectedRevision, current.revision);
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

  async deleteRule(projectId: string, ruleId: string) {
    return this.rules.delete(InMemoryRuleStore.key(projectId, ruleId));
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

  async ensureFamilySettings(
    projectId: string,
    settings: Readonly<Record<string, RuleFamilySettings>>,
  ) {
    for (const [owner, value] of Object.entries(settings)) {
      const key = `${projectId}:${owner}`;
      if (!this.family.has(key)) this.family.set(key, value);
    }
  }
}

async function setupApp() {
  const store = new InMemoryRuleStore();
  await provisionOrganizationRules(store, ORG);
  const app = createRulesRoutes({
    authResolver: new SingleTenantAuthResolver({ organizationId: ORG, projectId: PROJECT }),
    service: new RulesService(store),
  });
  return { app, store };
}

async function setupAppWithAuth(authResolver: AuthResolver) {
  const store = new InMemoryRuleStore();
  await provisionOrganizationRules(store, ORG);
  const app = createRulesRoutes({ authResolver, service: new RulesService(store) });
  return { app, store };
}

function apiKeyResolver(capabilities: readonly string[]): AuthResolver {
  const context: RequestContext = {
    organizationId: ORG,
    projectId: PROJECT,
    actor: {
      type: 'api_key',
      apiKeyId: 'key_1',
      apiKeyCapabilities: capabilities,
      apiKeyScope: { type: 'project', orgId: ORG, projectId: PROJECT },
      accessState: 'active',
    },
  };
  return { resolve: async () => context };
}

const unauthenticatedResolver: AuthResolver = {
  resolve: async () => {
    throw new UnauthorizedError('missing credentials');
  },
};

async function guideId(app: ReturnType<typeof createRulesRoutes>): Promise<string> {
  const doc = await (await app.request(`/v1/projects/${PROJECT}/rules`)).json();
  return doc.guide.rules.find((rule: { key: string }) => rule.key === 'file-naming').id;
}

describe('rules routes', () => {
  it('returns the unified document partitioned into enforce, guide, and learn', async () => {
    const { app } = await setupApp();
    const res = await app.request(`/v1/projects/${PROJECT}/rules`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.enforce.rules).toHaveLength(17);
    expect(body.guide.rules).toHaveLength(5);
    expect(body.learn.rules).toHaveLength(1);
    // The project-wide mode was removed; family settings start empty.
    expect(body.enforce.settings).toEqual({});
  });

  it('does not expose or schedule stored rules outside the active guide catalog', async () => {
    const { app, store } = await setupApp();
    const active = (await store.listRules(ORG, { owner: 'guide' }))[0]!;
    const prefix = `/v1/projects/${PROJECT}/rules`;
    const removed = ['safety', 'runtime-reliability'];
    await store.ensureRules(
      ORG,
      removed.map((key) => ({
        ...active,
        rule: { ...active.rule, id: `removed-${key}`, key, enabled: true },
      })),
    );

    const document = await (await app.request(prefix)).json();
    expect(document.guide.rules.map((rule: { key: string }) => rule.key).sort()).toEqual([
      'docs-structure',
      'docs-terminology',
      'file-naming',
      'required-files',
      'ui-visual',
    ]);
    const guideStore = new RuleBackedGuideStore(store);
    expect(
      (await guideStore.listGuides(ORG))
        .filter((guide) => guide.status === 'enabled')
        .map((guide) => guide.key)
        .sort(),
    ).toEqual(['docs-structure', 'docs-terminology', 'file-naming', 'required-files', 'ui-visual']);
    for (const key of removed) {
      const path = `${prefix}/removed-${key}`;
      expect((await app.request(path)).status).toBe(404);
      expect(
        (
          await app.request(path, {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ status: 'enabled' }),
          })
        ).status,
      ).toBe(404);
    }
  });

  it('patches by the full plugin id and reports revision', async () => {
    const { app } = await setupApp();
    const res = await app.request(`/v1/projects/${PROJECT}/rules/provon.guard.pii`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true, config: { action: 'block' } }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.rule.enabled).toBe(true);
    expect(body.rule.config.action).toBe('block');
    expect(body.revision).toBe(2);

    const doc = await (await app.request(`/v1/projects/${PROJECT}/rules`)).json();
    const pii = doc.enforce.rules.find((r: { id: string }) => r.id === 'provon.guard.pii');
    expect(pii.enabled).toBe(true);
  });

  it('patches a guide rule configuration', async () => {
    const { app } = await setupApp();
    const doc = await (await app.request(`/v1/projects/${PROJECT}/rules`)).json();
    const fileNaming = doc.guide.rules.find((r: { key: string }) => r.key === 'file-naming');
    const res = await app.request(`/v1/projects/${PROJECT}/rules/${fileNaming.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        configuration: { convention: 'snake-case', include: ['src/**/*.ts'] },
      }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.rule.configuration.convention).toBe('snake-case');
    expect(body.rule.configuration.include).toEqual(['src/**/*.ts']);
  });

  it('creates, renders, updates, and deletes a custom guide', async () => {
    const { app } = await setupApp();
    const created = await app.request(`/v1/projects/${PROJECT}/rules`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        owner: 'guide',
        configuration: {
          title: 'Release notes',
          instruction: 'Summarize user-visible changes.',
          include: ['docs/**/*.md'],
        },
      }),
    });
    expect(created.status).toBe(201);
    const createdBody = await created.json();
    expect(createdBody.rule).toMatchObject({
      key: 'custom',
      name: 'Release notes',
      status: 'enabled',
      configuration: {
        key: 'custom',
        title: 'Release notes',
        instruction: 'Summarize user-visible changes.',
        include: ['docs/**/*.md'],
        exclude: [],
      },
    });
    const guideId = createdBody.rule.id as string;
    expect(guideId.startsWith('gudf')).toBe(true);

    const patched = await app.request(`/v1/projects/${PROJECT}/rules/${guideId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ configuration: { instruction: 'Summarize breaking changes.' } }),
    });
    expect(patched.status).toBe(200);
    expect((await patched.json()).rule.configuration).toMatchObject({
      title: 'Release notes',
      instruction: 'Summarize breaking changes.',
      include: ['docs/**/*.md'],
    });

    const doc = await (await app.request(`/v1/projects/${PROJECT}/rules`)).json();
    expect(doc.guide.rules.map((guide: { id: string }) => guide.id)).toContain(guideId);

    const removed = await app.request(`/v1/projects/${PROJECT}/rules/${guideId}`, {
      method: 'DELETE',
    });
    expect(removed.status).toBe(204);
    const after = await (await app.request(`/v1/projects/${PROJECT}/rules`)).json();
    expect(after.guide.rules.map((guide: { id: string }) => guide.id)).not.toContain(guideId);
  });

  it('rejects creating a non-guide rule and deleting a built-in guide', async () => {
    const { app } = await setupApp();
    const invalidCreate = await app.request(`/v1/projects/${PROJECT}/rules`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ owner: 'learn', configuration: {} }),
    });
    expect(invalidCreate.status).toBe(400);

    const missingTitle = await app.request(`/v1/projects/${PROJECT}/rules`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ owner: 'guide', configuration: { instruction: 'Do it.' } }),
    });
    expect(missingTitle.status).toBe(400);

    const doc = await (await app.request(`/v1/projects/${PROJECT}/rules`)).json();
    const fileNaming = doc.guide.rules.find((r: { key: string }) => r.key === 'file-naming');
    const deleteBuiltin = await app.request(`/v1/projects/${PROJECT}/rules/${fileNaming.id}`, {
      method: 'DELETE',
    });
    expect(deleteBuiltin.status).toBe(400);
  });

  it('rejects an unsupported guardrail action with 400', async () => {
    const { app } = await setupApp();
    const res = await app.request(`/v1/projects/${PROJECT}/rules/provon.guard.pii`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ config: { action: 'nuke' } }),
    });
    expect(res.status).toBe(400);
  });

  it('rejects unknown detector categories on an enabled rule instead of silently disabling it', async () => {
    const { app, store } = await setupApp();
    const res = await app.request(`/v1/projects/${PROJECT}/rules/provon.guard.pii`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        enabled: true,
        config: { action: 'block', categories: ['email', 'typo-category'] },
      }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { code: 'INVALID_RULE_REQUEST' } });
    // The invalid write must not have persisted the enabled state.
    const stored = await store.getRule(ORG, 'provon.guard.pii');
    expect(stored?.rule.enabled).toBe(false);
  });

  it('rejects an enabled word-list rule with no terms', async () => {
    const { app } = await setupApp();
    const res = await app.request(`/v1/projects/${PROJECT}/rules/provon.guard.word-list`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true, config: { action: 'block', words: [] } }),
    });
    expect(res.status).toBe(400);
  });

  it('accepts a fully valid enabled rule configuration', async () => {
    const { app } = await setupApp();
    const res = await app.request(`/v1/projects/${PROJECT}/rules/provon.guard.pii`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        enabled: true,
        config: { action: 'block', categories: ['email', 'credit_card'] },
      }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.rule.enabled).toBe(true);
    expect(body.rule.config.categories).toEqual(['email', 'credit_card']);
  });

  it('allows an invalid draft on a disabled rule but rejects enabling it', async () => {
    const { app } = await setupApp();
    const draft = await app.request(`/v1/projects/${PROJECT}/rules/provon.guard.pii`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        enabled: false,
        config: { action: 'block', categories: ['typo-category'] },
      }),
    });
    expect(draft.status).toBe(200);

    const enable = await app.request(`/v1/projects/${PROJECT}/rules/provon.guard.pii`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });
    expect(enable.status).toBe(400);
  });

  it('returns 409 on revision mismatch', async () => {
    const { app } = await setupApp();
    const res = await app.request(`/v1/projects/${PROJECT}/rules/provon.guard.pii`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true, expectedRevision: 99 }),
    });
    expect(res.status).toBe(409);
  });

  it('updates enforce family settings and resets to defaults', async () => {
    const { app } = await setupApp();
    const put = await app.request(`/v1/projects/${PROJECT}/rules/family-settings/enforce`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ parallelChecks: true }),
    });
    expect(put.status).toBe(200);
    expect((await put.json()).settings.parallelChecks).toBe(true);

    const reset = await app.request(`/v1/projects/${PROJECT}/rules/reset`, { method: 'POST' });
    expect(reset.status).toBe(200);
    const body = await reset.json();
    expect(body.enforce.settings).toEqual({});
    const pii = body.enforce.rules.find((r: { id: string }) => r.id === 'provon.guard.pii');
    expect(pii.enabled).toBe(false);
  });

  it('returns 404 for an unknown rule', async () => {
    const { app } = await setupApp();
    const res = await app.request(`/v1/projects/${PROJECT}/rules/missing`, { method: 'GET' });
    expect(res.status).toBe(404);
  });

  describe('guide configuration validation', () => {
    async function patchFileNaming(body: unknown) {
      const { app } = await setupApp();
      const ruleId = await guideId(app);
      return app.request(`/v1/projects/${PROJECT}/rules/${ruleId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    }

    it('rejects a non-array include value instead of splitting it into characters', async () => {
      const res = await patchFileNaming({ configuration: { include: 'src/**/*.ts' } });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: { code: 'INVALID_RULE_REQUEST' } });
    });

    it('rejects non-string include entries', async () => {
      const res = await patchFileNaming({ configuration: { include: ['src/**/*.ts', 42] } });
      expect(res.status).toBe(400);
    });

    it('rejects an unknown naming convention', async () => {
      const res = await patchFileNaming({ configuration: { convention: 'bogus-case' } });
      expect(res.status).toBe(400);
    });

    it('rejects the regex convention without a regex pattern', async () => {
      const res = await patchFileNaming({ configuration: { convention: 'regex' } });
      expect(res.status).toBe(400);
    });

    it('rejects an invalid regex pattern', async () => {
      const res = await patchFileNaming({ configuration: { regex: '[' } });
      expect(res.status).toBe(400);
    });

    it('rejects an empty PATCH body', async () => {
      const res = await patchFileNaming({});
      expect(res.status).toBe(400);
    });

    it('accepts a valid partial configuration and persists it', async () => {
      const { app, store } = await setupApp();
      const ruleId = await guideId(app);
      const res = await app.request(`/v1/projects/${PROJECT}/rules/${ruleId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ configuration: { exclude: ['**/*.snap'] } }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.rule.configuration.exclude).toEqual(['**/*.snap']);
      const stored = await store.getRule(ORG, ruleId);
      expect(stored?.rule.adjudication.failPolicy).toBe('skip');
      expect(stored?.rule.actions).toEqual([]);
    });
  });

  describe('authorization', () => {
    it('returns 403 for an API key without rules:read on GET', async () => {
      const { app } = await setupAppWithAuth(apiKeyResolver(['telemetry:read']));
      const res = await app.request(`/v1/projects/${PROJECT}/rules`);
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ error: { code: 'FORBIDDEN' } });
    });

    it('returns 200 for an API key with rules:read on GET', async () => {
      const { app } = await setupAppWithAuth(apiKeyResolver(['rules:read']));
      const res = await app.request(`/v1/projects/${PROJECT}/rules`);
      expect(res.status).toBe(200);
    });

    it('returns 403 for an API key with only rules:read on PATCH', async () => {
      const { app } = await setupAppWithAuth(apiKeyResolver(['rules:read']));
      const res = await app.request(`/v1/projects/${PROJECT}/rules/provon.guard.pii`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled: true }),
      });
      expect(res.status).toBe(403);
    });

    it('returns 403 for an API key without rules:write on family settings PUT', async () => {
      const { app } = await setupAppWithAuth(apiKeyResolver(['rules:read']));
      const res = await app.request(`/v1/projects/${PROJECT}/rules/family-settings/enforce`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode: 'audit' }),
      });
      expect(res.status).toBe(403);
    });

    it('returns 403 for an API key without rules:write on reset', async () => {
      const { app } = await setupAppWithAuth(apiKeyResolver(['rules:read']));
      const res = await app.request(`/v1/projects/${PROJECT}/rules/reset`, { method: 'POST' });
      expect(res.status).toBe(403);
    });

    it('returns 401 when no authenticated context resolves', async () => {
      const { app } = await setupAppWithAuth(unauthenticatedResolver);
      const res = await app.request(`/v1/projects/${PROJECT}/rules`);
      expect(res.status).toBe(401);
      expect(await res.json()).toMatchObject({ error: { code: 'UNAUTHORIZED' } });
    });
  });
});
