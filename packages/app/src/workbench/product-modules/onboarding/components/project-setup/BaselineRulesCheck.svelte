<script lang="ts">
  import Check from '@lucide/svelte/icons/check';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import KeyRound from '@lucide/svelte/icons/key-round';
  import LoaderCircle from '@lucide/svelte/icons/loader-circle';
  import ShieldCheck from '@lucide/svelte/icons/shield-check';
  import Wrench from '@lucide/svelte/icons/wrench';
  import { apiClient } from '$lib/api/browser-client';
  import { dryRunGatewayGuardrails } from '$lib/api/gateway';
  import { getRulesDocument, type RulesDocument } from '$lib/api/rules';
  import { Button } from '$lib/components/ui/button';
  import { page } from '$app/state';
  import { organizationSlugForProject, workspaceOrganizationRoutes } from '$lib/workspace/organization-routes';
  import type { WorkspaceSummary } from '@provon/api/workbench/api-types';
  import {
    BASELINE_RULES,
    baselineCheckOutcome,
    baselineCheckRequest,
    baselineRuleActive,
    type BaselineCheckOutcome,
    type BaselineRuleId,
  } from './baseline-rules';

  type GuardrailsView = RulesDocument['enforce'];

  const LOAD_ERROR_MESSAGE = 'Could not load the current rules.';

  let {
    projectId,
    initialGuardrails,
    initialLoadError = null,
    onVerifiedChange,
  }: {
    projectId: string;
    /** Initial guardrails view owned by the route load; refetch only on retry. */
    initialGuardrails: GuardrailsView | null;
    initialLoadError?: string | null;
    /** Lets onboarding reveal its completion state once every baseline check blocks. */
    onVerifiedChange?: (verified: boolean) => void;
  } = $props();

  let loading = $state(false);
  // Route data seeds the card once; the parent remounts it per project.
  // svelte-ignore state_referenced_locally
  let loadError = $state<string | null>(initialLoadError);
  // svelte-ignore state_referenced_locally
  let guardrails = $state<GuardrailsView | null>(initialGuardrails);

  let running = $state(false);
  let checkError = $state<string | null>(null);
  let outcomes = $state<Partial<Record<BaselineRuleId, BaselineCheckOutcome>> | null>(null);

  const organizationSlug = $derived(
    organizationSlugForProject(
      (page.data as { workspace?: WorkspaceSummary | null }).workspace,
      projectId,
    ),
  );
  const rulesHref = $derived(
    organizationSlug ? workspaceOrganizationRoutes.rules(organizationSlug) : null,
  );
  const entries = $derived(
    BASELINE_RULES.map((rule) => ({
      rule,
      active: baselineRuleActive(guardrails?.rules, rule),
    })),
  );
  const allActive = $derived(entries.every((entry) => entry.active));
  const verified = $derived.by(() => {
    const current = outcomes;
    return current !== null && BASELINE_RULES.every((rule) => current[rule.id] === 'blocked');
  });

  async function loadGuardrails(): Promise<void> {
    loading = true;
    loadError = null;
    try {
      const document = await getRulesDocument(apiClient.withProject(projectId));
      guardrails = document.enforce;
      outcomes = null;
      checkError = null;
      onVerifiedChange?.(false);
    } catch {
      loadError = LOAD_ERROR_MESSAGE;
    } finally {
      loading = false;
    }
  }

  async function runCheck(): Promise<void> {
    if (running || !guardrails) return;
    running = true;
    checkError = null;
    outcomes = null;
    onVerifiedChange?.(false);
    try {
      const client = apiClient.withProject(projectId);
      const next: Partial<Record<BaselineRuleId, BaselineCheckOutcome>> = {};
      for (const definition of BASELINE_RULES) {
        const response = await dryRunGatewayGuardrails(client, baselineCheckRequest(definition));
        next[definition.id] = baselineCheckOutcome(response.results, definition.pluginId);
      }
      outcomes = next;
      onVerifiedChange?.(
        BASELINE_RULES.every((definition) => next[definition.id] === 'blocked'),
      );
    } catch (error) {
      checkError = error instanceof Error ? error.message : 'Could not run the check.';
    } finally {
      running = false;
    }
  }
</script>

<section class="baseline-rules" aria-labelledby="baseline-rules-title">
  <div class="flex items-center gap-3">
    <span class="icon-tile">
      <ShieldCheck class="size-4" />
    </span>
    <div class="min-w-0 flex-1">
      <h3 id="baseline-rules-title" class="text-body font-medium text-foreground">
        Baseline protection
      </h3>
    </div>
    {#if allActive}
      <span
        class="inline-flex shrink-0 items-center gap-1 rounded-full bg-success/10 px-2 py-0.5 text-caption font-medium text-success"
      >
        <Check class="size-3" />
        Active
      </span>
    {:else}
      <span
        class="inline-flex shrink-0 items-center gap-1 rounded-full bg-warning/10 px-2 py-0.5 text-caption font-medium text-warning"
      >
        <CircleAlert class="size-3" />
        Needs attention
      </span>
    {/if}
  </div>

  {#if loading}
    <div class="mt-3 flex items-center gap-2 text-caption text-muted-foreground">
      <LoaderCircle class="size-3.5 animate-spin" />
      Loading rules…
    </div>
  {:else if loadError}
    <div
      class="mt-3 flex items-center justify-between gap-3 rounded-md bg-destructive/10 px-3 py-2 text-caption text-destructive"
    >
      <span class="flex items-center gap-1.5"><CircleAlert class="size-3.5" />{loadError}</span>
      <Button
        variant="ghost"
        size="sm"
        class="h-7 px-2 text-caption"
        onclick={() => void loadGuardrails()}
      >
        Retry
      </Button>
    </div>
  {:else}
    <ul class="mt-3 space-y-2">
      {#each entries as { rule, active } (rule.id)}
        {@const outcome = outcomes?.[rule.id] ?? null}
        <li class="rule-row">
          <span class="row-icon">
            {#if rule.id === 'secret-leak'}
              <KeyRound class="size-3.5" />
            {:else}
              <Wrench class="size-3.5" />
            {/if}
          </span>
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span class="text-label font-medium text-foreground">{rule.title}</span>
              {#if !active}
                <span class="text-caption font-medium text-warning">Not active</span>
              {/if}
            </div>
            <p class="mt-0.5 text-caption leading-4 text-muted-foreground">{rule.summary}</p>
            {#if outcome === 'blocked'}
              <p class="mt-1 flex items-start gap-1.5 text-caption text-success" role="status">
                <Check class="mt-0.5 size-3.5 shrink-0" />
                {rule.blockedMessage}
              </p>
            {:else if outcome === 'allowed'}
              <p class="mt-1 flex items-start gap-1.5 text-caption text-warning" role="status">
                <CircleAlert class="mt-0.5 size-3.5 shrink-0" />
                {active ? rule.allowedMessage : rule.notActiveMessage}
              </p>
            {:else if outcome === 'not_evaluated'}
              <p class="mt-1 flex items-start gap-1.5 text-caption text-muted-foreground" role="status">
                <CircleAlert class="mt-0.5 size-3.5 shrink-0" />
                The check could not evaluate this rule.
              </p>
            {/if}
          </div>
        </li>
      {/each}
    </ul>

    {#if checkError}
      <p class="mt-3 flex items-center gap-1.5 text-caption text-destructive" role="alert">
        <CircleAlert class="size-3.5 shrink-0" />{checkError}
      </p>
    {/if}

    <div class="mt-3 flex flex-wrap items-center gap-2">
      {#if !verified}
        <Button
          type="button"
          class="h-9 gap-1.5 text-label font-medium shadow-none"
          disabled={running || loading || !guardrails}
          aria-busy={running}
          onclick={() => void runCheck()}
        >
          {#if running}
            <LoaderCircle class="size-3.5 animate-spin" />
            Checking…
          {:else if outcomes}
            <ShieldCheck class="size-3.5" />
            Run check again
          {:else}
            <ShieldCheck class="size-3.5" />
            Run check
          {/if}
        </Button>
      {/if}
      {#if rulesHref}
        <a
          href={rulesHref}
          class="ml-auto inline-flex items-center gap-0.5 text-caption font-medium text-primary no-underline hover:underline"
        >
          All rules
          <ChevronRight class="size-3" />
        </a>
      {/if}
    </div>
  {/if}
</section>

<style>
  .baseline-rules {
    border: 1px solid color-mix(in oklab, var(--border) 60%, transparent);
    border-radius: var(--radius-2xl);
    background: var(--card);
    padding: 16px;
  }

  .icon-tile {
    display: inline-flex;
    width: 36px;
    height: 36px;
    flex-shrink: 0;
    align-items: center;
    justify-content: center;
    border-radius: var(--radius-lg);
    background: var(--muted);
    color: var(--muted-foreground);
  }

  .rule-row {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    border: 1px solid color-mix(in oklab, var(--border) 60%, transparent);
    border-radius: var(--radius-lg);
    padding: 10px 12px;
  }

  .row-icon {
    display: inline-flex;
    width: 28px;
    height: 28px;
    flex-shrink: 0;
    align-items: center;
    justify-content: center;
    border-radius: var(--radius-md);
    background: var(--muted);
    color: var(--muted-foreground);
  }
</style>
