import { toast } from 'svelte-sonner';
import { apiClient } from '$lib/api/browser-client';
import { patchRule, type DiagnosisRulePatch } from '$lib/api/rules';
import { enqueueDiagnosticRuleBackfill } from '$lib/api/diagnostics';
import {
  defaultDiagnosticRuleConfiguration,
  type DiagnosticRule,
} from '@provon/diagnostics/rules/definitions';
import type { GatewayModelOption } from '$lib/gateway/provider-catalog';
import { isDiagnosisAdded } from '../rule-roster';
import { cleanRuleSave, RULE_SAVED_FLASH_MS, type RuleSaveState } from '../rule-save-state';
import {
  createRuleEditor,
  createRuleEditors,
  draftToConfiguration,
  isRuleConfigDraftDirty,
  isRuleEditorDirty,
  validateRuleConfigDraft,
  type RuleEditorState,
} from './rule-config-draft';

export interface DiagnosisBackfillSubmission {
  startMs: number;
  endMs: number;
  maxConversations: number;
  rangeLabel: string;
}

/**
 * Owns the diagnosis families' draft editors, serialized saves, add/remove
 * roster membership, and backfill validation. The unified Rules workspace
 * renders the shared RuleCard around a DiagnosticRuleEditor per family.
 */
export function createDiagnosisController(
  projectId: string,
  initialRules: DiagnosticRule[],
  modelOptions: GatewayModelOption[],
) {
  let savedRules = $state<DiagnosticRule[]>(initialRules);
  const editors = $state<Record<string, RuleEditorState>>(createRuleEditors(initialRules));
  let savingRuleIds = $state<Set<string>>(new Set());
  const saveStates = $state<Record<string, RuleSaveState>>(
    Object.fromEntries(initialRules.map((rule) => [rule.id, cleanRuleSave()])),
  );
  const savedFlashTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let backfillRule = $state<DiagnosticRule | null>(null);

  // Session roster membership mirrors enforcement's configured set. It is
  // initialized from server presence and mutated by explicit Add/Remove;
  // toggling a switch off never removes a row for the current session.
  let addedIds = $state<Set<string>>(
    new Set(initialRules.filter(isDiagnosisAdded).map((rule) => rule.id)),
  );

  const enabledCount = $derived(savedRules.filter((rule) => rule.status === 'enabled').length);
  const invalidRuleIds = $derived(
    savedRules
      .filter((rule) => {
        const editor = editors[rule.id];
        return editor ? Object.keys(validateRuleConfigDraft(editor.draft)).length > 0 : false;
      })
      .map((rule) => rule.id),
  );
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let saveChain: Promise<void> = Promise.resolve();

  function setSaveState(
    ruleId: string,
    phase: RuleSaveState['phase'],
    error: string | null = null,
  ): void {
    saveStates[ruleId] = { phase, error };
  }

  function flashSaved(ruleId: string): void {
    setSaveState(ruleId, 'saved');
    const existing = savedFlashTimers.get(ruleId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      savedFlashTimers.delete(ruleId);
      if (saveStates[ruleId]?.phase === 'saved') setSaveState(ruleId, 'clean');
    }, RULE_SAVED_FLASH_MS);
    savedFlashTimers.set(ruleId, timer);
  }

  function markRuleDirty(ruleId: string): void {
    if (saveStates[ruleId]?.phase !== 'saving') setSaveState(ruleId, 'dirty');
  }

  /** Editor input marks that card dirty and arms the shared debounced flush. */
  function handleDraftChange(ruleId: string): void {
    markRuleDirty(ruleId);
    scheduleSave();
  }

  function scheduleSave(delayMs = 450): void {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      void flushDirtyRules();
    }, delayMs);
  }

  function flushNow(): void {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    void flushDirtyRules();
  }

  function flushDirtyRules(): Promise<void> {
    const run = saveChain.then(() => persistDirtyRules());
    saveChain = run.catch(() => {});
    return run;
  }

  function markRuleSaving(ruleId: string, saving: boolean): void {
    const next = new Set(savingRuleIds);
    if (saving) next.add(ruleId);
    else next.delete(ruleId);
    savingRuleIds = next;
  }

  function replaceSavedRule(updated: DiagnosticRule): void {
    savedRules = savedRules.map((rule) => (rule.id === updated.id ? updated : rule));
  }

  async function persistDirtyRules(): Promise<void> {
    const dirtyRules = savedRules.filter((rule) => {
      const editor = editors[rule.id];
      return editor ? isRuleEditorDirty(rule, editor) : false;
    });
    if (dirtyRules.length === 0) return;

    for (const rule of dirtyRules) {
      const editor = editors[rule.id];
      if (!editor) continue;

      if (Object.keys(validateRuleConfigDraft(editor.draft)).length > 0) {
        setSaveState(rule.id, 'error', 'Fix the highlighted fields before saving.');
        continue;
      }

      setSaveState(rule.id, 'saving');
      markRuleSaving(rule.id, true);
      try {
        const statusChanged = editor.enabled !== (rule.status === 'enabled');
        const configurationChanged = isRuleConfigDraftDirty(rule, editor.draft);
        const patch: DiagnosisRulePatch = {};
        if (statusChanged) patch.status = editor.enabled ? 'enabled' : 'disabled';
        if (configurationChanged) patch.configuration = draftToConfiguration(rule, editor.draft);

        const result = await patchRule(apiClient.withProject(projectId), rule.id, patch);
        const updated = result.rule as DiagnosticRule;
        replaceSavedRule(updated);
        const latestEditor = editors[updated.id];
        if (latestEditor && !isRuleEditorDirty(updated, latestEditor)) {
          editors[updated.id] = createRuleEditor(updated);
          flashSaved(updated.id);
        } else {
          setSaveState(updated.id, 'dirty');
          scheduleSave(0);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Could not save the rule.';
        setSaveState(rule.id, 'error', message);
        toast.error(`Failed to save ${rule.name}`, {
          description: error instanceof Error ? error.message : undefined,
        });
      } finally {
        markRuleSaving(rule.id, false);
      }
    }
  }

  function handleEnabledChange(ruleId: string, enabled: boolean): void {
    const editor = editors[ruleId];
    if (editor) editor.enabled = enabled;
    markRuleDirty(ruleId);
    scheduleSave(0);
  }

  /** Discard one card's unconfirmed draft and restore its last saved state. */
  function revertRule(ruleId: string): void {
    const rule = savedRules.find((item) => item.id === ruleId);
    if (!rule) return;
    const flashTimer = savedFlashTimers.get(ruleId);
    if (flashTimer) clearTimeout(flashTimer);
    savedFlashTimers.delete(ruleId);
    editors[ruleId] = createRuleEditor(rule);
    setSaveState(ruleId, 'clean');
  }

  /** Re-run the save pipeline; the failed card is still dirty. */
  function retryRule(): void {
    flushNow();
  }

  /** Add a built-in family: enable it and surface its card immediately. */
  async function addRule(rule: DiagnosticRule): Promise<void> {
    addedIds = new Set(addedIds).add(rule.id);
    try {
      const result = await patchRule(apiClient.withProject(projectId), rule.id, {
        status: 'enabled',
      });
      const updated = result.rule as DiagnosticRule;
      replaceSavedRule(updated);
      editors[updated.id] = createRuleEditor(updated);
      setSaveState(updated.id, 'clean');
      toast.success(`${updated.name} added`);
    } catch (error) {
      addedIds = new Set([...addedIds].filter((id) => id !== rule.id));
      toast.error(`Could not add ${rule.name}`, {
        description: error instanceof Error ? error.message : undefined,
      });
    }
  }

  /** Remove a family: reset to shipped disabled/default and hide its card. */
  async function removeRule(rule: DiagnosticRule): Promise<void> {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    addedIds = new Set([...addedIds].filter((id) => id !== rule.id));
    try {
      const result = await patchRule(apiClient.withProject(projectId), rule.id, {
        status: 'disabled',
        configuration: defaultDiagnosticRuleConfiguration(),
      });
      const updated = result.rule as DiagnosticRule;
      replaceSavedRule(updated);
      editors[updated.id] = createRuleEditor(updated);
      toast.success(`${rule.name} removed`);
    } catch (error) {
      addedIds = new Set(addedIds).add(rule.id);
      toast.error(`Could not remove ${rule.name}`, {
        description: error instanceof Error ? error.message : undefined,
      });
    }
  }

  /** Flush pending edits; return the rule only when it is valid to scan. */
  async function prepareBackfill(rule: DiagnosticRule): Promise<DiagnosticRule | null> {
    if (debounceTimer) flushNow();
    await flushDirtyRules();
    if (invalidRuleIds.includes(rule.id)) return null;
    backfillRule = rule;
    return rule;
  }

  async function submitBackfill(
    input: DiagnosisBackfillSubmission,
    rule: DiagnosticRule | null,
  ): Promise<void> {
    const target = rule ?? backfillRule;
    if (!target) return;
    try {
      const result = await enqueueDiagnosticRuleBackfill(
        apiClient.withProject(projectId),
        target.id,
        {
          startMs: input.startMs,
          endMs: input.endMs,
          maxConversations: input.maxConversations,
        },
      );
      toast.success('Historical scan queued', {
        description: result.scheduled
          ? `Past conversations will be scanned in the background for "${input.rangeLabel.toLowerCase()}" (up to ${result.maxConversations.toLocaleString()}).`
          : 'This scan request is already queued.',
      });
    } catch (error) {
      toast.error('Failed to queue historical scan', {
        description: error instanceof Error ? error.message : undefined,
      });
      throw error;
    }
  }

  return {
    get rules() {
      return savedRules;
    },
    get editors() {
      return editors;
    },
    get savingRuleIds() {
      return savingRuleIds;
    },
    get saveStates() {
      return saveStates;
    },
    get addedIds() {
      return addedIds;
    },
    get enabledCount() {
      return enabledCount;
    },
    get invalidRuleIds() {
      return invalidRuleIds;
    },
    get backfillRule() {
      return backfillRule;
    },
    modelOptions,
    scheduleSave,
    flushNow,
    handleDraftChange,
    revertRule,
    retryRule,
    handleEnabledChange,
    addRule,
    removeRule,
    prepareBackfill,
    submitBackfill,
  };
}

export type DiagnosisController = ReturnType<typeof createDiagnosisController>;
