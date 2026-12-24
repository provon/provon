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

describe('TopNav desktop window chrome', () => {
  it('marks the top bar as a draggable desktop row and records its layout', () => {
    expect(source).toMatch(/<header\s+data-window-drag\s+data-layout=\{layout\}/);
  });
});

describe('TopNav desktop agent manager entry', () => {
  it('surfaces the Agents chip in the right action cluster like the Findings trackers chip', () => {
    const rightCluster = source.slice(
      source.indexOf('<!-- Right: actions'),
      source.indexOf("{#if layout === 'launcher' && hasLauncherItems}"),
    );
    expect(rightCluster).toContain('<AgentsToolbarChip />');
  });
});

describe('TopNav desktop update surfaces', () => {
  it('shows the update pill beside the launcher account menu', () => {
    expect(source).toMatch(
      /\{#if layout === 'launcher'\}[\s\S]*<DesktopUpdateIndicator variant="topbar" \/>\s*<AccountMenu/,
    );
  });

  it('carries the collapsed update badge on the sidebar toggle', () => {
    expect(source).toContain('<SidebarTrigger class="relative size-9">');
    expect(source).toContain('{#snippet badge()}');
    expect(source).toContain('<DesktopUpdateBadge />');
  });
});
