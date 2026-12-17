import { describe, expect, it } from 'vitest';
import { ApiClient } from './client';
import { ApiError } from './errors';
import {
  getRule,
  getRulesDocument,
  isRulesRevisionConflict,
  listRules,
  patchRule,
  resetRules,
  saveEnforcementSettings,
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
  enforcement: {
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
};

describe('unified rules client', () => {
  it('loads the document and projects family lists', async () => {
    const { calls, fetchImpl } = recorder(document);
    const client = new ApiClient({ fetch: fetchImpl }).withProject('p 1');

    await expect(getRulesDocument(client)).resolves.toEqual(document);
    await expect(listRules(client, 'enforcement')).resolves.toEqual(document.enforcement.rules);
    await expect(listRules(client, 'diagnosis')).resolves.toEqual(document.diagnosis.rules);
    await expect(listRules(client)).resolves.toEqual(document);
    expect(calls.map((call) => call.url)).toEqual([
      '/v1/projects/p%201/rules',
      '/v1/projects/p%201/rules',
      '/v1/projects/p%201/rules',
      '/v1/projects/p%201/rules',
    ]);
    expect(calls.every((call) => call.method === 'GET')).toBe(true);
  });

  it('gets one rule by encoded full plugin id', async () => {
    const view = { owner: 'enforcement', revision: 3, rule: document.enforcement.rules[0] };
    const { calls, fetchImpl } = recorder(view);
    const client = new ApiClient({ fetch: fetchImpl }).withProject('p1');

    await getRule(client, 'provon.guard.pii');
    expect(calls[0]).toMatchObject({
      method: 'GET',
      url: '/v1/projects/p1/rules/provon.guard.pii',
    });
  });

  it('patches a rule with its native family body and revision', async () => {
    const result = { revision: 2, rule: document.enforcement.rules[0] };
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

  it('saves enforcement family settings and resets the document', async () => {
    const settings = { parallelChecks: true };
    const settingsRecorder = recorder({ owner: 'enforcement', settings });
    const settingsClient = new ApiClient({ fetch: settingsRecorder.fetchImpl }).withProject('p1');
    await saveEnforcementSettings(settingsClient, settings);
    expect(settingsRecorder.calls[0]).toMatchObject({
      method: 'PUT',
      url: '/v1/projects/p1/rules/family-settings/enforcement',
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
