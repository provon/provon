<script lang="ts">
  import * as AlertDialog from '$lib/components/ui/alert-dialog';
  import { apiClient } from '$lib/api/browser-client';
  import { Button } from '$lib/components/ui/button';
  import * as Dialog from '$lib/components/ui/dialog';
  import { Input } from '$lib/components/ui/input';
  import { Label } from '$lib/components/ui/label';
  import * as Select from '$lib/components/ui/select';
  import { toast } from 'svelte-sonner';
  import ShieldPlus from '@lucide/svelte/icons/shield-plus';
  import type { McpAccessPolicy, McpAction, McpEffect, McpPrincipal } from '@provon/mcp/policies';
  import { createMcpPolicy, deleteMcpPolicy } from '$lib/api/mcp';
  import { MCP_ACTION_ORDER, mcpActionLabel } from '../mcp-view-model';
  import McpDetailCard from './McpDetailCard.svelte';
  import McpPolicyList from './McpPolicyList.svelte';

  let {
    projectId,
    mcpLabel,
    policies,
    toolNames,
    serverId = null,
    canManage = true,
    onReload,
  }: {
    projectId: string;
    mcpLabel: string;
    policies: McpAccessPolicy[];
    toolNames: string[];
    serverId?: string | null;
    canManage?: boolean;
    onReload: () => Promise<void>;
  } = $props();

  let policyOpen = $state(false);
  let policyEffect = $state<McpEffect>('allow');
  let policyPrincipalKind = $state<McpPrincipal['kind']>('user');
  let policyPrincipalRef = $state('');
  let policyPriority = $state('100');
  let policyActions = $state<Record<McpAction, boolean>>({ read: true, invoke: false });
  let selectedToolNames = $state<string[]>([]);
  let limitToSelectedTools = $state(false);
  let policyError = $state<string | null>(null);
  let creatingPolicy = $state(false);
  let deletingPolicy = $state<McpAccessPolicy | null>(null);
  let deleteError = $state<string | null>(null);

  const applicablePolicies = $derived(
    policies.filter((policy) => policyAppliesToMcp(policy, serverId, toolNames)),
  );

  function policyAppliesToMcp(
    policy: McpAccessPolicy,
    currentServerId: string | null,
    currentToolNames: readonly string[],
  ): boolean {
    const serverMatches =
      policy.serverIds === null ||
      (currentServerId !== null && policy.serverIds.includes(currentServerId));
    const toolMatches =
      policy.toolNames === null || policy.toolNames.some((name) => currentToolNames.includes(name));
    return serverMatches && toolMatches;
  }

  function openCreatePolicy(): void {
    policyEffect = 'allow';
    policyPrincipalKind = 'user';
    policyPrincipalRef = '';
    policyPriority = '100';
    policyActions = { read: true, invoke: false };
    selectedToolNames = [];
    limitToSelectedTools = false;
    policyError = null;
    policyOpen = true;
  }

  function toggleTool(name: string): void {
    selectedToolNames = selectedToolNames.includes(name)
      ? selectedToolNames.filter((item) => item !== name)
      : [...selectedToolNames, name];
  }

  async function handleCreatePolicy(event: Event): Promise<void> {
    event.preventDefault();
    policyError = null;
    const actions = MCP_ACTION_ORDER.filter((action) => policyActions[action]);
    if (actions.length === 0) {
      policyError = 'Select at least one permission.';
      return;
    }
    if (!policyPrincipalRef.trim()) {
      policyError = 'A principal reference is required.';
      return;
    }
    if (limitToSelectedTools && selectedToolNames.length === 0) {
      policyError = 'Select at least one tool.';
      return;
    }
    if (serverId === null && toolNames.length === 0) {
      policyError = 'This MCP has no tools to scope the rule to.';
      return;
    }

    creatingPolicy = true;
    try {
      await createMcpPolicy(apiClient.withProject(projectId), {
        effect: policyEffect,
        priority: Number(policyPriority) || 100,
        principal: { kind: policyPrincipalKind, ref: policyPrincipalRef.trim() },
        serverIds: serverId === null ? null : [serverId],
        toolNames: limitToSelectedTools
          ? selectedToolNames
          : serverId === null
            ? toolNames
            : null,
        actions,
      });
      policyOpen = false;
      toast.success(`Access rule added to ${mcpLabel}`);
      await onReload();
    } catch (error) {
      policyError = error instanceof Error ? error.message : 'Could not create the rule';
    } finally {
      creatingPolicy = false;
    }
  }

  async function handleDeletePolicy(event: Event): Promise<void> {
    event.preventDefault();
    if (!deletingPolicy) return;
    deleteError = null;
    try {
      await deleteMcpPolicy(apiClient.withProject(projectId), deletingPolicy.id);
      deletingPolicy = null;
      toast.success('Rule deleted');
      await onReload();
    } catch (error) {
      deleteError = error instanceof Error ? error.message : 'Could not delete the rule';
    }
  }
</script>

<McpDetailCard
  id="access"
  title="Access rules"
  meta={`${applicablePolicies.length} ${applicablePolicies.length === 1 ? 'rule' : 'rules'}`}
>
    {#snippet actions()}
      {#if canManage}
        <Button
          variant="ghost"
          class="h-7 gap-1.5 rounded-full px-2.5 text-label font-medium text-muted-foreground shadow-none hover:text-foreground"
          onclick={openCreatePolicy}
        >
          <ShieldPlus class="size-3.5" />
          New rule
        </Button>
      {/if}
    {/snippet}
    {#if applicablePolicies.length === 0}
      <p class="rounded-2xl border border-dashed border-border/60 px-4 py-6 text-label text-muted-foreground">
        No access rules yet. Create one to control discovery and invocation for this MCP.
      </p>
  {:else}
    <McpPolicyList
      policies={applicablePolicies}
      canDelete={canManage}
      onDelete={(policy) => (deletingPolicy = policy)}
    />
  {/if}
</McpDetailCard>

<Dialog.Root bind:open={policyOpen}>
  <Dialog.Content class="z-(--z-popover) sm:max-w-md">
    <form method="POST" onsubmit={handleCreatePolicy}>
      <Dialog.Header>
        <Dialog.Title class="text-title-lg font-medium">New access rule</Dialog.Title>
        <Dialog.Description>This rule is scoped to {mcpLabel}.</Dialog.Description>
      </Dialog.Header>
      <div class="my-4 space-y-3">
        <div class="grid grid-cols-2 gap-3">
          <div class="space-y-1.5">
            <Label class="text-caption font-medium text-muted-foreground">Effect</Label>
            <Select.Root type="single" value={policyEffect} onValueChange={(value) => value && (policyEffect = value as McpEffect)}>
              <Select.Trigger class="h-8 justify-between rounded-md shadow-none">{policyEffect === 'deny' ? 'Deny' : 'Allow'}</Select.Trigger>
              <Select.Content class="rounded-md border-border">
                <Select.Item value="allow" class="text-label">Allow</Select.Item>
                <Select.Item value="deny" class="text-label">Deny</Select.Item>
              </Select.Content>
            </Select.Root>
          </div>
          <div class="space-y-1.5">
            <Label class="text-caption font-medium text-muted-foreground">Principal type</Label>
            <Select.Root type="single" value={policyPrincipalKind} onValueChange={(value) => value && (policyPrincipalKind = value as McpPrincipal['kind'])}>
              <Select.Trigger class="h-8 justify-between rounded-md shadow-none">{policyPrincipalKind}</Select.Trigger>
              <Select.Content class="rounded-md border-border">
                <Select.Item value="user" class="text-label">User</Select.Item>
                <Select.Item value="api_key" class="text-label">API key</Select.Item>
              </Select.Content>
            </Select.Root>
          </div>
        </div>

        <div class="space-y-1.5">
          <Label for="mcp-policy-ref" class="text-caption font-medium text-muted-foreground">Principal reference</Label>
          <Input id="mcp-policy-ref" bind:value={policyPrincipalRef} placeholder="user id or key id" autocomplete="off" class="h-8 rounded-md shadow-none" />
          {#if policyPrincipalKind === 'api_key'}
            <p class="text-caption text-muted-foreground">
              The key must carry <code class="font-mono">mcp:invoke</code>.
            </p>
          {/if}
        </div>

        <div class="space-y-1.5">
          <Label class="text-caption font-medium text-muted-foreground">Permissions</Label>
          <div class="flex flex-wrap gap-3">
            {#each MCP_ACTION_ORDER as action (action)}
              <label class="flex items-center gap-1.5 text-label">
                <input type="checkbox" bind:checked={policyActions[action]} class="size-4 rounded border-border" />
                {mcpActionLabel(action)}
              </label>
            {/each}
          </div>
        </div>

        <div class="space-y-1.5">
          <label class="flex items-center gap-2 text-label">
            <input type="checkbox" bind:checked={limitToSelectedTools} class="size-4 rounded border-border" />
            Limit to selected tools
          </label>
          {#if limitToSelectedTools}
            <div class="max-h-40 space-y-1 overflow-y-auto rounded-md border p-2">
              {#each toolNames as name (name)}
                <label class="flex items-center gap-2 text-label">
                  <input
                    type="checkbox"
                    checked={selectedToolNames.includes(name)}
                    onchange={() => toggleTool(name)}
                    class="size-4 rounded border-border"
                  />
                  {name}
                </label>
              {/each}
            </div>
          {/if}
        </div>

        <details class="rounded-md border px-3 py-2">
          <summary class="cursor-pointer text-label text-muted-foreground">Advanced</summary>
          <div class="mt-2 space-y-1.5">
            <Label for="mcp-policy-priority" class="text-caption font-medium text-muted-foreground">Priority</Label>
            <Input id="mcp-policy-priority" type="number" bind:value={policyPriority} class="h-8 rounded-md shadow-none" />
          </div>
        </details>

        {#if policyError}
          <p class="text-label text-destructive">{policyError}</p>
        {/if}
      </div>
      <Dialog.Footer>
        <Button type="button" variant="ghost" class="text-label font-medium" onclick={() => (policyOpen = false)}>
          Cancel
        </Button>
        <Button type="submit" disabled={creatingPolicy} class="text-label font-medium">
          {creatingPolicy ? 'Creating…' : 'Create rule'}
        </Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>

<AlertDialog.Root open={deletingPolicy !== null} onOpenChange={(open) => !open && (deletingPolicy = null)}>
  <AlertDialog.Content class="z-(--z-popover)">
    {#if deletingPolicy}
      <AlertDialog.Header>
        <AlertDialog.Title>Delete this rule?</AlertDialog.Title>
        <AlertDialog.Description>Access will fall back to the remaining rules and default-deny behavior.</AlertDialog.Description>
      </AlertDialog.Header>
      {#if deleteError}
        <p class="mb-2 text-label text-destructive">{deleteError}</p>
      {/if}
      <AlertDialog.Footer>
        <AlertDialog.Cancel class="text-label font-medium">
          Keep rule
        </AlertDialog.Cancel>
        <form method="POST" onsubmit={handleDeletePolicy}>
          <Button type="submit" variant="destructive" class="text-label font-medium">
            Delete rule
          </Button>
        </form>
      </AlertDialog.Footer>
    {/if}
  </AlertDialog.Content>
</AlertDialog.Root>
