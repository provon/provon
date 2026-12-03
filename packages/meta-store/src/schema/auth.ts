import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';
import { organizations, projects, users } from './tenancy.js';

export const authAccounts = sqliteTable(
  'auth_accounts',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    type: text('type').notNull(),
    provider: text('provider').notNull(),
    providerAccountId: text('provider_account_id').notNull(),
    encryptedRefreshToken: text('encrypted_refresh_token'),
    encryptedAccessToken: text('encrypted_access_token'),
    expiresAt: integer('expires_at'),
    tokenType: text('token_type'),
    scope: text('scope'),
    encryptedIdToken: text('encrypted_id_token'),
    sessionState: text('session_state'),
    encryptedOauthTokenSecret: text('encrypted_oauth_token_secret'),
    encryptedOauthToken: text('encrypted_oauth_token'),
    createdAt: integer('created_at').notNull().default(0),
    updatedAt: integer('updated_at').notNull().default(0),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.provider, table.providerAccountId] }),
    userIdx: index('idx_auth_accounts_user_id').on(table.userId),
  }),
);

export const authPasswordCredentials = sqliteTable('auth_password_credentials', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
  passwordHash: text('password_hash').notNull(),
  passwordSalt: text('password_salt').notNull(),
  passwordIterations: integer('password_iterations').notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const organizationInvitations = sqliteTable(
  'organization_invitations',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    email: text('email').notNull(),
    role: text('role').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    invitedByUserId: text('invited_by_user_id').references(() => users.id, {
      onDelete: 'set null',
      onUpdate: 'cascade',
    }),
    acceptedByUserId: text('accepted_by_user_id').references(() => users.id, {
      onDelete: 'set null',
      onUpdate: 'cascade',
    }),
    expiresAt: integer('expires_at').notNull(),
    acceptedAt: integer('accepted_at'),
    revokedAt: integer('revoked_at'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => ({
    orgIdx: index('idx_organization_invitations_org').on(table.orgId),
    emailIdx: index('idx_organization_invitations_email').on(table.email),
    expiresIdx: index('idx_organization_invitations_expires').on(table.expiresAt),
    pendingUnique: uniqueIndex('idx_organization_invitations_pending_email_unique')
      .on(table.orgId, sql`lower(${table.email})`)
      .where(sql`${table.acceptedAt} IS NULL AND ${table.revokedAt} IS NULL`),
    roleCheck: check(
      'organization_invitations_role_check',
      sql`${table.role} in ('OWNER', 'ADMIN', 'MEMBER', 'VIEWER')`,
    ),
  }),
);

export const authEmailTokens = sqliteTable(
  'auth_email_tokens',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    email: text('email').notNull(),
    purpose: text('purpose').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: integer('expires_at').notNull(),
    consumedAt: integer('consumed_at'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => ({
    userPurposeIdx: index('idx_auth_email_tokens_user_purpose').on(table.userId, table.purpose),
    expiresIdx: index('idx_auth_email_tokens_expires').on(table.expiresAt),
    consumedIdx: index('idx_auth_email_tokens_consumed').on(table.consumedAt),
  }),
);

export const userAuthorizationCodes = sqliteTable(
  'user_authorization_codes',
  {
    id: text('id').primaryKey(),
    codeHash: text('code_hash').notNull().unique(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    clientId: text('client_id').notNull(),
    redirectUri: text('redirect_uri').notNull(),
    codeChallenge: text('code_challenge').notNull(),
    defaultProjectId: text('default_project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    expiresAt: integer('expires_at').notNull(),
    consumedAt: integer('consumed_at'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => ({
    userIdx: index('idx_user_authorization_codes_user').on(table.userId),
    expiresIdx: index('idx_user_authorization_codes_expires').on(table.expiresAt),
  }),
);

export const userAccessGrants = sqliteTable(
  'user_access_grants',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    clientId: text('client_id').notNull(),
    accessTokenHash: text('access_token_hash').notNull().unique(),
    accessTokenIssuedAt: integer('access_token_issued_at').notNull(),
    accessTokenExpiresAt: integer('access_token_expires_at').notNull(),
    refreshTokenHash: text('refresh_token_hash').notNull().unique(),
    previousRefreshTokenHash: text('previous_refresh_token_hash').unique(),
    refreshTokenExpiresAt: integer('refresh_token_expires_at').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    lastUsedAt: integer('last_used_at'),
    revokedAt: integer('revoked_at'),
  },
  (table) => ({
    userIdx: index('idx_user_access_grants_user').on(table.userId),
    accessExpiresIdx: index('idx_user_access_grants_access_expires').on(table.accessTokenExpiresAt),
    refreshExpiresIdx: index('idx_user_access_grants_refresh_expires').on(
      table.refreshTokenExpiresAt,
    ),
  }),
);
