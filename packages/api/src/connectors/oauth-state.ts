import { encryptSecret, decryptSecret } from '@provon/auth/crypto/secret-sealing';
import type { ProjectConnectorKind } from '@provon/connectors/catalog';

const CONNECTOR_OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

export async function encodeConnectorState(
  authSecret: string,
  userId: string,
  projectId: string,
  kind: ProjectConnectorKind,
): Promise<string> {
  return encryptSecret({
    keyMaterial: authSecret,
    namespace: 'connector-oauth-state',
    scope: JSON.stringify([userId, kind]),
    secret: JSON.stringify({
      schemaVersion: 1,
      userId,
      projectId,
      kind,
      expiresAt: Date.now() + CONNECTOR_OAUTH_STATE_TTL_MS,
    }),
  });
}

export async function decodeConnectorState(
  authSecret: string,
  userId: string,
  kind: ProjectConnectorKind,
  state: string,
): Promise<string | null> {
  if (!state) return null;
  try {
    const value = JSON.parse(
      await decryptSecret({
        keyMaterial: authSecret,
        namespace: 'connector-oauth-state',
        scope: JSON.stringify([userId, kind]),
        encryptedSecret: state,
      }),
    ) as unknown;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const record = value as Record<string, unknown>;
    if (
      record.schemaVersion !== 1 ||
      record.userId !== userId ||
      record.kind !== kind ||
      typeof record.projectId !== 'string' ||
      !record.projectId ||
      typeof record.expiresAt !== 'number' ||
      !Number.isSafeInteger(record.expiresAt) ||
      record.expiresAt <= Date.now()
    ) {
      return null;
    }
    return record.projectId;
  } catch {
    return null;
  }
}
