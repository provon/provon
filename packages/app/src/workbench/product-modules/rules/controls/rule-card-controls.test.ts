import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (name: string): string => readFileSync(resolve(here, name), 'utf8');

const catalog = read('../../guardrails/guardrail-rules.ts');
const config = read('../../guardrails/components/GuardrailRuleConfig.svelte');
const guideEditor = read('../guide/GuideRuleEditor.svelte');
const tagInput = read('./TagInput.svelte');

describe('rule card control case-by-case wiring', () => {
  it('uses a closed three-tier switch for fuzzy edit distance (0..2)', () => {
    const field = catalog.slice(catalog.indexOf("key: 'maxEditDistance'"));
    expect(field).toContain('tiers:');
    expect(field).toContain('value: 0');
    expect(field).toContain('value: 1');
    expect(field).toContain('value: 2');
  });

  it('uses a stepped slider for the calibrated similarity threshold', () => {
    const field = catalog.slice(catalog.indexOf("key: 'similarityThreshold'"));
    expect(field).toContain('slider:');
    expect(field).toContain('min: 0');
    expect(field).toContain('max: 100');
  });

  it('uses quota preset chips for token and character limits', () => {
    expect(catalog).toMatch(/key: 'limit'[\s\S]*presets: \[/);
    expect(catalog).toContain('value: 8192');
    expect(catalog).toContain('value: 64000');
    expect(catalog).toContain("key: 'maxSystemInstructionChars'");
    const charField = catalog.slice(catalog.indexOf("key: 'maxSystemInstructionChars'"));
    expect(charField).toContain('presets:');
  });

  it('uses steppers for small repeat/window counts', () => {
    expect(catalog).toContain("key: 'maxRepeats'");
    expect(catalog).toContain('stepper: { min: 1, max: 20 }');
    expect(catalog).toContain("key: 'windowMessages'");
    expect(catalog).toContain('stepper: { min: 1, max: 200 }');
  });

  it('renders the right control per field kind in the config', () => {
    expect(config).toContain('<TagInput');
    expect(config).toContain('<NumberStepper');
    expect(config).toContain('<QuotaPresetInput');
    expect(config).toContain('<ThresholdSlider');
    // The stringList branch delegates to the tag editor rather than a raw input.
    const listBranch = config.slice(config.indexOf("field.kind === 'stringList'"));
    expect(listBranch).toContain('<TagInput');
    expect(listBranch).not.toContain('<Input');
  });

  it('replaces the check keyword textarea and decimal inputs with structured controls', () => {
    expect(guideEditor).toContain('<TagInput');
    expect(guideEditor).toContain('<Select.Root');
    expect(guideEditor).not.toContain('<Textarea');
    expect(guideEditor).not.toContain('<ThresholdSlider');
  });

  it('tag editor commits on Enter and comma and removes on Backspace', () => {
    expect(tagInput).toContain("event.key === 'Enter'");
    expect(tagInput).toContain("event.key === ','");
    expect(tagInput).toContain("event.key === 'Backspace'");
  });
});
