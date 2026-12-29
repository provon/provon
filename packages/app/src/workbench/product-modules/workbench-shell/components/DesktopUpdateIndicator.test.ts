import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = readFileSync(resolve(__dirname, 'DesktopUpdateIndicator.svelte'), 'utf8');

describe('DesktopUpdateIndicator', () => {
  it('reads the shared desktop update source and delegates clicks to the host bridge', () => {
    expect(source).toContain('desktopUpdateSource()');
    expect(source).toContain('updateIndicatorCopy(source)');
    expect(source).toContain('await source.open()');
  });

  it('renders one pill with state-specific icon, progress and disabled semantics', () => {
    expect(source).toContain("copy.icon === 'error'");
    expect(source).toContain("copy.icon === 'spinner'");
    expect(source).toContain('motion-safe:animate-spin');
    expect(source).toContain('aria-disabled={copy.disabled}');
    expect(source).toContain('copy.progress &&');
    expect(source).toContain('aria-label={copy.label}');
    expect(source).toContain('{copy.detail}');
  });

  it('renders full width in the sidebar footer and opens its tooltip above', () => {
    expect(source).toContain('w-full');
    expect(source).toContain('side="top"');
    expect(source).not.toContain("variant?: 'sidebar' | 'topbar'");
  });
});
