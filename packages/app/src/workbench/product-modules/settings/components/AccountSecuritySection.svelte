<script lang="ts">
  import { tick } from 'svelte';
  import { goto, replaceState } from '$app/navigation';
  import { page } from '$app/state';
  import { CheckCheck, Info, LockKeyhole } from '@lucide/svelte';
  import { toast } from 'svelte-sonner';
  import type { AuthProviderSummary } from '@provon/api/auth/types';
  import type { AccountSettings } from '@provon/api/workbench/api-types';
  import { apiClient } from '$lib/api/browser-client';
  import { getDesktopHost } from '$lib/desktop-host';
  import { sendEmailVerification, sendPasswordReset } from '$lib/api/auth';
  import { revokeAccountSessions } from '$lib/api/workspace';
  import { startWorkspaceAuthProvider } from '$lib/auth/workspace-auth-client';
  import * as AlertDialog from '$lib/components/ui/alert-dialog';
  import { Badge } from '$lib/components/ui/badge';
  import { Button } from '$lib/components/ui/button';
  import type { SettingsDirtyTracker } from '../settings-dirty.svelte';
  import SettingsGroup from '$lib/components/shell/SettingsGroup.svelte';
  import SettingsSection from '$lib/components/shell/SettingsSection.svelte';

  let {
    account,
    providers,
    connectedProvider,
    dirtyTracker,
    onRefresh,
  }: {
    account: AccountSettings;
    providers: AuthProviderSummary[];
    connectedProvider: string | null;
    dirtyTracker: SettingsDirtyTracker;
    onRefresh?: () => Promise<void> | void;
  } = $props();

  let submittingAction = $state<string | null>(null);
  let connectingProvider = $state<string | null>(null);
  let waitingForDesktopProvider = $state<string | null>(null);
  let revokeDialogOpen = $state(false);
  let connectedToastShown = $state('');

  $effect(() => {
    dirtyTracker.setDirty(false);
  });

  $effect(() => {
    if (!connectedProvider || connectedToastShown === connectedProvider) return;
    connectedToastShown = connectedProvider;
    const provider = providers.find((candidate) => candidate.id === connectedProvider);
    toast.success(`${provider?.name ?? 'Sign-in method'} is connected to this account`);
    const url = new URL(page.url);
    url.searchParams.delete('connectedProvider');
    replaceState(`${url.pathname}${url.search}${url.hash}`, page.state);
  });

  let autoConnectAttempted = false;
  $effect(() => {
    if (autoConnectAttempted) return;
    const requested = page.url.searchParams.get('connectProvider')?.trim();
    if (!requested) return;
    const provider = providers.find((candidate) => candidate.id === requested);
    if (!provider) return;
    autoConnectAttempted = true;
    const url = new URL(page.url);
    url.searchParams.delete('connectProvider');
    replaceState(`${url.pathname}${url.search}${url.hash}`, page.state);
    if (!provider.canLinkAccount || account.linkedProviders.includes(provider.id)) return;
    void connectProvider(provider);
  });

  $effect(() => {
    if (!waitingForDesktopProvider) return;
    if (!account.linkedProviders.includes(waitingForDesktopProvider)) return;
    const provider = providers.find((candidate) => candidate.id === waitingForDesktopProvider);
    toast.success(`${provider?.name ?? 'Sign-in method'} is connected to this account`);
    waitingForDesktopProvider = null;
  });

  $effect(() => {
    if (typeof window === 'undefined' || !waitingForDesktopProvider) return;
    const waiting = waitingForDesktopProvider;
    const refresh = async () => {
      await onRefresh?.();
      await tick();
      if (waitingForDesktopProvider === waiting && !account.linkedProviders.includes(waiting)) {
        waitingForDesktopProvider = null;
      }
    };
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  });

  function providerCallback(provider: AuthProviderSummary): string {
    return `/settings/account/security?connectedProvider=${encodeURIComponent(provider.id)}`;
  }

  async function connectProvider(provider: AuthProviderSummary): Promise<void> {
    const desktopHost = getDesktopHost();
    if (desktopHost?.connectProvider) {
      connectingProvider = provider.id;
      waitingForDesktopProvider = null;
      try {
        await desktopHost.connectProvider(provider.id);
        waitingForDesktopProvider = provider.id;
        toast('Continue in your browser', {
          description: `Sign in as ${account.email} if prompted, connect ${provider.name}, then return to Provon Desktop.`,
        });
      } catch (error) {
        toast.error('Could not open your browser', {
          description:
            error instanceof Error ? error.message : 'Unable to connect this sign-in method',
        });
      } finally {
        connectingProvider = null;
      }
      return;
    }
    connectingProvider = provider.id;
    try {
      await startWorkspaceAuthProvider(provider, {
        callbackUrl: providerCallback(provider),
      });
    } catch (error) {
      toast.error('Could not start account connection', {
        description:
          error instanceof Error ? error.message : 'Unable to connect this sign-in method',
      });
      connectingProvider = null;
    }
  }

  async function handleSendVerification(): Promise<void> {
    if (submittingAction) return;
    submittingAction = 'verification';
    try {
      await sendEmailVerification(apiClient, { email: account.email });
      toast.success('If verification is still required, a new link is on its way');
    } catch (error) {
      toast.error('Could not send verification email', {
        description: error instanceof Error ? error.message : 'An unexpected error occurred',
      });
    } finally {
      submittingAction = null;
    }
  }

  async function handleSendPasswordReset(): Promise<void> {
    if (submittingAction) return;
    submittingAction = 'password';
    try {
      await sendPasswordReset(apiClient, { email: account.email });
      toast.success('A secure password link is on its way');
    } catch (error) {
      toast.error('Could not send password email', {
        description: error instanceof Error ? error.message : 'An unexpected error occurred',
      });
    } finally {
      submittingAction = null;
    }
  }

  async function handleRevokeSessions(): Promise<void> {
    if (submittingAction) return;
    submittingAction = 'sessions';
    try {
      await revokeAccountSessions(apiClient);
      revokeDialogOpen = false;
      await goto('/login');
    } catch (error) {
      toast.error('Could not sign out other devices', {
        description: error instanceof Error ? error.message : 'An unexpected error occurred',
      });
      submittingAction = null;
    }
  }
</script>

<SettingsSection title="Security" description="Sign-in methods, recovery, and active sessions.">
  <div class="space-y-8">
    <SettingsGroup title="Account recovery">
      <div class="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p class="font-medium">Email verification</p>
          <p class="mt-0.5 text-label text-muted-foreground">
            {account.emailVerified
              ? `Verified ${new Intl.DateTimeFormat('en-US', { dateStyle: 'medium' }).format(new Date(account.emailVerified))}`
              : 'Verification is required for password sign-in and recovery.'}
          </p>
        </div>
        {#if account.emailVerified}
          <Badge variant="success" class="gap-1.5"
            ><CheckCheck class="size-3.5" aria-hidden="true" />Verified</Badge
          >
        {:else}
          <Button
            type="button"
            variant="outline"
            disabled={Boolean(submittingAction)}
            aria-busy={submittingAction === 'verification'}
            onclick={handleSendVerification}
          >
            Send verification
          </Button>
        {/if}
      </div>

      <div class="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p class="font-medium">Email and password</p>
          <p class="mt-0.5 text-label text-muted-foreground">
            {account.hasPassword
              ? 'A reset link is sent to your email.'
              : 'Add password sign-in via an email link.'}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          disabled={Boolean(submittingAction)}
          aria-busy={submittingAction === 'password'}
          onclick={handleSendPasswordReset}
        >
          {account.hasPassword ? 'Change password' : 'Set password'}
        </Button>
      </div>
    </SettingsGroup>

    <SettingsGroup title="Sign-in methods">
      {#if providers.length === 0}
        <p class="flex items-center gap-2 py-3 text-label text-muted-foreground">
          <Info class="size-4 shrink-0" aria-hidden="true" />No external sign-in methods configured.
        </p>
      {:else}
        {#each providers as provider (provider.id)}
          {@const linked = account.linkedProviders.includes(provider.id)}
          <div class="flex flex-wrap items-center justify-between gap-3 py-3">
            <p class="min-w-0 font-medium">{provider.name}</p>
            {#if linked}
              <Badge variant="success" class="gap-1.5"
                ><CheckCheck class="size-3.5" aria-hidden="true" />Connected</Badge
              >
            {:else if provider.canLinkAccount}
              <Button
                type="button"
                variant="outline"
                disabled={connectingProvider !== null}
                aria-busy={connectingProvider === provider.id}
                onclick={() => void connectProvider(provider)}
              >
                Connect
              </Button>
            {:else}
              <Badge variant="secondary" title="Available for sign-in; account linking is disabled."
                ><LockKeyhole class="size-3.5" aria-hidden="true" />Sign-in only</Badge
              >
            {/if}
          </div>
        {/each}
      {/if}
    </SettingsGroup>

    <SettingsGroup title="Sessions">
      <div class="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p class="font-medium">Active sessions</p>
          <p class="mt-0.5 text-label text-muted-foreground">
            Includes this browser. Sign in again afterward.
          </p>
        </div>
        <Button type="button" variant="outline" onclick={() => (revokeDialogOpen = true)}>
          Sign out all devices
        </Button>
      </div>
    </SettingsGroup>
  </div>
</SettingsSection>

<AlertDialog.Root bind:open={revokeDialogOpen}>
  <AlertDialog.Content class="z-(--z-popover)">
    <AlertDialog.Header>
      <AlertDialog.Title>Sign out all devices?</AlertDialog.Title>
      <AlertDialog.Description>
        Every active Provon session for this account will stop working, including this browser.
      </AlertDialog.Description>
    </AlertDialog.Header>
    <AlertDialog.Footer>
      <AlertDialog.Cancel>Cancel</AlertDialog.Cancel>
      <Button
        type="button"
        variant="destructive"
        disabled={Boolean(submittingAction)}
        aria-busy={submittingAction === 'sessions'}
        onclick={handleRevokeSessions}
      >
        Sign out all devices
      </Button>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>
