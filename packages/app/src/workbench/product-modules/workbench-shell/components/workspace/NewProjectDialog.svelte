<script lang="ts">
  import { untrack } from 'svelte';
  import { get } from 'svelte/store';
  import { goto } from '$app/navigation';
  import { toast } from 'svelte-sonner';
  import * as Dialog from '$lib/components/ui/dialog/index.js';
  import { Label } from '$lib/components/ui/label';
  import { Button } from '$lib/components/ui/button';
  import * as Select from '$lib/components/ui/select/index.js';
  import NewProjectFields from '$lib/components/workspace/NewProjectFields.svelte';
  import XIcon from '@lucide/svelte/icons/x';
  import Building2 from '@lucide/svelte/icons/building-2';
  import {
    activeOrganization,
    createProject as createProjectRequest,
    isUnauthorizedError,
    organizations,
    signInHref,
    type CreatedProject,
  } from '$lib/workspace/state';
  import { capacityGate } from '$lib/workspace/capacity-gate';
  import { organizationsForNewProject } from '$lib/workspace/new-project-form';
  import { organizationSettingsHref } from '../../../settings/settings-route';
  import { continueNewProjectSetup } from '../../../onboarding/new-project-handoff';

  let { open = $bindable(false) }: { open?: boolean } = $props();

  let projectName = $state('');
  let description = $state('');
  let organizationId = $state('');
  let isSubmitting = $state(false);
  let errorTitle = $state('');
  let errorMessage = $state('');
  let showSignInAction = $state(false);

  const projectGate = $derived($capacityGate);
  const blocked = $derived(!projectGate.canCreateProject);
  const creatableOrganizations = $derived(organizationsForNewProject($organizations));
  const selectedOrganization = $derived(
    creatableOrganizations.find((organization) => organization.id === organizationId) ??
      creatableOrganizations[0] ??
      null,
  );
  const noOrganizationAccess = $derived(!blocked && creatableOrganizations.length === 0);

  // Re-seed the destination each time the dialog opens (or the organization
  // list arrives): prefer the active organization, then the first creatable one.
  $effect(() => {
    if (!open) return;
    const options = creatableOrganizations;
    untrack(() => {
      if (options.some((organization) => organization.id === organizationId)) return;
      const activeId = get(activeOrganization)?.id ?? '';
      organizationId =
        options.find((organization) => organization.id === activeId)?.id ?? options[0]?.id ?? '';
    });
  });

  function handleOpenChange(isOpen: boolean) {
    if (!isOpen) reset();
  }

  function clearError() {
    errorTitle = '';
    errorMessage = '';
    showSignInAction = false;
  }

  function applyError(error: unknown) {
    if (isUnauthorizedError(error)) {
      errorTitle = 'Sign in required';
      errorMessage = error.message;
      showSignInAction = true;
      return;
    }

    errorTitle = 'Project was not created';
    errorMessage = error instanceof Error ? error.message : 'Failed to create project';
    showSignInAction = false;
  }

  function goToSignIn() {
    window.location.href = signInHref();
  }

  function goToAction() {
    if (!projectGate.projectActionHref) return;
    open = false;
    void goto(projectGate.projectActionHref);
  }

  async function createProject(event: SubmitEvent) {
    event.preventDefault();
    const name = projectName.trim();
    if (!name || isSubmitting || blocked || !organizationId) return;

    isSubmitting = true;
    clearError();
    let created: CreatedProject;
    try {
      created = await createProjectRequest({
        organizationId,
        name,
        description: description.trim() || undefined,
      });
    } catch (error) {
      applyError(error);
      isSubmitting = false;
      return;
    }
    const organization = selectedOrganization?.name ?? '';
    toast.success('Project created', {
      description: organization ? `${organization} / ${created.project.slug}` : created.project.slug,
    });
    open = false;
    await continueNewProjectSetup(created.project, created.apiKey?.secretKey ?? null);
    isSubmitting = false;
  }

  function reset() {
    projectName = '';
    description = '';
    organizationId = '';
    clearError();
  }
</script>

<Dialog.Root bind:open onOpenChange={handleOpenChange}>
  <Dialog.Content
    class="sm:max-w-[500px] gap-0 overflow-hidden p-0"
    showCloseButton={false}
    interactOutsideBehavior={isSubmitting ? 'ignore' : 'close'}
    escapeKeydownBehavior={isSubmitting ? 'ignore' : 'close'}
    onOpenAutoFocus={(event) => event.preventDefault()}
  >
    <div class="flex min-h-14 items-center justify-between gap-4 border-b bg-muted/40 pl-6 pr-3">
      <h2 class="text-title-lg font-medium tracking-tight-title">New project</h2>
      <Dialog.Close>
        {#snippet child({ props })}
          <Button
            variant="ghost"
            size="icon-sm"
            class="shrink-0 text-muted-foreground"
            disabled={isSubmitting}
            {...props}
          >
            <XIcon />
            <span class="sr-only">Close</span>
          </Button>
        {/snippet}
      </Dialog.Close>
    </div>

    <div class="p-6">
      {#if errorMessage}
        <div class="mb-4 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-subhead">
          <div class="flex items-start justify-between gap-4">
            <div class="space-y-1">
              <p class="font-medium text-destructive">{errorTitle}</p>
              <p class="text-destructive">{errorMessage}</p>
            </div>
            {#if showSignInAction}
              <Button type="button" variant="outline" size="sm" onclick={goToSignIn}>Sign in</Button>
            {/if}
          </div>
        </div>
      {/if}

      {#if blocked}
        <div class="space-y-4">
          <div>
            <h3 class="text-title font-medium text-foreground">Project limit reached</h3>
            <p class="mt-1 text-subhead text-muted-foreground">
              {projectGate.projectMessage ?? "You've reached the project limit on this organization."}
            </p>
            {#if projectGate.projectLimit != null}
              <p class="mt-1 text-label text-muted-foreground">
                {projectGate.projectCount ?? 0} of {projectGate.projectLimit} projects
              </p>
            {/if}
          </div>
          <div class="flex justify-end gap-3 pt-2">
            <Button type="button" variant="outline" onclick={() => (open = false)} size="lg">
              Close
            </Button>
            {#if projectGate.projectActionHref}
              <Button type="button" onclick={goToAction} size="lg">
                Upgrade to add a project
              </Button>
            {/if}
          </div>
        </div>
      {:else if noOrganizationAccess}
        <div class="space-y-4">
          <div>
            <h3 class="text-title font-medium text-foreground">You can't create projects here</h3>
            <p class="mt-1 text-subhead text-muted-foreground">
              Creating a project needs Member access or higher in the organization.
            </p>
          </div>
          <div class="flex justify-end gap-3 pt-2">
            <Button type="button" variant="outline" onclick={() => (open = false)} size="lg">
              Close
            </Button>
            {#if $activeOrganization}
              <Button
                href={organizationSettingsHref($activeOrganization.slug, 'members')}
                size="lg"
              >
                Open organization access
              </Button>
            {/if}
          </div>
        </div>
      {:else}
        <form onsubmit={createProject} class="space-y-6">
          <NewProjectFields
            bind:name={projectName}
            bind:description={description}
            organizationName={selectedOrganization?.name ?? null}
            previewMeta="Includes 2 baseline rules · Opens agent setup next"
            disabled={isSubmitting}
            autofocus
            idPrefix="new-project-dialog"
          >
            {#snippet children()}
              {#if creatableOrganizations.length > 1}
                <div class="space-y-1.5">
                  <Label for="new-project-dialog-organization" class="text-title font-medium">
                    Organization
                  </Label>
                  <Select.Root type="single" bind:value={organizationId}>
                    <Select.Trigger
                      id="new-project-dialog-organization"
                      class="h-10 w-full px-3 text-subhead data-[size=default]:h-10"
                      disabled={isSubmitting}
                    >
                      {selectedOrganization?.name ?? 'Select organization'}
                    </Select.Trigger>
                    <Select.Content side="bottom" sideOffset={6}>
                      {#each creatableOrganizations as organization (organization.id)}
                        <Select.Item value={organization.id}>{organization.name}</Select.Item>
                      {/each}
                    </Select.Content>
                  </Select.Root>
                  <p class="text-caption text-muted-foreground">
                    Projects, tasks, and rules belong to this organization.
                  </p>
                </div>
              {:else if selectedOrganization}
                <div class="flex items-start gap-2.5 rounded-lg bg-muted/40 px-3 py-2.5">
                  <Building2
                    class="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <div class="min-w-0">
                    <p class="truncate text-label font-medium text-foreground">
                      {selectedOrganization.name}
                    </p>
                    <p class="text-caption text-muted-foreground">
                      Projects, tasks, and rules belong to this organization.
                    </p>
                  </div>
                </div>
              {/if}
            {/snippet}
          </NewProjectFields>

          <div class="flex justify-end gap-3">
            <Button
              type="button"
              variant="outline"
              onclick={() => (open = false)}
              size="lg"
              disabled={isSubmitting}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={isSubmitting || blocked || !organizationId || !projectName.trim()}
              size="lg"
            >
              {isSubmitting ? 'Creating…' : 'Create project'}
            </Button>
          </div>
        </form>
      {/if}
    </div>
  </Dialog.Content>
</Dialog.Root>
