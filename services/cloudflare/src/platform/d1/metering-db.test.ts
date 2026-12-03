import { describe, expect, it } from 'vitest';
import { createWorkerMeteringDb } from './metering-db.js';

describe('createWorkerMeteringDb', () => {
  it('requires the dedicated metering binding', () => {
    expect(() => createWorkerMeteringDb({})).toThrow('Missing required config: PROVON_METERING_DB');
  });

  it('creates the store without importing a runtime SDK into metering-store', () => {
    const db = createWorkerMeteringDb({ PROVON_METERING_DB: {} as D1Database });

    expect(db).toBeDefined();
  });

  it('rejects reusing the metadata binding', () => {
    const database = {} as D1Database;

    expect(() =>
      createWorkerMeteringDb({
        PROVON_META_DB: database,
        PROVON_METERING_DB: database,
      }),
    ).toThrow('PROVON_METERING_DB must be different from PROVON_META_DB');
  });
});
