<script lang="ts">
  import { untrack } from 'svelte';
  import { dev } from '$app/environment';
  import { authErrorMessage } from '$lib/auth/auth-error';
  import { isEmailNotVerifiedError } from '$lib/auth/credential-error';
  import {
    normalizeCallbackUrl,
    normalizeEmail,
    normalizeRequiredString,
  } from '$lib/auth/form-values';
  import { rememberLastAuthMethodInBrowser } from '$lib/auth/last-auth-method';
  import { authPageHref as buildAuthPageHref } from '$lib/auth/auth-page-url';
  import { desktopAuthorizationFromCallback } from '$lib/auth/desktop-authorization';
  import { registrationErrorView } from '$lib/auth/registration-error';
  import { rememberVerificationIntentInBrowser } from '$lib/auth/verification-intent';
  import { apiClient } from '$lib/api/browser-client';
  import { getDesktopHost } from '$lib/desktop-host';
  import { configuredSignInNotice } from '$lib/auth/sign-in-notice';
  import { configuredSignInPrefill } from '$lib/auth/sign-in-prefill';
  import { registerPasswordUser, sendEmailVerification, sendPasswordReset } from '$lib/api/auth';
  import {
    signInToWorkspaceWithPassword,
    startWorkspaceAuthProvider,
  } from '$lib/auth/workspace-auth-client';
  import * as Alert from '$lib/components/ui/alert';
  import { Button } from '$lib/components/ui/button';
  import { Input } from '$lib/components/ui/input';
  import BrandLockup from '$lib/components/brand/BrandLockup.svelte';
  import EntryPageLayout from '$lib/components/shell/EntryPageLayout.svelte';
  import type { AuthProviderSummary } from '@provon/api/auth/types';
  import Eye from '@lucide/svelte/icons/eye';
  import EyeOff from '@lucide/svelte/icons/eye-off';
  import History from '@lucide/svelte/icons/history';
  import KeyRound from '@lucide/svelte/icons/key-round';
  import Mail from '@lucide/svelte/icons/mail';
  import ScanSearch from '@lucide/svelte/icons/scan-search';
  import Send from '@lucide/svelte/icons/send';
  import Shield from '@lucide/svelte/icons/shield';
  import Terminal from '@lucide/svelte/icons/terminal';

  type Provider = AuthProviderSummary;
  type SsoProvider = AuthProviderSummary;
  type LastAuthMethod = 'email' | 'sso' | (string & {});

  let { data } = $props<{
    data: {
      callbackUrl: string;
      callbackUrlExplicit: boolean;
      provider?: string;
      email: string;
      mode: 'sign-in' | 'sign-up' | 'forgot-password' | 'check-email';
      verification: string;
      reset: boolean;
      verified: boolean;
      error: string;
      providers: Provider[];
      ssoProviders: SsoProvider[];
      lastAuthMethod: LastAuthMethod | null;
    };
  }>();

  const SOCIAL_PROVIDER_META: Record<string, { label: string }> = {
    apple: { label: 'Apple' },
    github: { label: 'GitHub' },
    google: { label: 'Google' },
  };

  const GUARDRAIL_MODES = [
    { value: 'enforce', label: 'Enforce' },
    { value: 'audit', label: 'Audit' },
    { value: 'off', label: 'Off' },
  ];

  const signInNotice = configuredSignInNotice();
  const signInPrefill = configuredSignInPrefill();
  let formEmail = $derived(data.email);
  // Build-time public defaults apply only to a plain sign-in visit. An explicit
  // ?email= means the caller is on a specific account flow, so both fields stay
  // unmanaged instead of injecting a public demo password into that flow.
  let credentialPrefill = $derived(
    data.mode === 'sign-in' && !formEmail ? signInPrefill : null,
  );
  // Seed directly from props (untracked) so the values are present in the
  // SSR-rendered inputs; the effect below refills them after in-place data updates.
  let email = $state(untrack(() => formEmail || credentialPrefill?.email || ''));
  let password = $state(untrack(() => credentialPrefill?.password ?? ''));
  let error = $state('');
  let loading = $state(false);
  let submitting = $state(false);
  let passwordVisible = $state(false);
  let success = $state(false);
  let delivery = $state('');
  let verificationResent = $state(false);
  let isSignUp = $derived(data.mode === 'sign-up');
  let isForgotPassword = $derived(data.mode === 'forgot-password');
  let isCheckEmail = $derived(data.mode === 'check-email');
  let showSignInNotice = $derived(data.mode === 'sign-in' && signInNotice !== null);
  let activeCallbackUrl = $derived(data.callbackUrl);
  let verificationDeliveryFailed = $derived(
    isCheckEmail && data.verification === 'failed' && !verificationResent,
  );
  let hasStatus = $derived(
    Boolean(
      data.verified ||
        data.reset ||
        error ||
        success ||
        verificationResent ||
        verificationDeliveryFailed,
    ),
  );
  let busy = $derived(loading || submitting);
  const desktopAuthorization = $derived(desktopAuthorizationFromCallback(data.callbackUrl));
  let showDesktopContext = $derived(
    Boolean(desktopAuthorization) && (data.mode === 'sign-in' || data.mode === 'sign-up'),
  );

  // Social OAuth buttons, with the last-used or requested provider surfaced first.
  let socialProviders = $derived(
    data.providers
      .filter((provider: Provider) => provider.id in SOCIAL_PROVIDER_META)
      .sort((a: Provider, b: Provider) => rankProvider(a.id) - rankProvider(b.id)),
  );
  let ssoProviders = $derived(
    [...data.ssoProviders].sort((a: SsoProvider, b: SsoProvider) => rankProvider(a.id) - rankProvider(b.id)),
  );
  let hasSocialProviders = $derived(socialProviders.length > 0);
  let hasSsoProviders = $derived(ssoProviders.length > 0);
  // When no OAuth/SSO is configured, the email form is the only path and stays open.
  let hasAlternativeMethods = $derived(hasSocialProviders || hasSsoProviders);
  let emailIsLastUsed = $derived(data.lastAuthMethod === 'email');
  // Email is progressively disclosed: collapsed behind a "Continue with email" entry.
  // It auto-expands when it is the sole available method or when public defaults
  // are configured, so prefilled credentials are never hidden behind a collapsed entry.
  let emailExpanded = $state(false);
  let emailDefaultOpen = $derived(!hasAlternativeMethods || credentialPrefill !== null);
  let showEmailForm = $derived(emailExpanded || emailDefaultOpen);

  function rankProvider(providerId: string): number {
    if (data.lastAuthMethod && providerId === data.lastAuthMethod) return 0;
    if (data.provider && providerId === data.provider) return 1;
    return 2;
  }

  function formErrorTitle(mode: string | undefined): string {
    if (mode === 'forgot-password') return 'Unable to send reset link';
    if (mode === 'sign-up') return 'Registration failed';
    if (mode === 'check-email') return 'Unable to resend email';
    return 'Sign in failed';
  }

  // Auth controls use ONE fixed height (40px) and 16px input text at every
  // breakpoint: the height never shifts as the viewport changes, and 16px keeps
  // iOS Safari from auto-zooming inputs on focus. The important `md:` variant
  // deterministically overrides the base Input's own responsive md text size.
  const authInputClass = 'h-11 text-control md:text-control! w-full rounded-lg border-border bg-card px-3.5 text-foreground shadow-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30';
  const authPrimaryButtonClass = 'h-11 w-full rounded-full px-3 text-body font-medium shadow-none';
  const authProviderButtonClass = 'relative flex h-11 w-full items-center justify-center gap-2 rounded-full border border-border bg-card px-3 text-label font-medium text-foreground shadow-none hover:bg-muted hover:text-foreground';

  $effect(() => {
    email ||= formEmail || credentialPrefill?.email;
    error ||= authErrorMessage(data.error);
  });

  function socialProviderLabel(providerId: string): string {
    return SOCIAL_PROVIDER_META[providerId]?.label ?? providerId;
  }

  async function signInWithProvider(providerId: string) {
    loading = true;
    error = '';

    const provider = [...data.providers, ...data.ssoProviders].find((item) => item.id === providerId);
    if (!provider) {
      if (desktopAuthorization) {
        window.location.href = desktopAuthorization.failureUrl;
        return;
      }
      error = 'Unable to start sign in. Please try again.';
      loading = false;
      return;
    }
    // Remember the method now: the redirect leaves the page before any server
    // action could record it. SSO providers collapse to a single "sso" marker.
    const isSso = data.ssoProviders.some((item: SsoProvider) => item.id === providerId);
    rememberLastAuthMethodInBrowser(isSso ? 'sso' : providerId);

    try {
      // Desktop hosts delegate third-party sign-in to the system browser so the
      // user's existing provider session is reused and handed back via loopback.
      const desktopHost = getDesktopHost();
      if (desktopHost?.signInWithProvider) {
        await desktopHost.signInWithProvider(providerId, activeCallbackUrl, {
          ...(email.trim() ? { email: email.trim() } : {}),
          providerName: provider.name,
        });
        return;
      }
      await startWorkspaceAuthProvider(provider, { callbackUrl: activeCallbackUrl });
    } catch (signInError) {
      console.error('Provider sign in failed', signInError);
      if (desktopAuthorization) {
        window.location.href = desktopAuthorization.failureUrl;
        return;
      }
      error = 'Unable to start sign in. Please try again.';
      loading = false;
    }
  }

  async function handleCredentialSignIn(event: SubmitEvent) {
    event.preventDefault();
    if (submitting || busy) return;

    const form = event.currentTarget as HTMLFormElement;
    const formData = new FormData(form);
    const submittedEmail = normalizeEmail(formData.get('email'));
    const password = normalizeRequiredString(formData.get('password'));
    const callbackUrl = normalizeCallbackUrl(formData.get('callbackUrl')) ?? activeCallbackUrl;

    if (!submittedEmail || !password) {
      error = 'Email and password are required';
      return;
    }

    submitting = true;
    error = '';

    try {
      await signInToWorkspaceWithPassword({
        email: submittedEmail,
        password,
        callbackUrl,
      });
      // Success navigation is handled by signInToWorkspaceWithPassword.
    } catch (signInError) {
      if (isEmailNotVerifiedError(signInError)) {
        window.location.href = authPageHref({
          mode: 'check-email',
          email: submittedEmail,
          callbackUrl,
        });
        return;
      }
      console.error('Credential sign in failed', signInError);
      error = 'Unable to sign in with those credentials.';
      submitting = false;
    }
  }

  async function handleRegister(event: SubmitEvent) {
    event.preventDefault();
    if (submitting || busy) return;

    const form = event.currentTarget as HTMLFormElement;
    const formData = new FormData(form);
    const submittedEmail = normalizeEmail(formData.get('email'));
    const password = normalizeRequiredString(formData.get('password'));
    const callbackUrl = normalizeCallbackUrl(formData.get('callbackUrl')) ?? activeCallbackUrl;

    if (!submittedEmail) {
      error = 'A valid email is required';
      return;
    }

    if (!password || password.length < 8) {
      error = 'Password must be at least 8 characters long';
      return;
    }

    submitting = true;
    error = '';

    try {
      const registration = await registerPasswordUser(apiClient, {
        email: submittedEmail,
        name: null,
        password,
      });
      rememberVerificationIntentInBrowser({ email: submittedEmail, callbackUrl });
      window.location.href = authPageHref({
        mode: 'check-email',
        email: submittedEmail,
        callbackUrl,
        verification: registration.delivery,
      });
    } catch (registerError) {
      const failure = registrationErrorView(registerError);
      error = failure.message;
      submitting = false;
    }
  }

  async function handleResendVerification(event: SubmitEvent) {
    event.preventDefault();
    if (submitting || busy) return;

    const form = event.currentTarget as HTMLFormElement;
    const formData = new FormData(form);
    const submittedEmail = normalizeEmail(formData.get('email'));

    if (!submittedEmail) {
      error = 'A valid email is required';
      return;
    }

    submitting = true;
    error = '';

    try {
      await sendEmailVerification(apiClient, { email: submittedEmail });
      verificationResent = true;
    } catch (resendError) {
      console.error('Email verification delivery failed', resendError);
      error = 'Unable to send a verification email right now.';
    } finally {
      submitting = false;
    }
  }

  async function handleForgotPassword(event: SubmitEvent) {
    event.preventDefault();
    if (submitting || busy) return;

    const form = event.currentTarget as HTMLFormElement;
    const formData = new FormData(form);
    const submittedEmail = normalizeEmail(formData.get('email'));

    if (!submittedEmail) {
      error = 'A valid email is required';
      return;
    }

    submitting = true;
    error = '';
    success = false;

    try {
      const result = await sendPasswordReset(apiClient, { email: submittedEmail });
      success = true;
      delivery = result?.delivery ?? 'hidden';
    } catch (forgotError) {
      console.error('Password reset delivery failed', forgotError);
      error = 'Unable to send a reset link right now.';
    } finally {
      submitting = false;
    }
  }

  function authPageHref(input: {
    mode?: 'sign-in' | 'sign-up' | 'forgot-password' | 'check-email';
    email?: string;
    callbackUrl?: string;
    verification?: string;
  } = {}): string {
    const base = buildAuthPageHref({
      mode: input.mode,
      email: input.email,
      callbackUrl: input.callbackUrl ?? activeCallbackUrl,
      includeCallbackUrl: data.callbackUrlExplicit,
    });
    if (!input.verification) return base;
    const [pathname, query] = base.split('?');
    const params = new URLSearchParams(query);
    params.set('verification', input.verification);
    return `${pathname}?${params.toString()}`;
  }
</script>

<svelte:head>
  <title>{isCheckEmail ? 'Check your email' : isForgotPassword ? 'Reset password' : isSignUp ? 'Create account' : 'Sign in'} · Provon</title>
</svelte:head>

{#snippet lastUsedPill()}
  <span class="last-used" aria-label="Last used">
    <History class="size-3" />
    Last used
  </span>
{/snippet}

{#snippet googleIcon()}
  <svg class="size-4" viewBox="0 0 24 24" aria-hidden="true">
    <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
    <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
    <path fill="#FBBC05" d="M5.84 14.1c-.22-.66-.35-1.36-.35-2.1s.13-1.44.35-2.1V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l3.66-2.84z" />
    <path fill="#EA4335" d="M12 5.37c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06L5.84 9.9C6.71 7.3 9.14 5.37 12 5.37z" />
  </svg>
{/snippet}

{#snippet githubIcon()}
  <svg class="size-4" viewBox="0 0 24 24" aria-hidden="true">
    <path fill="currentColor" d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.1.79-.25.79-.56v-2.16c-3.2.7-3.87-1.36-3.87-1.36-.53-1.33-1.28-1.68-1.28-1.68-1.04-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.02 1.75 2.68 1.24 3.34.95.1-.74.4-1.24.73-1.53-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.28 1.18-3.09-.12-.29-.51-1.46.11-3.04 0 0 .97-.31 3.16 1.18A10.9 10.9 0 0 1 12 6.03c.98 0 1.96.13 2.88.39 2.19-1.49 3.15-1.18 3.15-1.18.63 1.58.24 2.75.12 3.04.74.81 1.18 1.83 1.18 3.09 0 4.42-2.69 5.39-5.25 5.68.41.36.78 1.06.78 2.14v3.16c0 .31.21.67.79.56A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5z" />
  </svg>
{/snippet}

<!-- OAuth + SSO buttons, ordered with the last-used method first. -->
{#snippet alternativeMethods()}
  {#if hasSocialProviders}
    <div class="method-stack" aria-label="Continue with a connected account">
      {#each socialProviders as provider (provider.id)}
        <Button
          class={authProviderButtonClass}
          type="button"
          disabled={busy}
          aria-label={`Continue with ${socialProviderLabel(provider.id)}`}
          onclick={() => void signInWithProvider(provider.id)}
        >
          {#if provider.id === 'google'}
            {@render googleIcon()}
          {:else if provider.id === 'github'}
            {@render githubIcon()}
          {:else}
            <KeyRound class="size-4" />
          {/if}
          <span>Continue with {socialProviderLabel(provider.id)}</span>
          {#if data.lastAuthMethod === provider.id}
            {@render lastUsedPill()}
          {/if}
        </Button>
      {/each}
    </div>
  {/if}

  {#if hasSsoProviders}
    <div class="method-stack" aria-label="Enterprise single sign-on">
      {#each ssoProviders as provider (provider.id)}
        <Button
          class={authProviderButtonClass}
          type="button"
          disabled={busy}
          aria-label={`Continue with ${provider.name}`}
          onclick={() => void signInWithProvider(provider.id)}
        >
          <KeyRound class="size-4" />
          <span>Continue with {provider.name}</span>
          {#if data.lastAuthMethod === 'sso'}
            {@render lastUsedPill()}
          {/if}
        </Button>
      {/each}
    </div>
  {/if}
{/snippet}

<!-- Email/password, progressively disclosed behind a "Continue with email" entry. -->
{#snippet emailBlock()}
  {#if !showEmailForm}
    <div class="method-stack">
      <Button
        class={authProviderButtonClass}
        type="button"
        aria-expanded={emailExpanded}
        onclick={() => (emailExpanded = true)}
      >
        <Mail class="size-4" />
        <span>{isSignUp ? 'Sign up with email' : 'Continue with email'}</span>
        {#if emailIsLastUsed}
          {@render lastUsedPill()}
        {/if}
      </Button>
    </div>
  {:else if isSignUp}
    <form class="login-form" method="POST" onsubmit={handleRegister}>
      <Input type="hidden" name="callbackUrl" value={activeCallbackUrl} />
      <div class="field-group compact-field">
        <label for="register-email">Email</label>
        <Input class={authInputClass} id="register-email" name="email" type="email" autocomplete="email" inputmode="email" autocapitalize="none" autocorrect="off" spellcheck={false} required value={formEmail} />
        <p class="field-help">Use an email you will recognize.</p>
      </div>
      <div class="field-group">
        <label for="register-password">Password</label>
        <div class="password-input">
          <Input class={`${authInputClass} pr-11`} id="register-password" name="password" type={passwordVisible ? 'text' : 'password'} autocomplete="new-password" autocapitalize="none" autocorrect="off" spellcheck={false} required minlength={8} />
          <button
            class="password-toggle"
            type="button"
            aria-label={passwordVisible ? 'Hide password' : 'Show password'}
            aria-pressed={passwordVisible}
            onclick={() => (passwordVisible = !passwordVisible)}
          >
            {#if passwordVisible}<EyeOff class="size-4" />{:else}<Eye class="size-4" />{/if}
          </button>
        </div>
      </div>
      <p class="password-help">Must be at least 8 characters long.</p>
      <Button class={authPrimaryButtonClass} type="submit" disabled={submitting}>
        {submitting ? 'Creating account...' : 'Create account'}
      </Button>
    </form>
  {:else}
    <form class="login-form" method="POST" onsubmit={handleCredentialSignIn}>
      <Input type="hidden" name="callbackUrl" value={activeCallbackUrl} />
      <div class="field-group">
        <label for="email">Email</label>
        <Input class={authInputClass} id="email" name="email" type="email" bind:value={email} autocomplete="email" inputmode="email" autocapitalize="none" autocorrect="off" spellcheck={false} required />
      </div>
      <div class="field-group">
        <label for="password">Password</label>
        <div class="password-input">
          <Input class={`${authInputClass} pr-11`} id="password" name="password" type={passwordVisible ? 'text' : 'password'} bind:value={password} autocomplete="current-password" autocapitalize="none" autocorrect="off" spellcheck={false} required />
          <button
            class="password-toggle"
            type="button"
            aria-label={passwordVisible ? 'Hide password' : 'Show password'}
            aria-pressed={passwordVisible}
            onclick={() => (passwordVisible = !passwordVisible)}
          >
            {#if passwordVisible}<EyeOff class="size-4" />{:else}<Eye class="size-4" />{/if}
          </button>
        </div>
      </div>
      <div class="forgot-row">
        <a href={authPageHref({ mode: 'forgot-password', email, callbackUrl: data.callbackUrl })}>Forgot your password?</a>
      </div>
      <Button class={authPrimaryButtonClass} type="submit" disabled={busy}>{submitting ? 'Signing in...' : 'Sign in'}</Button>
    </form>
  {/if}
{/snippet}

<EntryPageLayout>
  <main class="login-shell" aria-labelledby="login-title">
    <section class="login-panel">
      <div class="login-stack">
        <a class="login-brand" href="/" aria-label="Provon home">
          <BrandLockup />
        </a>
        <div class="login-copy">
          <h1 id="login-title">{isCheckEmail ? 'Check your email' : isForgotPassword ? 'Reset your password' : isSignUp ? 'Create your Provon account' : 'Sign in to Provon'}</h1>
        </div>

        {#if showDesktopContext && desktopAuthorization}
          <p class="desktop-context" role="note">
            Continue signing in to Provon Desktop.
            <a href={desktopAuthorization.cancelUrl}>Cancel and return to Provon Desktop</a>
          </p>
        {/if}

        {#if hasStatus}
          <div class="status-stack" aria-live="polite">
            {#if verificationDeliveryFailed}
              <Alert.Root variant="destructive">
                <Alert.Title>Email could not be sent</Alert.Title>
                <Alert.Description>
                  Your account was created. Request another verification email to continue.
                </Alert.Description>
              </Alert.Root>
            {/if}
            {#if data.verified}
              <Alert.Root>
                <Alert.Title>Email verified</Alert.Title>
                <Alert.Description>Your email address has been verified. You can continue signing in.</Alert.Description>
              </Alert.Root>
            {/if}
            {#if verificationResent}
              <Alert.Root>
                <Alert.Title>Check your email</Alert.Title>
                <Alert.Description>
                  If an unverified account exists, a verification email is on its way. Recently sent
                  links remain valid.
                </Alert.Description>
              </Alert.Root>
            {/if}
            {#if data.reset}
              <Alert.Root>
                <Alert.Title>Password updated</Alert.Title>
                <Alert.Description>Your password has been reset. Sign in with your new password.</Alert.Description>
              </Alert.Root>
            {/if}
            {#if error}
              <Alert.Root variant="destructive">
                <Alert.Title>{formErrorTitle(data.mode)}</Alert.Title>
                <Alert.Description>
                  {error}
                  {#if !isSignUp && !isForgotPassword && !isCheckEmail}
                    {' '}<a href={authPageHref({ mode: 'forgot-password', email, callbackUrl: data.callbackUrl })}>Forgot your password?</a>
                  {/if}
                </Alert.Description>
              </Alert.Root>
            {/if}
            {#if success}
              <Alert.Root>
                <Alert.Title>Check your email</Alert.Title>
                <Alert.Description>
                  If an account exists for that email, a reset link has been sent{dev && delivery === 'logged' ? ' and logged to the server console during local development' : ''}.
                </Alert.Description>
              </Alert.Root>
            {/if}
          </div>
        {/if}

        {#if showSignInNotice && signInNotice}
          <aside class="sign-in-notice" aria-label={signInNotice.title}>
            <span class="sign-in-notice-title">{signInNotice.title}</span>
            {#each signInNotice.lines as line}
              <span>{line}</span>
            {/each}
          </aside>
        {/if}

        {#if isCheckEmail}
          <div class="check-email-content">
            <div class="mail-status" aria-hidden="true">
              <Mail class="size-5" />
            </div>
            <p>
              {verificationDeliveryFailed
                ? 'Use the button below to send a new verification link.'
                : `Open the verification link sent to your inbox to activate your account${dev && data.verification === 'logged' ? ', or use the link logged to the server console during local development' : ''}.`}
            </p>
            <p class="field-help">It may take a minute to arrive. Check your spam folder before requesting another email.</p>
            <form method="POST" onsubmit={handleResendVerification}>
              <Input type="hidden" name="email" value={formEmail} />
              <Input type="hidden" name="callbackUrl" value={activeCallbackUrl} />
              <Button class={authPrimaryButtonClass} variant="outline" type="submit" disabled={submitting}>
                {submitting ? 'Sending...' : 'Resend verification email'}
              </Button>
            </form>
          </div>
        {:else if isForgotPassword}
          <form class="login-form" method="POST" onsubmit={handleForgotPassword}>
            <Input type="hidden" name="callbackUrl" value={activeCallbackUrl} />
            <div class="field-group compact-field">
              <label for="reset-email">Email</label>
              <Input class={authInputClass} id="reset-email" name="email" type="email" autocomplete="email" inputmode="email" autocapitalize="none" autocorrect="off" spellcheck={false} required value={formEmail} />
              <p class="field-help">If the account exists, we will send a secure reset link.</p>
            </div>
            <Button class={authPrimaryButtonClass} type="submit" disabled={submitting}>
              {submitting ? 'Sending...' : 'Send reset link'}
            </Button>
          </form>
        {:else if emailIsLastUsed}
          {@render emailBlock()}
          {#if hasAlternativeMethods}
            <div class="divider"><span>or</span></div>
            {@render alternativeMethods()}
          {/if}
        {:else}
          {@render alternativeMethods()}
          {#if hasAlternativeMethods}
            <div class="divider"><span>or</span></div>
          {/if}
          {@render emailBlock()}
        {/if}

        <p class="auth-switch">
          {isCheckEmail ? 'Already verified?' : isForgotPassword ? 'Remembered your password?' : isSignUp ? 'Already have an account?' : 'New to Provon?'}
          {#if isCheckEmail}
            <a href={authPageHref({ mode: 'sign-in', email: formEmail, callbackUrl: activeCallbackUrl })}>Sign in</a>
          {:else if isForgotPassword}
            <a href={authPageHref({ mode: 'sign-in', callbackUrl: activeCallbackUrl })}>Back to sign in</a>
          {:else if isSignUp}
            <a href={authPageHref({ mode: 'sign-in', callbackUrl: activeCallbackUrl })}>Sign in</a>
          {:else}
            <a href={authPageHref({ mode: 'sign-up', callbackUrl: data.callbackUrl })}>Sign up</a>
          {/if}
        </p>
      </div>
    </section>

    <section class="visual-panel" aria-label="How Provon guards and diagnoses agent runs">
      <div class="visual-panel-content">
        <div class="visual-copy">
          <h2>Guard every call.<br />Diagnose the whole run.</h2>
        </div>

        <div class="loop-map">
          <p class="phase-label">During the run</p>

          <div class="flow-node">
            <span class="agent-icons" aria-hidden="true">
              <img src="/icons/claudecode.svg" alt="" />
              <img src="/icons/codex.svg" alt="" />
              <img src="/icons/deepseek.svg" alt="" />
            </span>
            <span class="node-title">Your agent</span>
          </div>

          <div class="fork-connector" aria-hidden="true"><span></span></div>

          <div class="entry-row">
            <div class="flow-node">
              <span class="brand-icon" aria-hidden="true">
                <img src="/icons/gateway.svg" alt="" />
              </span>
              <span class="node-title">API</span>
            </div>
            <div class="flow-node">
              <span class="brand-icon" aria-hidden="true"><Terminal class="size-4" /></span>
              <span class="node-title">Agent hooks</span>
            </div>
          </div>

          <div class="fork-connector merge-connector" aria-hidden="true"><span></span></div>

          <div class="flow-node">
            <span class="node-icon" aria-hidden="true"><Shield class="size-4" /></span>
            <span class="node-title">Guardrails</span>
            <span class="mode-switch" aria-hidden="true">
              {#each GUARDRAIL_MODES as mode (mode.value)}
                <span class="mode-option" class:mode-option-active={mode.value === 'enforce'}>
                  {mode.label}
                </span>
              {/each}
            </span>
          </div>

          <div class="phase-break">
            <p class="phase-label">After the run</p>
            <span
              class="flow-connector phase-break-line"
              style="--flow-delay: 1.6s"
              aria-hidden="true"
            ></span>
          </div>

          <div class="flow-node">
            <span class="node-icon" aria-hidden="true"><ScanSearch class="size-4" /></span>
            <span class="node-title">Finding</span>
            <span class="node-status"><span class="status-dot severity-dot" aria-hidden="true"></span>High</span>
          </div>

          <span class="flow-connector" style="--flow-delay: 3.2s" aria-hidden="true"></span>

          <div class="flow-node">
            <span class="node-icon" aria-hidden="true"><Send class="size-4" /></span>
            <span class="node-title">Handoff</span>
            <span class="handoff-meta">
              <span class="tracker-icons" aria-hidden="true">
                <img class="tracker-icon dark:invert" src="/icons/github.svg" alt="" />
                <img class="tracker-icon" src="/icons/gitlab.svg" alt="" />
                <img class="tracker-icon dark:invert" src="/icons/linear.svg" alt="" />
                <img class="tracker-icon" src="/icons/jira.svg" alt="" />
              </span>
              <span class="sr-only">GitHub, GitLab, Linear, Jira</span>
              <span class="node-status"><span class="status-dot tracked-dot" aria-hidden="true"></span>Tracked</span>
            </span>
          </div>
        </div>
      </div>
    </section>
  </main>

  <p class="terms-copy">
    By continuing, you agree to our
    <a href="https://provon.dev/terms">Terms of Service</a>
    and
    <a href="https://provon.dev/privacy">Privacy Policy</a>.
  </p>
</EntryPageLayout>

<style>
  .login-shell {
    width: min(100%, 980px);
    min-height: 520px;
    display: grid;
    grid-template-columns: 0.95fr 1.05fr;
    overflow: hidden;
    border: 1px solid var(--border);
    border-radius: 20px;
    background: var(--card);
    box-shadow: none;
  }

  .login-panel {
    padding: 48px 56px;
    display: flex;
    flex-direction: column;
    justify-content: center;
  }

  /* One brand lockup for every breakpoint: the form column owns identity,
     the visual panel owns the product story. */
  .login-stack {
    display: flex;
    flex-direction: column;
    width: min(100%, 340px);
    margin: 0 auto;
  }

  .login-brand {
    display: inline-flex;
    align-self: flex-start;
    margin-bottom: 28px;
    color: var(--foreground);
    text-decoration: none;
  }

  .login-copy {
    width: 100%;
    margin: 0 0 28px;
    text-align: left;
  }

  .login-copy h1 {
    margin: 0;
    color: var(--foreground);
    font-size: var(--text-panel-title);
    line-height: var(--text-panel-title--line-height);
    font-weight: 500;
    letter-spacing: var(--tracking-tight-title);
  }

  .status-stack {
    display: grid;
    gap: 12px;
    margin-bottom: 20px;
  }

  .desktop-context {
    margin: -12px 0 20px;
    color: var(--muted-foreground);
    font-size: var(--text-label);
    line-height: 1.45;
  }

  .desktop-context a {
    color: var(--foreground);
    font-weight: 500;
    text-decoration: underline;
    text-underline-offset: 3px;
  }

  .sign-in-notice {
    display: grid;
    gap: 4px;
    margin-bottom: 16px;
    padding: 14px 16px;
    border: 1px solid var(--border);
    border-radius: 12px;
    background: var(--muted);
    color: var(--muted-foreground);
    font-size: var(--text-caption);
    line-height: 1.4;
  }

  .sign-in-notice-title {
    color: var(--foreground);
    font-size: var(--text-label);
    font-weight: 500;
  }

  .login-form,
  .method-stack,
  .divider,
  .check-email-content,
  .status-stack,
  .sign-in-notice,
  .auth-switch {
    width: 100%;
  }

  .field-group {
    display: grid;
    gap: 8px;
    margin-bottom: 16px;
  }

  .field-group label {
    color: var(--foreground);
    font-size: var(--text-label);
    font-weight: 500;
    letter-spacing: 0;
    text-transform: none;
  }

  /* Forgot password sits below the password input (not on the label row),
     so DOM order = visual order = tab order: Email → Password → Forgot. */
  .forgot-row {
    display: flex;
    justify-content: flex-end;
    margin: -8px 0 16px;
  }

  .forgot-row a {
    color: var(--muted-foreground);
    font-size: var(--text-label);
    font-weight: 500;
    text-decoration: none;
    transition: color 0.15s ease;
  }

  .forgot-row a:hover,
  .auth-switch a:hover,
  .terms-copy a:hover {
    color: var(--foreground);
  }

  .compact-field {
    margin-bottom: 16px;
  }

  .password-input {
    position: relative;
  }

  .password-toggle {
    position: absolute;
    inset-block: 0;
    right: 0;
    display: grid;
    width: 44px;
    place-items: center;
    border: 0;
    border-radius: 0 var(--radius) var(--radius) 0;
    background: transparent;
    color: var(--muted-foreground);
    cursor: pointer;
    transition: color 0.15s ease;
  }

  .password-toggle:hover {
    color: var(--foreground);
  }

  .password-toggle:focus-visible {
    outline: none;
    box-shadow: 0 0 0 2px color-mix(in oklab, var(--ring) 30%, transparent);
  }

  .field-help,
  .password-help {
    margin: 0;
    color: var(--muted-foreground);
    font-size: var(--text-caption);
    line-height: 1.4;
  }

  .check-email-content {
    display: grid;
    justify-items: center;
    gap: 12px;
    text-align: center;
  }

  .check-email-content > p {
    margin: 0;
    color: var(--foreground);
    font-size: var(--text-body);
    line-height: 1.5;
  }

  .check-email-content > .field-help {
    color: var(--muted-foreground);
  }

  .check-email-content form {
    width: 100%;
    margin-top: 4px;
  }

  .mail-status {
    display: grid;
    width: 44px;
    height: 44px;
    place-items: center;
    border-radius: 999px;
    background: color-mix(in oklab, var(--primary) 10%, transparent);
    color: var(--primary);
  }

  .password-help {
    margin: 0 0 16px;
  }

  .method-stack {
    display: grid;
    gap: 12px;
  }

  .method-stack + .method-stack {
    margin-top: 12px;
  }

  .last-used {
    position: absolute;
    right: 10px;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 6px;
    border-radius: 999px;
    background: var(--primary);
    color: var(--primary-foreground);
    font-size: var(--text-micro);
    line-height: var(--text-micro--line-height);
    font-weight: 600;
    letter-spacing: 0;
    text-transform: none;
  }

  .divider {
    display: flex;
    align-items: center;
    gap: 12px;
    margin: 20px auto;
    color: var(--muted-foreground);
    font-size: var(--text-caption);
    letter-spacing: 0;
    font-weight: 500;
  }

  .divider::before,
  .divider::after {
    content: "";
    height: 1px;
    flex: 1;
    background: var(--border);
  }

  .auth-switch {
    margin: 32px 0 0;
    color: var(--muted-foreground);
    text-align: left;
    font-size: var(--text-body);
    font-weight: 500;
  }

  .auth-switch a,
  .terms-copy a {
    color: var(--foreground);
    font-weight: 500;
    text-decoration: underline;
    text-underline-offset: 3px;
  }

  /* Product story: guard during the run, diagnose after it. */
  .visual-panel {
    display: flex;
    flex-direction: column;
    justify-content: center;
    border-left: 1px solid var(--border);
    background: var(--muted);
    padding: 40px;
    color: var(--foreground);
    overflow: hidden;
  }

  .visual-panel-content {
    display: flex;
    flex-direction: column;
    gap: 24px;
    width: min(100%, 430px);
    margin: 0 auto;
  }

  .visual-copy {
    animation: panel-rise 520ms cubic-bezier(0.22, 1, 0.36, 1) 40ms both;
  }

  .visual-copy h2 {
    margin: 0;
    color: var(--foreground);
    font-size: var(--text-heading);
    font-weight: 500;
    letter-spacing: var(--tracking-tight-title);
    line-height: var(--leading-panel-title);
  }

  .loop-map {
    display: grid;
    justify-items: stretch;
    width: 100%;
    animation: panel-rise 560ms cubic-bezier(0.22, 1, 0.36, 1) 140ms both;
  }

  .phase-label {
    margin: 0 0 8px;
    color: var(--muted-foreground);
    font-size: var(--text-micro);
    line-height: var(--text-micro--line-height);
    font-weight: 500;
  }

  /* The phase label sits beside the spine instead of interrupting it, so the
     connector stays continuous from the gateway into the trace. */
  .phase-break {
    position: relative;
    display: flex;
    align-items: center;
    min-height: 32px;
  }

  .phase-break .phase-label {
    margin: 0;
  }

  .entry-row {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
    width: 100%;
  }

  .fork-connector {
    position: relative;
    width: calc(50% + 5px);
    height: 18px;
    margin: 0 auto;
  }

  .fork-connector::before {
    content: "";
    position: absolute;
    top: 8px;
    right: 0;
    left: 0;
    border-top: 1px solid var(--border);
  }

  .fork-connector::after {
    content: "";
    position: absolute;
    top: 8px;
    right: 0;
    bottom: 0;
    left: 0;
    border-right: 1px solid var(--border);
    border-left: 1px solid var(--border);
  }

  .fork-connector span {
    position: absolute;
    top: 0;
    left: 50%;
    height: 9px;
    border-left: 1px solid var(--border);
  }

  .merge-connector {
    transform: rotate(180deg);
  }

  .flow-node {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    min-height: 44px;
    border: 1px solid var(--border);
    border-radius: 12px;
    background: var(--card);
    padding: 0 12px;
    color: var(--foreground);
    line-height: 1;
  }

  .node-title {
    font-size: var(--text-caption);
    font-weight: 500;
    line-height: 1.15;
  }

  .agent-icons {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    flex: 0 0 auto;
  }

  .agent-icons img {
    width: 16px;
    height: 16px;
    object-fit: contain;
  }

  .brand-icon,
  .node-icon {
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    flex: 0 0 auto;
    border-radius: 5px;
  }

  .brand-icon img {
    width: 16px;
    height: 16px;
    object-fit: contain;
  }

  .node-icon {
    background: color-mix(in oklab, var(--primary) 9%, transparent);
    color: var(--primary);
  }

  .mode-switch {
    display: inline-flex;
    align-items: center;
    height: 26px;
    margin-left: auto;
    padding: 2px;
    border: 1px solid var(--border);
    border-radius: 999px;
    background: var(--muted);
  }

  .mode-option {
    position: relative;
    display: inline-flex;
    align-items: center;
    height: 100%;
    padding: 0 8px;
    border: 1px solid transparent;
    border-radius: 999px;
    color: var(--muted-foreground);
    font-size: var(--text-micro);
    line-height: 1;
    font-weight: 500;
    white-space: nowrap;
    user-select: none;
  }

  .mode-option-active {
    border-color: var(--border);
    background: var(--card);
    color: var(--foreground);
    box-shadow: var(--shadow-xs);
  }

  .node-status {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    margin-left: auto;
    color: var(--muted-foreground);
    font-size: var(--text-micro);
    line-height: var(--text-micro--line-height);
    font-weight: 500;
    white-space: nowrap;
  }

  .handoff-meta {
    display: inline-flex;
    align-items: center;
    gap: 12px;
    margin-left: auto;
  }

  .handoff-meta .node-status {
    margin-left: 0;
  }

  .tracker-icons {
    display: inline-flex;
    align-items: center;
    gap: 7px;
  }

  .tracker-icon {
    width: 14px;
    height: 14px;
    object-fit: contain;
  }

  .status-dot {
    width: 5px;
    height: 5px;
    flex: 0 0 auto;
    border-radius: 999px;
  }

  .severity-dot {
    background: var(--warning);
    animation: status-breathe 4.6s ease-in-out infinite;
  }

  .tracked-dot {
    background: var(--muted-foreground);
    animation: status-breathe 4.6s ease-in-out 2.3s infinite;
  }

  .flow-connector {
    position: relative;
    display: block;
    width: 1px;
    height: 12px;
    margin: 0 auto;
    background: var(--border);
  }

  /* The phase break keeps the spine centered across the taller label row. */
  .flow-connector.phase-break-line {
    position: absolute;
    top: 0;
    bottom: 0;
    left: 50%;
    height: auto;
    margin: 0;
    transform: translateX(-50%);
    --flow-travel: 28px;
  }

  /* A single low-contrast packet travels down the spine, then rests. */
  .flow-connector::after {
    content: "";
    position: absolute;
    top: 0;
    left: 50%;
    width: 4px;
    height: 4px;
    margin-left: -2px;
    border-radius: 999px;
    background: var(--muted-foreground);
    opacity: 0;
    animation: flow-packet 9s cubic-bezier(0.4, 0, 0.2, 1) infinite;
    animation-delay: var(--flow-delay, 0s);
  }

  @keyframes panel-rise {
    from {
      transform: translateY(8px);
    }
    to {
      transform: translateY(0);
    }
  }

  @keyframes flow-packet {
    0%,
    4% {
      opacity: 0;
      transform: translateY(0);
    }
    8% {
      opacity: 0.55;
    }
    16% {
      opacity: 0.55;
      transform: translateY(var(--flow-travel, 8px));
    }
    20%,
    100% {
      opacity: 0;
      transform: translateY(var(--flow-travel, 8px));
    }
  }

  @keyframes status-breathe {
    0%,
    100% {
      opacity: 0.45;
    }
    50% {
      opacity: 1;
    }
  }

  .terms-copy {
    margin: 0;
    color: var(--muted-foreground);
    text-align: center;
    font-size: var(--text-label);
  }

  /* Below 960px the 430px diagram stops fitting inside the split. The form
     column keeps the brand, so no second lockup is needed. */
  @media (max-width: 959.98px) {
    .login-shell {
      grid-template-columns: 1fr;
      min-height: auto;
    }

    .login-panel {
      padding: 32px 24px;
    }

    .visual-panel {
      display: none;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .visual-copy,
    .loop-map,
    .flow-connector::after,
    .severity-dot,
    .tracked-dot {
      animation: none;
    }
  }

</style>
