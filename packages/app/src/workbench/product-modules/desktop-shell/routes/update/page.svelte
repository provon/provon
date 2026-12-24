<script lang="ts">
  import X from '@lucide/svelte/icons/x';
  import { Button } from '$lib/components/ui/button';
  import { UpdateDialogModel } from '../../update-dialog-state.svelte';

  const model = new UpdateDialogModel();
  let dialogEl = $state<HTMLElement | null>(null);
  let detailsEl = $state<HTMLDetailsElement | null>(null);
  let detailsOpen = $state(false);

  $effect(() => () => model.dispose());

  $effect(() => {
    document.body.classList.add('update-dialog');
    document.body.classList.toggle('visible', model.visible);
    return () => {
      document.body.classList.remove('update-dialog', 'visible');
    };
  });

  $effect(() => {
    const revision = model.view?.revision;
    if (revision === undefined) return;
    detailsOpen = false;
    if (detailsEl) detailsEl.open = false;
    if (dialogEl) {
      dialogEl.scrollTop = 0;
      dialogEl.focus();
    }
  });
</script>

<svelte:head>
  <title>{model.view?.title ?? 'Provon Update'}</title>
</svelte:head>

<svelte:window onkeydown={(event) => model.handleKeydown(event, dialogEl)} />

<div
  id="dialog"
  bind:this={dialogEl}
  class="update-card"
  role="dialog"
  tabindex="-1"
  aria-modal="true"
  aria-labelledby="title"
  aria-describedby="detail"
  hidden={model.view === null}
>
  <header class="mb-2.5 flex items-start justify-between gap-3">
    <h1 id="title" class="m-0 text-title font-medium tracking-tight-title wrap-anywhere">
      {model.view?.message ?? ''}
    </h1>
    <Button
      id="close"
      type="button"
      variant="ghost"
      size="icon-sm"
      class="close -mt-0.5 -mr-1.5 size-7 shrink-0 rounded-full text-muted-foreground"
      aria-label={model.view?.closeLabel ?? 'Close'}
      title={model.view?.closeLabel ?? 'Close'}
      disabled={false}
      onclick={() => model.view && model.respond(model.view.cancelId)}
    >
      <X class="size-3.5" aria-hidden="true" />
    </Button>
  </header>
  <p
    id="detail"
    class="m-0 text-body leading-copy whitespace-pre-wrap wrap-anywhere text-muted-foreground"
    hidden={!model.view?.detail}
  >
    {model.view?.detail ?? ''}
  </p>
  <details
    id="technical-details"
    bind:this={detailsEl}
    bind:open={detailsOpen}
    class="mt-3.5 text-label leading-body text-muted-foreground"
    hidden={!model.view || model.view.technicalDetails === ''}
  >
    <summary id="technical-details-label" class="cursor-pointer select-none">
      {model.view?.technicalDetailsLabel ?? ''}
    </summary>
    <!-- svelte-ignore a11y_no_noninteractive_tabindex --><!-- Included in the dialog focus trap so long logs scroll with arrow keys. -->
    <pre
      id="technical-details-content"
      tabindex="0"
      class="mt-2 max-h-[min(180px,30vh)] overflow-auto rounded-lg border border-border bg-muted px-3 py-2.5 font-mono text-caption whitespace-pre-wrap wrap-anywhere text-foreground select-text"
    >{model.view?.technicalDetails ?? ''}</pre>
  </details>
  <div id="actions" class="sticky bottom-0 mt-5 flex flex-col gap-2 bg-card">
    {#each model.view?.buttons ?? [] as label, index (index)}
      <Button
        type="button"
        variant={index === 0 ? 'default' : 'outline'}
        class="action {index === 0 ? 'primary' : 'secondary'} h-10 w-full rounded-full px-4.5 text-body"
        onclick={() => model.respond(index)}
      >
        {label}
      </Button>
    {/each}
  </div>
</div>

<style>
  :global(html, body) {
    height: 100%;
    margin: 0;
    overflow: hidden;
    background: transparent;
  }

  :global(body.update-dialog) {
    isolation: isolate;
    opacity: 0;
    transition: opacity 150ms ease;
  }

  :global(body.update-dialog.visible) {
    opacity: 1;
  }

  @starting-style {
    :global(body.update-dialog.visible) {
      opacity: 0;
    }
  }

  :global(body.update-dialog)::before {
    content: '';
    position: fixed;
    inset: 0;
    z-index: -1;
    background: rgb(0 0 0 / 32%);
  }

  :global(html.dark body.update-dialog)::before {
    background: rgb(0 0 0 / 55%);
  }

  .update-card {
    position: fixed;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    box-sizing: border-box;
    width: min(400px, calc(100vw - 32px));
    max-height: calc(100vh - 32px);
    overflow: auto;
    padding: 24px;
    border: 1px solid var(--border);
    border-radius: var(--radius-2xl);
    background: var(--card);
    color: var(--foreground);
    box-shadow: var(--shadow-xl);
  }

  .update-card:focus {
    outline: none;
  }

  .update-card [hidden] {
    display: none !important;
  }

  @media (prefers-reduced-motion: reduce) {
    :global(body.update-dialog) {
      transition: none;
    }
  }
</style>
