import { describe, expect, it, vi } from 'vitest';
import type { AgentConnectionsView } from './agent-connections.js';
import { createAgentConnectionsIpc } from './agent-ipc.js';

function view(): AgentConnectionsView {
  return {
    agents: [],
    organization: null,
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
  it('uses the explicit organization ref for the hosted Workbench and follows the window for the Agents window', async () => {
    const service = actions();
    const ipc = createAgentConnectionsIpc(service);

    await expect(
      ipc.get({ requester: 'workbench', payload: { organizationRef: '  org_1  ' } }),
    ).resolves.toEqual({ ok: true, view: view() });
    expect(service.view).toHaveBeenCalledWith({ requester: 'workbench', organizationRef: 'org_1' });

    await ipc.get({ requester: 'agents-window', payload: { organizationRef: 'ignored' } });
    expect(service.view).toHaveBeenLastCalledWith({
      requester: 'agents-window',
      organizationRef: null,
    });
  });

  it('rejects malformed hosted organization refs instead of falling back to navigation', async () => {
    const service = actions();
    const ipc = createAgentConnectionsIpc(service);
    for (const payload of [
      'org_1',
      { organizationRef: 7 },
      { organizationRef: '' },
      { organizationRef: 'x'.repeat(201) },
    ]) {
      await expect(ipc.get({ requester: 'workbench', payload })).resolves.toEqual({
        ok: false,
        error: 'Could not read the requested organization.',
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
          organizationRef: ' org_1 ',
          profiles: { 'deepseek-harness': ' work ' },
          editions: { workbuddy: ' global ' },
        },
      }),
    ).resolves.toEqual({ ok: true, view: view() });
    expect(service.connect).toHaveBeenCalledWith({
      agents: ['claude-code'],
      organizationRef: 'org_1',
      profiles: { 'deepseek-harness': 'work' },
      editions: { workbuddy: 'global' },
    });

    await ipc.disconnect({ requester: 'agents-window', payload: { agents: ['codex'] } });
    expect(service.disconnect).toHaveBeenCalledWith({ agents: ['codex'], organizationRef: null });
  });

  it('rejects invalid selections and returns action failures', async () => {
    const service = actions();
    const ipc = createAgentConnectionsIpc(service);

    await expect(
      ipc.connect({
        requester: 'workbench',
        payload: { agents: [], organizationRef: 'org_1' },
      }),
    ).resolves.toEqual({ ok: false, error: 'Select one or more agents first.' });
    await expect(
      ipc.connect({ requester: 'workbench', payload: { agents: ['codex'] } }),
    ).resolves.toEqual({ ok: false, error: 'Choose an organization to connect an agent.' });
    await expect(
      ipc.connect({
        requester: 'workbench',
        payload: { agents: ['codex'], organizationRef: 'org_1', editions: { codex: 3 } },
      }),
    ).resolves.toEqual({ ok: false, error: 'Select one or more agents first.' });
    expect(service.connect).not.toHaveBeenCalled();

    service.disconnect.mockRejectedValueOnce(new Error('Some hooks could not be removed.'));
    await expect(
      ipc.disconnect({ requester: 'workbench', payload: { agents: ['codex'] } }),
    ).resolves.toEqual({ ok: false, error: 'Some hooks could not be removed.' });
  });
});
