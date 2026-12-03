import { describe, expect, it } from 'vitest';
import { statementExpectsRows } from './sql-executor.js';

describe('D1 SqlExecutor statement routing', () => {
  it('uses row-returning execution for read queries', () => {
    expect(statementExpectsRows('select * from users')).toBe(true);
    expect(statementExpectsRows('  PRAGMA table_info(users)')).toBe(true);
    expect(statementExpectsRows('WITH recent AS (SELECT 1) SELECT * FROM recent')).toBe(true);
  });

  it('uses row-returning execution for mutating statements with RETURNING', () => {
    expect(statementExpectsRows('INSERT INTO jobs(id) VALUES (?) RETURNING id')).toBe(true);
    expect(statementExpectsRows('update jobs set attempts = attempts + 1 returning *')).toBe(true);
    expect(statementExpectsRows('DELETE FROM jobs WHERE id = ? RETURNING id')).toBe(true);
  });

  it('uses non-returning execution for plain mutations', () => {
    expect(statementExpectsRows('insert into jobs(id) values (?)')).toBe(false);
    expect(statementExpectsRows('UPDATE jobs SET attempts = attempts + 1')).toBe(false);
    expect(statementExpectsRows('delete from jobs where id = ?')).toBe(false);
  });
});
