import { toast } from 'svelte-sonner';
import { apiClient } from '$lib/api/browser-client';
import { patchMemoryRule, type MemoryRule } from '$lib/api/rules';
import type { MemoryRuleConfiguration } from '@provon/memory';

/**
 * Owns the single Memory extraction policy inside the unified Rules workspace:
 * reactive rule state, optimistic enable/disable, and focus/model saves.
 */
export function createMemoryRulesController(projectId: string, initialRules: MemoryRule[]) {
  const rules = $state<MemoryRule[]>(initialRules);
  let savingIds = $state<Set<string>>(new Set());

  const rule = $derived(rules[0] ?? null);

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
      toast.success(`Memory extraction ${enabled ? 'enabled' : 'disabled'}`);
    } catch (cause) {
      target.status = previousStatus;
      toast.error('Failed to update memory extraction', {
        description: cause instanceof Error ? cause.message : undefined,
      });
    } finally {
      setSaving(target.id, false);
    }
  }

  async function saveConfiguration(configuration: MemoryRuleConfiguration): Promise<boolean> {
    const target = rules[0];
    if (!target) return false;
    setSaving(target.id, true);
    try {
      const result = await patchMemoryRule(apiClient.withProject(projectId), target.id, {
        configuration,
      });
      replaceRule(result.rule);
      toast.success('Memory focus saved');
      return true;
    } catch (cause) {
      toast.error('Failed to save memory focus', {
        description: cause instanceof Error ? cause.message : undefined,
      });
      return false;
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
    savingIds,
    setStatus,
    saveConfiguration,
  };
}
