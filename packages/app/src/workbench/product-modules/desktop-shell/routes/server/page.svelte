<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import { Input } from '$lib/components/ui/input';
  import ShellFrame from '../../components/ShellFrame.svelte';
  import { RemoteSettingsModel } from '../../remote-settings-state.svelte';

  const model = new RemoteSettingsModel();
  $effect(() => () => model.dispose());
</script>

<svelte:head>
  <title>Server · Provon</title>
</svelte:head>

<ShellFrame variant="form">
  <h1 class="m-0 mb-1.5 text-title-lg font-medium tracking-tight-title">Server</h1>
  <p class="m-0 mb-6 text-body leading-body text-muted-foreground">
    Connect to Provon Cloud or your own server. Switching servers signs out and disconnects agents
    connected by this app.
  </p>
  <form
    id="form"
    class="server-form flex min-h-0 flex-col gap-4"
    novalidate
    onsubmit={(event) => {
      event.preventDefault();
      void model.save();
    }}
  >
    <label for="workbench" class="flex flex-col gap-1.5 text-label font-medium text-foreground">
      Workbench URL
      <Input
        id="workbench"
        name="workbench"
        type="url"
        bind:value={model.workbenchUrl}
        disabled={model.busy}
        autocomplete="off"
        autocapitalize="off"
        spellcheck={false}
        placeholder={model.current?.defaults.workbench || 'https://app.provon.dev'}
        class="text-body"
      />
    </label>
    <label for="api" class="flex flex-col gap-1.5 text-label font-medium text-foreground">
      <span>API URL <span class="font-normal text-muted-foreground">(optional)</span></span>
      <Input
        id="api"
        name="api"
        type="url"
        bind:value={model.apiUrl}
        disabled={model.busy}
        autocomplete="off"
        autocapitalize="off"
        spellcheck={false}
        placeholder="Same as the Workbench URL"
        class="text-body"
      />
    </label>
    <p class="m-0 text-caption text-muted-foreground">HTTPS required; HTTP only for localhost.</p>
    <p
      id="override"
      class="m-0 rounded-lg bg-info-muted px-3 py-2.5 text-caption text-info-muted-foreground"
      hidden={!model.overrideNotice}
    >
      {model.overrideNotice}
    </p>
    <p
      id="error"
      role="alert"
      class="m-0 text-caption text-destructive-muted-foreground"
      hidden={!model.error}
    >
      {model.error}
    </p>
    <p
      id="notice"
      role="status"
      class="m-0 text-caption text-success-muted-foreground"
      hidden={!model.notice}
    >
      {model.notice}
    </p>
    <div class="mt-1 flex items-center gap-2">
      <Button
        id="reset"
        type="button"
        variant="ghost"
        class="text-muted-foreground"
        disabled={model.busy}
        onclick={() => void model.reset()}
      >
        Reset to Default
      </Button>
      <span class="flex-1"></span>
      <Button
        id="cancel"
        type="button"
        variant="outline"
        disabled={model.busy}
        onclick={() => model.cancel()}
      >
        Cancel
      </Button>
      <Button id="save" type="submit" variant="default" disabled={model.busy}>Save</Button>
    </div>
  </form>
</ShellFrame>

<style>
  [hidden] {
    display: none !important;
  }
</style>
