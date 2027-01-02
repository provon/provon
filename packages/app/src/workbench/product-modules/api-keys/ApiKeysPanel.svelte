<script lang="ts">
  import * as AlertDialog from '$lib/components/ui/alert-dialog';
  import { Button } from '$lib/components/ui/button';
  import * as Dialog from '$lib/components/ui/dialog';
  import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
  import { Input } from '$lib/components/ui/input';
  import { Label } from '$lib/components/ui/label';
  import * as Select from '$lib/components/ui/select';
  import Check from '@lucide/svelte/icons/check';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import Copy from '@lucide/svelte/icons/copy';
  import Download from '@lucide/svelte/icons/download';
  import { toast } from 'svelte-sonner';
  import ApiKeysConsole from './ApiKeysConsole.svelte';
  import type { ProjectApiKeyView as ProjectApiKey } from '@provon/api/workbench/api-types';
  import {
    absoluteTime,
    compatibleLimitModes,
    customWindowUnitOptions,
    customWindowUnitSeconds,
    defaultLimitValueForMetric,
    defaultModeForMetric,
    defaultWindowPolicyFor,
    formatLimitValue,
    limitDisplayName,
    limitMetricOptions,
    limitModeOptions,
    limitWindowOptions,
    relativeTime,
    splitCustomWindow,
    windowPolicyLabel,
    type ApiKeyLimitPolicyView,
    type CustomWindowUnit,
    type LimitMetric,
    type LimitMode,
    type LimitScopeType,
    type LimitWindowPolicy,
  } from './limit-format';
  import { apiClient } from '$lib/api/browser-client';
  import { createProjectApiKey, createProjectApiKeyUsagePolicy, deleteProjectApiKeyUsagePolicy, revokeProjectApiKey, renameProjectApiKey } from '$lib/api/project-api-keys';
  import type { ApiKeysPanelData } from './api-keys-panel-data';

  type ApiKeyFormAction =
    | 'createApiKey'
    | 'renameApiKey'
    | 'revokeApiKey'
    | 'createLimit'
    | 'updateLimit'
    | 'deleteLimit';
  let {
    data,
    onReload,
  }: {
    data: ApiKeysPanelData;
    onReload: () => Promise<void>;
  } = $props();

  let copiedValue = $state<string | null>(null);
  let submittingAction = $state<ApiKeyFormAction | null>(null);
  let secretCopied = $state(false);
  let confirmingClose = $state(false);
  let secretDismissed = $state(false);
  let lastSecretKey = $state<string | null>(null);
  let lastCreatedKeyId = $state<string | null>(null);
  let secretFieldEl = $state<HTMLElement | null>(null);

  let createDialogOpen = $state(false);
  let createName = $state('');
  let createScope = $state<'org' | 'project'>('org');
  let createProjectId = $state('');
  let createError = $state<string | null>(null);

  let editDialogOpen = $state(false);
  let editKeyId = $state<string | null>(null);
  let editName = $state('');
  let editError = $state<string | null>(null);

  let revokeDialogKeyId = $state<string | null>(null);
  let revokeConfirmText = $state('');
  let revokeError = $state<string | null>(null);

  let deleteLimitKeyId = $state<string | null>(null);
  let deleteLimitPolicyId = $state<string | null>(null);
  let deleteLimitError = $state<string | null>(null);
  let createLimitDialogOpen = $state(false);
  let createLimitKeyId = $state<string | null>(null);
  let createLimitScopeType = $state<LimitScopeType>('api_key');
  let createLimitModel = $state('');
  let createLimitMetric = $state<LimitMetric>('cost_usd');
  let createLimitMode = $state<LimitMode>('budget');
  let createLimitValue = $state(String(defaultLimitValueForMetric('cost_usd')));
  let createLimitWindowPolicy = $state<LimitWindowPolicy>('month');
  const initialCreateCustomWindow = splitCustomWindow(259200);
  let createCustomWindowValue = $state(String(initialCreateCustomWindow.value));
  let createCustomWindowUnit = $state<CustomWindowUnit>(initialCreateCustomWindow.unit);
  let createLimitError = $state<string | null>(null);

  const canManageApiKeys = $derived(data.role === 'OWNER' || data.role === 'ADMIN');
  const sortedApiKeys = $derived(
    [...data.apiKeys].sort((left, right) => right.createdAt - left.createdAt),
  );
  const createdSecretHeader = $derived(
    lastSecretKey ? `Authorization: Bearer ${lastSecretKey}` : '',
  );
  const createdSecretEnv = $derived(
    lastSecretKey ? `export PROVON_API_KEY="${lastSecretKey}"` : '',
  );
  const createdSecretDotEnv = $derived(
    lastSecretKey ? `PROVON_API_KEY=${formatDotEnvValue(lastSecretKey)}` : '',
  );
  const revokeTarget = $derived(
    revokeDialogKeyId
      ? sortedApiKeys.find((apiKey: ProjectApiKey) => apiKey.id === revokeDialogKeyId) ?? null
      : null,
  );
  const showSecret = $derived(
    !secretDismissed && !!lastSecretKey && createDialogOpen,
  );
  const editTarget = $derived(
    editKeyId
      ? sortedApiKeys.find((apiKey: ProjectApiKey) => apiKey.id === editKeyId) ?? null
      : null,
  );
  const revokeConfirmName = $derived(revokeTarget ? displayName(revokeTarget) : '');
  const revokeConfirmMatches = $derived(
    revokeTarget !== null && normalizeConfirmText(revokeConfirmText) === normalizeConfirmText(revokeConfirmName),
  );
  const deleteLimitTarget = $derived(
    deleteLimitKeyId && deleteLimitPolicyId
      ? sortedApiKeys
          .find((apiKey: ProjectApiKey) => apiKey.id === deleteLimitKeyId)
          ?.usagePolicies.find((entry: ApiKeyLimitPolicyView) => entry.policy.id === deleteLimitPolicyId) ?? null
      : null,
  );
  const createLimitTarget = $derived(
    createLimitKeyId
      ? sortedApiKeys.find((apiKey: ProjectApiKey) => apiKey.id === createLimitKeyId) ?? null
      : null,
  );
  const createLimitCompatibleModes = $derived(compatibleLimitModes(createLimitMetric));
  const createCustomWindowSeconds = $derived(
    Math.max(1, Math.round(Number(createCustomWindowValue) || 0)) *
      customWindowUnitSeconds(createCustomWindowUnit),
  );

  $effect(() => {
    if (createDialogOpen && secretFieldEl && typeof window !== 'undefined') {
      const range = document.createRange();
      range.selectNodeContents(secretFieldEl);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
  });

  $effect(() => {
    if (createLimitCompatibleModes.includes(createLimitMode)) return;
    createLimitMode = defaultModeForMetric(createLimitMetric);
  });

  async function copyValue(id: string, value: string, label = 'Value'): Promise<void> {
    if (!value) return;
    if (typeof navigator === 'undefined' || !navigator.clipboard) {
      toast.error('Clipboard access is unavailable. Select the text and copy it manually.');
      return;
    }
    try {
      await navigator.clipboard.writeText(value);
      copiedValue = id;
      toast.success(`${label} copied to clipboard.`);
      if (id.startsWith('created-')) secretCopied = true;
      setTimeout(() => {
        if (copiedValue === id) copiedValue = null;
      }, 1500);
    } catch {
      toast.error('Clipboard permission was denied. Select the text and copy it manually.');
    }
  }

  function formatDotEnvValue(value: string): string {
    return `"${value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/"/g, '\\"')}"`;
  }

  function downloadCreatedEnvFile(): void {
    if (!createdSecretDotEnv || typeof document === 'undefined') return;
    const blob = new Blob([`${createdSecretDotEnv}\n`], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${data.organizationName.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'provon'}-api-key.env`;
    anchor.click();
    URL.revokeObjectURL(url);
    secretCopied = true;
    toast.success('.env file downloaded.');
  }

  function displayName(apiKey: ProjectApiKey): string {
    return apiKey.name?.trim() || 'Untitled key';
  }

  async function handleBulkRevokeApiKeys(apiKeys: ProjectApiKey[]): Promise<void> {
    if (!canManageApiKeys || apiKeys.length === 0) return;
    const failures: string[] = [];
    for (const apiKey of apiKeys) {
      try {
        await revokeProjectApiKey(apiClient.withOrganization(data.organizationId), apiKey.id);
      } catch {
        failures.push(displayName(apiKey));
      }
    }
    if (failures.length > 0) {
      toast.error(`Could not revoke ${failures.length} selected ${failures.length === 1 ? 'key' : 'keys'}.`);
    } else {
      toast.success(`${apiKeys.length} API ${apiKeys.length === 1 ? 'key' : 'keys'} revoked`);
    }
    await onReload();
  }

  function openCreateDialog(): void {
    createName = '';
    createScope = 'org';
    createProjectId = data.projects[0]?.id ?? '';
    createError = null;
    createDialogOpen = true;
  }

  function normalizeConfirmText(value: string): string {
    return value.trim().toLocaleLowerCase();
  }

  function closeCreateDialog(): void {
    createDialogOpen = false;
    confirmingClose = false;
    secretDismissed = true;
    createName = '';
    createScope = 'org';
    createProjectId = '';
    createError = null;
  }

  async function copySecretAndClose(): Promise<void> {
    await copyValue('created-secret', lastSecretKey ?? '', 'Secret key');
    closeCreateDialog();
  }

  async function handleCreateApiKey(event: Event): Promise<void> {
    event.preventDefault();
    if (!canManageApiKeys) return;
    createError = null;
    if (createScope === 'project' && !createProjectId) {
      createError = 'Choose a project to restrict this key to.';
      createDialogOpen = true;
      return;
    }
    submittingAction = 'createApiKey';
    try {
      const apiKey = await createProjectApiKey(apiClient.withOrganization(data.organizationId), {
        name: createName.trim() || null,
        scope: createScope,
        ...(createScope === 'project' ? { projectId: createProjectId } : {}),
      });
      secretCopied = false;
      confirmingClose = false;
      secretDismissed = false;
      copiedValue = null;
      lastSecretKey = apiKey.secretKey;
      lastCreatedKeyId = apiKey.id;
      createDialogOpen = true;
      await onReload();
    } catch (error) {
      createError = error instanceof Error ? error.message : 'Could not create API key';
      createDialogOpen = true;
    } finally {
      submittingAction = null;
    }
  }

  async function handleRenameApiKey(event: Event): Promise<void> {
    event.preventDefault();
    if (!editTarget || !canManageApiKeys) return;
    editError = null;
    submittingAction = 'renameApiKey';
    try {
      await renameProjectApiKey(apiClient.withOrganization(data.organizationId), editTarget.id, {
        name: editName.trim() || null,
      });
      editDialogOpen = false;
      editKeyId = null;
      editName = '';
      toast.success('API key renamed');
      await onReload();
    } catch (error) {
      editError = error instanceof Error ? error.message : 'Could not update API key';
    } finally {
      submittingAction = null;
    }
  }

  async function handleRevokeApiKey(event: Event): Promise<void> {
    event.preventDefault();
    if (!revokeTarget || !canManageApiKeys) return;
    revokeError = null;
    submittingAction = 'revokeApiKey';
    try {
      await revokeProjectApiKey(apiClient.withOrganization(data.organizationId), revokeTarget.id);
      revokeDialogKeyId = null;
      revokeConfirmText = '';
      toast.success('API key revoked');
      await onReload();
    } catch (error) {
      revokeError = error instanceof Error ? error.message : 'Could not revoke API key';
    } finally {
      submittingAction = null;
    }
  }

  async function handleCreateLimit(event: Event): Promise<void> {
    event.preventDefault();
    if (!createLimitTarget || !canManageApiKeys) return;
    createLimitError = null;
    submittingAction = 'createLimit';
    try {
      const model = createLimitScopeType === 'model_per_api_key' ? createLimitModel.trim() : undefined;
      await createProjectApiKeyUsagePolicy(apiClient.withOrganization(data.organizationId), createLimitTarget.id, {
        enabled: true,
        ...(model ? { model } : {}),
        metric: createLimitMetric,
        mode: createLimitMode,
        limitValue: Number(createLimitValue),
        windowPolicy: createLimitWindowPolicy,
        customWindowSeconds:
          createLimitWindowPolicy === 'custom' ? createCustomWindowSeconds : null,
      });
      createLimitDialogOpen = false;
      createLimitKeyId = null;
      createLimitModel = '';
      toast.success('Limit created');
      await onReload();
    } catch (error) {
      createLimitError = error instanceof Error ? error.message : 'Could not create limit';
    } finally {
      submittingAction = null;
    }
  }

  async function handleDeleteLimit(event: Event): Promise<void> {
    event.preventDefault();
    if (!deleteLimitTarget || !deleteLimitKeyId || !deleteLimitPolicyId || !canManageApiKeys) return;
    deleteLimitError = null;
    submittingAction = 'deleteLimit';
    try {
      await deleteProjectApiKeyUsagePolicy(apiClient.withOrganization(data.organizationId), deleteLimitKeyId, deleteLimitPolicyId);
      deleteLimitKeyId = null;
      deleteLimitPolicyId = null;
      toast.success('Limit deleted');
      await onReload();
    } catch (error) {
      deleteLimitError = error instanceof Error ? error.message : 'Could not delete limit';
    } finally {
      submittingAction = null;
    }
  }

  function handleCreateOpenChange(next: boolean): void {
    if (next) {
      createDialogOpen = true;
      return;
    }
    // Showing an unsaved secret: ask once before discarding it.
    if (showSecret && !secretCopied && !confirmingClose) {
      confirmingClose = true;
      createDialogOpen = true;
      return;
    }
    closeCreateDialog();
  }

  function handleRevokeOpenChange(next: boolean): void {
    if (!next) {
      revokeDialogKeyId = null;
      revokeConfirmText = '';
      revokeError = null;
    }
  }

  function openRevokeDialog(keyId: string): void {
    revokeDialogKeyId = keyId;
    revokeConfirmText = '';
    revokeError = null;
  }

  function handleEditOpenChange(next: boolean): void {
    editDialogOpen = next;
    if (!next) {
      editKeyId = null;
      editName = '';
      editError = null;
    }
  }

  function openEditDialog(apiKey: ProjectApiKey): void {
    editKeyId = apiKey.id;
    editName = apiKey.name?.trim() ?? '';
    editError = null;
    editDialogOpen = true;
  }

  function openDeleteLimitDialog(apiKey: ProjectApiKey, entry: ApiKeyLimitPolicyView): void {
    deleteLimitKeyId = apiKey.id;
    deleteLimitPolicyId = entry.policy.id;
    deleteLimitError = null;
  }

  function handleDeleteLimitOpenChange(next: boolean): void {
    if (!next) {
      deleteLimitKeyId = null;
      deleteLimitPolicyId = null;
      deleteLimitError = null;
    }
  }

  function openCreateLimitDialog(apiKey: ProjectApiKey): void {
    if (!canManageApiKeys) return;
    createLimitKeyId = apiKey.id;
    createLimitScopeType = 'api_key';
    createLimitModel = '';
    createLimitError = null;
    setCreateLimitMetric('cost_usd');
    createLimitDialogOpen = true;
  }

  function handleCreateLimitOpenChange(next: boolean): void {
    createLimitDialogOpen = next;
    if (!next) {
      createLimitKeyId = null;
      createLimitModel = '';
      createLimitError = null;
    }
  }

  function setCreateLimitMetric(metric: LimitMetric): void {
    createLimitMetric = metric;
    const mode = defaultModeForMetric(metric);
    createLimitMode = mode;
    createLimitValue = String(defaultLimitValueForMetric(metric));
    createLimitWindowPolicy = defaultWindowPolicyFor(metric, mode);
  }

  function setCreateLimitMode(mode: LimitMode): void {
    createLimitMode = mode;
    createLimitWindowPolicy = defaultWindowPolicyFor(createLimitMetric, mode);
  }

</script>

<div class="flex min-h-0 flex-1 flex-col gap-4">
  {#if !canManageApiKeys}
    <div class="shrink-0 rounded-lg border bg-card px-4 py-3">
      <div class="text-body font-medium">Read-only access</div>
      <p class="mt-0.5 text-label text-muted-foreground">
        Only organization Owners and Admins can create, rename, limit, or revoke API keys.
      </p>
    </div>
  {/if}

  <ApiKeysConsole
    organizationId={data.organizationId}
    apiKeys={data.apiKeys}
    canManage={canManageApiKeys}
    newKeyId={lastCreatedKeyId}
    onCreate={openCreateDialog}
    onEdit={openEditDialog}
    onRevoke={(apiKey) => openRevokeDialog(apiKey.id)}
    onBulkRevoke={handleBulkRevokeApiKeys}
    onAddLimit={openCreateLimitDialog}
    onDeleteLimit={openDeleteLimitDialog}
    {onReload}
  />
</div>

<Dialog.Root bind:open={createDialogOpen} onOpenChange={handleCreateOpenChange}>
  <Dialog.Content class="z-(--z-popover) rounded-md border-border sm:max-w-lg" showCloseButton={!confirmingClose}>
    {#if showSecret}
      <Dialog.Header>
        <Dialog.Title>API key created</Dialog.Title>
        <Dialog.Description>Copy it now — you won't see it again.</Dialog.Description>
      </Dialog.Header>
      <div class="min-w-0 space-y-2.5">
        <button
          type="button"
          onclick={() => copyValue('created-secret', lastSecretKey ?? '', 'Secret key')}
          class="group/secret flex w-full items-center gap-3 rounded-md border border-border bg-muted/30 p-3 text-left transition hover:bg-muted/50"
        >
          <code bind:this={secretFieldEl} class="min-w-0 flex-1 overflow-x-auto whitespace-nowrap font-mono text-label text-foreground">{lastSecretKey}</code>
          <span class="flex w-16 shrink-0 items-center justify-end gap-1.5 text-label font-medium text-muted-foreground group-hover/secret:text-foreground">
            {#if copiedValue === 'created-secret'}
              <Check class="size-3.5 text-primary" />
              Copied
            {:else}
              <Copy class="size-3.5" />
              Copy
            {/if}
          </span>
        </button>
        <div class="flex justify-end">
          <DropdownMenu.Root>
            <DropdownMenu.Trigger>
              {#snippet child({ props })}
                <Button
                  variant="ghost"
                  size="sm"
                  class="h-7 gap-1.5 rounded-md text-label font-medium text-muted-foreground shadow-none hover:bg-sidebar-accent hover:text-foreground"
                  {...props}
                >
                  Other formats
                  <ChevronDown class="size-3.5 opacity-50" />
                </Button>
              {/snippet}
            </DropdownMenu.Trigger>
            <DropdownMenu.Content align="end" class="z-(--z-popover) w-48 rounded-md border-border">
              <DropdownMenu.Item
                class="cursor-pointer gap-2 rounded-md px-2.5 py-1.5 text-label"
                onclick={() => copyValue('created-env', createdSecretEnv, 'Environment variable')}
              >
                <Copy class="size-3.5" />
                Copy as env var
              </DropdownMenu.Item>
              <DropdownMenu.Item
                class="cursor-pointer gap-2 rounded-md px-2.5 py-1.5 text-label"
                onclick={() => copyValue('created-header', createdSecretHeader, 'Authorization header')}
              >
                <Copy class="size-3.5" />
                Copy as header
              </DropdownMenu.Item>
              <DropdownMenu.Item
                class="cursor-pointer gap-2 rounded-md px-2.5 py-1.5 text-label"
                onclick={downloadCreatedEnvFile}
              >
                <Download class="size-3.5" />
                Download .env
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Root>
        </div>
      </div>
      <Dialog.Footer>
        {#if confirmingClose}
          <div class="flex w-full items-center justify-between gap-3">
            <span class="text-label text-muted-foreground">Close without copying?</span>
            <div class="flex items-center gap-2">
              <Button
                variant="outline"
                class="h-8 rounded-md text-label font-medium shadow-none hover:bg-sidebar-accent"
                onclick={copySecretAndClose}
              >
                Copy &amp; close
              </Button>
              <Button variant="destructive" class="h-8 rounded-md text-label font-medium shadow-none" onclick={closeCreateDialog}>
                Close
              </Button>
            </div>
          </div>
        {:else}
          <Button
            class="h-8 px-4 text-label font-medium"
            onclick={closeCreateDialog}
          >
            Done
          </Button>
        {/if}
      </Dialog.Footer>
    {:else}
      <form
        method="POST"
        onsubmit={handleCreateApiKey}
      >
        <Dialog.Header>
          <Dialog.Title>Create API key</Dialog.Title>
        </Dialog.Header>
        <div class="my-4 space-y-2">
          <Label for="create-name" class="text-caption font-medium text-muted-foreground">Key name</Label>
          <Input
            id="create-name"
            name="name"
            placeholder="Production guard"
            bind:value={createName}
            disabled={submittingAction === 'createApiKey'}
            autocomplete="off"
            class="h-8 rounded-md text-body shadow-none"
          />
          <Label for="create-scope" class="text-caption font-medium text-muted-foreground">Scope</Label>
          <Select.Root
            type="single"
            value={createScope}
            onValueChange={(value) => {
              if (value === 'org' || value === 'project') createScope = value;
            }}
            disabled={submittingAction === 'createApiKey'}
          >
            <Select.Trigger id="create-scope" class="h-8 justify-between rounded-md text-body shadow-none">
              {createScope === 'org' ? 'Organization — every project' : 'Project — one project only'}
            </Select.Trigger>
            <Select.Content class="rounded-md border-border">
              <Select.Item value="org" class="text-label">Organization — every project</Select.Item>
              <Select.Item value="project" class="text-label">Project — one project only</Select.Item>
            </Select.Content>
          </Select.Root>
          {#if createScope === 'project'}
            <Label for="create-project" class="text-caption font-medium text-muted-foreground">Project</Label>
            <Select.Root
              type="single"
              value={createProjectId}
              onValueChange={(value) => {
                if (typeof value === 'string') createProjectId = value;
              }}
              disabled={submittingAction === 'createApiKey'}
            >
              <Select.Trigger id="create-project" class="h-8 justify-between rounded-md text-body shadow-none">
                {data.projects.find((project) => project.id === createProjectId)?.name ?? 'Choose a project'}
              </Select.Trigger>
              <Select.Content class="rounded-md border-border">
                {#each data.projects as project (project.id)}
                  <Select.Item value={project.id} class="text-label">{project.name}</Select.Item>
                {/each}
              </Select.Content>
            </Select.Root>
          {/if}
          {#if createError}
            <p class="text-label text-destructive">{createError}</p>
          {/if}
        </div>
        <Dialog.Footer>
          <Button
            type="button"
            variant="outline"
            class="h-8 rounded-md text-label font-medium shadow-none hover:bg-sidebar-accent"
            disabled={submittingAction === 'createApiKey'}
            onclick={closeCreateDialog}
          >
            Cancel
          </Button>
          <Button type="submit" class="h-8 px-4 text-label font-medium" disabled={submittingAction === 'createApiKey'}>
            {submittingAction === 'createApiKey' ? 'Creating...' : 'Create'}
          </Button>
        </Dialog.Footer>
      </form>
    {/if}
  </Dialog.Content>
</Dialog.Root>

<Dialog.Root bind:open={createLimitDialogOpen} onOpenChange={handleCreateLimitOpenChange}>
  <Dialog.Content class="z-(--z-popover) rounded-md border-border sm:max-w-lg">
    {#if createLimitTarget}
      <form
        method="POST"
        onsubmit={handleCreateLimit}
      >
        <Dialog.Header>
          <Dialog.Title>Add limit</Dialog.Title>
          <Dialog.Description>
            This limit applies only to {displayName(createLimitTarget)}.
          </Dialog.Description>
        </Dialog.Header>
        <div class="my-4 grid gap-3">
          <div class="grid gap-1.5">
            <Label class="text-caption font-medium text-muted-foreground">Metric</Label>
            <Select.Root
              type="single"
              value={createLimitMetric}
              onValueChange={(value) => {
                if (!value) return;
                setCreateLimitMetric(value as LimitMetric);
              }}
            >
              <Select.Trigger class="h-8 justify-between rounded-md text-body shadow-none">
                {limitMetricOptions.find((option) => option.value === createLimitMetric)?.label ?? createLimitMetric}
              </Select.Trigger>
              <Select.Content class="rounded-md border-border">
                {#each limitMetricOptions as option (option.value)}
                  <Select.Item value={option.value} class="text-label">{option.label}</Select.Item>
                {/each}
              </Select.Content>
            </Select.Root>
            <p class="text-caption text-muted-foreground">
              {limitMetricOptions.find((option) => option.value === createLimitMetric)?.description}
            </p>
          </div>

          <div class="grid gap-1.5">
            <Label class="text-caption font-medium text-muted-foreground">Type</Label>
            <Select.Root
              type="single"
              value={createLimitMode}
              onValueChange={(value) => {
                if (!value) return;
                setCreateLimitMode(value as LimitMode);
              }}
            >
              <Select.Trigger class="h-8 justify-between rounded-md text-body shadow-none">
                {limitModeOptions.find((option) => option.value === createLimitMode)?.label ?? createLimitMode}
              </Select.Trigger>
              <Select.Content class="rounded-md border-border">
                {#each limitModeOptions.filter((option) => createLimitCompatibleModes.includes(option.value)) as option (option.value)}
                  <Select.Item value={option.value} class="text-label">{option.label}</Select.Item>
                {/each}
              </Select.Content>
            </Select.Root>
          </div>

          <div class="grid gap-3 sm:grid-cols-2">
            <div class="grid gap-1.5">
              <Label for="create-limit-value" class="text-caption font-medium text-muted-foreground">Limit</Label>
              <Input
                id="create-limit-value"
                name="limitValue"
                type="number"
                min={createLimitMetric === 'cost_usd' ? '0.000001' : '1'}
                step={createLimitMetric === 'cost_usd' ? '0.000001' : '1'}
                bind:value={createLimitValue}
                class="h-8 rounded-md text-body shadow-none"
              />
            </div>
            <div class="grid gap-1.5">
              <Label class="text-caption font-medium text-muted-foreground">Period</Label>
              <Select.Root
                type="single"
                value={createLimitWindowPolicy}
                onValueChange={(value) => {
                  if (!value) return;
                  createLimitWindowPolicy = value as LimitWindowPolicy;
                }}
              >
                <Select.Trigger class="h-8 justify-between rounded-md text-body shadow-none">
                  {windowPolicyLabel(createLimitWindowPolicy)}
                </Select.Trigger>
                <Select.Content class="rounded-md border-border">
                  {#each limitWindowOptions as option (option.value)}
                    <Select.Item value={option.value} class="text-label">{option.label}</Select.Item>
                  {/each}
                </Select.Content>
              </Select.Root>
            </div>
          </div>

          {#if createLimitWindowPolicy === 'custom'}
            <div class="grid gap-1.5">
              <Label class="text-caption font-medium text-muted-foreground">Custom period</Label>
              <div class="flex items-center gap-2">
                <Input
                  type="number"
                  min="1"
                  step="1"
                  bind:value={createCustomWindowValue}
                  class="h-8 w-24 rounded-md text-body shadow-none"
                />
                <Select.Root
                  type="single"
                  value={createCustomWindowUnit}
                  onValueChange={(value) => {
                    if (!value) return;
                    createCustomWindowUnit = value as CustomWindowUnit;
                  }}
                >
                  <Select.Trigger class="h-8 w-32 justify-between rounded-md text-body shadow-none">
                    {customWindowUnitOptions.find((option) => option.value === createCustomWindowUnit)?.label ??
                      createCustomWindowUnit}
                  </Select.Trigger>
                  <Select.Content class="rounded-md border-border">
                    {#each customWindowUnitOptions as option (option.value)}
                      <Select.Item value={option.value} class="text-label">{option.label}</Select.Item>
                    {/each}
                  </Select.Content>
                </Select.Root>
              </div>
            </div>
          {/if}

          <div class="grid gap-1.5">
            <Label class="text-caption font-medium text-muted-foreground">Scope</Label>
            <Select.Root
              type="single"
              value={createLimitScopeType}
              onValueChange={(value) => {
                if (!value) return;
                createLimitScopeType = value as LimitScopeType;
              }}
            >
              <Select.Trigger class="h-8 justify-between rounded-md text-body shadow-none">
                {createLimitScopeType === 'model_per_api_key' ? 'Specific model' : 'All requests on this key'}
              </Select.Trigger>
              <Select.Content class="rounded-md border-border">
                <Select.Item value="api_key" class="text-label">All requests on this key</Select.Item>
                <Select.Item value="model_per_api_key" class="text-label">Specific model</Select.Item>
              </Select.Content>
            </Select.Root>
          </div>

          {#if createLimitScopeType === 'model_per_api_key'}
            <div class="grid gap-1.5">
              <Label for="create-limit-model" class="text-caption font-medium text-muted-foreground">Model ID</Label>
              <Input
                id="create-limit-model"
                name="model"
                bind:value={createLimitModel}
                placeholder="gpt-4o-mini"
                autocomplete="off"
                class="h-8 rounded-md text-body shadow-none"
              />
            </div>
          {/if}

          {#if createLimitError}
            <p class="text-label text-destructive">{createLimitError}</p>
          {/if}
        </div>
        <Dialog.Footer>
          <Button
            type="button"
            variant="outline"
            class="h-8 rounded-md text-label font-medium shadow-none hover:bg-sidebar-accent"
            disabled={submittingAction === 'createLimit'}
            onclick={() => handleCreateLimitOpenChange(false)}
          >
            Cancel
          </Button>
          <Button type="submit" class="h-8 px-4 text-label font-medium" disabled={submittingAction === 'createLimit'}>
            {submittingAction === 'createLimit' ? 'Adding...' : 'Add limit'}
          </Button>
        </Dialog.Footer>
      </form>
    {/if}
  </Dialog.Content>
</Dialog.Root>

<Dialog.Root bind:open={editDialogOpen} onOpenChange={handleEditOpenChange}>
  <Dialog.Content class="z-(--z-popover) rounded-md border-border sm:max-w-md">
    {#if editTarget}
      <form
        method="POST"
        onsubmit={handleRenameApiKey}
      >
        <Dialog.Header>
          <Dialog.Title>Rename API key</Dialog.Title>
          <Dialog.Description>
            Rename this key so teammates can identify the workload without inspecting credentials.
          </Dialog.Description>
        </Dialog.Header>
        <div class="my-4 space-y-3">
          <div class="rounded-lg border border-border bg-muted/40 p-4 text-label text-muted-foreground">
            <div>Secret Key: <code>{editTarget.maskedSecretKey}</code></div>
          </div>
          <div class="space-y-2">
            <Label for="edit-name" class="text-caption font-medium text-muted-foreground">Name</Label>
            <Input
              id="edit-name"
              name="name"
              bind:value={editName}
              placeholder="Production guard"
              disabled={submittingAction === 'renameApiKey'}
              autocomplete="off"
              class="h-8 rounded-md text-body shadow-none"
            />
            {#if editError}
              <p class="text-label text-destructive">{editError}</p>
            {/if}
          </div>
        </div>
        <Dialog.Footer>
          <Button
            type="button"
            variant="outline"
            class="h-8 rounded-md text-label font-medium shadow-none hover:bg-sidebar-accent"
            disabled={submittingAction === 'renameApiKey'}
            onclick={() => handleEditOpenChange(false)}
          >
            Cancel
          </Button>
          <Button type="submit" class="h-8 px-4 text-label font-medium" disabled={submittingAction === 'renameApiKey'}>
            {submittingAction === 'renameApiKey' ? 'Saving...' : 'Save changes'}
          </Button>
        </Dialog.Footer>
      </form>
    {/if}
  </Dialog.Content>
</Dialog.Root>

<AlertDialog.Root open={deleteLimitTarget !== null} onOpenChange={handleDeleteLimitOpenChange}>
  <AlertDialog.Content class="z-(--z-popover) rounded-md border-border">
    {#if deleteLimitTarget && deleteLimitKeyId}
      <AlertDialog.Header>
        <AlertDialog.Title>Delete {limitDisplayName(deleteLimitTarget)}?</AlertDialog.Title>
        <AlertDialog.Description>
          This removes the usage guard from the API key. API requests will no longer be blocked by this limit.
        </AlertDialog.Description>
      </AlertDialog.Header>
      <div class="rounded-lg border border-border bg-muted/40 p-4 text-label text-muted-foreground">
        <div>
          Limit:
          <span class="text-foreground">
            {formatLimitValue(deleteLimitTarget.policy.metric, deleteLimitTarget.policy.limitValue)}
          </span>
        </div>
        <div>
          Available:
          <span class="text-foreground">
            {formatLimitValue(deleteLimitTarget.policy.metric, deleteLimitTarget.usage.availableValue)}
          </span>
        </div>
      </div>
      {#if deleteLimitError}
        <p class="text-label text-destructive">{deleteLimitError}</p>
      {/if}
      <AlertDialog.Footer>
        <AlertDialog.Cancel>Keep limit</AlertDialog.Cancel>
        <form method="POST" onsubmit={handleDeleteLimit}>
          <Button type="submit" variant="destructive" class="h-8 rounded-md text-label font-medium shadow-none" disabled={submittingAction === 'deleteLimit'}>
            {submittingAction === 'deleteLimit' ? 'Deleting...' : 'Delete limit'}
          </Button>
        </form>
      </AlertDialog.Footer>
    {/if}
  </AlertDialog.Content>
</AlertDialog.Root>

<AlertDialog.Root open={revokeTarget !== null} onOpenChange={handleRevokeOpenChange}>
  <AlertDialog.Content class="z-(--z-popover) rounded-md border-border">
    {#if revokeTarget}
      <AlertDialog.Header>
        <AlertDialog.Title>Revoke {revokeConfirmName}?</AlertDialog.Title>
        <AlertDialog.Description>
          This key stops working immediately. Requests using {revokeTarget.maskedSecretKey} will fail until they are
          moved to another key. This action cannot be undone.
        </AlertDialog.Description>
      </AlertDialog.Header>
      <div class="space-y-3">
        <div class="rounded-lg border border-border bg-muted/40 p-4 text-label text-muted-foreground">
          <div title={absoluteTime(revokeTarget.createdAt)}>Created {relativeTime(revokeTarget.createdAt, 'unknown')}</div>
          <div title={revokeTarget.lastUsedAt ? absoluteTime(revokeTarget.lastUsedAt) : ''}>
            Last used {relativeTime(revokeTarget.lastUsedAt, 'never')}
          </div>
        </div>
        <div class="space-y-2">
          <div class="flex items-center gap-1.5">
            <Label for="revoke-confirm" class="text-caption font-medium text-muted-foreground">Type <code class="text-label">{revokeConfirmName}</code> to confirm</Label>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              class="h-6 gap-1 rounded-md px-1.5 text-caption font-medium text-muted-foreground shadow-none hover:bg-sidebar-accent hover:text-foreground"
              aria-label={`Copy ${revokeConfirmName} confirmation text`}
              onclick={() => copyValue('revoke-confirm-name', revokeConfirmName, 'Confirmation text')}
            >
              {#if copiedValue === 'revoke-confirm-name'}
                <Check class="size-3 text-primary" />
                Copied
              {:else}
                <Copy class="size-3" />
                Copy
              {/if}
            </Button>
          </div>
          <Input
            id="revoke-confirm"
            bind:value={revokeConfirmText}
            placeholder={revokeConfirmName}
            autocomplete="off"
            class="h-8 rounded-md text-body shadow-none"
          />
        </div>
      </div>
      <AlertDialog.Footer>
        <AlertDialog.Cancel>Keep key</AlertDialog.Cancel>
        <form method="POST" onsubmit={handleRevokeApiKey}>
          {#if revokeError}
            <p class="mb-2 text-label text-destructive">{revokeError}</p>
          {/if}
          <Button
            type="submit"
            variant="destructive"
            class="h-8 rounded-md text-label font-medium shadow-none"
            disabled={!revokeConfirmMatches || submittingAction === 'revokeApiKey'}
          >
            {submittingAction === 'revokeApiKey' ? 'Revoking...' : 'Revoke key'}
          </Button>
        </form>
      </AlertDialog.Footer>
    {/if}
  </AlertDialog.Content>
</AlertDialog.Root>
