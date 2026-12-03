import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = readFileSync(resolve(__dirname, 'TopNav.svelte'), 'utf8');

describe('TopNav account menu placement', () => {
  it('shows the account menu in the top bar only in launcher layout', () => {
    expect(source.match(/<AccountMenu/g)).toHaveLength(1);
    expect(source).toMatch(/\{#if layout === 'launcher'\}[\s\S]*<AccountMenu/);
  });
});
