import type { McpServerCredentialRecord } from '@provon/api/mcp';
import {
  BUILT_IN_MCP_IDS,
  builtInMcpToolNames,
  type BuiltInMcpId,
} from '@provon/mcp/built-in-mcps';
import type { McpCatalogToolView } from '@provon/mcp/catalog-view';
import type { McpAccessPolicy, McpAction, McpEffect, McpPrincipal } from '@provon/mcp/policies';
import type { McpServerRecord } from '@provon/mcp/servers';
import type { McpPublishState, McpToolRecord } from '@provon/mcp/tools';
import type { McpAuthStatus } from '@provon/mcp/credentials';
import { mcpAuthStatusIsCallable } from '@provon/mcp/credentials';
import type { BadgeVariant } from '$lib/components/ui/badge';
import { ApiError } from '$lib/api/errors';

/**
 * Presentational view-model for the MCP management view.
 *
 * These are pure mapping helpers from the wire DTOs (`@provon/api/mcp`) to the
 * labels, badge tones, and summaries the Svelte components render. They own no
 * persistence, no network calls, and no domain adjudication — those live in
 * `@provon/mcp` and `@provon/api`.
 */

export type BadgeTone = 'success' | 'warning' | 'danger' | 'secondary' | 'info';

/** Actions the project server list can dispatch for one server. */
export type McpServerAction =
  | 'test'
  | 'sync'
  | 'toggle'
  | 'remove'
  | 'review-tools'
  | 'review-access';

export interface McpServerStatusBadge {
  label: string;
  tone: BadgeTone;
  hint: string;
}

/**
 * The project-wide MCP gateway master switch is off. This overrides every
 * per-row connection status in the list: when the gateway is paused no tools
 * (built-in or federated) are advertised or callable, regardless of each
 * connection's own reachability or enabled state.
 */
export function mcpGatewayPausedBadge(): McpServerStatusBadge {
  return {
    label: 'Paused',
    tone: 'secondary',
    hint: 'The MCP gateway is off for this project, so no tools are advertised or callable.',
  };
}

export function mcpServerStatusBadge(
  server: Pick<McpServerRecord, 'connectionStatus' | 'enabled'>,
): McpServerStatusBadge {
  if (!server.enabled || server.connectionStatus === 'disabled') {
    return {
      label: 'Disabled',
      tone: 'secondary',
      hint: 'This connection is off and its tools are not proxied.',
    };
  }
  switch (server.connectionStatus) {
    case 'reachable':
      return {
        label: 'Connected',
        tone: 'success',
        hint: 'The last probe reached the upstream and it is ready to proxy tools.',
      };
    case 'unreachable':
      return {
        label: 'Connection failed',
        tone: 'danger',
        hint: 'The last connection probe could not reach the upstream.',
      };
    case 'unknown':
    default:
      return {
        label: 'Not tested',
        tone: 'warning',
        hint: 'Run a test to record whether the upstream is reachable.',
      };
  }
}

/**
 * The honest connection states the console distinguishes, mirroring the wire
 * `McpServerConnectionStatus`. There is deliberately no aggregate status:
 * connection reachability is shown alongside the independent auth status.
 */
export type McpConnectionStatus = 'disabled' | 'not_probed' | 'connection_failed' | 'connected';

export function mcpConnectionStatus(
  server: Pick<McpServerRecord, 'connectionStatus' | 'enabled'>,
): McpConnectionStatus {
  if (!server.enabled || server.connectionStatus === 'disabled') return 'disabled';
  switch (server.connectionStatus) {
    case 'reachable':
      return 'connected';
    case 'unreachable':
      return 'connection_failed';
    case 'unknown':
    default:
      return 'not_probed';
  }
}

export const MCP_CONNECTION_STATUS_ORDER: readonly McpConnectionStatus[] = [
  'connected',
  'not_probed',
  'connection_failed',
  'disabled',
];

/**
 * Upstream-authentication posture, an independent persisted axis on the server
 * record (`McpServerRecord.authStatus`) — NOT a projection of the credential
 * list. It is deliberately kept separate from connection reachability: whether
 * the upstream is reachable and whether there is a usable outbound identity are
 * orthogonal facts. The console renders them as two badges and never collapses
 * them into one aggregate status.
 *
 *  - `not_required` — anonymous discovery succeeded; the upstream is called
 *    anonymously. Callable; the console shows "no authentication required".
 *  - `missing`      — auth IS required (anonymous call got a 401) but no
 *    credential row is configured yet. Not callable; directory stays manageable.
 *  - `active`       — the primary credential verified or an authenticated call
 *    succeeded; the outbound identity is trusted. Callable.
 *  - `invalid`      — a configured credential was rejected upstream (401). Not
 *    callable; directory stays manageable until a fresh one is tested/promoted.
 *  - `revoked`      — the last primary credential was revoked, leaving no
 *    identity. Not callable; directory stays manageable until a replacement is
 *    promoted.
 *
 * Pause/resume are an operational hold on a credential (`enabled`), NOT a value
 * of this axis. Only `not_required` and `active` are callable.
 */
export type { McpAuthStatus };

export function mcpAuthStatusBadge(status: McpAuthStatus): McpServerStatusBadge {
  switch (status) {
    case 'active':
      return {
        label: 'Authenticated',
        tone: 'success',
        hint: 'The active credential authenticates outbound calls to the upstream.',
      };
    case 'not_required':
      return {
        label: 'No auth required',
        tone: 'success',
        hint: 'This upstream is called anonymously. Attach a credential only if it requires auth.',
      };
    case 'invalid':
      return {
        label: 'Invalid credential',
        tone: 'danger',
        hint: 'The upstream rejected the active credential (401). Test and promote a fresh one.',
      };
    case 'revoked':
      return {
        label: 'Credential revoked',
        tone: 'warning',
        hint: 'The active credential was revoked. Promote a replacement to restore outbound calls.',
      };
    case 'missing':
    default:
      return {
        label: 'No active credential',
        tone: 'warning',
        hint: 'The upstream requires auth. Add, test, and promote a credential so outbound calls have an identity.',
      };
  }
}

/**
 * Whether outbound calls can authenticate right now. Delegates to the shared
 * domain helper: only `not_required` (anonymous) and `active` (trusted primary)
 * are callable. `missing`, `invalid`, and `revoked` still render and are fully
 * manageable — edit, sync, publish, add/test/pause/resume/promote credentials —
 * their tools simply cannot be invoked.
 */
export function mcpAuthIsCallable(status: McpAuthStatus): boolean {
  return mcpAuthStatusIsCallable(status);
}

/**
 * The auth gap shown beside the connection state in the project list. Positive
 * auth states are deliberately omitted: only a credential that blocks outbound
 * calls deserves a second badge. Connection reachability and auth posture stay
 * two independent axes; this helper never folds them into one aggregate.
 */
export function mcpAuthGapBadge(status: McpAuthStatus): McpServerStatusBadge | null {
  switch (status) {
    case 'missing':
      return {
        label: 'No credential',
        tone: 'warning',
        hint: 'The upstream requires auth. Add, test, and promote a credential before outbound calls can authenticate.',
      };
    case 'invalid':
      return {
        label: 'Credential rejected',
        tone: 'danger',
        hint: 'The upstream rejected the active credential (401). Test and promote a fresh one.',
      };
    case 'revoked':
      return {
        label: 'Credential revoked',
        tone: 'warning',
        hint: 'The active credential was revoked. Promote a replacement to restore outbound calls.',
      };
    case 'active':
    case 'not_required':
    default:
      return null;
  }
}

/** Notice shown under the tool catalog when the connection is reachable but not callable. */
export function mcpAuthNotCallableNotice(status: McpAuthStatus): string {
  switch (status) {
    case 'invalid':
      return 'The active credential was rejected by the upstream (401). Tools stay manageable here, but outbound calls are blocked until you test and promote a fresh credential.';
    case 'revoked':
      return 'The active credential was revoked. Tools stay manageable here, but outbound calls are blocked until you promote a replacement.';
    case 'missing':
      return 'The upstream requires auth but no credential is configured. Tools stay manageable here, but outbound calls are blocked until you add, test, and promote one.';
    case 'not_required':
    case 'active':
    default:
      return '';
  }
}

/** Render a credential's Primary/Backup role; the console never shows a raw priority. */
export function mcpCredentialRoleLabel(role: 'primary' | 'backup'): string {
  return role === 'primary' ? 'Primary' : 'Backup';
}

export interface PublishStateBadge {
  label: string;
  tone: BadgeTone;
}

export const MCP_PUBLISH_STATE_ORDER: readonly McpPublishState[] = [
  'draft',
  'published',
  'deprecated',
  'archived',
];

export function mcpPublishStateBadge(state: McpPublishState): PublishStateBadge {
  switch (state) {
    case 'published':
      return { label: 'Published', tone: 'success' };
    case 'deprecated':
      return { label: 'Deprecated', tone: 'warning' };
    case 'archived':
      return { label: 'Archived', tone: 'secondary' };
    case 'draft':
    default:
      return { label: 'Draft', tone: 'info' };
  }
}

export function mcpSourceKindLabel(server: Pick<McpServerRecord, 'sourceKind'>): string {
  return server.sourceKind === 'openapi' ? 'OpenAPI' : 'MCP';
}

/** Short human summary of the upstream HTTP endpoint. */
export function mcpServerEndpointSummary(server: Pick<McpServerRecord, 'baseUrl'>): string {
  return server.baseUrl?.trim() || 'No endpoint configured';
}

export function mcpPrincipalDescription(principal: McpPrincipal): string {
  switch (principal.kind) {
    case 'user':
      return `User: ${principal.ref}`;
    case 'api_key':
      return `API key: ${principal.ref}`;
    default:
      return principal.ref;
  }
}

export function mcpEffectBadge(effect: McpEffect): { label: string; tone: BadgeTone } {
  return effect === 'deny'
    ? { label: 'Deny', tone: 'danger' }
    : { label: 'Allow', tone: 'success' };
}

export function mcpServerDisplayName(server: Pick<McpServerRecord, 'displayName'>): string {
  return server.displayName.trim() || 'Untitled server';
}

export interface McpToolCatalogSummary {
  total: number;
  published: number;
  draft: number;
  deprecated: number;
  archived: number;
}

export function mcpEnabledCredentialCount(
  credentials: ReadonlyArray<Pick<McpServerCredentialRecord, 'enabled'>>,
): number {
  return credentials.reduce((count, credential) => count + Number(credential.enabled), 0);
}

export function mcpToolCatalogSummary(
  tools: ReadonlyArray<Pick<McpToolRecord, 'publishState'>>,
): McpToolCatalogSummary {
  return tools.reduce<McpToolCatalogSummary>(
    (summary, tool) => {
      summary[tool.publishState] += 1;
      return summary;
    },
    { total: tools.length, published: 0, draft: 0, deprecated: 0, archived: 0 },
  );
}

/** Map a semantic badge tone to the concrete shadcn `Badge` variant. */
export function mcpBadgeVariant(tone: BadgeTone): BadgeVariant {
  switch (tone) {
    case 'danger':
      return 'destructive';
    case 'success':
    case 'warning':
    case 'info':
    case 'secondary':
    default:
      return tone;
  }
}

/** Fill class for the small status dot used by flat MCP rows. */
export function mcpToneDotClass(tone: BadgeTone): string {
  switch (tone) {
    case 'success':
      return 'bg-success';
    case 'warning':
      return 'bg-warning';
    case 'danger':
      return 'bg-destructive';
    case 'info':
      return 'bg-info';
    default:
      return 'bg-muted-foreground/40';
  }
}

// --- MCP catalog -------------------------------------------------------------

export { BUILT_IN_MCP_IDS };
export type { BuiltInMcpId };

export interface BuiltInMcpDefinition {
  id: BuiltInMcpId;
  label: string;
  description: string;
  iconHref: string;
  toolNames: readonly string[];
}

export const BUILT_IN_MCPS: readonly BuiltInMcpDefinition[] = [
  {
    id: 'duckduckgo',
    label: 'DuckDuckGo MCP',
    description: 'Public web search powered by DuckDuckGo.',
    iconHref: '/icons/duckduckgo.svg',
    toolNames: builtInMcpToolNames('duckduckgo')!,
  },
];

export function mcpBuiltInDefinition(id: string): BuiltInMcpDefinition | undefined {
  return BUILT_IN_MCPS.find((mcp) => mcp.id === id);
}

export function mcpBuiltInOwnsTool(
  mcp: Pick<BuiltInMcpDefinition, 'toolNames'>,
  tool: Pick<McpCatalogToolView, 'origin' | 'normalizedToolName'>,
): boolean {
  return tool.origin === 'hosted' && mcp.toolNames.includes(tool.normalizedToolName);
}

/** Search over the catalog row's name, title, and description. */
export function mcpToolMatchesQuery(
  tool: Pick<McpCatalogToolView, 'normalizedToolName' | 'title' | 'description'>,
  query: string,
): boolean {
  const term = query.trim().toLowerCase();
  if (!term) return true;
  return [tool.normalizedToolName, tool.title, tool.description]
    .map((value) => value.toLowerCase())
    .some((value) => value.includes(term));
}

// --- Tool detail (name, HTTP binding, input parameters) ----------------------

/** One callable parameter of a tool, projected from its JSON input schema. */
export interface McpToolParameterView {
  name: string;
  /** Human-readable type label, e.g. `string`, `integer`, `string[]`. */
  type: string;
  required: boolean;
  description: string;
  /** Allowed enum values rendered as compact JSON strings; empty when open. */
  enumValues: string[];
  /** Default value rendered as compact JSON; null when there is no default. */
  defaultValue: string | null;
}

/** Everything the Tools card renders for one tool row. */
export interface McpToolDetailsView {
  id: string;
  /** The wire name agents call, e.g. `list_findings`. */
  name: string;
  title: string;
  description: string;
  /** Generic HTTP binding for OpenAPI-federated tools; null for MCP-native. */
  httpMethod: string | null;
  httpPath: string | null;
  parameters: McpToolParameterView[];
}

/** Structural fields the detail projection needs; both catalog views satisfy it. */
export type McpToolDetailsInput = {
  id: string;
  normalizedToolName: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  httpMethod?: string | null;
  httpPath?: string | null;
};

/**
 * Project a tool record onto the detail the Tools card shows: the wire name,
 * the OpenAPI HTTP binding when present, and one row per declared input
 * parameter (type, required/optional, enum, default). Parsing is defensive:
 * a malformed upstream schema renders as zero parameters rather than throwing.
 */
export function mcpToolDetailsView(tool: McpToolDetailsInput): McpToolDetailsView {
  return {
    id: tool.id,
    name: tool.normalizedToolName,
    title: tool.title.trim() || tool.normalizedToolName,
    description: tool.description ?? '',
    httpMethod: tool.httpMethod ?? null,
    httpPath: tool.httpPath ?? null,
    parameters: mcpToolParameterViews(tool.inputSchema),
  };
}

export function mcpToolParameterViews(
  inputSchema: Record<string, unknown>,
): McpToolParameterView[] {
  const schema = asJsonObject(inputSchema);
  const properties = schema ? asJsonObject(schema.properties) : null;
  if (!properties) return [];
  const required = new Set(
    (asJsonArray(schema?.required) ?? []).filter(
      (value): value is string => typeof value === 'string',
    ),
  );
  return Object.entries(properties).map(([name, rawProperty]) => {
    const property = asJsonObject(rawProperty) ?? {};
    const enumValues = (asJsonArray(property.enum) ?? []).map((value) => formatJsonScalar(value));
    return {
      name,
      type: jsonSchemaTypeLabel(property),
      required: required.has(name),
      description: typeof property.description === 'string' ? property.description : '',
      enumValues,
      defaultValue:
        'default' in property && property.default !== undefined
          ? formatJsonScalar(property.default)
          : null,
    };
  });
}

/**
 * Compact JSON-Schema type label for a parameter. Arrays carry their item type
 * (`string[]`), a type union is joined with `|`, and schemas without a type
 * fall back to `value`.
 */
function jsonSchemaTypeLabel(schema: Record<string, unknown>): string {
  const type = schema.type;
  if (Array.isArray(type)) {
    return (
      type
        .filter((member) => member !== 'null')
        .map((member) => (typeof member === 'string' ? member : 'value'))
        .join(' | ') || 'value'
    );
  }
  if (type === 'array') {
    const items = asJsonObject(schema.items);
    return `${items ? jsonSchemaTypeLabel(items) : 'value'}[]`;
  }
  if (typeof type === 'string' && type.length > 0) return type;
  if (asJsonArray(schema.enum)) return 'enum';
  return 'value';
}

function asJsonObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asJsonArray(value: unknown): unknown[] | null {
  return Array.isArray(value) ? value : null;
}

function formatJsonScalar(value: unknown): string {
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

// --- Access rules tab --------------------------------------------------------

/**
 * User-facing action labels. The wire enum (`read`/`invoke`) is owned by
 * `@provon/mcp/policies`; these are the console's plain-English wording.
 *
 * There is deliberately no `manage` action: mutating the catalog and policies is
 * a management-surface capability (`mcp:manage`), not a principal-grantable tool
 * action, so it is never offered in the access-rule editor.
 */
export function mcpActionLabel(action: McpAction): string {
  switch (action) {
    case 'read':
      return 'Discover tools';
    case 'invoke':
      return 'Call tools';
    default:
      return action;
  }
}

export const MCP_ACTION_ORDER: readonly McpAction[] = ['read', 'invoke'];

/**
 * The three scope modes the New policy dialog offers. They map directly onto the
 * existing nullable `serverIds` / `toolNames` semantics — no new policy fields:
 *   - all tools        → serverIds null, toolNames null
 *   - selected connections → serverIds set, toolNames null
 *   - selected tools       → toolNames set
 */
export type McpPolicyScopeMode = 'all_tools' | 'selected_connections' | 'selected_tools';

export interface McpPolicyScopeSelection {
  mode: McpPolicyScopeMode;
  serverIds: string[];
  toolNames: string[];
}

/** Collapse the dialog selection into the wire `{ serverIds, toolNames }` shape. */
export function mcpPolicyScopeToWire(
  selection: McpPolicyScopeSelection,
): Pick<McpAccessPolicy, 'serverIds' | 'toolNames'> {
  switch (selection.mode) {
    case 'selected_connections':
      return { serverIds: selection.serverIds, toolNames: null };
    case 'selected_tools':
      return { serverIds: null, toolNames: selection.toolNames };
    case 'all_tools':
    default:
      return { serverIds: null, toolNames: null };
  }
}

/** Compact one-line scope summary for a policy row. */
export function mcpPolicyScopeLabel(
  policy: Pick<McpAccessPolicy, 'serverIds' | 'toolNames'>,
): string {
  if (policy.toolNames !== null) {
    const count = policy.toolNames.length;
    return `${count} selected tool${count === 1 ? '' : 's'}`;
  }
  if (policy.serverIds !== null) {
    const count = policy.serverIds.length;
    return `${count} selected connection${count === 1 ? '' : 's'}`;
  }
  return 'All tools';
}

/** Typed, presentational result of classifying an MCP management error. */
export interface McpFriendlyOperationError {
  title: string;
  description: string | undefined;
}

export function mcpFriendlyOperationError(error: unknown): McpFriendlyOperationError {
  // A 401 means the upstream rejected the outbound credential as missing or
  // invalid (the secret is wrong or expired). The console labels it as a bad
  // credential — the fix is to test and promote a fresh secret, not a policy
  // grant.
  if (error instanceof ApiError && error.status === 401) {
    return {
      title: 'Invalid credential',
      description:
        error.code === 'UNAUTHORIZED' || error.code === 'unauthorized'
          ? 'The upstream rejected the outbound credential (401). Test a fresh credential and promote it as primary.'
          : (error.serverMessage ??
            'The upstream rejected the outbound credential (401). Test a fresh credential and promote it as primary.'),
    };
  }
  // A 403 on a management / call operation is an authorization decision, never a
  // bad credential. The console labels it `permission_denied` rather than folding
  // it into "invalid connection" — the fix is a policy / capability grant, not a
  // rotated secret.
  if (error instanceof ApiError && error.status === 403) {
    return {
      title: 'Permission denied',
      description:
        error.code === 'PERMISSION_DENIED' || error.code === 'permission_denied'
          ? 'You are not allowed to perform this action on this MCP. Ask a project owner for the required access.'
          : (error.serverMessage ?? 'You are not allowed to perform this action on this MCP.'),
    };
  }
  if (error instanceof ApiError && error.status === 501) {
    return {
      title: 'This operation is not available on this deployment',
      description: error.serverMessage ?? undefined,
    };
  }
  return {
    title: error instanceof Error ? error.message : 'The operation failed.',
    description: undefined,
  };
}

/**
 * Plain-English label for a discovery / credential-test classification. The wire
 * value (`network_error` | `unauthorized` | `forbidden` | `unsupported`) is
 * shown to operators verbatim nowhere: 401 maps to "invalid credential" and 403
 * maps to "permission denied" so the fix (rotate the secret vs. grant a policy)
 * is immediately obvious.
 */
export function mcpDiscoveryClassificationLabel(classification: string): string {
  switch (classification) {
    case 'unauthorized':
      return 'Invalid credential (401)';
    case 'forbidden':
      return 'Permission denied (403)';
    case 'network_error':
      return 'Upstream unreachable';
    case 'unsupported':
      return 'No safe probe path';
    case 'ok':
      return 'Reachable';
    default:
      return classification;
  }
}
