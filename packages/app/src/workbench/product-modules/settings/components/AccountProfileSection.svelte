<script lang="ts">
  import { Image, Info, LockKeyhole, Mail, UserRound } from '@lucide/svelte';
  import Check from '@lucide/svelte/icons/check';
  import Copy from '@lucide/svelte/icons/copy';
  import { untrack } from 'svelte';
  import { toast } from 'svelte-sonner';
  import type { AccountSettings } from '@provon/api/workbench/api-types';
  import { apiClient } from '$lib/api/browser-client';
  import { updateAccount } from '$lib/api/workspace';
  import * as Avatar from '$lib/components/ui/avatar';
  import { Badge } from '$lib/components/ui/badge';
  import { Button } from '$lib/components/ui/button';
  import { Input } from '$lib/components/ui/input';
  import { Label } from '$lib/components/ui/label';
  import SettingsSaveAction from '$lib/components/shell/SettingsSaveAction.svelte';
  import SettingsSection from '$lib/components/shell/SettingsSection.svelte';
  import type { SettingsDirtyTracker } from '../settings-dirty.svelte';

  let {
    account,
    dirtyTracker,
    onSaved,
  }: {
    account: AccountSettings;
    dirtyTracker: SettingsDirtyTracker;
    onSaved: () => Promise<void> | void;
  } = $props();

  let name = $state(untrack(() => account.name ?? ''));
  let image = $state(untrack(() => account.image ?? ''));
  let profileSource = $state(untrack(() => profileSignature(account)));
  let imagePreviewFailed = $state(false);
  let submitting = $state(false);
  let copiedEmail = $state(false);

  const profileDirty = $derived(
    name.trim() !== (account.name ?? '') || image.trim() !== (account.image ?? ''),
  );
  const displayName = $derived(name.trim() || account.email);
  const displayInitials = $derived(initialsFor(displayName));

  $effect(() => {
    const nextSource = profileSignature(account);
    if (nextSource === profileSource) return;
    profileSource = nextSource;
    name = account.name ?? '';
    image = account.image ?? '';
    imagePreviewFailed = false;
  });

  $effect(() => {
    dirtyTracker.setDirty(profileDirty);
  });

  function profileSignature(value: AccountSettings): string {
    return `${value.id}:${value.name ?? ''}:${value.image ?? ''}`;
  }

  function initialsFor(value: string): string {
    const parts = value.trim().split(/[\s@._-]+/).filter(Boolean);
    return (
      parts
        .slice(0, 2)
        .map((part) => part[0]?.toUpperCase() ?? '')
        .join('') || 'U'
    );
  }

  async function copyEmail(): Promise<void> {
    if (typeof navigator === 'undefined' || !navigator.clipboard) {
      toast.error('Clipboard access is unavailable');
      return;
    }
    try {
      await navigator.clipboard.writeText(account.email);
      copiedEmail = true;
      window.setTimeout(() => (copiedEmail = false), 2_000);
    } catch {
      toast.error('Could not copy email address');
    }
  }

  async function handleSubmit(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (submitting) return;
    submitting = true;
    try {
      await updateAccount(apiClient, {
        name: name.trim() || null,
        image: image.trim() || null,
      });
      toast.success('Profile updated');
      await onSaved();
    } catch (error) {
      toast.error('Could not update account', {
        description: error instanceof Error ? error.message : 'An unexpected error occurred',
      });
    } finally {
      submitting = false;
    }
  }
</script>

<SettingsSection title="Profile" description="How you appear across Provon.">
  <form method="POST" onsubmit={handleSubmit} class="space-y-6">
    <div class="flex flex-col gap-4 sm:flex-row sm:items-center">
      <Avatar.Root class="size-16" size="lg">
        {#if image.trim() && !imagePreviewFailed}
          <Avatar.Image
            src={image.trim()}
            alt={displayName}
            referrerpolicy="no-referrer"
            onerror={() => (imagePreviewFailed = true)}
          />
        {/if}
        <Avatar.Fallback class="text-body font-medium">{displayInitials}</Avatar.Fallback>
      </Avatar.Root>
      <div class="min-w-0 flex-1 space-y-2">
        <Label for="profile-image"
          ><Image class="size-4 text-muted-foreground" aria-hidden="true" />Profile image URL</Label
        >
        <div class="flex gap-2">
          <Input
            id="profile-image"
            name="image"
            type="url"
            bind:value={image}
            maxlength={2048}
            placeholder="https://example.com/avatar.png"
            oninput={() => (imagePreviewFailed = false)}
          />
          {#if image}
            <Button
              type="button"
              variant="outline"
              onclick={() => {
                image = '';
                imagePreviewFailed = false;
              }}
            >
              Remove
            </Button>
          {/if}
        </div>
        <p class="flex items-center gap-2 text-label text-muted-foreground">
          <Info class="size-4 shrink-0" aria-hidden="true" />HTTPS image; initials are used when
          empty.
        </p>
        {#if imagePreviewFailed}
          <p class="text-label text-destructive">
            This image could not be loaded. Check the URL before saving.
          </p>
        {/if}
      </div>
    </div>

    <div class="space-y-2">
      <Label for="account-name"
        ><UserRound class="size-4 text-muted-foreground" aria-hidden="true" />Name</Label
      >
      <Input
        id="account-name"
        name="name"
        bind:value={name}
        maxlength={120}
        placeholder="Ada Lovelace"
      />
    </div>

    <div class="space-y-2">
      <div class="flex items-center gap-2 text-label font-medium">
        <Mail class="size-4 text-muted-foreground" aria-hidden="true" />Email
      </div>
      <div class="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <span class="min-w-0 break-all">{account.email}</span>
        <div class="flex shrink-0 items-center gap-2">
          <Badge variant={account.emailVerified ? 'success' : 'warning'}>
            {account.emailVerified ? 'Verified' : 'Unverified'}
          </Badge>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Copy email address"
            onclick={copyEmail}
          >
            {#if copiedEmail}<Check />{:else}<Copy />{/if}
          </Button>
        </div>
      </div>
      <p class="flex items-center gap-2 text-label text-muted-foreground">
        <LockKeyhole class="size-4 shrink-0" aria-hidden="true" />Sign-in and invitation email. This
        cannot be changed.
      </p>
    </div>

    <SettingsSaveAction
      dirty={profileDirty}
      pending={submitting}
      disabled={imagePreviewFailed || submitting}
    />
  </form>
</SettingsSection>
