import { describe, expect, it, vi } from 'vitest';
import type {
  AgentConnectionsActionResult,
  AgentConnectionsBridge,
  AgentConnectionsView,
} from './connections';
import { AgentManagerModel } from './manager-state.svelte';

function view(projectId: string): AgentConnectionsView {
  return {
    agents: [
      {
        agent: 'claude-code',
        presence: 'installed',
        connectable: true,
        installed: false,
        projectId: null,
        apiUrl: null,
        configPath: '~/.claude/settings.json',
      },
    ],
    project: {
      id: projectId,
      slug: projectId,
      name: projectId,
      organizationId: 'org_1',
      organizationName: 'Acme',
    },
    projects: [],
    workspaceError: null,
    scanError: null,
    signedOut: false,
  };
}

function bridge(overrides: Partial<AgentConnectionsBridge> = {}) {
  const current = view('proj_1');
  const getState = vi.fn(
    async (): Promise<AgentConnectionsActionResult> => ({
      ok: true,
      view: current,
    }),
  );
  const connect = vi.fn(
    async (): Promise<AgentConnectionsActionResult> => ({
      ok: true,
      view: current,
    }),
  );
  const disconnect = vi.fn(
    async (): Promise<AgentConnectionsActionResult> => ({
      ok: true,
      view: current,
    }),
  );
  return {
    bridge: {
      getState,
      connect,
      disconnect,
      onRefresh: () => () => {},
      ...overrides,
    } satisfies AgentConnectionsBridge,
    getState,
    connect,
    disconnect,
  };
}

describe('AgentManagerModel', () => {
  it('reads and connects against its bound project', async () => {
    const { bridge: managerBridge, getState, connect } = bridge();
    const model = new AgentManagerModel(managerBridge, 'proj_1');
    await vi.waitFor(() => expect(model.view).not.toBeNull());
    expect(getState).toHaveBeenCalledWith('proj_1');

    model.toggle('claude-code', true);
    expect(model.connectDisabled).toBe(false);
    await model.connect();
    expect(connect).toHaveBeenCalledWith(['claude-code'], 'proj_1', {}, {});
    expect(model.message).toEqual({ tone: 'ok', text: 'Connected.' });
    model.dispose();
  });

  it('lets the standalone window follow the main-window project', async () => {
    const { bridge: managerBridge, getState } = bridge();
    const model = new AgentManagerModel(managerBridge);
    await vi.waitFor(() => expect(model.view).not.toBeNull());
    expect(getState).toHaveBeenCalledWith(null);
    model.dispose();
  });
});
