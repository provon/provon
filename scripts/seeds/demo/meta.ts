import { createHash } from 'node:crypto';
import { DEFAULT_PROJECT_API_KEY_CAPABILITIES } from '@provon/auth/credentials/api-key-capabilities';
import { hashPassword } from '@provon/auth/credentials/password';
import {
  hashOrganizationMembershipId,
  hashProjectMembershipId,
} from '@provon/tenancy/membership-ids';
import {
  createProjectDashboard,
  prepareInitialProjectDashboard,
} from '@provon/meta-store/dashboards/dashboard-store';
import { metaSchema, type MetaDb } from '@provon/meta-store/db/meta-db';
import {
  ENGINEERING_PROJECT_NAME,
  ENGINEERING_PROJECT_SLUG,
  TEST_ACCOUNT_EMAIL,
  TEST_ACCOUNT_ID,
  TEST_ACCOUNT_NAME,
  TEST_ACCOUNT_PASSWORD,
  TEST_ACCOUNT_ROLE,
  TEST_API_KEY_ID,
  TEST_API_SECRET,
  TEST_CI_API_KEY_ID,
  TEST_CI_API_SECRET,
  USERS,
  WORK_AGENT_PROJECT_NAME,
  WORK_AGENT_PROJECT_SLUG,
  type SeedDemoResult,
} from './seed-data.js';
import { AI_AGENTS_COST_DASHBOARD } from './dashboards.js';

const DEFAULT_ORGANIZATION_SLUG = 'provon-demo';
const DEFAULT_ORGANIZATION_NAME = 'Provon Demo';

export async function seedWorkspace(
  db: MetaDb,
  organizationId: string,
  projectId: string,
): Promise<void> {
  const now = Date.now();
  const defaultDashboard = prepareInitialProjectDashboard({
    projectId: projectId,
    now,
  });
  await db.insert(metaSchema.organizations).values({
    id: organizationId,
    slug: DEFAULT_ORGANIZATION_SLUG,
    name: DEFAULT_ORGANIZATION_NAME,
    kind: 'standard',
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  });
  await db.insert(metaSchema.projects).values({
    id: projectId,
    orgId: organizationId,
    slug: WORK_AGENT_PROJECT_SLUG,
    name: WORK_AGENT_PROJECT_NAME,
    description:
      'A production work agent that researches, browses SaaS tools, writes, analyzes, and reviews work across the company.',
    rawPayloadRetentionDays: 30,
    archiveEnabled: 1,
    defaultDashboardId: defaultDashboard.id,
    activatedAt: now,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  });
  await db.insert(metaSchema.dashboards).values(defaultDashboard.dashboard);
  await db.insert(metaSchema.dashboardWidgets).values(defaultDashboard.widgets);
}

/**
 * The engineering AI usage project shares the demo organization but owns its
 * coding-assistant spend telemetry. Its default dashboard is the AI Usage &
 * Cost view, so the Work Agent Overview never mixes in engineering cost data.
 */
export async function seedEngineeringProject(
  db: MetaDb,
  organizationId: string,
  projectId: string,
): Promise<void> {
  const now = Date.now() + 1;
  await db.insert(metaSchema.projects).values({
    id: projectId,
    orgId: organizationId,
    slug: ENGINEERING_PROJECT_SLUG,
    name: ENGINEERING_PROJECT_NAME,
    description:
      'AI coding assistant usage and spend across engineering teams, including model and client attribution.',
    rawPayloadRetentionDays: 30,
    archiveEnabled: 1,
    defaultDashboardId: null,
    activatedAt: now,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  });
  await createProjectDashboard(db, {
    projectId,
    name: 'AI Usage & Cost',
    description: 'AI coding assistant usage and spend across engineering teams.',
    definition: AI_AGENTS_COST_DASHBOARD,
    setDefault: true,
  });
}

export async function seedTestAccount(
  db: MetaDb,
  organizationId: string,
  projectIds: readonly string[],
): Promise<SeedDemoResult['testAccount']> {
  const now = Date.now();
  const credential = await hashPassword(TEST_ACCOUNT_PASSWORD);
  const orgMembershipId = hashOrganizationMembershipId(organizationId, TEST_ACCOUNT_ID);
  const primaryProjectId = projectIds[0];
  if (!primaryProjectId) throw new Error('The demo account requires at least one project.');

  await db.insert(metaSchema.users).values({
    id: TEST_ACCOUNT_ID,
    email: TEST_ACCOUNT_EMAIL,
    name: TEST_ACCOUNT_NAME,
    emailVerified: now,
    sessionValidAfter: 0,
    image: null,
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(metaSchema.authPasswordCredentials).values({
    userId: TEST_ACCOUNT_ID,
    passwordHash: credential.passwordHash,
    passwordSalt: credential.passwordSalt,
    passwordIterations: credential.passwordIterations,
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(metaSchema.organizationMemberships).values({
    id: orgMembershipId,
    orgId: organizationId,
    userId: TEST_ACCOUNT_ID,
    role: TEST_ACCOUNT_ROLE,
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(metaSchema.projectMemberships).values(
    projectIds.map((projectId) => ({
      id: hashProjectMembershipId(projectId, TEST_ACCOUNT_ID),
      orgId: organizationId,
      projectId: projectId,
      userId: TEST_ACCOUNT_ID,
      role: TEST_ACCOUNT_ROLE,
      createdAt: now,
      updatedAt: now,
    })),
  );

  return {
    email: TEST_ACCOUNT_EMAIL,
    password: TEST_ACCOUNT_PASSWORD,
    projectId: primaryProjectId,
    role: TEST_ACCOUNT_ROLE,
  };
}

export async function seedDemoUsers(db: MetaDb): Promise<void> {
  const now = Date.now();
  await db.insert(metaSchema.users).values(
    USERS.map((user) => ({
      id: user.id,
      email: user.email,
      name: user.fullName,
      emailVerified: now,
      sessionValidAfter: 0,
      image: null,
      createdAt: now,
      updatedAt: now,
    })),
  );
}

export async function seedDemoMemberships(
  db: MetaDb,
  organizationId: string,
  projectIds: readonly string[],
): Promise<void> {
  const now = Date.now();
  // Roles are aligned with each demo user's fixture `roles` so the membership
  // table tells a coherent team story on top of the OWNER demo account: the PM
  // and the QA/admin are workspace admins, the engineer is a member, and the
  // analyst is a read-only viewer.
  const ROLES_BY_EMAIL: Record<string, 'ADMIN' | 'MEMBER' | 'VIEWER'> = {
    'jordan.lee@provon.dev': 'ADMIN',
    'sam.okafor@provon.dev': 'MEMBER',
    'priya.nair@provon.dev': 'VIEWER',
    'elena.rossi@provon.dev': 'ADMIN',
  };
  const memberships = USERS.map((user) => {
    const role = ROLES_BY_EMAIL[user.email] ?? 'VIEWER';
    return {
      organization: {
        id: hashOrganizationMembershipId(organizationId, user.id),
        orgId: organizationId,
        userId: user.id,
        role,
        createdAt: now,
        updatedAt: now,
      },
      projects: projectIds.map((projectId) => ({
        id: hashProjectMembershipId(projectId, user.id),
        orgId: organizationId,
        projectId: projectId,
        userId: user.id,
        role,
        createdAt: now,
        updatedAt: now,
      })),
    };
  });
  await db
    .insert(metaSchema.organizationMemberships)
    .values(memberships.map((membership) => membership.organization));
  await db
    .insert(metaSchema.projectMemberships)
    .values(memberships.flatMap((membership) => membership.projects));
}

export async function seedDemoApiKey(
  db: MetaDb,
  organizationId: string,
): Promise<SeedDemoResult['apiKey']> {
  const now = Date.now();
  // The public demo key stays read/ingest scoped so a leaked tour credential can
  // never mutate providers, MCP, models, or billing. Interactive management uses
  // the seeded owner session instead.
  await db.insert(metaSchema.apiKeys).values([
    {
      id: TEST_API_KEY_ID,
      orgId: organizationId,
      scope: 'org',
      projectId: null,
      capabilities: [...DEFAULT_PROJECT_API_KEY_CAPABILITIES, 'mcp:invoke'],
      hashedSecretKey: hashApiSecret(TEST_API_SECRET),
      displaySecretKey: maskApiSecret(TEST_API_SECRET),
      note: 'Demo workspace read/ingest key for guided product tours.',
      createdByUserId: TEST_ACCOUNT_ID,
      createdAt: now,
      lastUsedAt: null,
      revokedAt: null,
    },
    {
      id: TEST_CI_API_KEY_ID,
      orgId: organizationId,
      scope: 'org',
      projectId: null,
      capabilities: ['telemetry:ingest', 'telemetry:read'],
      hashedSecretKey: hashApiSecret(TEST_CI_API_SECRET),
      displaySecretKey: maskApiSecret(TEST_CI_API_SECRET),
      note: 'CI ingest key used by the demo trace loader and synthetic traffic job.',
      createdByUserId: TEST_ACCOUNT_ID,
      createdAt: now + 1,
      lastUsedAt: null,
      revokedAt: null,
    },
  ]);
  return {
    secretKey: TEST_API_SECRET,
  };
}

function hashApiSecret(secretKey: string): string {
  return createHash('sha256').update(secretKey).digest('base64url');
}

function maskApiSecret(secretKey: string): string {
  return `${secretKey.slice(0, 12)}...${secretKey.slice(-4)}`;
}
