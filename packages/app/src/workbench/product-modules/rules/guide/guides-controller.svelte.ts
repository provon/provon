import { toast } from 'svelte-sonner';
import { apiClient } from '$lib/api/browser-client';
import {
  createGuide,
  deleteGuide,
  patchRule,
  type CreateGuidePatch,
  type GuidePatch,
} from '$lib/api/rules';
import { defaultGuideConfiguration, type Guide } from '@provon/guides/definitions';
import { isGuideAdded } from '../rule-roster';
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

/**
 * Owns the Guide family's draft editors, serialized saves, and add/remove
 * roster membership. The Rules panel renders the shared RuleCard around a
 * GuideEditor per built-in or custom guide.
 */
export function createGuideController(organizationId: string, initialRules: Guide[]) {
  let savedRules = $state<Guide[]>(initialRules);
  const editors = $state<Record<string, RuleEditorState>>(createRuleEditors(initialRules));
  let savingRuleIds = $state<Set<string>>(new Set());
  const saveStates = $state<Record<string, RuleSaveState>>(
    Object.fromEntries(initialRules.map((rule) => [rule.id, cleanRuleSave()])),
  );
  const savedFlashTimers = new Map<string, ReturnType<typeof setTimeout>>();

  let addedIds = $state<Set<string>>(
    new Set(initialRules.filter(isGuideAdded).map((rule) => rule.id)),
  );

  const enabledCount = $derived(savedRules.filter((rule) => rule.status === 'enabled').length);
  const invalidRuleIds = $derived(
    savedRules
      .filter((rule) => {
        const editor = editors[rule.id];
        return editor ? Object.keys(validateRuleConfigDraft(rule, editor.draft)).length > 0 : false;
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

  function replaceSavedRule(updated: Guide): void {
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

      if (Object.keys(validateRuleConfigDraft(rule, editor.draft)).length > 0) {
        setSaveState(rule.id, 'error', 'Fix the highlighted fields before saving.');
        continue;
      }

      setSaveState(rule.id, 'saving');
      markRuleSaving(rule.id, true);
      try {
        const statusChanged = editor.enabled !== (rule.status === 'enabled');
        const configurationChanged = isRuleConfigDraftDirty(rule, editor.draft);
        const patch: GuidePatch = {};
        if (statusChanged) patch.status = editor.enabled ? 'enabled' : 'disabled';
        if (configurationChanged) patch.configuration = draftToConfiguration(rule, editor.draft);

        const result = await patchRule(apiClient.withOrganization(organizationId), rule.id, patch);
        const updated = result.rule as Guide;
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

  function revertRule(ruleId: string): void {
    const rule = savedRules.find((item) => item.id === ruleId);
    if (!rule) return;
    const flashTimer = savedFlashTimers.get(ruleId);
    if (flashTimer) clearTimeout(flashTimer);
    savedFlashTimers.delete(ruleId);
    editors[ruleId] = createRuleEditor(rule);
    setSaveState(ruleId, 'clean');
  }

  function retryRule(): void {
    flushNow();
  }

  async function addRule(rule: Guide): Promise<void> {
    addedIds = new Set(addedIds).add(rule.id);
    try {
      const result = await patchRule(apiClient.withOrganization(organizationId), rule.id, {
        status: 'enabled',
      });
      const updated = result.rule as Guide;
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

  async function removeRule(rule: Guide): Promise<void> {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    if (rule.key === 'custom') {
      const previousRules = savedRules;
      savedRules = savedRules.filter((item) => item.id !== rule.id);
      addedIds = new Set([...addedIds].filter((id) => id !== rule.id));
      try {
        await deleteGuide(apiClient.withOrganization(organizationId), rule.id);
        toast.success(`${rule.name} deleted`);
      } catch (error) {
        savedRules = previousRules;
        addedIds = new Set(addedIds).add(rule.id);
        toast.error(`Could not delete ${rule.name}`, {
          description: error instanceof Error ? error.message : undefined,
        });
      }
      return;
    }
    addedIds = new Set([...addedIds].filter((id) => id !== rule.id));
    try {
      const result = await patchRule(apiClient.withOrganization(organizationId), rule.id, {
        status: 'disabled',
        configuration: defaultGuideConfiguration(rule.key),
      });
      const updated = result.rule as Guide;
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

  async function createCustomGuide(
    configuration: CreateGuidePatch['configuration'],
  ): Promise<Guide | null> {
    try {
      const result = await createGuide(apiClient.withOrganization(organizationId), configuration);
      const created = result.rule;
      savedRules = [...savedRules, created];
      editors[created.id] = createRuleEditor(created);
      saveStates[created.id] = cleanRuleSave();
      addedIds = new Set(addedIds).add(created.id);
      toast.success(`${created.name} created`);
      return created;
    } catch (error) {
      toast.error('Could not create guide', {
        description: error instanceof Error ? error.message : undefined,
      });
      return null;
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
    scheduleSave,
    flushNow,
    handleDraftChange,
    revertRule,
    retryRule,
    handleEnabledChange,
    addRule,
    removeRule,
    createCustomGuide,
  };
}

export type GuideController = ReturnType<typeof createGuideController>;
