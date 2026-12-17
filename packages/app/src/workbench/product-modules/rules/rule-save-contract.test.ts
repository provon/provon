import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (name: string): string => readFileSync(resolve(here, name), 'utf8');

const workspace = read('./RulesWorkspace.svelte');
const ruleCard = read('./RuleCard.svelte');
const saveFoot = read('./RuleSaveFoot.svelte');
const diagnosisController = read('./diagnosis/diagnosis-rules-controller.svelte.ts');
const enforcementController = read('./enforcement/enforcement-rules-controller.svelte.ts');

describe('unified per-card save contract', () => {
  it('renders one shared save foot from RuleCard', () => {
    expect(ruleCard).toContain("import RuleSaveFoot from './RuleSaveFoot.svelte'");
    expect(ruleCard).toContain('<RuleSaveFoot');
    expect(ruleCard).toContain('saveState?: RuleSaveState');
    expect(saveFoot).toContain('aria-live="polite"');
    expect(saveFoot).toContain('Retry');
    expect(saveFoot).toContain('Revert');
  });

  it('wires both rule families to per-card save state', () => {
    expect(workspace).toContain('saveState={ec.saveStates[def.rule]}');
    expect(workspace).toContain('saveState={dc.saveStates[rule.id]}');
    expect(workspace).toContain('onRevert={() => ec.revertRule(def.rule)}');
    expect(workspace).toContain('onRevert={() => dc.revertRule(rule.id)}');
    expect(diagnosisController).toContain('revertRule');
    expect(enforcementController).toContain('revertRule');
    expect(diagnosisController).toContain('saveStates');
    expect(enforcementController).toContain('saveStates');
  });

  it('removes the legacy page-level save bar and global revert', () => {
    expect(workspace).not.toContain('All changes saved');
    expect(workspace).not.toContain('Revert changes');
    expect(workspace).not.toContain('revertChanges');
    expect(workspace).not.toContain('dc.savePhase');
    expect(diagnosisController).not.toContain('revertChanges');
    expect(diagnosisController).not.toContain('savePhase');
  });
});
