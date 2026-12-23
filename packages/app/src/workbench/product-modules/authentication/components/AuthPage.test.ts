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

  it('renders the email form with prefilled credentials alongside providers', () => {
    vi.stubGlobal('__PROVON_SIGN_IN_PREFILL__', prefill);
    const html = render(AuthPage, {
      props: {
        data: {
          ...data,
          ssoProviders: [{ id: 'corp-sso', name: 'Corp SSO', canLinkAccount: false }],
        },
      },
    }).body;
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

  it('keeps the email state a string when no email or prefill is configured', () => {
    const source = readFileSync(new URL('./AuthPage.svelte', import.meta.url), 'utf8');
    expect(source).toContain("email ||= formEmail || credentialPrefill?.email || '';");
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

describe('method switcher layout', () => {
  const providers = [
    { id: 'github', name: 'GitHub', canLinkAccount: true },
    { id: 'google', name: 'Google', canLinkAccount: true },
  ];

  it('shows provider buttons above the email form on sign-in', () => {
    const html = render(AuthPage, { props: { data: { ...data, providers } } }).body;
    expect(html).toContain('id="email"');
    expect(html).toContain('id="password"');
    expect(html.indexOf('Continue with GitHub')).toBeLessThan(html.indexOf('id="email"'));
    expect(html).not.toContain('Continue with email');
    expect(html).not.toContain('Other options');
  });

  it('shows provider buttons above the email form on sign-up', () => {
    const html = render(AuthPage, {
      props: { data: { ...data, mode: 'sign-up', providers } },
    }).body;
    expect(html).toContain('id="register-email"');
    expect(html).toContain('id="register-password"');
    expect(html.indexOf('Continue with GitHub')).toBeLessThan(html.indexOf('id="register-email"'));
    expect(html).not.toContain('Sign up with email');
    expect(html).not.toContain('Other options');
  });

  it('keeps the email form visible when no providers are configured', () => {
    const html = render(AuthPage, { props: { data } }).body;
    expect(html).toContain('id="email"');
  });

  it('switches to a single-column layout on narrow viewports', () => {
    const source = readFileSync(new URL('./AuthPage.svelte', import.meta.url), 'utf8');
    expect(source).toContain('@media (max-width: 900px)');
  });
});

describe('inline field validation', () => {
  it('hides sign-up helper copy until a field is invalid', () => {
    const html = render(AuthPage, { props: { data: { ...data, mode: 'sign-up' } } }).body;
    expect(html).not.toContain('Use an email you will recognize.');
    expect(html).not.toContain('Must be at least 8 characters long.');
    expect(html).toContain('id="register-email-error"');
    expect(html).toContain('id="register-password-error"');
  });

  it('validates sign-up fields on blur and submit without native bubbles', () => {
    const source = readFileSync(new URL('./AuthPage.svelte', import.meta.url), 'utf8');
    expect(source).toContain('novalidate');
    expect(source).toContain('validateRegisterEmail');
    expect(source).toContain('validateRegisterPassword');
    expect(source).toContain('aria-invalid={registerEmailError');
    expect(source).toContain('aria-describedby={registerPasswordError');
  });

  it('keeps inline validation in the label row so field spacing stays natural', () => {
    const source = readFileSync(new URL('./AuthPage.svelte', import.meta.url), 'utf8');
    expect(source).not.toContain('field-feedback');
    expect(source).toContain('field-label-row');
    const signIn = render(AuthPage, { props: { data } }).body;
    const signUp = render(AuthPage, { props: { data: { ...data, mode: 'sign-up' } } }).body;
    expect(signIn.match(/class="field-label-row/g)?.length).toBe(2);
    expect(signUp.match(/class="field-label-row/g)?.length).toBe(2);
  });
});

describe('sign-in visual panel', () => {
  function body(): string {
    return render(AuthPage, { props: { data } }).body;
  }

  it('shows the startup orbital art with the Provon lockup', () => {
    const html = body();
    expect(html).toContain('login-visual');
    expect(html).toContain('/images/startup-background.webp');
    expect(html).toContain('orbital-meteors');
    expect(html).toContain('aria-labelledby="login-lockup-title"');
    expect(html).toContain(
      'M148 100h264v48H148zM100 148h48v216h-48zM364 148h48v216h-48zM48 232h168v48H48zM296 232h168v48H296zM100 364h264v48H100z',
    );
  });

  it('keeps the mark static instead of replaying the startup loading animation', () => {
    const source = readFileSync(new URL('./AuthPage.svelte', import.meta.url), 'utf8');
    expect(source).not.toContain('mark-frame');
    expect(source).not.toContain('mark-snake');
  });

  it('reuses the form column and keeps a brand lockup for narrow viewports', () => {
    const html = body();
    expect(html).toContain('login-stack');
    expect(html).toContain('login-brand');
    expect(html).toContain('Sign in to Provon');
    expect(html).toContain('Terms of Service');
  });
});
