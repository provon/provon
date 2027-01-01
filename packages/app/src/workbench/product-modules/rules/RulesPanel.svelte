<script lang="ts">
  import { untrack } from 'svelte';
  import Plus from '@lucide/svelte/icons/plus';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import LayoutGrid from '@lucide/svelte/icons/layout-grid';
  import { Button } from '$lib/components/ui/button';
  import PageToolbar from '$lib/components/shell/PageToolbar.svelte';
  import PrimaryAction from '$lib/components/shell/PrimaryAction.svelte';
  import ToolbarScrollTrack from '$lib/components/shell/ToolbarScrollTrack.svelte';
  import PresetViewTabs, { type PresetView } from '$lib/components/data-views/PresetViewTabs.svelte';
  import * as AlertDialog from '$lib/components/ui/alert-dialog';
  import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
  import { cn } from '$lib/utils';
  import type { Guide } from '@provon/guides/definitions';
  import { guardrailRules, type GuardrailAction, type GuardrailRuleId } from '../guardrails/guardrail-rules';
  import { ruleActionChoices, ruleActionLabel } from '../guardrails/guardrail-rule-state';
  import type { GuardrailTemplate } from '../guardrails/guardrail-templates';
  import GuardrailRuleConfig from '../guardrails/components/GuardrailRuleConfig.svelte';
  import {
    buildRoster,
    entryMatchesQuery,
    groupEntriesByCategory,
    RULE_FAMILY_ICONS,
    type FamilyFilter,
    type RuleFamilyIconComponent,
    type UnifiedRuleEntry,
  } from './rule-roster';
  import { deriveRuleStatus } from './rule-status';
  import RuleCard from './RuleCard.svelte';
  import RuleStatusBadge from './RuleStatusBadge.svelte';
  import AddRuleDialog from './AddRuleDialog.svelte';
  import { createEnforceRulesController } from './enforce/enforce-rules-controller.svelte';
  import EnforceToolbar from './enforce/EnforceToolbar.svelte';
  import EnforceMenuItems from './enforce/EnforceMenuItems.svelte';
  import EnforceBulkDialog from './enforce/EnforceBulkDialog.svelte';
  import EnforceOverlays from './enforce/EnforceOverlays.svelte';
  import { createGuideController } from './guide/guides-controller.svelte';
  import GuideEditor from './guide/GuideEditor.svelte';
  import CustomGuideDialog from './guide/CustomGuideDialog.svelte';
  import type { CreateGuidePatch } from '$lib/api/rules';
  import { createLearnRulesController } from './learn/learn-rules-controller.svelte';
  import LearnRuleEditor from './learn/LearnRuleEditor.svelte';
  import type { RulesPanelData } from './rules-panel-data';

  let {
    data,
    family,
    onFamilyChange,
  }: {
    data: RulesPanelData;
    family: FamilyFilter;
    onFamilyChange: (family: FamilyFilter) => void;
  } = $props();

  const enforce = untrack(() =>
    createEnforceRulesController({
      organizationId: data.organizationId,
      organizationSlug: data.organizationSlug,
      settings: data.rulesDocument.enforce.settings,
      rules: data.rulesDocument.enforce.rules,
      modelOptions: data.modelOptions,
      modelSelectionLoaded: data.modelSelectionLoaded,
    }),
  );

  const guide = untrack(() =>
    createGuideController(data.organizationId, data.rulesDocument.guide.rules),
  );

  const learn = untrack(() =>
    createLearnRulesController(data.organizationId, data.rulesDocument.learn.rules),
  );

  let query = $state('');
  let addOpen = $state(false);
  let customGuideOpen = $state(false);
  let guideRemoveTarget = $state<Guide | null>(null);
  // Every card mounts collapsed by default; only a rule just added this
  // session opens to reveal its editor. A reload drops this set.
  let justAdded = $state<Set<string>>(new Set());

  function selectFamily(value: FamilyFilter): void {
    if (value !== family) onFamilyChange(value);
  }

  const roster = $derived(
    buildRoster(data.rulesDocument.enforce.rules, guide.rules, learn.rules),
  );

  function isAdded(entry: UnifiedRuleEntry): boolean {
    if (entry.family === 'enforce') {
      return enforce.configuredRules.has(entry.key as GuardrailRuleId);
    }
    if (entry.family === 'learn') {
      // The single learn policy is always present.
      return true;
    }
    return guide.addedIds.has(entry.id);
  }

  const catalogEntries = $derived(roster.map((entry) => ({ ...entry, added: isAdded(entry) })));

  const addedCounts = $derived({
    enforce: roster.filter((entry) => entry.family === 'enforce' && isAdded(entry)).length,
    guide: roster.filter((entry) => entry.family === 'guide' && isAdded(entry)).length,
    learn: roster.filter((entry) => entry.family === 'learn' && isAdded(entry)).length,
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
      count: addedCounts.enforce + addedCounts.guide + addedCounts.learn,
      icon: LayoutGrid,
    },
    { value: 'enforce', label: 'Enforce', count: addedCounts.enforce, icon: RULE_FAMILY_ICONS.enforce },
    { value: 'guide', label: 'Guide', count: addedCounts.guide, icon: RULE_FAMILY_ICONS.guide },
    { value: 'learn', label: 'Learn', count: addedCounts.learn, icon: RULE_FAMILY_ICONS.learn },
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
    if (entry.family === 'enforce') {
      const def = guardrailRules.find((rule) => rule.rule === entry.key);
      if (!def) return;
      if (!enforce.configuredRules.has(def.rule)) {
        justAdded = new Set(justAdded).add(entry.uid);
        void enforce.addRule(def);
      }
    } else if (entry.family === 'learn') {
      // The single learn policy is always provisioned; nothing to add.
      return;
    } else {
      const rule = guide.rules.find((item) => item.id === entry.id);
      if (!rule) return;
      if (!guide.addedIds.has(rule.id)) {
        justAdded = new Set(justAdded).add(entry.uid);
        void guide.addRule(rule);
      }
    }
    addOpen = false;
  }

  function handleApplyTemplate(template: GuardrailTemplate): void {
    addOpen = false;
    void enforce.applyTemplate(template);
  }

  function handleImport(): void {
    addOpen = false;
    enforce.openImport();
  }

  function confirmGuideRemove(): void {
    const target = guideRemoveTarget;
    guideRemoveTarget = null;
    if (target) void guide.removeRule(target);
  }

  async function handleCreateCustomGuide(
    configuration: CreateGuidePatch['configuration'],
  ): Promise<boolean> {
    const created = await guide.createCustomGuide(configuration);
    if (!created) return false;
    justAdded = new Set(justAdded).add(`guide:${created.id}`);
    customGuideOpen = false;
    return true;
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
            selectFamily(id === 'enforce' || id === 'guide' || id === 'learn' ? id : 'all')
          }
          label="Filter rules by type"
        />
      </ToolbarScrollTrack>
    {/snippet}

    {#snippet actions()}
      <EnforceToolbar c={enforce} />
    {/snippet}

    {#snippet menuItems()}
      <EnforceMenuItems c={enforce} quickActions />
    {/snippet}

    {#snippet primary()}
      <PrimaryAction onclick={() => (addOpen = true)}>
        <Plus class="size-3.5" />
        Add Rule
      </PrimaryAction>
    {/snippet}
  </PageToolbar>

  {#if family === 'guide'}
    <div class="flex items-center justify-between gap-3">
      <p class="text-label text-muted-foreground">
        Guides are delivered to agents as session context and a skill document; the agent applies
        the guides that fit its current task.
      </p>
      <Button
        variant="outline"
        size="sm"
        class="shrink-0"
        onclick={() => (customGuideOpen = true)}
      >
        <Plus class="size-3.5" />
        New guide
      </Button>
    </div>
  {/if}

  {#if visibleGroups.length === 0}
    <div class="flex flex-col items-start gap-3 rounded-2xl border border-dashed border-border/70 bg-card/50 p-8">
      <p class="text-body font-medium text-foreground">No rules here yet</p>
      <p class="max-w-md text-label text-muted-foreground">
        Add enforce rules to block or redact risky actions while the agent runs, guides to
        deliver standards to agents as context and skill, or learn rules to extract organization
        memory.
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
              {#if entry.family === 'enforce'}
                {@const def = guardrailRules.find((rule) => rule.rule === entry.key)}
                {@const estate = def ? enforce.ruleState[def.rule] : undefined}
                {@const modelStatus = def ? enforce.modelCoverage.byRule[def.rule] : undefined}
                {@const ruleStatus = def
                  ? deriveRuleStatus({
                      family: 'enforce',
                      enabled: estate?.enabled ?? false,
                      action: estate?.action,
                      transformLabel: ruleActionLabel(def, 'transform'),
                    })
                  : undefined}
                {#if def && estate && ruleStatus}
                  <RuleCard
                    title={def.label}
                    family="enforce"
                    subtitle={enforce.ruleActionDescription(def, estate.action)}
                    enabled={estate.enabled}
                    switchLabel={`${def.label} enabled`}
                    saving={enforce.saveStates[def.rule]?.phase === 'saving'}
                    statusTone={ruleStatus.tone}
                    initialExpanded={justAdded.has(entry.uid)}
                    bodyId={`enforce-card-${def.rule}`}
                    onEnabledChange={(checked) => {
                      estate.enabled = checked;
                      void enforce.persistRule(def.rule);
                    }}
                    saveState={enforce.saveStates[def.rule]}
                    onRevert={() => enforce.revertRule(def.rule)}
                    onRetry={() => enforce.retryRule(def.rule)}
                    onTest={() => enforce.openRuleTest(def)}
                    testLabel={`Test ${def.label}`}
                    testActive={enforce.testDialogOpen && enforce.testFocusRule === def.rule}
                  >
                    {#snippet status()}
                      <RuleStatusBadge
                        status={ruleStatus}
                        value={estate.action}
                        options={estate.enabled ? ruleActionChoices(def) : undefined}
                        onSelect={(value: string) =>
                          void enforce.setRuleAction(def.rule, value as GuardrailAction)
                        }
                      />
                    {/snippet}
                    {#snippet chips()}
                      {#if def.rule === 'tool_call_denylist' && enforce.hasEmptyToolCallDenylistRule()}
                        <span
                          class="inline-flex shrink-0 items-center gap-1 text-caption text-warning"
                          title="Add at least one policy rule so this guardrail can match requests."
                        >
                          <CircleAlert class="size-3" />
                          Needs setup
                        </span>
                      {:else if def.rule === 'semantic' && enforce.hasEmptySemanticRule()}
                        <span
                          class="inline-flex shrink-0 items-center gap-1 text-caption text-warning"
                          title="Write a policy so this guardrail can check traffic."
                        >
                          <CircleAlert class="size-3" />
                          Needs setup
                        </span>
                      {:else if def.rule === 'word_list' && enforce.hasEmptyWordListRule()}
                        <span
                          class="inline-flex shrink-0 items-center gap-1 text-caption text-warning"
                          title="Add at least one policy term before enabling this rule."
                        >
                          <CircleAlert class="size-3" />
                          Needs setup
                        </span>
                      {/if}
                      {#if enforce.saveStates[def.rule]?.phase === 'error'}
                        <span
                          class="inline-flex shrink-0 items-center gap-1 text-caption text-destructive"
                          title={enforce.saveStates[def.rule]?.error ?? 'Could not save changes.'}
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
                    {/snippet}
                    {#snippet menu()}
                      <DropdownMenu.Item
                        class="cursor-pointer text-label text-destructive"
                        onclick={() => enforce.requestRemove(def)}
                      >
                        Remove
                      </DropdownMenu.Item>
                    {/snippet}
                    <div class="rounded-xl bg-muted/40">
                      <GuardrailRuleConfig
                        rule={def}
                        state={estate}
                        modelOptions={enforce.modelOptions}
                        denylist={{
                          drafts: enforce.toolCallDenylistRuleDrafts,
                          add: enforce.addToolCallDenylistRule,
                          remove: enforce.removeToolCallDenylistRule,
                          setOperator: enforce.setToolCallDenylistOperator,
                        }}
                        semantic={{
                          drafts: enforce.semanticPolicyDrafts,
                          duplicateIds: enforce.duplicatePolicyIds,
                          add: enforce.addSemanticPolicy,
                          remove: enforce.removeSemanticPolicy,
                        }}
                        onSave={() => void enforce.persistRule(def.rule)}
                        onDraftInput={() => enforce.handleRuleDraftInput(def.rule)}
                      />
                    </div>
                  </RuleCard>
                {/if}
              {:else if entry.family === 'learn'}
                {#if learn.rule}
                  {@const learnStatus = deriveRuleStatus({
                    family: 'learn',
                    enabled: learn.rule.status === 'enabled',
                  })}
                  <RuleCard
                    title={learn.rule.name}
                    family="learn"
                    subtitle="Learns conventions and preferences from settled conversations"
                    enabled={learn.rule.status === 'enabled'}
                    switchLabel={`${learn.rule.name} enabled`}
                    saving={learn.savingIds.has(learn.rule.id)}
                    statusTone={learnStatus.tone}
                    bodyId={`learn-card-${learn.rule.id}`}
                    onEnabledChange={(enabled) => void learn.setStatus(enabled)}
                    saveState={learn.saveState}
                    onRevert={() => learn.revert()}
                    onRetry={() => learn.retry()}
                  >
                    {#snippet status()}
                      <RuleStatusBadge status={learnStatus} />
                    {/snippet}
                    {#snippet chips()}
                      {#if learn.saveState.phase === 'error'}
                        <span
                          class="inline-flex shrink-0 items-center gap-1 text-caption text-destructive"
                          title={learn.saveState.error ?? 'Could not save changes.'}
                        >
                          <CircleAlert class="size-3" />
                          Save failed
                        </span>
                      {/if}
                    {/snippet}
                    <LearnRuleEditor
                      rule={learn.rule}
                      draft={learn.editor}
                      modelOptions={data.memoryModelOptions}
                      saving={learn.savingIds.has(learn.rule.id)}
                      onFocusPointsChange={learn.setFocusPoints}
                      onExtractionModelChange={learn.setExtractionModel}
                    />
                  </RuleCard>
                {/if}
              {:else}
                {@const rule = guide.rules.find((item) => item.id === entry.id)}
                {@const editor = rule ? guide.editors[rule.id] : undefined}
                {@const guideStatus = deriveRuleStatus({
                  family: 'guide',
                  enabled: editor?.enabled ?? false,
                })}
                {#if rule && editor}
                  <RuleCard
                    title={rule.name}
                    family="guide"
                    subtitle={rule.description}
                    enabled={editor.enabled}
                    switchLabel={`${editor.enabled ? 'Disable' : 'Enable'} ${rule.name}`}
                    saving={guide.savingRuleIds.has(rule.id)}
                    statusTone={guideStatus.tone}
                    initialExpanded={justAdded.has(entry.uid)}
                    bodyId={`guide-card-${rule.id}`}
                    onEnabledChange={(enabled) => guide.handleEnabledChange(rule.id, enabled)}
                    saveState={guide.saveStates[rule.id]}
                    onRevert={() => guide.revertRule(rule.id)}
                    onRetry={() => guide.retryRule()}
                  >
                    {#snippet status()}
                      <RuleStatusBadge status={guideStatus} />
                    {/snippet}
                    {#snippet chips()}
                      {#if guide.saveStates[rule.id]?.phase === 'error'}
                        <span
                          class="inline-flex shrink-0 items-center gap-1 text-caption text-destructive"
                          title={guide.saveStates[rule.id]?.error ?? 'Could not save changes.'}
                        >
                          <CircleAlert class="size-3" />
                          Save failed
                        </span>
                      {:else if guide.invalidRuleIds.includes(rule.id)}
                        <span
                          class="inline-flex shrink-0 items-center gap-1 text-caption text-warning"
                          title="Fix the highlighted fields before this rule can save."
                        >
                          <CircleAlert class="size-3" />
                          Needs fix
                        </span>
                      {/if}
                    {/snippet}
                    {#snippet menu()}
                      <DropdownMenu.Item
                        class="cursor-pointer text-label text-destructive"
                        onclick={() => (guideRemoveTarget = rule)}
                      >
                        {rule.key === 'custom' ? 'Delete' : 'Remove'}
                      </DropdownMenu.Item>
                    {/snippet}
                    <GuideEditor
                      {rule}
                      {editor}
                      saving={guide.savingRuleIds.has(rule.id)}
                      onDraftChange={() => guide.handleDraftChange(rule.id)}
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

<AddRuleDialog
  open={addOpen}
  entries={catalogEntries}
  onSelect={handleSelectEntry}
  onClose={() => (addOpen = false)}
  onApplyTemplate={handleApplyTemplate}
  onImport={handleImport}
  applyingTemplate={enforce.applyingProfile}
/>

<CustomGuideDialog
  open={customGuideOpen}
  onClose={() => (customGuideOpen = false)}
  onCreate={handleCreateCustomGuide}
/>

<EnforceOverlays c={enforce} />

<EnforceBulkDialog c={enforce} />

<AlertDialog.Root
  open={guideRemoveTarget !== null}
  onOpenChange={(open) => {
    if (!open) guideRemoveTarget = null;
  }}
>
  <AlertDialog.Content class="z-(--z-popover)">
    <AlertDialog.Header>
      <AlertDialog.Title>
        {guideRemoveTarget?.key === 'custom'
          ? `Delete “${guideRemoveTarget.name}”?`
          : `Remove “${guideRemoveTarget?.name}”?`}
      </AlertDialog.Title>
      <AlertDialog.Description>
        {guideRemoveTarget?.key === 'custom'
          ? 'This custom guide will be deleted and stop being delivered to agents.'
          : 'Its configuration will be reset to the shipped defaults and the guide will stop being delivered to agents.'}
      </AlertDialog.Description>
    </AlertDialog.Header>
    <AlertDialog.Footer>
      <AlertDialog.Cancel>Cancel</AlertDialog.Cancel>
      <Button variant="destructive" onclick={confirmGuideRemove}>
        {guideRemoveTarget?.key === 'custom' ? 'Delete' : 'Remove'}
      </Button>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>

