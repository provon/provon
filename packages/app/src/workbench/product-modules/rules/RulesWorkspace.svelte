<script lang="ts">
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { untrack } from 'svelte';
  import Plus from '@lucide/svelte/icons/plus';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import LayoutGrid from '@lucide/svelte/icons/layout-grid';
  import History from '@lucide/svelte/icons/history';
  import { Button } from '$lib/components/ui/button';
  import PageToolbar from '$lib/components/shell/PageToolbar.svelte';
  import PrimaryAction from '$lib/components/shell/PrimaryAction.svelte';
  import ToolbarScrollTrack from '$lib/components/shell/ToolbarScrollTrack.svelte';
  import PresetViewTabs, { type PresetView } from '$lib/components/data-views/PresetViewTabs.svelte';
  import * as AlertDialog from '$lib/components/ui/alert-dialog';
  import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
  import BackfillDialog, {
    type BackfillDialogSubmission,
  } from '$lib/components/ui/backfill-dialog/BackfillDialog.svelte';
  import { cn } from '$lib/utils';
  import type { GuardrailConfig, GuardrailRule } from '@provon/guardrails/types';
  import type { GuardrailStats } from '@provon/observability/guardrails/query-service';
  import type { GatewayModelOption } from '$lib/gateway/provider-catalog';
  import type { DiagnosticRule } from '@provon/diagnostics/rules/definitions';
  import type { MemoryRule } from '@provon/memory';
  import SlidersHorizontal from '@lucide/svelte/icons/sliders-horizontal';
  import { guardrailRules, type GuardrailAction, type GuardrailRuleId } from '../guardrails/guardrail-rules';
  import { ruleActionChoices, ruleActionLabel } from '../guardrails/guardrail-rule-state';
  import type { GuardrailTemplate } from '../guardrails/guardrail-templates';
  import GuardrailRuleConfig from '../guardrails/components/GuardrailRuleConfig.svelte';
  import {
    buildRoster,
    entryMatchesQuery,
    familyFromQueryValue,
    familyToQueryValue,
    groupEntriesByCategory,
    RULE_FAMILY_ICONS,
    type FamilyFilter,
    type RuleFamilyIconComponent,
    type UnifiedRuleEntry,
  } from './rule-roster';
  import { deriveRuleStatus } from './rule-status';
  import RuleCard from './RuleCard.svelte';
  import RuleStatusBadge from './RuleStatusBadge.svelte';
  import AddRuleSheet from './AddRuleSheet.svelte';
  import { createGuardrailRulesController } from './guardrails/guardrail-rules-controller.svelte';
  import GuardrailToolbar from './guardrails/GuardrailToolbar.svelte';
  import GuardrailMenuItems from './guardrails/GuardrailMenuItems.svelte';
  import GuardrailBulkDialog from './guardrails/GuardrailBulkDialog.svelte';
  import GuardrailOverlays from './guardrails/GuardrailOverlays.svelte';
  import { createDiagnosisController } from './diagnosis/diagnosis-rules-controller.svelte';
  import DiagnosticRuleEditor from './diagnosis/DiagnosticRuleEditor.svelte';
  import DiagnosisTestPanel from './diagnosis/DiagnosisTestPanel.svelte';
  import { createMemoryRulesController } from './memory/memory-rules-controller.svelte';
  import MemoryRuleConfigDialog from '../memory/components/MemoryRuleConfigDialog.svelte';
  import ResizableDetailDrawer from '$lib/components/shell/ResizableDetailDrawer.svelte';
  import { draftKeywords } from './diagnosis/rule-config-draft';

  interface RulesWorkspaceData {
    projectId: string;
    projectSlug: string;
    rulesDocument: {
      guardrails: { settings: GuardrailConfig; rules: GuardrailRule[] };
      diagnosis: { rules: DiagnosticRule[] };
      memory: { rules: MemoryRule[] };
    };
    initialHitStats: GuardrailStats | null;
    initialHitsError: string | null;
    modelOptions: GatewayModelOption[];
    modelSelectionLoaded: boolean;
    defaultCheckerModel: string;
    reviewModelOptions: GatewayModelOption[];
  }

  let { data }: { data: RulesWorkspaceData } = $props();

  const gc = untrack(() =>
    createGuardrailRulesController({
      projectId: data.projectId,
      projectSlug: data.projectSlug,
      settings: data.rulesDocument.guardrails.settings,
      rules: data.rulesDocument.guardrails.rules,
      initialHitStats: data.initialHitStats,
      initialHitsError: data.initialHitsError,
      modelOptions: data.modelOptions,
      modelSelectionLoaded: data.modelSelectionLoaded,
      defaultCheckerModel: data.defaultCheckerModel,
    }),
  );

  const dc = untrack(() =>
    createDiagnosisController(
      data.projectId,
      data.rulesDocument.diagnosis.rules,
      data.reviewModelOptions,
    ),
  );

  const mc = untrack(() =>
    createMemoryRulesController(data.projectId, data.rulesDocument.memory.rules),
  );

  let family = $state<FamilyFilter>(
    untrack(() => familyFromQueryValue(page.url.searchParams.get('family'))),
  );
  let query = $state('');
  let addOpen = $state(false);
  let diagnosisRemoveTarget = $state<DiagnosticRule | null>(null);
  let diagnosisTestRule = $state<DiagnosticRule | null>(null);
  let memoryRemoveTarget = $state<MemoryRule | null>(null);
  let memoryConfigTarget = $state<MemoryRule | null>(null);
  let memoryDialogOpen = $state(false);
  let memorySaving = $state(false);
  let backfillOpen = $state(false);
  let backfillTarget = $state<DiagnosticRule | null>(null);
  // Every card mounts collapsed by default; only a rule just added this
  // session opens to reveal its editor. A reload drops this set.
  let justAdded = $state<Set<string>>(new Set());

  $effect(() => {
    const next = familyFromQueryValue(page.url.searchParams.get('family'));
    if (next !== family) family = next;
  });

  function selectFamily(value: FamilyFilter): void {
    family = value;
    const params = new URLSearchParams(page.url.searchParams);
    const queryValue = familyToQueryValue(value);
    if (queryValue === null) params.delete('family');
    else params.set('family', queryValue);
    const queryString = params.toString();
    void goto(queryString ? `?${queryString}` : page.url.pathname, {
      replaceState: true,
      noScroll: true,
      keepFocus: true,
    });
  }

  const roster = $derived(
    buildRoster(data.rulesDocument.guardrails.rules, dc.rules, mc.rules),
  );

  function isAdded(entry: UnifiedRuleEntry): boolean {
    if (entry.family === 'guardrails') {
      return gc.configuredRules.has(entry.key as GuardrailRuleId);
    }
    if (entry.family === 'memory') {
      return mc.addedIds.has(entry.id);
    }
    return dc.addedIds.has(entry.id);
  }

  const catalogEntries = $derived(roster.map((entry) => ({ ...entry, added: isAdded(entry) })));

  const addedCounts = $derived({
    guardrails: roster.filter((entry) => entry.family === 'guardrails' && isAdded(entry)).length,
    diagnosis: roster.filter((entry) => entry.family === 'diagnosis' && isAdded(entry)).length,
    memory: roster.filter((entry) => entry.family === 'memory' && isAdded(entry)).length,
  });

  const visibleGroups = $derived(
    groupEntriesByCategory(
      roster.filter(
        (entry) =>
          isAdded(entry) &&
          (family === 'all' || entry.family === family) &&
          entryMatchesQuery(entry, query),
      ),
    ),
  );

  const familyChips = $derived<
    ReadonlyArray<{
      value: FamilyFilter;
      label: string;
      count: number;
      icon: RuleFamilyIconComponent;
    }>
  >([
    {
      value: 'all',
      label: 'All',
      count: addedCounts.guardrails + addedCounts.diagnosis + addedCounts.memory,
      icon: LayoutGrid,
    },
    { value: 'guardrails', label: 'Guardrails', count: addedCounts.guardrails, icon: RULE_FAMILY_ICONS.guardrails },
    { value: 'diagnosis', label: 'Diagnostics', count: addedCounts.diagnosis, icon: RULE_FAMILY_ICONS.diagnosis },
    { value: 'memory', label: 'Memory', count: addedCounts.memory, icon: RULE_FAMILY_ICONS.memory },
  ]);

  const familyViews = $derived<PresetView[]>(
    familyChips.map((chip) => ({
      id: chip.value,
      label: chip.label,
      count: chip.count,
      icon: chip.icon,
    })),
  );

  function handleSelectEntry(entry: UnifiedRuleEntry): void {
    if (entry.family === 'guardrails') {
      const def = guardrailRules.find((rule) => rule.rule === entry.key);
      if (!def) return;
      if (!gc.configuredRules.has(def.rule)) {
        justAdded = new Set(justAdded).add(entry.uid);
        void gc.addRule(def);
      }
    } else if (entry.family === 'memory') {
      const rule = mc.rules.find((item) => item.id === entry.id);
      if (!rule) return;
      if (!mc.addedIds.has(rule.id)) {
        justAdded = new Set(justAdded).add(entry.uid);
        void mc.addRule(rule);
      }
    } else {
      const rule = dc.rules.find((item) => item.id === entry.id);
      if (!rule) return;
      if (!dc.addedIds.has(rule.id)) {
        justAdded = new Set(justAdded).add(entry.uid);
        void dc.addRule(rule);
      }
    }
    addOpen = false;
  }

  function handleApplyTemplate(template: GuardrailTemplate): void {
    addOpen = false;
    void gc.applyTemplate(template);
  }

  function handleImport(): void {
    addOpen = false;
    gc.openImport();
  }

  async function handleBackfill(rule: DiagnosticRule): Promise<void> {
    const ready = await dc.prepareBackfill(rule);
    if (ready) {
      backfillTarget = ready;
      backfillOpen = true;
    }
  }

  function handleBackfillSubmit(input: BackfillDialogSubmission): Promise<void> {
    return dc.submitBackfill(input, backfillTarget);
  }

  function confirmDiagnosisRemove(): void {
    const target = diagnosisRemoveTarget;
    diagnosisRemoveTarget = null;
    if (target) void dc.removeRule(target);
  }

  function openMemoryConfig(rule: MemoryRule): void {
    memoryConfigTarget = rule;
    memoryDialogOpen = true;
  }

  async function handleMemorySave(
    configuration: MemoryRule['configuration'],
  ): Promise<void> {
    if (!memoryConfigTarget) return;
    memorySaving = true;
    const saved = await mc.saveConfiguration(memoryConfigTarget, configuration);
    memorySaving = false;
    if (saved) memoryDialogOpen = false;
  }

  function confirmMemoryRemove(): void {
    const target = memoryRemoveTarget;
    memoryRemoveTarget = null;
    if (target) void mc.removeRule(target);
  }
</script>

<div class="flex w-full flex-col gap-5">
  <PageToolbar
    bind:searchValue={query}
    searchPlaceholder="Search rules"
    searchAriaLabel="Search rules"
    showFiltersToggle={false}
    showActionsSeparator={false}
  >
    {#snippet leading()}
      <ToolbarScrollTrack>
        <PresetViewTabs
          views={familyViews}
          selectedId={family}
          onSelect={(id) =>
            selectFamily(
              id === 'guardrails' || id === 'diagnosis' || id === 'memory' ? id : 'all',
            )
          }
          label="Filter rules by type"
        />
      </ToolbarScrollTrack>
    {/snippet}

    {#snippet actions()}
      <GuardrailToolbar c={gc} />
    {/snippet}

    {#snippet menuItems()}
      <GuardrailMenuItems c={gc} quickActions />
    {/snippet}

    {#snippet primary()}
      <PrimaryAction onclick={() => (addOpen = true)}>
        <Plus class="size-3.5" />
        Add Rule
      </PrimaryAction>
    {/snippet}
  </PageToolbar>

  {#if visibleGroups.length === 0}
    <div class="flex flex-col items-start gap-3 rounded-2xl border border-dashed border-border/70 bg-card/50 p-8">
      <p class="text-body font-medium text-foreground">No rules here yet</p>
      <p class="max-w-md text-label text-muted-foreground">
        Add guardrails to block or redact risky actions while the agent runs, or diagnostics to
        review finished runs and surface findings.
      </p>
      <Button variant="outline" size="sm" onclick={() => (addOpen = true)}>
        <Plus class="size-3.5" />
        Add Rule
      </Button>
    </div>
  {:else}
    <div class="flex flex-col gap-6">
      {#each visibleGroups as group (group.category.id)}
        <section>
          <h2 class="flex items-center gap-2 text-title font-medium">
            <group.category.icon class="size-4 text-muted-foreground" />
            {group.category.label}
          </h2>
          <div class="mt-2 grid gap-2">
            {#each group.entries as entry (entry.uid)}
              {#if entry.family === 'guardrails'}
                {@const def = guardrailRules.find((rule) => rule.rule === entry.key)}
                {@const estate = def ? gc.ruleState[def.rule] : undefined}
                {@const ehits = def ? gc.ruleHitCount(def.rule) : 0}
                {@const modelStatus = def ? gc.modelCoverage.byRule[def.rule] : undefined}
                {@const ruleStatus = def
                  ? deriveRuleStatus({
                      family: 'guardrails',
                      enabled: estate?.enabled ?? false,
                      action: estate?.action,
                      transformLabel: ruleActionLabel(def, 'transform'),
                    })
                  : undefined}
                {#if def && estate && ruleStatus}
                  <RuleCard
                    title={def.label}
                    family="guardrails"
                    subtitle={gc.ruleActionDescription(def, estate.action)}
                    enabled={estate.enabled}
                    switchLabel={`${def.label} enabled`}
                    saving={gc.saveStates[def.rule]?.phase === 'saving'}
                    statusTone={ruleStatus.tone}
                    initialExpanded={justAdded.has(entry.uid)}
                    bodyId={`guardrail-card-${def.rule}`}
                    onEnabledChange={(checked) => {
                      estate.enabled = checked;
                      void gc.persistRule(def.rule);
                    }}
                    saveState={gc.saveStates[def.rule]}
                    onRevert={() => gc.revertRule(def.rule)}
                    onRetry={() => gc.retryRule(def.rule)}
                    onTest={() => gc.openRuleTest(def)}
                    testLabel={`Test ${def.label}`}
                    testActive={gc.activeSheet === 'test' && gc.testFocusRule === def.rule}
                  >
                    {#snippet status()}
                      <RuleStatusBadge
                        status={ruleStatus}
                        value={estate.action}
                        options={estate.enabled ? ruleActionChoices(def) : undefined}
                        onSelect={(value: string) =>
                          void gc.setRuleAction(def.rule, value as GuardrailAction)
                        }
                      />
                    {/snippet}
                    {#snippet chips()}
                      {#if def.rule === 'tool_call_denylist' && gc.hasEmptyToolCallDenylistRule()}
                        <span
                          class="inline-flex shrink-0 items-center gap-1 text-caption text-warning"
                          title="Add at least one policy rule so this guardrail can match requests."
                        >
                          <CircleAlert class="size-3" />
                          Needs setup
                        </span>
                      {:else if def.rule === 'semantic' && gc.hasEmptySemanticRule()}
                        <span
                          class="inline-flex shrink-0 items-center gap-1 text-caption text-warning"
                          title="Write a policy so this guardrail can check traffic."
                        >
                          <CircleAlert class="size-3" />
                          Needs setup
                        </span>
                      {:else if def.rule === 'word_list' && gc.hasEmptyWordListRule()}
                        <span
                          class="inline-flex shrink-0 items-center gap-1 text-caption text-warning"
                          title="Add at least one policy term before enabling this rule."
                        >
                          <CircleAlert class="size-3" />
                          Needs setup
                        </span>
                      {/if}
                      {#if gc.saveStates[def.rule]?.phase === 'error'}
                        <span
                          class="inline-flex shrink-0 items-center gap-1 text-caption text-destructive"
                          title={gc.saveStates[def.rule]?.error ?? 'Could not save changes.'}
                        >
                          <CircleAlert class="size-3" />
                          Save failed
                        </span>
                      {/if}
                    {/snippet}
                    {#snippet meta()}
                      {#if modelStatus?.chipLabel}
                        <span
                          class={cn(
                            'inline-flex max-w-44 shrink-0 items-center gap-1 rounded-md border px-1.5 py-px text-micro font-medium leading-4',
                            modelStatus.chipTone === 'warn' &&
                              'border-warning/30 bg-warning-muted text-warning-muted-foreground',
                            modelStatus.chipTone === 'ok' &&
                              'border-success/25 bg-success-muted text-success-muted-foreground',
                            modelStatus.chipTone === 'neutral' &&
                              'border-border bg-muted text-muted-foreground',
                          )}
                          title={modelStatus.detail}
                        >
                          {#if modelStatus.chipTone === 'warn'}
                            <CircleAlert class="size-2.5 shrink-0" />
                          {/if}
                          <span class="truncate">{modelStatus.chipLabel}</span>
                        </span>
                      {/if}
                      {#if estate.enabled && gc.hitStats && !gc.hitsError && ehits > 0}
                        <span class="shrink-0">
                          · {gc.numberFormat.format(ehits)} {ehits === 1 ? 'match' : 'matches'}
                        </span>
                      {/if}
                    {/snippet}
                    {#snippet menu()}
                      <DropdownMenu.Item
                        class="cursor-pointer text-label"
                        disabled={!gc.hitStats || ehits === 0}
                        onclick={() => {
                          const href = gc.ruleHitsHref(def.rule);
                          if (href) void goto(href);
                        }}
                      >
                        View matches
                      </DropdownMenu.Item>
                      <DropdownMenu.Separator />
                      <DropdownMenu.Item
                        class="cursor-pointer text-label text-destructive"
                        onclick={() => gc.requestRemove(def)}
                      >
                        Remove
                      </DropdownMenu.Item>
                    {/snippet}
                    <div class="rounded-xl bg-muted/40">
                      <GuardrailRuleConfig
                        rule={def}
                        state={estate}
                        modelOptions={gc.modelOptions}
                        denylist={{
                          drafts: gc.toolCallDenylistRuleDrafts,
                          add: gc.addToolCallDenylistRule,
                          remove: gc.removeToolCallDenylistRule,
                          setOperator: gc.setToolCallDenylistOperator,
                        }}
                        semantic={{
                          drafts: gc.semanticPolicyDrafts,
                          duplicateIds: gc.duplicatePolicyIds,
                          add: gc.addSemanticPolicy,
                          remove: gc.removeSemanticPolicy,
                        }}
                        onSave={() => void gc.persistRule(def.rule)}
                        onDraftInput={() => gc.handleRuleDraftInput(def.rule)}
                      />
                    </div>
                  </RuleCard>
                {/if}
              {:else if entry.family === 'memory'}
                {@const mrule = mc.rules.find((item) => item.id === entry.id)}
                {@const memoryStatus = mrule
                  ? deriveRuleStatus({ family: 'memory', enabled: mrule.status === 'enabled' })
                  : undefined}
                {#if mrule && memoryStatus}
                  <RuleCard
                    title={mrule.name}
                    family="memory"
                    subtitle={`${mrule.configuration.kinds.length} memory type${mrule.configuration.kinds.length === 1 ? '' : 's'} · confidence ≥ ${Math.round(mrule.configuration.minConfidence * 100)}%`}
                    enabled={mrule.status === 'enabled'}
                    switchLabel={`${mrule.status === 'enabled' ? 'Disable' : 'Enable'} ${mrule.name}`}
                    saving={mc.savingIds.has(mrule.id)}
                    switchDisabled={mc.savingIds.has(mrule.id)}
                    statusTone={memoryStatus.tone}
                    initialExpanded={justAdded.has(entry.uid)}
                    bodyId={`memory-card-${mrule.id}`}
                    onEnabledChange={(enabled) => void mc.setStatus(mrule, enabled)}
                  >
                    {#snippet status()}
                      <RuleStatusBadge status={memoryStatus} />
                    {/snippet}
                    {#snippet menu()}
                      <DropdownMenu.Item
                        class="cursor-pointer gap-2 text-label"
                        onclick={() => openMemoryConfig(mrule)}
                      >
                        <SlidersHorizontal class="size-3.5" />
                        Configure
                      </DropdownMenu.Item>
                      <DropdownMenu.Separator />
                      <DropdownMenu.Item
                        class="cursor-pointer text-label text-destructive"
                        onclick={() => (memoryRemoveTarget = mrule)}
                      >
                        Remove
                      </DropdownMenu.Item>
                    {/snippet}
                    <div class="flex flex-wrap items-center gap-1.5 rounded-xl bg-muted/40 p-3">
                      {#each mrule.configuration.kinds as kind (kind)}
                        <span
                          class="inline-flex items-center rounded-md border border-border bg-card px-1.5 py-px text-micro font-medium leading-4 text-muted-foreground"
                        >
                          {kind.replaceAll('_', ' ')}
                        </span>
                      {/each}
                      {#if mrule.configuration.keywords.length > 0}
                        <span
                          class="inline-flex items-center rounded-md border border-border bg-card px-1.5 py-px text-micro font-medium leading-4 text-muted-foreground"
                        >
                          {mrule.configuration.keywords.length} keyword{mrule.configuration.keywords.length === 1 ? '' : 's'}
                        </span>
                      {/if}
                      <Button
                        variant="outline"
                        size="sm"
                        class="ml-auto"
                        onclick={() => openMemoryConfig(mrule)}
                      >
                        <SlidersHorizontal class="size-3.5" />
                        Configure extraction
                      </Button>
                    </div>
                  </RuleCard>
                {/if}
              {:else}
                {@const rule = dc.rules.find((item) => item.id === entry.id)}
                {@const editor = rule ? dc.editors[rule.id] : undefined}
                {@const keywordCount = editor ? draftKeywords(editor.draft).length : 0}
                {@const scopeSummary =
                  keywordCount === 0
                    ? 'All conversations'
                    : `${keywordCount} keyword${keywordCount === 1 ? '' : 's'}`}
                {@const diagnosisStatus = deriveRuleStatus({
                  family: 'diagnosis',
                  enabled: editor?.enabled ?? false,
                })}
                {#if rule && editor}
                  <RuleCard
                    title={rule.name}
                    family="diagnosis"
                    subtitle={`${rule.categoryKeys.length} detection type${rule.categoryKeys.length === 1 ? '' : 's'} · ${scopeSummary}`}
                    enabled={editor.enabled}
                    switchLabel={`${editor.enabled ? 'Disable' : 'Enable'} ${rule.name}`}
                    saving={dc.savingRuleIds.has(rule.id)}
                    statusTone={diagnosisStatus.tone}
                    initialExpanded={justAdded.has(entry.uid)}
                    bodyId={`diagnostic-card-${rule.id}`}
                    onEnabledChange={(enabled) => dc.handleEnabledChange(rule.id, enabled)}
                    saveState={dc.saveStates[rule.id]}
                    onRevert={() => dc.revertRule(rule.id)}
                    onRetry={() => dc.retryRule()}
                    onTest={() => (diagnosisTestRule = rule)}
                    testLabel={`Test ${rule.name}`}
                    testActive={diagnosisTestRule?.id === rule.id}
                  >
                    {#snippet status()}
                      <RuleStatusBadge status={diagnosisStatus} />
                    {/snippet}
                    {#snippet chips()}
                      {#if dc.saveStates[rule.id]?.phase === 'error'}
                        <span
                          class="inline-flex shrink-0 items-center gap-1 text-caption text-destructive"
                          title={dc.saveStates[rule.id]?.error ?? 'Could not save changes.'}
                        >
                          <CircleAlert class="size-3" />
                          Save failed
                        </span>
                      {:else if dc.invalidRuleIds.includes(rule.id)}
                        <span
                          class="inline-flex shrink-0 items-center gap-1 text-caption text-warning"
                          title="Fix the highlighted fields before this rule can save."
                        >
                          <CircleAlert class="size-3" />
                          Needs fix
                        </span>
                      {/if}
                    {/snippet}
                    {#snippet menu({ expand })}
                      <DropdownMenu.Item
                        class="cursor-pointer gap-2 text-label"
                        onclick={() => {
                          expand();
                          void handleBackfill(rule);
                        }}
                      >
                        <History class="size-3.5" />
                        Historical scan
                      </DropdownMenu.Item>
                      <DropdownMenu.Separator />
                      <DropdownMenu.Item
                        class="cursor-pointer text-label text-destructive"
                        onclick={() => (diagnosisRemoveTarget = rule)}
                      >
                        Remove
                      </DropdownMenu.Item>
                    {/snippet}
                    <DiagnosticRuleEditor
                      {rule}
                      {editor}
                      modelOptions={dc.modelOptions}
                      saving={dc.savingRuleIds.has(rule.id)}
                      onDraftChange={() => dc.handleDraftChange(rule.id)}
                    />
                  </RuleCard>
                {/if}
              {/if}
            {/each}
          </div>
        </section>
      {/each}
    </div>
  {/if}
</div>

<AddRuleSheet
  open={addOpen}
  entries={catalogEntries}
  onSelect={handleSelectEntry}
  onClose={() => (addOpen = false)}
  onApplyTemplate={handleApplyTemplate}
  onImport={handleImport}
  applyingTemplate={gc.applyingProfile}
/>

<GuardrailOverlays c={gc} />

{#if diagnosisTestRule}
  <ResizableDetailDrawer
    onClose={() => (diagnosisTestRule = null)}
    hideCloseButton
    initialFocus="content"
    initialWidth={440}
    minWidth={380}
    resizeHandleLabel="Resize diagnostic test panel"
  >
    <DiagnosisTestPanel
      projectId={data.projectId}
      rule={diagnosisTestRule}
      onClose={() => (diagnosisTestRule = null)}
    />
  </ResizableDetailDrawer>
{/if}

<GuardrailBulkDialog c={gc} />

<BackfillDialog
  bind:open={backfillOpen}
  targetName={backfillTarget?.name ?? ''}
  confirmLabel="Run scan"
  submit={handleBackfillSubmit}
/>

<AlertDialog.Root
  open={diagnosisRemoveTarget !== null}
  onOpenChange={(open) => {
    if (!open) diagnosisRemoveTarget = null;
  }}
>
  <AlertDialog.Content>
    <AlertDialog.Header>
      <AlertDialog.Title>Remove “{diagnosisRemoveTarget?.name}”?</AlertDialog.Title>
      <AlertDialog.Description>
        Its configuration will be reset to the shipped defaults and the family will stop diagnosing.
        Match history stays in traces.
      </AlertDialog.Description>
    </AlertDialog.Header>
    <AlertDialog.Footer>
      <AlertDialog.Cancel>Cancel</AlertDialog.Cancel>
      <Button variant="destructive" onclick={confirmDiagnosisRemove}>Remove</Button>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>

<MemoryRuleConfigDialog
  bind:open={memoryDialogOpen}
  rule={memoryConfigTarget}
  saving={memorySaving}
  onSave={handleMemorySave}
/>

<AlertDialog.Root
  open={memoryRemoveTarget !== null}
  onOpenChange={(open) => {
    if (!open) memoryRemoveTarget = null;
  }}
>
  <AlertDialog.Content>
    <AlertDialog.Header>
      <AlertDialog.Title>Remove “{memoryRemoveTarget?.name}”?</AlertDialog.Title>
      <AlertDialog.Description>
        Its extraction configuration will reset to the shipped defaults and the rule will stop
        extracting memories. Existing memories stay in the library.
      </AlertDialog.Description>
    </AlertDialog.Header>
    <AlertDialog.Footer>
      <AlertDialog.Cancel>Cancel</AlertDialog.Cancel>
      <Button variant="destructive" onclick={confirmMemoryRemove}>Remove</Button>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>
