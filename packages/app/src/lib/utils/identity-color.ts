/**
 * Deterministic identity tile colors for workspaces and projects.
 *
 * Each entity is assigned one fixed palette step by hashing a stable seed
 * (prefer the entity id, which survives renames; the display name is an
 * acceptable fallback). The result is stable across renders and reloads and
 * spreads distinct entities across the palette instead of clustering by the
 * first letter.
 *
 * The class strings are complete literals on purpose: Tailwind's scanner only
 * emits utilities it sees verbatim, so a runtime-built `bg-identity-${n}`
 * would not be generated.
 */

const IDENTITY_TILE_CLASSES = [
  'bg-identity-1 text-identity-foreground!',
  'bg-identity-2 text-identity-foreground!',
  'bg-identity-3 text-identity-foreground!',
  'bg-identity-4 text-identity-foreground!',
  'bg-identity-5 text-identity-foreground!',
  'bg-identity-6 text-identity-foreground!',
  'bg-identity-7 text-identity-foreground!',
  'bg-identity-8 text-identity-foreground!',
] as const;

/** FNV-1a 32-bit hash for deterministic visual identity attributes. */
export function identityHash(seed: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Hash mapped onto the identity palette range. */
export function identityColorIndex(seed: string): number {
  return identityHash(seed) % IDENTITY_TILE_CLASSES.length;
}

/** Full tile class pair (background + important white foreground) for a seed. */
export function identityTileClass(seed: string): string {
  return IDENTITY_TILE_CLASSES[identityColorIndex(seed)];
}
