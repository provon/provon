import { identityColorIndex, identityHash } from '$lib/utils/identity-color';

// Each layout layers two nested cuts over the base to leave three broad fields.
const PROJECT_ICON_LAYOUTS = [
  ['M0 0H24V14H0Z', 'M4 14A8 8 0 0 1 20 14Z'], // Half circle
  ['M0 0H24V7L7 24H0Z', 'M0 0H17L0 17Z'], // Diagonal bands
  ['M0 0H22A22 22 0 0 1 0 22Z', 'M0 0H15A15 15 0 0 1 0 15Z'], // Quarter rings
  ['M0 0H24V8H14V17H0Z', 'M0 0H8V17H0Z'], // Offset steps
  ['M0 0H24V24H18V14A6 6 0 0 0 6 14V24H0Z', 'M0 0H24V8H0Z'], // Arch
  ['M0 0H24V13C16 21 8 8 0 16Z', 'M0 0H24V7C16 15 8 2 0 10Z'], // Wave
] as const;

export function projectIcon(seed: string): {
  color: string;
  paths: readonly [middle: string, light: string];
  rotation: number;
} {
  const layoutHash = identityHash(`project-icon:${seed}`);
  // Skip the low bits, which are correlated with the identity palette index.
  const variant = (layoutHash >>> 16) % (PROJECT_ICON_LAYOUTS.length * 4);
  return {
    color: `var(--identity-${identityColorIndex(seed) + 1})`,
    paths: PROJECT_ICON_LAYOUTS[variant % PROJECT_ICON_LAYOUTS.length]!,
    rotation: Math.floor(variant / PROJECT_ICON_LAYOUTS.length) * 90,
  };
}
