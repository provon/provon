import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (name: string): string => readFileSync(resolve(here, name), 'utf8');

const workspace = read('./RulesWorkspace.svelte');
const ruleCard = read('./RuleCard.svelte');
const toolbar = read('./enforcement/EnforcementToolbar.svelte');
const menuItems = read('./enforcement/EnforcementMenuItems.svelte');
const enforcementController = read('./enforcement/enforcement-rules-controller.svelte.ts');
const diagnosisPanel = read('./diagnosis/DiagnosisTestPanel.svelte');

describe('per-rule test entry contract', () => {
  it('RuleCard renders a first-class test button driven by onTest', () => {
    expect(ruleCard).toContain('onTest?: () => void');
    expect(ruleCard).toContain('<Beaker');
    expect(ruleCard).toContain('onclick={onTest}');
  });

  it('wires a focused test for every enforcement and diagnosis card', () => {
    expect(workspace).toContain('onTest={() => ec.openRuleTest(def)}');
    expect(workspace).toContain('onTest={() => (diagnosisTestRule = rule)}');
    expect(workspace).toContain('<DiagnosisTestPanel');
  });

  it('removes every global test-all entry because each card owns its test', () => {
    expect(toolbar).not.toContain('Test guardrails');
    expect(toolbar).not.toContain('toggleTestDrawer');
    expect(menuItems).not.toContain('Test all rules');
    expect(menuItems).not.toContain('toggleTestDrawer');
    expect(enforcementController).not.toContain('toggleTestDrawer');
  });

  it('diagnosis test panel calls the synchronous dry-run API', () => {
    expect(diagnosisPanel).toContain('runDiagnosticRuleDryRun');
  });
});

describe('rule family tile contract', () => {
  it('puts the family glyph on the main tile and drops the title-side badge', () => {
    expect(ruleCard).toContain('RULE_FAMILY_ICONS[family]');
    expect(ruleCard).toContain('<FamilyIcon');
    expect(ruleCard).not.toContain('RuleFamilyBadge');
    expect(ruleCard).not.toContain('icon: Component');
  });

  it('does not pass per-rule icons into the cards', () => {
    expect(workspace).not.toContain('icon={def.icon}');
    expect(workspace).not.toContain('icon={entry.icon}');
  });

  it('renders the family glyph on Add Rule catalog tiles', () => {
    const addSheet = read('./AddRuleSheet.svelte');
    expect(addSheet).toContain('RULE_FAMILY_ICONS[entry.family]');
    expect(addSheet).not.toContain('RuleFamilyBadge');
    expect(addSheet).not.toContain('entry.icon');
  });
});

describe('RuleCard whole-header expand target', () => {
  it('toggles from the header surface, not only the title and chevron', () => {
    // The header row owns a click handler so icon/subtitle/gap clicks expand.
    expect(ruleCard).toContain('onclick={handleHeaderClick}');
    expect(ruleCard).toContain('function handleHeaderClick(event: MouseEvent)');
  });

  it('does not toggle when the click originates on an interactive control', () => {
    // Switch, action picker, test and overflow buttons keep their own behaviour
    // instead of also collapsing/expanding the card.
    expect(ruleCard).toContain('target?.closest(');
    expect(ruleCard).toContain('[role="switch"]');
    expect(ruleCard).toContain('[role="combobox"]');
  });

  it('keeps the title button as the keyboard-accessible toggle', () => {
    expect(ruleCard).toContain('aria-expanded={expanded}');
    expect(ruleCard).toContain('onclick={toggleExpanded}');
  });
});
