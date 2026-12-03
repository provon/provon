import { render } from 'svelte/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setPageBreadcrumb } from '$lib/workspace/breadcrumbs';
import TopNav from './TopNav.svelte';

const state = vi.hoisted(() => ({
  page: { url: new URL('http://localhost/settings/account/profile'), data: {} },
}));
vi.mock('$app/state', () => state);
vi.mock('$app/environment', () => ({ browser: false }));
vi.mock('$app/navigation', () => ({ goto: vi.fn(), replaceState: vi.fn() }));
vi.mock('mode-watcher', () => ({
  resetMode: vi.fn(),
  setMode: vi.fn(),
  userPrefersMode: { current: 'system' },
}));
vi.mock('$workbench/account-menu-extension', () => ({ accountMenuExtensionEnabled: false }));

const navigation = [
  {
    id: 'dashboard',
    label: 'Dashboard',
    href: '/projects/long-project-name/dashboard',
    icon: () => {},
  },
  {
    id: 'traces',
    label: 'Traces',
    href: '/projects/long-project-name/traces',
    icon: () => {},
  },
];
const breadcrumbSections = [{ label: 'Billing & plan', href: '/organizations/acme/billing' }];

function renderBreadcrumb(pathname: string): string | undefined {
  state.page.url = new URL(pathname, 'http://localhost');
  const html = render(TopNav, {
    props: {
      navigation,
      breadcrumbSections,
      appMeta: { name: 'Provon', version: 'test', versionLabel: 'test' },
      authActionsEnabled: false,
    },
  }).body;
  return html.match(/<nav[^>]*aria-label="Breadcrumb"[\s\S]*?<\/nav>/)?.[0];
}

afterEach(() => setPageBreadcrumb(null));

describe('TopNav breadcrumbs', () => {
  it.each([
    ['/organizations/acme/billing', 'Billing &amp; plan'],
    ['/projects/long-project-name/dashboard', 'Dashboard'],
    ['/projects/long-project-name/traces', 'Traces'],
  ])('renders %s as %s without a synthetic project root', (pathname, label) => {
    const breadcrumb = renderBreadcrumb(pathname);
    expect(breadcrumb).toContain(label);
    expect(breadcrumb).not.toContain('/projects/long-project-name/dashboard');
  });

  it.each([
    '/settings/account/profile',
    '/settings/organizations/acme/general',
    '/settings/projects/acme/general',
  ])('does not leak resource breadcrumbs behind the settings overlay at %s', (pathname) => {
    const breadcrumb = renderBreadcrumb(pathname);
    expect(breadcrumb ?? '').not.toContain('Dashboard');
    expect(breadcrumb ?? '').not.toContain('Traces');
    expect(breadcrumb ?? '').not.toContain('Billing');
  });

  it('links the section when a resource page contributes its own breadcrumb', () => {
    const pathname = '/projects/long-project-name/traces/trace-1';
    setPageBreadcrumb({ label: 'trace-1', pathname });
    const breadcrumb = renderBreadcrumb(pathname);

    expect(breadcrumb).toContain('Traces');
    expect(breadcrumb).toContain('/projects/long-project-name/traces');
    expect(breadcrumb).toContain('trace-1');
    expect(breadcrumb).not.toContain('Dashboard');
  });
});
