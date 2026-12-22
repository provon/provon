import { describe, expect, it, vi } from 'vitest';
import { desktopHostFrom } from './desktop-host';

describe('desktopHostFrom', () => {
  it('ignores missing or incomplete host bridges', () => {
    expect(desktopHostFrom(undefined)).toBeNull();
    expect(desktopHostFrom(null)).toBeNull();
    expect(desktopHostFrom({ platform: 'macos' })).toBeNull();
    expect(desktopHostFrom({ openAgentManager: 'not-a-function' })).toBeNull();
  });

  it('normalizes the injected desktop bridge', async () => {
    const openAgentManager = vi.fn(async () => ({ ok: true }));
    const signInWithProvider = vi.fn(async () => undefined);
    const prepareSignOut = vi.fn(async () => true);
    const host = desktopHostFrom({
      platform: 'darwin',
      openAgentManager,
      signInWithProvider,
      prepareSignOut,
    });

    expect(host?.platform).toBe('darwin');
    await host?.openAgentManager();
    await host?.signInWithProvider?.('google', '/projects/demo');
    await expect(host?.prepareSignOut?.()).resolves.toBe(true);
    expect(openAgentManager).toHaveBeenCalledOnce();
    expect(signInWithProvider).toHaveBeenCalledWith('google', '/projects/demo');
    expect(prepareSignOut).toHaveBeenCalledOnce();
  });

  it('treats a cancelled desktop sign-out as false and missing cleanup as allowed', async () => {
    const cancel = desktopHostFrom({
      openAgentManager: () => undefined,
      prepareSignOut: () => false,
    });
    expect(cancel?.prepareSignOut?.()).toBe(false);
    const legacy = desktopHostFrom({ openAgentManager: () => undefined });
    expect(legacy?.prepareSignOut).toBeUndefined();
    expect(legacy?.agentConnections).toBeUndefined();
    expect(legacy?.onAgentConnectionsChanged).toBeUndefined();
  });

  it('normalizes local agent connections and change notifications from the bridge', async () => {
    let notify: ((connections: unknown) => void) | undefined;
    const unsubscribe = vi.fn();
    const agentConnections = vi.fn(async () => [
      { agent: 'claude-code', projectId: 'p1' },
      { agent: ' codex ', projectId: 7 },
      { agent: 'claude-code', projectId: 'p2' },
      { agent: '' },
    ]);
    const onAgentConnectionsChanged = vi.fn((listener: (connections: unknown) => void) => {
      notify = listener;
      return unsubscribe;
    });
    const host = desktopHostFrom({
      openAgentManager: () => undefined,
      agentConnections,
      onAgentConnectionsChanged,
    });

    await expect(host?.agentConnections?.()).resolves.toEqual([
      { agent: 'claude-code', projectId: 'p1' },
      { agent: 'codex', projectId: null },
    ]);

    const updates: unknown[] = [];
    const stop = host?.onAgentConnectionsChanged?.((connections) => updates.push(connections));
    notify?.([{ agent: 'cursor', projectId: 'p2' }]);
    expect(updates).toEqual([[{ agent: 'cursor', projectId: 'p2' }]]);
    stop?.();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it('defaults the platform label when the host omits it', () => {
    const host = desktopHostFrom({ openAgentManager: () => undefined });
    expect(host?.platform).toBe('desktop');
  });
});
