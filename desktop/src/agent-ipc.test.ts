import { describe, expect, it, vi } from 'vitest';
import type { AgentConnectionsView } from './agent-connections.js';
import { createAgentConnectionsIpc } from './agent-ipc.js';

function view(): AgentConnectionsView {
  return {
    agents: [],
    project: null,
    projects: [],
    workspaceError: null,
    scanError: null,
    signedOut: false,
  };
}

function actions() {
  return {
    view: vi.fn(async () => view()),
    connect: vi.fn(async () => view()),
    disconnect: vi.fn(async () => view()),
  };
}

describe('agent connections IPC', () => {
  it('uses the explicit project ref for the hosted Workbench and follows the window for the Agents window', async () => {
    const service = actions();
    const ipc = createAgentConnectionsIpc(service);

    await expect(
      ipc.get({ requester: 'workbench', payload: { projectRef: '  proj_1  ' } }),
    ).resolves.toEqual({ ok: true, view: view() });
    expect(service.view).toHaveBeenCalledWith({ requester: 'workbench', projectRef: 'proj_1' });

    await ipc.get({ requester: 'agents-window', payload: { projectRef: 'ignored' } });
    expect(service.view).toHaveBeenLastCalledWith({ requester: 'agents-window', projectRef: null });
  });

  it('rejects malformed hosted project refs instead of falling back to navigation', async () => {
    const service = actions();
    const ipc = createAgentConnectionsIpc(service);
    for (const payload of [
      'proj_1',
      { projectRef: 7 },
      { projectRef: '' },
      { projectRef: 'x'.repeat(201) },
    ]) {
      await expect(ipc.get({ requester: 'workbench', payload })).resolves.toEqual({
        ok: false,
        error: 'Could not read the requested project.',
      });
    }
    expect(service.view).not.toHaveBeenCalled();
  });

  it('parses connect and disconnect selections with their choices', async () => {
    const service = actions();
    const ipc = createAgentConnectionsIpc(service);

    await expect(
      ipc.connect({
        requester: 'workbench',
        payload: {
          agents: ['claude-code', ' claude-code '],
          projectRef: 'proj_1',
          profiles: { 'deepseek-harness': ' work ' },
          editions: { workbuddy: ' global ' },
        },
      }),
    ).resolves.toEqual({ ok: true, view: view() });
    expect(service.connect).toHaveBeenCalledWith({
      agents: ['claude-code'],
      projectRef: 'proj_1',
      profiles: { 'deepseek-harness': 'work' },
      editions: { workbuddy: 'global' },
    });

    await ipc.disconnect({ requester: 'agents-window', payload: { agents: ['codex'] } });
    expect(service.disconnect).toHaveBeenCalledWith({ agents: ['codex'], projectRef: null });
  });

  it('rejects invalid selections and returns action failures', async () => {
    const service = actions();
    const ipc = createAgentConnectionsIpc(service);

    await expect(
      ipc.connect({ requester: 'workbench', payload: { agents: [], projectRef: 'proj_1' } }),
    ).resolves.toEqual({ ok: false, error: 'Select one or more agents first.' });
    await expect(
      ipc.connect({ requester: 'workbench', payload: { agents: ['codex'] } }),
    ).resolves.toEqual({ ok: false, error: 'Open a project to connect an agent.' });
    await expect(
      ipc.connect({
        requester: 'workbench',
        payload: { agents: ['codex'], projectRef: 'proj_1', editions: { codex: 3 } },
      }),
    ).resolves.toEqual({ ok: false, error: 'Select one or more agents first.' });
    expect(service.connect).not.toHaveBeenCalled();

    service.disconnect.mockRejectedValueOnce(new Error('Some hooks could not be removed.'));
    await expect(
      ipc.disconnect({ requester: 'workbench', payload: { agents: ['codex'] } }),
    ).resolves.toEqual({ ok: false, error: 'Some hooks could not be removed.' });
  });
});
