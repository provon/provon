import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = readFileSync(resolve(__dirname, 'AppSidebar.svelte'), 'utf8');

describe('AppSidebar navigation', () => {
  it('renders one flat menu without section labels', () => {
    expect(source).toContain('{#each navigation as item (item.id)}');
    expect(source).not.toContain('Sidebar.GroupLabel');
  });

  it('pins the primary action above the navigation list', () => {
    expect(source).toContain('{#if primaryAction}');
    expect(source.indexOf('{#if primaryAction}')).toBeLessThan(
      source.indexOf('{#each navigation as item (item.id)}'),
    );
  });
});

describe('AppSidebar account menu', () => {
  it('places the account menu in the sidebar footer', () => {
    expect(source).toContain('<Sidebar.Footer>');
    expect(source).toContain('<AccountMenu');
    expect(source).toContain('variant="sidebar"');
    expect(source).not.toContain('NavigationLayoutSwitch');
  });
});

describe('AppSidebar desktop window chrome', () => {
  it('marks the sidebar header as a window drag row', () => {
    expect(source).toContain('<Sidebar.Header data-window-drag>');
  });
});

describe('AppSidebar desktop update indicator', () => {
  it('places the update status pill above the account row', () => {
    expect(source).toContain('<DesktopUpdateIndicator variant="sidebar" />');
    expect(source.indexOf('<DesktopUpdateIndicator')).toBeGreaterThan(
      source.indexOf('<Sidebar.Footer>'),
    );
    expect(source.indexOf('<DesktopUpdateIndicator')).toBeLessThan(source.indexOf('<AccountMenu'));
  });
});
