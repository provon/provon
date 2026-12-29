import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = readFileSync(resolve(__dirname, 'AccountMenu.svelte'), 'utf8');

describe('AccountMenu extension', () => {
  it('renders lifecycle-only extensions inside the menu', () => {
    const extensionBlock = source.match(
      /\{#if accountMenuExtensionEnabled\}([\s\S]*?)\{\/if\}/,
    )?.[1];
    expect(extensionBlock).toContain('<AccountMenuExtension />');
  });
});

describe('AccountMenu grouping', () => {
  it('places help and sign-out after settings without coupling sign-out to account settings', () => {
    expect(source.indexOf('{#each settingsMenuGroups')).toBeLessThan(
      source.indexOf('aria-label="Help and session"'),
    );
    expect(source).toContain("group.id === 'account' ? 'Settings' : 'Workspace settings'");
    expect(source).not.toContain("authActionsEnabled && group.id === 'account'");
    expect(source).toContain('disabled={signOutPending} onSelect={() => void signOut()}');
    expect(source.match(/>Docs</g)).toHaveLength(1);
  });

  it('links to the marketing site below Docs', () => {
    expect(source).toContain("window.open('https://provon.dev/', '_blank', 'noopener,noreferrer')");
    expect(source.indexOf('>Docs<')).toBeLessThan(source.indexOf('>Home<'));
    expect(source.indexOf('>Home<')).toBeLessThan(source.indexOf('Log out'));
  });
});

describe('AccountMenu shortcuts', () => {
  it('renders a shortcut hint only when the item declares one', () => {
    expect(source).toContain('{#if item.shortcut}');
    expect(source).not.toContain('{#if item.settings}');
  });
});

describe('AccountMenu placement', () => {
  it('opens above the sidebar account row', () => {
    expect(source).toContain('align="start"');
    expect(source).toContain('side="top"');
    expect(source).not.toContain("variant?: 'topbar' | 'sidebar'");
  });
});

describe('AccountMenu organization switcher', () => {
  it('renders the organization switcher below the user name instead of an email', () => {
    expect(source).toContain('organizationSwitcher');
    expect(source).not.toContain('userEmail');
  });

  it('no longer exposes the navigation layout switch', () => {
    expect(source).not.toContain('NavigationLayoutSwitch');
    expect(source).not.toContain('Navigation');
  });
});
