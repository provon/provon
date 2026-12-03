import { describe, expect, it } from 'vitest';
import { createWorkerMetaDb } from './meta-db.js';

/**
 * The bundle-size constraint this factory exists to enforce — that the Worker
 * never imports the full meta-store schema barrel — is checked by the
 * `worker-d1-meta-db-schema` rule in `scripts/checks/cross-package-imports.ts`.
 * It lives there because it is a rule about imports, and because asserting it
 * here previously meant reading this file's own source as a string.
 */
describe('createWorkerMetaDb relational query schema', () => {
  it('includes AuthJS query tables used by the Worker API runtime', () => {
    const db = createWorkerMetaDb({ PROVON_META_DB: {} as D1Database });

    expect(db.query.users.findFirst).toBeTypeOf('function');
    expect(db.query.projects.findFirst).toBeTypeOf('function');
    expect(db.query.authAccounts.findFirst).toBeTypeOf('function');
  });

  it('rejects a missing D1 binding rather than yielding an unusable handle', () => {
    expect(() => createWorkerMetaDb({})).toThrow(/PROVON_META_DB/);
  });
});
