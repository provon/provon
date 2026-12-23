import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  Menu: { buildFromTemplate: vi.fn(() => ({})) },
  nativeImage: {
    createFromPath: vi.fn(() => ({ isEmpty: () => false, setTemplateImage: vi.fn() })),
  },
  Tray: vi.fn(() => ({
    setContextMenu: vi.fn(),
    setToolTip: vi.fn(),
    on: vi.fn(),
    destroy: vi.fn(),
  })),
}));

const { trayUpdateItem } = await import('./tray.js');

describe('trayUpdateItem', () => {
  it('reflects available, downloading, ready and idle states', () => {
    expect(trayUpdateItem({ phase: 'idle' })).toEqual({
      label: 'Check for Updates…',
      enabled: true,
    });
    expect(trayUpdateItem({ phase: 'available', version: '0.2.0' })).toEqual({
      label: 'Update to Provon 0.2.0…',
      enabled: true,
    });
    expect(trayUpdateItem({ phase: 'downloading', version: '0.2.0', percent: 42.9 })).toEqual({
      label: 'Downloading Update… 42%',
      enabled: true,
    });
    expect(trayUpdateItem({ phase: 'verifying', version: '0.2.0' })).toEqual({
      label: 'Verifying Update…',
      enabled: true,
    });
    expect(trayUpdateItem({ phase: 'ready', version: '0.2.0' })).toEqual({
      label: 'Restart to Update to 0.2.0…',
      enabled: true,
    });
    expect(trayUpdateItem({ phase: 'installing', version: '0.2.0' })).toEqual({
      label: 'Installing Update…',
      enabled: false,
    });
    expect(trayUpdateItem({ phase: 'error', failedOperation: 'check' })).toEqual({
      label: 'Check for Updates…',
      enabled: true,
    });
    expect(
      trayUpdateItem({ phase: 'error', failedOperation: 'install', version: '0.2.0' }),
    ).toEqual({
      label: 'Retry Update to Provon 0.2.0…',
      enabled: true,
    });
    expect(trayUpdateItem({ phase: 'error', failedOperation: 'install' })).toEqual({
      label: 'Retry Update…',
      enabled: true,
    });
  });
});
