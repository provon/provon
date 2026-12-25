<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { invalidateAll } from '$app/navigation';
  import type { WorkspaceProject } from '@provon/api/workbench/api-types';
  import type { RulesDocument } from '$lib/api/rules';
  import ArrowRight from '@lucide/svelte/icons/arrow-right';
  import Activity from '@lucide/svelte/icons/activity';
  import Building2 from '@lucide/svelte/icons/building-2';
  import Check from '@lucide/svelte/icons/check';
  import FolderKanban from '@lucide/svelte/icons/folder-kanban';
  import LoaderCircle from '@lucide/svelte/icons/loader-circle';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import ScanSearch from '@lucide/svelte/icons/scan-search';
  import ShieldCheck from '@lucide/svelte/icons/shield-check';
  import { apiClient } from '$lib/api/browser-client';
  import { provisionWorkspace } from '$lib/api/workspace';
  import { getDesktopHost } from '$lib/desktop-host';
  import BrandLockup from '$lib/components/brand/BrandLockup.svelte';
  import EntryPageLayout from '$lib/components/shell/EntryPageLayout.svelte';
  import * as Alert from '$lib/components/ui/alert';
  import { Button } from '$lib/components/ui/button';
  import { Input } from '$lib/components/ui/input';
  import ConnectSetup from '../../components/ConnectSetup.svelte';
  import BaselineRulesCheck from '../../components/project-setup/BaselineRulesCheck.svelte';
  import { baselineRulesActive } from '../../components/project-setup/baseline-rules';
  import {
    ONBOARDING_STEPS,
    onboardingProgress,
    onboardingStepHref,
  } from '../../onboarding-steps';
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
    gatewayBaseUrl: string;
    apiBaseUrl: string;
    postProvisionRedirect: string | null;
  };

  type RuleStageData = {
    stage: 'rule';
    project: WorkspaceProject;
    initialGuardrails: RulesDocument['guardrails'] | null;
    initialLoadError: string | null;
    postProvisionRedirect: string | null;
  };

  type OnboardingData = WorkspaceStageData | ConnectStageData | RuleStageData;

  function stageProjectIdentity(value: OnboardingData): string {
    return 'project' in value ? `${value.stage}:${value.project.id}` : value.stage;
  }

  let { data } = $props<{ data: OnboardingData }>();

  const desktopHost = getDesktopHost();

  // Seed the naming form from the current workspace when returning to rename;
  // a first run starts empty so the server-provided placeholders are visible.
  let organizationName = $state(
    untrack(() => (data.stage === 'workspace' ? data.organizationName : '')),
  );
  let projectName = $state(untrack(() => (data.stage === 'workspace' ? data.projectName : '')));
  let renderedIdentity = $state(untrack(() => stageProjectIdentity(data)));
  let ruleVerified = $state(false);
  let checkingProject = $state(false);
  onDestroy(() => {
    forgetProvisionedApiKeys();
  });
  let provisioning = $state(false);
  let provisionError = $state<string | null>(null);
  // Provisioning returns the plaintext key exactly once; it stays in module
  // memory across onboarding steps instead of entering URL or history state.
  let provisionedApiKey = $state<string | null>(
    untrack(() => ('project' in data ? provisionedApiKeyFor(data.project.id) : null)),
  );

  const steps = ONBOARDING_STEPS;
  const currentStep = $derived(steps.findIndex((step) => step.id === data.stage) + 1);
  const currentProject = $derived('project' in data ? data.project : null);
  const projectLive = $derived((currentProject?.activatedAt ?? null) !== null);
  const progress = $derived(
    onboardingProgress({
      hasProject: currentProject !== null,
      activatedAt: currentProject?.activatedAt ?? null,
      baselineRulesActive:
        data.stage === 'rule' ? baselineRulesActive(data.initialGuardrails?.rules ?? null) : false,
    }),
  );
  const homeHref = $derived(
    currentProject ? workspaceProjectRoutes.dashboard(currentProject.slug) : '/',
  );
  const connectHref = $derived(
    currentProject ? onboardingStepHref('connect', currentProject) : null,
  );
  const ruleHref = $derived(currentProject ? onboardingStepHref('rule', currentProject) : null);

  function isStepComplete(step: (typeof steps)[number]): boolean {
    return progress[step.id];
  }

  // Match the auth form controls: 44px height, token type scale and focus ring.
  // Left padding leaves room for the leading icon.
  const fieldInputClass = 'h-11 border-border pl-10 pr-3.5';

  // SvelteKit reuses this page when only the onboarding query parameters change,
  // so reset whenever the step or its project changes.
  $effect(() => {
    const identity = stageProjectIdentity(data);
    if (identity === renderedIdentity) return;
    renderedIdentity = identity;
    ruleVerified = false;
    if (data.stage === 'workspace') {
      organizationName = data.organizationName;
      projectName = data.projectName;
      provisionError = null;
    } else {
      provisionedApiKey = provisionedApiKeyFor(data.project.id);
    }
  });

  async function checkProjectActivation(): Promise<void> {
    if (checkingProject) return;
    checkingProject = true;
    try {
      await invalidateAll();
    } finally {
      checkingProject = false;
    }
  }

  /**
   * Resolve the destination after a workspace is provisioned. When the hosting
   * product module provided a `postProvisionRedirect` template (e.g. the SaaS
   * billing CTA handoff), substitute the newly-created organization id and
   * skip the connect/rule tour; otherwise fall through to the default tour.
   */
  function postProvisionDestination(project: WorkspaceProject): string {
    return resolvePostProvisionDestination(
      data.postProvisionRedirect,
      project,
      onboardingStepHref('connect', project),
    );
  }

  function handleConnectApiKeyCreated(apiKey: string): void {
    if (!('project' in data)) return;
    rememberProvisionedApiKey(data.project.id, apiKey);
    provisionedApiKey = apiKey;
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
</script>

<svelte:head>
  <title>Set up your workspace · Provon</title>
</svelte:head>

{#snippet stepContent(label: string, stepNumber: number, active: boolean, complete: boolean)}
  <span
    class={`flex size-5 items-center justify-center rounded-full text-micro font-medium transition-colors ${
      active || complete ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'
    }`}
  >
    {#if complete}
      <Check class="size-3" />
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

{#snippet stageHeading(title: string, description: string)}
  <div class="mb-5">
    <h1
      id="onboarding-title"
      class="text-panel-title font-medium tracking-tight-title text-foreground"
    >
      {title}
    </h1>
    <p class="mt-2 text-body leading-body text-muted-foreground">{description}</p>
  </div>
{/snippet}

<EntryPageLayout viewportBound>
  <section class="onboarding-shell" aria-labelledby="onboarding-title">
    <header class="onboarding-header">
      <a class="brand-link" href="/" aria-label="Provon home">
        <BrandLockup />
      </a>

      <nav class="onboarding-steps" aria-label="Onboarding progress">
        {#each steps as step, index (step.id)}
          {@const stepNumber = index + 1}
          {@const active = currentStep === stepNumber}
          {@const complete = !active && isStepComplete(step)}
          {@const stepHref =
            !active && currentProject && stepNumber < currentStep
              ? onboardingStepHref(step.id, currentProject)
              : null}
          {#if stepHref}
            <a href={stepHref} class="step step-link" aria-label={`Return to the ${step.label} step`}>
              {@render stepContent(step.label, stepNumber, active, complete)}
            </a>
          {:else}
            <div class="step" aria-current={active ? 'step' : undefined}>
              {@render stepContent(step.label, stepNumber, active, complete)}
            </div>
          {/if}
        {/each}
      </nav>

    </header>

    <main class="onboarding-content">
      {#key stageProjectIdentity(data)}
      {#if data.stage === 'workspace'}
        {@render stageHeading(
          'Name your workspace',
          'An organization holds your projects; each project holds its traces and Findings.',
        )}

        {#if provisionError}
          <Alert.Root variant="destructive" class="mb-4 px-3 py-2.5">
            <Alert.Title>Workspace setup failed</Alert.Title>
            <Alert.Description>{provisionError}</Alert.Description>
          </Alert.Root>
        {/if}

        <form method="POST" class="space-y-4" onsubmit={(event) => void handleProvision(event)}>
          <div class="grid gap-2">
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

          <div class="grid gap-2">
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

          <Button type="submit" disabled={provisioning} class="h-11 w-full gap-1.5 shadow-none">
            {#if provisioning}
              <LoaderCircle class="size-4 animate-spin" />
              Setting up…
            {:else}
              Continue
              <ArrowRight class="size-4" />
            {/if}
          </Button>
        </form>
      {:else if data.stage === 'connect'}
        {@render stageHeading(
          `Connect ${data.project.name}`,
          desktopHost?.agentManager
            ? 'Connect a coding agent on this computer.'
            : 'Choose how your agent calls Provon.',
        )}

        <ConnectSetup
          projectId={data.project.id}
          gatewayBaseUrl={data.gatewayBaseUrl}
          apiBaseUrl={data.apiBaseUrl}
          apiKey={provisionedApiKey}
          projectActivatedAt={data.project.activatedAt}
          onApiKeyCreated={handleConnectApiKeyCreated}
        />
      {:else if data.stage === 'rule'}
        {@render stageHeading(
          ruleVerified
            ? projectLive
              ? 'Your guard loop is live'
              : 'Your guardrails are ready'
            : 'Verify your baseline rules',
          ruleVerified
            ? projectLive
              ? 'Blocks land in Sessions automatically, and recurring issues cluster into Findings.'
              : 'Connect your agent and run a session to see decisions and Findings here.'
            : 'New projects start with two rules enabled. Run a check to see them block a risky call before your agent acts.',
        )}

        <BaselineRulesCheck
          projectId={data.project.id}
          initialGuardrails={data.initialGuardrails}
          initialLoadError={data.initialLoadError}
          onVerifiedChange={(verified) => (ruleVerified = verified)}
        />

        {#if ruleVerified}
          <div class="mt-4 grid grid-cols-2 gap-3">
            <a href={workspaceProjectRoutes.traces(data.project.slug)} class="signal-link">
              <span
                class="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground"
              >
                <Activity class="size-4" />
              </span>
              <span class="min-w-0">
                <span class="flex items-center gap-1 text-label font-medium text-foreground">
                  Sessions
                  <ArrowRight class="size-3.5 text-muted-foreground" />
                </span>
                <span class="mt-0.5 block text-caption leading-4 text-muted-foreground">
                  Allow, ask, and block decisions
                </span>
              </span>
            </a>
            <a href={workspaceProjectRoutes.findings(data.project.slug)} class="signal-link">
              <span
                class="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground"
              >
                <ScanSearch class="size-4" />
              </span>
              <span class="min-w-0">
                <span class="flex items-center gap-1 text-label font-medium text-foreground">
                  Findings
                  <ArrowRight class="size-3.5 text-muted-foreground" />
                </span>
                <span class="mt-0.5 block text-caption leading-4 text-muted-foreground">
                  Same-kind issues with counts
                </span>
              </span>
            </a>
          </div>

          {#if !projectLive}
            <div class="mt-4 rounded-2xl border border-border/60 bg-card p-4">
              <div class="flex items-start gap-3">
                <span
                  class="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"
                >
                  <ShieldCheck class="size-4" />
                </span>
                <div class="min-w-0 flex-1">
                  <h2 class="text-body font-medium text-foreground">Connect your agent</h2>
                  <p class="mt-1 text-label leading-relaxed text-muted-foreground">
                    Install hooks or point the SDK at this project, run one agent session, then
                    check again.
                  </p>
                </div>
              </div>
              <div class="mt-4 flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  class="h-9 flex-1 gap-1.5 text-body"
                  disabled={checkingProject}
                  aria-busy={checkingProject}
                  onclick={() => void checkProjectActivation()}
                >
                  {#if checkingProject}
                    <LoaderCircle class="size-4 animate-spin" />
                    Checking…
                  {:else}
                    <RefreshCw class="size-4" />
                    Check again
                  {/if}
                </Button>
                {#if connectHref}
                  <Button
                    href={connectHref}
                    variant="outline"
                    class="h-9 flex-1 gap-1.5 text-body"
                  >
                    Connection guide
                    <ArrowRight class="size-3.5" />
                  </Button>
                {/if}
              </div>
            </div>
          {/if}

          <div class="mt-4 flex justify-end">
            <Button
              href={homeHref}
              variant={projectLive ? 'default' : 'outline'}
              class="h-9 gap-1.5 px-4 text-label"
            >
              Open workspace
              <ArrowRight class="size-3.5" />
            </Button>
          </div>
        {/if}
      {/if}
      {/key}
    </main>
    {#if data.stage === 'connect' || (data.stage === 'rule' && !ruleVerified)}
      <footer class="onboarding-footer">
        <Button
          href={homeHref}
          variant="ghost"
          class="h-8 shrink-0 px-2 text-label text-muted-foreground"
        >
          I'll do this later
        </Button>
        {#if data.stage === 'connect'}
          <Button
            href={ruleHref ?? homeHref}
            variant={progress.connect ? 'default' : 'outline'}
            class="h-9 shrink-0 gap-1.5 px-4 text-label"
          >
            Continue
            <ArrowRight class="size-3.5" />
          </Button>
        {/if}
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
    border-radius: var(--radius-2xl);
    background: var(--card);
    box-shadow: none;
  }

  .onboarding-header {
    min-height: 52px;
    flex-shrink: 0;
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    grid-template-areas: 'brand steps';
    align-items: center;
    gap: 12px 24px;
    padding: 20px 28px 0;
  }

  .brand-link {
    grid-area: brand;
    justify-self: start;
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
    padding: 20px 28px 28px;
  }

  .onboarding-content:has(+ .onboarding-footer) {
    padding-bottom: 8px;
  }

  .onboarding-content > :global(*) {
    flex-shrink: 0;
  }

  .onboarding-steps {
    grid-area: steps;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 8px;
    margin-left: -6px;
  }

  .step {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 6px;
    border-radius: 9999px;
  }

  .step-link {
    outline: none;
    transition: background-color 120ms ease;
  }

  .step-link:hover {
    background: var(--muted);
  }

  .step-link:focus-visible {
    box-shadow: 0 0 0 2px color-mix(in oklab, var(--ring) 30%, transparent);
  }

  .signal-link {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    min-width: 0;
    border: 1px solid color-mix(in oklab, var(--border) 60%, transparent);
    border-radius: var(--radius-2xl);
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

  .onboarding-footer {
    flex-shrink: 0;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 16px 28px;
  }

  @media (max-height: 640px) {
    .onboarding-content {
      padding-top: 12px;
    }
  }

  @media (max-width: 639.98px) {
    .onboarding-header {
      grid-template-columns: minmax(0, 1fr);
      grid-template-areas:
        'brand'
        'steps';
      gap: 8px 12px;
      padding: 16px 16px 0;
    }

    .onboarding-content {
      padding: 16px 16px 20px;
    }

    .onboarding-steps {
      gap: 2px;
      margin-left: -2px;
    }

    .step {
      gap: 4px;
      padding: 4px 2px;
    }

    .onboarding-footer {
      padding: 16px;
    }
  }
</style>
