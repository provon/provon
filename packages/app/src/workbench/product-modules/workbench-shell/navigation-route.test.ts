import { describe, expect, it } from 'vitest';
import {
  hrefPathname,
  matchesRouteSection,
  matchesPath,
  stripProjectPrefix,
  workspaceRouteScope,
} from './navigation-route';
import type { NavRoute } from './navigation-types';

describe('hrefPathname', () => {
  it('returns the pathname without query and hash', () => {
    expect(hrefPathname('/projects/acme/traces?span=1#detail')).toBe('/projects/acme/traces');
    expect(hrefPathname('/home#section')).toBe('/home');
  });
});

describe('stripProjectPrefix', () => {
  it('strips the /projects/:projectId mount prefix', () => {
    expect(stripProjectPrefix('/projects/acme/traces/123')).toBe('/traces/123');
    expect(stripProjectPrefix('/projects/acme')).toBe('/');
    expect(stripProjectPrefix('/projects/acme/')).toBe('/');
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
    const section: NavRoute = { href: '/traces' };

    expect(matchesRouteSection(section, '/projects/acme/traces')).toBe(true);
    expect(matchesRouteSection(section, '/projects/acme/traces/123')).toBe(true);
    expect(matchesRouteSection(section, '/projects/acme/dashboard')).toBe(false);
  });

  it('passes the workspace-relative path to a function matcher', () => {
    const seen: string[] = [];
    const section: NavRoute = {
      match: (pathname) => {
        seen.push(pathname);
        return pathname.startsWith('/conversations');
      },
    };

    expect(matchesRouteSection(section, '/projects/acme/conversations/42')).toBe(true);
    expect(seen).toEqual(['/conversations/42']);
  });

  it('keeps settings sections scoped to their own resource', () => {
    expect(matchesRouteSection({ match: () => true }, '/settings/account/profile')).toBe(false);
  });
});
