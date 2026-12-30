import { describe, expect, it } from 'vitest';
import type { ShellRemoteSettingsState } from '$lib/desktop-shell/bridge';
import { remoteOverrideNotice, remoteSettingsResultPresentation } from './remote-settings-view';

function state(overrides: Partial<ShellRemoteSettingsState> = {}): ShellRemoteSettingsState {
  return {
    effective: { workbench: 'https://app.example.test', api: 'https://api.example.test' },
    defaults: { workbench: 'https://app.example.test', api: 'https://api.example.test' },
    saved: {},
    overrides: { workbench: null, api: null },
    ...overrides,
  };
}

describe('remoteOverrideNotice', () => {
  it('names cli and environment overrides with effective origins', () => {
    const notice = remoteOverrideNotice(
      state({
        effective: { workbench: 'https://wb.example', api: 'https://api.example' },
        overrides: { workbench: 'cli', api: 'env' },
      }),
    );
    expect(notice).toBe(
      'Workbench URL is overridden by a command-line flag (https://wb.example). API URL is overridden by an environment variable (https://api.example). Saved settings apply when the override is removed.',
    );
    expect(remoteOverrideNotice(state())).toBeNull();
  });
});

describe('remoteSettingsResultPresentation', () => {
  it('closes when applied or when no override remains and stays open for errors, cancel or overrides', () => {
    expect(remoteSettingsResultPresentation({ ok: true, applied: true }, state())).toEqual({
      close: true,
      error: null,
    });
    expect(remoteSettingsResultPresentation({ ok: true, applied: false }, state())).toEqual({
      close: true,
      error: null,
    });
    expect(
      remoteSettingsResultPresentation(
        { ok: true, applied: false },
        state({ overrides: { workbench: 'env', api: null } }),
      ),
    ).toEqual({ close: false, error: null });
    expect(
      remoteSettingsResultPresentation({ ok: false, error: 'bad url', cancelled: true }, state()),
    ).toEqual({ close: false, error: null });
    expect(remoteSettingsResultPresentation({ ok: false, error: 'bad url' }, state())).toEqual({
      close: false,
      error: 'bad url',
    });
  });
});
