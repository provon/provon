<script lang="ts">
  import * as Dialog from '$lib/components/ui/dialog/index.js';
  import { Input } from '$lib/components/ui/input/index.js';
  import { Label } from '$lib/components/ui/label/index.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import XIcon from '@lucide/svelte/icons/x';
  import { activeOrganization, createProject as createProjectRequest, isUnauthorizedError, signInHref, workspaceLoaded, type Project } from '$lib/workspace/state';

  let {
    open = $bindable(false),
    onProjectCreated,
  } = $props<{
    open?: boolean;
    onProjectCreated?: (project: Project) => void;
  }>();

  let isSubmitting = $state(false);
  let errorTitle = $state('');
  let errorMessage = $state('');
  let showSignInAction = $state(false);
  let projectName = $state('');
  let description = $state('');

  function handleOpenChange(isOpen: boolean) {
    if (!isOpen) {
      reset();
    }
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

  async function createProject(e: Event) {
    e.preventDefault();
    if (!projectName.trim() || !$workspaceLoaded || !$activeOrganization?.id || showSignInAction) return;
    
    isSubmitting = true;
    clearError();
    try {
      const project = await createProjectRequest({
        name: projectName,
        description,
        organizationId: $activeOrganization.id,
      });
      onProjectCreated?.(project);
      reset();
      open = false;
    } catch (error) {
      applyError(error);
    } finally {
      isSubmitting = false;
    }
  }
  
  function reset() {
    projectName = '';
    description = '';
    clearError();
  }
</script>

<Dialog.Root bind:open onOpenChange={handleOpenChange}>
  <Dialog.Content class="sm:max-w-[500px] gap-0 overflow-hidden p-0" showCloseButton={false}>
    <div class="flex min-h-14 items-center justify-between gap-4 border-b bg-muted/40 pl-6 pr-3">
      <h2 class="text-title-lg font-medium tracking-tight-title">Create Project</h2>
      <Dialog.Close>
        {#snippet child({ props })}
          <Button variant="ghost" size="icon-sm" class="shrink-0 text-muted-foreground" {...props}>
            <XIcon />
            <span class="sr-only">Close</span>
          </Button>
        {/snippet}
      </Dialog.Close>
    </div>
    
    <div class="p-6">
      <div class="space-y-4">
        {#if errorMessage}
          <div class="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-subhead">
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

        
        <form onsubmit={createProject} class="space-y-6 pt-4">
          <div class="space-y-2">
            <Label for="projectName" class="text-title font-medium">Project name</Label>
            <Input id="projectName" bind:value={projectName} placeholder="my-awesome-project" required class="h-10" />
          </div>
          
          <div class="space-y-2">
            <Label for="description" class="text-title font-medium">Description</Label>
            <Input id="description" bind:value={description} placeholder="Project description" class="h-10" />
          </div>
          
          <div class="pt-2 flex justify-end gap-3">
            <Button type="button" variant="outline" onclick={() => open = false} size="lg">Cancel</Button>
            <Button type="submit" disabled={isSubmitting || !$workspaceLoaded || !$activeOrganization?.id || !projectName.trim() || showSignInAction} size="lg">
              {isSubmitting ? 'Creating...' : !$workspaceLoaded ? 'Loading workspace...' : 'Create Project'}
            </Button>
          </div>
        </form>
      </div>
    </div>
  </Dialog.Content>
</Dialog.Root>
