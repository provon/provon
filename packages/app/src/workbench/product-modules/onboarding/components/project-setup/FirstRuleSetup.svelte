<script lang="ts">
  import { toast } from 'svelte-sonner';
  import Ban from '@lucide/svelte/icons/ban';
  import Check from '@lucide/svelte/icons/check';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import LoaderCircle from '@lucide/svelte/icons/loader-circle';
  import ShieldCheck from '@lucide/svelte/icons/shield-check';
  import { apiClient } from '$lib/api/browser-client';
  import { dryRunGatewayGuardrails } from '$lib/api/gateway';
  import { getRulesDocument, patchRule, type RulesDocument } from '$lib/api/rules';
  import { Button } from '$lib/components/ui/button';
  import { Input } from '$lib/components/ui/input';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import {
    configuredMaxEditDistance,
    existingWordTerms,
    firstRuleDryRunRules,
    firstRuleSample,
    firstWordListConfig,
    firstWordListRule,
    FIRST_RULE_TERM,
    FIRST_WORD_LIST_PLUGIN_ID,
    parsePolicyTerms,
  } from './first-rule';

  type EnforcementView = RulesDocument['enforcement'];
  type TestOutcome = 'blocked' | 'allowed' | 'error';

  const LOAD_ERROR_MESSAGE = 'Could not load the current rules.';

  let {
    projectId,
    compact = false,
    initialEnforcement,
    initialLoadError = null,
  }: {
    projectId: string;
    compact?: boolean;
    /** Initial enforcement view owned by the route/layout load; refetch only on retry. */
    initialEnforcement: EnforcementView | null;
    initialLoadError?: string | null;
  } = $props();

  let loading = $state(false);
  // Route data seeds the form once; the parent remounts this card per project.
  // svelte-ignore state_referenced_locally
  let loadError = $state<string | null>(initialLoadError);
  // svelte-ignore state_referenced_locally
  let enforcement = $state<EnforcementView | null>(initialEnforcement);
  let termsInput = $state(FIRST_RULE_TERM);
  let configured = $state(false);

  // svelte-ignore state_referenced_locally
  hydrateFromEnforcement(initialEnforcement);

  let saving = $state(false);
  let saveError = $state<string | null>(null);

  let testing = $state(false);
  let testOutcome = $state<TestOutcome | null>(null);
  let testMessage = $state<string | null>(null);

  const rulesHref = $derived(workspaceProjectRoutes.rules(projectId));
  const parsedTerms = $derived(parsePolicyTerms(termsInput));
  const termCount = $derived(parsedTerms.length);

  function hydrateFromEnforcement(current: EnforcementView | null): void {
    if (!current) return;
    const wordRule = firstWordListRule(current.rules);
    const terms = existingWordTerms(wordRule);
    if (terms.length > 0) {
      configured = wordRule?.enabled === true;
      termsInput = terms.join(', ');
    }
  }

  async function loadEnforcement(): Promise<void> {
    loading = true;
    loadError = null;
    try {
      const document = await getRulesDocument(apiClient.withProject(projectId));
      enforcement = document.enforcement;
      hydrateFromEnforcement(document.enforcement);
    } catch {
      loadError = LOAD_ERROR_MESSAGE;
    } finally {
      loading = false;
    }
  }

  async function saveRule(): Promise<void> {
    if (saving) return;
    if (parsedTerms.length === 0) {
      saveError = 'Enter at least one term to block.';
      return;
    }
    if (!enforcement) {
      saveError = LOAD_ERROR_MESSAGE;
      return;
    }
    saving = true;
    saveError = null;
    testOutcome = null;
    testMessage = null;
    const terms = parsedTerms;
    const wordRule = firstWordListRule(enforcement.rules);
    const maxEditDistance = configuredMaxEditDistance(wordRule);
    try {
      const config = firstWordListConfig(wordRule, terms);
      const result = await patchRule(apiClient.withProject(projectId), FIRST_WORD_LIST_PLUGIN_ID, {
        enabled: true,
        config,
      });
      enforcement = {
        ...enforcement,
        rules: enforcement.rules.map((rule) =>
          rule.id === result.rule.id ? (result.rule as typeof rule) : rule,
        ),
      };
      configured = true;
      toast.success('First rule enabled.');
      await runTest(terms[0]!, maxEditDistance);
    } catch (error) {
      saveError = error instanceof Error ? error.message : 'Could not save the rule.';
    } finally {
      saving = false;
    }
  }

  async function runTest(term: string, maxEditDistance: number): Promise<void> {
    testing = true;
    testOutcome = null;
    testMessage = null;
    const sample = firstRuleSample(term);
    try {
      // Evaluate the rule itself under enforce so the test answers whether the
      // term actually matches and the newly enabled block action stops it.
      const response = await dryRunGatewayGuardrails(apiClient.withProject(projectId), {
        direction: 'input',
        target: 'tool_call',
        toolName: sample.toolName,
        sample: sample.arguments,
        posture: 'enforce',
        guardrails: {
          rules: firstRuleDryRunRules([term], maxEditDistance),
        },
      });
      if (response.preview.outcome === 'blocked') {
        testOutcome = 'blocked';
        testMessage = `“${term}” is blocked before ${sample.toolName} runs.`;
      } else {
        testOutcome = 'allowed';
        testMessage = 'The sample was allowed. Check the term and try again.';
      }
    } catch (error) {
      testOutcome = 'error';
      testMessage = error instanceof Error ? error.message : 'The test could not run.';
    } finally {
      testing = false;
    }
  }

  function retest(): void {
    if (!enforcement || parsedTerms.length === 0 || testing) return;
    const wordRule = firstWordListRule(enforcement.rules);
    void runTest(parsedTerms[0]!, configuredMaxEditDistance(wordRule));
  }
</script>

<section class="first-rule" class:compact aria-labelledby="first-rule-title">
  <div class="flex items-start gap-3">
    <span class="icon-tile">
      <ShieldCheck class="size-4" />
    </span>
    <div class="min-w-0 flex-1">
      <h3 id="first-rule-title" class="text-body font-semibold text-foreground">
        {configured ? 'Your first rule is active' : 'Add one rule to block a term'}
      </h3>
      {#if !compact}
        <p class="mt-0.5 text-caption leading-relaxed text-muted-foreground">
          A deterministic rule — no model or provider key needed. Agents are stopped before the
          tool call runs.
        </p>
      {/if}
    </div>
    {#if configured}
      <span class="inline-flex shrink-0 items-center gap-1 rounded-full bg-success/10 px-2 py-0.5 text-caption font-medium text-success">
        <Check class="size-3" />
        Active
      </span>
    {/if}
  </div>

  {#if loading}
    <div class="mt-3 flex items-center gap-2 text-caption text-muted-foreground">
      <LoaderCircle class="size-3.5 animate-spin" />
      Loading rules…
    </div>
  {:else if loadError}
    <div class="mt-3 flex items-center justify-between gap-3 rounded-md bg-destructive/10 px-3 py-2 text-caption text-destructive">
      <span class="flex items-center gap-1.5"><CircleAlert class="size-3.5" />{loadError}</span>
      <Button variant="ghost" size="sm" class="h-7 px-2 text-caption" onclick={() => void loadEnforcement()}>
        Retry
      </Button>
    </div>
  {:else}
    <div class="mt-3 space-y-2">
      <label for="first-rule-terms" class="sr-only">Terms to block</label>
      <Input
        id="first-rule-terms"
        bind:value={termsInput}
        disabled={saving}
        placeholder="confidential, internal-only"
        class="h-9 rounded-md text-label shadow-none"
        onkeydown={(event) => {
          if (event.key === 'Enter') void saveRule();
        }}
      />
      <p class="text-caption leading-4 text-muted-foreground">
        {termCount > 0
          ? `${termCount} term${termCount === 1 ? '' : 's'} · matches tool arguments and messages`
          : 'Separate terms with commas.'}
      </p>

      {#if saveError}
        <p class="flex items-center gap-1.5 text-caption text-destructive" role="alert">
          <CircleAlert class="size-3.5 shrink-0" />{saveError}
        </p>
      {/if}

      <div class="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          class="h-9 gap-1.5 rounded-md text-label font-medium shadow-none"
          disabled={saving || termCount === 0}
          aria-busy={saving}
          onclick={() => void saveRule()}
        >
          {#if saving}
            <LoaderCircle class="size-3.5 animate-spin" />
            Saving…
          {:else if configured}
            <Check class="size-3.5" />
            Save changes
          {:else}
            <Ban class="size-3.5" />
            Create &amp; enable rule
          {/if}
        </Button>
        {#if configured && enforcement}
          <Button
            type="button"
            variant="outline"
            class="h-9 gap-1.5 rounded-md text-label shadow-none"
            disabled={testing || termCount === 0}
            onclick={retest}
          >
            {#if testing}
              <LoaderCircle class="size-3.5 animate-spin" />
              Testing…
            {:else}
              <ShieldCheck class="size-3.5" />
              Test a call
            {/if}
          </Button>
        {/if}
        <a
          href={rulesHref}
          class="ml-auto inline-flex items-center gap-0.5 text-caption font-medium text-primary no-underline hover:underline"
        >
          All rules
          <ChevronRight class="size-3" />
        </a>
      </div>

      {#if testing}
        <div class="flex items-center gap-2 rounded-md bg-muted/50 px-3 py-2 text-caption text-muted-foreground">
          <LoaderCircle class="size-3.5 animate-spin" />
          Checking a sample <code class="font-mono">send_email</code> call…
        </div>
      {:else if testOutcome}
        <div
          class="flex items-start gap-2 rounded-md px-3 py-2 text-caption leading-relaxed {testOutcome === 'blocked'
            ? 'bg-destructive/10 text-destructive'
            : testOutcome === 'allowed'
              ? 'bg-success/10 text-success'
              : 'bg-destructive/10 text-destructive'}"
          role="status"
        >
          {#if testOutcome === 'blocked'}
            <Ban class="mt-0.5 size-3.5 shrink-0" />
          {:else if testOutcome === 'allowed'}
            <ShieldCheck class="mt-0.5 size-3.5 shrink-0" />
          {:else}
            <CircleAlert class="mt-0.5 size-3.5 shrink-0" />
          {/if}
          <div class="min-w-0">
            <span>{testMessage}</span>
          </div>
        </div>
      {/if}
    </div>
  {/if}
</section>

<style>
  .first-rule {
    border: 1px solid var(--border);
    border-radius: 14px;
    background: var(--card);
    padding: 16px;
  }

  .first-rule.compact {
    padding: 12px;
    border-radius: 12px;
  }

  .icon-tile {
    display: inline-flex;
    size: 32px;
    flex-shrink: 0;
    align-items: center;
    justify-content: center;
    border-radius: var(--radius-md);
    background: color-mix(in oklab, var(--primary) 10%, var(--muted));
    color: var(--primary);
  }
</style>
