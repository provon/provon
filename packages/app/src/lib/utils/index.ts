/**
 * Entry point for shared UI utilities. Each utility lives in a module named
 * after what it does; this barrel re-exports them all so call sites can use
 * `$lib/utils` uniformly.
 */
export { cn } from './cn';
export { identityColorIndex, identityTileClass } from './identity-color';
export * from './format';
export * from './markdown';
export * from './url-query';
export type {
  WithElementRef,
  WithoutChild,
  WithoutChildren,
  WithoutChildrenOrChild,
} from './component-props';
