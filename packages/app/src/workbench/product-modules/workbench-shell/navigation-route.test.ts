import { describe, expect, it } from 'vitest';
import {
  hrefPathname,
  matchesRouteSection,
  matchesPath,
  selectActiveSection,
  stripProjectPrefix,
  workspaceRouteScope,
} from './navigation-route';
import type { BreadcrumbSection } from './navigation-types';

describe('hrefPathname', () => {
  it('returns the pathname without query and hash', () => {
    expect(hrefPathname('/projects/acme/traces?span=1#detail')).toBe('/projects/acme/traces');
    expect(hrefPathname('/home#section')).toBe('/home');
  });
});

describe('stripProjectPrefix', () => {
  it('strips the /projects/:projectId mount prefix', () => {
    expect(stripProjectPrefix('/projects/acme/traces/123')).toBe('/traces/123');
    expect(stripProjectPrefix('/projects/acme')).toBe('/dashboard');
    expect(stripProjectPrefix('/projects/acme/')).toBe('/dashboard');
  });

  it('leaves settings routes untouched', () => {
    expect(stripProjectPrefix('/settings/account/profile')).toBe('/settings/account/profile');
    expect(stripProjectPrefix('/settings/projects/acme/access')).toBe(
      '/settings/projects/acme/access',
    );
  });
});

describe('workspaceRouteScope', () => {
  it.each([
    ['/settings', 'account'],
    ['/settings/account/profile', 'account'],
    ['/settings/organizations/acme/general', 'organization'],
    ['/settings/projects/demo/access', 'project'],
    ['/account/settings', 'account'],
    ['/organizations/acme/billing', 'organization'],
    ['/projects/demo/traces', 'project'],
  ] as const)('resolves %s to %s', (pathname, scope) => {
    expect(workspaceRouteScope(pathname)).toBe(scope);
  });
});

describe('matchesPath', () => {
  it('matches exact and prefix modes', () => {
    expect(matchesPath('/traces', '/traces', 'exact')).toBe(true);
    expect(matchesPath('/traces/123', '/traces', 'exact')).toBe(false);
    expect(matchesPath('/traces/123', '/traces', 'prefix')).toBe(true);
    expect(matchesPath('/traces-archive', '/traces', 'prefix')).toBe(false);
  });
});

describe('matchesRouteSection', () => {
  it('matches project-mounted paths against workspace-relative hrefs', () => {
    const section: BreadcrumbSection = { id: 'traces', label: 'Traces', href: '/traces' };

    expect(matchesRouteSection(section, '/projects/acme/traces')).toBe(true);
    expect(matchesRouteSection(section, '/projects/acme/traces/123')).toBe(true);
    expect(matchesRouteSection(section, '/projects/acme/findings')).toBe(false);
  });

  it('passes the workspace-relative path to a function matcher', () => {
    const seen: string[] = [];
    const section: BreadcrumbSection = {
      id: 'traces',
      label: 'Traces',
      match: (pathname) => {
        seen.push(pathname);
        return pathname.startsWith('/conversations');
      },
    };

    expect(matchesRouteSection(section, '/projects/acme/conversations/42')).toBe(true);
    expect(seen).toEqual(['/conversations/42']);
  });
});

describe('selectActiveSection', () => {
  it('keeps settings sections scoped to their own resource', () => {
    const sections = [
      {
        label: 'Project settings',
        href: '/settings/projects/a-very-long-project-name/general',
      },
      { label: 'Settings', href: '/settings/account/profile' },
      { label: 'Billing & plan', href: '/organizations/acme/billing' },
    ];
    expect(selectActiveSection(sections, '/settings/account/profile')?.label).toBe('Settings');
    expect(
      selectActiveSection(sections, '/settings/projects/a-very-long-project-name/general')?.label,
    ).toBe('Project settings');
    expect(selectActiveSection(sections, '/organizations/acme/billing')?.label).toBe(
      'Billing & plan',
    );
    expect(
      matchesRouteSection({ label: 'Project', match: () => true }, '/settings/account/profile'),
    ).toBe(false);
  });
  const sections: BreadcrumbSection[] = [
    { label: 'Traces', href: '/traces' },
    { label: 'Trace detail', href: '/traces/detail' },
  ];

  it('picks the most specific (longest href) matching section', () => {
    const active = selectActiveSection(sections, '/projects/acme/traces/detail');
    expect(active?.label).toBe('Trace detail');
  });

  it('falls back to the parent section on index routes', () => {
    const active = selectActiveSection(sections, '/projects/acme/traces');
    expect(active?.label).toBe('Traces');
  });

  it('returns undefined when nothing matches', () => {
    expect(selectActiveSection(sections, '/projects/acme/findings')).toBeUndefined();
  });

  it('lets an exact matcher outrank a prefix parent of the same path', () => {
    const withExact: BreadcrumbSection[] = [
      { label: 'Prefix', href: '/dashboard' },
      { label: 'Exact', href: '/dashboard', match: 'exact' },
    ];

    expect(selectActiveSection(withExact, '/dashboard')?.label).toBe('Exact');
  });
});
