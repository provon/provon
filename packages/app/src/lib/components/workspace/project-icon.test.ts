import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import ProjectIcon from './ProjectIcon.svelte';
import { projectIcon } from './project-icon';

describe('projectIcon', () => {
  it('reuses the same avatar in the switcher and project list for a given ID', () => {
    const seed = 'proj_01jstable';
    const trigger = render(ProjectIcon, { props: { seed, class: 'size-6' } }).body;
    const list = render(ProjectIcon, { props: { seed, class: 'size-8' } }).body;

    expect(trigger).toContain('size-6');
    expect(list).toContain('size-8');
    const artwork = /<rect\b[\s\S]*?<\/g>/;
    expect(trigger).toMatch(artwork);
    expect(trigger.match(artwork)?.[0]).toBe(list.match(artwork)?.[0]);
    expect(trigger).not.toContain('currentColor');
  });

  it('varies the layout and orientation among projects of the same color', () => {
    const avatars = Array.from({ length: 512 }, (_, index) => projectIcon(`proj_${index}`));
    expect(new Set(avatars.map(({ color }) => color)).size).toBe(8);

    const sameColor = avatars.filter(({ color }) => color === avatars[0]?.color);
    expect(new Set(sameColor.map(({ paths }) => paths.join(' '))).size).toBe(6);
    expect(new Set(sameColor.map(({ rotation }) => rotation))).toEqual(new Set([0, 90, 180, 270]));
  });

  it('renders every layout with exactly three distinct fills', () => {
    const seeds = Array.from({ length: 64 }, (_, index) => `proj_${index}`);
    expect(new Set(seeds.map((seed) => projectIcon(seed).paths.join(' '))).size).toBe(6);

    for (const seed of seeds) {
      const html = render(ProjectIcon, { props: { seed } }).body;
      const fills = [...html.matchAll(/\bfill="([^"]+)"/g)].map((match) => match[1]);
      expect(fills).toHaveLength(3);
      expect(new Set(fills).size).toBe(3);
    }
  });
});
