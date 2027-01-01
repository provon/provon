import { renderGuidesContext, renderGuideSkill } from '@provon/guides/context';
import type { Guide } from '@provon/guides/definitions';
import type { GuideStore } from '@provon/guides/store';

export interface GuidesServiceOptions {
  guideStore: GuideStore;
}

export interface GuidesContext {
  /** Enabled guides delivered to the agent. */
  guides: Guide[];
  /** Bounded session-context block, or null when no enabled guide is actionable. */
  context: string | null;
  /** Markdown skill document rendering the same guides, or null. */
  skill: string | null;
}

/**
 * Renders the organization's enabled guides as agent context and a skill
 * document. Guides are organization configuration: every project in the
 * organization receives the same set. The agent decides which guides apply to
 * its current task; Provon does not evaluate work or collect results.
 */
export class GuidesService {
  constructor(private readonly opts: GuidesServiceOptions) {}

  /** Enabled guides rendered as the session context and skill agents consume. */
  async getContext(orgId: string): Promise<GuidesContext> {
    await this.opts.guideStore.ensureOrganization(orgId);
    const guides = (await this.opts.guideStore.listGuides(orgId)).filter(
      (guide) => guide.status === 'enabled',
    );
    return {
      guides,
      context: renderGuidesContext(guides),
      skill: renderGuideSkill(guides),
    };
  }
}
