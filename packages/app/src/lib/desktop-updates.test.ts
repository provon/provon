import { describe, expect, it } from 'vitest';
import { updateBadgeCopy, updateIndicatorCopy } from './desktop-updates';

describe('updateIndicatorCopy', () => {
  it('stays hidden while idle or before the bridge answers', () => {
    expect(updateIndicatorCopy({ failed: false, opening: false })).toBeNull();
    expect(
      updateIndicatorCopy({
        failed: false,
        opening: false,
        presentation: { phase: 'idle' },
      }),
    ).toBeNull();
  });

  it('offers an available update with the target version', () => {
    expect(
      updateIndicatorCopy({
        failed: false,
        opening: false,
        presentation: { phase: 'available', version: '0.2.0' },
      }),
    ).toEqual({
      label: 'Update',
      detail: 'Provon 0.2.0 is available',
      icon: 'download',
      disabled: false,
      progress: false,
    });
  });

  it('shows download progress while keeping the pill clickable', () => {
    expect(
      updateIndicatorCopy({
        failed: false,
        opening: false,
        presentation: { phase: 'downloading', version: '0.2.0', percent: 42 },
      }),
    ).toEqual({
      label: '42%',
      detail: 'Downloading update: 42%\nTarget version: 0.2.0',
      icon: 'spinner',
      disabled: false,
      progress: true,
    });
  });

  it('disables the pill while verifying, installing or opening the host card', () => {
    const verifying = updateIndicatorCopy({
      failed: false,
      opening: false,
      presentation: { phase: 'verifying', version: '0.2.0' },
    });
    expect(verifying).toMatchObject({
      label: 'Verifying update files…',
      icon: 'spinner',
      disabled: true,
    });
    const installing = updateIndicatorCopy({
      failed: false,
      opening: false,
      presentation: { phase: 'installing', version: '0.2.0' },
    });
    expect(installing).toMatchObject({ label: 'Preparing to restart…', disabled: true });
    for (const phase of ['available', 'downloading', 'ready', 'error'] as const) {
      expect(
        updateIndicatorCopy({
          failed: false,
          opening: true,
          presentation: { phase, version: '0.2.0', percent: 10 },
        })?.disabled,
      ).toBe(true);
    }
  });

  it('offers install and restart when the update is ready', () => {
    expect(
      updateIndicatorCopy({
        failed: false,
        opening: false,
        presentation: { phase: 'ready', version: '0.2.0' },
      }),
    ).toEqual({
      label: 'Install and Restart',
      detail: 'Version 0.2.0 is ready to install',
      icon: 'download',
      disabled: false,
      progress: false,
    });
  });

  it('shows classified retry copy without raw diagnostics', () => {
    expect(
      updateIndicatorCopy({
        failed: false,
        opening: false,
        presentation: { phase: 'error', failure: 'download-space' },
      }),
    ).toEqual({
      label: 'Retry update',
      detail: 'Not enough disk space to download the update. Free up space, then retry.',
      icon: 'error',
      disabled: false,
      progress: false,
    });
    expect(
      updateIndicatorCopy({
        failed: false,
        opening: false,
        presentation: { phase: 'error', failure: 'unavailable' },
      }),
    ).toMatchObject({
      label: 'Retry update',
      detail: 'Updates are not available in this build of Provon.',
      icon: 'error',
    });
  });

  it('surfaces a bridge failure as a retryable status', () => {
    expect(updateIndicatorCopy({ failed: true, opening: false })).toEqual({
      label: 'Retry update',
      detail: 'Retry update',
      icon: 'error',
      disabled: false,
      progress: false,
    });
  });
});

describe('updateBadgeCopy', () => {
  it('appears only for active updates or bridge failures', () => {
    expect(updateBadgeCopy({ failed: false, opening: false })).toBeNull();
    expect(
      updateBadgeCopy({ failed: false, opening: false, presentation: { phase: 'idle' } }),
    ).toBeNull();
    expect(
      updateBadgeCopy({
        failed: false,
        opening: false,
        presentation: { phase: 'available', version: '0.2.0' },
      }),
    ).toEqual({ label: 'Update', detail: 'Provon 0.2.0 is available' });
    expect(updateBadgeCopy({ failed: true, opening: false })).toEqual({
      label: 'Retry update',
      detail: 'Retry update',
    });
  });
});
