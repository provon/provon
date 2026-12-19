import { toast } from 'svelte-sonner';
import { apiClient } from '$lib/api/browser-client';
import { patchMemoryRule, type MemoryRule } from '$lib/api/rules';
import { defaultMemoryRuleConfiguration, type MemoryRuleConfiguration } from '@provon/memory';
import { isMemoryAdded } from '../rule-roster';

/**
 * Owns the memory extraction family inside the unified Rules workspace:
 * reactive rule state, optimistic enable/disable, configuration saves, and
 * add/remove roster membership. Configuration editing stays in the dedicated
 * MemoryRuleConfigDialog; this controller only persists its result.
 */
export function createMemoryRulesController(projectId: string, initialRules: MemoryRule[]) {
  const rules = $state<MemoryRule[]>(initialRules);
  let savingIds = $state<Set<string>>(new Set());
  let addedIds = $state<Set<string>>(
    new Set(initialRules.filter(isMemoryAdded).map((rule) => rule.id)),
  );

  function replaceRule(updated: MemoryRule): void {
    const index = rules.findIndex((rule) => rule.id === updated.id);
    if (index >= 0) rules[index] = updated;
  }

  function setSaving(ruleId: string, saving: boolean): void {
    const next = new Set(savingIds);
    if (saving) next.add(ruleId);
    else next.delete(ruleId);
    savingIds = next;
  }

  /** Add from the catalog: provision membership and enable with current config. */
  async function addRule(rule: MemoryRule): Promise<void> {
    if (addedIds.has(rule.id)) return;
    addedIds = new Set(addedIds).add(rule.id);
    await setStatus(rule, true);
  }

  async function setStatus(rule: MemoryRule, enabled: boolean): Promise<void> {
    const previousStatus = rule.status;
    rule.status = enabled ? 'enabled' : 'disabled';
    setSaving(rule.id, true);
    try {
      const result = await patchMemoryRule(apiClient.withProject(projectId), rule.id, {
        status: enabled ? 'enabled' : 'disabled',
      });
      replaceRule(result.rule);
      if (enabled) addedIds = new Set(addedIds).add(rule.id);
      toast.success(`${rule.name} ${enabled ? 'enabled' : 'disabled'}`);
    } catch (cause) {
      rule.status = previousStatus;
      toast.error('Failed to update memory rule', {
        description: cause instanceof Error ? cause.message : undefined,
      });
    } finally {
      setSaving(rule.id, false);
    }
  }

  async function saveConfiguration(
    rule: MemoryRule,
    configuration: MemoryRuleConfiguration,
  ): Promise<boolean> {
    setSaving(rule.id, true);
    try {
      const result = await patchMemoryRule(apiClient.withProject(projectId), rule.id, {
        configuration,
      });
      replaceRule(result.rule);
      addedIds = new Set(addedIds).add(rule.id);
      toast.success(`${rule.name} configuration saved`);
      return true;
    } catch (cause) {
      toast.error('Failed to save configuration', {
        description: cause instanceof Error ? cause.message : undefined,
      });
      return false;
    } finally {
      setSaving(rule.id, false);
    }
  }

  /** Remove resets the built-in rule to shipped defaults and disables it. */
  async function removeRule(rule: MemoryRule): Promise<void> {
    setSaving(rule.id, true);
    try {
      const result = await patchMemoryRule(apiClient.withProject(projectId), rule.id, {
        status: 'disabled',
        configuration: defaultMemoryRuleConfiguration(rule.key),
      });
      replaceRule(result.rule);
      const next = new Set(addedIds);
      next.delete(rule.id);
      addedIds = next;
      toast.success(`${rule.name} removed`);
    } catch (cause) {
      toast.error('Failed to remove memory rule', {
        description: cause instanceof Error ? cause.message : undefined,
      });
    } finally {
      setSaving(rule.id, false);
    }
  }

  return {
    get rules() {
      return rules;
    },
    get addedIds() {
      return addedIds;
    },
    savingIds,
    addRule,
    setStatus,
    saveConfiguration,
    removeRule,
  };
}
