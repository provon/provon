import { describe, expect, it } from 'vitest';
import { browserSignInPresentation } from './browser-sign-in-view';

describe('browserSignInPresentation', () => {
  it('renders the waiting state with provider name, fallback actions and cancel outline', () => {
    expect(browserSignInPresentation({ state: 'waiting', provider: 'GitHub' })).toEqual({
      state: 'waiting',
      title: 'Sign in with GitHub in your browser',
      message: 'This window will continue automatically.',
      primaryLabel: 'Try again',
      showPrimary: false,
      backLabel: 'Cancel sign-in',
      backVariant: 'outline',
      showFallback: true,
    });
    expect(browserSignInPresentation({ state: 'waiting' }).title).toBe('Continue in your browser');
  });

  it('renders error and idle states with a quiet back action', () => {
    expect(browserSignInPresentation({ state: 'error', message: 'Timed out' })).toMatchObject({
      title: 'Sign in did not complete',
      message: 'Timed out',
      primaryLabel: 'Try again',
      backLabel: 'Back to sign in',
      backVariant: 'ghost',
      showFallback: false,
    });
    expect(browserSignInPresentation({ state: 'idle' })).toMatchObject({
      title: 'Sign in to Provon',
      message: 'Sign in here or continue in your browser.',
      primaryLabel: 'Continue in browser',
    });
  });
});
