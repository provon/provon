import { readFileSync } from 'node:fs';
import { render } from 'svelte/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AuthPage from './AuthPage.svelte';

vi.mock('$app/environment', () => ({ dev: false }));
vi.mock('$app/navigation', () => ({ goto: vi.fn(), invalidate: vi.fn(), replaceState: vi.fn() }));
vi.mock('$lib/api/browser-client', () => ({ apiClient: {} }));
vi.mock('$lib/auth/workspace-auth-client', () => ({
  signInToWorkspaceWithPassword: vi.fn(),
  startWorkspaceAuthProvider: vi.fn(),
}));
afterEach(() => vi.unstubAllGlobals());

const data = {
  callbackUrl: '/',
  callbackUrlExplicit: false,
  email: '',
  mode: 'sign-in' as const,
  verification: '',
  reset: false,
  verified: false,
  error: '',
  providers: [],
  ssoProviders: [],
  lastAuthMethod: null,
};

describe('sign-in public notice rendering', () => {
  it('does not show a notice without injected content', () => {
    expect(render(AuthPage, { props: { data } }).body).not.toContain('<aside');
  });
  it('renders configured public text and escapes HTML', () => {
    vi.stubGlobal('__PROVON_SIGN_IN_NOTICE__', {
      title: 'Public notice',
      lines: ['<script>bad()</script>', 'Read the instructions'],
    });
    const html = render(AuthPage, { props: { data } }).body;
    expect(html).toContain('aria-label="Public notice"');
    expect(html).toContain('&lt;script>bad()&lt;/script>');
    expect(html).not.toContain('<script>bad()</script>');
    expect(html).toContain('Read the instructions');
  });
  it.each(['sign-up', 'forgot-password', 'check-email'] as const)(
    'does not show sign-in content in %s mode',
    (mode) => {
      vi.stubGlobal('__PROVON_SIGN_IN_NOTICE__', {
        title: 'Public notice',
        lines: ['Public text'],
      });
      expect(render(AuthPage, { props: { data: { ...data, mode } } }).body).not.toContain(
        'Public notice',
      );
    },
  );
});

describe('sign-in credential prefill', () => {
  const prefill = { email: 'demo@provon.dev', password: 'provon123' };

  it('leaves the inputs empty without injected defaults', () => {
    const html = render(AuthPage, { props: { data } }).body;
    expect(html).not.toContain('demo@provon.dev');
    expect(html).not.toContain('provon123');
  });

  it('renders injected public defaults in the sign-in inputs', () => {
    vi.stubGlobal('__PROVON_SIGN_IN_PREFILL__', prefill);
    const html = render(AuthPage, { props: { data } }).body;
    expect(html).toContain('value="demo@provon.dev"');
    expect(html).toContain('value="provon123"');
  });

  it('does not prefill when an explicit email query drives the form', () => {
    vi.stubGlobal('__PROVON_SIGN_IN_PREFILL__', prefill);
    const html = render(AuthPage, {
      props: { data: { ...data, email: 'someone@provon.dev' } },
    }).body;
    expect(html).toContain('value="someone@provon.dev"');
    expect(html).not.toContain('provon123');
  });

  it.each(['sign-up', 'forgot-password', 'check-email'] as const)(
    'does not prefill in %s mode',
    (mode) => {
      vi.stubGlobal('__PROVON_SIGN_IN_PREFILL__', prefill);
      const html = render(AuthPage, { props: { data: { ...data, mode } } }).body;
      expect(html).not.toContain('demo@provon.dev');
      expect(html).not.toContain('provon123');
    },
  );

  it('expands the email form by default when prefill is configured alongside SSO', () => {
    vi.stubGlobal('__PROVON_SIGN_IN_PREFILL__', prefill);
    const html = render(AuthPage, {
      props: {
        data: {
          ...data,
          ssoProviders: [{ id: 'corp-sso', name: 'Corp SSO', canLinkAccount: false }],
        },
      },
    }).body;
    // Collapsed state renders only the "Continue with email" button, not the form.
    expect(html).toContain('id="password"');
    expect(html).toContain('value="provon123"');
  });
});

describe('provider sign-in callback preservation', () => {
  it('keeps the callback URL for browser and desktop provider flows', () => {
    const source = readFileSync(new URL('./AuthPage.svelte', import.meta.url), 'utf8');
    expect(source).toContain('desktopHost.signInWithProvider(providerId, activeCallbackUrl, {');
    expect(source).toContain(
      'startWorkspaceAuthProvider(provider, { callbackUrl: activeCallbackUrl })',
    );
  });

  it('lets the browser login page choose a method instead of auto-starting the provider', () => {
    const source = readFileSync(new URL('./AuthPage.svelte', import.meta.url), 'utf8');
    expect(source).not.toContain('providerAutoStartAttempted');
    expect(source).not.toContain('void signInWithProvider(providerId)');
  });

  it('shows desktop sign-in context and a cancel link for a desktop authorization request', () => {
    const callbackUrl = `/authorize?${new URLSearchParams({
      client_id: 'provon-desktop',
      redirect_uri: 'http://127.0.0.1:4123/callback',
      state: 'abcdefghijklmnop',
      code_challenge: 'a'.repeat(43),
      code_challenge_method: 'S256',
      provider: 'google',
    }).toString()}`;
    const html = render(AuthPage, {
      props: {
        data: {
          ...data,
          callbackUrl,
          callbackUrlExplicit: true,
          providers: [{ id: 'google', name: 'Google', canLinkAccount: true }],
        },
      },
    }).body;

    expect(html).toContain('Continue signing in to Provon Desktop.');
    expect(html).toContain('Cancel and return to Provon Desktop');
    expect(html).toContain('error=access_denied');
  });
});

describe('sign-in product panel', () => {
  function body(): string {
    return render(AuthPage, { props: { data } }).body;
  }

  it('states the positioning and both phases of the run', () => {
    const html = body();
    expect(html).toContain('Guard every call.');
    expect(html).toContain('Diagnose the whole run.');
    expect(html).toContain('During the run');
    expect(html).toContain('After the run');
  });

  it('does not claim a self-improving repair loop the product does not run', () => {
    const html = body();
    expect(html).not.toContain('Self-improving');
    expect(html).not.toContain('PR · CI · Merge');
  });
});
