import { isProjectConnectorKind, type ProjectConnectorKind } from '@provon/connectors/catalog';
import { WorkspaceValidationError } from '@provon/tenancy/workspace-store';

export function projectConnectorKindParam(value: string): ProjectConnectorKind {
  const kind = value.trim();
  if (isProjectConnectorKind(kind)) return kind;
  throw new WorkspaceValidationError('connector kind is invalid');
}

export function projectConnectorSecret(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string') {
    throw new WorkspaceValidationError('connector secret must be a string');
  }
  return value.trim() || null;
}
