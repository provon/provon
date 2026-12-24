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
    const connectProvider = vi.fn(async () => undefined);
    const prepareSignOut = vi.fn(async () => true);
    const host = desktopHostFrom({
      platform: 'darwin',
      openAgentManager,
      signInWithProvider,
      connectProvider,
      prepareSignOut,
    });

    expect(host?.platform).toBe('darwin');
    await host?.openAgentManager();
    await host?.signInWithProvider?.('google', '/projects/demo');
    await host?.signInWithProvider?.('google', '/projects/demo', {
      email: 'user@example.com',
      providerName: 'Google',
    });
    await host?.connectProvider?.('google');
    await expect(host?.prepareSignOut?.()).resolves.toBe(true);
    expect(openAgentManager).toHaveBeenCalledOnce();
    expect(signInWithProvider).toHaveBeenNthCalledWith(1, 'google', '/projects/demo');
    expect(signInWithProvider).toHaveBeenNthCalledWith(2, 'google', '/projects/demo', {
      email: 'user@example.com',
      providerName: 'Google',
    });
    expect(connectProvider).toHaveBeenCalledWith('google');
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

describe('desktop update bridge', () => {
  it('normalizes presentation snapshots and subscriptions', async () => {
    let notify: ((presentation: unknown) => void) | undefined;
    const unsubscribe = vi.fn();
    const open = vi.fn();
    const host = desktopHostFrom({
      openAgentManager: () => undefined,
      updates: {
        status: async () => ({ phase: 'downloading', version: ' 0.2.0 ', percent: 37.8 }),
        open,
        subscribe: (listener: (presentation: unknown) => void) => {
          notify = listener;
          return unsubscribe;
        },
      },
    });
    await expect(host?.updates?.status()).resolves.toEqual({
      phase: 'downloading',
      version: '0.2.0',
      percent: 37,
    });
    await host?.updates?.open();
    expect(open).toHaveBeenCalledOnce();
    const received: unknown[] = [];
    const stop = host?.updates?.subscribe((presentation) => received.push(presentation));
    notify?.({ phase: 'error', failure: 'download-space' });
    notify?.({ phase: 'unknown' });
    notify?.({ phase: 'available', failure: 'install' });
    expect(received).toEqual([
      { phase: 'error', failure: 'download-space' },
      { phase: 'available' },
    ]);
    stop?.();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it('rejects malformed status snapshots and omits incomplete bridges', async () => {
    const host = desktopHostFrom({
      openAgentManager: () => undefined,
      updates: {
        status: async () => ({ phase: 'mystery' }),
        open: () => undefined,
        subscribe: () => () => {},
      },
    });
    await expect(host?.updates?.status()).rejects.toThrow('Update status is unavailable.');
    const incomplete = desktopHostFrom({
      openAgentManager: () => undefined,
      updates: { status: async () => ({ phase: 'idle' }) },
    });
    expect(incomplete?.updates).toBeUndefined();
  });
});
