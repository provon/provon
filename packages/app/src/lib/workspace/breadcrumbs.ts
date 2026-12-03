import { writable } from 'svelte/store';
import type { Component } from 'svelte';

export interface PageBreadcrumb {
  label: string;
  pathname: string;
  icon?: Component;
}

export const pageBreadcrumb = writable<PageBreadcrumb | null>(null);

export function setPageBreadcrumb(breadcrumb: PageBreadcrumb | null): void {
  pageBreadcrumb.set(breadcrumb);
}
