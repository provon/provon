import { type SqliteDatabase } from './sqlite-database.js';
import * as tasksSchema from '../schema/tasks.js';
import * as checkBackfillSchema from '../schema/check-backfills.js';
import * as authSchema from '../schema/auth.js';
import * as backgroundCoordinatorSchema from '../schema/background-coordinator.js';
import * as findingWorkItemsSchema from '../schema/finding-work-items.js';
import * as findingsSchema from '../schema/findings.js';
import * as findingConversationsSchema from '../schema/finding-conversations.js';
import * as findingObservationRelationsSchema from '../schema/finding-observation-relations.js';
import * as findingReviewHistorySchema from '../schema/finding-review-history.js';
import * as gatewayProviderKeysSchema from '../schema/gateway-provider-keys.js';
import * as gatewayUsageLimitsSchema from '../schema/gateway-usage-limits.js';
import * as mcpSchema from '../schema/mcp.js';
import * as modelPricingSchema from '../schema/model-pricing.js';
import * as observabilitySchema from '../schema/observability.js';
import * as playgroundSchema from '../schema/playground.js';
import * as projectConnectorsSchema from '../schema/connectors.js';
import * as projectGatewaySettingsSchema from '../schema/project-gateway-settings.js';
import * as questionsSchema from '../schema/questions.js';
import * as rulesSchema from '../schema/rules.js';
import * as memorySchema from '../schema/memory.js';
import * as tenancySchema from '../schema/tenancy.js';
import * as webhooksSchema from '../schema/webhooks.js';

/**
 * Per-domain database scopes.
 *
 * A single `MetaDb` typed over every table made each store transitively depend
 * on the table definitions of every other domain: a store's signature named
 * tables it never touches. That is what forced this package to declare a
 * dependency on nearly every domain package, and it let any store reach any
 * table without the type system objecting.
 *
 * Each scope below is the set of tables one store area actually queries, so a
 * store's type states its real reach. A full-schema handle remains assignable to
 * any scope, which is what lets one `createMetaDb` client serve them all.
 *
 * What a scope does and does not enforce: the relational API is genuinely
 * constrained — a scope has no `query.gatewayProviderKeys` it never declares, so
 * reaching one is a compile error. The query *builder* is not, because
 * `db.select().from(table)` is typed by the table argument rather than by the
 * handle's schema; a store that imports a foreign table can still build a
 * statement against it. The scope therefore makes a store's reach explicit and
 * blocks the relational path, while the import itself remains the reviewable
 * signal for the builder path.
 *
 * Cross-domain scopes are deliberate and few: auth and workspace legitimately
 * join users against organizations, and retention joins projects against the
 * shared organization row.
 */

/** Tables joined by nearly every scope: organizations, projects, users. */
const tenancyScope = { ...tenancySchema };

export const backgroundCoordinatorScope = { ...backgroundCoordinatorSchema };
export const authScope = { ...authSchema, ...tenancyScope };
export const dashboardScope = { ...tenancyScope };
export const findingsScope = {
  ...checkBackfillSchema,
  ...findingsSchema,
  ...findingConversationsSchema,
  ...findingObservationRelationsSchema,
  ...findingReviewHistorySchema,
  ...findingWorkItemsSchema,
};
export const gatewayScope = {
  ...gatewayProviderKeysSchema,
  ...gatewayUsageLimitsSchema,
  ...projectGatewaySettingsSchema,
};
export const integrationsScope = { ...projectConnectorsSchema };
export const mcpScope = { ...mcpSchema, ...tenancyScope };
export const modelPricingScope = { ...modelPricingSchema };
export const observabilityScope = {
  ...observabilitySchema,
  ...tenancyScope,
};
export const playgroundScope = { ...playgroundSchema };
export const tasksScope = { ...tasksSchema };
export const questionsScope = { ...questionsSchema };
export const rulesScope = { ...rulesSchema };
export const memoryScope = { ...memorySchema };
export const webhooksScope = { ...webhooksSchema, ...tenancyScope };
export const workspaceScope = { ...tenancyScope };

export type BackgroundCoordinatorDb = SqliteDatabase<typeof backgroundCoordinatorScope>;
export type AuthDb = SqliteDatabase<typeof authScope>;
export type DashboardDb = SqliteDatabase<typeof dashboardScope>;
export type FindingsDb = SqliteDatabase<typeof findingsScope>;
export type GatewayDb = SqliteDatabase<typeof gatewayScope>;
export type ConnectorsDb = SqliteDatabase<typeof integrationsScope>;
export type McpDb = SqliteDatabase<typeof mcpScope>;
export type ModelPricingDb = SqliteDatabase<typeof modelPricingScope>;
export type ObservabilityDb = SqliteDatabase<typeof observabilityScope>;
export type PlaygroundDb = SqliteDatabase<typeof playgroundScope>;
export type TasksDb = SqliteDatabase<typeof tasksScope>;
export type QuestionsDb = SqliteDatabase<typeof questionsScope>;
export type RulesDb = SqliteDatabase<typeof rulesScope>;
export type MemoryDb = SqliteDatabase<typeof memoryScope>;
export type WebhooksDb = SqliteDatabase<typeof webhooksScope>;
export type WorkspaceDb = SqliteDatabase<typeof workspaceScope>;
