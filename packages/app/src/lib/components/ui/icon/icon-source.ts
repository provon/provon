import type { Component } from 'svelte';

export type IconComponent = Component<{ class?: string }>;

export type IconAsset = {
  href: string;
  mode?: 'image' | 'mask';
};

export type IconSource = IconComponent | IconAsset;

export function isIconAsset(icon: IconSource): icon is IconAsset {
  return typeof icon === 'object' && 'href' in icon;
}
