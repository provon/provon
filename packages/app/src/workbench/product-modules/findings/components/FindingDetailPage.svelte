<script lang="ts">
  import { page } from '$app/state';
  import { onDestroy, untrack } from 'svelte';
  import { setPageBreadcrumb } from '$lib/workspace/breadcrumbs';
  import { apiClient } from '$lib/api/browser-client';
  import {
    abandonFindingHandoff,
    startFindingHandoff,
    replaceFindingWorkItem,
    retryFindingHandoff,
    syncFindingWorkItem,
    updateFinding,
  } from '$lib/api/diagnostics';
  import { ApiError } from '$lib/api/errors';
  import { toast } from 'svelte-sonner';
  import TraceDetailDrawer from '../../observability/components/traces/TraceDetailDrawer.svelte';
  import FindingDetailView from './FindingDetailView.svelte';
  import FindingDismissDialog from './FindingDismissDialog.svelte';
  import IssueTrackerSetupDialog from './IssueTrackerSetupDialog.svelte';
  import { findingHandoffProviders } from './finding-handoff-providers';
  import { listProjectConnectors } from '$lib/api/project-connectors';
  import { conversationTraceStub } from '$lib/observability/conversation-trace-stub';
  import type { FindingWithWorkItem as Finding } from '@provon/diagnostics/findings/views';
  import type { ProjectConnectorRecord } from '@provon/connectors/types';
  import type { FindingWorkItemProvider } from '@provon/diagnostics/work-items';
  import type { FindingDismissalReason } from '@provon/diagnostics/types';
  import type { TraceListItem } from '$lib/api/observability-read-model';
  import type { IssueTrackerKind } from './issue-tracker-setup';

  interface FindingDetailPageData {
    projectId: string;
    projectSlug: string;
    finding: Finding;
    connectors: ProjectConnectorRecord[];
  }

  let { data }: { data: FindingDetailPageData } = $props();
  const projectId = $derived(data.projectId);

  let finding = $state<Finding>(untrack(() => data.finding));
  let connectors = $state<ProjectConnectorRecord[]>(untrack(() => data.connectors));
  let hydratedFindingId: string | null = $state(null);
  $effect(() => {
    if (hydratedFindingId === data.finding.id) return;
    finding = data.finding;
    hydratedFindingId = data.finding.id;
  });
  $effect(() => {
    connectors = data.connectors;
  });

  const handoffProviderKinds = new Set<string>(findingHandoffProviders.map((provider) => provider.kind));
  const connectedProviderKinds = $derived(
    new Set(
      connectors
        .filter((connector): connector is ProjectConnectorRecord & {
          kind: FindingWorkItemProvider;
        } => connector.enabled && handoffProviderKinds.has(connector.kind as string))
        .map((connector) => connector.kind),
    ),
  );

  let busy = $state(false);
  let openedConversationTrace = $state<TraceListItem | null>(null);
  let dismissDialogOpen = $state(false);
  let trackerSetupOpen = $state(false);
  let setupTrackerKind = $state<IssueTrackerKind | null>(null);

  function onConfigureTracker(provider: FindingWorkItemProvider): void {
    setupTrackerKind = provider;
    trackerSetupOpen = true;
  }

  async function reloadConnectors(): Promise<void> {
    connectors = await listProjectConnectors(apiClient.withProject(projectId)).catch(() => []);
  }

  const breadcrumbLabel = $derived(finding.title || finding.id);
  $effect(() => {
    setPageBreadcrumb({ label: breadcrumbLabel, pathname: page.url.pathname });
  });
  onDestroy(() => {
    setPageBreadcrumb(null);
  });

  function applyUpdate(updated: Finding): void {
    finding = updated;
  }

  async function runMutation(label: string, operation: () => Promise<Finding>): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      applyUpdate(await operation());
      toast.success(label);
    } catch (error) {
      toast.error('Finding update failed', {
        description: error instanceof Error ? error.message : undefined,
      });
    } finally {
      busy = false;
    }
  }

  function onConfirm(target: Finding): void {
    void runMutation('Finding confirmed as a real issue.', () =>
      updateFinding(apiClient.withProject(projectId), target.id, { reviewStatus: 'confirmed' }),
    );
  }

  function onDismiss(): void {
    dismissDialogOpen = true;
  }

  async function dismissFinding(
    targets: Finding[],
    dismissalReason: FindingDismissalReason,
  ): Promise<void> {
    const target = targets[0];
    if (!target) return;
    await runMutation('Finding ignored.', () =>
      updateFinding(apiClient.withProject(projectId), target.id, {
        reviewStatus: 'dismissed',
        dismissalReason,
      }),
    );
  }

  function onResolve(target: Finding): void {
    void runMutation('Fix verified.', () =>
      updateFinding(apiClient.withProject(projectId), target.id, {
        resolutionStatus: 'resolved',
      }),
    );
  }

  function onReopen(target: Finding): void {
    void runMutation('Finding reopened for action.', () =>
      updateFinding(apiClient.withProject(projectId), target.id, {
        resolutionStatus: 'unresolved',
      }),
    );
  }

  async function onHandoff(target: Finding, provider: FindingWorkItemProvider): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      applyUpdate(
        await startFindingHandoff(apiClient.withProject(projectId), target.id, { provider }),
      );
      toast.success(`Repair task created in ${provider}.`);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        toast.info('A work item already exists');
      } else if (error instanceof ApiError && error.code === 'HANDOFF_PROVIDER_UNAVAILABLE') {
        toast.error(`${provider} is unavailable`, {
          description: 'Reconnect the provider and verify its default destination.',
        });
      } else if (error instanceof ApiError && error.status === 503) {
        toast.error('Work item creation unavailable', {
          description: error.serverMessage ?? 'This deployment cannot create work items right now.',
        });
      } else {
        toast.error('Failed to create work item', {
          description: error instanceof Error ? error.message : undefined,
        });
      }
    } finally {
      busy = false;
    }
  }

  function onRetryWorkItem(target: Finding): void {
    if (!target.handoff) return;
    void runMutation('Work item creation retried', () =>
      retryFindingHandoff(apiClient.withProject(projectId), target.id, target.handoff!.id),
    );
  }

  function onReplaceWorkItem(target: Finding, provider: FindingWorkItemProvider): void {
    if (!target.workItem) return;
    void runMutation('Replacement work item created', () =>
      replaceFindingWorkItem(
        apiClient.withProject(projectId),
        target.id,
        target.workItem!.id,
        { provider },
      ),
    );
  }

  function onAbandonWorkItem(target: Finding): void {
    if (!target.handoff) return;
    void runMutation('Work item handoff abandoned', () =>
      abandonFindingHandoff(apiClient.withProject(projectId), target.id, target.handoff!.id),
    );
  }

  async function onSyncWorkItem(target: Finding): Promise<void> {
    if (!target.workItem || busy) return;
    busy = true;
    try {
      const result = await syncFindingWorkItem(
        apiClient.withProject(projectId),
        target.id,
        target.workItem.id,
      );
      applyUpdate(result.finding);
      if (result.outcome === 'failed') {
        toast.error('Work item sync failed', {
          description: result.finding.workItem?.lastError ?? undefined,
        });
      } else if (result.outcome === 'not_current' || result.outcome === 'not_syncable') {
        toast.info('Work item is not syncable');
      } else {
        toast.success(
          result.outcome === 'updated' ? 'Work item status updated' : 'Work item is up to date',
        );
      }
    } catch (error) {
      toast.error('Failed to sync work item', {
        description: error instanceof Error ? error.message : undefined,
      });
    } finally {
      busy = false;
    }
  }

  function onOpenConversation(conversationId: string, traceId: string | null): void {
    openedConversationTrace = conversationTraceStub(conversationId, traceId, Date.now());
  }
</script>

<svelte:head>
  <title>{finding.title || 'Finding'} · Provon</title>
</svelte:head>

<div class="h-full overflow-hidden bg-background">
  <FindingDetailView
    {finding}
    projectSlug={data.projectSlug}
    handoffProviders={findingHandoffProviders}
    {connectedProviderKinds}
    {busy}
    presentation="page"
    {onConfirm}
    {onDismiss}
    {onResolve}
    {onReopen}
    {onHandoff}
    {onRetryWorkItem}
    {onReplaceWorkItem}
    {onAbandonWorkItem}
    {onSyncWorkItem}
    {onOpenConversation}
    {onConfigureTracker}
  />
</div>

<FindingDismissDialog
  bind:open={dismissDialogOpen}
  findings={[finding]}
  submit={dismissFinding}
/>

{#if setupTrackerKind}
  <IssueTrackerSetupDialog
    bind:open={trackerSetupOpen}
    projectId={data.projectId}
    kind={setupTrackerKind}
    record={connectors.find((connector) => connector.kind === setupTrackerKind)}
    onChanged={reloadConnectors}
  />
{/if}

{#if openedConversationTrace}
  <TraceDetailDrawer
    projectId={data.projectId}
    trace={openedConversationTrace}
    requestedView="trajectory"
    onClose={() => (openedConversationTrace = null)}
  />
{/if}
