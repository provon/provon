import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (name: string): string => readFileSync(resolve(here, name), 'utf8');

const panel = read('./RulesPanel.svelte');
const ruleCard = read('./RuleCard.svelte');
const saveFoot = read('./RuleSaveFoot.svelte');
const guideController = read('./guide/guide-rules-controller.svelte.ts');
const enforceController = read('./enforce/enforce-rules-controller.svelte.ts');

describe('unified per-card save contract', () => {
  it('renders one shared save foot from RuleCard', () => {
    expect(ruleCard).toContain("import RuleSaveFoot from './RuleSaveFoot.svelte'");
    expect(ruleCard).toContain('<RuleSaveFoot');
    expect(ruleCard).toContain('saveState?: RuleSaveState');
    expect(saveFoot).toContain('aria-live="polite"');
    expect(saveFoot).toContain('Retry');
    expect(saveFoot).toContain('Revert');
  });

  it('wires the enforce and guide families to per-card save state', () => {
    expect(panel).toContain('saveState={enforce.saveStates[def.rule]}');
    expect(panel).toContain('saveState={guide.saveStates[rule.id]}');
    expect(panel).toContain('onRevert={() => enforce.revertRule(def.rule)}');
    expect(panel).toContain('onRevert={() => guide.revertRule(rule.id)}');
    expect(guideController).toContain('revertRule');
    expect(enforceController).toContain('revertRule');
    expect(guideController).toContain('saveStates');
    expect(enforceController).toContain('saveStates');
  });

  it('removes the legacy page-level save bar and global revert', () => {
    expect(panel).not.toContain('All changes saved');
    expect(panel).not.toContain('Revert changes');
    expect(panel).not.toContain('revertChanges');
    expect(panel).not.toContain('guide.savePhase');
    expect(guideController).not.toContain('revertChanges');
    expect(guideController).not.toContain('savePhase');
  });
});
