/**
 * Memory kinds: the durable categories a project may remember.
 *
 * The closed set is product vocabulary owned by this domain. Rules select which
 * kinds they are allowed to write; the extractor cannot invent a kind outside
 * this list without the candidate being rejected.
 */

export const MEMORY_KINDS = [
  'user_preference',
  'project_convention',
  'architecture_decision',
  'environment_fact',
  'workflow',
] as const;

export type MemoryKind = (typeof MEMORY_KINDS)[number];

export function isMemoryKind(value: unknown): value is MemoryKind {
  return typeof value === 'string' && (MEMORY_KINDS as readonly string[]).includes(value);
}

/**
 * Resolve a user-typed category token to the closed-set kind. Accepts the
 * canonical key, case/whitespace/hyphen variants (`Workflow`, `project-convention`)
 * and the human label (`User preference`). Returns null when the token is not a
 * category so callers can treat it as statement text.
 */
export function matchMemoryKindToken(raw: string): MemoryKind | null {
  const token = raw.trim();
  if (!token) return null;
  if (isMemoryKind(token)) return token;

  const keyish = token.toLowerCase().replace(/[\s-]+/g, '_');
  if (isMemoryKind(keyish)) return keyish;

  const label = token.toLowerCase().replace(/\s+/g, ' ');
  for (const kind of MEMORY_KINDS) {
    if (MEMORY_KIND_LABELS[kind].toLowerCase() === label) return kind;
  }
  return null;
}

export const MEMORY_KIND_LABELS: Record<MemoryKind, string> = {
  user_preference: 'User preference',
  project_convention: 'Project convention',
  architecture_decision: 'Architecture decision',
  environment_fact: 'Environment fact',
  workflow: 'Workflow',
};
