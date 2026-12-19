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

export const MEMORY_KIND_LABELS: Record<MemoryKind, string> = {
  user_preference: 'User preference',
  project_convention: 'Project convention',
  architecture_decision: 'Architecture decision',
  environment_fact: 'Environment fact',
  workflow: 'Workflow',
};
