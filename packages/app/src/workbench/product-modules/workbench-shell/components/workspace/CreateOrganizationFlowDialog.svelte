<script lang="ts">
  import * as Dialog from '$lib/components/ui/dialog/index.js';
  import { Input } from '$lib/components/ui/input/index.js';
  import { Label } from '$lib/components/ui/label/index.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import * as Select from '$lib/components/ui/select/index.js';
  import Check from '@lucide/svelte/icons/check';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import XIcon from '@lucide/svelte/icons/x';
  import { toast } from 'svelte-sonner';
  import type { CreatedOrganizationInvitation, MembershipRole } from '@provon/api/workbench/api-types';
  import { MEMBERSHIP_ROLES } from '@provon/auth/access/roles';

  import {
    createOrganizationInvitation as createOrganizationInvitationRequest,
    createOrganization as createOrganizationRequest,
    createProject as createProjectRequest,
    isUnauthorizedError,
    signInHref,
    type Organization,
    type Project,
  } from '$lib/workspace/state';

  let {
    open = $bindable(false),
    onProjectCreated,
  } = $props<{
    open?: boolean;
    onProjectCreated?: (project: Project) => void;
  }>();

  let step = $state(1);
  let isSubmitting = $state(false);
  let isInviting = $state(false);
  let errorTitle = $state('');
  let errorMessage = $state('');
  let showSignInAction = $state(false);

  let orgName = $state('');
  let emails = $state('');
  let inviteRole = $state<MembershipRole>('MEMBER');
  let projectName = $state('');
  let description = $state('');
  let createdOrganization = $state<Organization | null>(null);
  let createdInvitations = $state<CreatedOrganizationInvitation[]>([]);

  const roleLabels: Record<MembershipRole, string> = {
    OWNER: 'Owner',
    ADMIN: 'Admin',
    MEMBER: 'Member',
    VIEWER: 'Viewer',
  };
  const flowSteps = [
    { value: 1, label: 'Create Organization' },
    { value: 2, label: 'Invite Members' },
    { value: 3, label: 'Create Project' },
  ] as const;

  const inviteEmails = $derived(parseInviteEmails(emails));

  function parseInviteEmails(value: string): string[] {
    return [
      ...new Set(
        value
          .split(/[\s,;]+/)
          .map((email) => email.trim().toLowerCase())
          .filter(Boolean),
      ),
    ];
  }

  function canVisitStep(nextStep: number): boolean {
    if (nextStep === step) return true;
    if (nextStep === 1) return !createdOrganization;
    return Boolean(createdOrganization);
  }

  function isStepComplete(value: number): boolean {
    if (value === 1) return Boolean(createdOrganization);
    if (value === 2) return createdInvitations.length > 0;
    return false;
  }

  function goToStep(nextStep: number) {
    if (!canVisitStep(nextStep)) return;
    step = nextStep;
  }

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

  function applyError(error: unknown, fallback: string) {
    if (isUnauthorizedError(error)) {
      errorTitle = 'Sign in required';
      errorMessage = error.message;
      showSignInAction = true;
      toast.error(errorTitle, {
        description: errorMessage,
      });
      return;
    }

    errorTitle = 'Workspace setup was interrupted';
    errorMessage = error instanceof Error ? error.message : fallback;
    showSignInAction = false;
    toast.error(errorTitle, {
      description: errorMessage,
    });
  }

  function goToSignIn() {
    window.location.href = signInHref();
  }
  
  async function createOrganization(e: Event) {
    e.preventDefault();
    if (!orgName.trim() || showSignInAction) return;

    isSubmitting = true;
    clearError();
    try {
      createdOrganization = await createOrganizationRequest({
        name: orgName,
      });
      step = 2;
      toast.success('Organization created.', {
        description: `${createdOrganization.name} is ready for members and projects.`,
      });
    } catch (error) {
      applyError(error, 'Failed to create organization');
    } finally {
      isSubmitting = false;
    }
  }

  async function handleInvite(e: Event) {
    e.preventDefault();
    const organizationId = createdOrganization?.id;
    if (!organizationId || showSignInAction || inviteEmails.length === 0) return;

    isInviting = true;
    clearError();
    try {
      const invitations = await Promise.all(
        inviteEmails.map((email) =>
          createOrganizationInvitationRequest({
            organizationId,
            email,
            role: inviteRole,
          }),
        ),
      );
      createdInvitations = invitations;
      emails = '';
      toast.success('Invitations sent.', {
        description: `${invitations.length} invitation ${invitations.length === 1 ? 'email has' : 'emails have'} been sent.`,
      });
    } catch (error) {
      applyError(error, 'Failed to create invitations');
    } finally {
      isInviting = false;
    }
  }

  async function createProject(e: Event) {
    e.preventDefault();
    if (!projectName.trim() || !createdOrganization?.id || showSignInAction) return;

    isSubmitting = true;
    clearError();
    try {
      const project = await createProjectRequest({
        organizationId: createdOrganization.id,
        name: projectName,
        description,
      });
      onProjectCreated?.(project);
      toast.success('Project created.', {
        description: `${project.name} is ready to use.`,
      });
      reset();
      open = false;
    } catch (error) {
      applyError(error, 'Failed to create project');
    } finally {
      isSubmitting = false;
    }
  }
  
  function reset() {
    step = 1;
    orgName = '';
    emails = '';
    inviteRole = 'MEMBER';
    projectName = '';
    description = '';
    createdOrganization = null;
    createdInvitations = [];
    clearError();
  }
</script>

<Dialog.Root bind:open onOpenChange={handleOpenChange}>
  <Dialog.Content class="sm:max-w-[700px] gap-0 overflow-hidden p-0" showCloseButton={false}>
    <div class="flex min-h-14 items-center justify-between gap-4 border-b bg-muted/40 pl-6 pr-3">
      <ol class="flex min-w-0 items-center gap-2" aria-label="Organization setup">
        {#each flowSteps as flowStep, index}
          <li class="flex min-w-0 items-center gap-2">
            {#if index > 0}
              <ChevronRight class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            {/if}
            <button
              type="button"
              class="flex min-w-0 items-baseline gap-1.5 whitespace-nowrap rounded-sm text-subhead outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-default"
              class:font-medium={step === flowStep.value}
              class:text-foreground={step === flowStep.value}
              class:text-muted-foreground={step !== flowStep.value}
              class:hover:text-foreground={canVisitStep(flowStep.value) && step !== flowStep.value}
              disabled={!canVisitStep(flowStep.value)}
              aria-current={step === flowStep.value ? 'step' : undefined}
              aria-label={`${flowStep.value}. ${flowStep.label}`}
              onclick={() => goToStep(flowStep.value)}
            >
              {#if flowStep.value < step && isStepComplete(flowStep.value)}
                <Check class="size-3.5 shrink-0 self-center" aria-hidden="true" />
              {:else}
                <span class="text-label text-muted-foreground tabular-nums" aria-hidden="true">{flowStep.value}</span>
              {/if}
              <span class="hidden md:inline">{flowStep.label}</span>
            </button>
          </li>
        {/each}
      </ol>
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


      {#if step === 1}
        <div class="space-y-4">
          <div>
            <h2 class="text-heading font-semibold tracking-tight">New Organization</h2>
            <p class="text-subhead text-muted-foreground mt-1">Organizations are used to manage your projects and teams.</p>
          </div>
          
          <form onsubmit={createOrganization} class="space-y-6 pt-4">
            <div class="space-y-2">
              <Label for="orgName" class="text-title font-medium">Organization name</Label>
              <Input id="orgName" bind:value={orgName} placeholder="my-org" required class="h-10" />
            </div>

            <div class="pt-2">
              <Button type="submit" disabled={isSubmitting || !orgName.trim() || showSignInAction} size="lg">
                {isSubmitting ? 'Creating...' : 'Create'}
              </Button>
            </div>
          </form>
        </div>
      {:else if step === 2}
        <div class="space-y-4">
          <div>
            <h2 class="text-heading font-semibold tracking-tight">Invite Members</h2>
            <p class="text-subhead text-muted-foreground mt-1">Invite your team to collaborate in {createdOrganization?.name}.</p>
          </div>
          
          <form onsubmit={handleInvite} class="space-y-6 pt-4">
            <div class="grid gap-4 md:grid-cols-[1fr_180px]">
              <div class="space-y-2">
                <Label for="emails" class="text-title font-medium">Email addresses</Label>
                <Input id="emails" bind:value={emails} placeholder="member@example.com, colleague@example.com" class="h-10" />
                <p class="text-label text-muted-foreground">Separate multiple emails with commas, spaces, semicolons or new lines.</p>
              </div>
              <div class="space-y-2">
                <Label for="inviteRole" class="text-title font-medium">Role</Label>
                <Select.Root type="single" bind:value={inviteRole}>
                  <Select.Trigger id="inviteRole" class="h-10 w-full px-3 text-subhead data-[size=default]:h-10">
                    {roleLabels[inviteRole]}
                  </Select.Trigger>
                  <Select.Content side="top" sideOffset={8}>
                  {#each MEMBERSHIP_ROLES as role}
                      <Select.Item value={role}>{roleLabels[role]}</Select.Item>
                    {/each}
                  </Select.Content>
                </Select.Root>
              </div>
            </div>
            
            {#if createdInvitations.length > 0}
              <div class="rounded-lg border bg-card p-4">
                <p class="text-subhead font-medium">Invitations sent</p>
                <p class="mt-1 text-muted-foreground text-subhead">
                  {createdInvitations.length} invitation {createdInvitations.length === 1 ? 'email has' : 'emails have'} been sent.
                </p>
              </div>
            {/if}

            <div class="pt-2 flex gap-3">
              <Button type="button" variant="outline" onclick={() => step = 3} size="lg">Skip for now</Button>
              <Button type="submit" disabled={isInviting || inviteEmails.length === 0 || showSignInAction} size="lg">
                {isInviting ? 'Sending invitations...' : 'Send invitations'}
              </Button>
              {#if createdInvitations.length > 0}
                <Button type="button" onclick={() => step = 3} size="lg">Continue</Button>
              {/if}
            </div>
          </form>
        </div>
      {:else if step === 3}
        <div class="space-y-4">
          <div>
            <h2 class="text-heading font-semibold tracking-tight">Create Project</h2>
            <p class="text-subhead text-muted-foreground mt-1">Create the first project in {createdOrganization?.name}.</p>
          </div>
          
          <form onsubmit={createProject} class="space-y-6 pt-4">
            <div class="space-y-2">
              <Label for="projectName" class="text-title font-medium">Project name</Label>
              <Input id="projectName" bind:value={projectName} placeholder="my-first-project" required class="h-10" />
            </div>
            
            <div class="space-y-2">
              <Label for="description" class="text-title font-medium">Description</Label>
              <Input id="description" bind:value={description} placeholder="Project description" class="h-10" />
            </div>
            
            <div class="pt-2 flex gap-3">
              <Button type="submit" disabled={isSubmitting || !projectName.trim() || showSignInAction} size="lg">
                {isSubmitting ? 'Creating...' : 'Create Project'}
              </Button>
            </div>
          </form>
        </div>
      {/if}
    </div>
  </Dialog.Content>
</Dialog.Root>
