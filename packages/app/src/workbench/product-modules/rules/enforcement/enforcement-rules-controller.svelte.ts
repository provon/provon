import { untrack } from 'svelte';
import { toast } from 'svelte-sonner';
import { apiClient } from '$lib/api/browser-client';
import { patchRule, saveEnforcementSettings } from '$lib/api/rules';
import type { GatewayModelOption } from '$lib/gateway/provider-catalog';
import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
import type { GuardrailConfig, GuardrailRule } from '@provon/guardrails/types';
import type { GuardrailStats } from '@provon/observability/guardrails/query-service';
import {
  GUARDRAIL_PROFILE_SCHEMA,
  serializeGuardrailProfile,
  type GuardrailProfile,
} from '@provon/guardrails/profile';
import {
  computeGuardrailModelCoverage,
  selectGuardrailModelStack,
} from '../../guardrails/guardrail-model-coverage';
import { guardrailTemplates, type GuardrailTemplate } from '../../guardrails/guardrail-templates';
import {
  guardrailGroupOrder,
  guardrailGroupMeta,
  guardrailPluginIds,
  guardrailRules,
  type GuardrailAction,
  type GuardrailRuleDef as RuleDef,
  type GuardrailRuleId,
  type ParamField,
} from '../../guardrails/guardrail-rules';
import {
  createSemanticPolicyDraft,
  duplicateSemanticPolicyIds,
  hasSemanticGuardrailConfig,
  hydrateSemanticPolicyDrafts,
  isSemanticPolicyComplete,
  serializeSemanticPolicyDrafts,
  type SemanticPolicyDraft,
} from '../../guardrails/semantic-guardrail-params';
import {
  GUARDRAIL_HITS_RANGE,
  loadGuardrailHits,
  ruleHitsHref as guardrailHitsHref,
} from '../../guardrails/guardrail-hits';
import {
  createToolCallDenylistRuleDraft,
  isToolCallDenylistOperator,
  parseToolCallDenylistRuleDrafts,
  serializeToolCallDenylistRules,
  toolCallDenylistOperatorRequiresValue,
  type RuleState,
  type ToolCallDenylistRuleDraft,
} from '../../guardrails/guardrail-rule-state';
import { openSettings } from '../../settings/settings-url';
import { cleanRuleSave, RULE_SAVED_FLASH_MS, type RuleSaveState } from '../rule-save-state';

/**
 * The serialized page document the enforcement surface boots from. This is
 * exactly the `data` prop shape of the legacy EnforcementRulesSection.
 */
export interface EnforcementControllerData {
  projectId: string;
  projectSlug: string;
  settings: GuardrailConfig;
  rules: GuardrailRule[];
  initialHitStats: GuardrailStats | null;
  initialHitsError: string | null;
  modelOptions: GatewayModelOption[];
  modelSelectionLoaded: boolean;
  defaultCheckerModel: string;
}

type ActiveSheet = 'add' | 'test' | null;

/**
 * Owns every reactive enforcement concern: rule/edit state, the serialized
 * save queue, per-rule actions and bulk posture, parallel/evaluation
 * settings, model coverage, hit aggregation, denylist/semantic drafts,
 * templates, profile import/export, and the test/remove overlay
 * state. The unified Rules workspace renders the shared RuleCard
 * (enforcement body + menu) plus EnforcementToolbar / EnforcementOverlays
 * against this single controller.
 */
export function createEnforcementController(data: EnforcementControllerData) {
  const numberFormat = new Intl.NumberFormat();

  const groupedRules = guardrailGroupOrder.map((group) => ({
    group,
    meta: guardrailGroupMeta[group],
    rules: guardrailRules.filter((rule) => rule.group === group),
  }));

  const guardrailRuleById = $derived(
    new Map<string, GuardrailRule>(
      data.rules.map((rule: GuardrailRule): [string, GuardrailRule] => [rule.id, rule]),
    ),
  );

  function ruleRecord(rule: GuardrailRuleId): GuardrailRule | undefined {
    return guardrailRuleById.get(guardrailPluginIds[rule]);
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
        result[field.key] = typeof raw === 'string' && raw.trim() ? raw : defaultCheckerModel;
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

  function ruleStateFromRecord(rule: RuleDef, record: GuardrailRule | undefined): RuleState {
    const params = record?.config ?? {};
    const savedAction = params.action as GuardrailAction | undefined;
    return {
      enabled: record?.enabled ?? false,
      action: savedAction && rule.actions.includes(savedAction) ? savedAction : rule.defaultAction,
      params: normalizeRuleParams(rule, params, data.defaultCheckerModel),
      recordDestination: record?.recordDestination ?? 'trace',
    };
  }

  function defaultRuleState(rule: RuleDef): RuleState {
    return {
      enabled: false,
      action: rule.defaultAction,
      params: normalizeRuleParams(rule, {}, data.defaultCheckerModel),
      recordDestination: 'trace',
    };
  }

  function initialRuleState(): Record<string, RuleState> {
    const result: Record<string, RuleState> = {};
    for (const rule of guardrailRules) {
      result[rule.rule] = ruleStateFromRecord(rule, ruleRecord(rule.rule));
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

  function initialConfiguredRules(): Set<GuardrailRuleId> {
    const result = new Set<GuardrailRuleId>();
    for (const rule of guardrailRules) {
      const record = ruleRecord(rule.rule);
      if (!record) continue;
      if (record.enabled !== false || configIsCustomized(rule, record.config)) {
        result.add(rule.rule);
      }
    }
    return result;
  }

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
        ruleRecord('semantic')?.config?.policies,
        data.defaultCheckerModel,
      ),
    ),
  );
  const duplicatePolicyIds = $derived(duplicateSemanticPolicyIds(semanticPolicyDrafts));

  // Per-card persistence state, shared with the diagnosis families through
  // the same RuleSaveState contract.
  const saveStates = $state<Record<GuardrailRuleId, RuleSaveState>>(
    Object.fromEntries(guardrailRules.map((rule) => [rule.rule, cleanRuleSave()])) as Record<
      GuardrailRuleId,
      RuleSaveState
    >,
  );
  interface ConfirmedRuleSnapshot {
    state: RuleState;
    denylist?: ToolCallDenylistRuleDraft[];
    semantic?: SemanticPolicyDraft[];
  }
  // Last server-confirmed slice per rule, used by per-card Revert. The two
  // structured editors own a single global draft array each, but each belongs
  // to exactly one rule, so they are snapshotted with that rule.
  const confirmedSnapshots = new Map<GuardrailRuleId, ConfirmedRuleSnapshot>();
  const savedFlashTimers = new Map<GuardrailRuleId, ReturnType<typeof setTimeout>>();
  const draftSaveTimers = new Map<GuardrailRuleId, ReturnType<typeof setTimeout>>();

  // Rule configs and editors are JSON-serializable data; JSON cloning also
  // unwraps Svelte reactive proxies, which structuredClone rejects here.
  function cloneConfirmed<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
  }

  function captureConfirmed(ruleKey: GuardrailRuleId): void {
    const snapshot: ConfirmedRuleSnapshot = {
      state: cloneConfirmed(ruleState[ruleKey]),
    };
    if (ruleKey === 'tool_call_denylist') {
      snapshot.denylist = cloneConfirmed(toolCallDenylistRuleDrafts);
    } else if (ruleKey === 'semantic') {
      snapshot.semantic = cloneConfirmed(semanticPolicyDrafts);
    }
    confirmedSnapshots.set(ruleKey, snapshot);
  }

  for (const rule of guardrailRules) captureConfirmed(rule.rule);

  function setRuleSaveState(
    ruleKey: GuardrailRuleId,
    phase: RuleSaveState['phase'],
    error: string | null = null,
  ): void {
    saveStates[ruleKey] = { phase, error };
  }

  function flashRuleSaved(ruleKey: GuardrailRuleId): void {
    setRuleSaveState(ruleKey, 'saved');
    const existing = savedFlashTimers.get(ruleKey);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      savedFlashTimers.delete(ruleKey);
      if (saveStates[ruleKey]?.phase === 'saved') setRuleSaveState(ruleKey, 'clean');
    }, RULE_SAVED_FLASH_MS);
    savedFlashTimers.set(ruleKey, timer);
  }

  /** Continuous text input: mark dirty and debounce a commit. */
  function handleRuleDraftInput(ruleKey: GuardrailRuleId): void {
    if (saveStates[ruleKey]?.phase !== 'saving') setRuleSaveState(ruleKey, 'dirty');
    const existing = draftSaveTimers.get(ruleKey);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      draftSaveTimers.delete(ruleKey);
      void persistRule(ruleKey);
    }, 500);
    draftSaveTimers.set(ruleKey, timer);
  }

  /** Discard uncommitted edits and restore the last confirmed slice. */
  function revertRule(ruleKey: GuardrailRuleId): void {
    const draftTimer = draftSaveTimers.get(ruleKey);
    if (draftTimer) clearTimeout(draftTimer);
    draftSaveTimers.delete(ruleKey);
    const flashTimer = savedFlashTimers.get(ruleKey);
    if (flashTimer) clearTimeout(flashTimer);
    savedFlashTimers.delete(ruleKey);

    const snapshot = confirmedSnapshots.get(ruleKey);
    if (snapshot) {
      ruleState[ruleKey] = cloneConfirmed(snapshot.state);
      if (snapshot.denylist) toolCallDenylistRuleDrafts = cloneConfirmed(snapshot.denylist);
      if (snapshot.semantic) semanticPolicyDrafts = cloneConfirmed(snapshot.semantic);
    }
    setRuleSaveState(ruleKey, 'clean');
  }

  function retryRule(ruleKey: GuardrailRuleId): void {
    void persistRule(ruleKey);
  }

  // Bulk Observe-all / Pause-all confirmation. Owned by the controller so the
  // wide overflow menu and the narrow PageToolbar menu share one dialog.
  let bulkKind = $state<'observe' | 'pause' | null>(null);
  let bulkRunning = $state(false);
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
  // Concrete checker models behind the header Models chip (Trackers-style
  // avatar stack). Count/+N uses model routes; identical vendor logos collapse
  // to one overlapping avatar.
  const modelStack = $derived(selectGuardrailModelStack(modelCoverage, data.modelOptions));
  const modelAvatars = $derived.by(() => {
    const seen = new Set<string>();
    const avatars: Array<{ key: string; iconHref: string; label: string }> = [];
    for (const entry of modelStack) {
      const dedupeKey = entry.iconHref || entry.value;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      avatars.push({ key: entry.value, iconHref: entry.iconHref, label: entry.label });
    }
    return avatars;
  });

  const modelTooltip = $derived.by(() => {
    const coverage = modelCoverage;
    const modelNoun = coverage.readyModelCount === 1 ? 'model' : 'models';
    if (coverage.status === 'gap') {
      const names = coverage.gapRuleIds.map(
        (id) => guardrailRules.find((rule) => rule.rule === id)?.label ?? id,
      );
      const ruleNoun = coverage.gapRuleIds.length === 1 ? 'check' : 'checks';
      return {
        tone: 'warning' as const,
        title: `${coverage.gapRuleIds.length} model ${ruleNoun} need attention`,
        lines: [
          `${names.join(', ')} ${names.length === 1 ? 'needs' : 'need'} a working checker model.`,
          `${coverage.readyModelCount} ready ${modelNoun} configured.`,
        ],
      };
    }
    if (coverage.status === 'no-demand') {
      return {
        tone: 'neutral' as const,
        title: 'No model checks running',
        lines: [
          'All enabled guardrails run locally.',
          `${coverage.readyModelCount} ready ${modelNoun} available.`,
        ],
      };
    }
    if (coverage.status === 'unknown') {
      const ruleNoun = coverage.demandRuleCount === 1 ? 'guardrail' : 'guardrails';
      return {
        tone: 'warning' as const,
        title: 'Model availability unverified',
        lines: [
          `${coverage.demandRuleCount} model-powered ${ruleNoun} enabled.`,
          'Some checker models could not be verified.',
        ],
      };
    }
    const ruleNoun = coverage.demandRuleCount === 1 ? 'guardrail' : 'guardrails';
    return {
      tone: 'success' as const,
      title: 'Model checks covered',
      lines: [
        `${coverage.readyModelCount} ready ${modelNoun} available.`,
        `${coverage.demandRuleCount} model-powered ${ruleNoun} covered.`,
        ...(coverage.defaultModelLabel ? [`Default checker: ${coverage.defaultModelLabel}.`] : []),
      ],
    };
  });

  const modelButtonAriaLabel = $derived(
    modelButtonGap
      ? `Set up guardrail models: ${modelCoverage.gapRuleIds.length} need attention, ${modelCoverage.readyModelCount} available`
      : `Guardrail models: ${modelCoverage.readyModelCount} available, ${modelCoverage.demandRuleCount} model-powered guardrails enabled`,
  );

  let parallelChecksEnabled = $state(untrack(() => data.settings.parallelChecks === true));

  let onEvaluationFailure = $state<GuardrailProfile['onEvaluationFailure']>(
    untrack(() => data.settings.onEvaluationFailure),
  );

  function currentProfile(): GuardrailProfile {
    return {
      schema: GUARDRAIL_PROFILE_SCHEMA,
      ...(parallelChecksEnabled ? { parallelChecks: true } : {}),
      ...(onEvaluationFailure ? { onEvaluationFailure } : {}),
      rules: guardrailRules
        .filter((rule) => configuredRules.has(rule.rule))
        .map((rule) => {
          const state = ruleState[rule.rule];
          return {
            rule: rule.rule,
            enabled: state?.enabled ?? false,
            action: state?.action ?? rule.defaultAction,
            params: buildGuardrailParams(rule),
            ...(state?.recordDestination === 'finding'
              ? { recordDestination: 'finding' as const }
              : {}),
          };
        }),
    };
  }

  function currentSettings(): GuardrailConfig {
    return {
      ...(parallelChecksEnabled ? { parallelChecks: true } : {}),
      ...(onEvaluationFailure ? { onEvaluationFailure } : {}),
    };
  }

  /** Native plugin config (`action` plus the catalog params) for one rule. */
  function ruleNativeConfig(rule: RuleDef): Record<string, unknown> {
    const state = ruleState[rule.rule];
    return {
      action: state?.action ?? rule.defaultAction,
      ...buildGuardrailParams(rule),
    };
  }

  function setParallelChecks(checked: boolean): void {
    parallelChecksEnabled = checked;
    void persistSettings();
  }

  function openRuleTest(rule: RuleDef): void {
    testFocusRule = rule.rule;
    activeSheet = 'test';
  }

  function closeTestDrawer(): void {
    activeSheet = null;
    testFocusRule = null;
  }

  function clearTestFocus(): void {
    testFocusRule = null;
  }

  function openImport(): void {
    importOpen = true;
  }

  function closeImport(): void {
    importOpen = false;
  }

  function openModelSettings(): void {
    openSettings(workspaceProjectRoutes.models(data.projectSlug));
  }

  // Saves are serialized instead of dropped: several chip toggles in quick
  // succession each persist their own snapshot, in order.
  let saveQueue: Promise<void> = Promise.resolve();

  async function persistSettings(): Promise<void> {
    const settings = currentSettings();
    pendingSaves += 1;
    const run = saveQueue.then(async () => {
      try {
        await saveEnforcementSettings(apiClient.withProject(data.projectId), settings);
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'Could not update guardrails');
      } finally {
        pendingSaves -= 1;
      }
    });
    saveQueue = run.catch(() => {});
    await run;
  }

  async function persistRule(ruleKey: GuardrailRuleId): Promise<void> {
    const rule = guardrailRules.find((entry) => entry.rule === ruleKey);
    if (!rule) return;
    const draftTimer = draftSaveTimers.get(ruleKey);
    if (draftTimer) {
      clearTimeout(draftTimer);
      draftSaveTimers.delete(ruleKey);
    }
    // Capture the snapshot synchronously so queued writes keep their order.
    const state = ruleState[ruleKey];
    const patch = {
      enabled: state?.enabled ?? false,
      config: ruleNativeConfig(rule),
      recordDestination: state?.recordDestination ?? 'trace',
    };
    pendingSaves += 1;
    setRuleSaveState(ruleKey, 'saving');
    const run = saveQueue.then(async () => {
      try {
        await patchRule(apiClient.withProject(data.projectId), guardrailPluginIds[ruleKey], patch);
        captureConfirmed(ruleKey);
        flashRuleSaved(ruleKey);
      } catch (error) {
        const message = error instanceof Error ? error.message : `Could not save ${rule.label}`;
        setRuleSaveState(ruleKey, 'error', message);
        toast.error(message);
      } finally {
        pendingSaves -= 1;
      }
    });
    saveQueue = run.catch(() => {});
    await run;
  }

  /** Converge every built-in row and the family settings after a profile import/template. */
  async function persistEnforcementDocument(): Promise<void> {
    const settings = currentSettings();
    const patches = guardrailRules.map((rule) => ({
      pluginId: guardrailPluginIds[rule.rule],
      patch: {
        enabled: ruleState[rule.rule]?.enabled ?? false,
        config: ruleNativeConfig(rule),
        recordDestination: ruleState[rule.rule]?.recordDestination ?? 'trace',
      },
    }));
    pendingSaves += 1;
    const run = saveQueue.then(async () => {
      const client = apiClient.withProject(data.projectId);
      await saveEnforcementSettings(client, settings);
      for (const item of patches) {
        await patchRule(client, item.pluginId, item.patch);
      }
    });
    saveQueue = run.catch(() => {});
    try {
      await run;
      for (const rule of guardrailRules) captureConfirmed(rule.rule);
    } finally {
      pendingSaves -= 1;
    }
  }

  async function replaceProfile(profile: GuardrailProfile): Promise<void> {
    applyingProfile = true;
    applyProfileToState(profile);
    try {
      await persistEnforcementDocument();
      void refreshHitStats();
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
            recordDestination: entry.recordDestination ?? 'trace',
          }
        : {
            enabled: false,
            action: rule.defaultAction,
            params: normalizeRuleParams(rule, {}, data.defaultCheckerModel),
            recordDestination: 'trace',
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
    parallelChecksEnabled = profile.parallelChecks === true;
    onEvaluationFailure = profile.onEvaluationFailure;
    configuredRules = new Set(profile.rules.map((entry) => entry.rule));
    for (const rule of guardrailRules) {
      captureConfirmed(rule.rule);
      setRuleSaveState(rule.rule, 'clean');
    }
  }

  async function applyTemplate(template: GuardrailTemplate): Promise<void> {
    try {
      await replaceProfile(template.profile);
      toast.success(`${template.name} template applied`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not apply the template');
    }
  }

  /** Change one rule's action from its card status picker and persist it. */
  async function setRuleAction(ruleKey: GuardrailRuleId, action: GuardrailAction): Promise<void> {
    const state = ruleState[ruleKey];
    if (!state || state.action === action) return;
    state.action = action;
    await persistRule(ruleKey);
  }

  /** Change one rule's recording destination from its card Record control. */
  async function setRuleRecording(
    ruleKey: GuardrailRuleId,
    destination: 'trace' | 'finding',
  ): Promise<void> {
    const state = ruleState[ruleKey];
    if (!state || state.recordDestination === destination) return;
    state.recordDestination = destination;
    await persistRule(ruleKey);
  }

  /**
   * Bulk-replace the action of every configured (added) enforcement rule.
   * Used by the overflow "Observe all" shadow rollout. Each write goes through
   * the serialized save queue.
   */
  async function bulkSetAction(action: GuardrailAction): Promise<number> {
    const keys = [...configuredRules];
    let changed = 0;
    for (const key of keys) {
      const state = ruleState[key];
      if (!state || !state.enabled || state.action === action) continue;
      state.action = action;
      changed += 1;
      await persistRule(key);
    }
    return changed;
  }

  /** Bulk on/off for every configured enforcement rule (global pause/resume). */
  async function bulkSetEnabled(enabled: boolean): Promise<number> {
    const keys = [...configuredRules];
    let changed = 0;
    for (const key of keys) {
      const state = ruleState[key];
      if (!state || !state.enabled || state.enabled === enabled) continue;
      state.enabled = enabled;
      changed += 1;
      await persistRule(key);
    }
    return changed;
  }

  function requestBulk(kind: 'observe' | 'pause'): void {
    bulkKind = kind;
  }

  function closeBulk(): void {
    if (!bulkRunning) bulkKind = null;
  }

  async function confirmBulk(): Promise<void> {
    if (!bulkKind || bulkRunning) return;
    bulkRunning = true;
    try {
      if (bulkKind === 'observe') {
        const changed = await bulkSetAction('audit');
        toast.success(
          changed === 0
            ? 'Every guardrail is already set to Log only'
            : `${changed} rule${changed === 1 ? '' : 's'} switched to Log only`,
        );
      } else {
        const changed = await bulkSetEnabled(false);
        toast.success(
          changed === 0
            ? 'Every guardrail is already paused'
            : `${changed} rule${changed === 1 ? '' : 's'} paused`,
        );
      }
      bulkKind = null;
    } finally {
      bulkRunning = false;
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
        client: apiClient.withProject(data.projectId),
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
        out[field.key] =
          typeof value === 'number' && Number.isFinite(value) ? value : field.default;
      }
    }
    return out;
  }

  function addRule(rule: RuleDef): void {
    activeSheet = null;
    if (configuredRules.has(rule.rule)) return;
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
    toast.success(
      ruleState[rule.rule]?.enabled
        ? `${rule.label} added`
        : `${rule.label} added — configure it, then enable`,
    );
    void persistRule(rule.rule);
  }

  function requestRemove(rule: RuleDef): void {
    removeTarget = rule;
  }

  function closeRemove(): void {
    removeTarget = null;
  }

  function confirmRemove(): void {
    const rule = removeTarget;
    if (!rule) return;
    configuredRules = new Set([...configuredRules].filter((entry) => entry !== rule.rule));
    // Built-in rows stay provisioned; removal returns the plugin to its
    // shipped disabled/default state.
    ruleState[rule.rule] = defaultRuleState(rule);
    removeTarget = null;
    toast.success(`${rule.label} removed`);
    void persistRule(rule.rule);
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
    return (
      hitStats?.rules.find((entry) => entry.pluginId === guardrailPluginIds[ruleId])?.hitCount ?? 0
    );
  }

  function ruleHitsHref(ruleId: GuardrailRuleId): string {
    return hitStats
      ? guardrailHitsHref(data.projectSlug, guardrailPluginIds[ruleId], hitStats.range)
      : '';
  }

  function addToolCallDenylistRule(): void {
    toolCallDenylistRuleDrafts = [...toolCallDenylistRuleDrafts, createToolCallDenylistRuleDraft()];
  }

  function removeToolCallDenylistRule(index: number): void {
    toolCallDenylistRuleDrafts = toolCallDenylistRuleDrafts.filter(
      (_, itemIndex) => itemIndex !== index,
    );
    void persistRule('tool_call_denylist');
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
    void persistRule('semantic');
  }

  function setToolCallDenylistOperator(
    draft: ToolCallDenylistRuleDraft,
    value: string | undefined,
  ): void {
    if (!isToolCallDenylistOperator(value)) return;
    draft.op = value;
    if (!toolCallDenylistOperatorRequiresValue(value)) draft.value = '';
    void persistRule('tool_call_denylist');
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

  return {
    // Static input / catalog values.
    projectId: data.projectId,
    projectSlug: data.projectSlug,
    modelOptions: data.modelOptions,
    numberFormat,
    groupedRules,
    guardrailTemplates,
    // Reactive state and derived values (getters keep reassignment reactive
    // across the factory boundary).
    get ruleState() {
      return ruleState;
    },
    get saveStates() {
      return saveStates;
    },
    get configuredRules() {
      return configuredRules;
    },
    get toolCallDenylistRuleDrafts() {
      return toolCallDenylistRuleDrafts;
    },
    get semanticPolicyDrafts() {
      return semanticPolicyDrafts;
    },
    get duplicatePolicyIds() {
      return duplicatePolicyIds;
    },
    get pendingSaves() {
      return pendingSaves;
    },
    get activeSheet() {
      return activeSheet;
    },
    get testFocusRule() {
      return testFocusRule;
    },
    get importOpen() {
      return importOpen;
    },
    get applyingProfile() {
      return applyingProfile;
    },
    get removeTarget() {
      return removeTarget;
    },
    get bulkKind() {
      return bulkKind;
    },
    get bulkRunning() {
      return bulkRunning;
    },
    get hitStats() {
      return hitStats;
    },
    get hitsError() {
      return hitsError;
    },
    get guardrailsSubmitting() {
      return guardrailsSubmitting;
    },
    get filteredGuardrailGroups() {
      return filteredGuardrailGroups;
    },
    get modelCoverage() {
      return modelCoverage;
    },
    get modelButtonGap() {
      return modelButtonGap;
    },
    get modelStack() {
      return modelStack;
    },
    get modelAvatars() {
      return modelAvatars;
    },
    get modelTooltip() {
      return modelTooltip;
    },
    get modelButtonAriaLabel() {
      return modelButtonAriaLabel;
    },
    get parallelChecksEnabled() {
      return parallelChecksEnabled;
    },
    get onEvaluationFailure() {
      return onEvaluationFailure;
    },
    // Per-rule action and recording destination plus bulk posture.
    setRuleAction,
    setRuleRecording,
    bulkSetAction,
    bulkSetEnabled,
    requestBulk,
    closeBulk,
    confirmBulk,
    handleRuleDraftInput,
    revertRule,
    retryRule,
    setParallelChecks,
    currentProfile,
    currentSettings,
    ruleNativeConfig,
    buildGuardrailParams,
    // Serialized persistence.
    persistSettings,
    persistRule,
    persistEnforcementDocument,
    replaceProfile,
    // Test / import overlay state.
    openRuleTest,
    closeTestDrawer,
    clearTestFocus,
    openImport,
    closeImport,
    openModelSettings,
    // Hits.
    refreshHitStats,
    ruleHitCount,
    ruleHitsHref,
    // Add / remove.
    addRule,
    requestRemove,
    closeRemove,
    confirmRemove,
    // Empty-setup checks.
    hasEmptyToolCallDenylistRule,
    hasEmptySemanticRule,
    hasEmptyWordListRule,
    ruleActionDescription,
    // Denylist drafts.
    addToolCallDenylistRule,
    removeToolCallDenylistRule,
    setToolCallDenylistOperator,
    // Semantic drafts.
    addSemanticPolicy,
    removeSemanticPolicy,
    // Templates / profile exchange.
    applyTemplate,
    exportProfile,
    copyProfile,
  };
}

export type EnforcementController = ReturnType<typeof createEnforcementController>;
