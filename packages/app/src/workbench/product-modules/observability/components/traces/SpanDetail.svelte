<script lang="ts">
  import * as Tooltip from '$lib/components/ui/tooltip';
  import { Button } from '$lib/components/ui/button';
  import DataPresentationToggle from '$lib/components/data-views/DataPresentationToggle.svelte';
  import JsonCodeBlock from '$lib/components/data-views/JsonCodeBlock.svelte';
  import { ScrollArea } from '$lib/components/ui/scroll-area';
  import type { OTelSpan } from '@provon/telemetry-schema';
  import type { TraceListItem } from '$lib/api/observability-read-model';
  import type { GatewayProviderCatalog } from '$lib/gateway/provider-catalog';
  import { activeProject, activeProjectId } from '$lib/workspace/state';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import { prettyJson } from '$lib/utils/format';
  import Activity from '@lucide/svelte/icons/activity';
  import ArrowRight from '@lucide/svelte/icons/arrow-right';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import Inbox from '@lucide/svelte/icons/inbox';
  import MessageSquareText from '@lucide/svelte/icons/message-square-text';
  import X from '@lucide/svelte/icons/x';
  import { Kbd } from '$lib/components/ui/kbd';
  import TraceIdentifiersPopover from './TraceIdentifiersPopover.svelte';
  import TraceMessages from './TraceMessages.svelte';
  import TraceMetadata from './TraceMetadata.svelte';
  import ToolDefinitions from './ToolDefinitions.svelte';
  import { metadataFromSpan } from './span-metadata';
  import { getSpanVisualInfo, firstPresent, isEditableKeyboardTarget } from './span-tree-model';
  import {
    DETAIL_SECTIONS,
    entityHref,
    extractSpanInput,
    extractSpanOutput,
    extractSpanToolDefinitions,
    isMessageLike,
    asMessageArray,
    spanStatusInfo,
    spanEntityIds,
    isPlaceholderEntity,
    type DataPresentationMode,
    type DetailSection,
  } from './span-detail-model';
  import {
    extractTraceAttachmentItems,
    formatBytes,
    traceAttachmentUrl,
    sanitizeTraceAttachments,
    type TraceAttachmentItem,
  } from './trace-attachments';
  import { toolCallContextById } from './chat-message';

  let {
    span,
    fallbackTrace = null,
    providerCatalog,
    error = null,
    showSkeleton = false,
    presentation,
    effectiveTraceId,
    selectedSpanId,
    toolCallsById,
    traceHref = null,
    loading = false,
    onClose = null,
    terminalAnswerSpanId = null,
    onOpenTerminalAnswer = null,
  }: {
    span: OTelSpan | null;
    fallbackTrace?: TraceListItem | null;
    providerCatalog: GatewayProviderCatalog;
    error?: string | null;
    showSkeleton?: boolean;
    presentation: 'page' | 'drawer';
    effectiveTraceId: string | null;
    selectedSpanId: string | null;
    toolCallsById: ReturnType<typeof toolCallContextById>;
    traceHref?: string | null;
    loading?: boolean;
    onClose?: (() => void) | null;
    terminalAnswerSpanId?: string | null;
    onOpenTerminalAnswer?: (() => void) | null;
  } = $props();

  let activeSection: DetailSection = $state('input');
  let expandedDetailSections = $state<Set<DetailSection>>(new Set(DETAIL_SECTIONS));
  let inputViewMode: DataPresentationMode = $state('formatted');
  let outputViewMode: DataPresentationMode = $state('formatted');
  let metadataViewMode: DataPresentationMode = $state('formatted');
  let detailViewportRef: HTMLElement | null = $state(null);
  let inputSectionRef: HTMLElement | null = $state(null);
  let outputSectionRef: HTMLElement | null = $state(null);
  let metadataSectionRef: HTMLElement | null = $state(null);
  let pendingAnchorSection: DetailSection | null = null;

  const activeVisualInfo = $derived(span ? getSpanVisualInfo(span, providerCatalog) : null);
  const statusInfo = $derived(spanStatusInfo(span?.status ?? null));

  const entityIds = $derived(spanEntityIds(span));
  const userId = $derived(
    firstPresent([entityIds.userId, fallbackTrace?.userId, fallbackTrace?.userHash]) ?? 'anonymous',
  );
  const spanConversationId = $derived(
    firstPresent([entityIds.conversationId, fallbackTrace?.conversationId]) ?? '—',
  );
  const hasUserIdentity = $derived(!isPlaceholderEntity(userId));
  const conversationHref = $derived(
    entityHref('conversation', spanConversationId, $activeProject?.slug ?? null),
  );
  const userHref = $derived(entityHref('user', userId, $activeProject?.slug ?? null));
  const spanSessionId = $derived(
    spanConversationId === '—' ? effectiveTraceId : spanConversationId,
  );
  const spanHref = $derived(
    spanSessionId && span?.span_id && $activeProject
      ? workspaceProjectRoutes.sessionSpan($activeProject.slug, spanSessionId, span.span_id)
      : null,
  );

  const ownOutput = $derived(span ? extractSpanOutput(span) : null);
  const isTraceRootSpan = $derived(Boolean(span && !span.parent_span_id));
  // The trace-anchored preview describes the opened trace as a whole. Only the
  // matching trace's root may inherit it; never attribute it to a child span
  // or to another trace in a merged conversation forest.
  const traceOutputPreview = $derived(
    span && isTraceRootSpan && span.trace_id === effectiveTraceId
      ? (fallbackTrace?.outputPreview ?? null)
      : null,
  );
  const hasOutputPayload = $derived(ownOutput !== null || traceOutputPreview !== null);
  const showTerminalAnswerAction = $derived(
    Boolean(onOpenTerminalAnswer && terminalAnswerSpanId && terminalAnswerSpanId !== span?.span_id),
  );
  const activeOutput = $derived.by(() => {
    if (!span) return fallbackTrace?.outputPreview ?? '—';
    return ownOutput ?? '—';
  });
  const activeInput = $derived.by(() => {
    if (!span) return fallbackTrace?.inputPreview ?? '—';
    return extractSpanInput(span) ?? '—';
  });
  const activeToolDefinitions = $derived.by(() =>
    span ? extractSpanToolDefinitions(span, activeInput) : null,
  );

  const attachmentItems = $derived<TraceAttachmentItem[]>(
    extractTraceAttachmentItems([activeOutput, activeInput]),
  );
  const activeInputDisplayValue = $derived(sanitizeTraceAttachments(activeInput));
  const activeInputJson = $derived(prettyJson(activeInputDisplayValue));
  const activeOutputDisplayValue = $derived(sanitizeTraceAttachments(activeOutput));
  const activeOutputJson = $derived(prettyJson(activeOutputDisplayValue));
  const activeMetadata = $derived(
    sanitizeTraceAttachments(metadataFromSpan(span)) as Record<string, unknown>,
  );

  function sectionElement(section: DetailSection): HTMLElement | null {
    if (section === 'input') return inputSectionRef;
    if (section === 'output') return outputSectionRef;
    return metadataSectionRef;
  }

  function navigateToSection(section: DetailSection): void {
    const viewport = detailViewportRef;
    const target = sectionElement(section);
    activeSection = section;
    if (!expandedDetailSections.has(section)) {
      expandedDetailSections = new Set([...expandedDetailSections, section]);
    }
    if (!viewport || !target) return;

    pendingAnchorSection = section;
    const targetTop =
      viewport.scrollTop +
      target.getBoundingClientRect().top -
      viewport.getBoundingClientRect().top -
      16;
    viewport.scrollTop = Math.max(0, targetTop);
    requestAnimationFrame(() => {
      activeSection = section;
      requestAnimationFrame(() => {
        if (pendingAnchorSection === section) pendingAnchorSection = null;
      });
    });
  }

  function toggleDetailSection(section: DetailSection): void {
    const next = new Set(expandedDetailSections);
    if (next.has(section)) next.delete(section);
    else next.add(section);
    expandedDetailSections = next;
  }

  function focusSectionAnchor(section: DetailSection): void {
    requestAnimationFrame(() => {
      const el = document.getElementById(`span-${section}-anchor`);
      el?.focus({ preventScroll: true });
    });
  }

  function handleSectionArrowKey(event: KeyboardEvent): void {
    if (event.defaultPrevented || isEditableKeyboardTarget(event.target)) return;
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const currentIndex = DETAIL_SECTIONS.indexOf(activeSection);
    const nextIndex =
      (currentIndex + (event.key === 'ArrowRight' ? 1 : -1) + DETAIL_SECTIONS.length) %
      DETAIL_SECTIONS.length;
    const nextSection = DETAIL_SECTIONS[nextIndex];
    if (!nextSection) return;
    navigateToSection(nextSection);
    focusSectionAnchor(nextSection);
  }

  $effect(() => {
    const viewport = detailViewportRef;
    const sections = [
      ['input', inputSectionRef],
      ['output', outputSectionRef],
      ['metadata', metadataSectionRef],
    ] as const;
    if (!viewport || sections.some(([, element]) => element === null)) return;

    const updateActiveSection = () => {
      if (pendingAnchorSection !== null) return;
      const viewportAnchor = viewport.getBoundingClientRect().top + 16;
      let nextSection: DetailSection = 'input';
      for (const [section, element] of sections) {
        if (!element) continue;
        if (element.getBoundingClientRect().top > viewportAnchor) break;
        nextSection = section;
      }
      activeSection = nextSection;
    };

    viewport.addEventListener('scroll', updateActiveSection, { passive: true });
    return () => viewport.removeEventListener('scroll', updateActiveSection);
  });

  function traceAttachmentSrc(item: TraceAttachmentItem): string | null {
    if (item.kind === 'remote-image' && item.src) return item.src;
    if (item.kind !== 'trace-attachment' || !$activeProjectId || !effectiveTraceId) return null;
    return traceAttachmentUrl({
      projectId: $activeProjectId,
      traceId: effectiveTraceId,
      spanId: selectedSpanId,
      item,
    });
  }

  function canPreviewTraceAttachment(item: TraceAttachmentItem): boolean {
    return item.kind === 'remote-image' || item.mimeType?.startsWith('image/') === true;
  }
</script>

<svelte:window onkeydown={handleSectionArrowKey} />

{#if span}
  <div class="bg-card">
    <div class="flex h-11 min-w-0 shrink-0 items-center gap-2.5 border-b border-border px-3">
      <div class="flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border bg-card {activeVisualInfo?.iconHref ? 'dark:border-transparent dark:bg-white' : ''}">
        {#if activeVisualInfo?.iconHref}
          <img src={activeVisualInfo.iconHref} alt="" class="size-full object-contain" aria-label={activeVisualInfo.label} />
        {:else if activeVisualInfo}
          <activeVisualInfo.icon class="size-3.5 {activeVisualInfo.iconClass}" aria-label={activeVisualInfo.label} />
        {:else}
          <Activity class="size-3.5 text-muted-foreground" />
        {/if}
      </div>

      <div class="min-w-0 flex-1">
        <div class="flex min-w-0 items-center gap-2">
          <h2 class="m-0 truncate text-subhead font-semibold text-foreground">{span.name}</h2>
          {#if statusInfo}
            <span
              class="inline-flex shrink-0 items-center gap-1 text-caption font-medium {statusInfo.toneClass}"
              title="Status: {statusInfo.label}"
              aria-label="Status: {statusInfo.label}"
            >
              <statusInfo.icon class="size-3" />
              <span>{statusInfo.label}</span>
            </span>
          {/if}
          {#if presentation === 'drawer'}
            <TraceIdentifiersPopover
              traceId={effectiveTraceId}
              conversationId={spanConversationId === '—' ? null : spanConversationId}
              spanId={span.span_id}
              userId={hasUserIdentity ? userId : null}
              {traceHref}
              {conversationHref}
              {spanHref}
              {userHref}
            />
          {/if}
          {#if presentation === 'drawer' && onClose}
            <Tooltip.Root>
              <Tooltip.Trigger>
                {#snippet child({ props })}
                  <Button
                    {...props}
                    variant="ghost"
                    size="icon"
                    class="ml-auto size-7 shrink-0"
                    onclick={onClose}
                    aria-label="Close trace overview"
                  >
                    <X class="size-4" />
                  </Button>
                {/snippet}
              </Tooltip.Trigger>
              <Tooltip.Content side="bottom" class="z-50 flex items-center gap-1.5">
                <span>Close</span>
                <Kbd>Esc</Kbd>
              </Tooltip.Content>
            </Tooltip.Root>
          {/if}
        </div>
      </div>
    </div>

    <div class="flex h-9 shrink-0 items-center gap-2 px-3">
      <nav class="flex min-w-0 items-center gap-1" aria-label="Span detail sections">
        {#each DETAIL_SECTIONS as section (section)}
          <button
            id={`span-${section}-anchor`}
            type="button"
            class="h-7 rounded-md px-2.5 text-label font-medium capitalize transition-colors {activeSection === section ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'}"
            aria-current={activeSection === section ? 'location' : undefined}
            aria-controls={`span-${section}-section`}
            tabindex={activeSection === section ? 0 : -1}
            onclick={() => navigateToSection(section)}
          >
            {section}
          </button>
        {/each}
      </nav>
    </div>
  </div>

  <div class="flex min-h-0 flex-1 flex-col overflow-hidden" style="flex: 1 1 0; min-height: 0;">
    <ScrollArea bind:viewportRef={detailViewportRef} class="flex-1 bg-card" style="flex: 1 1 0; min-height: 0;">
      <div class="flex flex-col gap-7 p-4">
        {#if error}
          <div class="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-label text-destructive">
            {error}
          </div>
        {/if}

        {#if showSkeleton}
          <section
            id="span-input-section"
            bind:this={inputSectionRef}
            class="flex scroll-mt-4 flex-col gap-2"
            aria-labelledby="span-input-toggle"
          >
            <div class="flex h-8 items-center justify-between gap-3">
              <h4 class="m-0">
                <button
                  id="span-input-toggle"
                  type="button"
                  class="-ml-1 inline-flex h-8 items-center gap-1 rounded-md px-1 text-subhead font-semibold text-foreground transition-colors hover:bg-muted/60"
                  aria-expanded={expandedDetailSections.has('input')}
                  aria-controls="span-input-content"
                  onclick={() => toggleDetailSection('input')}
                >
                  <ChevronRight class="size-3.5 text-muted-foreground transition-transform {expandedDetailSections.has('input') ? 'rotate-90' : ''}" />
                  <span>Input</span>
                </button>
              </h4>
              {#if expandedDetailSections.has('input')}
                <DataPresentationToggle bind:value={inputViewMode} ariaLabel="Input presentation mode" />
              {/if}
            </div>
            {#if expandedDetailSections.has('input')}
              <div id="span-input-content" class="overflow-hidden rounded-lg border border-border/40 bg-muted/10">
                <div class="space-y-3 p-4">
                  <div class="h-3 w-32 animate-pulse rounded bg-muted/70"></div>
                  <div class="h-3 w-full animate-pulse rounded bg-muted/60"></div>
                  <div class="h-3 w-4/5 animate-pulse rounded bg-muted/60"></div>
                </div>
              </div>
            {/if}
          </section>

          <section
            id="span-output-section"
            bind:this={outputSectionRef}
            class="flex scroll-mt-4 flex-col gap-2"
            aria-labelledby="span-output-toggle"
          >
            <div class="flex h-8 items-center justify-between gap-3">
              <h4 class="m-0">
                <button
                  id="span-output-toggle"
                  type="button"
                  class="-ml-1 inline-flex h-8 items-center gap-1 rounded-md px-1 text-subhead font-semibold text-foreground transition-colors hover:bg-muted/60"
                  aria-expanded={expandedDetailSections.has('output')}
                  aria-controls="span-output-content"
                  onclick={() => toggleDetailSection('output')}
                >
                  <ChevronRight class="size-3.5 text-muted-foreground transition-transform {expandedDetailSections.has('output') ? 'rotate-90' : ''}" />
                  <span>Output</span>
                </button>
              </h4>
              {#if expandedDetailSections.has('output')}
                <DataPresentationToggle bind:value={outputViewMode} ariaLabel="Output presentation mode" />
              {/if}
            </div>
            {#if expandedDetailSections.has('output')}
              <div id="span-output-content" class="overflow-hidden rounded-lg border border-border/40 bg-muted/10">
                <div class="space-y-3 p-4">
                  <div class="h-3 w-24 animate-pulse rounded bg-muted/70"></div>
                  <div class="h-3 w-11/12 animate-pulse rounded bg-muted/60"></div>
                  <div class="h-3 w-2/3 animate-pulse rounded bg-muted/60"></div>
                  <div class="h-3 w-5/6 animate-pulse rounded bg-muted/60"></div>
                </div>
              </div>
            {/if}
          </section>

          <section
            id="span-metadata-section"
            bind:this={metadataSectionRef}
            class="scroll-mt-4"
            aria-labelledby="span-metadata-toggle"
          >
            <div class="mb-3 flex h-8 items-center justify-between gap-3">
              <h4 class="m-0">
                <button
                  id="span-metadata-toggle"
                  type="button"
                  class="-ml-1 inline-flex h-8 items-center gap-1 rounded-md px-1 text-subhead font-semibold text-foreground transition-colors hover:bg-muted/60"
                  aria-expanded={expandedDetailSections.has('metadata')}
                  aria-controls="span-metadata-content"
                  onclick={() => toggleDetailSection('metadata')}
                >
                  <ChevronRight class="size-3.5 text-muted-foreground transition-transform {expandedDetailSections.has('metadata') ? 'rotate-90' : ''}" />
                  <span>Metadata</span>
                </button>
              </h4>
              {#if expandedDetailSections.has('metadata')}
                <DataPresentationToggle bind:value={metadataViewMode} ariaLabel="Metadata presentation mode" />
              {/if}
            </div>
            {#if expandedDetailSections.has('metadata')}
              <div id="span-metadata-content" class="grid gap-1">
                {#each Array(4) as _}
                  <div class="grid gap-2 py-1 md:grid-cols-[132px_minmax(0,1fr)]">
                    <div class="h-3 w-20 animate-pulse rounded bg-muted/60 md:mt-1"></div>
                    <div class="h-5 animate-pulse rounded bg-muted/50"></div>
                  </div>
                {/each}
              </div>
            {/if}
          </section>
        {:else}
          <section
            id="span-input-section"
            bind:this={inputSectionRef}
            class="flex scroll-mt-4 flex-col gap-2"
            aria-labelledby="span-input-toggle"
          >
            <div class="flex h-8 items-center justify-between gap-3">
              <h4 class="m-0">
                <button
                  id="span-input-toggle"
                  type="button"
                  class="-ml-1 inline-flex h-8 items-center gap-1 rounded-md px-1 text-subhead font-semibold text-foreground transition-colors hover:bg-muted/60"
                  aria-expanded={expandedDetailSections.has('input')}
                  aria-controls="span-input-content"
                  onclick={() => toggleDetailSection('input')}
                >
                  <ChevronRight class="size-3.5 text-muted-foreground transition-transform {expandedDetailSections.has('input') ? 'rotate-90' : ''}" />
                  <span>Input</span>
                </button>
              </h4>
              {#if expandedDetailSections.has('input')}
                <DataPresentationToggle bind:value={inputViewMode} ariaLabel="Input presentation mode" />
              {/if}
            </div>
            {#if expandedDetailSections.has('input')}
              <div id="span-input-content" class="flex flex-col gap-4">
                {#if activeToolDefinitions !== null}
                  <ToolDefinitions value={activeToolDefinitions} mode={inputViewMode} />
                {/if}
                {#if isMessageLike(activeInput)}
                  <TraceMessages
                    value={activeInputDisplayValue}
                    messages={asMessageArray(activeInputDisplayValue)}
                    mode={inputViewMode}
                    toolCallsById={toolCallsById}
                  />
                {:else}
                  <JsonCodeBlock value={activeInputJson} maxHeight="none" class="rounded-md border-border/40 bg-muted/10 shadow-none" preClass="p-4 text-label" />
                {/if}
              </div>
            {/if}
          </section>

          <section
            id="span-output-section"
            bind:this={outputSectionRef}
            class="flex scroll-mt-4 flex-col gap-2"
            aria-labelledby="span-output-toggle"
          >
            <div class="flex h-8 items-center justify-between gap-3">
              <h4 class="m-0">
                <button
                  id="span-output-toggle"
                  type="button"
                  class="-ml-1 inline-flex h-8 items-center gap-1 rounded-md px-1 text-subhead font-semibold text-foreground transition-colors hover:bg-muted/60"
                  aria-expanded={expandedDetailSections.has('output')}
                  aria-controls="span-output-content"
                  onclick={() => toggleDetailSection('output')}
                >
                  <ChevronRight class="size-3.5 text-muted-foreground transition-transform {expandedDetailSections.has('output') ? 'rotate-90' : ''}" />
                  <span>Output</span>
                </button>
              </h4>
              {#if expandedDetailSections.has('output') && hasOutputPayload}
                <DataPresentationToggle bind:value={outputViewMode} ariaLabel="Output presentation mode" />
              {/if}
            </div>
            {#if expandedDetailSections.has('output')}
              <div id="span-output-content">
                {#if ownOutput !== null}
                  {#if isMessageLike(activeOutput)}
                    <TraceMessages
                      value={activeOutputDisplayValue}
                      messages={asMessageArray(activeOutputDisplayValue)}
                      mode={outputViewMode}
                      toolCallsById={toolCallsById}
                    />
                  {:else}
                    <JsonCodeBlock value={activeOutputJson} maxHeight="none" class="rounded-md border-border/40 bg-muted/10 shadow-none" preClass="p-4 text-label" />
                  {/if}
                {:else if traceOutputPreview}
                  <div class="overflow-hidden rounded-md border border-border/40 bg-muted/10">
                    <div class="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border/40 px-4 py-2">
                      <span class="inline-flex items-center gap-1.5 text-micro font-semibold uppercase tracking-wide text-muted-foreground">
                        <MessageSquareText class="size-3" />
                        Trace answer
                      </span>
                      <span class="text-micro text-muted-foreground">Aggregated from the final model response</span>
                      {#if showTerminalAnswerAction}
                        <Button variant="ghost" size="sm" class="ml-auto h-7 px-2 text-caption" onclick={() => onOpenTerminalAnswer?.()}>
                          View full response
                          <ArrowRight class="size-3.5" />
                        </Button>
                      {/if}
                    </div>
                    {#if outputViewMode === 'formatted'}
                      <p class="m-0 whitespace-pre-wrap break-words p-4 text-label leading-relaxed">{traceOutputPreview}</p>
                    {:else}
                      <JsonCodeBlock value={prettyJson(traceOutputPreview)} maxHeight="none" class="border-0 bg-transparent shadow-none" preClass="p-4 text-label" />
                    {/if}
                  </div>
                {:else}
                  <div class="flex flex-col items-start gap-2 rounded-lg border border-dashed border-border bg-muted/20 px-4 py-5">
                    <div class="flex items-center gap-2 text-label font-medium text-muted-foreground">
                      <Inbox class="size-4 shrink-0" />
                      <span>No output recorded for this span</span>
                    </div>
                    <p class="m-0 text-caption leading-relaxed text-muted-foreground">
                      {#if showTerminalAnswerAction}
                        The terminal model call carries the final reply for this trace.
                      {:else}
                        This span did not emit an output payload.
                      {/if}
                    </p>
                    {#if showTerminalAnswerAction}
                      <Button variant="outline" size="sm" class="mt-1" onclick={() => onOpenTerminalAnswer?.()}>
                        View final response
                        <ArrowRight class="size-3.5" />
                      </Button>
                    {/if}
                  </div>
                {/if}

                {#if attachmentItems.length > 0}
                  <div class="mt-4 flex flex-col gap-2">
                    <h5 class="m-0 text-label font-semibold text-foreground">Attachments</h5>
                    <div class="grid grid-cols-2 gap-3 overflow-hidden rounded-lg border border-border bg-card p-4">
                      {#each attachmentItems as item}
                        {@const attachmentSrc = traceAttachmentSrc(item)}
                        {#if attachmentSrc && canPreviewTraceAttachment(item)}
                          <a href={attachmentSrc} target="_blank" rel="noreferrer" aria-label="Open attachment preview" class="overflow-hidden rounded border border-border bg-muted/20">
                            <img src={attachmentSrc} alt="Trace attachment preview" class="block h-44 w-full object-cover" />
                          </a>
                        {:else}
                          <div class="flex min-h-44 flex-col justify-center gap-2 rounded bg-muted/20 p-4 text-label text-muted-foreground">
                            <span class="font-semibold text-foreground">{item.kind === 'trace-attachment' ? 'Stored attachment' : 'Base64 attachment omitted'}</span>
                            {#if item.mimeType}
                              <span class="font-mono">{item.mimeType}</span>
                            {/if}
                            {#if item.sizeBytes}
                              <span class="font-mono">{formatBytes(item.sizeBytes)}</span>
                            {/if}
                            <span>{item.kind === 'trace-attachment' ? 'Stored outside the trace payload and available through the attachment endpoint.' : 'Stored inline in the trace payload; render is disabled to keep the overview lightweight.'}</span>
                          </div>
                        {/if}
                      {/each}
                    </div>
                  </div>
                {/if}
              </div>
            {/if}
          </section>

          <section
            id="span-metadata-section"
            bind:this={metadataSectionRef}
            class="scroll-mt-4"
            aria-labelledby="span-metadata-toggle"
          >
            <div class="mb-3 flex h-8 items-center justify-between gap-3">
              <h4 class="m-0">
                <button
                  id="span-metadata-toggle"
                  type="button"
                  class="-ml-1 inline-flex h-8 items-center gap-1 rounded-md px-1 text-subhead font-semibold text-foreground transition-colors hover:bg-muted/60"
                  aria-expanded={expandedDetailSections.has('metadata')}
                  aria-controls="span-metadata-content"
                  onclick={() => toggleDetailSection('metadata')}
                >
                  <ChevronRight class="size-3.5 text-muted-foreground transition-transform {expandedDetailSections.has('metadata') ? 'rotate-90' : ''}" />
                  <span>Metadata</span>
                </button>
              </h4>
              {#if expandedDetailSections.has('metadata')}
                <DataPresentationToggle bind:value={metadataViewMode} ariaLabel="Metadata presentation mode" />
              {/if}
            </div>
            {#if expandedDetailSections.has('metadata')}
              <div id="span-metadata-content">
                <TraceMetadata value={activeMetadata} mode={metadataViewMode} />
              </div>
            {/if}
          </section>
        {/if}
      </div>
    </ScrollArea>
  </div>
{:else}
  <div class="flex flex-1 items-center justify-center text-muted-foreground">
    {loading ? 'Loading spans...' : 'Select a span from the left pane to view details.'}
  </div>
{/if}
