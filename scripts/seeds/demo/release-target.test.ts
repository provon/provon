import { describe, expect, it } from 'vitest';

import { assertDemoReleaseTarget } from './release-target.js';

describe('Demo seed release guard', () => {
  it('accepts only the Demo profile and Demo-prefixed D1 bindings', () => {
    expect(() =>
      assertDemoReleaseTarget({
        profile: 'demo',
        databases: [{ name: 'provon-demo-meta', id: 'meta-id' }],
      }),
    ).not.toThrow();
  });

  it('refuses SaaS or unprofiled release targets before any SQL is built', () => {
    expect(() =>
      assertDemoReleaseTarget({ profile: 'saas', databases: [{ name: 'provon-meta', id: 'id' }] }),
    ).toThrow(/release profile/);
    expect(() =>
      assertDemoReleaseTarget({
        profile: 'demo',
        databases: [{ name: 'provon-meta', id: 'id' }],
      }),
    ).toThrow(/non-Demo database/);
  });
});
