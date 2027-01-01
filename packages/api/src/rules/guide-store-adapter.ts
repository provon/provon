import type { RuleStore, StoredRule } from '@provon/rules';
import type { Guide } from '@provon/guides/definitions';
import type { GuideStore } from '@provon/guides/store';
import { canonicalToGuide, GUIDE_OWNER, isStoredGuideKey } from '@provon/guides/projection';
import { provisionOrganizationRules } from './builtin-rules.js';

export function projectGuide(entry: StoredRule | null): Guide | null {
  if (!entry || entry.owner !== GUIDE_OWNER) return null;
  if (!isStoredGuideKey(entry.rule.key)) return null;
  return canonicalToGuide(entry.rule);
}

/**
 * Adapts the unified {@link RuleStore} to the guide-owned {@link GuideStore}
 * port that backs the Guide family. Guides live in the single rules table at
 * the organization scope and are projected losslessly.
 */
export class RuleBackedGuideStore implements GuideStore {
  constructor(private readonly rules: RuleStore) {}

  async ensureOrganization(orgId: string): Promise<void> {
    await provisionOrganizationRules(this.rules, orgId);
  }

  async listGuides(orgId: string): Promise<Guide[]> {
    const stored = await this.rules.listRules(orgId, { owner: GUIDE_OWNER });
    return stored.map(projectGuide).filter((guide) => guide !== null);
  }
}
