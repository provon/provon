import type { ShellAuthStatus } from '$lib/desktop-shell/bridge';

export interface BrowserSignInPresentation {
  readonly state: ShellAuthStatus['state'];
  readonly title: string;
  readonly message: string;
  readonly primaryLabel: string;
  readonly showPrimary: boolean;
  readonly backLabel: string;
  readonly backVariant: 'outline' | 'ghost';
  readonly showFallback: boolean;
}

export const COPY_LINK_LABEL = 'Copy sign-in link';

export function browserSignInPresentation(status: ShellAuthStatus): BrowserSignInPresentation {
  if (status.state === 'waiting') {
    return {
      state: 'waiting',
      title: status.provider
        ? `Sign in with ${status.provider} in your browser`
        : 'Continue in your browser',
      message: status.message || 'This window will continue automatically.',
      primaryLabel: 'Try again',
      showPrimary: false,
      backLabel: 'Cancel sign-in',
      backVariant: 'outline',
      showFallback: true,
    };
  }
  if (status.state === 'error') {
    return {
      state: 'error',
      title: 'Sign in did not complete',
      message: status.message || 'Try again, or go back to sign in.',
      primaryLabel: 'Try again',
      showPrimary: true,
      backLabel: 'Back to sign in',
      backVariant: 'ghost',
      showFallback: false,
    };
  }
  return {
    state: 'idle',
    title: 'Sign in to Provon',
    message: status.message || 'Sign in here or continue in your browser.',
    primaryLabel: 'Continue in browser',
    showPrimary: true,
    backLabel: 'Back to sign in',
    backVariant: 'ghost',
    showFallback: false,
  };
}
