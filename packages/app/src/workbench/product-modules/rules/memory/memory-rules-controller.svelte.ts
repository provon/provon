import { toast } from 'svelte-sonner';
import { apiClient } from '$lib/api/browser-client';
import { patchMemoryRule, type MemoryRule } from '$lib/api/rules';
import { cleanRuleSave, RULE_SAVED_FLASH_MS, type RuleSaveState } from '../rule-save-state';
import {
  createMemoryRuleDraft,
  isMemoryDraftDirty,
  memoryConfigurationFromDraft,
  normalizeMemoryFocusPoints,
  validateMemoryDraft,
  type MemoryRuleDraft,
} from './memory-rule-draft';

const SAVE_DEBOUNCE_MS = 450;

/**
 * Owns the single Memory extraction policy inside the unified Rules workspace:
 * reactive rule state, optimistic enable/disable, and debounced focus/model
 * saves surfaced through the shared per-card RuleSaveState contract.
 */
export function createMemoryRulesController(projectId: string, initialRules: MemoryRule[]) {
  const rules = $state<MemoryRule[]>(initialRules);
  let savingIds = $state<Set<string>>(new Set());
  const rule = $derived(rules[0] ?? null);

  let editor = $state<MemoryRuleDraft>(
    initialRules[0]
      ? createMemoryRuleDraft(initialRules[0])
      : { focusPoints: [], screeningModel: '', extractionModel: '' },
  );
  const saveState = $state<RuleSaveState>(cleanRuleSave());

  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let savedFlashTimer: ReturnType<typeof setTimeout> | null = null;
  let saveChain: Promise<void> = Promise.resolve();

  function replaceRule(updated: MemoryRule): void {
    const index = rules.findIndex((candidate) => candidate.id === updated.id);
    if (index >= 0) rules[index] = updated;
  }

  function setSaving(ruleId: string, saving: boolean): void {
    const next = new Set(savingIds);
    if (saving) next.add(ruleId);
    else next.delete(ruleId);
    savingIds = next;
  }

  function setSaveState(phase: RuleSaveState['phase'], error: string | null = null): void {
    saveState.phase = phase;
    saveState.error = error;
  }

  function flashSaved(): void {
    setSaveState('saved');
    if (savedFlashTimer) clearTimeout(savedFlashTimer);
    savedFlashTimer = setTimeout(() => {
      savedFlashTimer = null;
      if (saveState.phase === 'saved') setSaveState('clean');
    }, RULE_SAVED_FLASH_MS);
  }

  function markDirty(): void {
    if (saveState.phase !== 'saving') setSaveState('dirty');
    scheduleSave();
  }

  function scheduleSave(delayMs: number = SAVE_DEBOUNCE_MS): void {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      void flushConfiguration();
    }, delayMs);
  }

  function flushNow(): void {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    void flushConfiguration();
  }

  async function persistConfiguration(): Promise<void> {
    const target = rules[0];
    if (!target) return;
    if (!isMemoryDraftDirty(target, editor)) {
      setSaveState('clean');
      return;
    }

    const validationError = validateMemoryDraft(editor);
    if (validationError) {
      setSaveState('error', validationError);
      return;
    }

    setSaveState('saving');
    setSaving(target.id, true);
    try {
      const result = await patchMemoryRule(apiClient.withProject(projectId), target.id, {
        configuration: memoryConfigurationFromDraft(editor),
      });
      replaceRule(result.rule);
      // Only adopt the server-normalized draft when no newer edit landed while
      // the PATCH was in flight; otherwise keep the newer draft and flush it.
      if (!isMemoryDraftDirty(result.rule, editor)) {
        editor = createMemoryRuleDraft(result.rule);
        flashSaved();
      } else {
        setSaveState('dirty');
        scheduleSave(0);
      }
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Could not save memory settings.';
      setSaveState('error', message);
      toast.error('Failed to save memory settings', {
        description: cause instanceof Error ? cause.message : undefined,
      });
    } finally {
      setSaving(target.id, false);
    }
  }

  function flushConfiguration(): Promise<void> {
    const run = saveChain.then(() => persistConfiguration());
    saveChain = run.catch(() => {});
    return run;
  }

  function setFocusPoints(tokens: readonly string[]): void {
    editor.focusPoints = normalizeMemoryFocusPoints(tokens);
    markDirty();
  }

  function setScreeningModel(value: string): void {
    editor.screeningModel = value;
    markDirty();
  }

  function setExtractionModel(value: string): void {
    editor.extractionModel = value;
    markDirty();
  }

  /** Discard unconfirmed draft edits and restore the last saved rule. */
  function revert(): void {
    const target = rules[0];
    if (!target) return;
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    if (savedFlashTimer) {
      clearTimeout(savedFlashTimer);
      savedFlashTimer = null;
    }
    editor = createMemoryRuleDraft(target);
    setSaveState('clean');
  }

  /** Re-run the failed write. */
  function retry(): void {
    flushNow();
  }

  async function setStatus(enabled: boolean): Promise<void> {
    const target = rules[0];
    if (!target) return;
    const previousStatus = target.status;
    target.status = enabled ? 'enabled' : 'disabled';
    setSaving(target.id, true);
    try {
      const result = await patchMemoryRule(apiClient.withProject(projectId), target.id, {
        status: enabled ? 'enabled' : 'disabled',
      });
      replaceRule(result.rule);
    } catch (cause) {
      target.status = previousStatus;
      toast.error('Failed to update memory extraction', {
        description: cause instanceof Error ? cause.message : undefined,
      });
    } finally {
      setSaving(target.id, false);
    }
  }

  return {
    get rules() {
      return rules;
    },
    get rule() {
      return rule;
    },
    get editor() {
      return editor;
    },
    get saveState() {
      return saveState;
    },
    savingIds,
    setStatus,
    setFocusPoints,
    setScreeningModel,
    setExtractionModel,
    revert,
    retry,
    flushNow,
  };
}
