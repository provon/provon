<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import { Switch } from '$lib/components/ui/switch';
  import { cn } from '$lib/utils';
  import type { GatewayTraceCaptureMode } from '@provon/gateway/telemetry/trace-capture';
  import {
    GUARDRAIL_EVIDENCE_ACTIONS,
    type GuardrailEvidenceAction,
    type GuardrailEvidenceCaptureConfig,
  } from '@provon/guardrails/evidence-capture';
  import Ban from '@lucide/svelte/icons/ban';
  import Bot from '@lucide/svelte/icons/bot';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import Eye from '@lucide/svelte/icons/eye';
  import Hand from '@lucide/svelte/icons/hand';
  import LoaderCircle from '@lucide/svelte/icons/loader-circle';
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
  import WandSparkles from '@lucide/svelte/icons/wand-sparkles';
  import X from '@lucide/svelte/icons/x';

  let {
    value,
    globalMode = 'filtered',
    submitting = false,
    onSave,
    onClose,
  }: {
    /** Persisted guardrail evidence policy. The drawer is fully controlled by it. */
    value: GuardrailEvidenceCaptureConfig;
    /** Read-only global scope from the observability slice; off/all override this policy. */
    globalMode?: GatewayTraceCaptureMode;
    submitting?: boolean;
    onSave: (next: GuardrailEvidenceCaptureConfig) => void | Promise<unknown>;
    onClose: () => void;
  } = $props();

  interface ActionMeta {
    action: GuardrailEvidenceAction;
    label: string;
    description: string;
    icon: typeof Ban;
  }

  const actionMeta: readonly ActionMeta[] = [
    {
      action: 'block',
      label: 'Blocks',
      description: 'Requests stopped by an Enforce-mode guardrail.',
      icon: Ban,
    },
    {
      action: 'ask',
      label: 'Ask for approval',
      description: 'Requests held for a human approval decision.',
      icon: Hand,
    },
    {
      action: 'audit',
      label: 'Audit hits',
      description: 'Matches detected and logged in Audit mode but allowed through.',
      icon: Eye,
    },
    {
      action: 'transform',
      label: 'Transforms',
      description: 'Requests rewritten or redacted by a guardrail.',
      icon: WandSparkles,
    },
  ];

  interface EvidencePreset {
    id: string;
    label: string;
    actions: readonly GuardrailEvidenceAction[];
  }

  const presets: readonly EvidencePreset[] = [
    { id: 'all-events', label: 'All guardrail events', actions: [...GUARDRAIL_EVIDENCE_ACTIONS] },
    { id: 'high-risk', label: 'Ask + block', actions: ['block', 'ask'] },
    { id: 'blocks', label: 'Blocks only', actions: ['block'] },
    { id: 'ask', label: 'Ask only', actions: ['ask'] },
    { id: 'audit', label: 'Audit only', actions: ['audit'] },
  ];

  function sameActions(a: readonly string[], b: readonly string[]): boolean {
    return a.length === b.length && b.every((action) => a.includes(action));
  }

  const activePresetId = $derived(
    presets.find((preset) => sameActions(value.actions, preset.actions))?.id ?? null,
  );

  function toggleAction(action: GuardrailEvidenceAction): void {
    const selected = new Set(value.actions);
    if (selected.has(action)) selected.delete(action);
    else selected.add(action);
    const actions = GUARDRAIL_EVIDENCE_ACTIONS.filter((candidate) => selected.has(candidate));
    void onSave({ ...value, actions });
  }

  function applyPreset(preset: EvidencePreset): void {
    void onSave({ ...value, actions: [...preset.actions] });
  }

  function setIncludeFailed(checked: boolean): void {
    void onSave({ ...value, includeFailed: checked });
  }

  function setIncludeModelReviews(checked: boolean): void {
    void onSave({ ...value, includeModelReviews: checked });
  }
</script>

<div class="flex h-full min-h-0 flex-col bg-card">
  <header class="flex h-14 shrink-0 items-center gap-2 border-b border-border/60 px-5">
    <h2 class="min-w-0 flex-1 truncate text-title-lg font-medium">Guardrail evidence</h2>
    {#if submitting}
      <LoaderCircle class="size-4 shrink-0 animate-spin text-muted-foreground" aria-label="Saving capture settings" />
    {/if}
    <Button
      variant="ghost"
      size="icon-sm"
      class="text-muted-foreground hover:text-foreground"
      onclick={onClose}
      aria-label="Close guardrail capture settings"
    >
      <X class="size-3.5" />
    </Button>
  </header>

  <div class="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-5 pb-6 pt-4">
    <p class="text-label leading-relaxed text-muted-foreground">
      Choose which guardrail decisions are retained as evidence in Traces and Findings. A request is
      kept when any of its decisions matches a selected action.
    </p>

    {#if globalMode === 'all'}
      <div
        class="flex items-start gap-3 rounded-xl border border-primary/25 bg-primary/5 p-3.5"
        role="status"
      >
        <CircleAlert class="mt-0.5 size-4 shrink-0 text-primary" />
        <div class="min-w-0 flex-1">
          <p class="text-label font-medium">Every request is currently captured</p>
          <p class="mt-0.5 text-caption leading-snug text-muted-foreground">
            The global capture scope is All, so these evidence rules are overridden.
          </p>
        </div>
      </div>
    {:else if globalMode === 'off'}
      <div
        class="flex items-start gap-3 rounded-xl border border-warning/30 bg-warning-muted/40 p-3.5"
        role="status"
      >
        <TriangleAlert class="mt-0.5 size-4 shrink-0 text-warning" />
        <div class="min-w-0 flex-1">
          <p class="text-label font-medium">Capture is off — no new evidence</p>
          <p class="mt-0.5 text-caption leading-snug text-muted-foreground">
            The global capture switch stops every request trace. The policy below applies once
            capture is back in filtered or all scope.
          </p>
        </div>
      </div>
    {/if}

    <section class="flex flex-col gap-2" aria-label="Evidence presets">
      <h3 class="px-1 text-caption font-medium uppercase tracking-wide text-muted-foreground">
        Presets
      </h3>
      <div class="flex flex-wrap gap-1.5">
        {#each presets as preset (preset.id)}
          <button
            type="button"
            class={cn(
              'h-7 rounded-full border px-3 text-caption font-medium transition-colors',
              activePresetId === preset.id
                ? 'border-primary/40 bg-primary/10 text-primary'
                : 'border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground',
            )}
            aria-pressed={activePresetId === preset.id}
            disabled={submitting}
            onclick={() => applyPreset(preset)}
          >
            {preset.label}
          </button>
        {/each}
        {#if activePresetId === null}
          <span
            class="inline-flex h-7 items-center rounded-full border border-primary/40 bg-primary/10 px-3 text-caption font-medium text-primary"
            aria-current="true"
          >
            Custom
          </span>
        {/if}
      </div>
    </section>

    <section class="flex flex-col gap-1" aria-label="Guardrail decisions">
      <h3 class="px-1 text-caption font-medium uppercase tracking-wide text-muted-foreground">
        Guardrail decisions
      </h3>
      {#each actionMeta as row (row.action)}
        {@const Icon = row.icon}
        <div class="flex items-start gap-3 rounded-xl px-2 py-2.5 hover:bg-muted/50">
          <span class="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
            <Icon class="size-4" />
          </span>
          <div class="min-w-0 flex-1">
            <p class="text-subhead font-medium leading-tight">{row.label}</p>
            <p class="mt-0.5 text-caption leading-snug text-muted-foreground">{row.description}</p>
          </div>
          <Switch
            checked={value.actions.includes(row.action)}
            disabled={submitting}
            size="sm"
            aria-label={`Capture ${row.label.toLowerCase()}`}
            onCheckedChange={() => toggleAction(row.action)}
          />
        </div>
      {/each}
    </section>

    <section class="flex flex-col gap-1" aria-label="Supporting evidence">
      <h3 class="px-1 text-caption font-medium uppercase tracking-wide text-muted-foreground">
        Supporting evidence
      </h3>
      <div class="flex items-start gap-3 rounded-xl px-2 py-2.5 hover:bg-muted/50">
        <span class="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
          <CircleAlert class="size-4" />
        </span>
        <div class="min-w-0 flex-1">
          <p class="text-subhead font-medium leading-tight">Failed exchanges</p>
          <p class="mt-0.5 text-caption leading-snug text-muted-foreground">
            Also retain responses with status 4xx/5xx or an upstream error.
          </p>
        </div>
        <Switch
          checked={value.includeFailed}
          disabled={submitting}
          size="sm"
          aria-label="Capture failed exchanges"
          onCheckedChange={setIncludeFailed}
        />
      </div>
      <div class="flex items-start gap-3 rounded-xl px-2 py-2.5 hover:bg-muted/50">
        <span class="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
          <Bot class="size-4" />
        </span>
        <div class="min-w-0 flex-1">
          <p class="text-subhead font-medium leading-tight">Model-review calls</p>
          <p class="mt-0.5 text-caption leading-snug text-muted-foreground">
            Attach semantic-checker, action-authorization and output-review calls as child spans of
            the retained request.
          </p>
        </div>
        <Switch
          checked={value.includeModelReviews}
          disabled={submitting}
          size="sm"
          aria-label="Include model-review calls"
          onCheckedChange={setIncludeModelReviews}
        />
      </div>
    </section>

    <p class="mt-auto border-t border-border/60 pt-3 text-caption leading-relaxed text-muted-foreground">
      Applies to model requests routed through the Provon Gateway. Agent hooks, SDK and DSH
      uploads are governed separately. Changes save automatically.
    </p>
  </div>
</div>
