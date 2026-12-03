import { get } from 'svelte/store';
import { describe, expect, it } from 'vitest';
import {
  applyCapacityGatePatch,
  capacityGate,
  resetCapacityGate,
  UNRESTRICTED_CAPACITY_GATE,
} from './capacity-gate';

describe('neutral workspace capacity gate', () => {
  it('defaults to unrestricted community creation without commercial identity', () => {
    resetCapacityGate();
    expect(get(capacityGate)).toEqual(UNRESTRICTED_CAPACITY_GATE);
    expect(get(capacityGate).canCreateOrganization).toBe(true);
    expect(get(capacityGate).canCreateProject).toBe(true);
  });

  it('records only neutral counts, booleans, copy and navigation hrefs', () => {
    applyCapacityGatePatch({
      organizationCount: 3,
      organizationLimit: 3,
      canCreateOrganization: false,
      organizationMessage: 'Upgrade to add an organization.',
      organizationActionHref: '/organizations/org_1/billing?createOrganization=1',
      projectCount: 5,
      projectLimit: null,
      canCreateProject: true,
      projectMessage: null,
      projectActionHref: null,
    });

    const snapshot = get(capacityGate);
    expect(snapshot.canCreateOrganization).toBe(false);
    expect(snapshot.canCreateProject).toBe(true);
    expect(snapshot.organizationActionHref).toContain('createOrganization=1');
    expect(snapshot).not.toHaveProperty('plan');
    expect(snapshot).not.toHaveProperty('billingEntitlements');
    expect(snapshot).not.toHaveProperty('wallet');
  });

  it('restores the unrestricted snapshot when the host remounts the neutral shell', () => {
    applyCapacityGatePatch({ canCreateOrganization: false });
    resetCapacityGate();
    expect(get(capacityGate)).toEqual(UNRESTRICTED_CAPACITY_GATE);
  });
});
