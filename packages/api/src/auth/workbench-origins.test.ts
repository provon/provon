import { describe, expect, it } from 'vitest';
import { parseWorkbenchOrigins } from './workbench-origins.js';

describe('parseWorkbenchOrigins', () => {
  it('normalizes, deduplicates, and filters configured origins', () => {
    expect(
      parseWorkbenchOrigins(
        ' http://127.0.0.1:3000/path,invalid,data:text/plain,test,http://127.0.0.1:3000,https://app.example.test ',
      ),
    ).toEqual(['http://127.0.0.1:3000', 'https://app.example.test']);
  });
});
