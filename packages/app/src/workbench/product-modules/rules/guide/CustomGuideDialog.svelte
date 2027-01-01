<script lang="ts">
  import * as Dialog from '$lib/components/ui/dialog';
  import { Button } from '$lib/components/ui/button';
  import { Input } from '$lib/components/ui/input';
  import { Label } from '$lib/components/ui/label';
  import TagInput from '../controls/TagInput.svelte';
  import type { CreateGuidePatch } from '$lib/api/rules';

  let {
    open,
    onClose,
    onCreate,
  }: {
    open: boolean;
    onClose: () => void;
    onCreate: (configuration: CreateGuidePatch['configuration']) => Promise<boolean>;
  } = $props();

  let title = $state('');
  let instruction = $state('');
  let includeText = $state('');
  let excludeText = $state('');
  let saving = $state(false);
  let error = $state<string | null>(null);

  function splitLines(text: string): string[] {
    return text
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
  }

  async function submit(): Promise<void> {
    if (!title.trim()) {
      error = 'Enter a guide title.';
      return;
    }
    if (!instruction.trim()) {
      error = 'Enter guide instructions.';
      return;
    }
    saving = true;
    error = null;
    try {
      const created = await onCreate({
        title: title.trim(),
        instruction: instruction.trim(),
        include: splitLines(includeText),
        exclude: splitLines(excludeText),
      });
      if (created) {
        title = '';
        instruction = '';
        includeText = '';
        excludeText = '';
      }
    } finally {
      saving = false;
    }
  }
</script>

<Dialog.Root {open} onOpenChange={(next) => !next && onClose()}>
  <Dialog.Content class="z-(--z-popover) w-[min(520px,calc(100vw-32px))] max-w-none">
    <Dialog.Header>
      <Dialog.Title class="text-title font-medium">New guide</Dialog.Title>
      <Dialog.Description class="text-label text-muted-foreground">
        Add a guide for agents working in this organization. It is delivered as context and skill
        alongside the built-in guides.
      </Dialog.Description>
    </Dialog.Header>
    <div class="grid gap-4 py-2">
      <div class="space-y-1.5">
        <Label for="custom-guide-title" class="text-caption font-medium text-foreground">
          Title
        </Label>
        <Input
          id="custom-guide-title"
          class="h-8"
          placeholder="Release notes"
          value={title}
          disabled={saving}
          oninput={(event) => (title = event.currentTarget.value)}
        />
      </div>
      <div class="space-y-1.5">
        <Label for="custom-guide-instruction" class="text-caption font-medium text-foreground">
          Instructions
        </Label>
        <textarea
          id="custom-guide-instruction"
          class="min-h-24 w-full rounded-md border border-input bg-card px-3 py-2 text-caption text-foreground"
          placeholder="Describe the practice the agent should follow."
          value={instruction}
          disabled={saving}
          oninput={(event) => (instruction = event.currentTarget.value)}
        ></textarea>
      </div>
      <div class="space-y-1.5">
        <Label for="custom-guide-include" class="text-caption font-medium text-foreground">
          Files this guide applies to
        </Label>
        <TagInput
          id="custom-guide-include"
          ariaLabel="Glob patterns to include"
          placeholder="docs/**/*.md — press Enter"
          value={splitLines(includeText)}
          disabled={saving}
          onChange={(tags) => (includeText = tags.join('\n'))}
        />
      </div>
      <div class="space-y-1.5">
        <Label for="custom-guide-exclude" class="text-caption font-medium text-foreground">
          Excluded files
        </Label>
        <TagInput
          id="custom-guide-exclude"
          ariaLabel="Glob patterns to exclude"
          placeholder="docs/internal/** — press Enter"
          value={splitLines(excludeText)}
          disabled={saving}
          onChange={(tags) => (excludeText = tags.join('\n'))}
        />
      </div>
      {#if error}
        <p class="text-micro text-destructive">{error}</p>
      {/if}
    </div>
    <Dialog.Footer>
      <Button variant="outline" onclick={onClose} disabled={saving}>Cancel</Button>
      <Button onclick={() => void submit()} disabled={saving}>
        {saving ? 'Creating…' : 'Create guide'}
      </Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
