import { describe, expect, it } from 'vitest';
import House from '@lucide/svelte/icons/house';
import { isIconAsset, type IconSource } from './icon-source';

describe('isIconAsset', () => {
  it('recognizes static icon resources', () => {
    const icon: IconSource = { href: '/icons/mcp.svg', mode: 'mask' };

    expect(isIconAsset(icon)).toBe(true);
  });

  it('keeps Svelte icon components on the component rendering path', () => {
    expect(isIconAsset(House)).toBe(false);
  });
});
