import { describe, expect, it, vi } from 'vitest';
import {
  memoizeProjectActivation,
  sanitizeWorkspaceUrlId,
  slugifyWorkspaceName,
  type ProjectActivationStore,
} from './workspace-store.js';

describe('workspace slug and URL id validation', () => {
  it('normalizes and validates user-defined URL ids', () => {
    expect(sanitizeWorkspaceUrlId('  My-Project  ')).toBe('my-project');
    expect(() => sanitizeWorkspaceUrlId('my project')).toThrow(
      'URL ID may contain lowercase letters, numbers, and single hyphens',
    );
  });

  it('removes possessive punctuation from generated URL ids', () => {
    expect(slugifyWorkspaceName("Ada's project")).toBe('ada-project');
    expect(slugifyWorkspaceName('Ada\u2019s workspace')).toBe('ada-workspace');
    expect(slugifyWorkspaceName("O'Reilly AI")).toBe('oreilly-ai');
    expect(slugifyWorkspaceName('Customer support agent')).toBe('customer-support-agent');
  });
});

describe('memoizeProjectActivation', () => {
  it('marks each project once and keeps distinct projects independent', async () => {
    const markProjectActivated = vi.fn().mockResolvedValue(undefined);
    const inner: ProjectActivationStore = { markProjectActivated };
    const memoized = memoizeProjectActivation(inner);

    await memoized.markProjectActivated({ projectId: 'project_a', activatedAt: 1 });
    await memoized.markProjectActivated({ projectId: 'project_a', activatedAt: 2 });
    await memoized.markProjectActivated({ projectId: 'project_b', activatedAt: 3 });

    expect(inner.markProjectActivated).toHaveBeenCalledTimes(2);
    expect(inner.markProjectActivated).toHaveBeenNthCalledWith(1, {
      projectId: 'project_a',
      activatedAt: 1,
    });
    expect(inner.markProjectActivated).toHaveBeenNthCalledWith(2, {
      projectId: 'project_b',
      activatedAt: 3,
    });
  });

  it('retries after a failed mark instead of remembering the failure', async () => {
    const markProjectActivated = vi
      .fn()
      .mockRejectedValueOnce(new Error('db unavailable'))
      .mockResolvedValueOnce(undefined);
    const memoized = memoizeProjectActivation({ markProjectActivated });

    await expect(
      memoized.markProjectActivated({ projectId: 'project_a', activatedAt: 1 }),
    ).rejects.toThrow('db unavailable');
    await memoized.markProjectActivated({ projectId: 'project_a', activatedAt: 2 });
    await memoized.markProjectActivated({ projectId: 'project_a', activatedAt: 3 });

    expect(markProjectActivated).toHaveBeenCalledTimes(2);
  });
});
