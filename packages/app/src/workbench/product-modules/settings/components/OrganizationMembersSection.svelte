<script lang="ts">
  import { Clock3, Info, ShieldCheck, Trash2, UserPlus } from '@lucide/svelte';
  import LogOut from '@lucide/svelte/icons/log-out';
  import { untrack } from 'svelte';
  import { toast } from 'svelte-sonner';
  import type {
    MembershipRole,
    OrganizationInvitation,
    OrganizationMember,
    OrganizationSettings,
  } from '@provon/api/workbench/api-types';
  import { apiClient } from '$lib/api/browser-client';
  import {
    createOrganizationInvitation,
    removeOrganizationMember,
    revokeOrganizationInvitation,
    updateOrganizationMemberRole,
  } from '$lib/api/organizations';
  import * as AlertDialog from '$lib/components/ui/alert-dialog';
  import * as Avatar from '$lib/components/ui/avatar';
  import { Badge } from '$lib/components/ui/badge';
  import { Button } from '$lib/components/ui/button';
  import * as Dialog from '$lib/components/ui/dialog';
  import { Input } from '$lib/components/ui/input';
  import { Label } from '$lib/components/ui/label';
  import * as Select from '$lib/components/ui/select';
  import SettingsGroup from '$lib/components/shell/SettingsGroup.svelte';
  import SettingsSection from '$lib/components/shell/SettingsSection.svelte';
  import type { SettingsDirtyTracker } from '../settings-dirty.svelte';

  let {
    organization,
    dirtyTracker,
    onChanged,
  }: {
    organization: OrganizationSettings;
    dirtyTracker: SettingsDirtyTracker;
    onChanged: () => Promise<void> | void;
  } = $props();

  const roleCopy: Record<MembershipRole, { label: string; description: string }> = {
    OWNER: {
      label: 'Owner',
      description: 'Full control of projects, members, and organization settings.',
    },
    ADMIN: {
      label: 'Admin',
      description: 'Can manage projects, members, and most organization settings.',
    },
    MEMBER: {
      label: 'Member',
      description: 'Can collaborate on projects and use shared resources.',
    },
    VIEWER: {
      label: 'Viewer',
      description: 'Read-only access for audits, stakeholders, and reviewers.',
    },
  };

  let inviteDialogOpen = $state(false);
  let inviteEmail = $state('');
  let inviteRole = $state<MembershipRole>(
    untrack(() =>
      organization.capabilities.assignableInvitationRoles.includes('MEMBER')
        ? 'MEMBER'
        : (organization.capabilities.assignableInvitationRoles[0] ?? 'MEMBER'),
    ),
  );
  let memberRoles = $state<Record<string, MembershipRole>>({});
  let submittingAction = $state<string | null>(null);
  let memberToRemove = $state<OrganizationMember | null>(null);
  let removeDialogOpen = $state(false);
  let invitationToRevoke = $state<OrganizationInvitation | null>(null);
  let revokeDialogOpen = $state(false);

  const activeInvitations = $derived(
    organization.invitations.filter(
      (invitation) =>
        !invitation.acceptedAt && !invitation.revokedAt && invitation.expiresAt > Date.now(),
    ),
  );
  const rolesDirty = $derived(
    Object.keys(memberRoles).some((memberId) => {
      const member = organization.members.find((candidate) => candidate.id === memberId);
      return member ? memberRoles[memberId] !== member.role : false;
    }),
  );

  $effect(() => {
    dirtyTracker.setDirty(rolesDirty);
  });

  function roleLabel(role: MembershipRole): string {
    return roleCopy[role].label;
  }

  function roleDescription(role: MembershipRole): string {
    return roleCopy[role].description;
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

  function formatDate(value: number): string {
    return new Intl.DateTimeFormat('en-US', {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(value));
  }

  function memberCountLabel(count: number): string {
    return `${count} ${count === 1 ? 'member' : 'members'}`;
  }

  function selectedMemberRole(member: OrganizationMember): MembershipRole {
    return memberRoles[member.id] ?? member.role;
  }

  function updateMemberRole(memberId: string, value: string | undefined): void {
    if (!value || !['OWNER', 'ADMIN', 'MEMBER', 'VIEWER'].includes(value)) return;
    memberRoles[memberId] = value as MembershipRole;
  }

  function memberRoleDirty(member: OrganizationMember): boolean {
    return selectedMemberRole(member) !== member.role;
  }

  function openInviteDialog(): void {
    const roles = organization.capabilities.assignableInvitationRoles;
    inviteRole = roles.includes('MEMBER') ? 'MEMBER' : (roles[0] ?? 'MEMBER');
    inviteEmail = '';
    inviteDialogOpen = true;
  }

  function openRemoveDialog(member: OrganizationMember): void {
    memberToRemove = member;
    removeDialogOpen = true;
  }

  function openRevokeDialog(invitation: OrganizationInvitation): void {
    invitationToRevoke = invitation;
    revokeDialogOpen = true;
  }

  async function handleInviteSubmit(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (submittingAction) return;
    submittingAction = 'invite';
    try {
      await createOrganizationInvitation(apiClient, organization.id, {
        email: inviteEmail.trim(),
        role: inviteRole,
      });
      inviteDialogOpen = false;
      inviteEmail = '';
      toast.success('Invitation sent');
      await onChanged();
    } catch (error) {
      toast.error('Could not send invitation', {
        description: error instanceof Error ? error.message : 'An unexpected error occurred',
      });
    } finally {
      submittingAction = null;
    }
  }

  async function handleMemberRoleSubmit(
    event: SubmitEvent,
    member: OrganizationMember,
  ): Promise<void> {
    event.preventDefault();
    if (submittingAction) return;
    submittingAction = `role:${member.id}`;
    try {
      await updateOrganizationMemberRole(apiClient, organization.id, member.id, {
        role: selectedMemberRole(member),
      });
      delete memberRoles[member.id];
      toast.success('Member role updated');
      await onChanged();
    } catch (error) {
      toast.error('Could not update member', {
        description: error instanceof Error ? error.message : 'An unexpected error occurred',
      });
    } finally {
      submittingAction = null;
    }
  }

  async function handleRemoveMemberSubmit(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (!memberToRemove || submittingAction) return;
    submittingAction = `remove:${memberToRemove.id}`;
    try {
      await removeOrganizationMember(apiClient, organization.id, memberToRemove.id);
      removeDialogOpen = false;
      memberToRemove = null;
      toast.success('Member removed');
      await onChanged();
    } catch (error) {
      toast.error('Could not remove member', {
        description: error instanceof Error ? error.message : 'An unexpected error occurred',
      });
    } finally {
      submittingAction = null;
    }
  }

  async function handleRevokeInvitationSubmit(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (!invitationToRevoke || submittingAction) return;
    submittingAction = `revoke:${invitationToRevoke.id}`;
    try {
      await revokeOrganizationInvitation(apiClient, organization.id, invitationToRevoke.id);
      revokeDialogOpen = false;
      invitationToRevoke = null;
      toast.success('Invitation revoked');
      await onChanged();
    } catch (error) {
      toast.error('Could not revoke invitation', {
        description: error instanceof Error ? error.message : 'An unexpected error occurred',
      });
    } finally {
      submittingAction = null;
    }
  }
</script>

<SettingsSection
  title="Members"
  description="People with access to this organization and its projects."
>
  {#snippet actions()}
    <Badge variant="secondary">
      {organization.memberLimit != null
        ? `${organization.members.length} / ${organization.memberLimit} members`
        : memberCountLabel(organization.members.length)}
    </Badge>
    {#if organization.capabilities.canInviteMembers}
      <Button type="button" onclick={openInviteDialog}>
        <UserPlus data-icon="inline-start" />
        Invite member
      </Button>
    {/if}
  {/snippet}

  <div class="space-y-6">
    {#if organization.memberLimit != null}
      <p class="flex items-start gap-2 text-label text-muted-foreground" role="status">
        <Info class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        Up to {organization.memberLimit} members, including owners, admins and viewers. Pending
        invitations do not reserve a seat.
        {#if organization.members.length >= organization.memberLimit}
          Member limit reached. Remove a member or upgrade your plan to invite more people. Existing
          members keep access.
        {/if}
      </p>
    {/if}

    <div class="grid gap-2">
      {#each organization.members as member (member.id)}
        <div
          class="-mx-2 grid min-w-0 gap-4 rounded-lg px-2 py-3 transition-colors hover:bg-muted/40 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-center"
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

          <div class="sm:min-w-36">
            {#if member.capabilities.assignableRoles.length > 1}
              <form
                method="POST"
                onsubmit={(event) => handleMemberRoleSubmit(event, member)}
                class="flex items-center justify-start gap-2 sm:justify-end"
              >
                <Label class="sr-only" for={`member-role-${member.id}`}>
                  Role for {member.name ?? member.email}
                </Label>
                <Select.Root
                  type="single"
                  value={selectedMemberRole(member)}
                  onValueChange={(value) => updateMemberRole(member.id, value)}
                >
                  <Select.Trigger
                    id={`member-role-${member.id}`}
                    class="w-32"
                    aria-label={`Role for ${member.name ?? member.email}`}
                  >
                    {roleLabel(selectedMemberRole(member))}
                  </Select.Trigger>
                  <Select.Content>
                    {#each member.capabilities.assignableRoles as role}
                      <Select.Item value={role}>{roleLabel(role)}</Select.Item>
                    {/each}
                  </Select.Content>
                </Select.Root>
                {#if memberRoleDirty(member)}
                  <Button
                    type="submit"
                    variant="outline"
                    disabled={Boolean(submittingAction)}
                    aria-busy={submittingAction === `role:${member.id}`}
                  >
                    Save
                  </Button>
                {/if}
              </form>
            {:else}
              <div class="flex justify-start sm:justify-end">
                <Badge variant="secondary">{roleLabel(member.role)}</Badge>
              </div>
            {/if}
          </div>

          <div class="flex justify-end">
            {#if member.capabilities.canRemove}
              <Button
                type="button"
                variant="ghost"
                size="icon"
                class="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                aria-label={member.isCurrentUser
                  ? 'Leave organization'
                  : `Remove ${member.name ?? member.email}`}
                onclick={() => openRemoveDialog(member)}
              >
                {#if member.isCurrentUser}
                  <LogOut />
                {:else}
                  <Trash2 />
                {/if}
              </Button>
            {/if}
          </div>
        </div>
      {/each}
    </div>

    <SettingsGroup title="Pending invitations">
      {#snippet actions()}
        <Badge variant="secondary">{activeInvitations.length}</Badge>
      {/snippet}

      {#if activeInvitations.length === 0}
        <p class="py-3 text-label text-muted-foreground">No pending invitations.</p>
      {:else}
        <div class="grid gap-2">
          {#each activeInvitations as invitation (invitation.id)}
            <div
              class="-mx-2 grid gap-4 rounded-lg px-2 py-3 transition-colors hover:bg-muted/40 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-center"
            >
              <div class="min-w-0">
                <div class="truncate font-medium">{invitation.email}</div>
                <div class="mt-0.5 flex items-center gap-1.5 text-label text-muted-foreground">
                  <Clock3 class="size-3.5 shrink-0" aria-hidden="true" />Expires {formatDate(
                    invitation.expiresAt,
                  )}
                </div>
              </div>
              <Badge variant="secondary">{roleLabel(invitation.role)}</Badge>
              <div class="flex justify-end">
                {#if invitation.capabilities.canRevoke}
                  <Button type="button" variant="ghost" onclick={() => openRevokeDialog(invitation)}>
                    Revoke
                  </Button>
                {/if}
              </div>
            </div>
          {/each}
        </div>
      {/if}
    </SettingsGroup>
  </div>
</SettingsSection>

<Dialog.Root bind:open={inviteDialogOpen}>
  <Dialog.Content class="z-(--z-popover) sm:max-w-md">
    <Dialog.Header>
      <Dialog.Title>Invite member</Dialog.Title>
      <Dialog.Description>An email invitation with a link valid for 7 days.</Dialog.Description>
    </Dialog.Header>
    <form method="POST" onsubmit={handleInviteSubmit} class="space-y-4">
      <div class="space-y-2">
        <Label for="invite-email">Email</Label>
        <Input
          id="invite-email"
          name="email"
          type="email"
          bind:value={inviteEmail}
          placeholder="teammate@example.com"
          autocomplete="email"
          required
        />
      </div>
      <div class="space-y-2">
        <Label for="invite-role">Role</Label>
        <Select.Root type="single" bind:value={inviteRole}>
          <Select.Trigger id="invite-role" class="w-full">
            {roleLabel(inviteRole)}
          </Select.Trigger>
          <Select.Content>
            {#each organization.capabilities.assignableInvitationRoles as role}
              <Select.Item value={role}>{roleLabel(role)}</Select.Item>
            {/each}
          </Select.Content>
        </Select.Root>
        <p class="flex items-start gap-2 text-label text-muted-foreground">
          <ShieldCheck class="mt-0.5 size-4 shrink-0" aria-hidden="true" />{roleDescription(
            inviteRole,
          )}
        </p>
      </div>
      <Dialog.Footer>
        <Button type="button" variant="outline" onclick={() => (inviteDialogOpen = false)}>
          Cancel
        </Button>
        <Button type="submit" disabled={Boolean(submittingAction)} aria-busy={submittingAction === 'invite'}>
          Create invitation
        </Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>

<AlertDialog.Root bind:open={removeDialogOpen}>
  <AlertDialog.Content class="z-(--z-popover)">
    <AlertDialog.Header>
      <AlertDialog.Title>
        {memberToRemove?.isCurrentUser
          ? 'Leave this organization?'
          : `Remove ${memberToRemove?.name ?? memberToRemove?.email ?? 'member'}?`}
      </AlertDialog.Title>
      <AlertDialog.Description>
        {#if memberToRemove?.isCurrentUser}
          You will immediately lose access to this organization and its projects.
        {:else}
          This person will immediately lose access to organization projects and shared resources.
        {/if}
      </AlertDialog.Description>
    </AlertDialog.Header>
    <AlertDialog.Footer>
      <AlertDialog.Cancel>Cancel</AlertDialog.Cancel>
      {#if memberToRemove}
        <form method="POST" onsubmit={handleRemoveMemberSubmit}>
          <Button
            type="submit"
            variant="destructive"
            disabled={Boolean(submittingAction)}
            aria-busy={submittingAction === `remove:${memberToRemove.id}`}
          >
            {memberToRemove.isCurrentUser ? 'Leave organization' : 'Remove member'}
          </Button>
        </form>
      {/if}
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>

<AlertDialog.Root bind:open={revokeDialogOpen}>
  <AlertDialog.Content class="z-(--z-popover)">
    <AlertDialog.Header>
      <AlertDialog.Title>Revoke invitation?</AlertDialog.Title>
      <AlertDialog.Description>
        The invitation for {invitationToRevoke?.email ?? 'this teammate'} will stop working
        immediately.
      </AlertDialog.Description>
    </AlertDialog.Header>
    <AlertDialog.Footer>
      <AlertDialog.Cancel>Cancel</AlertDialog.Cancel>
      {#if invitationToRevoke}
        <form method="POST" onsubmit={handleRevokeInvitationSubmit}>
          <Button
            type="submit"
            variant="destructive"
            disabled={Boolean(submittingAction)}
            aria-busy={submittingAction === `revoke:${invitationToRevoke.id}`}
          >
            Revoke invitation
          </Button>
        </form>
      {/if}
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>
