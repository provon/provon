import type {
  AccessGrantSubject,
  OAuthGrantStore,
  AuthorizationCodeConsumptionInput,
  AuthorizationCodeExchangeInput,
  AuthorizationCodeInput,
  AuthorizationCodeSubject,
  RefreshTokenRotation,
  RefreshTokenRotationInput,
} from '@provon/auth/oauth/grant-store';
import type { SqlExecutor } from '@provon/meta-store/sql/executor';

export interface CreateUserDelegatedAccessStoreOptions {
  db: SqlExecutor;
}

export function createUserDelegatedAccessStore({
  db,
}: CreateUserDelegatedAccessStoreOptions): OAuthGrantStore {
  return {
    createAuthorizationCode: (input) => createAuthorizationCode(db, input),
    exchangeAuthorizationCode: (input) => exchangeAuthorizationCode(db, input),
    consumeAuthorizationCode: (input) => consumeAuthorizationCode(db, input),
    rotateRefreshToken: (input) => rotateRefreshToken(db, input),
    resolveAccessToken: (input) => resolveAccessToken(db, input),
    recordGrantUsed: (input) => recordGrantUsed(db, input),
    revokeToken: (input) => revokeToken(db, input),
  };
}

async function createAuthorizationCode(
  db: SqlExecutor,
  input: AuthorizationCodeInput,
): Promise<void> {
  await db.batch(
    [
      {
        sql: `
          DELETE FROM user_authorization_codes
          WHERE user_id = ?
            AND (consumed_at IS NOT NULL OR expires_at < ?)
        `,
        args: [input.userId, input.now],
      },
      {
        sql: `
          INSERT INTO user_authorization_codes (
            id,
            code_hash,
            user_id,
            client_id,
            redirect_uri,
            code_challenge,
            default_project_id,
            expires_at,
            consumed_at,
            created_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
        `,
        args: [
          input.id,
          input.codeHash,
          input.userId,
          input.clientId,
          input.redirectUri,
          input.codeChallenge,
          input.defaultProjectId,
          input.expiresAt,
          input.now,
        ],
      },
    ],
    'write',
  );
}

async function exchangeAuthorizationCode(
  db: SqlExecutor,
  input: AuthorizationCodeExchangeInput,
): Promise<AuthorizationCodeSubject | null> {
  const results = await db.batch(
    [
      {
        sql: `
          INSERT INTO user_access_grants (
            id,
            user_id,
            client_id,
            access_token_hash,
            access_token_issued_at,
            access_token_expires_at,
            refresh_token_hash,
            previous_refresh_token_hash,
            refresh_token_expires_at,
            created_at,
            updated_at,
            last_used_at,
            revoked_at
          )
          SELECT
            ?,
            user_id,
            client_id,
            ?,
            ?,
            ?,
            ?,
            NULL,
            ?,
            ?,
            ?,
            NULL,
            NULL
          FROM user_authorization_codes
          WHERE code_hash = ?
            AND client_id = ?
            AND redirect_uri = ?
            AND code_challenge = ?
            AND consumed_at IS NULL
            AND expires_at >= ?
        `,
        args: [
          input.id,
          input.accessTokenHash,
          input.accessTokenIssuedAt,
          input.accessTokenExpiresAt,
          input.refreshTokenHash,
          input.refreshTokenExpiresAt,
          input.now,
          input.now,
          input.codeHash,
          input.clientId,
          input.redirectUri,
          input.codeChallenge,
          input.now,
        ],
      },
      {
        sql: `
          UPDATE user_authorization_codes
          SET consumed_at = ?
          WHERE code_hash = ?
            AND client_id = ?
            AND redirect_uri = ?
            AND code_challenge = ?
            AND consumed_at IS NULL
            AND expires_at >= ?
          RETURNING user_id, default_project_id
        `,
        args: [
          input.now,
          input.codeHash,
          input.clientId,
          input.redirectUri,
          input.codeChallenge,
          input.now,
        ],
      },
    ],
    'write',
  );
  const row = results[1]?.rows[0];
  if (!row) return null;
  return authorizationCodeSubject(row);
}

async function consumeAuthorizationCode(
  db: SqlExecutor,
  input: AuthorizationCodeConsumptionInput,
): Promise<AuthorizationCodeSubject | null> {
  const result = await db.execute({
    sql: `
      UPDATE user_authorization_codes
      SET consumed_at = ?
      WHERE code_hash = ?
        AND client_id = ?
        AND redirect_uri = ?
        AND code_challenge = ?
        AND consumed_at IS NULL
        AND expires_at >= ?
      RETURNING user_id, default_project_id
    `,
    args: [
      input.now,
      input.codeHash,
      input.clientId,
      input.redirectUri,
      input.codeChallenge,
      input.now,
    ],
  });
  const row = result.rows[0];
  return row ? authorizationCodeSubject(row) : null;
}

function authorizationCodeSubject(row: Record<string, unknown>): AuthorizationCodeSubject {
  const defaultProjectId = row['default_project_id'];
  return {
    userId: String(row['user_id']),
    defaultProjectId: defaultProjectId === null ? null : String(defaultProjectId),
  };
}

async function rotateRefreshToken(
  db: SqlExecutor,
  input: RefreshTokenRotationInput,
): Promise<RefreshTokenRotation> {
  const results = await db.batch(
    [
      {
        sql: `
          UPDATE user_access_grants
          SET revoked_at = ?, updated_at = ?
          WHERE previous_refresh_token_hash = ?
            AND client_id = ?
            AND revoked_at IS NULL
          RETURNING id
        `,
        args: [input.now, input.now, input.refreshTokenHash, input.clientId],
      },
      {
        sql: `
          UPDATE user_access_grants
          SET previous_refresh_token_hash = refresh_token_hash,
              refresh_token_hash = ?,
              access_token_hash = ?,
              access_token_issued_at = ?,
              access_token_expires_at = ?,
              updated_at = ?
          WHERE refresh_token_hash = ?
            AND client_id = ?
            AND refresh_token_expires_at >= ?
            AND revoked_at IS NULL
          RETURNING user_id, refresh_token_expires_at
        `,
        args: [
          input.nextRefreshTokenHash,
          input.accessTokenHash,
          input.accessTokenIssuedAt,
          input.accessTokenExpiresAt,
          input.now,
          input.refreshTokenHash,
          input.clientId,
          input.now,
        ],
      },
    ],
    'write',
  );
  if (results[0]?.rows[0]) return { status: 'reused' };
  const row = results[1]?.rows[0];
  if (!row) return { status: 'invalid' };
  return {
    status: 'rotated',
    userId: String(row['user_id']),
    refreshTokenExpiresAt: Number(row['refresh_token_expires_at']),
  };
}

async function resolveAccessToken(
  db: SqlExecutor,
  input: { accessTokenHash: string; now: number },
): Promise<AccessGrantSubject | null> {
  const result = await db.execute({
    sql: `
      SELECT
        grants.id AS grant_id,
        grants.user_id,
        users.email,
        users.name,
        users.image
      FROM user_access_grants AS grants
      INNER JOIN users ON users.id = grants.user_id
      WHERE grants.access_token_hash = ?
        AND grants.access_token_expires_at >= ?
        AND grants.revoked_at IS NULL
        AND grants.access_token_issued_at >= users.session_valid_after
      LIMIT 1
    `,
    args: [input.accessTokenHash, input.now],
  });
  const row = result.rows[0];
  if (!row) return null;
  return {
    grantId: String(row['grant_id']),
    userId: String(row['user_id']),
    email: String(row['email']),
    name: row['name'] === null ? null : String(row['name']),
    image: row['image'] === null ? null : String(row['image']),
  };
}

async function revokeToken(
  db: SqlExecutor,
  input: { tokenHash: string; clientId: string; now: number },
): Promise<boolean> {
  const result = await db.execute({
    sql: `
      UPDATE user_access_grants
      SET revoked_at = COALESCE(revoked_at, ?), updated_at = ?
      WHERE client_id = ?
        AND (
          access_token_hash = ?
          OR refresh_token_hash = ?
          OR previous_refresh_token_hash = ?
        )
      RETURNING id
    `,
    args: [input.now, input.now, input.clientId, input.tokenHash, input.tokenHash, input.tokenHash],
  });
  return result.rows.length > 0;
}

async function recordGrantUsed(
  db: SqlExecutor,
  input: { grantId: string; now: number },
): Promise<void> {
  await db.execute({
    sql: `
      UPDATE user_access_grants
      SET last_used_at = ?, updated_at = ?
      WHERE id = ? AND revoked_at IS NULL
    `,
    args: [input.now, input.now, input.grantId],
  });
}
