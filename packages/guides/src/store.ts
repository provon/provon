import type { Guide } from './definitions.js';

/** Guides live at the organization: one guide set applies to every project. */
export interface GuideStore {
  ensureOrganization(orgId: string): Promise<void>;
  listGuides(orgId: string): Promise<Guide[]>;
}
