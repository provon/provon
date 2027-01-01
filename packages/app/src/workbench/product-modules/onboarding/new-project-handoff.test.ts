import { beforeEach, describe, expect, it, vi } from 'vitest';

const { goto, setActiveProjectContext } = vi.hoisted(() => ({
  goto: vi.fn(async () => undefined),
  setActiveProjectContext: vi.fn(),
}));

vi.mock('$app/navigation', () => ({ goto }));
vi.mock('$lib/workspace/state', () => ({ setActiveProjectContext }));

import { continueNewProjectSetup } from './new-project-handoff';
import { provisionedApiKeyFor } from './provisioned-api-key';

describe('continueNewProjectSetup', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('hands the one-time key to the Connect step and switches project context', async () => {
    await continueNewProjectSetup({ id: 'project_new', slug: 'my-project' }, 'sk_provon_once');

    expect(provisionedApiKeyFor('project_new')).toBe('sk_provon_once');
    expect(setActiveProjectContext).toHaveBeenCalledWith('project_new');
    expect(goto).toHaveBeenCalledWith('/onboarding?step=connect&project=my-project', {
      invalidateAll: true,
    });
  });

  it('still continues to Connect when the create response carried no key', async () => {
    await continueNewProjectSetup({ id: 'project_second', slug: 'second' }, null);

    expect(provisionedApiKeyFor('project_second')).toBeNull();
    expect(goto).toHaveBeenCalledWith('/onboarding?step=connect&project=second', {
      invalidateAll: true,
    });
  });
});
