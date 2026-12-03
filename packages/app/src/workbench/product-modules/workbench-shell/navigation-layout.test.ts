import { afterEach, describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';

// Vitest has no SvelteKit alias; the layout store only reads the browser flag.
vi.mock('$app/environment', () => ({ browser: false }));

import {
  DEFAULT_NAVIGATION_LAYOUT,
  hydrateNavigationLayout,
  navigationLayout,
  parseNavigationLayout,
  setNavigationLayout,
  toggleNavigationLayout,
} from './navigation-layout';

afterEach(() => {
  setNavigationLayout(DEFAULT_NAVIGATION_LAYOUT);
});

describe('parseNavigationLayout', () => {
  it('accepts both explicit layouts', () => {
    expect(parseNavigationLayout('sidebar')).toBe('sidebar');
    expect(parseNavigationLayout('launcher')).toBe('launcher');
  });

  it('defaults every other value to the sidebar layout', () => {
    expect(parseNavigationLayout(null)).toBe('sidebar');
    expect(parseNavigationLayout('unexpected')).toBe('sidebar');
  });
});

describe('navigationLayout store', () => {
  it('defaults to the sidebar layout', () => {
    expect(get(navigationLayout)).toBe('sidebar');
  });

  it('updates through setNavigationLayout', () => {
    setNavigationLayout('launcher');
    expect(get(navigationLayout)).toBe('launcher');

    setNavigationLayout('sidebar');
    expect(get(navigationLayout)).toBe('sidebar');
  });

  it('toggles between the two layouts', () => {
    expect(get(navigationLayout)).toBe('sidebar');
    toggleNavigationLayout();
    expect(get(navigationLayout)).toBe('launcher');
    toggleNavigationLayout();
    expect(get(navigationLayout)).toBe('sidebar');
  });

  it('hydration is a no-op during SSR', () => {
    setNavigationLayout('launcher');
    hydrateNavigationLayout();
    expect(get(navigationLayout)).toBe('launcher');
  });
});
