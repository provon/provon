import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (name: string): string => readFileSync(resolve(here, name), 'utf8');

const panel = read('./RulesPanel.svelte');
const ruleCard = read('./RuleCard.svelte');
const toolbar = read('./guardrails/GuardrailToolbar.svelte');
const menuItems = read('./guardrails/GuardrailMenuItems.svelte');
const guardrailController = read('./guardrails/guardrail-rules-controller.svelte.ts');
const checkPanel = read('./check/CheckTestPanel.svelte');

describe('per-rule test entry contract', () => {
  it('RuleCard renders a first-class test button driven by onTest', () => {
    expect(ruleCard).toContain('onTest?: () => void');
    expect(ruleCard).toContain('<Beaker');
    expect(ruleCard).toContain('onclick={onTest}');
  });

  it('wires a focused test for every guardrail and check card', () => {
    expect(panel).toContain('onTest={() => gc.openRuleTest(def)}');
    expect(panel).toContain('onTest={() => (checkTestRule = rule)}');
    expect(panel).toContain('<CheckTestPanel');
  });

  it('removes every global test-all entry because each card owns its test', () => {
    expect(toolbar).not.toContain('Test guardrails');
    expect(toolbar).not.toContain('toggleTestDrawer');
    expect(menuItems).not.toContain('Test all rules');
    expect(menuItems).not.toContain('toggleTestDrawer');
    expect(guardrailController).not.toContain('toggleTestDrawer');
  });

  it('check test panel calls the synchronous dry-run API', () => {
    expect(checkPanel).toContain('runCheckRuleDryRun');
  });

  it('opens add-rule and test surfaces as dialogs above the settings overlay', () => {
    expect(panel).not.toContain('ResizableDetailDrawer');
    expect(panel).toContain('<AddRuleDialog');
    expect(panel).toContain('z-(--z-popover)');
    const addDialog = read('./AddRuleDialog.svelte');
    expect(addDialog).toContain('<Dialog.Content');
    expect(addDialog).not.toContain('<Sheet');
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
    expect(panel).not.toContain('icon={def.icon}');
    expect(panel).not.toContain('icon={entry.icon}');
  });

  it('renders the family glyph on Add Rule dialog catalog tiles', () => {
    const addDialog = read('./AddRuleDialog.svelte');
    expect(addDialog).toContain('RULE_FAMILY_ICONS[entry.family]');
    expect(addDialog).not.toContain('RuleFamilyBadge');
    expect(addDialog).not.toContain('entry.icon');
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
