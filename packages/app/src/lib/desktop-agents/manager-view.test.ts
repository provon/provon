import { describe, expect, it } from 'vitest';
import type { AgentConnection, AgentConnectionsView } from './connections';
import {
  agentActionChoices,
  agentRowPresentations,
  agentManagerHint,
  agentSelectionSummary,
  agentStatusPresentation,
  canSelectAgent,
  effectiveAgentConnection,
  organizationBannerPresentation,
  reconcileAgentManagerState,
  selectedAgentIds,
  selectedEditionId,
  selectedProfileName,
  sortedAgentConnections,
} from './manager-view';

function agent(overrides: Partial<AgentConnection> = {}): AgentConnection {
  return {
    agent: 'claude-code',
    presence: 'installed',
    connectable: true,
    installed: false,
    organizationId: null,
    apiUrl: null,
    configPath: '~/.claude/settings.json',
    ...overrides,
  };
}

function view(
  agents: readonly AgentConnection[],
  overrides: Partial<AgentConnectionsView> = {},
): AgentConnectionsView {
  return {
    agents,
    organization: {
      id: 'org_1',
      slug: 'acme',
      name: 'Acme',
    },
    workspaceError: null,
    scanError: null,
    signedOut: false,
    ...overrides,
  };
}

const choices = { profiles: {}, editions: {} };

describe('agent profile resolution', () => {
  const multiProfile = agent({
    agent: 'deepseek-harness',
    configPath: '~/.dsh/default/config.json',
    profile: 'default',
    profiles: [
      {
        profile: 'default',
        installed: false,
        organizationId: null,
        apiUrl: null,
        configPath: '~/.dsh/default/config.json',
      },
      {
        profile: 'work',
        installed: true,
        organizationId: 'org_1',
        apiUrl: 'https://api.provon.dev',
        configPath: '',
      },
    ],
  });

  it('prefers a valid chosen profile and falls back to the first profile', () => {
    expect(selectedProfileName(multiProfile, { 'deepseek-harness': 'work' })).toBe('work');
    expect(selectedProfileName(multiProfile, { 'deepseek-harness': 'missing' })).toBe('default');
    expect(
      effectiveAgentConnection(multiProfile, {
        ...choices,
        profiles: { 'deepseek-harness': 'work' },
      }),
    ).toMatchObject({
      profile: 'work',
      installed: true,
      organizationId: 'org_1',
      configPath: '~/.dsh/default/config.json',
    });
  });

  it('sorts installed and detected agents ahead of missing hosts and selects action profiles', () => {
    const connected = agent({ agent: 'codex', installed: true, organizationId: 'org_1' });
    const missing = agent({ agent: 'cursor', presence: 'not-found', connectable: false });
    const workProfile = { ...choices, profiles: { 'deepseek-harness': 'work' } };
    const sorted = sortedAgentConnections([missing, multiProfile, connected], workProfile);
    expect(sorted.map((entry) => entry.agent)).toEqual(['deepseek-harness', 'codex', 'cursor']);
    expect(
      agentActionChoices(
        view([multiProfile, connected]),
        ['deepseek-harness', 'codex'],
        workProfile,
      ),
    ).toEqual({ profiles: { 'deepseek-harness': 'work' }, editions: {} });
  });
});

describe('agent edition selection', () => {
  const global = {
    edition: 'global',
    label: 'WorkBuddy AI',
    presence: 'installed',
    connectable: true,
    installed: false,
    organizationId: null,
    apiUrl: null,
    configPath: '~/.workbuddy-ai/settings.json',
  } as const;
  const local = {
    ...global,
    edition: 'cn',
    label: 'WorkBuddy China',
    presence: 'config-only',
    connectable: false,
    installed: true,
    organizationId: 'org_1',
    configPath: '~/.workbuddy/settings.json',
  } as const;
  const workbuddy = agent({
    agent: 'workbuddy',
    edition: null,
    editions: [global, local],
    installed: true,
    connectable: false,
  });

  it('requires an explicit choice unless desktop resolved the edition', () => {
    const v = view([workbuddy]);
    expect(selectedEditionId(workbuddy, { workbuddy: 'missing' })).toBeNull();
    expect(agentRowPresentations(v, choices, false)[0]).toMatchObject({
      edition: null,
      editions: [
        { id: 'global', label: 'WorkBuddy AI' },
        { id: 'cn', label: 'WorkBuddy China (Provon installed)' },
      ],
      checkboxDisabled: true,
      status: { text: 'Edition required' },
    });
    expect(agentManagerHint(v, choices)).toBe('Choose an edition to manage an agent.');
    expect(selectedAgentIds(v, ['workbuddy'], choices)).toEqual({
      connectable: [],
      disconnectable: [],
    });

    const resolved = agent({ ...workbuddy, edition: 'global' });
    expect(agentRowPresentations(view([resolved]), choices, false)[0]).toMatchObject({
      edition: 'global',
      checkboxDisabled: false,
      status: { text: 'Not connected' },
    });
    expect(agentActionChoices(view([resolved]), ['workbuddy'], choices).editions).toEqual({
      workbuddy: 'global',
    });
  });

  it('keeps connect, disconnect, path, and action edition tied to the chosen installation', () => {
    const v = view([workbuddy]);
    const international = { ...choices, editions: { workbuddy: 'global' } };
    const chinese = { ...choices, editions: { workbuddy: 'cn' } };
    expect(selectedAgentIds(v, ['workbuddy'], international)).toEqual({
      connectable: ['workbuddy'],
      disconnectable: [],
    });
    expect(
      selectedAgentIds(view([workbuddy], { organization: null }), ['workbuddy'], chinese),
    ).toEqual({
      connectable: [],
      disconnectable: ['workbuddy'],
    });
    expect(agentActionChoices(v, ['workbuddy'], chinese)).toEqual({
      profiles: {},
      editions: { workbuddy: 'cn' },
    });
    expect(agentRowPresentations(v, chinese, false)[0]).toMatchObject({
      checkboxDisabled: false,
      meta: 'Desktop app · ~/.workbuddy/settings.json',
      status: { title: expect.stringContaining('organization org_1') },
    });
  });

  it('does not transfer a checked row to another edition on refresh', () => {
    const next = reconcileAgentManagerState(
      view([workbuddy]),
      ['workbuddy'],
      { ...choices, editions: { workbuddy: 'cn' } },
      view([{ ...workbuddy, edition: 'global', editions: [global] }]),
    );
    expect(next).toEqual({ choices, selected: [], organizationChanged: false });
  });
});

describe('agent status, banner and hints', () => {
  it('describes organization binding states', () => {
    const v = view([
      agent({ installed: true, organizationId: 'org_1' }),
      agent({ agent: 'codex', installed: true, organizationId: 'org_1' }),
      agent({ agent: 'cursor', installed: true, organizationId: 'org_other' }),
      agent({ agent: 'pi', installed: true, organizationId: null }),
      agent({ agent: 'opencode', presence: 'not-found', connectable: false }),
    ]);
    expect(agentStatusPresentation(v.agents[0]!, v)).toMatchObject({
      text: 'Connected',
      title: 'Connected to Acme',
    });
    expect(agentStatusPresentation(v.agents[1]!, v)).toMatchObject({
      text: 'Connected',
      title: 'Connected to Acme',
    });
    expect(agentStatusPresentation(v.agents[2]!, v)).toMatchObject({
      text: 'Connected to another organization',
      title: 'Organization org_other',
    });
    expect(agentStatusPresentation(v.agents[3]!, v).text).toBe('Installed · organization unknown');
    expect(agentStatusPresentation(v.agents[4]!, v).title).toBe('Install OpenCode, then refresh.');
  });

  it('distinguishes presence and connectability from a remaining integration', () => {
    const v = view([
      agent({ agent: 'pi', presence: 'config-only', connectable: false }),
      agent({ agent: 'codex', connectable: false }),
      agent({ agent: 'cursor', presence: 'not-found', connectable: false }),
      agent({ agent: 'opencode', presence: 'not-found', connectable: false, installed: true }),
      agent(),
    ]);
    expect(v.agents.map((entry) => agentStatusPresentation(entry, v).text)).toEqual([
      'Configuration only',
      'Found · cannot connect',
      'Not found',
      'Integration remains · agent not found',
      'Not connected',
    ]);
    const rows = agentRowPresentations(v, choices, false);
    expect(rows.map(({ id, checkboxDisabled }) => [id, checkboxDisabled])).toEqual([
      ['opencode', false],
      ['codex', true],
      ['claude-code', false],
      ['pi', true],
      ['cursor', true],
    ]);
    expect(
      selectedAgentIds(
        v,
        v.agents.map((entry) => entry.agent),
        choices,
      ),
    ).toEqual({
      connectable: ['claude-code'],
      disconnectable: ['opencode'],
    });
  });

  it('renders signed-out, workspace error, empty organization and load failure banners', () => {
    expect(organizationBannerPresentation(null, true)).toBeNull();
    expect(
      organizationBannerPresentation(view([], { signedOut: true, organization: null }), false)
        ?.text,
    ).toBe('Sign in to Provon');
    expect(
      organizationBannerPresentation(
        view([], { workspaceError: 'HTTP 503', organization: null }),
        false,
      )?.text,
    ).toBe('HTTP 503');
    expect(organizationBannerPresentation(view([], { organization: null }), false)).toMatchObject({
      text: 'Open an organization to manage agents',
      tone: 'muted',
      icon: 'building',
    });
    expect(organizationBannerPresentation(view([]), false)).toMatchObject({
      text: 'Acme',
      tone: 'organization',
      icon: 'building',
      title: 'Acme',
    });
  });

  it('computes hints and row selection availability', () => {
    expect(agentManagerHint(null, choices)).toBe('');
    expect(agentManagerHint(view([]), choices)).toBe('');
    expect(agentManagerHint(view([], { signedOut: true }), choices)).toBe(
      'Sign in to Provon, then refresh.',
    );
    expect(agentManagerHint(view([agent()], { organization: null }), choices)).toBe(
      'Open an organization in Provon, then refresh.',
    );
    expect(
      agentManagerHint(view([agent({ installed: true })], { organization: null }), choices),
    ).toBe('Open an organization in Provon to connect an agent.');
    expect(agentManagerHint(view([agent()]), choices)).toBe(
      'Select an agent to connect or disconnect.',
    );
    expect(agentManagerHint(view([agent()]), choices, false)).toBe('');
    expect(agentSelectionSummary(0)).toBe('');
    expect(agentSelectionSummary(1)).toBe('1 selected');
    expect(agentSelectionSummary(3)).toBe('3 selected');
    expect(canSelectAgent(null, agent({ installed: true }), false)).toBe(true);
    expect(canSelectAgent(null, agent({ installed: false }), false)).toBe(false);
    expect(canSelectAgent(view([]), agent(), true)).toBe(false);
    expect(agentRowPresentations(view([agent()]), choices, false)[0]).toMatchObject({
      id: 'claude-code',
      name: 'Claude Code',
      meta: '~/.claude/settings.json',
      iconUrl: '/icons/claudecode.svg',
      checkboxDisabled: false,
    });
    expect(selectedAgentIds(view([agent({ installed: true })]), ['claude-code'], choices)).toEqual({
      connectable: ['claude-code'],
      disconnectable: ['claude-code'],
    });
  });
});

describe('reconcileAgentManagerState', () => {
  it('clears selection on organization change and prunes stale profiles and unavailable rows', () => {
    const next = reconcileAgentManagerState(
      view([agent()]),
      ['claude-code'],
      { ...choices, profiles: { 'deepseek-harness': 'gone' } },
      view([agent()], { organization: null }),
    );
    expect(next).toEqual({
      selected: [],
      choices,
      organizationChanged: true,
    });

    const sameOrganization = reconcileAgentManagerState(
      view([agent(), agent({ agent: 'cursor' })]),
      ['claude-code', 'cursor'],
      choices,
      view([agent(), agent({ agent: 'cursor', presence: 'not-found', connectable: false })]),
    );
    expect(sameOrganization.selected).toEqual(['claude-code']);
  });
});
