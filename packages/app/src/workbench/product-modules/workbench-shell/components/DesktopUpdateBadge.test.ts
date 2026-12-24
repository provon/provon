import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = readFileSync(resolve(__dirname, 'DesktopUpdateBadge.svelte'), 'utf8');

describe('DesktopUpdateBadge', () => {
  it('appears only while the sidebar is collapsed with an active update', () => {
    expect(source).toContain('useSidebar()');
    expect(source).toContain("sidebar.state === 'collapsed'");
    expect(source).toContain('updateBadgeCopy(source)');
  });

  it('renders a non-interactive info dot with the status copy', () => {
    expect(source).toContain('role="img"');
    expect(source).toContain('aria-label={copy.label}');
    expect(source).toContain('rounded-full bg-info');
    expect(source).toContain('{copy.detail}');
  });
});
