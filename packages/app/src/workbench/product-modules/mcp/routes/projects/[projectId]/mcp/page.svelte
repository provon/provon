<script lang="ts">
  import { goto, invalidateAll } from '$app/navigation';
  import { page } from '$app/state';
  import { apiClient } from '$lib/api/browser-client';
  import { Button } from '$lib/components/ui/button';
  import PrimaryAction from '$lib/components/shell/PrimaryAction.svelte';
  import * as Dialog from '$lib/components/ui/dialog';
  import * as AlertDialog from '$lib/components/ui/alert-dialog';
  import { Input } from '$lib/components/ui/input';
  import { Label } from '$lib/components/ui/label';
  import { Segmented } from '$lib/components/ui/segmented';
  import { Switch } from '$lib/components/ui/switch';
  import { toast } from 'svelte-sonner';
  import FileCode2 from '@lucide/svelte/icons/file-code-2';
  import LoaderCircle from '@lucide/svelte/icons/loader-circle';
  import Plus from '@lucide/svelte/icons/plus';
  import UploadCloud from '@lucide/svelte/icons/upload-cloud';
  import Wrench from '@lucide/svelte/icons/wrench';
  import X from '@lucide/svelte/icons/x';
  import type { load } from './page';
  import type { McpServerRecord } from '@provon/mcp/servers';
  import {
    createMcpServer,
    deleteMcpServer,
    importMcpOpenApi,
    pauseMcpGateway,
    resumeMcpGateway,
    syncMcpServerCatalog,
    testMcpServer,
    updateMcpServer,
  } from '$lib/api/mcp';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import {
    mcpFriendlyOperationError,
    mcpServerDisplayName,
    type BuiltInMcpDefinition,
    type McpServerAction,
  } from '../../../../mcp-view-model';
  import {
    mcpCatalogExposureSummary,
    mcpConnectTargets,
    mcpServerAttentionReasons,
  } from '../../../../mcp-tool-exposure';
  import McpServersList from '../../../../components/McpServersList.svelte';
  import McpUsageGuide from '../../../../components/McpUsageGuide.svelte';

  type PageData = Awaited<ReturnType<typeof load>>;
  let { data }: { data: PageData } = $props();

  const gatewayPaused = $derived(!data.gatewaySettings?.enabled);
  let gatewayStatusSubmitting = $state(false);
  const canManage = $derived(data.project.role === 'OWNER' || data.project.role === 'ADMIN');
  const policiesAvailable = $derived(data.policies.error === null);
  const exposure = $derived(mcpCatalogExposureSummary(data.tools));
  const connectTargets = $derived(
    mcpConnectTargets(data.servers, data.tools, data.policies.items, {
      policiesAvailable,
    }),
  );

  const attentionServers = $derived(
    data.servers.filter(
      (server) =>
        mcpServerAttentionReasons(server, data.tools, data.policies.items, {
          gatewayPaused,
          policiesAvailable,
        }).length > 0,
    ),
  );
  const attentionCount = $derived(attentionServers.length);
  const attentionOnly = $derived(page.url.searchParams.get('attention') === '1');
  const visibleServers = $derived(attentionOnly ? attentionServers : data.servers);

  let createOpen = $state(false);
  let createSource = $state<'mcp' | 'openapi'>('mcp');
  let createName = $state('');
  let createBaseUrl = $state('');
  let importName = $state('');
  let importFile = $state<File | null>(null);
  let importUrl = $state('');
  let createError = $state<string | null>(null);
  let creating = $state(false);
  let fileInputRef = $state<HTMLInputElement | null>(null);
  let dragActive = $state(false);

  let deletingServer = $state<McpServerRecord | null>(null);
  let deleteError = $state<string | null>(null);
  let deleting = $state(false);

  const MAX_IMPORT_FILE_BYTES = 10 * 1024 * 1024;
  const IMPORT_FILE_ACCEPT = '.json,.yaml,.yml,application/json,application/yaml,text/yaml';
  const createSourceOptions: ReadonlyArray<{ value: 'mcp' | 'openapi'; label: string }> = [
    { value: 'mcp', label: 'Remote MCP' },
    { value: 'openapi', label: 'OpenAPI' },
  ];

  const importReady = $derived(
    createSource === 'mcp'
      ? createName.trim().length > 0 && createBaseUrl.trim().length > 0
      : importFile !== null || importUrl.trim().length > 0,
  );

  function detailHref(serverId: string): string {
    return workspaceProjectRoutes.mcpDetail(data.projectSlug, serverId);
  }

  function openCreateServer(): void {
    createSource = 'mcp';
    createName = '';
    createBaseUrl = '';
    importName = '';
    importFile = null;
    importUrl = '';
    createError = null;
    creating = false;
    dragActive = false;
    if (fileInputRef) fileInputRef.value = '';
    createOpen = true;
  }

  function openBuiltIn(mcp: BuiltInMcpDefinition): void {
    void goto(workspaceProjectRoutes.mcpDetail(data.projectSlug, mcp.id));
  }

  function openServer(server: McpServerRecord): void {
    void goto(detailHref(server.id));
  }

  function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function isOpenApiFileName(name: string): boolean {
    return /\.(json|yaml|yml)$/i.test(name);
  }

  function selectFile(file: File): void {
    createError = null;
    if (!isOpenApiFileName(file.name)) {
      createError = 'Choose an OpenAPI file ending in .json, .yaml, or .yml.';
      if (fileInputRef) fileInputRef.value = '';
      return;
    }
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      createError = 'The file is larger than the 10 MB import limit.';
      if (fileInputRef) fileInputRef.value = '';
      return;
    }
    importFile = file;
    importUrl = '';
    if (!importName.trim()) importName = file.name.replace(/\.(json|yaml|yml)$/i, '');
  }

  function clearFile(): void {
    importFile = null;
    createError = null;
    if (fileInputRef) fileInputRef.value = '';
  }

  function handleFileInput(event: Event): void {
    const file = event.currentTarget instanceof HTMLInputElement
      ? event.currentTarget.files?.[0]
      : undefined;
    if (file) selectFile(file);
  }

  function handleDragOver(event: DragEvent): void {
    event.preventDefault();
    dragActive = true;
  }

  function handleDragLeave(event: DragEvent): void {
    event.preventDefault();
    dragActive = false;
  }

  function handleDrop(event: DragEvent): void {
    event.preventDefault();
    dragActive = false;
    const file = event.dataTransfer?.files?.[0];
    if (file) selectFile(file);
  }

  function readFileText(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('Could not read the selected file.'));
      reader.readAsText(file);
    });
  }

  function toggleAttention(): void {
    const url = new URL(page.url);
    if (attentionOnly) url.searchParams.delete('attention');
    else url.searchParams.set('attention', '1');
    void goto(url, { replaceState: true, noScroll: true, keepFocus: true });
  }

  function clearAttention(): void {
    const url = new URL(page.url);
    url.searchParams.delete('attention');
    void goto(url, { replaceState: true, noScroll: true, keepFocus: true });
  }

  async function handleGatewayStatus(checked: boolean): Promise<void> {
    if (gatewayStatusSubmitting) return;
    if (checked === !gatewayPaused) return;
    gatewayStatusSubmitting = true;
    try {
      const client = apiClient.withProject(data.project.id);
      if (checked) {
        await resumeMcpGateway(client);
        toast.success('MCP gateway resumed');
      } else {
        await pauseMcpGateway(client);
        toast.success('MCP gateway paused');
      }
      await invalidateAll();
    } catch (error) {
      const friendly = mcpFriendlyOperationError(error);
      toast.error(
        friendly.title,
        friendly.description ? { description: friendly.description } : undefined,
      );
    } finally {
      gatewayStatusSubmitting = false;
    }
  }

  async function handleServerAction(
    action: McpServerAction,
    server: McpServerRecord,
  ): Promise<void> {
    if (action === 'review-tools') {
      void goto(`${detailHref(server.id)}#tools`);
      return;
    }
    if (action === 'review-access') {
      void goto(`${detailHref(server.id)}#access`);
      return;
    }
    if (!canManage) return;
    if (action === 'remove') {
      deletingServer = server;
      deleteError = null;
      return;
    }

    const client = apiClient.withProject(data.project.id);
    try {
      if (action === 'test') {
        const result = await testMcpServer(client, server.id);
        if (result.ok) {
          toast.success(
            `Connection ready${result.toolCount != null ? ` — ${result.toolCount} tools` : ''}`,
          );
        } else {
          toast.error(result.message ?? 'Connection failed', {
            description: `Status: ${result.connectionStatus}`,
          });
        }
      } else if (action === 'sync') {
        const result = await syncMcpServerCatalog(client, server.id);
        toast.success(
          `Catalog synced: ${result.tools.length} tools${result.archivedTools.length ? `, ${result.archivedTools.length} archived` : ''}`,
        );
      } else if (action === 'toggle') {
        await updateMcpServer(client, server.id, { enabled: !server.enabled });
        toast.success(server.enabled ? 'Server disabled' : 'Server enabled');
      }
      await invalidateAll();
    } catch (error) {
      const friendly = mcpFriendlyOperationError(error);
      toast.error(
        friendly.title,
        friendly.description ? { description: friendly.description } : undefined,
      );
    }
  }

  async function handleDeleteServer(): Promise<void> {
    if (!deletingServer) return;
    deleting = true;
    deleteError = null;
    try {
      await deleteMcpServer(apiClient.withProject(data.project.id), deletingServer.id);
      toast.success('Server removed');
      deletingServer = null;
      await invalidateAll();
    } catch (error) {
      const friendly = mcpFriendlyOperationError(error);
      deleteError = friendly.description ?? friendly.title;
    } finally {
      deleting = false;
    }
  }

  async function handleCreateServer(event: Event): Promise<void> {
    event.preventDefault();
    createError = null;
    const client = apiClient.withProject(data.project.id);

    if (createSource === 'mcp') {
      if (!createName.trim() || !createBaseUrl.trim()) {
        createError = 'Name and server URL are required.';
        return;
      }
      creating = true;
      try {
        const server = await createMcpServer(client, {
          displayName: createName.trim(),
          sourceKind: 'mcp',
          baseUrl: createBaseUrl.trim(),
          openapiSpec: null,
          enabled: true,
        });
        createOpen = false;
        toast.success('Server added');
        await goto(detailHref(server.id));
      } catch (error) {
        const friendly = mcpFriendlyOperationError(error);
        createError = friendly.description ?? friendly.title;
      } finally {
        creating = false;
      }
      return;
    }

    if (!importFile && !importUrl.trim()) {
      createError = 'Choose an OpenAPI file or enter a URL.';
      return;
    }
    if (importFile && importUrl.trim()) {
      createError = 'Choose a file or a URL, not both.';
      return;
    }

    creating = true;
    try {
      const result = await importMcpOpenApi(client, {
        ...(importName.trim() ? { displayName: importName.trim() } : {}),
        ...(importFile
          ? { specText: await readFileText(importFile) }
          : { specUrl: importUrl.trim() }),
      });
      createOpen = false;
      toast.success(
        `Imported ${result.tools.length} tool(s) as drafts. Publish them before agents can discover them.`,
      );
      await goto(detailHref(result.server.id));
    } catch (error) {
      const friendly = mcpFriendlyOperationError(error);
      createError = friendly.description ?? friendly.title;
    } finally {
      creating = false;
    }
  }
</script>

<svelte:head>
  <title>MCP gateway · Provon</title>
</svelte:head>

<header class="w-full shrink-0">
  <h1 class="sr-only">MCP gateway</h1>
  <div class="flex min-h-10 flex-wrap items-center justify-between gap-3">
    <div class="flex min-w-0 flex-wrap items-center gap-2">
      {#if exposure.total > 0}
        <span
          class="inline-flex items-center gap-1.5 text-label text-muted-foreground"
          aria-label={`${exposure.published} of ${exposure.total} tools published`}
        >
          <Wrench class="size-3.5 shrink-0" aria-hidden="true" />
          <span class="tabular-nums">{exposure.published}/{exposure.total} tools published</span>
        </span>
      {:else}
        <span class="text-label text-muted-foreground">No tools yet</span>
      {/if}
      {#if attentionCount > 0}
        <Button
          variant={attentionOnly ? 'secondary' : 'outline'}
          class="h-8 gap-1.5 rounded-full px-3 text-label font-medium shadow-none"
          aria-pressed={attentionOnly}
          onclick={toggleAttention}
        >
          <span class="size-1.5 rounded-full bg-warning" aria-hidden="true"></span>
          {attentionCount} {attentionCount === 1 ? 'needs' : 'need'} attention
        </Button>
      {/if}
      {#if gatewayStatusSubmitting}
        <LoaderCircle class="size-3.5 shrink-0 animate-spin text-muted-foreground" aria-label="Saving MCP gateway" />
      {/if}
    </div>

    <div class="flex flex-wrap items-center gap-2">
      <label class="flex items-center gap-2 text-label text-muted-foreground">
        <span class="max-sm:hidden">MCP gateway</span>
        <Switch
          checked={!gatewayPaused}
          disabled={gatewayStatusSubmitting || !canManage}
          size="sm"
          aria-label="MCP gateway"
          onCheckedChange={(checked) => void handleGatewayStatus(checked)}
        />
      </label>
      <McpUsageGuide
        projectSlug={data.projectSlug}
        mcpLabel={connectTargets[0]?.label ?? 'an MCP target'}
        mcpConfigName={connectTargets[0]?.id ?? ''}
        targets={connectTargets}
        ready={connectTargets.length > 0}
        disabled={connectTargets.length === 0}
        disabledTitle="Publish a tool before connecting an agent."
        gatewayPaused={gatewayPaused}
        buttonVariant="outline"
      />
      {#if canManage}
        <PrimaryAction class="shrink-0" onclick={openCreateServer}>
          <Plus class="size-3.5" />
          Add server
        </PrimaryAction>
      {/if}
    </div>
  </div>
</header>

<McpServersList
  servers={visibleServers}
  totalServers={data.servers.length}
  tools={data.tools}
  policies={data.policies.items}
  policiesAvailable={policiesAvailable}
  gatewayPaused={gatewayPaused}
  attentionOnly={attentionOnly}
  canManage={canManage}
  onAction={handleServerAction}
  onOpenBuiltIn={openBuiltIn}
  onOpenServer={openServer}
  onClearAttention={clearAttention}
/>

<Dialog.Root bind:open={createOpen}>
  <Dialog.Content class="sm:max-w-lg">
    <form method="POST" onsubmit={handleCreateServer}>
      <Dialog.Header>
        <Dialog.Title class="text-title-lg font-medium">Add server</Dialog.Title>
        <Dialog.Description>
          Connect a remote MCP server or import an OpenAPI document.
        </Dialog.Description>
      </Dialog.Header>
      <div class="my-4 space-y-4">
        <Segmented
          bind:value={createSource}
          options={createSourceOptions}
          ariaLabel="Server source"
          onValueChange={() => (createError = null)}
        />

        {#if createSource === 'mcp'}
          <div class="space-y-1.5">
            <Label for="server-name" class="text-caption font-medium text-muted-foreground">
              Display name
            </Label>
            <Input
              id="server-name"
              bind:value={createName}
              placeholder="Production MCP"
              autocomplete="off"
              class="h-8 rounded-md shadow-none"
            />
          </div>
          <div class="space-y-1.5">
            <Label for="server-url" class="text-caption font-medium text-muted-foreground">
              Server URL
            </Label>
            <Input
              id="server-url"
              bind:value={createBaseUrl}
              placeholder="https://upstream.example/mcp"
              autocomplete="off"
              class="h-8 rounded-md shadow-none"
            />
          </div>
        {:else}
          <div class="space-y-1.5">
            <Label for="openapi-name" class="text-caption font-medium text-muted-foreground">
              Display name <span class="font-normal">(optional)</span>
            </Label>
            <Input
              id="openapi-name"
              bind:value={importName}
              placeholder="Defaults to the API title in the spec"
              autocomplete="off"
              class="h-8 rounded-md shadow-none"
            />
          </div>

          {#if importFile}
            <div class="flex items-center gap-2 rounded-md border bg-muted/20 px-3 py-2">
              <FileCode2 class="size-4 shrink-0 text-muted-foreground" />
              <div class="min-w-0 flex-1">
                <p class="truncate text-label font-medium">{importFile.name}</p>
                <p class="text-caption text-muted-foreground">{formatBytes(importFile.size)}</p>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                class="shrink-0 text-muted-foreground hover:text-foreground"
                aria-label="Remove file"
                onclick={clearFile}
              >
                <X class="size-3.5" />
              </Button>
            </div>
          {:else}
            <label
              class="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border border-dashed px-4 py-9 text-center transition-colors {dragActive
                ? 'border-primary bg-primary/5'
                : 'border-border hover:bg-muted/40'}"
              ondragover={handleDragOver}
              ondragleave={handleDragLeave}
              ondrop={handleDrop}
            >
              <input
                bind:this={fileInputRef}
                type="file"
                accept={IMPORT_FILE_ACCEPT}
                class="sr-only"
                onchange={handleFileInput}
              />
              <UploadCloud class="size-5 text-muted-foreground" />
              <span class="text-label font-medium">
                Drop your OpenAPI file here, or <span class="text-primary">browse</span>
              </span>
              <span class="text-caption text-muted-foreground">JSON or YAML, up to 10 MB</span>
            </label>
          {/if}

          <div class="space-y-1.5">
            <Label for="openapi-url" class="text-caption font-medium text-muted-foreground">
              Or import from a URL
            </Label>
            <Input
              id="openapi-url"
              bind:value={importUrl}
              type="url"
              disabled={importFile !== null}
              placeholder="https://api.example.com/openapi.yaml"
              autocomplete="off"
              class="h-8 rounded-md shadow-none"
            />
            <p class="text-caption text-muted-foreground">
              A direct link to a public JSON or YAML file — not a Swagger UI page.
            </p>
          </div>
        {/if}

        {#if createError}
          <p class="text-label text-destructive">{createError}</p>
        {/if}
      </div>
      <Dialog.Footer>
        <Button
          type="button"
          variant="ghost"
          class="text-label"
          onclick={() => (createOpen = false)}
        >
          Cancel
        </Button>
        <Button
          type="submit"
          disabled={creating || !importReady}
          class="text-label font-medium"
        >
          {creating ? 'Adding…' : 'Add server'}
        </Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>

<AlertDialog.Root
  open={deletingServer !== null}
  onOpenChange={(open) => {
    if (!open) {
      deletingServer = null;
      deleteError = null;
    }
  }}
>
  <AlertDialog.Content>
    {#if deletingServer}
      <AlertDialog.Header>
        <AlertDialog.Title>Remove {mcpServerDisplayName(deletingServer)}?</AlertDialog.Title>
        <AlertDialog.Description>
          Its credentials and tool catalog are removed. Existing access rules are not changed.
        </AlertDialog.Description>
      </AlertDialog.Header>
      {#if deleteError}
        <p class="mb-2 text-label text-destructive">{deleteError}</p>
      {/if}
      <AlertDialog.Footer>
        <AlertDialog.Cancel class="text-label font-medium">
          Keep server
        </AlertDialog.Cancel>
        <Button
          variant="destructive"
          disabled={deleting}
          class="text-label font-medium"
          onclick={handleDeleteServer}
        >
          {deleting ? 'Removing…' : 'Remove server'}
        </Button>
      </AlertDialog.Footer>
    {/if}
  </AlertDialog.Content>
</AlertDialog.Root>
