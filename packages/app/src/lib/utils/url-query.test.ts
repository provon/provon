import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SOURCE_PATH = resolve(__dirname, 'url-query.ts');
const source = readFileSync(SOURCE_PATH, 'utf8');

describe('URL query history integration', () => {
  it('updates shallow-routing state through SvelteKit', () => {
    expect(source).toContain("import { replaceState } from '$app/navigation';");
    expect(source).toContain('replaceState(nextUrl, {});');
    expect(source).not.toMatch(/(?:window\.)?history\.(?:pushState|replaceState)\s*\(/);
  });
});
