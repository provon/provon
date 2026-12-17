import { describe, expect, it } from 'vitest';
import { demoD1CountQuery, SEED_TABLE_INSERT_ORDER } from './remote-database.js';

describe('demo remote D1 table mapping', () => {
  it('inserts the unified rules tables and no longer references diagnostic_rules', () => {
    expect(SEED_TABLE_INSERT_ORDER).toContain('rules');
    expect(SEED_TABLE_INSERT_ORDER).toContain('rule_family_settings');
    expect(SEED_TABLE_INSERT_ORDER).not.toContain('diagnostic_rules');
    // Rules depend on projects, so they must be ordered after it.
    expect(SEED_TABLE_INSERT_ORDER.indexOf('projects')).toBeLessThan(
      SEED_TABLE_INSERT_ORDER.indexOf('rules'),
    );
  });

  it('verifies counts against the unified rules tables', () => {
    const query = demoD1CountQuery();
    expect(query).toContain('FROM rules) AS rules');
    expect(query).toContain('FROM rule_family_settings) AS rule_family_settings');
    expect(query).not.toContain('diagnostic_rules');
  });
});
