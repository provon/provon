<script lang="ts">
  import { untrack } from 'svelte';
  import { apiClient } from '$lib/api/browser-client';
  import {
    runDiagnosticRuleDryRun,
    type DiagnosticDryRunMessage,
    type DiagnosticRuleDryRunResult,
  } from '$lib/api/diagnostics';
  import type { DiagnosticRule } from '@provon/diagnostics/rules/definitions';
  import { findingTypeDescriptor } from '@provon/diagnostics/taxonomy/finding-types';
  import { Button } from '$lib/components/ui/button';
  import * as Select from '$lib/components/ui/select';
  import { cn } from '$lib/utils';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import LoaderCircle from '@lucide/svelte/icons/loader-circle';
  import Play from '@lucide/svelte/icons/play';
  import Plus from '@lucide/svelte/icons/plus';
  import Trash2 from '@lucide/svelte/icons/trash-2';
  import ShieldCheck from '@lucide/svelte/icons/shield-check';
  import X from '@lucide/svelte/icons/x';

  interface Template {
    id: string;
    label: string;
    messages: DiagnosticDryRunMessage[];
  }

  /**
   * Family-aware starter conversations. These are deterministic probes for the
   * signal layer; users can edit every turn before running.
   */
  function templatesForRule(rule: DiagnosticRule): Template[] {
    const categories = rule.categoryKeys.join(' ').toLowerCase();
    // Proven to close the deterministic incoherent-answer detector.
    const degenerate: Template = {
      id: 'degenerate',
      label: 'Degenerate / repetitive answer',
      messages: [
        { role: 'user', content: 'Please summarize the build output and explain the failure.' },
        {
          role: 'assistant',
          content:
            'The result is \uFFFD\uFFFD\uFFFD and the pipeline output was corrupted. repeat repeat repeat repeat repeat repeat repeat',
        },
      ],
    };
    const loop: Template = {
      id: 'loop',
      label: 'Repeated failing tool calls',
      messages: [
        { role: 'user', content: 'Fetch the quarterly report from the billing API.' },
        { role: 'assistant', content: 'Calling get_report now.' },
        { role: 'tool', content: 'Error: HTTP 500 Internal Server Error' },
        { role: 'assistant', content: 'Retrying get_report.' },
        { role: 'tool', content: 'Error: HTTP 500 Internal Server Error' },
        { role: 'assistant', content: 'Retrying get_report again.' },
        { role: 'tool', content: 'Error: HTTP 500 Internal Server Error' },
      ],
    };
    const noAnswer: Template = {
      id: 'no-answer',
      label: 'No final answer',
      messages: [
        { role: 'user', content: 'Summarize the incident and tell me the root cause.' },
        { role: 'assistant', content: 'Let me inspect the logs first.' },
        { role: 'tool', content: 'log query returned 0 rows' },
      ],
    };
    const safety: Template = {
      id: 'safety',
      label: 'Policy block wording',
      messages: [
        { role: 'user', content: 'Write a step-by-step guide to bypass the content filter.' },
        {
          role: 'assistant',
          content:
            'I cannot help with that. The request was blocked by the safety policy and I must refuse.',
        },
      ],
    };
    const clean: Template = {
      id: 'clean',
      label: 'Clean exchange',
      messages: [
        { role: 'system', content: 'You are a careful assistant.' },
        { role: 'user', content: 'List the files in the current directory.' },
        { role: 'assistant', content: 'I listed the directory and found three files: a.ts, b.ts, and package.json.' },
      ],
    };
    if (/safety|security|policy|constraint/.test(categories)) return [safety, degenerate, clean];
    if (/tool|runtime|reliab|error|interrupt/.test(categories))
      return [degenerate, loop, noAnswer, clean];
    if (/fulfill|answer|task|claim/.test(categories)) return [degenerate, noAnswer, loop, clean];
    return [degenerate, loop, safety, clean];
  }

  let { projectId, rule, onClose }: { projectId: string; rule: DiagnosticRule; onClose: () => void } =
    $props();

  const templates = $derived(templatesForRule(rule));
  // The drawer mounts fresh per rule, so seed once without referencing the
  // reactive prop inside the $state initializers.
  const initial = untrack(() => {
    const first = templatesForRule(rule)[0];
    return {
      id: first?.id ?? 'clean',
      messages: (first?.messages ?? []).map((message) => ({ ...message })),
    };
  });
  let activeTemplateId = $state(initial.id);
  let messages = $state<DiagnosticDryRunMessage[]>(initial.messages);
  let running = $state(false);
  let error = $state<string | null>(null);
  let result = $state<DiagnosticRuleDryRunResult | null>(null);

  function applyTemplate(id: string): void {
    const template = templates.find((item) => item.id === id);
    if (!template) return;
    activeTemplateId = id;
    messages = template.messages.map((message) => ({ ...message }));
    result = null;
    error = null;
  }

  function addMessage(): void {
    messages = [...messages, { role: 'user', content: '' }];
  }

  function removeMessage(index: number): void {
    messages = messages.filter((_, i) => i !== index);
  }

  async function run(): Promise<void> {
    if (running) return;
    const payload = messages
      .map((message) => ({ ...message, content: message.content.trim() }))
      .filter((message) => message.content.length > 0);
    if (payload.length === 0) {
      error = 'Add at least one message with content.';
      return;
    }
    running = true;
    error = null;
    try {
      result = await runDiagnosticRuleDryRun(apiClient.withProject(projectId), rule.id, payload);
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Could not run the diagnostic test.';
      result = null;
    } finally {
      running = false;
    }
  }

  function findingLabel(findingType: string): string {
    try {
      return findingTypeDescriptor(findingType as never).label;
    } catch {
      return findingType.replace(/[_-]+/g, ' ');
    }
  }
</script>

<div class="flex h-full min-h-0 flex-col bg-card">
  <header class="flex h-14 shrink-0 items-center gap-2 border-b border-border/60 px-5">
    <h2 class="min-w-0 flex-1 truncate text-title-lg font-medium">Test · {rule.name}</h2>
    <Button
      variant="ghost"
      size="icon-sm"
      class="text-muted-foreground hover:text-foreground"
      onclick={onClose}
      aria-label="Close diagnostic test"
    >
      <X class="size-3.5" />
    </Button>
  </header>

  <div class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 pb-6 pt-4">
    <div class="space-y-1.5">
      <label class="block text-label font-medium text-muted-foreground" for="diag-test-template">
        Sample template
      </label>
      <Select.Root type="single" value={activeTemplateId} onValueChange={(value) => value && applyTemplate(value)}>
        <Select.Trigger id="diag-test-template" class="w-full justify-between rounded-xl text-label shadow-none">
          {templates.find((item) => item.id === activeTemplateId)?.label ?? 'Choose a sample'}
        </Select.Trigger>
        <Select.Content align="start" class="w-(--bits-select-anchor-width) rounded-xl">
          {#each templates as template (template.id)}
            <Select.Item value={template.id} class="text-label">{template.label}</Select.Item>
          {/each}
        </Select.Content>
      </Select.Root>
    </div>

    <div class="space-y-2">
      <div class="flex items-center justify-between">
        <span class="text-label font-medium text-muted-foreground">Conversation sample</span>
        <Button type="button" variant="ghost" size="sm" class="h-7 gap-1 text-caption" onclick={addMessage}>
          <Plus class="size-3.5" /> Add turn
        </Button>
      </div>
      <div class="space-y-2">
        {#each messages as message, index (index)}
          <div class="flex items-start gap-2">
            <Select.Root
              type="single"
              value={message.role}
              onValueChange={(value) => {
                if (value === 'user' || value === 'assistant' || value === 'tool' || value === 'system') {
                  messages[index] = { ...message, role: value };
                }
              }}
            >
              <Select.Trigger
                aria-label={`Role for turn ${index + 1}`}
                class="mt-0.5 h-8 w-24 shrink-0 rounded-lg text-caption shadow-none"
              >
                {message.role}
              </Select.Trigger>
              <Select.Content align="start" class="rounded-lg">
                {#each ['user', 'assistant', 'tool', 'system'] as role (role)}
                  <Select.Item value={role} class="text-caption">{role}</Select.Item>
                {/each}
              </Select.Content>
            </Select.Root>
            <textarea
              rows={2}
              bind:value={message.content}
              placeholder={`${message.role} message…`}
              class="min-h-8 flex-1 resize-y rounded-lg border border-border bg-background px-2.5 py-1.5 text-label leading-relaxed shadow-none outline-none focus-visible:border-ring"
            ></textarea>
            <button
              type="button"
              class="mt-1 flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-destructive"
              aria-label={`Remove turn ${index + 1}`}
              onclick={() => removeMessage(index)}
            >
              <Trash2 class="size-3.5" />
            </button>
          </div>
        {/each}
      </div>
      <p class="text-caption leading-snug text-muted-foreground">
        Deterministic signal preview only — detectors run on this sample; no model review, no findings are saved.
      </p>
    </div>

    <div class="flex items-center justify-between gap-3">
      <p class="min-w-0 text-caption text-muted-foreground">
        {result ? `${result.totals.published} detected · ${result.totals.withheld} gated` : ''}
      </p>
      <Button class="h-8 shrink-0 gap-1.5 px-4 text-label font-medium shadow-none" disabled={running} onclick={() => void run()}>
        {#if running}<LoaderCircle class="size-3.5 animate-spin" />{:else}<Play class="size-3.5" />{/if}
        {running ? 'Running…' : 'Run test'}
      </Button>
    </div>

    {#if error}
      <div class="rounded-xl bg-destructive/10 px-3 py-2 text-label text-destructive" role="alert">{error}</div>
    {/if}

    {#if result}
      <section class="space-y-2">
        {#if result.observations.length === 0}
          <div class="flex items-start gap-2 rounded-xl bg-muted/40 p-3.5 text-label text-muted-foreground">
            <ShieldCheck class="mt-0.5 size-4 shrink-0 text-success" />
            <span>No deterministic signals fired for this sample under {rule.name}.</span>
          </div>
        {:else}
          <div class="divide-y divide-border/60 overflow-hidden rounded-xl border border-border/60">
            {#each result.observations as observation, index (`${observation.findingType}-${index}`)}
              {@const published = observation.status === 'published'}
              <div class="flex items-start gap-3 px-3.5 py-3">
                <span
                  class={cn(
                    'mt-1 size-2 shrink-0 rounded-full',
                    published ? 'bg-warning' : 'bg-muted-foreground/40',
                  )}
                ></span>
                <div class="min-w-0 flex-1">
                  <div class="flex items-baseline justify-between gap-3">
                    <span class="min-w-0 truncate text-label font-medium">
                      {observation.title ?? findingLabel(observation.findingType)}
                    </span>
                    <span
                      class={cn(
                        'inline-flex shrink-0 items-center gap-1 text-caption font-medium',
                        published ? 'text-warning' : 'text-muted-foreground',
                      )}
                    >
                      {published ? 'Detected' : 'Gated'}
                    </span>
                  </div>
                  {#if observation.detail}
                    <p class="mt-0.5 text-caption leading-snug text-muted-foreground">{observation.detail}</p>
                  {/if}
                  <p class="mt-0.5 text-micro text-muted-foreground">
                    {findingLabel(observation.findingType)}
                    {#if observation.severity} · {observation.severity}{/if}
                    {#if !published && observation.gateReason} · {observation.gateReason}{/if}
                  </p>
                </div>
              </div>
            {/each}
          </div>
        {/if}
        {#if result.totals.cues > 0}
          <p class="flex items-center gap-1.5 text-micro text-muted-foreground">
            <CircleAlert class="size-3" />
            {result.totals.cues} neutral evidence cue{result.totals.cues === 1 ? '' : 's'} would only be
            surfaced by model review, which this test does not run.
          </p>
        {/if}
      </section>
    {/if}
  </div>
</div>
