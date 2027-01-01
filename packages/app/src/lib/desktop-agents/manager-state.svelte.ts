import { SvelteSet } from 'svelte/reactivity';
import type { AgentConnectionsBridge, AgentConnectionsView } from './connections';
import {
  agentActionChoices,
  canSelectAgent,
  effectiveAgentConnection,
  reconcileAgentManagerState,
  selectedAgentIds,
  type AgentManagerChoices,
  type AgentManagerMessage,
} from './manager-view';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class AgentManagerModel {
  view = $state<AgentConnectionsView | null>(null);
  selected = new SvelteSet<string>();
  choices = $state<AgentManagerChoices>({ profiles: {}, editions: {} });
  busy = $state(false);
  loading = $state(false);
  message = $state<AgentManagerMessage | null>(null);

  #refreshPending = false;
  #disposed = false;
  readonly #bridge: AgentConnectionsBridge;
  readonly #organizationRef: string | null;
  readonly #unsubscribe: () => void;

  /**
   * `organizationRef` binds an embedded manager to one organization. When
   * omitted the bridge follows the organization supplied by the desktop shell
   * (the Agents window).
   */
  constructor(bridge: AgentConnectionsBridge, organizationRef: string | null = null) {
    this.#bridge = bridge;
    this.#organizationRef = organizationRef;
    this.#unsubscribe = bridge.onRefresh(() => {
      if (this.#disposed) return;
      if (this.busy || this.loading) {
        this.#refreshPending = true;
        return;
      }
      void this.load(false, true);
    });
    void this.load(false);
  }

  get locked(): boolean {
    return this.busy || this.loading;
  }

  get failed(): boolean {
    return this.message?.tone === 'error';
  }

  get connectable(): string[] {
    return selectedAgentIds(this.view, this.selected, this.choices).connectable;
  }

  get disconnectable(): string[] {
    return selectedAgentIds(this.view, this.selected, this.choices).disconnectable;
  }

  get connectDisabled(): boolean {
    return this.locked || this.connectable.length === 0;
  }

  get disconnectDisabled(): boolean {
    return this.locked || this.disconnectable.length === 0;
  }

  dispose(): void {
    this.#disposed = true;
    this.#unsubscribe();
  }

  toggle(agentId: string, checked: boolean): void {
    if (this.locked) return;
    if (checked) {
      const agent = this.view?.agents.find((entry) => entry.agent === agentId);
      if (
        !agent ||
        !canSelectAgent(this.view, effectiveAgentConnection(agent, this.choices), false)
      ) {
        return;
      }
      this.selected.add(agentId);
    } else {
      this.selected.delete(agentId);
    }
    this.message = null;
  }

  setProfile(agentId: string, profile: string): void {
    if (this.locked) return;
    this.choices = { ...this.choices, profiles: { ...this.choices.profiles, [agentId]: profile } };
    this.selected.delete(agentId);
    this.message = null;
  }

  setEdition(agentId: string, edition: string): void {
    if (this.locked) return;
    this.choices = { ...this.choices, editions: { ...this.choices.editions, [agentId]: edition } };
    this.selected.delete(agentId);
    this.message = null;
  }

  refresh(): Promise<void> {
    return this.load(true);
  }

  connect(): Promise<void> {
    const selected = this.connectable;
    if (this.locked || !this.view?.organization || selected.length === 0) {
      return Promise.resolve();
    }
    const organizationRef = this.view.organization.id;
    const { profiles, editions } = agentActionChoices(this.view, selected, this.choices);
    return this.#runAction(
      () => this.#bridge.connect(selected, organizationRef, profiles, editions),
      {
        pending: 'Connecting…',
        success: 'Connected.',
        failure: 'Could not connect the selected agents.',
      },
    );
  }

  disconnect(): Promise<void> {
    const selected = this.disconnectable;
    if (this.locked || selected.length === 0) return Promise.resolve();
    const organizationRef = this.view?.organization?.id ?? null;
    const { profiles, editions } = agentActionChoices(this.view, selected, this.choices);
    return this.#runAction(
      () => this.#bridge.disconnect(selected, organizationRef, profiles, editions),
      {
        pending: 'Disconnecting…',
        success: 'Disconnected.',
        failure: 'Could not disconnect the selected agents.',
      },
    );
  }

  #applyView(view: AgentConnectionsView): void {
    const next = reconcileAgentManagerState(this.view, this.selected, this.choices, view);
    this.choices = next.choices;
    this.selected.clear();
    for (const id of next.selected) this.selected.add(id);
    this.view = view;
    if (next.organizationChanged) this.message = null;
  }

  async #runAction(
    action: () => ReturnType<AgentConnectionsBridge['connect']>,
    copy: { pending: string; success: string; failure: string },
  ): Promise<void> {
    if (this.#disposed || this.busy || this.loading) return;
    this.busy = true;
    this.message = { tone: 'info', text: copy.pending };
    let result;
    try {
      result = await action();
    } catch (error) {
      result = { ok: false as const, error: errorMessage(error) };
    }
    if (this.#disposed) return;
    this.busy = false;
    if (result.ok) {
      this.#applyView(result.view);
      this.selected.clear();
      this.message = { tone: 'ok', text: copy.success };
    } else {
      this.message = { tone: 'error', text: result.error || copy.failure };
    }
    this.#flushRefresh();
  }

  async load(showBusy: boolean, preserveMessage = false): Promise<void> {
    if (this.#disposed) return;
    if (this.loading) {
      this.#refreshPending = true;
      return;
    }
    if (showBusy) {
      if (this.busy) return;
      this.busy = true;
      if (!preserveMessage) this.message = null;
    }
    this.loading = true;
    let result;
    try {
      result = await this.#bridge.getState(this.#organizationRef);
    } catch (error) {
      result = { ok: false as const, error: errorMessage(error) };
    }
    if (this.#disposed) return;
    this.loading = false;
    if (showBusy) this.busy = false;
    if (result.ok) {
      this.#applyView(result.view);
      if (!preserveMessage) this.message = null;
    } else {
      this.message = {
        tone: 'error',
        text: result.error || 'Could not read agent connections.',
      };
    }
    this.#flushRefresh();
  }

  #flushRefresh(): void {
    if (!this.#refreshPending || this.busy || this.loading || this.#disposed) return;
    this.#refreshPending = false;
    void this.load(false, true);
  }
}
