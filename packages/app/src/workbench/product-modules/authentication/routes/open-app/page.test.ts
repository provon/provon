import { render } from 'svelte/server';
import { describe, expect, it, vi } from 'vitest';
import OpenAppPage from './page.svelte';

vi.mock('$app/environment', () => ({ dev: false }));
vi.mock('$app/navigation', () => ({ goto: vi.fn(), invalidate: vi.fn(), replaceState: vi.fn() }));

describe('open-app page', () => {
  it('uses the shared auth card, brand lockup, and primary button', () => {
    const html = render(OpenAppPage).body;

    expect(html).toContain('brand-lockup');
    expect(html).toContain('data-slot="card"');
    expect(html).toContain("You're signed in");
    expect(html).toContain("You're signed in and may close this tab.");
    expect(html).toContain('href="provon://open-app"');
    expect(html).toContain('Open Provon');
  });
});
