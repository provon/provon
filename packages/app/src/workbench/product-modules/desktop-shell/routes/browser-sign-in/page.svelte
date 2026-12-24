<script lang="ts">
  import Copy from '@lucide/svelte/icons/copy';
  import BrandLockup from '$lib/components/brand/BrandLockup.svelte';
  import { Button } from '$lib/components/ui/button';
  import ShellFrame from '../../components/ShellFrame.svelte';
  import { BrowserSignInModel } from '../../browser-sign-in-state.svelte';

  const model = new BrowserSignInModel();
  $effect(() => () => model.dispose());
</script>

<svelte:head>
  <title>Sign in · Provon</title>
</svelte:head>

<ShellFrame variant="centered">
  <main class="panel">
    <div class="mb-7" aria-hidden="true">
      <BrandLockup />
    </div>
    <h1
      id="title"
      class="m-0 mb-2 text-panel-title font-medium tracking-tight-title {model.presentation
        .state === 'waiting'
        ? 'text-muted-foreground'
        : 'text-foreground'}"
    >
      {model.presentation.title}
    </h1>
    <p id="message" class="m-0 mb-6 min-h-10.5 text-body leading-body text-muted-foreground" role="status">
      {model.presentation.message}
    </p>
    <div class="flex w-full flex-col items-center gap-4.5">
      <Button
        id="retry"
        type="button"
        variant="default"
        class="h-11 w-full rounded-full text-body"
        hidden={!model.presentation.showPrimary}
        disabled={model.retryBusy}
        onclick={() => void model.retry()}
      >
        {model.presentation.primaryLabel}
      </Button>
      <Button
        id="back"
        type="button"
        variant={model.presentation.backVariant}
        class={model.presentation.backVariant === 'outline'
          ? 'h-11 w-full rounded-full text-body text-muted-foreground'
          : 'h-auto rounded-md px-1 py-0 text-label text-muted-foreground hover:text-foreground'}
        disabled={model.backBusy}
        onclick={() => void model.back()}
      >
        {model.presentation.backLabel}
      </Button>
      <div
        id="fallback"
        class="flex flex-wrap items-center justify-center gap-2 text-label text-muted-foreground"
        hidden={!model.presentation.showFallback}
      >
        <span>Browser didn't open?</span>
        <Button
          id="reopen"
          type="button"
          variant="ghost"
          class="h-auto rounded-md px-1 py-0 text-label text-muted-foreground hover:text-foreground"
          disabled={model.retryBusy}
          onclick={() => void model.retry()}
        >
          Reopen
        </Button>
        <span class="opacity-45" aria-hidden="true">·</span>
        <Button
          id="copy"
          type="button"
          variant="ghost"
          class="h-auto rounded-md px-1 py-0 text-label text-muted-foreground hover:text-foreground"
          disabled={model.copyBusy}
          onclick={() => void model.copyLink()}
        >
          <Copy class="size-3.5" aria-hidden="true" />
          <span id="copy-label">{model.copyLabel}</span>
        </Button>
      </div>
    </div>
  </main>
</ShellFrame>

<style>
  .panel {
    display: flex;
    flex-direction: column;
    align-items: center;
    width: min(360px, 100%);
    text-align: center;
  }

  [hidden] {
    display: none !important;
  }
</style>
