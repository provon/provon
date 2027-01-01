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
    expect(legacy?.sourceFolders).toBeUndefined();
  });

  it('normalizes the native source-folder picker', async () => {
    const host = desktopHostFrom({
      openAgentManager: () => undefined,
      sourceFolders: { pick: async () => ['/workspace/project', '', 7, ' /workspace/dun-1 '] },
    });
    await expect(host?.sourceFolders?.pick()).resolves.toEqual([
      '/workspace/project',
      '/workspace/dun-1',
    ]);
  });

  it('normalizes the task runner device and local start/stop actions', async () => {
    const device = vi.fn(async () => ({
      deviceId: ' device_1 ',
      deviceName: ' This computer ',
    }));
    const start = vi.fn(async () => undefined);
    const stop = vi.fn(async () => undefined);
    const host = desktopHostFrom({
      openAgentManager: () => undefined,
      taskRunner: { device, start, stop },
    });

    await expect(host?.taskRunner?.device()).resolves.toEqual({
      deviceId: 'device_1',
      deviceName: 'This computer',
    });
    await host?.taskRunner?.start();
    await host?.taskRunner?.stop?.();
    expect(device).toHaveBeenCalledOnce();
    expect(start).toHaveBeenCalledOnce();
    expect(stop).toHaveBeenCalledOnce();
  });

  it('normalizes missing or malformed task runner device fields to null', async () => {
    const unavailable = desktopHostFrom({
      openAgentManager: () => undefined,
      taskRunner: {
        device: async () => ({ deviceId: null, deviceName: null }),
        start: async () => undefined,
      },
    });
    await expect(unavailable?.taskRunner?.device()).resolves.toEqual({
      deviceId: null,
      deviceName: null,
    });

    const malformed = desktopHostFrom({
      openAgentManager: () => undefined,
      taskRunner: {
        device: async () => ({ deviceId: 7, deviceName: ' ' }),
        start: async () => undefined,
      },
    });
    await expect(malformed?.taskRunner?.device()).resolves.toEqual({
      deviceId: null,
      deviceName: null,
    });

    const incomplete = desktopHostFrom({
      openAgentManager: () => undefined,
      taskRunner: { start: async () => undefined },
    });
    expect(incomplete?.taskRunner).toBeUndefined();
  });

  it('normalizes local agent connections and change notifications from the bridge', async () => {
    let notify: ((connections: unknown) => void) | undefined;
    const unsubscribe = vi.fn();
    const agentConnections = vi.fn(async () => [
      { agent: 'claude-code', organizationId: 'org_1' },
      { agent: ' codex ', organizationId: 7 },
      { agent: 'claude-code', organizationId: 'org_2' },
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
      { agent: 'claude-code', organizationId: 'org_1' },
      { agent: 'codex', organizationId: null },
    ]);

    const updates: unknown[] = [];
    const stop = host?.onAgentConnectionsChanged?.((connections) => updates.push(connections));
    notify?.([{ agent: 'cursor', organizationId: 'org_2' }]);
    expect(updates).toEqual([[{ agent: 'cursor', organizationId: 'org_2' }]]);
    stop?.();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it('defaults the platform label when the host omits it', () => {
    const host = desktopHostFrom({ openAgentManager: () => undefined });
    expect(host?.platform).toBe('desktop');
  });
});

describe('desktop agent manager bridge', () => {
  const view = {
    agents: [],
    project: null,
    projects: [],
    workspaceError: null,
    scanError: null,
    signedOut: false,
  } as const;

  it('normalizes actions and refresh subscriptions', async () => {
    let notify: (() => void) | undefined;
    const unsubscribe = vi.fn();
    const getState = vi.fn(async () => ({ ok: true, view }));
    const connect = vi.fn(async () => ({ ok: true, view }));
    const disconnect = vi.fn(async () => ({ ok: false, error: 'Select an agent first.' }));
    const onRefresh = vi.fn((listener: () => void) => {
      notify = listener;
      return unsubscribe;
    });
    const host = desktopHostFrom({
      openAgentManager: () => undefined,
      agentManager: { getState, connect, disconnect, onRefresh },
    });

    await expect(host?.agentManager?.getState('proj_1')).resolves.toEqual({ ok: true, view });
    expect(getState).toHaveBeenCalledWith('proj_1');
    await expect(
      host?.agentManager?.connect(
        ['claude-code'],
        'proj_1',
        { 'deepseek-harness': 'work' },
        { workbuddy: 'global' },
      ),
    ).resolves.toEqual({ ok: true, view });
    expect(connect).toHaveBeenCalledWith(
      ['claude-code'],
      'proj_1',
      { 'deepseek-harness': 'work' },
      { workbuddy: 'global' },
    );
    await expect(host?.agentManager?.disconnect(['claude-code'], null)).resolves.toEqual({
      ok: false,
      error: 'Select an agent first.',
    });
    expect(disconnect).toHaveBeenCalledWith(['claude-code'], null, undefined, undefined);

    let refreshes = 0;
    const stop = host?.agentManager?.onRefresh(() => {
      refreshes += 1;
    });
    notify?.();
    expect(refreshes).toBe(1);
    stop?.();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it('omits incomplete bridges and reports malformed responses', async () => {
    const incomplete = desktopHostFrom({
      openAgentManager: () => undefined,
      agentManager: { getState: async () => ({ ok: true, view }) },
    });
    expect(incomplete?.agentManager).toBeUndefined();

    const host = desktopHostFrom({
      openAgentManager: () => undefined,
      agentManager: {
        getState: async () => ({ ok: true, view: { agents: 'broken' } }),
        connect: async () => ({ ok: false }),
        disconnect: async () => 'broken',
        onRefresh: () => () => {},
      },
    });
    await expect(host?.agentManager?.getState('proj_1')).resolves.toEqual({
      ok: false,
      error: 'Agent manager returned an invalid response.',
    });
    await expect(host?.agentManager?.connect(['claude-code'], 'proj_1')).resolves.toEqual({
      ok: false,
      error: 'Agent manager request failed.',
    });
    await expect(host?.agentManager?.disconnect(['claude-code'], null)).resolves.toEqual({
      ok: false,
      error: 'Agent manager returned an invalid response.',
    });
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
