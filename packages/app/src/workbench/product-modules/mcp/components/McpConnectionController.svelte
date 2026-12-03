<script lang="ts">
  import { goto, invalidateAll } from '$app/navigation';
  import { setContext, type Snippet } from 'svelte';
  import * as AlertDialog from '$lib/components/ui/alert-dialog';
  import { Button } from '$lib/components/ui/button';
  import * as Dialog from '$lib/components/ui/dialog';
  import { Input } from '$lib/components/ui/input';
  import { Label } from '$lib/components/ui/label';
  import * as Select from '$lib/components/ui/select';
  import { toast } from 'svelte-sonner';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import type { McpServerCredentialRecord } from '@provon/api/mcp';
  import type { McpPublishState, McpToolRecord } from '@provon/mcp/tools';
  import type { ConnectionMcpDetailData } from './mcp-detail-data';
  import { MCP_CONNECTION_CONTEXT, type McpConnectionController } from './mcp-connection-context';
  import { apiClient } from '$lib/api/browser-client';
  import {
    createMcpCredential,
    deleteMcpCredential,
    deleteMcpServer,
    discoverMcpServer,
    pauseMcpCredential,
    promoteMcpCredential,
    resumeMcpCredential,
    syncMcpServerCatalog,
    testMcpCredential,
    testMcpServer,
    updateMcpServer,
    updateMcpToolPublishState,
  } from '$lib/api/mcp';
  import {
    mcpAuthIsCallable,
    mcpDiscoveryClassificationLabel,
    mcpEnabledCredentialCount,
    mcpFriendlyOperationError,
    mcpServerDisplayName,
    mcpToolCatalogSummary,
  } from '../mcp-view-model';

  let { data, children } = $props<{
    data: ConnectionMcpDetailData;
    children: Snippet;
  }>();

  // Tool catalog seeded from the management GET; a sync refreshes it in place.
  // svelte-ignore state_referenced_locally - data.tools seeds the local catalog once; sync mutates it in place.
  let tools = $state<McpToolRecord[]>([...data.tools]);
  let catalogSyncedAt = $state<number | null>(null);
  let syncing = $state(false);
  let testing = $state(false);

  // Edit server dialog
  let editOpen = $state(false);
  let editName = $state('');
  let editBaseUrl = $state('');
  let editError = $state<string | null>(null);
  let savingEdit = $state(false);

  // Credential dialog
  let credentialOpen = $state(false);
  let credentialLabel = $state('');
  let credentialSecret = $state('');
  let credentialAuthMethod = $state<'authorization_bearer' | 'x_api_key'>('authorization_bearer');
  let credentialError = $state<string | null>(null);
  let creatingCredential = $state(false);

  // Per-credential actions: isolation test, pause/resume, promote-as-primary, revoke.
  let testingCredentialId = $state<string | null>(null);
  let promotingCredentialId = $state<string | null>(null);
  let discovering = $state(false);

  let deletingCredential = $state<McpServerCredentialRecord | null>(null);
  let deletingServer = $state(false);
  let deleteError = $state<string | null>(null);

  const serversHref = $derived(workspaceProjectRoutes.mcp(data.projectSlug));
  const canManage = $derived(data.project.role === 'OWNER' || data.project.role === 'ADMIN');
  const toolSummary = $derived(mcpToolCatalogSummary(tools));
  const enabledCredentialCount = $derived(mcpEnabledCredentialCount(data.credentials));
  const authStatus = $derived(data.server.authStatus);
  const callable = $derived(data.server.enabled && mcpAuthIsCallable(authStatus));
  const usageReady = $derived(
    callable && data.server.connectionStatus === 'reachable' && toolSummary.published > 0,
  );

  async function handleTest(): Promise<void> {
    testing = true;
    try {
      const result = await testMcpServer(apiClient.withProject(data.project.id), data.server.id);
      if (result.ok) {
        toast.success(`Connection ready${result.toolCount != null ? ` — ${result.toolCount} tools` : ''}`);
      } else {
        toast.error(result.message ?? 'Connection failed', { description: `Status: ${result.connectionStatus}` });
      }
    } catch (error) {
      const friendly = mcpFriendlyOperationError(error);
      toast.error(friendly.title, friendly.description ? { description: friendly.description } : undefined);
    } finally {
      testing = false;
      await invalidateAll();
    }
  }

  async function handleSync(): Promise<void> {
    syncing = true;
    try {
      const result = await syncMcpServerCatalog(apiClient.withProject(data.project.id), data.server.id);
      tools = result.tools;
      catalogSyncedAt = Date.now();
      toast.success(
        `Catalog synced: ${result.tools.length} tools${result.archivedTools.length ? `, ${result.archivedTools.length} archived` : ''}`,
      );
    } catch (error) {
      const friendly = mcpFriendlyOperationError(error);
      toast.error(friendly.title, friendly.description ? { description: friendly.description } : undefined);
    } finally {
      syncing = false;
    }
  }

  async function handleToggleEnabled(enabled: boolean): Promise<void> {
    try {
      await updateMcpServer(apiClient.withProject(data.project.id), data.server.id, { enabled });
      await invalidateAll();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not update the server');
    }
  }

  async function handleUpdatePublishState(tool: McpToolRecord, state: McpPublishState): Promise<void> {
    try {
      await updateMcpToolPublishState(apiClient.withProject(data.project.id), data.server.id, tool.id, state);
      tools = tools.map((entry) => (entry.id === tool.id ? { ...entry, publishState: state } : entry));
      toast.success(`${tool.title || tool.normalizedToolName} → ${state}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not update publish state');
    }
  }

  async function handleSaveEdit(event: Event): Promise<void> {
    event.preventDefault();
    editError = null;
    savingEdit = true;
    try {
      await updateMcpServer(apiClient.withProject(data.project.id), data.server.id, {
        displayName: editName.trim(),
        baseUrl: editBaseUrl.trim() || null,
      });
      editOpen = false;
      toast.success('Server updated');
      await invalidateAll();
    } catch (error) {
      editError = error instanceof Error ? error.message : 'Could not update the server';
    } finally {
      savingEdit = false;
    }
  }

  async function handleCreateCredential(event: Event): Promise<void> {
    event.preventDefault();
    credentialError = null;
    creatingCredential = true;
    try {
      // New credentials land as Backups until their own isolation test promotes them.
      // The console never sends or shows a raw selection priority.
      await createMcpCredential(apiClient.withProject(data.project.id), data.server.id, {
        label: credentialLabel.trim(),
        secret: credentialSecret,
        authMethod: credentialAuthMethod,
        enabled: true,
      });
      credentialOpen = false;
      credentialLabel = '';
      credentialSecret = '';
      credentialAuthMethod = 'authorization_bearer';
      toast.success('Credential added as a backup. Isolation-test it, then promote it.');
      await invalidateAll();
    } catch (error) {
      credentialError = error instanceof Error ? error.message : 'Could not add the credential';
    } finally {
      creatingCredential = false;
    }
  }

  async function handleTestCredential(credential: McpServerCredentialRecord): Promise<void> {
    testingCredentialId = credential.id;
    try {
      const result = await testMcpCredential(apiClient.withProject(data.project.id), data.server.id, credential.id);
      if (result.ok) {
        toast.success(`${credential.label} passes isolation`, {
          description: 'It is ready to promote as primary.',
        });
      } else {
        toast.error(`${credential.label}: ${mcpDiscoveryClassificationLabel(result.classification)}`, {
          description: result.message ?? 'The upstream rejected this credential.',
        });
      }
    } catch (error) {
      const friendly = mcpFriendlyOperationError(error);
      toast.error(friendly.title, friendly.description ? { description: friendly.description } : undefined);
    } finally {
      testingCredentialId = null;
      await invalidateAll();
    }
  }

  async function handlePauseCredential(credential: McpServerCredentialRecord): Promise<void> {
    try {
      await pauseMcpCredential(apiClient.withProject(data.project.id), data.server.id, credential.id);
      toast.success(`${credential.label} paused`);
      await invalidateAll();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not pause the credential');
    }
  }

  async function handleResumeCredential(credential: McpServerCredentialRecord): Promise<void> {
    try {
      await resumeMcpCredential(apiClient.withProject(data.project.id), data.server.id, credential.id);
      toast.success(`${credential.label} resumed`);
      await invalidateAll();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not resume the credential');
    }
  }

  async function handlePromoteCredential(credential: McpServerCredentialRecord): Promise<void> {
    promotingCredentialId = credential.id;
    try {
      await promoteMcpCredential(apiClient.withProject(data.project.id), data.server.id, credential.id);
      toast.success(`${credential.label} is now primary`);
      await invalidateAll();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not promote the credential');
    } finally {
      promotingCredentialId = null;
    }
  }

  async function handleDiscover(): Promise<void> {
    discovering = true;
    try {
      const result = await discoverMcpServer(apiClient.withProject(data.project.id), data.server.id);
      if (result.reachable) {
        toast.success(`Upstream exposes ${result.tools.length} provisional tool(s)`, {
          description: 'They are not saved. Sync the catalog to persist them.',
        });
      } else {
        toast.error('Discovery failed', { description: result.message ?? 'The upstream was not reachable.' });
      }
    } catch (error) {
      const friendly = mcpFriendlyOperationError(error);
      toast.error(friendly.title, friendly.description ? { description: friendly.description } : undefined);
    } finally {
      discovering = false;
    }
  }

  async function handleDeleteCredential(): Promise<void> {
    if (!deletingCredential) return;
    try {
      await deleteMcpCredential(apiClient.withProject(data.project.id), data.server.id, deletingCredential.id);
      deletingCredential = null;
      toast.success('Credential deleted');
      await invalidateAll();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not delete the credential');
    }
  }

  async function handleDeleteServer(event: Event): Promise<void> {
    event.preventDefault();
    deleteError = null;
    try {
      await deleteMcpServer(apiClient.withProject(data.project.id), data.server.id);
      toast.success('Server deleted');
      await goto(serversHref);
    } catch (error) {
      deleteError = error instanceof Error ? error.message : 'Could not delete the server';
    }
  }

  function openEdit(): void {
    editName = data.server.displayName;
    editBaseUrl = data.server.baseUrl ?? '';
    editError = null;
    editOpen = true;
  }

  function openCredential(): void {
    credentialLabel = '';
    credentialSecret = '';
    credentialError = null;
    credentialOpen = true;
  }

  const controller: McpConnectionController = {
    get data() { return data; },
    get tools() { return tools; },
    get toolSummary() { return toolSummary; },
    get enabledCredentialCount() { return enabledCredentialCount; },
    get authStatus() { return authStatus; },
    get canManage() { return canManage; },
    get callable() { return callable; },
    get usageReady() { return usageReady; },
    get serversHref() { return serversHref; },
    get syncing() { return syncing; },
    get testing() { return testing; },
    get catalogSyncedAt() { return catalogSyncedAt; },
    get testingCredentialId() { return testingCredentialId; },
    get promotingCredentialId() { return promotingCredentialId; },
    get discovering() { return discovering; },
    handleTest,
    handleSync,
    handleToggleEnabled,
    handleUpdatePublishState,
    handleTestCredential,
    handlePauseCredential,
    handleResumeCredential,
    handlePromoteCredential,
    handleDiscover,
    openEdit,
    openCredential,
    requestDeleteCredential: (credential) => (deletingCredential = credential),
    requestDeleteServer: () => (deletingServer = true),
  };

  setContext(MCP_CONNECTION_CONTEXT, controller);
</script>

{@render children()}

<Dialog.Root bind:open={editOpen}>
  <Dialog.Content class="sm:max-w-md">
    <form method="POST" onsubmit={handleSaveEdit}>
      <Dialog.Header>
        <Dialog.Title class="text-title-lg font-medium">Edit server</Dialog.Title>
      </Dialog.Header>
      <div class="my-4 space-y-3">
        <div class="space-y-1.5">
          <Label for="edit-name" class="text-caption font-medium text-muted-foreground">Display name</Label>
          <Input id="edit-name" bind:value={editName} class="h-8 rounded-md shadow-none" />
        </div>
        <div class="space-y-1.5">
          <Label for="edit-url" class="text-caption font-medium text-muted-foreground">Base URL</Label>
          <Input id="edit-url" bind:value={editBaseUrl} class="h-8 rounded-md shadow-none" />
        </div>
        {#if editError}
          <p class="text-label text-destructive">{editError}</p>
        {/if}
      </div>
      <Dialog.Footer>
        <Button type="button" variant="ghost" class="text-label font-medium" onclick={() => (editOpen = false)}>
          Cancel
        </Button>
        <Button type="submit" disabled={savingEdit} class="text-label font-medium">
          {savingEdit ? 'Saving…' : 'Save changes'}
        </Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>

<Dialog.Root bind:open={credentialOpen}>
  <Dialog.Content class="sm:max-w-md">
    <form method="POST" onsubmit={handleCreateCredential}>
      <Dialog.Header>
        <Dialog.Title class="text-title-lg font-medium">Add credential</Dialog.Title>
        <Dialog.Description>Sealed at rest and sent as a whitelisted header. New credentials start as backups.</Dialog.Description>
      </Dialog.Header>
      <div class="my-4 space-y-3">
        <div class="space-y-1.5">
          <Label for="cred-label" class="text-caption font-medium text-muted-foreground">Label</Label>
          <Input id="cred-label" bind:value={credentialLabel} placeholder="Production token" autocomplete="off" class="h-8 rounded-md shadow-none" />
        </div>
        <div class="space-y-1.5">
          <Label for="cred-secret" class="text-caption font-medium text-muted-foreground">Secret</Label>
          <Input id="cred-secret" type="password" bind:value={credentialSecret} placeholder="Bearer token" autocomplete="off" class="h-8 rounded-md shadow-none" />
        </div>
        <div class="space-y-1.5">
          <Label id="cred-auth-method-label" class="text-caption font-medium text-muted-foreground">Sent as</Label>
          <Select.Root
            type="single"
            value={credentialAuthMethod}
            onValueChange={(value) => value && (credentialAuthMethod = value as 'authorization_bearer' | 'x_api_key')}
          >
            <Select.Trigger aria-labelledby="cred-auth-method-label" class="h-8 w-full justify-between rounded-md text-label shadow-none">
              {credentialAuthMethod === 'x_api_key' ? 'X-Api-Key header' : 'Authorization: Bearer'}
            </Select.Trigger>
            <Select.Content class="rounded-md border-border">
              <Select.Item value="authorization_bearer">Authorization: Bearer</Select.Item>
              <Select.Item value="x_api_key">X-Api-Key header</Select.Item>
            </Select.Content>
          </Select.Root>
        </div>
        {#if credentialError}
          <p class="text-label text-destructive">{credentialError}</p>
        {/if}
      </div>
      <Dialog.Footer>
        <Button type="button" variant="ghost" class="text-label font-medium" onclick={() => (credentialOpen = false)}>
          Cancel
        </Button>
        <Button type="submit" disabled={creatingCredential || !credentialLabel.trim() || !credentialSecret} class="text-label font-medium">
          {creatingCredential ? 'Adding…' : 'Add credential'}
        </Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>

<AlertDialog.Root open={deletingCredential !== null} onOpenChange={(open) => !open && (deletingCredential = null)}>
  <AlertDialog.Content>
    <AlertDialog.Header>
      <AlertDialog.Title>Revoke credential?</AlertDialog.Title>
      <AlertDialog.Description>Outbound calls will no longer authenticate with this secret. Pause it instead if you may resume it later.</AlertDialog.Description>
    </AlertDialog.Header>
    <AlertDialog.Footer>
      <AlertDialog.Cancel class="text-label font-medium">
        Keep credential
      </AlertDialog.Cancel>
      <Button variant="destructive" class="text-label font-medium" onclick={() => handleDeleteCredential()}>
        Revoke credential
      </Button>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>

<AlertDialog.Root open={deletingServer} onOpenChange={(open) => (deletingServer = open)}>
  <AlertDialog.Content>
    <AlertDialog.Header>
      <AlertDialog.Title>Delete {mcpServerDisplayName(data.server)}?</AlertDialog.Title>
      <AlertDialog.Description>This cannot be undone.</AlertDialog.Description>
    </AlertDialog.Header>
    {#if deleteError}
      <p class="mb-2 text-label text-destructive">{deleteError}</p>
    {/if}
    <AlertDialog.Footer>
      <AlertDialog.Cancel class="text-label font-medium">
        Keep server
      </AlertDialog.Cancel>
      <form method="POST" onsubmit={handleDeleteServer}>
        <Button type="submit" variant="destructive" class="text-label font-medium">
          Delete server
        </Button>
      </form>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>
