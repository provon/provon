<script lang="ts">
  import { slide } from 'svelte/transition';
  import { goto } from '$app/navigation';
  import GuardrailTestPanel from '../../../../components/GuardrailTestPanel.svelte';
  import GuardrailEvidencePanel from '../../../../components/GuardrailEvidencePanel.svelte';
  import GuardrailCatalogSheet from '../../../../components/GuardrailCatalogSheet.svelte';
  import GuardrailImportDialog from '../../../../components/GuardrailImportDialog.svelte';
  import GuardrailRuleConfig from '../../../../components/GuardrailRuleConfig.svelte';
  import * as guardrailCatalog from '../../../../guardrail-rules';
  import type {
    GuardrailAction,
    GuardrailRuleDef as RuleDef,
    GuardrailRuleId,
    ParamField,
  } from '../../../../guardrail-rules';
  import {
    createSemanticPolicyDraft,
    duplicateSemanticPolicyIds,
    hasSemanticGuardrailConfig,
    hydrateSemanticPolicyDrafts,
    isSemanticPolicyComplete,
    serializeSemanticPolicyDrafts,
    type SemanticPolicyDraft,
  } from '../../../../semantic-guardrail-params';
  import { computeGuardrailModelCoverage } from '../../../../guardrail-model-coverage';
  import {
    guardrailTemplates,
    type GuardrailTemplate,
  } from '../../../../guardrail-templates';
  import {
    GUARDRAIL_PROFILE_SCHEMA,
    serializeGuardrailProfile,
    type GuardrailProfile,
  } from '@provon/guardrails/profile';
  import type { GatewayModelOption } from '$lib/gateway/provider-catalog';
  import { Button } from '$lib/components/ui/button';
  import PrimaryAction from '$lib/components/shell/PrimaryAction.svelte';
  import ResizableDetailDrawer from '$lib/components/shell/ResizableDetailDrawer.svelte';
  import { Segmented } from '$lib/components/ui/segmented';
  import * as Tooltip from '$lib/components/ui/tooltip';
  import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
  import * as AlertDialog from '$lib/components/ui/alert-dialog';
  import { Switch } from '$lib/components/ui/switch';
  import { cn } from '$lib/utils';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import GitBranch from '@lucide/svelte/icons/git-branch';
  import Cpu from '@lucide/svelte/icons/cpu';
  import Beaker from '@lucide/svelte/icons/beaker';
  import Plus from '@lucide/svelte/icons/plus';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import MoreHorizontal from '@lucide/svelte/icons/more-horizontal';
  import FileUp from '@lucide/svelte/icons/file-up';
  import FileDown from '@lucide/svelte/icons/file-down';
  import Copy from '@lucide/svelte/icons/copy';
  import Funnel from '@lucide/svelte/icons/funnel';
  import LoaderCircle from '@lucide/svelte/icons/loader-circle';
  import { untrack } from 'svelte';
  import type { GuardrailConfig, GuardrailMode } from '@provon/guardrails/types';
  import type {
    GatewayIntegrationConfig,
    GatewayPluginConfig,
    GatewaySettingsRecord,
  } from '@provon/gateway/settings/schema';
  import { toast } from 'svelte-sonner';
  import { apiClient } from '$lib/api/browser-client';
  import { updateGatewayGuardrails } from '$lib/api/gateway';
  import {
    normalizeGuardrailEvidenceCapture,
    type GuardrailEvidenceCaptureConfig,
  } from '@provon/guardrails/evidence-capture';
  import type { GatewayTraceCaptureMode } from '@provon/gateway/telemetry/trace-capture';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import { openSettings } from '../../../../../settings/settings-url';
  import {
    GUARDRAIL_HITS_RANGE,
    loadGuardrailHits,
    ruleHitsHref as guardrailHitsHref,
  } from '../../../../guardrail-hits';
  import type { GuardrailStats } from '@provon/observability/guardrails/query-service';
  import {
    createToolCallDenylistRuleDraft,
    isToolCallDenylistOperator,
    parseToolCallDenylistRuleDrafts,
    serializeToolCallDenylistRules,
    toolCallDenylistOperatorRequiresValue,
    type RuleState,
    type ToolCallDenylistRuleDraft,
  } from '../../../../guardrail-rule-state';

  let { data } = $props<{
    data: {
      projectId: string;
      projectSlug: string;
      project: { id: string; name: string; role: string };
      integration: GatewaySettingsRecord | null;
      initialHitStats: GuardrailStats | null;
      initialHitsError: string | null;
      modelOptions: GatewayModelOption[];
      modelSelectionLoaded: boolean;
      defaultCheckerModel: string;
    };
  }>();

  type ActiveSheet = 'add' | 'test' | 'evidence' | null;

  const {
    guardrailGroupOrder,
    guardrailGroupMeta: groupMeta,
    guardrailPluginIds,
    guardrailRules,
  } = guardrailCatalog;

  const numberFormat = new Intl.NumberFormat();

  const groupedRules = guardrailGroupOrder.map((group) => ({
    group,
    meta: groupMeta[group],
    rules: guardrailRules.filter((rule) => rule.group === group),
  }));

  function gatewayConfig(record: GatewaySettingsRecord | null): GatewayIntegrationConfig {
    return (record?.config as GatewayIntegrationConfig | undefined) ?? { providers: [] };
  }

  function gatewayGuardrails(record: GatewaySettingsRecord | null): GuardrailConfig {
    return gatewayConfig(record).guardrails ?? { mode: 'enforce' };
  }

  // Guardrail evidence capture is a slice of the guardrails profile and saves
  // through the same serialized guardrails write as mode/rules. Seeded from the
  // page load; normalize supplies the safe block+audit defaults for untouched
  // projects. The global capture mode stays owned by observability and only
  // drives the badge/notice here.
  let evidenceCapture = $state<GuardrailEvidenceCaptureConfig>(
    untrack(() =>
      normalizeGuardrailEvidenceCapture(gatewayGuardrails(data.integration).evidenceCapture),
    ),
  );
  const captureMode = $derived<GatewayTraceCaptureMode>(
    gatewayConfig(data.integration).observability?.traceCapture?.mode ?? 'filtered',
  );
  const captureSummary = $derived.by(() => {
    if (captureMode === 'off') {
      return {
        badge: 'Off',
        ariaLabel: 'Guardrail evidence capture: global capture is off',
        tone: 'off' as const,
      };
    }
    if (captureMode === 'all') {
      return {
        badge: 'All',
        ariaLabel: 'Guardrail evidence capture: global capture is all requests',
        tone: 'all' as const,
      };
    }
    const count = evidenceCapture.actions.length + (evidenceCapture.includeFailed ? 1 : 0);
    return {
      badge: String(count),
      ariaLabel: `Guardrail evidence capture: ${count} ${count === 1 ? 'signal' : 'signals'}`,
      tone: count === 0 ? ('off' as const) : ('filtered' as const),
    };
  });

  async function handleSaveEvidence(next: GuardrailEvidenceCaptureConfig): Promise<void> {
    evidenceCapture = next;
    await submitGuardrails('config');
  }

  function ruleConfig(rule: GuardrailRuleId): GatewayPluginConfig | undefined {
    return gatewayConfig(data.integration).plugins?.find(
      (entry) => entry.id === guardrailPluginIds[rule],
    );
  }

  function normalizeRuleParams(
    rule: RuleDef,
    params: Record<string, unknown>,
    defaultCheckerModel: string,
  ): RuleState['params'] {
    const result: RuleState['params'] = {};
    for (const field of rule.params) {
      const raw = params[field.key];
      if (field.kind === 'toolCallDenylistRules') {
        const rules = params.rules;
        result[field.key] =
          typeof raw === 'string'
            ? raw
            : Array.isArray(rules)
              ? JSON.stringify(rules)
              : field.default;
      } else if (field.kind === 'choiceList') {
        result[field.key] = Array.isArray(raw)
          ? raw.filter((entry): entry is string => typeof entry === 'string')
          : String(field.default)
              .split(',')
              .map((entry) => entry.trim())
              .filter(Boolean);
      } else if (field.kind === 'stringList') {
        result[field.key] = Array.isArray(raw)
          ? raw.filter((entry): entry is string => typeof entry === 'string').join(', ')
          : typeof raw === 'string'
            ? raw
            : field.default;
      } else if (field.kind === 'gatewayModel') {
        result[field.key] =
          typeof raw === 'string' && raw.trim() ? raw : defaultCheckerModel;
      } else if (field.kind === 'boolean') {
        result[field.key] = typeof raw === 'boolean' ? raw : Boolean(field.default);
      } else if (field.kind === 'choice') {
        result[field.key] =
          typeof raw === 'string' && (field.choices ?? []).some((choice) => choice.value === raw)
            ? raw
            : field.default;
      } else {
        result[field.key] = typeof raw === 'number' && Number.isFinite(raw) ? raw : field.default;
      }
    }
    return result;
  }

  function ruleStateFromConfig(rule: RuleDef, config: GatewayPluginConfig | undefined): RuleState {
    const params = config?.config ?? {};
    const savedAction = params.action as GuardrailAction | undefined;
    return {
      enabled: config?.enabled ?? false,
      action:
        savedAction && rule.actions.includes(savedAction) ? savedAction : rule.defaultAction,
      params: normalizeRuleParams(rule, params, data.defaultCheckerModel),
    };
  }

  function initialRuleState(): Record<string, RuleState> {
    const result: Record<string, RuleState> = {};
    for (const rule of guardrailRules) {
      result[rule.rule] = ruleStateFromConfig(rule, ruleConfig(rule.rule));
    }
    return result;
  }

  function initialConfiguredRules(): Set<GuardrailRuleId> {
    const result = new Set<GuardrailRuleId>();
    for (const rule of guardrailRules) {
      const config = ruleConfig(rule.rule);
      if (!config) continue;
      if (config.enabled !== false || configIsCustomized(rule, config.config)) {
        result.add(rule.rule);
      }
    }
    return result;
  }

  function configIsCustomized(rule: RuleDef, config: Record<string, unknown> | undefined): boolean {
    if (!config) return false;
    if (typeof config.action === 'string' && config.action !== rule.defaultAction) return true;
    return rule.params.some(
      (field) => config[field.key] !== undefined && !paramMatchesDefault(field, config[field.key]),
    );
  }

  function paramMatchesDefault(field: ParamField, raw: unknown): boolean {
    if (field.kind === 'toolCallDenylistRules') {
      if (typeof raw === 'string') {
        try {
          const parsed = JSON.parse(raw) as unknown;
          return Array.isArray(parsed) && parsed.length === 0;
        } catch {
          return false;
        }
      }
      return Array.isArray(raw) && raw.length === 0;
    }
    if (field.kind === 'choiceList' || field.kind === 'stringList') {
      const values = Array.isArray(raw)
        ? raw.filter((entry): entry is string => typeof entry === 'string')
        : String(raw)
            .split(',')
            .map((entry) => entry.trim())
            .filter(Boolean);
      const defaults = String(field.default)
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean);
      return arraysEqual(values, defaults);
    }
    if (field.kind === 'boolean') return raw === Boolean(field.default);
    if (field.kind === 'number') return Number(raw) === Number(field.default);
    return String(raw) === String(field.default);
  }

  function arraysEqual(left: string[], right: string[]): boolean {
    return left.length === right.length && left.every((entry, index) => entry === right[index]);
  }

  let guardrailMode = $state<GuardrailMode>(
    untrack(() => gatewayGuardrails(data.integration).mode),
  );
  let ruleState = $state<Record<GuardrailRuleId, RuleState>>(
    untrack(initialRuleState) as Record<GuardrailRuleId, RuleState>,
  );
  let configuredRules = $state<Set<GuardrailRuleId>>(untrack(initialConfiguredRules));
  let toolCallDenylistRuleDrafts = $state<ToolCallDenylistRuleDraft[]>(
    untrack(() =>
      parseToolCallDenylistRuleDrafts(
        String(ruleState.tool_call_denylist?.params.rulesJson ?? '[]'),
      ),
    ),
  );
  let semanticPolicyDrafts = $state<SemanticPolicyDraft[]>(
    untrack(() =>
      hydrateSemanticPolicyDrafts(
        ruleConfig('semantic')?.config?.policies,
        data.defaultCheckerModel,
      ),
    ),
  );
  const duplicatePolicyIds = $derived(duplicateSemanticPolicyIds(semanticPolicyDrafts));
  // Several rules can stay open at once; expanding one never closes another.
  let expandedRules = $state<Set<GuardrailRuleId>>(new Set());
  let pendingSaves = $state(0);
  let activeSheet = $state<ActiveSheet>(null);
  let testFocusRule = $state<GuardrailRuleId | null>(null);
  let importOpen = $state(false);
  let applyingProfile = $state(false);
  let removeTarget = $state<RuleDef | null>(null);

  // Complete-window telemetry aggregation; configuration never changes historical evidence.
  let hitStats = $state<GuardrailStats | null>(untrack(() => data.initialHitStats));
  let hitsError = $state<string | null>(untrack(() => data.initialHitsError));

  const guardrailsSubmitting = $derived(pendingSaves > 0 || applyingProfile);

  const filteredGuardrailGroups = $derived(
    groupedRules
      .map((group) => ({
        ...group,
        rules: group.rules.filter((rule) => configuredRules.has(rule.rule)),
      }))
      .filter((group) => group.rules.length > 0),
  );

  const modelCoverage = $derived(
    computeGuardrailModelCoverage({
      options: data.modelOptions,
      manifestsLoaded: data.modelSelectionLoaded,
      defaultCheckerModel: data.defaultCheckerModel,
      ruleStates: ruleState,
      semanticPolicies: semanticPolicyDrafts,
    }),
  );

  const modelButtonGap = $derived(modelCoverage.status === 'gap');
  const modelButtonLabel = $derived(modelButtonGap ? 'Set up models' : 'Guardrail models');

  // Quiet filter-chip chrome shared by the header status controls: borderless
  // pills that only wash on hover/active, matching the preset-view chips and
  // the adjacent ghost icon actions instead of outlined button chrome. The
  // gh-chip/gh-label/gh-count hooks let the header container query collapse
  // each chip to an icon-only square when horizontal space is tight.
  const headerChipClass =
    'gh-chip h-8 gap-1.5 rounded-full px-3 text-label font-medium text-muted-foreground shadow-none hover:bg-foreground/5 hover:text-foreground aria-expanded:bg-foreground/5 aria-expanded:text-foreground';
  const headerChipCountClass = 'gh-count shrink-0 text-micro font-medium tabular-nums';

  const modelTooltip = $derived.by(() => {
    const coverage = modelCoverage;
    const modelNoun = coverage.readyModelCount === 1 ? 'model' : 'models';
    if (coverage.status === 'gap') {
      const names = coverage.gapRuleIds.map(
        (id) => guardrailRules.find((rule) => rule.rule === id)?.label ?? id,
      );
      const ruleNoun = coverage.gapRuleIds.length === 1 ? 'check' : 'checks';
      return {
        title: `${coverage.gapRuleIds.length} model ${ruleNoun} need attention`,
        lines: [
          `${names.join(', ')} ${names.length === 1 ? 'needs' : 'need'} a working checker model.`,
          `${coverage.readyModelCount} ready ${modelNoun} configured.`,
        ],
      };
    }
    if (coverage.status === 'no-demand') {
      return {
        title: 'No model checks running',
        lines: [`All enabled guardrails run locally. ${coverage.readyModelCount} ready ${modelNoun} available.`],
      };
    }
    if (coverage.status === 'unknown') {
      const ruleNoun = coverage.demandRuleCount === 1 ? 'guardrail' : 'guardrails';
      return {
        title: 'Model availability unverified',
        lines: [
          `${coverage.demandRuleCount} model-powered ${ruleNoun} enabled; some checker models could not be verified.`,
        ],
      };
    }
    const ruleNoun = coverage.demandRuleCount === 1 ? 'guardrail' : 'guardrails';
    return {
      title: 'Model checks covered',
      lines: [
        `${coverage.readyModelCount} ready ${modelNoun} · ${coverage.demandRuleCount} model-powered ${ruleNoun} covered.`,
        ...(coverage.defaultModelLabel ? [`Default checker: ${coverage.defaultModelLabel}.`] : []),
      ],
    };
  });

  const modelButtonAriaLabel = $derived(
    modelButtonGap
      ? `Set up guardrail models: ${modelCoverage.gapRuleIds.length} need attention, ${modelCoverage.readyModelCount} available`
      : `Guardrail models: ${modelCoverage.readyModelCount} available, ${modelCoverage.demandRuleCount} model-powered guardrails enabled`,
  );

  const guardrailModeOptions = guardrailCatalog.GUARDRAIL_MODE_OPTIONS;

  let parallelChecksEnabled = $state(
    untrack(() => gatewayGuardrails(data.integration).parallelChecks === true),
  );

  let onEvaluationFailure = $state<GuardrailProfile['onEvaluationFailure']>(
    untrack(() => gatewayGuardrails(data.integration).onEvaluationFailure),
  );

  function currentProfile(): GuardrailProfile {
    return {
      schema: GUARDRAIL_PROFILE_SCHEMA,
      mode: guardrailMode,
      ...(parallelChecksEnabled ? { parallelChecks: true } : {}),
      ...(onEvaluationFailure ? { onEvaluationFailure } : {}),
      evidenceCapture,
      rules: guardrailRules
        .filter((rule) => configuredRules.has(rule.rule))
        .map((rule) => {
          const state = ruleState[rule.rule];
          return {
            rule: rule.rule,
            enabled: state?.enabled ?? false,
            action: state?.action ?? rule.defaultAction,
            params: buildGuardrailParams(rule),
          };
        }),
    };
  }

  function setGuardrailMode(value: string | undefined): void {
    if (value !== 'off' && value !== 'audit' && value !== 'enforce') return;
    guardrailMode = value;
    void submitGuardrails('toggle');
  }

  function toggleTestDrawer(): void {
    if (activeSheet === 'test') {
      activeSheet = null;
    } else {
      testFocusRule = null;
      activeSheet = 'test';
    }
  }

  function openRuleTest(rule: RuleDef): void {
    testFocusRule = rule.rule;
    activeSheet = 'test';
  }

  function closeTestDrawer(): void {
    activeSheet = null;
    testFocusRule = null;
  }

  // Saves are serialized instead of dropped: several chip toggles in quick
  // succession each persist their own snapshot, in order.
  let saveQueue: Promise<void> = Promise.resolve();

  async function submitGuardrails(intent: 'toggle' | 'config' = 'config'): Promise<void> {
    const profile = currentProfile();
    const modeAtRequest = guardrailMode;
    pendingSaves += 1;
    const run = saveQueue.then(async () => {
      try {
        await updateGatewayGuardrails(apiClient.withProject(data.project.id), profile);
        if (intent === 'toggle') {
          toast.success(
            modeAtRequest === 'off'
              ? 'Guardrails disabled'
              : modeAtRequest === 'audit'
                ? 'Guardrails auditing enabled'
                : 'Guardrails enforcement enabled',
          );
        }
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'Could not update guardrails');
      } finally {
        pendingSaves -= 1;
      }
    });
    saveQueue = run.catch(() => {});
    await run;
  }

  async function replaceProfile(profile: GuardrailProfile): Promise<void> {
    applyingProfile = true;
    const run = saveQueue.then(async () => {
      await updateGatewayGuardrails(apiClient.withProject(data.project.id), profile);
      applyProfileToState(profile);
      void refreshHitStats();
    });
    saveQueue = run.catch(() => {});
    try {
      await run;
    } finally {
      applyingProfile = false;
    }
  }

  function applyProfileToState(profile: GuardrailProfile): void {
    const entries = new Map(profile.rules.map((entry) => [entry.rule, entry]));
    const next = {} as Record<GuardrailRuleId, RuleState>;
    for (const rule of guardrailRules) {
      const entry = entries.get(rule.rule);
      next[rule.rule] = entry
        ? {
            enabled: entry.enabled,
            action: entry.action,
            params: normalizeRuleParams(rule, entry.params, data.defaultCheckerModel),
          }
        : {
            enabled: false,
            action: rule.defaultAction,
            params: normalizeRuleParams(rule, {}, data.defaultCheckerModel),
          };
    }
    ruleState = next;
    const denylistParams = entries.get('tool_call_denylist')?.params ?? {};
    const denylistRaw =
      typeof denylistParams.rulesJson === 'string'
        ? denylistParams.rulesJson
        : JSON.stringify(denylistParams.rules ?? []);
    toolCallDenylistRuleDrafts = parseToolCallDenylistRuleDrafts(denylistRaw);
    semanticPolicyDrafts = hydrateSemanticPolicyDrafts(
      entries.get('semantic')?.params.policies,
      data.defaultCheckerModel,
    );
    guardrailMode = profile.mode;
    parallelChecksEnabled = profile.parallelChecks === true;
    onEvaluationFailure = profile.onEvaluationFailure;
    evidenceCapture = normalizeGuardrailEvidenceCapture(profile.evidenceCapture);
    configuredRules = new Set(profile.rules.map((entry) => entry.rule));
    expandedRules = new Set();
  }

  async function applyTemplate(template: GuardrailTemplate): Promise<void> {
    try {
      await replaceProfile(template.profile);
      toast.success(`${template.name} applied in Audit mode`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not apply the template');
    }
  }

  function ruleActionDescription(rule: RuleDef, action: GuardrailAction): string {
    if (action === 'audit') return 'Logs matches only';
    if (action === 'block') return 'Blocks matching requests';
    return rule.group === 'data'
      ? 'Redacts content; blocks tool calls'
      : 'Limits matching requests';
  }

  async function refreshHitStats(): Promise<void> {
    try {
      hitStats = await loadGuardrailHits({
        client: apiClient.withProject(data.project.id),
        range: GUARDRAIL_HITS_RANGE,
      });
      hitsError = null;
    } catch (error) {
      hitsError = error instanceof Error ? error.message : 'Could not load guardrail hits.';
    }
  }

  function buildGuardrailParams(rule: RuleDef): Record<string, unknown> {
    if (rule.rule === 'semantic') {
      return {
        policies: serializeSemanticPolicyDrafts(
          semanticPolicyDrafts.filter(isSemanticPolicyComplete),
        ),
      };
    }
    const state = ruleState[rule.rule];
    const out: Record<string, unknown> = {};
    for (const field of rule.params) {
      const value = state?.params[field.key];
      if (field.kind === 'toolCallDenylistRules') {
        out[field.key] = serializeToolCallDenylistRules(toolCallDenylistRuleDrafts);
      } else if (field.kind === 'choiceList') {
        out[field.key] = Array.isArray(value)
          ? value.filter((entry): entry is string => typeof entry === 'string')
          : String(value ?? field.default)
              .split(',')
              .map((entry) => entry.trim())
              .filter(Boolean);
      } else if (field.kind === 'stringList') {
        out[field.key] = String(value ?? field.default)
          .split(',')
          .map((entry) => entry.trim())
          .filter(Boolean);
      } else if (field.kind === 'boolean') {
        out[field.key] = typeof value === 'boolean' ? value : Boolean(field.default);
      } else if (field.kind === 'choice') {
        out[field.key] = String(value ?? field.default);
      } else if (field.kind === 'gatewayModel') {
        out[field.key] = String(value ?? '');
      } else {
        out[field.key] = typeof value === 'number' && Number.isFinite(value) ? value : field.default;
      }
    }
    return out;
  }

  function isRuleExpanded(ruleKey: GuardrailRuleId): boolean {
    return expandedRules.has(ruleKey);
  }

  function toggleExpanded(ruleKey: GuardrailRuleId): void {
    const next = new Set(expandedRules);
    if (next.has(ruleKey)) next.delete(ruleKey);
    else next.add(ruleKey);
    expandedRules = next;
  }

  function expandRule(ruleKey: GuardrailRuleId): void {
    if (expandedRules.has(ruleKey)) return;
    expandedRules = new Set(expandedRules).add(ruleKey);
  }

  function addRule(rule: RuleDef): void {
    activeSheet = null;
    if (configuredRules.has(rule.rule)) {
      expandRule(rule.rule);
      return;
    }
    const state = ruleState[rule.rule];
    if (state) {
      if (rule.rule === 'word_list') {
        state.enabled = String(state.params.words ?? '').trim().length > 0;
      } else if (rule.rule === 'semantic') {
        state.enabled = semanticPolicyDrafts.some(isSemanticPolicyComplete);
      } else {
        state.enabled = true;
      }
    }
    configuredRules = new Set(configuredRules).add(rule.rule);
    expandRule(rule.rule);
    toast.success(
      ruleState[rule.rule]?.enabled
        ? `${rule.label} added`
        : `${rule.label} added — configure it, then enable`,
    );
    void submitGuardrails();
  }

  function confirmRemove(): void {
    const rule = removeTarget;
    if (!rule) return;
    configuredRules = new Set([...configuredRules].filter((entry) => entry !== rule.rule));
    expandedRules = new Set([...expandedRules].filter((entry) => entry !== rule.rule));
    removeTarget = null;
    toast.success(`${rule.label} removed`);
    void submitGuardrails();
  }

  function hasEmptyToolCallDenylistRule(): boolean {
    return (
      Boolean(ruleState.tool_call_denylist?.enabled) &&
      toolCallDenylistRuleDrafts.every((draft) => !draft.toolPattern.trim())
    );
  }

  function hasEmptySemanticRule(): boolean {
    const state = ruleState.semantic;
    if (!state?.enabled) return false;
    return !hasSemanticGuardrailConfig(semanticPolicyDrafts);
  }

  function hasEmptyWordListRule(): boolean {
    const state = ruleState.word_list;
    return Boolean(state?.enabled) && String(state.params.words ?? '').trim().length === 0;
  }

  function ruleHitCount(ruleId: GuardrailRuleId): number {
    return hitStats?.rules.find((entry) => entry.pluginId === guardrailPluginIds[ruleId])?.hitCount ?? 0;
  }

  function ruleHitsHref(ruleId: GuardrailRuleId): string {
    return hitStats ? guardrailHitsHref(data.projectSlug, guardrailPluginIds[ruleId], hitStats.range) : '';
  }

  function addToolCallDenylistRule(): void {
    toolCallDenylistRuleDrafts = [...toolCallDenylistRuleDrafts, createToolCallDenylistRuleDraft()];
  }

  function removeToolCallDenylistRule(index: number): void {
    toolCallDenylistRuleDrafts = toolCallDenylistRuleDrafts.filter((_, itemIndex) => itemIndex !== index);
    void submitGuardrails();
  }

  function nextSemanticPolicyId(): string {
    for (let candidate = semanticPolicyDrafts.length + 1; ; candidate += 1) {
      const id = `policy-${candidate}`;
      if (!semanticPolicyDrafts.some((draft) => draft.id.trim() === id)) return id;
    }
  }

  function addSemanticPolicy(): void {
    semanticPolicyDrafts = [
      ...semanticPolicyDrafts,
      createSemanticPolicyDraft({
        id: nextSemanticPolicyId(),
        model: data.defaultCheckerModel,
      }),
    ];
  }

  function removeSemanticPolicy(index: number): void {
    semanticPolicyDrafts = semanticPolicyDrafts.filter((_, itemIndex) => itemIndex !== index);
    void submitGuardrails();
  }

  function setToolCallDenylistOperator(draft: ToolCallDenylistRuleDraft, value: string | undefined): void {
    if (!isToolCallDenylistOperator(value)) return;
    draft.op = value;
    if (!toolCallDenylistOperatorRequiresValue(value)) draft.value = '';
    void submitGuardrails();
  }

  function exportProfile(): void {
    const json = serializeGuardrailProfile(currentProfile());
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `guardrails-${data.projectSlug}-${new Date().toISOString().slice(0, 10)}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
    toast.success('Guardrail profile exported');
  }

  async function copyProfile(): Promise<void> {
    try {
      await navigator.clipboard.writeText(serializeGuardrailProfile(currentProfile()));
      toast.success('Guardrail profile copied');
    } catch {
      toast.error('Could not copy the guardrail profile');
    }
  }
</script>

<svelte:head>
  <title>Guardrails · Provon</title>
</svelte:head>

<div class="flex w-full flex-col gap-6">
  <header class="w-full shrink-0">
    <Tooltip.Provider delayDuration={200}>
    <div class="guardrail-header-bar flex min-h-10 flex-wrap items-center justify-between gap-3">
      <div class="flex min-w-0 items-center gap-2">
        <h1 class="sr-only">Guardrails</h1>
        <Segmented
          value={guardrailMode}
          options={guardrailModeOptions}
          ariaLabel="Guardrail mode"
          onValueChange={(value) => setGuardrailMode(value)}
        />
        {#if guardrailsSubmitting}
          <LoaderCircle class="size-3.5 shrink-0 animate-spin text-muted-foreground" aria-label="Saving guardrails" />
        {/if}
        {#if hitsError}
          <span class="shrink-0 text-destructive" title={hitsError} aria-label="Guardrail hits unavailable">
            <CircleAlert class="size-3.5" />
          </span>
        {/if}
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <Tooltip.Root>
          <Tooltip.Trigger>
            {#snippet child({ props })}
              <Button
                {...props}
                type="button"
                variant="ghost"
                size="sm"
                class={headerChipClass}
                aria-haspopup="dialog"
                aria-expanded={activeSheet === 'evidence'}
                aria-label={captureSummary.ariaLabel}
                onclick={() => (activeSheet = 'evidence')}
              >
                <Funnel class="size-3.5 shrink-0" />
                <span class="gh-label">Capture</span>
                <span
                  class={cn(
                    headerChipCountClass,
                    captureSummary.tone === 'off'
                      ? 'text-warning-muted-foreground'
                      : 'text-muted-foreground',
                  )}
                  aria-hidden="true"
                >
                  {captureSummary.badge}
                </span>
              </Button>
            {/snippet}
          </Tooltip.Trigger>
          <Tooltip.Content side="bottom" sideOffset={6} class="max-w-72">
            {captureSummary.ariaLabel}
          </Tooltip.Content>
        </Tooltip.Root>
        <Tooltip.Root>
          <Tooltip.Trigger>
            {#snippet child({ props })}
              <Button
                {...props}
                type="button"
                variant="ghost"
                size="sm"
                class={cn(
                  headerChipClass,
                  modelButtonGap &&
                    'bg-warning-muted text-warning-muted-foreground hover:bg-warning-muted/80 hover:text-warning-muted-foreground',
                )}
                aria-label={modelButtonAriaLabel}
                onclick={() => openSettings(workspaceProjectRoutes.models(data.projectSlug))}
              >
                {#if modelButtonGap}
                  <CircleAlert class="size-3.5 shrink-0 text-warning" />
                {:else}
                  <Cpu
                    class={cn(
                      'size-3.5 shrink-0',
                      modelCoverage.status === 'covered'
                        ? 'text-success'
                        : 'text-muted-foreground/60',
                    )}
                  />
                {/if}
                <span class="gh-label">{modelButtonLabel}</span>
                <span
                  class={cn(
                    headerChipCountClass,
                    modelButtonGap
                      ? 'text-warning-muted-foreground'
                      : 'text-muted-foreground',
                  )}
                  aria-hidden="true"
                >
                  {modelCoverage.readyModelCount}
                </span>
              </Button>
            {/snippet}
          </Tooltip.Trigger>
          <Tooltip.Content side="bottom" sideOffset={6} class="max-w-72">
            <span class="flex flex-col gap-0.5">
              <span class="font-medium">{modelTooltip.title}</span>
              {#each modelTooltip.lines as line}
                <span>{line}</span>
              {/each}
            </span>
          </Tooltip.Content>
        </Tooltip.Root>
        <Tooltip.Root>
          <Tooltip.Trigger>
            {#snippet child({ props })}
              <Button {...props} type="button" variant="ghost" size="sm" class={cn(headerChipClass, activeSheet === 'test' && 'bg-muted text-foreground hover:bg-muted hover:text-foreground')} aria-pressed={activeSheet === 'test'} aria-label="Toggle guardrail test" onclick={toggleTestDrawer}>
                <Beaker class="size-3.5 shrink-0" />
                <span class="gh-label">Test guardrails</span>
              </Button>
            {/snippet}
          </Tooltip.Trigger>
          <Tooltip.Content side="bottom" sideOffset={6} class="text-caption">Test guardrails</Tooltip.Content>
        </Tooltip.Root>

        <DropdownMenu.Root>
          <DropdownMenu.Trigger>
            {#snippet child({ props })}
              <Button {...props} variant="ghost" size="icon-lg" class="text-muted-foreground hover:text-foreground" aria-label="More guardrail actions">
                <MoreHorizontal class="size-3.5" />
              </Button>
            {/snippet}
          </DropdownMenu.Trigger>
          <DropdownMenu.Content align="end" class="z-(--z-popover) w-48">
            <DropdownMenu.CheckboxItem
              class="cursor-pointer gap-2 text-label"
              checked={parallelChecksEnabled}
              onCheckedChange={(checked) => {
                parallelChecksEnabled = checked;
                void submitGuardrails('config');
              }}
            >
              <GitBranch class="size-3.5 shrink-0" />
              Parallel checks
            </DropdownMenu.CheckboxItem>
            <DropdownMenu.Separator />
            <DropdownMenu.Item class="cursor-pointer gap-2 text-label" onclick={() => (importOpen = true)}>
              <FileUp class="size-3.5" />
              Import JSON…
            </DropdownMenu.Item>
            <DropdownMenu.Item class="cursor-pointer gap-2 text-label" onclick={exportProfile}>
              <FileDown class="size-3.5" />
              Export JSON
            </DropdownMenu.Item>
            <DropdownMenu.Item class="cursor-pointer gap-2 text-label" onclick={() => void copyProfile()}>
              <Copy class="size-3.5" />
              Copy JSON
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Root>

        <PrimaryAction class="shrink-0" onclick={() => (activeSheet = 'add')}>
          <Plus class="size-3.5" />
          Add guardrail
        </PrimaryAction>
      </div>
    </div>
    </Tooltip.Provider>
  </header>

  <div class="flex min-w-0 items-start gap-3">
    <div class="min-w-0 w-full flex-1 pb-6">
      {#each filteredGuardrailGroups as { group, meta, rules } (group)}
        <section class="mt-6 first:mt-0">
          <h2 class="text-title font-medium">{meta.label}</h2>
          <div class="mt-2 grid gap-2">
            {#each rules as rule (rule.rule)}
              {@const state = ruleState[rule.rule]}
              {@const RuleIcon = rule.icon}
              {@const isExpanded = isRuleExpanded(rule.rule)}
              {@const hits = ruleHitCount(rule.rule)}
              {@const modelStatus = modelCoverage.byRule[rule.rule]}
              <div
                class={cn(
                  'rounded-2xl border border-border/60 transition-colors hover:bg-card',
                  isExpanded && 'bg-card',
                )}
              >
                <div class="flex items-center gap-2 p-2.5 pl-3">
                  <button
                    type="button"
                    class="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left outline-none"
                    title={rule.summary}
                    aria-expanded={isExpanded}
                    aria-controls={`guardrail-config-${rule.rule}`}
                    onclick={() => toggleExpanded(rule.rule)}
                  >
                    <span class="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                      <RuleIcon class="size-4" />
                    </span>
                    <span class="min-w-0 flex-1">
                      <span class="flex items-center gap-2">
                        <span class="truncate text-subhead font-medium">{rule.label}</span>
                        {#if rule.rule === 'tool_call_denylist' && hasEmptyToolCallDenylistRule()}
                          <span
                            class="inline-flex shrink-0 items-center gap-1 text-caption text-warning"
                            title="Add at least one policy rule so this guardrail can match requests."
                          >
                            <CircleAlert class="size-3" />
                            Needs setup
                          </span>
                        {:else if rule.rule === 'semantic' && hasEmptySemanticRule()}
                          <span
                            class="inline-flex shrink-0 items-center gap-1 text-caption text-warning"
                            title="Write a policy so this guardrail can check traffic."
                          >
                            <CircleAlert class="size-3" />
                            Needs setup
                          </span>
                        {:else if rule.rule === 'word_list' && hasEmptyWordListRule()}
                          <span
                            class="inline-flex shrink-0 items-center gap-1 text-caption text-warning"
                            title="Add at least one policy term before enabling this rule."
                          >
                            <CircleAlert class="size-3" />
                            Needs setup
                          </span>
                        {/if}
                      </span>
                      <span class="mt-0.5 flex min-w-0 items-center gap-1.5 text-label text-muted-foreground">
                        <span class="min-w-0 truncate">{ruleActionDescription(rule, state.action)}</span>
                        {#if modelStatus?.chipLabel}
                          <span
                            class={cn(
                              'inline-flex max-w-44 shrink-0 items-center gap-1 rounded-md border px-1.5 py-px text-micro font-medium leading-4',
                              modelStatus.chipTone === 'warn' &&
                                'border-warning/30 bg-warning-muted text-warning-muted-foreground',
                              modelStatus.chipTone === 'ok' &&
                                'border-success/25 bg-success-muted text-success-muted-foreground',
                              modelStatus.chipTone === 'neutral' && 'border-border bg-muted text-muted-foreground',
                            )}
                            title={modelStatus.detail}
                          >
                            {#if modelStatus.chipTone === 'warn'}
                              <CircleAlert class="size-2.5 shrink-0" />
                            {/if}
                            <span class="truncate">{modelStatus.chipLabel}</span>
                          </span>
                        {/if}
                        {#if state.enabled && hitStats && !hitsError && hits > 0}
                          <span class="shrink-0">· {numberFormat.format(hits)} {hits === 1 ? 'match' : 'matches'}</span>
                        {/if}
                      </span>
                    </span>
                    <ChevronDown
                      class={cn(
                        'size-4 shrink-0 text-muted-foreground transition-transform duration-150',
                        isExpanded && 'rotate-180',
                      )}
                    />
                  </button>

                  <Switch
                    bind:checked={state.enabled}
                    size="sm"
                    aria-label={`${rule.label} enabled`}
                    onCheckedChange={(checked) => {
                      if (checked) expandRule(rule.rule);
                      void submitGuardrails();
                    }}
                  />
                  <DropdownMenu.Root>
                    <DropdownMenu.Trigger>
                      {#snippet child({ props })}
                        <button
                          {...props}
                          type="button"
                          class="flex size-7 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground"
                          aria-label={`More actions for ${rule.label}`}
                        >
                          <MoreHorizontal class="size-4" />
                        </button>
                      {/snippet}
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Content align="end" class="z-(--z-popover) w-44">
                      <DropdownMenu.Item class="cursor-pointer text-label" onclick={() => expandRule(rule.rule)}>
                        Configure
                      </DropdownMenu.Item>
                      <DropdownMenu.Item class="cursor-pointer gap-2 text-label" onclick={() => openRuleTest(rule)}>
                        <Beaker class="size-3.5" />
                        Test this rule
                      </DropdownMenu.Item>
                      <DropdownMenu.Item
                        class="cursor-pointer text-label"
                        disabled={!hitStats || hits === 0}
                        onclick={() => {
                          const href = ruleHitsHref(rule.rule);
                          if (href) void goto(href);
                        }}
                      >
                        View matches
                      </DropdownMenu.Item>
                      <DropdownMenu.Separator />
                      <DropdownMenu.Item
                        class="cursor-pointer text-label text-destructive"
                        onclick={() => (removeTarget = rule)}
                      >
                        Remove
                      </DropdownMenu.Item>
                    </DropdownMenu.Content>
                  </DropdownMenu.Root>
                </div>

                {#if isExpanded}
                  <div
                    id={`guardrail-config-${rule.rule}`}
                    transition:slide={{ duration: 150 }}
                    class="px-2 pb-2"
                  >
                    <div class="rounded-xl bg-muted/40">
                      <GuardrailRuleConfig
                        {rule}
                        {state}
                        modelOptions={data.modelOptions}
                        denylist={{
                          drafts: toolCallDenylistRuleDrafts,
                          add: addToolCallDenylistRule,
                          remove: removeToolCallDenylistRule,
                          setOperator: setToolCallDenylistOperator,
                        }}
                        semantic={{
                          drafts: semanticPolicyDrafts,
                          duplicateIds: duplicatePolicyIds,
                          add: addSemanticPolicy,
                          remove: removeSemanticPolicy,
                        }}
                        onSave={() => void submitGuardrails()}
                      />
                    </div>
                  </div>
                {/if}
              </div>
            {/each}
          </div>
        </section>
      {/each}

      {#if filteredGuardrailGroups.length === 0}
        <div class="mt-6">
          <h2 class="text-title font-medium">No guardrails yet</h2>
          <p class="mt-1 text-body text-muted-foreground">
            Start with a template, or add a rule of your own.
          </p>

          <div class="mt-5 grid gap-x-6 gap-y-2 sm:grid-cols-2">
            {#each guardrailTemplates as template (template.id)}
              {@const TemplateIcon = template.icon}
              <button
                type="button"
                class="group flex cursor-pointer items-start gap-3 rounded-2xl border border-border/60 p-3 text-left transition-colors hover:bg-card disabled:pointer-events-none disabled:opacity-50"
                aria-label={`Apply ${template.name}`}
                title={`Apply ${template.name}`}
                disabled={applyingProfile}
                onclick={() => void applyTemplate(template)}
              >
                <span class="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                  <TemplateIcon class="size-4" />
                </span>
                <span class="min-w-0 flex-1">
                  <span class="block text-subhead font-medium">{template.name}</span>
                  <span class="mt-0.5 line-clamp-2 block text-label leading-snug text-muted-foreground">
                    {template.summary}
                  </span>
                </span>
                <Plus class="mt-2 size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />
              </button>
            {/each}
          </div>

          <Button
            variant="ghost"
            class="-ml-2 mt-3 h-8 rounded-full px-3 text-label text-muted-foreground"
            onclick={() => (importOpen = true)}
          >
            Import a profile…
          </Button>
        </div>
      {/if}
    </div>

    {#if activeSheet === 'test'}
      <ResizableDetailDrawer
        onClose={closeTestDrawer}
        hideCloseButton
        initialFocus="content"
        initialWidth={416}
        minWidth={360}
        resizeHandleLabel="Resize guardrail test panel"
      >
        <GuardrailTestPanel
          projectId={data.project.id}
          draft={currentProfile()}
          focusRuleId={testFocusRule}
          onClearFocus={() => (testFocusRule = null)}
          onConfigureModels={() => openSettings(workspaceProjectRoutes.models(data.projectSlug))}
          onClose={closeTestDrawer}
        />
      </ResizableDetailDrawer>
    {/if}

    {#if activeSheet === 'evidence'}
      <ResizableDetailDrawer
        onClose={() => (activeSheet = null)}
        hideCloseButton
        initialFocus="content"
        initialWidth={416}
        minWidth={360}
        resizeHandleLabel="Resize guardrail evidence panel"
      >
        <GuardrailEvidencePanel
          value={evidenceCapture}
          globalMode={captureMode}
          submitting={guardrailsSubmitting}
          onSave={handleSaveEvidence}
          onClose={() => (activeSheet = null)}
        />
      </ResizableDetailDrawer>
    {/if}
  </div>

  <GuardrailCatalogSheet
    open={activeSheet === 'add'}
    groups={groupedRules}
    configured={configuredRules}
    onSelect={addRule}
    onClose={() => (activeSheet = null)}
  />

  <GuardrailImportDialog
    open={importOpen}
    currentProfile={currentProfile()}
    modelOptions={data.modelOptions}
    applying={applyingProfile}
    onApply={replaceProfile}
    onClose={() => (importOpen = false)}
  />

  <AlertDialog.Root open={removeTarget !== null} onOpenChange={(open) => { if (!open) removeTarget = null; }}>
    <AlertDialog.Content>
      <AlertDialog.Header>
        <AlertDialog.Title>Remove "{removeTarget?.label}"?</AlertDialog.Title>
        <AlertDialog.Description>
          Its configuration will be deleted. Match history stays in traces.
        </AlertDialog.Description>
      </AlertDialog.Header>
      <AlertDialog.Footer>
        <AlertDialog.Cancel>Cancel</AlertDialog.Cancel>
        <Button variant="destructive" onclick={confirmRemove}>Remove</Button>
      </AlertDialog.Footer>
    </AlertDialog.Content>
  </AlertDialog.Root>
</div>

<style>
  /* The header row is the containment context: labels collapse to icons based
     on the actual available header width (viewport + sidebar), not a global
     viewport breakpoint. The chip root is the shared Button component rendered
     through a Tooltip child snippet, so its sizing rule is global to reach it. */
  .guardrail-header-bar {
    container-type: inline-size;
  }

  @container (max-width: 60rem) {
    :global(.gh-chip) {
      width: 2.25rem;
      height: 2.25rem;
      padding-inline: 0;
    }

    :global(.gh-label),
    :global(.gh-count) {
      display: none;
    }
  }
</style>
