import { describe, expect, it } from 'vitest';
import {
  accountSettingsHref,
  defaultSettingsRoute,
  organizationSettingsHref,
  parseSettingsPath,
  projectSettingsHref,
  settingsHref,
  settingsRouteKey,
} from './settings-route';

describe('settings route parsing', () => {
  it('defaults the bare settings surface to the account profile', () => {
    expect(parseSettingsPath('/settings')).toEqual(defaultSettingsRoute);
    expect(parseSettingsPath('/settings/')).toEqual(defaultSettingsRoute);
    expect(parseSettingsPath('/settings/account')).toEqual(defaultSettingsRoute);
  });

  it('parses account sections', () => {
    expect(parseSettingsPath('/settings/account/profile')).toEqual({
      scope: 'account',
      section: 'profile',
    });
    expect(parseSettingsPath('/settings/account/security')).toEqual({
      scope: 'account',
      section: 'security',
    });
  });

  it('parses organization and project sections with encoded identities', () => {
    expect(parseSettingsPath('/settings/organizations/acme/general')).toEqual({
      scope: 'organization',
      organizationId: 'acme',
      section: 'general',
    });
    expect(parseSettingsPath('/settings/organizations/org%3Adefault/members')).toEqual({
      scope: 'organization',
      organizationId: 'org:default',
      section: 'members',
    });
    expect(parseSettingsPath('/settings/projects/checkout-api/access')).toEqual({
      scope: 'project',
      projectId: 'checkout-api',
      section: 'access',
    });
    expect(parseSettingsPath('/settings/organizations/acme/providers')).toEqual({
      scope: 'organization',
      organizationId: 'acme',
      section: 'providers',
    });
    expect(parseSettingsPath('/settings/organizations/acme/devices')).toEqual({
      scope: 'organization',
      organizationId: 'acme',
      section: 'devices',
    });
    expect(parseSettingsPath('/settings/organizations/acme/api-keys')).toEqual({
      scope: 'organization',
      organizationId: 'acme',
      section: 'api-keys',
    });
    expect(parseSettingsPath('/settings/organizations/acme/models')).toEqual({
      scope: 'organization',
      organizationId: 'acme',
      section: 'models',
    });
    expect(parseSettingsPath('/settings/organizations/acme/rules')).toEqual({
      scope: 'organization',
      organizationId: 'acme',
      section: 'rules',
    });
    expect(parseSettingsPath('/settings/organizations/acme/memories')).toEqual({
      scope: 'organization',
      organizationId: 'acme',
      section: 'memories',
    });
    expect(parseSettingsPath('/settings/projects/checkout-api/notifications')).toBeNull();
    expect(parseSettingsPath('/settings/projects/checkout-api/api-keys')).toBeNull();
    expect(parseSettingsPath('/settings/projects/checkout-api/models')).toBeNull();
    expect(parseSettingsPath('/settings/projects/checkout-api/rules')).toBeNull();
    expect(parseSettingsPath('/settings/projects/checkout-api/memories')).toBeNull();
    expect(parseSettingsPath('/settings/projects/checkout-api/mcp')).toEqual({
      scope: 'project',
      projectId: 'checkout-api',
      section: 'mcp',
    });
    expect(parseSettingsPath('/settings/projects/project%201/danger')).toEqual({
      scope: 'project',
      projectId: 'project 1',
      section: 'danger',
    });
  });

  it('parses host-contributed organization sections only when the host registers them', () => {
    expect(parseSettingsPath('/settings/organizations/acme/billing', ['billing'])).toEqual({
      scope: 'organization',
      organizationId: 'acme',
      section: 'billing',
      extension: true,
    });
    expect(parseSettingsPath('/settings/organizations/acme/billing')).toBeNull();
    expect(parseSettingsPath('/settings/organizations/acme/billing', ['other'])).toBeNull();
  });

  it('rejects unknown scopes, sections, and malformed escapes', () => {
    expect(parseSettingsPath('/account/settings')).toBeNull();
    expect(parseSettingsPath('/settings/account/unknown')).toBeNull();
    expect(parseSettingsPath('/settings/organizations/acme')).toBeNull();
    expect(parseSettingsPath('/settings/projects/acme/unknown')).toBeNull();
    expect(parseSettingsPath('/settings/%E0%A4%A')).toBeNull();
  });
});

describe('settings hrefs', () => {
  it('round-trips every route through its canonical URL', () => {
    const routes = [
      { scope: 'account', section: 'profile' } as const,
      { scope: 'account', section: 'security' } as const,
      { scope: 'organization', organizationId: 'org:default', section: 'members' } as const,
      { scope: 'organization', organizationId: 'acme', section: 'providers' } as const,
      { scope: 'organization', organizationId: 'acme', section: 'devices' } as const,
      { scope: 'organization', organizationId: 'acme', section: 'api-keys' } as const,
      { scope: 'organization', organizationId: 'acme', section: 'models' } as const,
      { scope: 'organization', organizationId: 'acme', section: 'rules' } as const,
      { scope: 'organization', organizationId: 'acme', section: 'memories' } as const,
      {
        scope: 'organization',
        organizationId: 'acme',
        section: 'billing',
        extension: true,
      } as const,
      { scope: 'project', projectId: 'checkout api', section: 'access' } as const,
      { scope: 'project', projectId: 'checkout api', section: 'mcp' } as const,
      { scope: 'project', projectId: 'checkout api', section: 'danger' } as const,
    ];
    for (const route of routes) {
      expect(parseSettingsPath(settingsHref(route), ['billing'])).toEqual(route);
    }
  });

  it('builds scope-specific defaults', () => {
    expect(accountSettingsHref()).toBe('/settings/account/profile');
    expect(accountSettingsHref('security')).toBe('/settings/account/security');
    expect(organizationSettingsHref('acme')).toBe('/settings/organizations/acme/general');
    expect(projectSettingsHref('acme')).toBe('/settings/projects/acme/general');
    expect(settingsRouteKey({ scope: 'project', projectId: 'acme', section: 'access' })).toBe(
      'project:acme:access',
    );
  });
});
