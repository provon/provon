import { beforeEach, describe, expect, it, vi } from 'vitest';

const { goto } = vi.hoisted(() => ({
  goto: vi.fn(async () => undefined),
}));

vi.mock('$app/navigation', () => ({ goto }));

import { navigateAfterWorkspaceProvision } from './workspace-provision-navigation';

describe('workspace provision navigation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('invalidates all loads during navigation without carrying state', async () => {
    await navigateAfterWorkspaceProvision('/projects/new-project/dashboard');

    expect(goto).toHaveBeenCalledWith('/projects/new-project/dashboard', {
      invalidateAll: true,
    });
  });
});
