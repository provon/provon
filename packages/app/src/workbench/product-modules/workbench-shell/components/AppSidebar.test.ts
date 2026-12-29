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

  it('marks the primary action active on its own route', () => {
    expect(source).toContain('primaryActive');
    expect(source).toContain("aria-current={primaryActive ? 'page' : undefined}");
  });

  it('renders the task list below the navigation list and above the footer', () => {
    expect(source).toContain('{@render taskList?.()}');
    expect(source.indexOf('{@render taskList?.()}')).toBeGreaterThan(
      source.indexOf('{#each navigation as item (item.id)}'),
    );
    expect(source.indexOf('{@render taskList?.()}')).toBeLessThan(
      source.indexOf('<Sidebar.Footer>'),
    );
  });
});

describe('AppSidebar header', () => {
  it('places the project switcher and sidebar collapse trigger in the header', () => {
    const header = source.slice(
      source.indexOf('<Sidebar.Header'),
      source.indexOf('<Sidebar.Content>'),
    );
    expect(header).toContain('{@render workspaceSwitcher?.()}');
    expect(header).toContain('<Sidebar.Trigger');
    expect(header).not.toContain('NavigationLayoutSwitch');
  });
});

describe('AppSidebar footer', () => {
  it('places the account menu, footer actions and setup card in the footer', () => {
    const footer = source.slice(source.indexOf('<Sidebar.Footer>'));
    expect(footer).toContain('{@render setupCard?.()}');
    expect(footer).toContain('<AccountMenu');
    expect(footer).toContain('organizationSwitcher={accountOrganizationSwitcher}');
    expect(footer).toContain('{@render footerActions?.()}');
    expect(footer).not.toContain('variant="sidebar"');
  });

  it('places the update status pill above the account row', () => {
    expect(source).toContain('<DesktopUpdateIndicator />');
    expect(source.indexOf('<DesktopUpdateIndicator')).toBeGreaterThan(
      source.indexOf('<Sidebar.Footer>'),
    );
    expect(source.indexOf('<DesktopUpdateIndicator')).toBeLessThan(source.indexOf('<AccountMenu'));
  });
});

describe('AppSidebar desktop window chrome', () => {
  it('marks the sidebar header as a window drag row', () => {
    expect(source).toContain('<Sidebar.Header data-window-drag');
  });
});
