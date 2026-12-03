import { readFileSync } from 'node:fs';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import { describe, expect, it, vi } from 'vitest';
vi.mock('$app/navigation', () => ({ replaceState: vi.fn() }));
vi.mock('$app/state', () => ({
  page: { url: new URL('http://localhost/settings/account/profile') },
}));
import SettingsSaveAction from './SettingsSaveAction.svelte';

describe('SettingsSaveAction', () => {
  it('compiles without warnings', () => {
    const source = readFileSync(new URL('./SettingsSaveAction.svelte', import.meta.url), 'utf8');
    for (const generate of ['client', 'server'] as const) {
      expect(compile(source, { filename: 'SettingsSaveAction.svelte', generate }).warnings).toEqual(
        [],
      );
    }
  });

  it.each([
    [{ dirty: false }, 'No unsaved changes', true],
    [{ dirty: true }, 'Unsaved changes', false],
    [{ dirty: true, pending: true }, 'Unsaved changes', true],
    [{ dirty: true, disabled: true }, 'Unsaved changes', true],
  ])('renders save state %j', (props, status, disabled) => {
    const html = render(SettingsSaveAction, { props }).body;
    expect(html).toContain(status);
    expect(html).toContain('role="status"');
    expect(/<button[^>]*\sdisabled(?:[\s=>])/.test(html)).toBe(disabled);
    if ('pending' in props && props.pending) {
      expect(html).toContain('aria-busy="true"');
      expect(html).not.toContain('Saving');
    }
  });
});
