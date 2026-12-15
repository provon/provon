<script lang="ts">
  import ResizableDetailDrawer from '$lib/components/shell/ResizableDetailDrawer.svelte';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import FindingDetailView from './FindingDetailView.svelte';
  import type { HandoffProvider } from './finding-handoff-providers';
  import type { FindingWithWorkItem as Finding } from '@provon/diagnostics/findings/views';
  import type { FindingWorkItemProvider } from '@provon/diagnostics/work-items';

  // Drawer presentation for the finding detail. All presentation lives in the shared
  // FindingDetailView so the drawer and the standalone page stay identical; the
  // drawer only supplies the resize shell and the permalink to the full page.
  let {
    finding,
    projectSlug,
    handoffProviders,
    connectedProviderKinds,
    mutatingId,
    onClose,
    onConfirm,
    onDismiss,
    onResolve,
    onReopen,
    onHandoff,
    onRetryWorkItem,
    onReplaceWorkItem,
    onAbandonWorkItem,
    onSyncWorkItem,
    onOpenConversation,
    onOpenCausalFinding,
    onConfigureTracker,
  }: {
    finding: Finding;
    projectSlug: string;
    handoffProviders: HandoffProvider[];
    connectedProviderKinds: Set<FindingWorkItemProvider>;
    mutatingId: string | null;
    onClose: () => void;
    onConfirm: (finding: Finding) => void;
    onDismiss: (finding: Finding) => void;
    onResolve: (finding: Finding) => void;
    onReopen: (finding: Finding) => void;
    onHandoff: (finding: Finding, provider: FindingWorkItemProvider) => void;
    onRetryWorkItem: (finding: Finding) => void;
    onReplaceWorkItem: (finding: Finding, provider: FindingWorkItemProvider) => void;
    onAbandonWorkItem: (finding: Finding) => void;
    onSyncWorkItem: (finding: Finding) => void;
    onOpenConversation?: (conversationId: string, traceId: string | null) => void;
    onOpenCausalFinding?: (findingId: string) => void;
    onConfigureTracker: (provider: FindingWorkItemProvider) => void;
  } = $props();

  const busy = $derived(mutatingId === finding.id);
  const detailHref = $derived(workspaceProjectRoutes.finding(projectSlug, finding.id));
</script>

<ResizableDetailDrawer
  {onClose}
  hideCloseButton={true}
  initialFocus="content"
  initialWidth={640}
  minWidth={480}
  resizeHandleLabel="Resize finding detail drawer"
>
  <FindingDetailView
    {finding}
    {projectSlug}
    {handoffProviders}
    {connectedProviderKinds}
    {busy}
    {detailHref}
    {onClose}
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
    {onOpenCausalFinding}
    {onConfigureTracker}
    presentation="drawer"
  />
</ResizableDetailDrawer>
