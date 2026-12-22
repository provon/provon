<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import type { FindingView } from '@provon/diagnostics/findings/views';
  import type { WorkspaceProject } from '@provon/api/workbench/api-types';
  import type { FindingSeverity } from '@provon/diagnostics/types';
  import type { RulesDocument } from '$lib/api/rules';
  import ArrowRight from '@lucide/svelte/icons/arrow-right';
  import Activity from '@lucide/svelte/icons/activity';
  import Building2 from '@lucide/svelte/icons/building-2';
  import Check from '@lucide/svelte/icons/check';
  import CircleCheck from '@lucide/svelte/icons/circle-check';
  import FolderKanban from '@lucide/svelte/icons/folder-kanban';
  import Info from '@lucide/svelte/icons/info';
  import LoaderCircle from '@lucide/svelte/icons/loader-circle';
  import ScanSearch from '@lucide/svelte/icons/scan-search';
  import ShieldCheck from '@lucide/svelte/icons/shield-check';
  import { apiClient } from '$lib/api/browser-client';
  import {
    discoverLatestFindings,
    waitForDiagnosticRun,
    type FindingDiscoveryResult,
  } from '$lib/api/diagnostics';
  import { ApiError } from '$lib/api/errors';
  import { provisionWorkspace } from '$lib/api/workspace';
  import BrandLockup from '$lib/components/brand/BrandLockup.svelte';
  import EntryPageLayout from '$lib/components/shell/EntryPageLayout.svelte';
  import * as Alert from '$lib/components/ui/alert';
  import { Badge } from '$lib/components/ui/badge';
  import { Button } from '$lib/components/ui/button';
  import { Input } from '$lib/components/ui/input';
  import ConnectSetup from '../../components/ConnectSetup.svelte';
  import FirstRuleSetup from '../../components/project-setup/FirstRuleSetup.svelte';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import {
    forgetProvisionedApiKeys,
    provisionedApiKeyFor,
    rememberProvisionedApiKey,
  } from '../../provisioned-api-key';
  import { navigateAfterWorkspaceProvision } from '../../workspace-provision-navigation';
  import { resolvePostProvisionDestination } from '../../post-provision-destination';

  type WorkspaceStageData = {
    stage: 'workspace';
    organizationName: string;
    organizationNamePlaceholder: string;
    projectName: string;
    projectNamePlaceholder: string;
    postProvisionRedirect: string | null;
  };

  type ConnectStageData = {
    stage: 'connect';
    project: WorkspaceProject;
    backHref: string;
    ruleHref: string;
    homeHref: string;
    gatewayBaseUrl: string;
    apiBaseUrl: string;
    postProvisionRedirect: string | null;
  };

  type RuleStageData = {
    stage: 'rule';
    project: WorkspaceProject;
    workspaceHref: string;
    backHref: string;
    discoverHref: string;
    homeHref: string;
    initialGuardrails: RulesDocument['guardrails'] | null;
    initialLoadError: string | null;
    postProvisionRedirect: string | null;
  };

  type DiscoverStageData = {
    stage: 'discover';
    project: WorkspaceProject;
    backHref: string;
    connectHref: string;
    homeHref: string;
    postProvisionRedirect: string | null;
  };

  type OnboardingData = WorkspaceStageData | ConnectStageData | RuleStageData | DiscoverStageData;

  let { data } = $props<{ data: OnboardingData }>();

  // Start with empty inputs so the server-provided placeholders are visible.
  // Live edits own the state; placeholders are used as fallbacks on submit.
  let organizationName = $state('');
  let projectName = $state('');
  let renderedStage = $state(untrack(() => data.stage));
  let discovering = $state(false);
  let discoveryController: AbortController | null = null;
  onDestroy(() => {
    discoveryController?.abort();
    forgetProvisionedApiKeys();
  });
  let discoveryResult = $state<FindingDiscoveryResult | null>(null);
  let discoveryError = $state<string | null>(null);
  let provisioning = $state(false);
  let provisionError = $state<string | null>(null);
  // Provisioning returns the plaintext key exactly once; it stays in module
  // memory for the Connect step instead of entering URL or history state.
  let provisionedApiKey = $state<string | null>(null);

  const steps = ['Workspace', 'Connect', 'Rule', 'Discover'] as const;
  const currentStep = $derived(
    data.stage === 'workspace'
      ? 1
      : data.stage === 'connect'
        ? 2
        : data.stage === 'rule'
          ? 3
          : 4,
  );
  const projectLive = $derived('project' in data ? Boolean(data.project.activatedAt) : false);
  const primaryFinding = $derived(discoveryResult?.findings[0] ?? null);

  function isStepComplete(step: (typeof steps)[number], stepNumber: number): boolean {
    if (currentStep <= stepNumber) return false;
    // Connecting an agent only counts once traffic has reached the project.
    if (step === 'Connect' && !projectLive) return false;
    return true;
  }

  // Align with the entry and dialog forms: standard h-9 height, text-body / text-subhead scale,
  // rounded-md border, and consistent focus ring. Left padding is pl-9 to accommodate
  // the leading icon nicely.
  const fieldInputClass =
    'h-11 pl-10 pr-3.5 text-body w-full rounded-lg border-border bg-card text-foreground shadow-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30';

  // SvelteKit reuses this page when only the onboarding query parameters change.
  $effect(() => {
    if (data.stage === renderedStage) return;
    discoveryController?.abort();
    discovering = false;
    renderedStage = data.stage;
    if (data.stage === 'workspace') {
      organizationName = '';
      projectName = '';
      provisionError = null;
    }
    discoveryResult = null;
    discoveryError = null;
  });

  // Hand the one-time key to the Connect step only; leaving that step drops it.
  $effect(() => {
    if (data.stage === 'connect') {
      provisionedApiKey = provisionedApiKeyFor(data.project.id);
      return;
    }
    provisionedApiKey = null;
    forgetProvisionedApiKeys();
  });

  function completedStepHref(step: (typeof steps)[number]): string | null {
    if (step === 'Workspace') {
      if (data.stage === 'connect') return data.backHref;
      if (data.stage === 'rule') return data.workspaceHref;
      return null;
    }
    if (step === 'Connect') {
      if (data.stage === 'rule') return data.backHref;
      if (data.stage === 'discover') return data.connectHref;
      return null;
    }
    if (step === 'Rule' && data.stage === 'discover') return data.backHref;
    return null;
  }

  async function findLatestFindings(projectId: string): Promise<void> {
    if (discovering) return;
    discovering = true;
    const controller = new AbortController();
    discoveryController = controller;
    discoveryError = null;
    discoveryResult = null;
    try {
      const client = apiClient.withProject(projectId);
      const submission = await discoverLatestFindings(client, controller.signal);
      const result = await waitForDiagnosticRun(client, submission, controller.signal);
      if (!controller.signal.aborted) discoveryResult = result;
    } catch (error) {
      if (controller.signal.aborted) return;
      if (
        error instanceof ApiError &&
        (error.code === 'DISCOVERY_CONVERSATION_NOT_FOUND' ||
          error.code === 'DISCOVERY_CONVERSATION_NOT_READY')
      ) {
        discoveryError = error.serverMessage ?? error.message;
      } else {
        discoveryError =
          error instanceof Error ? error.message : 'Could not analyze the latest conversation.';
      }
    } finally {
      if (discoveryController === controller) discovering = false;
    }
  }

  function severityDotClass(severity: FindingSeverity): string {
    if (severity === 'critical' || severity === 'high') return 'bg-destructive';
    if (severity === 'medium') return 'bg-warning';
    if (severity === 'low') return 'bg-info';
    return 'bg-muted-foreground';
  }

  function findingSummary(finding: FindingView): string {
    return finding.summary ?? 'Review the supporting evidence to understand this issue.';
  }

  function connectOnboardingHref(project: WorkspaceProject): string {
    const search = new URLSearchParams({ step: 'connect', project: project.slug });
    return `/onboarding?${search}`;
  }

  /**
   * Resolve the destination after a workspace is provisioned. When the hosting
   * product module provided a `postProvisionRedirect` template (e.g. the SaaS
   * billing CTA handoff), substitute the newly-created organization id and
   * skip the connect/discover tour; otherwise fall through to the default tour.
   */
  function postProvisionDestination(project: WorkspaceProject): string {
    return resolvePostProvisionDestination(
      data.postProvisionRedirect,
      project,
      connectOnboardingHref(project),
    );
  }

  async function handleProvision(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (provisioning) return;
    if (data.stage !== 'workspace') return;

    provisioning = true;
    provisionError = null;
    try {
      const project = await provisionWorkspace(apiClient, {
        organizationName: organizationName.trim() || data.organizationNamePlaceholder,
        projectName: projectName.trim() || data.projectNamePlaceholder,
      });
      rememberProvisionedApiKey(project.id, project.apiKey?.secretKey);
      await navigateAfterWorkspaceProvision(postProvisionDestination(project));
    } catch (error) {
      provisionError = error instanceof Error ? error.message : 'Could not create the workspace.';
    } finally {
      provisioning = false;
    }
  }

  async function handleSkip(): Promise<void> {
    if (provisioning) return;
    provisioning = true;
    provisionError = null;
    try {
      const project = await provisionWorkspace(apiClient);
      const destination = data.postProvisionRedirect
        ? postProvisionDestination(project)
        : workspaceProjectRoutes.dashboard(project.slug);
      await navigateAfterWorkspaceProvision(destination);
    } catch (error) {
      provisionError = error instanceof Error ? error.message : 'Could not create the workspace.';
    } finally {
      provisioning = false;
    }
  }
</script>

<svelte:head>
  <title>Set up your workspace · Provon</title>
</svelte:head>

{#snippet stepContent(label: (typeof steps)[number], stepNumber: number, active: boolean, complete: boolean)}
  <span
    class={`flex size-7 items-center justify-center rounded-full text-caption font-medium transition-colors ${
      active || complete
        ? 'bg-primary text-primary-foreground'
        : 'bg-muted text-muted-foreground'
    }`}
  >
    {#if complete}
      <Check class="size-3.5" />
    {:else}
      {stepNumber}
    {/if}
  </span>
  <span
    class={`text-label font-medium ${active || complete ? 'text-foreground' : 'text-muted-foreground'}`}
  >
    {label}
  </span>
{/snippet}

<EntryPageLayout viewportBound>
  <section class="onboarding-shell" aria-labelledby="onboarding-title">
    <header class="onboarding-header">
      <a class="brand-link" href="/" aria-label="Provon home">
        <BrandLockup />
      </a>

      {#if data.stage === 'workspace'}
        <Button
          type="button"
          variant="ghost"
          class="h-8 px-2 text-label text-muted-foreground"
          onclick={() => void handleSkip()}
          disabled={provisioning}
        >
          Skip
        </Button>
      {:else}
        <Button
          href={data.homeHref}
          variant="ghost"
          class="h-8 px-2 text-label text-muted-foreground"
        >
          Skip
        </Button>
      {/if}
    </header>

    <main class="onboarding-content">
      <nav class="mb-6 flex items-center gap-2" aria-label="Onboarding progress">
        {#each steps as step, index (step)}
          {@const stepNumber = index + 1}
          {@const complete = isStepComplete(step, stepNumber)}
          {@const active = currentStep === stepNumber}
          {@const stepHref = completedStepHref(step)}
          {#if complete && stepHref}
            <a
              href={stepHref}
              class="flex items-center gap-2 rounded-sm no-underline outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
              aria-label={`Return to the ${step} step`}
            >
              {@render stepContent(step, stepNumber, active, complete)}
            </a>
          {:else}
            <div class="flex items-center gap-2" aria-current={active ? 'step' : undefined}>
              {@render stepContent(step, stepNumber, active, complete)}
            </div>
          {/if}
          {#if stepNumber < steps.length}
            <span
              class={`h-px flex-1 ${complete ? 'bg-primary' : 'bg-border'}`}
              aria-hidden="true"
            ></span>
          {/if}
        {/each}
      </nav>

      {#if data.stage === 'workspace'}
        <div class="mb-6">
          <h1
            id="onboarding-title"
            class="text-panel-title font-semibold tracking-tight-title text-foreground"
          >
            Name your workspace
          </h1>
          <p class="mt-1.5 text-body leading-relaxed text-muted-foreground">
            An organization holds your team and projects. A project holds traces and Findings.
          </p>
        </div>

        {#if provisionError}
          <Alert.Root variant="destructive" class="mb-4 px-3 py-2.5">
            <Alert.Title>Workspace setup failed</Alert.Title>
            <Alert.Description>{provisionError}</Alert.Description>
          </Alert.Root>
        {/if}

        <form method="POST" class="space-y-3.5" onsubmit={(event) => void handleProvision(event)}>
          <div class="space-y-1.5">
            <label for="organizationName" class="text-label font-medium text-foreground">
              Organization
            </label>
            <div class="relative">
              <Building2
                class="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                id="organizationName"
                name="organizationName"
                bind:value={organizationName}
                autocomplete="organization"
                disabled={provisioning}
                placeholder={data.organizationNamePlaceholder}
                class={fieldInputClass}
              />
            </div>
          </div>

          <div class="space-y-1.5">
            <label for="projectName" class="text-label font-medium text-foreground">Project</label>
            <div class="relative">
              <FolderKanban
                class="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                id="projectName"
                name="projectName"
                bind:value={projectName}
                disabled={provisioning}
                placeholder={data.projectNamePlaceholder}
                class={fieldInputClass}
              />
            </div>
          </div>

          <Button
            type="submit"
            disabled={provisioning}
            class="h-9 w-full gap-1.5 rounded-md text-body font-medium shadow-none"
          >
            {#if provisioning}
              <LoaderCircle class="size-3.5 animate-spin" />
              Setting up…
            {:else}
              Continue
              <ArrowRight class="size-3.5" />
            {/if}
          </Button>
        </form>
      {:else if data.stage === 'connect'}
        <div class="mb-4">
          <h1
            id="onboarding-title"
            class="text-panel-title font-semibold tracking-tight-title text-foreground"
          >
            Connect {data.project.name}
          </h1>
          <p class="mt-1 text-body leading-relaxed text-muted-foreground">
            Pick how your agent calls Provon: hooks, an SDK, or the DSH plugin.
          </p>
        </div>

        <ConnectSetup
          projectId={data.project.id}
          gatewayBaseUrl={data.gatewayBaseUrl}
          apiBaseUrl={data.apiBaseUrl}
          apiKey={provisionedApiKey}
        />
      {:else if data.stage === 'rule'}
        <div class="mb-4">
          <h1
            id="onboarding-title"
            class="text-panel-title font-semibold tracking-tight-title text-foreground"
          >
            Add a custom rule
          </h1>
          <p class="mt-1 text-body leading-relaxed text-muted-foreground">
            Built-in guardrails are already active. Add one concrete term to block — it runs
            locally with no model key, then you can test the block immediately.
          </p>
        </div>

        <FirstRuleSetup
          projectId={data.project.id}
          initialGuardrails={data.initialGuardrails}
          initialLoadError={data.initialLoadError}
        />

        <div class="mt-4 rounded-lg border border-border bg-muted/40 p-4">
          <h2 class="text-body font-semibold text-foreground">What happens after a block</h2>
          <ul class="mt-2 grid gap-2 text-label leading-relaxed text-muted-foreground">
            <li class="flex items-start gap-2">
              <Activity class="mt-0.5 size-4 shrink-0 text-primary" />
              Hooks and the DSH plugin record every blocked call in Traces by default, with the rule
              that fired.
            </li>
            <li class="flex items-start gap-2">
              <ScanSearch class="mt-0.5 size-4 shrink-0 text-primary" />
              Diagnosis clusters repeated, same-kind issues into one Finding with an occurrence
              count.
            </li>
          </ul>
        </div>
      {:else}
        <div class="mb-5">
          <h1
            id="onboarding-title"
            class="text-panel-title font-semibold tracking-tight-title text-foreground"
          >
            {projectLive ? 'Your guard loop is live' : 'Your guardrails are ready'}
          </h1>
          <p class="mt-1.5 text-body leading-relaxed text-muted-foreground">
            {#if projectLive}
              Run an agent through hooks or DSH once. Blocks land in Traces automatically and
              recurring issues cluster into Findings.
            {:else}
              Nothing has reached this project yet. Connect your agent through hooks, the SDK, or
              DSH, then run a session to see decisions and Findings here.
            {/if}
          </p>
        </div>

        <div class="mb-4 grid grid-cols-2 gap-3">
          <a
            href={workspaceProjectRoutes.traces(data.project.slug)}
            class="signal-link"
          >
            <span class="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted text-foreground">
              <Activity class="size-4" />
            </span>
            <span class="min-w-0">
              <span class="flex items-center gap-1 text-label font-semibold text-foreground">
                Traces
                <ArrowRight class="size-3.5 text-muted-foreground" />
              </span>
              <span class="mt-0.5 block text-caption leading-4 text-muted-foreground">
                Every allow, ask and block decision
              </span>
            </span>
          </a>
          <a
            href={workspaceProjectRoutes.findings(data.project.slug)}
            class="signal-link"
          >
            <span class="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted text-foreground">
              <ScanSearch class="size-4" />
            </span>
            <span class="min-w-0">
              <span class="flex items-center gap-1 text-label font-semibold text-foreground">
                Findings
                <ArrowRight class="size-3.5 text-muted-foreground" />
              </span>
              <span class="mt-0.5 block text-caption leading-4 text-muted-foreground">
                Same-kind issues merged with counts
              </span>
            </span>
          </a>
        </div>

        {#if projectLive}
          <div class="rounded-lg border border-border bg-card p-4">
            <div class="flex items-start gap-3">
              <span class="flex size-10 shrink-0 items-center justify-center rounded-md bg-muted">
                <ScanSearch class="size-5 text-muted-foreground" />
              </span>
              <div class="min-w-0 flex-1">
                <h2 class="text-body font-semibold text-foreground">Analyze a past conversation</h2>
                <p class="mt-1 text-label leading-relaxed text-muted-foreground">
                  Run the diagnostic on the latest trace to surface failures, missed requirements and
                  unsupported conclusions.
                </p>
              </div>
            </div>

            {#if !discoveryResult}
              <Button
                type="button"
                class="mt-4 h-9 w-full gap-1.5 text-body"
                disabled={discovering}
                onclick={() => void findLatestFindings(data.project.id)}
              >
                {#if discovering}
                  <LoaderCircle class="size-4 animate-spin" />
                  Analyzing...
                {:else}
                  <ScanSearch class="size-4" />
                  Find Findings
                {/if}
              </Button>
            {/if}
          </div>
        {:else}
          <div class="rounded-lg border border-border bg-card p-4">
            <div class="flex items-start gap-3">
              <span class="flex size-10 shrink-0 items-center justify-center rounded-md bg-muted">
                <ShieldCheck class="size-5 text-muted-foreground" />
              </span>
              <div class="min-w-0 flex-1">
                <h2 class="text-body font-semibold text-foreground">Connect your agent</h2>
                <p class="mt-1 text-label leading-relaxed text-muted-foreground">
                  Install hooks for your coding agent, or point your SDK at this project with its API
                  key.
                </p>
              </div>
            </div>
            <Button href={data.connectHref} class="mt-4 h-9 w-full gap-1.5 text-body">
              Open connection guide
              <ArrowRight class="size-3.5" />
            </Button>
          </div>
        {/if}

        {#if discoveryError}
          <Alert.Root class="mt-4 px-3 py-2.5">
            <Info class="size-4 text-muted-foreground" aria-hidden="true" />
            <Alert.Title>Could not analyze a conversation</Alert.Title>
            <Alert.Description>{discoveryError}</Alert.Description>
          </Alert.Root>
        {/if}

        {#if primaryFinding}
          {@const severity = primaryFinding.severity ?? 'info'}
          <section class="mt-4 rounded-lg border border-border bg-muted/50 p-5" aria-live="polite">
            <div class="flex flex-wrap items-center gap-2">
              <Badge variant="secondary">Finding</Badge>
              <span class="flex items-center gap-1.5 text-caption capitalize text-muted-foreground">
                <span
                  class={`size-1.5 rounded-full ${severityDotClass(severity)}`}
                  aria-hidden="true"
                ></span>
                {severity}
              </span>
              {#if discoveryResult && discoveryResult.findings.length > 1}
                <span class="text-caption text-muted-foreground">
                  +{discoveryResult.findings.length - 1} more
                </span>
              {/if}
            </div>
            <h2 class="mt-3 text-body font-semibold text-foreground">{primaryFinding.title}</h2>
            <p class="mt-1 text-label leading-relaxed text-muted-foreground">
              {findingSummary(primaryFinding)}
            </p>
            <div class="mt-4 flex flex-wrap items-center justify-between gap-2">
              <Button
                href={workspaceProjectRoutes.finding(data.project.slug, primaryFinding.id)}
                variant="outline"
                class="h-8 px-3 text-label"
              >
                View Finding
              </Button>
              <Button href={data.homeHref} class="h-8 gap-1.5 px-3 text-label">
                Continue to workspace
                <ArrowRight class="size-3.5" />
              </Button>
            </div>
          </section>
        {:else if discoveryResult?.outcome === 'no_findings'}
          <section
            class="mt-4 rounded-lg border border-border bg-muted/50 p-5"
            aria-live="polite"
          >
            <div class="flex items-start gap-3">
              <CircleCheck class="mt-0.5 size-5 shrink-0 text-success" />
              <div>
                <h2 class="text-body font-semibold text-foreground">No actionable issues found</h2>
                <p class="mt-1 text-label leading-relaxed text-muted-foreground">
                  Provon analyzed the latest conversation without finding a problem that met the
                  current diagnostic threshold.
                </p>
              </div>
            </div>
            <div class="mt-4 flex justify-end">
              <Button href={data.homeHref} class="h-8 gap-1.5 px-3 text-label">
                Continue to workspace
                <ArrowRight class="size-3.5" />
              </Button>
            </div>
          </section>
        {/if}
      {/if}
    </main>
    {#if data.stage === 'connect' || data.stage === 'rule'}
      <footer class="connect-footer">
        <span class="flex items-center gap-1.5 text-label text-muted-foreground">
          {#if data.stage === 'connect'}
            <ScanSearch class="size-3.5 shrink-0" aria-hidden="true" />
            Pick one method — hooks are fastest for coding agents
          {:else}
            <ShieldCheck class="size-3.5 shrink-0" aria-hidden="true" />
            You can refine the rule later in Rules
          {/if}
        </span>
        <div class="flex shrink-0 items-center gap-2">
          <Button
            href={data.homeHref}
            variant="ghost"
            class="h-8 shrink-0 px-2 text-label text-muted-foreground"
          >
            I'll do this later
          </Button>
          <Button
            href={data.stage === 'connect' ? data.ruleHref : data.discoverHref}
            class="h-8 shrink-0 gap-1.5 px-3 text-label"
          >
            Continue
            <ArrowRight class="size-3.5" />
          </Button>
        </div>
      </footer>
    {/if}
  </section>
</EntryPageLayout>

<style>
  .onboarding-shell {
    width: min(100%, 640px);
    max-height: min(680px, 100%);
    min-height: 0;
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    border: 1px solid var(--border);
    border-radius: 20px;
    background: var(--card);
    box-shadow: none;
  }

  .onboarding-header {
    min-height: 64px;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    padding: 0 28px;
    border-bottom: 1px solid var(--border);
  }

  .brand-link {
    display: inline-flex;
    border-radius: var(--radius-sm);
    color: var(--foreground);
    text-decoration: none;
  }

  .brand-link:focus-visible {
    outline: none;
    box-shadow: 0 0 0 2px color-mix(in oklab, var(--ring) 30%, transparent);
  }

  .onboarding-content {
    width: 100%;
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow: auto;
    scrollbar-gutter: stable;
    padding: 28px 36px 36px;
  }

  .onboarding-content:has(+ .connect-footer) {
    padding-bottom: 16px;
  }

  .onboarding-content > :global(*) {
    flex-shrink: 0;
  }

  .signal-link {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    min-width: 0;
    border: 1px solid var(--border);
    border-radius: 14px;
    background: var(--card);
    padding: 12px;
    text-decoration: none;
    transition:
      border-color 120ms ease,
      background-color 120ms ease;
  }

  .signal-link:hover {
    border-color: color-mix(in oklab, var(--primary) 40%, var(--border));
    background: var(--muted);
  }

  .signal-link:focus-visible {
    outline: none;
    box-shadow: 0 0 0 2px color-mix(in oklab, var(--ring) 30%, transparent);
  }

  .connect-footer {
    flex-shrink: 0;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 14px 28px;
    border-top: 1px solid var(--border);
    background: var(--card);
  }

  @media (max-height: 640px) {
    .onboarding-content {
      padding-top: 16px;
    }

    .onboarding-content > :global(nav) {
      margin-bottom: 16px;
    }
  }

  @media (max-width: 639.98px) {
    .onboarding-header {
      padding: 0 16px;
    }

    .onboarding-content {
      padding: 20px 16px 24px;
    }

    .connect-footer {
      padding: 12px 16px;
    }
  }
</style>
