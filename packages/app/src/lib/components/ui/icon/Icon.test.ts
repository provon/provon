import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = readFileSync(resolve(__dirname, 'Icon.svelte'), 'utf8');

describe('Icon component rendering', () => {
  it('renders component icons through a capitalized dynamic component', () => {
    expect(source).toContain('{@const IconComponent = icon}');
    expect(source).toContain('<IconComponent class={className} />');
    expect(source).not.toMatch(/<icon(?:\s|>)/);
  });

  it('renders asset icons as images or current-color masks', () => {
    expect(source).toContain("icon.mode === 'mask'");
    expect(source).toContain('mask: url(${icon.href})');
    expect(source).toContain('<img src={icon.href}');
  });
});
