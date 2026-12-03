import type { IncomingMessage } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import {
  WORKBENCH_API_FETCH_PROPERTY,
  type WorkbenchApiFetchBinding,
} from '@provon/api/auth/workbench-bridge';
import { attachWorkbenchRuntime, isIncomingApiOwnedRequest } from './workbench-handler.js';

describe('Node Workbench handler boundary', () => {
  it.each([
    '/healthz',
    '/v1',
    '/v1/traces',
    '/gateway/v1',
    '/gateway/v1/chat/completions',
    '/v1/projects/project_1',
    '/auth',
    '/auth/session',
    '/_workspace/session',
  ])('owns %s as an API pathname', (pathname) => {
    expect(isIncomingApiOwnedRequest({ url: pathname } as IncomingMessage)).toBe(true);
  });

  it.each(['/', '/metrics', '/login', '/api/v2/projects', '/healthz/extra'])(
    'leaves %s to the Workbench handler',
    (pathname) => {
      expect(isIncomingApiOwnedRequest({ url: pathname } as IncomingMessage)).toBe(false);
    },
  );

  it('attaches the API fetch binding to the Node request carrier', async () => {
    const request = {} as IncomingMessage;
    const binding: WorkbenchApiFetchBinding = {
      fetch: vi.fn(async () => new Response('api')),
    };

    attachWorkbenchRuntime(request, binding);

    const attached = (
      request as IncomingMessage & {
        [WORKBENCH_API_FETCH_PROPERTY]?: WorkbenchApiFetchBinding;
      }
    )[WORKBENCH_API_FETCH_PROPERTY];
    expect(attached).toBe(binding);
    expect(
      await (await attached!.fetch(new Request('http://localhost/_workspace/session'))).text(),
    ).toBe('api');
  });
});
