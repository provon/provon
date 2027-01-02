import type { DesktopUpdateFailureKind, DesktopUpdatePresentation } from './desktop-host';

/** Shared carrier status for the account-row indicator and collapsed sidebar badge. */
export interface DesktopUpdateView {
  readonly presentation?: DesktopUpdatePresentation;
  readonly failed: boolean;
  readonly opening: boolean;
}

export interface DesktopUpdateIndicatorCopy {
  readonly label: string;
  readonly detail: string;
  readonly icon: 'download' | 'spinner' | 'error';
  readonly disabled: boolean;
  readonly progress: boolean;
}

const BUSY_PHASES: ReadonlySet<DesktopUpdatePresentation['phase']> = new Set([
  'downloading',
  'verifying',
  'installing',
]);

const FAILURE_DETAILS: Readonly<Record<DesktopUpdateFailureKind, string>> = {
  unavailable: 'Updates are not available in this build of Provon.',
  check: 'Could not check for updates. Please try again later.',
  'check-network': 'Could not check for updates. Check your connection and try again.',
  download: 'Could not download the update. Please try again.',
  'download-network': 'Could not download the update. Check your connection and try again.',
  'download-space': 'Not enough disk space to download the update. Free up space, then retry.',
  'download-permission': 'Cannot write the update files. Check the folder permissions and retry.',
  'download-busy': 'An update file is in use. Close the program using it, then retry.',
  install: 'Could not install the update. Please try again later.',
  'install-network': 'Could not install the update. Check your connection and try again.',
  'fullscreen-timeout': 'Could not exit fullscreen. Exit fullscreen, then retry the update.',
};

const RETRY_LABEL = 'Retry update';

function updateIndicatorFor(presentation: DesktopUpdatePresentation): DesktopUpdateIndicatorCopy {
  const version = presentation.version;
  if (presentation.phase === 'available') {
    return {
      label: 'Update',
      detail: version ? `Provon ${version} is available` : 'Update available',
      icon: 'download',
      disabled: false,
      progress: false,
    };
  }
  if (presentation.phase === 'downloading') {
    const percent = Math.max(0, Math.min(100, Math.floor(presentation.percent ?? 0)));
    return {
      label: `${percent}%`,
      detail: version
        ? `Downloading update: ${percent}%\nTarget version: ${version}`
        : `Downloading update: ${percent}%`,
      icon: 'spinner',
      disabled: false,
      progress: true,
    };
  }
  if (presentation.phase === 'verifying') {
    return {
      label: 'Verifying update files…',
      detail: version
        ? `Verifying update files…\nTarget version: ${version}`
        : 'Verifying update files…',
      icon: 'spinner',
      disabled: true,
      progress: false,
    };
  }
  if (presentation.phase === 'installing') {
    return {
      label: 'Preparing to restart…',
      detail: version
        ? `Preparing to restart…\nTarget version: ${version}`
        : 'Preparing to restart…',
      icon: 'spinner',
      disabled: true,
      progress: false,
    };
  }
  if (presentation.phase === 'ready') {
    return {
      label: 'Install and Restart',
      detail: version ? `Version ${version} is ready to install` : 'Ready to install',
      icon: 'download',
      disabled: false,
      progress: false,
    };
  }
  return {
    label: RETRY_LABEL,
    detail: FAILURE_DETAILS[presentation.failure ?? 'check'],
    icon: 'error',
    disabled: false,
    progress: false,
  };
}

/**
 * Status pill beside the account row: hidden while idle, disabled while the
 * host owns a check or preparation, and clickable again for progress and retries.
 */
export function updateIndicatorCopy(view: DesktopUpdateView): DesktopUpdateIndicatorCopy | null {
  if (
    !view.failed &&
    (view.presentation === undefined ||
      view.presentation.phase === 'idle' ||
      (view.presentation.phase === 'error' && view.presentation.failure === 'unavailable'))
  ) {
    return null;
  }
  const copy =
    view.failed || view.presentation === undefined
      ? {
          label: RETRY_LABEL,
          detail: RETRY_LABEL,
          icon: 'error' as const,
          disabled: false,
          progress: false,
        }
      : updateIndicatorFor(view.presentation);
  const busy =
    view.presentation !== undefined && !view.failed && BUSY_PHASES.has(view.presentation.phase);
  return {
    ...copy,
    disabled: view.opening || (busy && view.presentation?.phase !== 'downloading'),
  };
}

/** Non-interactive dot shown on the collapsed sidebar toggle for the same state. */
export function updateBadgeCopy(
  view: DesktopUpdateView,
): { readonly label: string; readonly detail: string } | null {
  if (!view.failed && (view.presentation === undefined || view.presentation.phase === 'idle')) {
    return null;
  }
  const copy = updateIndicatorCopy(view);
  if (copy === null) return null;
  return view.failed
    ? { label: copy.label, detail: copy.label }
    : { label: copy.label, detail: copy.detail };
}
