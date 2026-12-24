import type {
  ShellRemoteSettingsResult,
  ShellRemoteSettingsState,
} from '$lib/desktop-shell/bridge';

export function hasRemoteOverrides(state: ShellRemoteSettingsState | null): boolean {
  return Boolean(state && (state.overrides.workbench || state.overrides.api));
}

function sourceLabel(source: 'cli' | 'env'): string {
  return source === 'cli' ? 'a command-line flag' : 'an environment variable';
}

export function remoteOverrideNotice(state: ShellRemoteSettingsState | null): string | null {
  if (!state) return null;
  const lines: string[] = [];
  if (state.overrides.workbench) {
    lines.push(
      `Workbench URL is overridden by ${sourceLabel(state.overrides.workbench)} (${state.effective.workbench}).`,
    );
  }
  if (state.overrides.api) {
    lines.push(
      `API URL is overridden by ${sourceLabel(state.overrides.api)} (${state.effective.api}).`,
    );
  }
  if (lines.length === 0) return null;
  return `${lines.join(' ')} Saved settings apply when the override is removed.`;
}

export function remoteSettingsResultPresentation(
  result: ShellRemoteSettingsResult,
  state: ShellRemoteSettingsState | null,
): { close: boolean; error: string | null } {
  if (!result.ok) {
    if (result.cancelled) return { close: false, error: null };
    return { close: false, error: result.error || 'Could not save server settings.' };
  }
  if (result.applied) return { close: true, error: null };
  if (hasRemoteOverrides(state)) return { close: false, error: null };
  return { close: true, error: null };
}
