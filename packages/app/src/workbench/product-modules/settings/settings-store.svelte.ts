import {
  loadAccountSettingsData,
  loadOrganizationSettingsData,
  loadProjectSettingsData,
  type SettingsData,
} from './settings-data.svelte';

export type SettingsEntry =
  | { status: 'loading' }
  | { status: 'ready'; data: SettingsData; refreshing?: boolean }
  | { status: 'error'; message: string };

export function accountSettingsScopeKey(): string {
  return 'account';
}

export function organizationSettingsScopeKey(organizationId: string): string {
  return `organization:${organizationId}`;
}

export function projectSettingsScopeKey(projectId: string): string {
  return `project:${projectId}`;
}

/**
 * One cached entry per settings resource. Sections in the same scope share the
 * entry, so switching Profile/Security or General/Members never re-enters a
 * loading state after the scope has been read once.
 */
export class SettingsDataStore {
  private entries = $state<Record<string, SettingsEntry>>({});
  private inflight = new Map<string, Promise<void>>();
  private revisions = new Map<string, number>();

  entry(scopeKey: string | null): SettingsEntry | null {
    if (!scopeKey) return null;
    return this.entries[scopeKey] ?? null;
  }

  ensureAccount(): Promise<void> {
    return this.ensure(accountSettingsScopeKey(), loadAccountSettingsData);
  }

  ensureOrganization(organizationId: string): Promise<void> {
    return this.ensure(organizationSettingsScopeKey(organizationId), () =>
      loadOrganizationSettingsData(organizationId),
    );
  }

  ensureProject(projectId: string): Promise<void> {
    return this.ensure(projectSettingsScopeKey(projectId), () =>
      loadProjectSettingsData(projectId),
    );
  }

  reloadAccount(): Promise<void> {
    return this.reload(accountSettingsScopeKey(), loadAccountSettingsData);
  }

  reloadOrganization(organizationId: string): Promise<void> {
    return this.reload(organizationSettingsScopeKey(organizationId), () =>
      loadOrganizationSettingsData(organizationId),
    );
  }

  reloadProject(projectId: string): Promise<void> {
    return this.reload(projectSettingsScopeKey(projectId), () =>
      loadProjectSettingsData(projectId),
    );
  }

  private ensure(scopeKey: string, loader: () => Promise<SettingsData>): Promise<void> {
    const existing = this.entries[scopeKey];
    if (existing?.status === 'ready') return Promise.resolve();
    const pending = this.inflight.get(scopeKey);
    if (pending) return pending;
    return this.start(scopeKey, loader, false);
  }

  private reload(scopeKey: string, loader: () => Promise<SettingsData>): Promise<void> {
    return this.start(scopeKey, loader, true);
  }

  private start(
    scopeKey: string,
    loader: () => Promise<SettingsData>,
    keepData: boolean,
  ): Promise<void> {
    const revision = (this.revisions.get(scopeKey) ?? 0) + 1;
    this.revisions.set(scopeKey, revision);
    const existing = this.entries[scopeKey];
    if (keepData && existing?.status === 'ready') {
      this.entries[scopeKey] = { ...existing, refreshing: true };
    } else {
      this.entries[scopeKey] = { status: 'loading' };
    }
    const promise = loader()
      .then((data) => {
        if (this.revisions.get(scopeKey) !== revision) return;
        this.entries[scopeKey] = { status: 'ready', data };
      })
      .catch((error) => {
        if (this.revisions.get(scopeKey) !== revision) return;
        this.entries[scopeKey] = {
          status: 'error',
          message: error instanceof Error ? error.message : 'Could not load settings.',
        };
      })
      .finally(() => {
        if (this.inflight.get(scopeKey) === promise) {
          this.inflight.delete(scopeKey);
        }
      });
    this.inflight.set(scopeKey, promise);
    return promise;
  }
}
