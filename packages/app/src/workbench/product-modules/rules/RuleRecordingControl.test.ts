import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(resolve(here, 'RuleRecordingControl.svelte'), 'utf8');

describe('RuleRecordingControl', () => {
  it('declares the trace/finding prop contract', () => {
    expect(source).toContain("value: 'trace' | 'finding'");
    expect(source).toContain("onChange: (next: 'trace' | 'finding') => void");
    expect(source).toContain('disabled?: boolean');
  });

  it('exposes both recording destinations with the required copy', () => {
    expect(source).toContain("value: 'finding'");
    expect(source).toContain('Findings + Traces');
    expect(source).toContain('Create a Finding and keep the trace.');
    expect(source).toContain("value: 'trace'");
    expect(source).toContain('Traces only');
    expect(source).toContain('Keep the trace; no Finding.');
  });

  it('publishes the group semantics and selected pressed state', () => {
    expect(source).toContain('role="group"');
    expect(source).toContain('aria-label="Recording destination"');
    expect(source).toContain('aria-pressed={value === option.value}');
  });

  it('routes button clicks through onChange and honors disabled', () => {
    expect(source).toContain('onclick={() => onChange(option.value)}');
    expect(source).toContain('disabled={disabled}');
  });
});
