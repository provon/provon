<script lang="ts">
  import { Building2, Info, Link, LockKeyhole } from '@lucide/svelte';
  import { untrack } from 'svelte';
  import { toast } from 'svelte-sonner';
  import type {
    OrganizationSettings,
    UpdatedOrganization,
  } from '@provon/api/workbench/api-types';
  import { apiClient } from '$lib/api/browser-client';
  import { updateOrganization } from '$lib/api/organizations';
  import * as AlertDialog from '$lib/components/ui/alert-dialog';
  import { Button } from '$lib/components/ui/button';
  import { Input } from '$lib/components/ui/input';
  import { Label } from '$lib/components/ui/label';
  import SettingsSaveAction from '$lib/components/shell/SettingsSaveAction.svelte';
  import SettingsSection from '$lib/components/shell/SettingsSection.svelte';
  import type { SettingsDirtyTracker } from '../settings-dirty.svelte';

  let {
    organization,
    dirtyTracker,
    onSaved,
  }: {
    organization: OrganizationSettings;
    dirtyTracker: SettingsDirtyTracker;
    onSaved: (updated: UpdatedOrganization) => Promise<void> | void;
  } = $props();

  let organizationName = $state(untrack(() => organization.name));
  let organizationSlug = $state(untrack(() => organization.slug));
  let profileSource = $state(untrack(() => profileSignature(organization)));
  let profileForm = $state<HTMLFormElement | null>(null);
  let slugConfirmationOpen = $state(false);
  let submitting = $state(false);
  let showValidation = $state(false);

  const profileDirty = $derived(
    organizationName.trim() !== organization.name ||
      organizationSlug.trim() !== organization.slug,
  );
  const slugDirty = $derived(organizationSlug.trim() !== organization.slug);
  const nameError = $derived(organizationName.trim() ? null : 'Name is required.');
  const slugError = $derived(
    /^[a-z0-9]+(-[a-z0-9]+)*$/.test(organizationSlug.trim()) &&
      organizationSlug.trim().length >= 2
      ? null
      : 'Use lowercase letters, numbers, and single hyphens (2–63 characters).',
  );
  const formInvalid = $derived(Boolean(nameError || slugError));

  $effect(() => {
    const nextSource = profileSignature(organization);
    if (nextSource === profileSource) return;
    profileSource = nextSource;
    organizationName = organization.name;
    organizationSlug = organization.slug;
  });

  $effect(() => {
    dirtyTracker.setDirty(profileDirty);
  });

  function profileSignature(value: OrganizationSettings): string {
    return `${value.id}:${value.slug}:${value.name}`;
  }

  function requestProfileSave(): void {
    showValidation = true;
    if (!profileDirty || submitting || formInvalid) return;
    if (slugDirty) {
      slugConfirmationOpen = true;
      return;
    }
    void performSave();
  }

  function confirmProfileSave(): void {
    slugConfirmationOpen = false;
    void performSave();
  }

  function handleSubmit(event: SubmitEvent): void {
    event.preventDefault();
    requestProfileSave();
  }

  async function performSave(): Promise<void> {
    if (submitting) return;
    submitting = true;
    try {
      const updated = await updateOrganization(apiClient, organization.id, {
        slug: organizationSlug.trim(),
        name: organizationName.trim(),
      });
      toast.success('Organization updated');
      await onSaved(updated);
    } catch (error) {
      toast.error('Could not update organization', {
        description: error instanceof Error ? error.message : 'An unexpected error occurred',
      });
    } finally {
      submitting = false;
    }
  }
</script>

<SettingsSection
  title="General"
  description={organization.capabilities.canUpdateProfile
    ? 'The name and URL used across this organization.'
    : 'Only owners and admins can edit these details.'}
>
  {#if organization.capabilities.canUpdateProfile}
    <form
      bind:this={profileForm}
      method="POST"
      onsubmit={handleSubmit}
      class="space-y-6"
      novalidate
    >
      <div class="space-y-2">
        <Label for="organization-name"
          ><Building2 class="size-4 text-muted-foreground" aria-hidden="true" />Name</Label
        >
        <Input
          id="organization-name"
          name="name"
          bind:value={organizationName}
          maxlength={120}
          aria-invalid={showValidation && nameError ? true : undefined}
          aria-describedby={showValidation && nameError ? 'organization-name-error' : undefined}
        />
        {#if showValidation && nameError}
          <p id="organization-name-error" class="text-label text-destructive" role="alert">
            {nameError}
          </p>
        {/if}
      </div>

      <div class="space-y-2">
        <Label for="organization-slug"
          ><Link class="size-4 text-muted-foreground" aria-hidden="true" />Organization URL</Label
        >
        <div
          class="flex h-9 overflow-hidden rounded-lg border border-input bg-card transition-colors focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/30"
        >
          <span class="flex shrink-0 items-center bg-muted/50 px-3 text-label text-muted-foreground">
            /organizations/
          </span>
          <Input
            id="organization-slug"
            class="h-full min-w-0 flex-1 rounded-none border-0 bg-transparent px-3 py-0 shadow-none focus-visible:ring-0"
            name="slug"
            bind:value={organizationSlug}
            minlength={2}
            maxlength={63}
            aria-invalid={showValidation && slugError ? true : undefined}
            aria-describedby={
              showValidation && slugError
                ? 'organization-url-help organization-slug-error'
                : 'organization-url-help'
            }
          />
        </div>
        <p id="organization-url-help" class="flex items-start gap-2 text-label text-muted-foreground">
          <Info class="mt-0.5 size-4 shrink-0" aria-hidden="true" />Globally unique; lowercase
          letters, numbers and hyphens.
        </p>
        {#if showValidation && slugError}
          <p id="organization-slug-error" class="text-label text-destructive" role="alert">
            {slugError}
          </p>
        {/if}
        {#if slugDirty}
          <p class="text-label text-warning-muted-foreground">
            Changing the URL will invalidate saved links to the current organization path.
          </p>
        {/if}
      </div>

      <SettingsSaveAction
        type="button"
        dirty={profileDirty}
        pending={submitting}
        disabled={submitting}
        onclick={requestProfileSave}
      />
    </form>
  {:else}
    <div class="space-y-6">
      <dl class="grid gap-6 sm:grid-cols-2">
        <div>
          <dt class="text-label text-muted-foreground">Name</dt>
          <dd class="mt-1.5 font-medium">{organization.name}</dd>
        </div>
        <div>
          <dt class="text-label text-muted-foreground">Organization URL</dt>
          <dd class="mt-1.5 break-all font-mono">/organizations/{organization.slug}</dd>
        </div>
      </dl>
      <p class="flex items-center gap-2 text-label text-muted-foreground">
        <LockKeyhole class="size-4 shrink-0" aria-hidden="true" />Owners and admins can edit these
        details.
      </p>
    </div>
  {/if}
</SettingsSection>

<AlertDialog.Root bind:open={slugConfirmationOpen}>
  <AlertDialog.Content class="z-(--z-popover)">
    <AlertDialog.Header>
      <AlertDialog.Title>Change organization URL?</AlertDialog.Title>
      <AlertDialog.Description>
        Saved links to /organizations/{organization.slug} will stop working. The new URL will be
        /organizations/{organizationSlug.trim()}.
      </AlertDialog.Description>
    </AlertDialog.Header>
    <AlertDialog.Footer>
      <AlertDialog.Cancel>Cancel</AlertDialog.Cancel>
      <Button type="button" onclick={confirmProfileSave}>Change URL and save</Button>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>
