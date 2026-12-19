import { describe, expect, it } from 'vitest';
import { ApiClient } from './client';
import { ApiError } from './errors';
import {
  getRule,
  getRulesDocument,
  isRulesRevisionConflict,
  listRules,
  patchMemoryRule,
  patchRule,
  resetRules,
  saveGuardrailSettings,
} from './rules';

interface RecordedCall {
  url: string;
  method: string | undefined;
  body: unknown;
}

function recorder(body: unknown = {}) {
  const calls: RecordedCall[] = [];
  const fetchImpl = (async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method, body: init?.body });
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  return { calls, fetchImpl };
}

const document = {
  guardrails: {
    settings: {},
    rules: [{ id: 'provon.guard.pii', enabled: false, config: { action: 'transform' } }],
  },
  diagnosis: {
    rules: [
      {
        id: 'dgrl_runtime',
        key: 'runtime-reliability',
        name: 'Runtime reliability',
        description: '',
        status: 'enabled',
        categoryKeys: ['runtime-interruption'],
        configuration: {
          keywords: [],
          minSignalScore: 0.25,
          minDiagnosticConfidence: 0.5,
          reviewerDiscoveryPolicy: 'candidates_only',
          reviewModel: null,
        },
      },
    ],
  },
  memory: {
    rules: [
      {
        id: 'memrl_user_preferences',
        key: 'user-preferences',
        name: 'User preferences',
        description: '',
        status: 'disabled',
        configuration: {
          keywords: [],
          kinds: ['user_preference'],
          focus: [],
          extractionModel: null,
          minConfidence: 0.6,
          ttlDays: null,
          maxMemoriesPerRun: 20,
        },
      },
    ],
  },
};

describe('unified rules client', () => {
  it('loads the document and projects family lists', async () => {
    const { calls, fetchImpl } = recorder(document);
    const client = new ApiClient({ fetch: fetchImpl }).withProject('p 1');

    await expect(getRulesDocument(client)).resolves.toEqual(document);
    await expect(listRules(client, 'guardrails')).resolves.toEqual(document.guardrails.rules);
    await expect(listRules(client, 'diagnosis')).resolves.toEqual(document.diagnosis.rules);
    await expect(listRules(client, 'memory')).resolves.toEqual(document.memory.rules);
    await expect(listRules(client)).resolves.toEqual(document);
    expect(calls.map((call) => call.url)).toEqual([
      '/v1/projects/p%201/rules',
      '/v1/projects/p%201/rules',
      '/v1/projects/p%201/rules',
      '/v1/projects/p%201/rules',
      '/v1/projects/p%201/rules',
    ]);
    expect(calls.every((call) => call.method === 'GET')).toBe(true);
  });

  it('patches a memory rule with status and configuration', async () => {
    const result = { revision: 4, rule: document.memory.rules[0] };
    const { calls, fetchImpl } = recorder(result);
    const client = new ApiClient({ fetch: fetchImpl }).withProject('p1');

    await patchMemoryRule(client, 'memrl_user_preferences', {
      status: 'enabled',
      configuration: { minConfidence: 0.8 },
    });
    expect(calls[0]).toMatchObject({
      method: 'PATCH',
      url: '/v1/projects/p1/rules/memrl_user_preferences',
      body: JSON.stringify({ status: 'enabled', configuration: { minConfidence: 0.8 } }),
    });
  });

  it('gets one rule by encoded full plugin id', async () => {
    const view = { owner: 'guardrails', revision: 3, rule: document.guardrails.rules[0] };
    const { calls, fetchImpl } = recorder(view);
    const client = new ApiClient({ fetch: fetchImpl }).withProject('p1');

    await getRule(client, 'provon.guard.pii');
    expect(calls[0]).toMatchObject({
      method: 'GET',
      url: '/v1/projects/p1/rules/provon.guard.pii',
    });
  });

  it('patches a rule with its native family body and revision', async () => {
    const result = { revision: 2, rule: document.guardrails.rules[0] };
    const { calls, fetchImpl } = recorder(result);
    const client = new ApiClient({ fetch: fetchImpl }).withProject('p1');

    await patchRule(client, 'provon.guard.pii', {
      enabled: true,
      config: { action: 'block' },
      expectedRevision: 1,
    });
    expect(calls[0]).toMatchObject({
      method: 'PATCH',
      url: '/v1/projects/p1/rules/provon.guard.pii',
      body: JSON.stringify({
        enabled: true,
        config: { action: 'block' },
        expectedRevision: 1,
      }),
    });
  });

  it('saves guardrails family settings and resets the document', async () => {
    const settings = { parallelChecks: true };
    const settingsRecorder = recorder({ owner: 'guardrails', settings });
    const settingsClient = new ApiClient({ fetch: settingsRecorder.fetchImpl }).withProject('p1');
    await saveGuardrailSettings(settingsClient, settings);
    expect(settingsRecorder.calls[0]).toMatchObject({
      method: 'PUT',
      url: '/v1/projects/p1/rules/family-settings/guardrails',
      body: JSON.stringify(settings),
    });

    const resetRecorder = recorder(document);
    const resetClient = new ApiClient({ fetch: resetRecorder.fetchImpl }).withProject('p1');
    await resetRules(resetClient);
    expect(resetRecorder.calls[0]).toMatchObject({
      method: 'POST',
      url: '/v1/projects/p1/rules/reset',
    });
  });

  it('recognizes the revision-conflict error code', () => {
    const conflict = new ApiError('Conflict', { status: 409, code: 'RULE_REVISION_CONFLICT' });
    expect(isRulesRevisionConflict(conflict)).toBe(true);
    expect(isRulesRevisionConflict(new Error('boom'))).toBe(false);
  });
});
