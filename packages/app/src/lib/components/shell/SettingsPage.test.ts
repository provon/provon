import { readFileSync } from 'node:fs';
import { compile } from 'svelte/compiler';
import { createRawSnippet } from 'svelte';
import { render } from 'svelte/server';
import { describe, expect, it, vi } from 'vitest';
vi.mock('$app/navigation', () => ({ replaceState: vi.fn() }));
vi.mock('$app/state', () => ({
  page: { url: new URL('http://localhost/settings/account/profile') },
}));
import SettingsPage from './SettingsPage.svelte';

const children = createRawSnippet(() => ({ render: () => '<div>Settings content</div>' }));

describe('full-page settings extension frame', () => {
  it('compiles without warnings', () => {
    const source = readFileSync(new URL('./SettingsPage.svelte', import.meta.url), 'utf8');
    for (const generate of ['client', 'server'] as const) {
      expect(compile(source, { filename: 'SettingsPage.svelte', generate }).warnings).toEqual([]);
    }
  });

  it.each(['account', 'project', 'organization'] as const)(
    'renders the %s scope in the same frame',
    (scope) => {
      const html = render(SettingsPage, {
        props: {
          title: 'Settings',
          scope,
          subject: '<unsafe>',
          accessLabel: 'Read-only',
          children,
        },
      }).body;
      expect(html).toContain(`data-settings-scope="${scope}"`);
      expect(html).toContain('&lt;unsafe');
      expect(html).not.toContain('<unsafe>');
      expect(html).toContain('Read-only');
    },
  );

  it('does not require workspace identity for personal settings', () => {
    const html = render(SettingsPage, {
      props: { title: 'Account settings', scope: 'account', children },
    }).body;
    expect(html).toContain('Personal account');
    expect(html).not.toContain('undefined');
  });
});
