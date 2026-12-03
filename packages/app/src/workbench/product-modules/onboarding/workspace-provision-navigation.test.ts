import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WORKSPACE_DATA_DEPENDENCY } from '$lib/workspace/workspace-summary';

const { goto, invalidate } = vi.hoisted(() => ({
  goto: vi.fn(async () => undefined),
  invalidate: vi.fn(async () => undefined),
}));

vi.mock('$app/navigation', () => ({ goto, invalidate }));

import { navigateAfterWorkspaceProvision } from './workspace-provision-navigation';

describe('workspace provision navigation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('refreshes the workspace session before navigating to the new project', async () => {
    const completed: string[] = [];
    invalidate.mockImplementationOnce(async () => {
      completed.push('invalidate');
    });
    goto.mockImplementationOnce(async () => {
      completed.push('goto');
    });

    await navigateAfterWorkspaceProvision('/projects/new-project/dashboard');

    expect(invalidate).toHaveBeenCalledWith(WORKSPACE_DATA_DEPENDENCY);
    expect(goto).toHaveBeenCalledWith('/projects/new-project/dashboard');
    expect(completed).toEqual(['invalidate', 'goto']);
  });
});
