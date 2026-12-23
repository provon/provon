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

  const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  const LOCKUP_WIDTH = 391.7;
  const LOCKUP_HEIGHT = 56.7;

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
  let registerEmail = $state(untrack(() => formEmail));
  let registerPassword = $state('');
  let registerEmailError = $state('');
  let registerPasswordError = $state('');
  let visualEl = $state<HTMLDivElement | undefined>();
  let reflectionEl = $state<SVGRadialGradientElement | undefined>();
  let reflecting = $state(false);

  function setLockupReflection(x: number, y: number) {
    reflectionEl?.setAttribute(
      'gradientTransform',
      `translate(${LOCKUP_WIDTH * (0.5 + 0.48 * x)} ${LOCKUP_HEIGHT * (0.5 + 0.3 * y)}) scale(${0.48 * LOCKUP_WIDTH} ${1.2 * LOCKUP_HEIGHT})`,
    );
  }

  function resetVisualParallax() {
    if (!visualEl) return;
    reflecting = false;
    visualEl.style.setProperty('--parallax-x', '0px');
    visualEl.style.setProperty('--parallax-y', '0px');
    setLockupReflection(0, 0);
  }

  function handleVisualPointerMove(event: PointerEvent) {
    if (!visualEl || event.pointerType !== 'mouse') return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const rect = visualEl.getBoundingClientRect();
    const x = Math.max(-1, Math.min(1, ((event.clientX - rect.left) / rect.width) * 2 - 1));
    const y = Math.max(-1, Math.min(1, ((event.clientY - rect.top) / rect.height) * 2 - 1));
    visualEl.style.setProperty('--parallax-x', `${12 * x}px`);
    visualEl.style.setProperty('--parallax-y', `${10 * y}px`);
    reflecting = true;
    setLockupReflection(x, y);
  }

  // Bind the pointer listeners directly like startup.js so the decorative
  // visual stays a plain aria-hidden surface instead of an interactive widget.
  $effect(() => {
    const el = visualEl;
    if (!el) return;
    el.addEventListener('pointermove', handleVisualPointerMove);
    el.addEventListener('pointerleave', resetVisualParallax);
    el.addEventListener('pointercancel', resetVisualParallax);
    return () => {
      el.removeEventListener('pointermove', handleVisualPointerMove);
      el.removeEventListener('pointerleave', resetVisualParallax);
      el.removeEventListener('pointercancel', resetVisualParallax);
    };
  });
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
  // Providers render above the always-visible email form when configured.
  let hasAlternativeMethods = $derived(hasSocialProviders || hasSsoProviders);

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
    email ||= formEmail || credentialPrefill?.email || '';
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

  function validateRegisterEmail(value: string): string {
    const normalized = normalizeEmail(value);
    if (!normalized || !EMAIL_PATTERN.test(normalized)) return 'Enter a valid email address';
    return '';
  }

  function validateRegisterPassword(value: string): string {
    const normalized = normalizeRequiredString(value);
    if (!normalized || normalized.length < 8) {
      return 'Password must be at least 8 characters long';
    }
    return '';
  }

  function handleRegisterEmailInput(event: Event) {
    registerEmail = (event.currentTarget as HTMLInputElement).value;
    if (registerEmailError) registerEmailError = validateRegisterEmail(registerEmail);
  }

  function handleRegisterEmailBlur() {
    if (!registerEmail.trim()) return;
    registerEmailError = validateRegisterEmail(registerEmail);
  }

  function handleRegisterPasswordInput(event: Event) {
    registerPassword = (event.currentTarget as HTMLInputElement).value;
    if (registerPasswordError) registerPasswordError = validateRegisterPassword(registerPassword);
  }

  function handleRegisterPasswordBlur() {
    if (!registerPassword) return;
    registerPasswordError = validateRegisterPassword(registerPassword);
  }

  async function handleRegister(event: SubmitEvent) {
    event.preventDefault();
    if (submitting || busy) return;

    const form = event.currentTarget as HTMLFormElement;
    const formData = new FormData(form);
    const rawEmail = String(formData.get('email') ?? '');
    const rawPassword = String(formData.get('password') ?? '');
    registerEmailError = validateRegisterEmail(rawEmail);
    registerPasswordError = validateRegisterPassword(rawPassword);

    if (registerEmailError) {
      form.querySelector<HTMLInputElement>('#register-email')?.focus({ preventScroll: true });
      return;
    }
    if (registerPasswordError) {
      form.querySelector<HTMLInputElement>('#register-password')?.focus({ preventScroll: true });
      return;
    }

    const submittedEmail = normalizeEmail(rawEmail);
    const password = normalizeRequiredString(rawPassword);
    const callbackUrl = normalizeCallbackUrl(formData.get('callbackUrl')) ?? activeCallbackUrl;
    if (!submittedEmail || !password) return;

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

{#snippet emailForm()}
  {#if isSignUp}
    <form class="login-form" method="POST" novalidate onsubmit={handleRegister}>
      <Input type="hidden" name="callbackUrl" value={activeCallbackUrl} />
      <div class="field-group">
        <div class="field-label-row">
          <label for="register-email">Email</label>
          <span class="field-error" id="register-email-error" aria-live="polite">{registerEmailError}</span>
        </div>
        <Input
          class={authInputClass}
          id="register-email"
          name="email"
          type="email"
          autocomplete="email"
          inputmode="email"
          autocapitalize="none"
          autocorrect="off"
          spellcheck={false}
          required
          bind:value={registerEmail}
          aria-invalid={registerEmailError ? 'true' : undefined}
          aria-describedby={registerEmailError ? 'register-email-error' : undefined}
          oninput={handleRegisterEmailInput}
          onblur={handleRegisterEmailBlur}
        />
      </div>
      <div class="field-group">
        <div class="field-label-row">
          <label for="register-password">Password</label>
          <span class="field-error" id="register-password-error" aria-live="polite">{registerPasswordError}</span>
        </div>
        <div class="password-input">
          <Input
            class={`${authInputClass} pr-11`}
            id="register-password"
            name="password"
            type={passwordVisible ? 'text' : 'password'}
            autocomplete="new-password"
            autocapitalize="none"
            autocorrect="off"
            spellcheck={false}
            required
            minlength={8}
            bind:value={registerPassword}
            aria-invalid={registerPasswordError ? 'true' : undefined}
            aria-describedby={registerPasswordError ? 'register-password-error' : undefined}
            oninput={handleRegisterPasswordInput}
            onblur={handleRegisterPasswordBlur}
          />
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
      <Button class={authPrimaryButtonClass} type="submit" disabled={submitting}>
        {submitting ? 'Creating account...' : 'Create account'}
      </Button>
    </form>
  {:else}
    <form class="login-form" method="POST" onsubmit={handleCredentialSignIn}>
      <Input type="hidden" name="callbackUrl" value={activeCallbackUrl} />
      <div class="field-group">
        <div class="field-label-row">
          <label for="email">Email</label>
        </div>
        <Input class={authInputClass} id="email" name="email" type="email" bind:value={email} autocomplete="email" inputmode="email" autocapitalize="none" autocorrect="off" spellcheck={false} required />
      </div>
      <div class="field-group">
        <div class="field-label-row">
          <label for="password">Password</label>
          <a class="field-action" href={authPageHref({ mode: 'forgot-password', email, callbackUrl: data.callbackUrl })}>Forgot your password?</a>
        </div>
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
      <Button class={authPrimaryButtonClass} type="submit" disabled={busy}>{submitting ? 'Signing in...' : 'Sign in'}</Button>
    </form>
  {/if}
{/snippet}

<EntryPageLayout fullBleed>
  <main class="login-shell" aria-labelledby="login-title">
    <div
      class="login-visual"
      bind:this={visualEl}
      data-reflect={reflecting ? 'true' : undefined}
    >
      <div class="orbital-field" aria-hidden="true">
        <img class="orbital-art" src="/images/startup-background.webp" alt="" draggable="false" />
        <div class="orbital-meteors">
          <span></span>
          <span></span>
          <span></span>
          <span></span>
          <span></span>
          <span></span>
          <span></span>
        </div>
      </div>
      <div class="visual-wordmark">
        <svg
          class="lockup"
          viewBox="0 0 391.7 56.7"
          xmlns="http://www.w3.org/2000/svg"
          role="img"
          aria-labelledby="login-lockup-title"
          focusable="false"
        >
          <title id="login-lockup-title">Provon</title>
          <defs>
            <radialGradient
              id="login-lockup-reflection"
              bind:this={reflectionEl}
              gradientUnits="userSpaceOnUse"
              cx="0"
              cy="0"
              r="1"
              gradientTransform="translate(195.85 28.35) scale(188.016 68.04)"
            >
              <stop offset="0" stop-color="#61b1e6" stop-opacity=".85" />
              <stop offset=".32" stop-color="#9fd3f6" stop-opacity=".6" />
              <stop offset=".58" stop-color="#dbedfa" stop-opacity=".2" />
              <stop offset=".82" stop-color="#dbedfa" stop-opacity="0" />
            </radialGradient>
            <mask id="login-lockup-shine-mask">
              <g transform="translate(-8.1 -14.85) scale(.16875)" shape-rendering="crispEdges">
                <path d="M148 100h264v48H148zM100 148h48v216h-48zM364 148h48v216h-48zM48 232h168v48H48zM296 232h168v48H296zM100 364h264v48H100z" fill="#fff" />
              </g>
              <g transform="translate(108.2 0) scale(8.1)" fill="#fff" shape-rendering="crispEdges">
                <path d="M0 0h1v1h-1z M1 0h1v1h-1z M2 0h1v1h-1z M3 0h1v1h-1z M0 1h1v1h-1z M4 1h1v1h-1z M0 2h1v1h-1z M4 2h1v1h-1z M0 3h1v1h-1z M1 3h1v1h-1z M2 3h1v1h-1z M3 3h1v1h-1z M0 4h1v1h-1z M0 5h1v1h-1z M0 6h1v1h-1z" />
                <path d="M6 0h1v1h-1z M7 0h1v1h-1z M8 0h1v1h-1z M9 0h1v1h-1z M6 1h1v1h-1z M10 1h1v1h-1z M6 2h1v1h-1z M10 2h1v1h-1z M6 3h1v1h-1z M7 3h1v1h-1z M8 3h1v1h-1z M9 3h1v1h-1z M6 4h1v1h-1z M8 4h1v1h-1z M6 5h1v1h-1z M9 5h1v1h-1z M6 6h1v1h-1z M10 6h1v1h-1z" />
                <path d="M13 0h1v1h-1z M14 0h1v1h-1z M15 0h1v1h-1z M12 1h1v1h-1z M16 1h1v1h-1z M12 2h1v1h-1z M16 2h1v1h-1z M12 3h1v1h-1z M16 3h1v1h-1z M12 4h1v1h-1z M16 4h1v1h-1z M12 5h1v1h-1z M16 5h1v1h-1z M13 6h1v1h-1z M14 6h1v1h-1z M15 6h1v1h-1z" />
                <path d="M18 0h1v1h-1z M22 0h1v1h-1z M18 1h1v1h-1z M22 1h1v1h-1z M18 2h1v1h-1z M22 2h1v1h-1z M18 3h1v1h-1z M22 3h1v1h-1z M18 4h1v1h-1z M22 4h1v1h-1z M19 5h1v1h-1z M21 5h1v1h-1z M20 6h1v1h-1z" />
                <path d="M25 0h1v1h-1z M26 0h1v1h-1z M27 0h1v1h-1z M24 1h1v1h-1z M28 1h1v1h-1z M24 2h1v1h-1z M28 2h1v1h-1z M24 3h1v1h-1z M28 3h1v1h-1z M24 4h1v1h-1z M28 4h1v1h-1z M24 5h1v1h-1z M28 5h1v1h-1z M25 6h1v1h-1z M26 6h1v1h-1z M27 6h1v1h-1z" />
                <path d="M30 0h1v1h-1z M34 0h1v1h-1z M30 1h1v1h-1z M31 1h1v1h-1z M34 1h1v1h-1z M30 2h1v1h-1z M32 2h1v1h-1z M34 2h1v1h-1z M30 3h1v1h-1z M33 3h1v1h-1z M34 3h1v1h-1z M30 4h1v1h-1z M34 4h1v1h-1z M30 5h1v1h-1z M34 5h1v1h-1z M30 6h1v1h-1z M34 6h1v1h-1z" />
              </g>
            </mask>
          </defs>
          <g transform="translate(-8.1 -14.85) scale(.16875)" shape-rendering="crispEdges">
            <path d="M148 100h264v48H148zM100 148h48v216h-48zM364 148h48v216h-48zM48 232h168v48H48zM296 232h168v48H296zM100 364h264v48H100z" fill="#fff" />
          </g>
          <g transform="translate(108.2 0) scale(8.1)" fill="#fff" shape-rendering="crispEdges">
            <path d="M0 0h1v1h-1z M1 0h1v1h-1z M2 0h1v1h-1z M3 0h1v1h-1z M0 1h1v1h-1z M4 1h1v1h-1z M0 2h1v1h-1z M4 2h1v1h-1z M0 3h1v1h-1z M1 3h1v1h-1z M2 3h1v1h-1z M3 3h1v1h-1z M0 4h1v1h-1z M0 5h1v1h-1z M0 6h1v1h-1z" />
            <path d="M6 0h1v1h-1z M7 0h1v1h-1z M8 0h1v1h-1z M9 0h1v1h-1z M6 1h1v1h-1z M10 1h1v1h-1z M6 2h1v1h-1z M10 2h1v1h-1z M6 3h1v1h-1z M7 3h1v1h-1z M8 3h1v1h-1z M9 3h1v1h-1z M6 4h1v1h-1z M8 4h1v1h-1z M6 5h1v1h-1z M9 5h1v1h-1z M6 6h1v1h-1z M10 6h1v1h-1z" />
            <path d="M13 0h1v1h-1z M14 0h1v1h-1z M15 0h1v1h-1z M12 1h1v1h-1z M16 1h1v1h-1z M12 2h1v1h-1z M16 2h1v1h-1z M12 3h1v1h-1z M16 3h1v1h-1z M12 4h1v1h-1z M16 4h1v1h-1z M12 5h1v1h-1z M16 5h1v1h-1z M13 6h1v1h-1z M14 6h1v1h-1z M15 6h1v1h-1z" />
            <path d="M18 0h1v1h-1z M22 0h1v1h-1z M18 1h1v1h-1z M22 1h1v1h-1z M18 2h1v1h-1z M22 2h1v1h-1z M18 3h1v1h-1z M22 3h1v1h-1z M18 4h1v1h-1z M22 4h1v1h-1z M19 5h1v1h-1z M21 5h1v1h-1z M20 6h1v1h-1z" />
            <path d="M25 0h1v1h-1z M26 0h1v1h-1z M27 0h1v1h-1z M24 1h1v1h-1z M28 1h1v1h-1z M24 2h1v1h-1z M28 2h1v1h-1z M24 3h1v1h-1z M28 3h1v1h-1z M24 4h1v1h-1z M28 4h1v1h-1z M24 5h1v1h-1z M28 5h1v1h-1z M25 6h1v1h-1z M26 6h1v1h-1z M27 6h1v1h-1z" />
            <path d="M30 0h1v1h-1z M34 0h1v1h-1z M30 1h1v1h-1z M31 1h1v1h-1z M34 1h1v1h-1z M30 2h1v1h-1z M32 2h1v1h-1z M34 2h1v1h-1z M30 3h1v1h-1z M33 3h1v1h-1z M34 3h1v1h-1z M30 4h1v1h-1z M34 4h1v1h-1z M30 5h1v1h-1z M34 5h1v1h-1z M30 6h1v1h-1z M34 6h1v1h-1z" />
          </g>
          <g class="lockup-shine" aria-hidden="true" mask="url(#login-lockup-shine-mask)">
            <rect width="391.7" height="56.7" fill="url(#login-lockup-reflection)" />
          </g>
        </svg>
      </div>
    </div>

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
        {:else}
          <div class="auth-methods">
            {#if hasAlternativeMethods}
              {@render alternativeMethods()}
              <div class="divider"><span>or</span></div>
            {/if}
            {@render emailForm()}
          </div>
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

      <footer class="login-footer">
        <p class="terms-copy">
          By continuing, you agree to our
          <a href="https://provon.dev/terms">Terms of Service</a>
          and
          <a href="https://provon.dev/privacy">Privacy Policy</a>.
        </p>
      </footer>
    </section>
  </main>
</EntryPageLayout>

<style>
  /* Full-bleed split: orbital splash on the left, form column on the right.
     Optical balance: the dark imagery is visually heavier per pixel than the
     airy form surface, so the form column gets slightly more width instead of
     mirroring a strict 50/50 split. */
  .login-shell {
    box-sizing: border-box;
    flex: 1;
    width: 100%;
    min-width: 0;
    display: grid;
    grid-template-columns: minmax(0, 0.95fr) minmax(0, 1.05fr);
    grid-template-rows: 1fr;
    padding: 14px;
  }

  :global(html[data-platform]) .login-shell {
    padding-top: max(14px, var(--provon-titlebar-height, 0px));
  }

  /* Left surface mirrors the desktop startup splash: orbital art, meteors and
     the static Provon lockup (no loading animation on the mark). */
  .login-visual {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    min-width: 0;
    min-height: 360px;
    overflow: hidden;
    border-radius: 18px;
    background: #09090c;
    isolation: isolate;
  }

  .login-visual::after {
    content: "";
    pointer-events: none;
    position: absolute;
    inset: 0;
    z-index: 1;
    background:
      linear-gradient(#09090c1f, #0000 50%, #09090c1f),
      radial-gradient(#0000 55%, #09090c4d 100%);
  }

  .orbital-field {
    pointer-events: none;
    position: absolute;
    inset: 0;
    overflow: hidden;
  }

  .orbital-art {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    object-position: center;
    user-select: none;
  }

  .orbital-meteors {
    position: absolute;
    inset: 0;
    z-index: 1;
    pointer-events: none;
  }

  .orbital-meteors span {
    position: absolute;
    top: 3%;
    left: -18%;
    width: 100px;
    height: 1px;
    opacity: 0;
    border-radius: 50%;
    background: linear-gradient(90deg, #0000, #cde1ff40 55%, #edf4ff);
    filter: drop-shadow(0 0 3px #b4d2ff73);
    transform: rotate(34deg);
    animation: 14s linear infinite orbital-meteor;
  }

  .orbital-meteors span::after {
    content: "";
    position: absolute;
    top: -1px;
    right: 0;
    width: 3px;
    height: 3px;
    border-radius: 50%;
    background: #fff;
    box-shadow: 0 0 6px #d2e6ffb3;
  }

  .orbital-meteors span:nth-child(2) {
    width: 66px;
    animation-duration: 19s;
    animation-delay: -5s;
    top: -8%;
    left: 26%;
  }

  .orbital-meteors span:nth-child(3) {
    width: 80px;
    animation-duration: 23s;
    animation-delay: -10s;
    top: 34%;
    left: -24%;
  }

  .orbital-meteors span:nth-child(4) {
    width: 58px;
    animation-duration: 17s;
    animation-delay: -7s;
    top: -6%;
    left: 56%;
  }

  .orbital-meteors span:nth-child(5) {
    width: 74px;
    animation-duration: 21s;
    animation-delay: -3s;
    top: 63%;
    left: -20%;
  }

  .orbital-meteors span:nth-child(6) {
    width: 54px;
    animation-duration: 25s;
    animation-delay: -16s;
    top: 29%;
    left: 39%;
  }

  .orbital-meteors span:nth-child(7) {
    width: 86px;
    animation-duration: 18s;
    animation-delay: -12s;
    top: 54%;
    left: 12%;
  }

  @keyframes orbital-meteor {
    0%,
    2% {
      opacity: 0;
      transform: translate(0, 0) rotate(34deg);
    }
    3% {
      opacity: 0.65;
    }
    9% {
      opacity: 0.45;
    }
    12%,
    to {
      opacity: 0;
      transform: translate(510px, 344px) rotate(34deg);
    }
  }

  .visual-wordmark {
    position: relative;
    z-index: 2;
    width: min(66%, 381px);
    color: #fff;
    pointer-events: none;
  }

  .lockup {
    display: block;
    width: 100%;
    height: auto;
  }

  .lockup-shine {
    opacity: 0;
    transition: opacity 0.65s;
  }

  .login-visual[data-reflect] .lockup-shine {
    opacity: 0.72;
  }

  .login-visual[data-reflect] .visual-wordmark {
    filter: drop-shadow(0 0 5px #93cffb2e);
  }

  @media (hover: hover) and (pointer: fine) {
    .login-visual .orbital-field {
      inset: -18px;
      transform: translate3d(
        calc(var(--parallax-x, 0px) * -0.65),
        calc(var(--parallax-y, 0px) * -0.65),
        0
      );
      transition:
        transform 0.45s cubic-bezier(0.22, 0.61, 0.36, 1),
        filter 0.6s;
    }

    .login-visual .visual-wordmark {
      transform: translate3d(var(--parallax-x, 0px), var(--parallax-y, 0px), 0);
      transition:
        transform 0.45s cubic-bezier(0.22, 0.61, 0.36, 1),
        filter 0.6s;
    }

    .login-visual:hover .orbital-field {
      filter: brightness(1.18);
    }

    .login-visual:hover .visual-wordmark {
      filter: drop-shadow(0 0 12px #ffffff38);
    }
  }

  .login-panel {
    display: flex;
    flex-direction: column;
    align-items: center;
    min-width: 0;
    padding: 28px clamp(20px, 4vw, 48px) 0;
  }

  /* Vertical auto margins center the form in the space above the footer and
     collapse cleanly when a short viewport has to scroll. */
  .login-stack {
    display: flex;
    flex-direction: column;
    width: min(100%, 340px);
    margin: auto;
  }

  /* The orbital panel carries the brand on wide layouts; the form shows its
     own lockup only when that panel is hidden. */
  .login-brand {
    display: none;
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
  .auth-switch,
  .auth-methods {
    width: 100%;
  }

  .auth-methods {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .field-group {
    display: grid;
    gap: 8px;
    margin-bottom: 16px;
  }

  /* Label, inline validation message, and the forgot-password action share one
     baseline row: messages appear in place without adding vertical space, so
     natural field spacing is preserved and sign-in/sign-up heights match. */
  .field-label-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    height: 18px;
  }

  .field-label-row label {
    flex: 0 0 auto;
    color: var(--foreground);
    font-size: var(--text-label);
    font-weight: 500;
    line-height: 18px;
    letter-spacing: 0;
    text-transform: none;
  }

  .field-error,
  .field-action {
    min-width: 0;
    font-size: var(--text-caption);
    line-height: 16px;
    font-weight: 500;
    white-space: nowrap;
  }

  .field-error {
    overflow: hidden;
    color: var(--destructive);
    text-overflow: ellipsis;
    font-weight: 400;
  }

  .field-action {
    flex: 0 0 auto;
    color: var(--muted-foreground);
    text-decoration: none;
    transition: color 0.15s ease;
  }

  .field-action:hover,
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

  .field-help {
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

  .login-footer {
    display: flex;
    justify-content: center;
    width: 100%;
    padding: 16px 0 10px;
  }

  .terms-copy {
    margin: 0;
    color: var(--muted-foreground);
    text-align: center;
    font-size: var(--text-label);
    text-wrap: balance;
  }

  /* Narrow windows drop the splash and keep the form column with its own
     lockup; the page stays scrollable on short viewports. */
  @media (max-width: 900px) {
    .login-shell {
      grid-template-columns: minmax(0, 1fr);
      padding:
        max(20px, env(safe-area-inset-top)) max(20px, env(safe-area-inset-right))
        max(20px, env(safe-area-inset-bottom)) max(20px, env(safe-area-inset-left));
    }

    :global(html[data-platform]) .login-shell {
      padding-top: max(20px, var(--provon-titlebar-height, 0px));
    }

    .login-visual {
      display: none;
    }

    .login-panel {
      padding: 0;
    }

    .login-brand {
      display: inline-flex;
    }

    .login-footer {
      padding-top: 12px;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .login-visual .orbital-field,
    .login-visual .visual-wordmark {
      transform: none !important;
      transition: none;
    }

    .orbital-meteors {
      display: none;
    }
  }

</style>
