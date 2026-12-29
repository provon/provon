<script lang="ts">
  import * as Dialog from '$lib/components/ui/dialog';
  import { Button } from '$lib/components/ui/button';
  import { Textarea } from '$lib/components/ui/textarea';
  import { Segmented } from '$lib/components/ui/segmented';
  import type { GuardrailProfile } from '@provon/guardrails/profile';
  import { parseGuardrailProfile } from '@provon/guardrails/profile';
  import type { GatewayModelOption } from '$lib/gateway/provider-catalog';
  import { diffGuardrailProfiles } from '../guardrail-profile';
  import GuardrailProfileDiff from './GuardrailProfileDiff.svelte';
  import FileUp from '@lucide/svelte/icons/file-up';
  import ChevronLeft from '@lucide/svelte/icons/chevron-left';

  let {
    open,
    currentProfile,
    modelOptions,
    applying,
    onApply,
    onClose,
  }: {
    open: boolean;
    currentProfile: GuardrailProfile;
    modelOptions: GatewayModelOption[];
    applying: boolean;
    onApply: (profile: GuardrailProfile) => Promise<void>;
    onClose: () => void;
  } = $props();

  type ImportTab = 'upload' | 'paste';

  let tab = $state<ImportTab>('upload');
  let text = $state('');
  let fileName = $state('');
  let parsed = $state<GuardrailProfile | null>(null);
  let parseError = $state<string | null>(null);
  let applyError = $state<string | null>(null);
  let reviewing = $state(false);
  let dragActive = $state(false);
  let fileInput = $state<HTMLInputElement | null>(null);

  const profilePlaceholder =
    '{"schema":"provon.guardrails/v1","rules":[]}';

  const diff = $derived(parsed ? diffGuardrailProfiles(currentProfile, parsed) : null);
  const enforcingRuleCount = $derived(
    parsed?.rules.filter((entry) => entry.enabled && entry.action !== 'audit').length ?? 0,
  );
  const missingModelRules = $derived(
    parsed?.rules.filter((entry) => {
      const model = entry.params.model;
      return (
        typeof model === 'string' &&
        model.trim().length > 0 &&
        !modelOptions.some((option) => option.value === model)
      );
    }) ?? [],
  );

  function setInput(value: string, name = ''): void {
    text = value;
    fileName = name;
    reviewing = false;
    applyError = null;
    if (!value.trim()) {
      parsed = null;
      parseError = null;
      return;
    }
    try {
      parsed = parseGuardrailProfile(JSON.parse(value));
      parseError = null;
    } catch (cause) {
      parsed = null;
      parseError = cause instanceof Error ? cause.message : 'Invalid profile';
    }
  }

  function readFile(file: File): void {
    const reader = new FileReader();
    reader.onload = () => setInput(String(reader.result ?? ''), file.name);
    reader.onerror = () => {
      parsed = null;
      parseError = 'Could not read the selected file';
    };
    reader.readAsText(file);
  }

  function handleFileInput(event: Event): void {
    const file = (event.currentTarget as HTMLInputElement).files?.[0];
    if (file) readFile(file);
  }

  function handleDrop(event: DragEvent): void {
    event.preventDefault();
    dragActive = false;
    const file = event.dataTransfer?.files?.[0];
    if (file) readFile(file);
  }

  async function applyProfile(): Promise<void> {
    if (!parsed || applying) return;
    applyError = null;
    try {
      await onApply(parsed);
      closeDialog();
    } catch (cause) {
      applyError = cause instanceof Error ? cause.message : 'Could not import the profile';
    }
  }

  function closeDialog(): void {
    reset();
    onClose();
  }

  function reset(): void {
    tab = 'upload';
    text = '';
    fileName = '';
    parsed = null;
    parseError = null;
    applyError = null;
    reviewing = false;
    dragActive = false;
  }
</script>

<Dialog.Root {open} onOpenChange={(next) => { if (!next) closeDialog(); }}>
  <Dialog.Content class="z-(--z-popover) max-h-[85vh] overflow-y-auto sm:max-w-2xl">
    <Dialog.Header>
      <Dialog.Title class="text-title-lg font-medium">Import guardrail profile</Dialog.Title>
      <Dialog.Description>
        This replaces the current guardrail configuration.
      </Dialog.Description>
    </Dialog.Header>

    {#if reviewing && parsed && diff}
      <div class="max-h-[62vh] space-y-4 overflow-y-auto pr-1">
        <GuardrailProfileDiff {diff} />
        {#if diff.removed.length > 0}
          <p class="text-caption text-destructive">
            {diff.removed.length} rule{diff.removed.length === 1 ? '' : 's'} will be removed.
          </p>
        {/if}
        {#if enforcingRuleCount > 0}
          <p class="text-caption text-warning">
            {enforcingRuleCount} rule{enforcingRuleCount === 1 ? '' : 's'} will block or rewrite
            matching traffic immediately.
          </p>
        {/if}
        {#if missingModelRules.length > 0}
          <p class="text-caption text-warning">
            {missingModelRules.length} rule{missingModelRules.length === 1 ? '' : 's'} reference a
            checker model that is not available in this project.
          </p>
        {/if}
        {#if applyError}
          <p class="text-caption text-destructive">{applyError}</p>
        {/if}
      </div>
      <Dialog.Footer class="flex-row items-center justify-between">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          class="gap-1 text-label"
          onclick={() => (reviewing = false)}
          disabled={applying}
        >
          <ChevronLeft class="size-3.5" />
          Back
        </Button>
        <Button
          type="button"
          size="sm"
          variant={diff.removed.length > 0 ? 'destructive' : 'default'}
          disabled={applying}
          onclick={() => void applyProfile()}
        >
          {applying ? 'Applying…' : 'Replace configuration'}
        </Button>
      </Dialog.Footer>
    {:else}
      <div class="space-y-4">
        <Segmented
          value={tab}
          options={[
            { value: 'upload', label: 'Upload file' },
            { value: 'paste', label: 'Paste JSON' },
          ]}
          ariaLabel="Import source"
          onValueChange={(value) => {
            if (value === 'upload' || value === 'paste') tab = value;
          }}
        />

        {#if tab === 'upload'}
          <button
            type="button"
            class="flex w-full cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border border-dashed px-4 py-10 text-center transition-colors {dragActive ? 'border-primary bg-primary/5' : 'border-border hover:bg-muted/40'}"
            onclick={() => fileInput?.click()}
            ondragover={(event) => {
              event.preventDefault();
              dragActive = true;
            }}
            ondragleave={() => (dragActive = false)}
            ondrop={handleDrop}
          >
            <FileUp class="size-5 text-muted-foreground" />
            <span class="text-label">{fileName || 'Drop a JSON file here, or choose a file'}</span>
          </button>
          <input
            bind:this={fileInput}
            type="file"
            accept=".json,application/json"
            class="hidden"
            onchange={handleFileInput}
          />
        {:else}
          <Textarea
            value={text}
            oninput={(event) => setInput(event.currentTarget.value)}
            placeholder={profilePlaceholder}
            class="h-52 max-h-52 field-sizing-fixed overflow-y-auto font-mono text-caption"
            spellcheck={false}
          />
        {/if}

        {#if parseError}
          <p class="text-caption text-destructive">{parseError}</p>
        {:else if parsed}
          <p class="text-caption text-muted-foreground">
            {parsed.rules.length} rule{parsed.rules.length === 1 ? '' : 's'}
            {#if enforcingRuleCount > 0}
              · {enforcingRuleCount} enforcing
            {/if}
            {#if missingModelRules.length > 0}
              · {missingModelRules.length} model warning{missingModelRules.length === 1 ? '' : 's'}
            {/if}
          </p>
        {/if}
      </div>

      <Dialog.Footer>
        <Button type="button" variant="ghost" size="sm" class="text-label" onclick={closeDialog}>
          Cancel
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={!parsed}
          onclick={() => (reviewing = true)}
        >
          Review changes
        </Button>
      </Dialog.Footer>
    {/if}
  </Dialog.Content>
</Dialog.Root>
