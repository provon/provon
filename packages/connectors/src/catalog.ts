export const projectConnectorKinds = ['github', 'gitlab', 'linear', 'jira', 'huggingface'] as const;
export type ProjectConnectorKind = (typeof projectConnectorKinds)[number];

export function isProjectConnectorKind(value: unknown): value is ProjectConnectorKind {
  return typeof value === 'string' && (projectConnectorKinds as readonly string[]).includes(value);
}
