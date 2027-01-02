<script lang="ts">
  import { FileText, FolderKanban, Info, Link, LockKeyhole } from '@lucide/svelte';
  import { untrack } from 'svelte';
  import { toast } from 'svelte-sonner';
  import type { ProjectSettings, UpdatedProject } from '@provon/api/workbench/api-types';
  import { apiClient } from '$lib/api/browser-client';
  import { updateProject } from '$lib/api/projects';
  import * as AlertDialog from '$lib/components/ui/alert-dialog';
  import { Button } from '$lib/components/ui/button';
  import { Input } from '$lib/components/ui/input';
  import { Label } from '$lib/components/ui/label';
  import { Textarea } from '$lib/components/ui/textarea';
  import SettingsSaveAction from '$lib/components/shell/SettingsSaveAction.svelte';
  import SettingsSection from '$lib/components/shell/SettingsSection.svelte';
  import type { SettingsDirtyTracker } from '../settings-dirty.svelte';

  let {
    project,
    dirtyTracker,
    onSaved,
  }: {
    project: ProjectSettings;
    dirtyTracker: SettingsDirtyTracker;
    onSaved: (updated: UpdatedProject) => Promise<void> | void;
  } = $props();

  let projectName = $state(untrack(() => project.name));
  let projectSlug = $state(untrack(() => project.slug));
  let projectDescription = $state(untrack(() => project.description));
  let profileSource = $state(untrack(() => profileSignature(project)));
  let profileForm = $state<HTMLFormElement | null>(null);
  let slugConfirmationOpen = $state(false);
  let submitting = $state(false);
  let showValidation = $state(false);

  const profileDirty = $derived(
    projectName.trim() !== project.name ||
      projectSlug.trim() !== project.slug ||
      projectDescription.trim() !== project.description,
  );
  const slugDirty = $derived(projectSlug.trim() !== project.slug);
  const nameError = $derived(projectName.trim() ? null : 'Name is required.');
  const slugError = $derived(
    /^[a-z0-9]+(-[a-z0-9]+)*$/.test(projectSlug.trim()) && projectSlug.trim().length >= 2
      ? null
      : 'Use lowercase letters, numbers, and single hyphens (2–63 characters).',
  );
  const formInvalid = $derived(Boolean(nameError || slugError));

  $effect(() => {
    const nextSource = profileSignature(project);
    if (nextSource === profileSource) return;
    profileSource = nextSource;
    projectName = project.name;
    projectSlug = project.slug;
    projectDescription = project.description;
  });

  $effect(() => {
    dirtyTracker.setDirty(profileDirty);
  });

  function profileSignature(value: ProjectSettings): string {
    return `${value.id}:${value.slug}:${value.name}:${value.description}`;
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
      const updated = await updateProject(apiClient.withProject(project.id), {
        slug: projectSlug.trim(),
        name: projectName.trim(),
        description: projectDescription.trim(),
      });
      toast.success('Project updated');
      await onSaved(updated);
    } catch (error) {
      toast.error('Could not update project', {
        description: error instanceof Error ? error.message : 'An unexpected error occurred',
      });
    } finally {
      submitting = false;
    }
  }
</script>

<SettingsSection
  title="General"
  description={project.capabilities.canUpdateProject
    ? 'The name, description, and URL used across this project.'
    : 'Read-only access to project details.'}
>
  {#if project.capabilities.canUpdateProject}
    <form
      bind:this={profileForm}
      method="POST"
      onsubmit={handleSubmit}
      class="space-y-6"
      novalidate
    >
      <div class="space-y-2">
        <Label for="project-name"
          ><FolderKanban class="size-4 text-muted-foreground" aria-hidden="true" />Name</Label
        >
        <Input
          id="project-name"
          name="name"
          bind:value={projectName}
          maxlength={120}
          aria-invalid={showValidation && nameError ? true : undefined}
          aria-describedby={showValidation && nameError ? 'project-name-error' : undefined}
        />
        {#if showValidation && nameError}
          <p id="project-name-error" class="text-label text-destructive" role="alert">
            {nameError}
          </p>
        {/if}
      </div>

      <div class="space-y-2">
        <Label for="project-description"
          ><FileText class="size-4 text-muted-foreground" aria-hidden="true" />Description</Label
        >
        <Textarea
          id="project-description"
          name="description"
          bind:value={projectDescription}
          rows={3}
          placeholder="What is this project used for?"
        />
      </div>

      <div class="space-y-2">
        <Label for="project-slug"
          ><Link class="size-4 text-muted-foreground" aria-hidden="true" />Project URL</Label
        >
        <div
          class="flex h-9 overflow-hidden rounded-lg border border-input bg-card transition-colors focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/30"
        >
          <span class="flex shrink-0 items-center bg-muted/50 px-3 text-label text-muted-foreground">
            /projects/
          </span>
          <Input
            id="project-slug"
            class="h-full min-w-0 flex-1 rounded-none border-0 bg-transparent px-3 py-0 shadow-none focus-visible:ring-0"
            name="slug"
            bind:value={projectSlug}
            minlength={2}
            maxlength={63}
            aria-invalid={showValidation && slugError ? true : undefined}
            aria-describedby={
              showValidation && slugError
                ? 'project-url-help project-slug-error'
                : 'project-url-help'
            }
          />
        </div>
        <p id="project-url-help" class="flex items-start gap-2 text-label text-muted-foreground">
          <Info class="mt-0.5 size-4 shrink-0" aria-hidden="true" />Globally unique; lowercase
          letters, numbers and hyphens.
        </p>
        {#if showValidation && slugError}
          <p id="project-slug-error" class="text-label text-destructive" role="alert">
            {slugError}
          </p>
        {/if}
        {#if slugDirty}
          <p class="text-label text-warning-muted-foreground">
            Changing the URL will invalidate saved links to the current project path.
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
          <dd class="mt-1.5 font-medium">{project.name}</dd>
        </div>
        <div>
          <dt class="text-label text-muted-foreground">Project URL</dt>
          <dd class="mt-1.5 break-all font-mono">/projects/{project.slug}</dd>
        </div>
        <div class="sm:col-span-2">
          <dt class="text-label text-muted-foreground">Description</dt>
          <dd class="mt-1.5">{project.description || 'No description'}</dd>
        </div>
      </dl>
      <p class="flex items-center gap-2 text-label text-muted-foreground">
        <LockKeyhole class="size-4 shrink-0" aria-hidden="true" />Read-only access to project
        details.
      </p>
    </div>
  {/if}
</SettingsSection>

<AlertDialog.Root bind:open={slugConfirmationOpen}>
  <AlertDialog.Content class="z-(--z-popover)">
    <AlertDialog.Header>
      <AlertDialog.Title>Change project URL?</AlertDialog.Title>
      <AlertDialog.Description>
        Saved links to /projects/{project.slug} will stop working. The new URL will be
        /projects/{projectSlug.trim()}.
      </AlertDialog.Description>
    </AlertDialog.Header>
    <AlertDialog.Footer>
      <AlertDialog.Cancel>Cancel</AlertDialog.Cancel>
      <Button type="button" onclick={confirmProfileSave}>Change URL and save</Button>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>
