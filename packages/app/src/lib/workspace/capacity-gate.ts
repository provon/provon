import { writable } from 'svelte/store';

/**
 * Neutral host-supplied create-capacity signal for the organization/project
 * switchers. The community default remains unrestricted and this store carries
 * no plan, payment, wallet, entitlement, or subscription identity.
 */
export interface CapacityGateSnapshot {
  organizationCount: number | null;
  organizationLimit: number | null;
  canCreateOrganization: boolean;
  organizationMessage: string | null;
  organizationActionHref: string | null;

  projectCount: number | null;
  projectLimit: number | null;
  canCreateProject: boolean;
  projectMessage: string | null;
  projectActionHref: string | null;
}

export const UNRESTRICTED_CAPACITY_GATE: CapacityGateSnapshot = {
  organizationCount: null,
  organizationLimit: null,
  canCreateOrganization: true,
  organizationMessage: null,
  organizationActionHref: null,

  projectCount: null,
  projectLimit: null,
  canCreateProject: true,
  projectMessage: null,
  projectActionHref: null,
};

export const capacityGate = writable<CapacityGateSnapshot>(UNRESTRICTED_CAPACITY_GATE);

export function resetCapacityGate(): void {
  capacityGate.set(UNRESTRICTED_CAPACITY_GATE);
}

export function applyCapacityGatePatch(patch: Partial<CapacityGateSnapshot>): void {
  capacityGate.update((current) => ({ ...current, ...patch }));
}
