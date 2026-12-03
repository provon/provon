<script lang="ts">
  import { ArrowUpRight, Info } from '@lucide/svelte';
  import { toast } from 'svelte-sonner';
  import type { MembershipRole, ProjectMember, ProjectSettings } from '@provon/api/workbench/api-types';
  import { apiClient } from '$lib/api/browser-client';
  import { removeProjectMemberRole, setProjectMemberRole } from '$lib/api/projects';
  import * as Avatar from '$lib/components/ui/avatar';
  import { Badge } from '$lib/components/ui/badge';
  import { Button } from '$lib/components/ui/button';
  import { Label } from '$lib/components/ui/label';
  import * as Select from '$lib/components/ui/select';
  import SettingsSection from '$lib/components/shell/SettingsSection.svelte';
  import type { SettingsDirtyTracker } from '../settings-dirty.svelte';

  type AccessSelection = MembershipRole | 'inherit';

  let {
    project,
    dirtyTracker,
    onChanged,
    onOpenOrganizationSettings,
  }: {
    project: ProjectSettings;
    dirtyTracker: SettingsDirtyTracker;
    onChanged: () => Promise<void> | void;
    onOpenOrganizationSettings: () => void;
  } = $props();

  const roleCopy: Record<MembershipRole, { label: string; description: string }> = {
    OWNER: {
      label: 'Owner',
      description: 'Full control of this project and its access settings.',
    },
    ADMIN: {
      label: 'Admin',
      description: 'Can manage project settings, access, and data.',
    },
    MEMBER: {
      label: 'Member',
      description: 'Can edit project settings and work with project data.',
    },
    VIEWER: {
      label: 'Viewer',
      description: 'Read-only access to project data and settings.',
    },
  };

  let accessSelections = $state<Record<string, AccessSelection>>({});
  let submittingAction = $state<string | null>(null);

  const accessDirty = $derived(
    Object.keys(accessSelections).some((userId) => {
      const member = project.members.find((candidate) => candidate.userId === userId);
      return member ? accessSelections[userId] !== (member.overrideRole ?? 'inherit') : false;
    }),
  );

  $effect(() => {
    dirtyTracker.setDirty(accessDirty);
  });

  function roleLabel(role: MembershipRole): string {
    return roleCopy[role].label;
  }

  function memberCountLabel(count: number): string {
    return `${count} ${count === 1 ? 'member' : 'members'}`;
  }

  function initialsFor(name: string | null, email: string): string {
    const source = (name ?? email).trim();
    const parts = source.split(/[\s@._-]+/).filter(Boolean);
    return (
      parts
        .slice(0, 2)
        .map((part) => part[0]?.toUpperCase() ?? '')
        .join('') || 'U'
    );
  }

  function selectedAccess(member: ProjectMember): AccessSelection {
    return accessSelections[member.userId] ?? member.overrideRole ?? 'inherit';
  }

  function updateAccess(userId: string, value: string | undefined): void {
    if (!value || !['inherit', 'OWNER', 'ADMIN', 'MEMBER', 'VIEWER'].includes(value)) return;
    accessSelections[userId] = value as AccessSelection;
  }

  function accessDirtyForMember(member: ProjectMember): boolean {
    return selectedAccess(member) !== (member.overrideRole ?? 'inherit');
  }

  function accessSelectionLabel(member: ProjectMember): string {
    const selection = selectedAccess(member);
    return selection === 'inherit'
      ? `Inherit (${roleLabel(member.organizationRole)})`
      : roleLabel(selection);
  }

  function accessOptions(member: ProjectMember): AccessSelection[] {
    const roles = [...member.capabilities.assignableOverrideRoles];
    if (member.overrideRole && !roles.includes(member.overrideRole)) {
      roles.unshift(member.overrideRole);
    }
    return ['inherit', ...roles];
  }

  function canEditMemberAccess(member: ProjectMember): boolean {
    return (
      member.capabilities.assignableOverrideRoles.length > 0 ||
      member.capabilities.canClearOverride
    );
  }

  async function handleAccessSubmit(event: SubmitEvent, member: ProjectMember): Promise<void> {
    event.preventDefault();
    if (submittingAction) return;
    submittingAction = member.userId;
    try {
      const selection = selectedAccess(member);
      if (selection === 'inherit') {
        await removeProjectMemberRole(apiClient.withProject(project.id), member.userId);
      } else {
        await setProjectMemberRole(apiClient.withProject(project.id), member.userId, {
          role: selection,
        });
      }
      delete accessSelections[member.userId];
      toast.success('Project access updated');
      await onChanged();
    } catch (error) {
      toast.error('Could not update project role', {
        description: error instanceof Error ? error.message : 'An unexpected error occurred',
      });
    } finally {
      submittingAction = null;
    }
  }
</script>

<SettingsSection title="Access" description="Organization roles apply unless overridden.">
  {#snippet actions()}
    <Badge variant="secondary">{memberCountLabel(project.members.length)}</Badge>
    <Button
      type="button"
      variant="link"
      size="sm"
      class="gap-1 px-1 text-label text-muted-foreground hover:text-foreground"
      onclick={onOpenOrganizationSettings}
    >
      Organization settings
      <ArrowUpRight class="size-3.5" aria-hidden="true" />
    </Button>
  {/snippet}

  <div class="space-y-4">
    <div class="grid gap-2">
      {#each project.members as member (member.userId)}
        <div
          class="-mx-2 grid min-w-0 gap-4 rounded-lg px-2 py-3 transition-colors hover:bg-muted/40 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"
        >
          <div class="flex min-w-0 items-center gap-3">
            <Avatar.Root>
              <Avatar.Fallback>{initialsFor(member.name, member.email)}</Avatar.Fallback>
            </Avatar.Root>
            <div class="flex min-w-0 items-center gap-2">
              <span class="truncate font-medium">{member.name ?? member.email}</span>
              {#if member.name}
                <span class="hidden truncate text-label text-muted-foreground sm:inline">
                  {member.email}
                </span>
              {/if}
              {#if member.isCurrentUser}
                <Badge variant="outline">You</Badge>
              {/if}
            </div>
          </div>

          <div class="flex min-w-0 justify-start sm:justify-end">
            {#if canEditMemberAccess(member)}
              <form
                method="POST"
                onsubmit={(event) => handleAccessSubmit(event, member)}
                class="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center"
              >
                <Label class="sr-only" for={`project-access-${member.userId}`}>
                  Project access for {member.name ?? member.email}
                </Label>
                <Select.Root
                  type="single"
                  value={selectedAccess(member)}
                  onValueChange={(value) => updateAccess(member.userId, value)}
                >
                  <Select.Trigger
                    id={`project-access-${member.userId}`}
                    class="w-full min-w-0 sm:w-56"
                    aria-label={`Project access for ${member.name ?? member.email}`}
                  >
                    {accessSelectionLabel(member)}
                  </Select.Trigger>
                  <Select.Content>
                    {#each accessOptions(member) as option}
                      <Select.Item value={option}>
                        {option === 'inherit'
                          ? `Inherit (${roleLabel(member.organizationRole)})`
                          : roleLabel(option)}
                      </Select.Item>
                    {/each}
                  </Select.Content>
                </Select.Root>
                {#if accessDirtyForMember(member)}
                  <Button
                    type="submit"
                    variant="outline"
                    disabled={Boolean(submittingAction)}
                    aria-busy={submittingAction === member.userId}
                  >
                    Save
                  </Button>
                {/if}
              </form>
            {:else}
              <span class="text-label text-muted-foreground">
                {member.overrideRole
                  ? `${roleLabel(member.effectiveRole)} project override`
                  : `Inherits ${roleLabel(member.effectiveRole)}`}
              </span>
            {/if}
          </div>
        </div>
      {/each}
    </div>

    <p class="flex items-start gap-2 text-label text-muted-foreground">
      <Info class="mt-0.5 size-4 shrink-0" aria-hidden="true" />Project overrides only affect this
      project; organization role changes still apply everywhere else.
    </p>
  </div>
</SettingsSection>
