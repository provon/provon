import { describe, expect, it } from 'vitest';
import { ApiError } from '$lib/api/errors';
import {
  BUILT_IN_MCPS,
  mcpActionLabel,
  mcpAuthGapBadge,
  mcpAuthIsCallable,
  mcpAuthNotCallableNotice,
  mcpAuthStatusBadge,
  mcpBuiltInDefinition,
  mcpBuiltInOwnsTool,
  mcpConnectionStatus,
  mcpCredentialRoleLabel,
  mcpDiscoveryClassificationLabel,
  mcpEffectBadge,
  mcpEnabledCredentialCount,
  mcpFriendlyOperationError,
  mcpPolicyScopeLabel,
  mcpPolicyScopeToWire,
  mcpPrincipalDescription,
  mcpPublishStateBadge,
  mcpServerDisplayName,
  mcpServerEndpointSummary,
  mcpServerStatusBadge,
  mcpSourceKindLabel,
  mcpToolDetailsView,
  mcpToolMatchesQuery,
  mcpToolParameterViews,
  mcpToolCatalogSummary,
} from './mcp-view-model';

describe('mcp view-model', () => {
  it('exposes only the DuckDuckGo built-in MCP', () => {
    expect(BUILT_IN_MCPS.map((mcp) => mcp.id)).toEqual(['duckduckgo']);
    expect(mcpBuiltInDefinition('provon')).toBeUndefined();
    expect(mcpBuiltInDefinition('duckduckgo')?.iconHref).toBe('/icons/duckduckgo.svg');
    expect(mcpBuiltInDefinition('unknown')).toBeUndefined();
    expect(
      mcpBuiltInOwnsTool(BUILT_IN_MCPS[0]!, {
        origin: 'hosted',
        normalizedToolName: 'web_search',
      }),
    ).toBe(true);
    expect(
      mcpBuiltInOwnsTool(BUILT_IN_MCPS[0]!, {
        origin: 'hosted',
        normalizedToolName: 'search_traces',
      }),
    ).toBe(false);
  });

  it('maps connection statuses to badges', () => {
    expect(mcpServerStatusBadge({ enabled: false, connectionStatus: 'reachable' }).tone).toBe(
      'secondary',
    );
    expect(mcpServerStatusBadge({ enabled: true, connectionStatus: 'reachable' }).label).toBe(
      'Connected',
    );
    expect(mcpServerStatusBadge({ enabled: true, connectionStatus: 'unreachable' }).tone).toBe(
      'danger',
    );
    expect(mcpServerStatusBadge({ enabled: true, connectionStatus: 'unknown' }).label).toBe(
      'Not tested',
    );
  });

  it('surfaces auth gaps only when they block outbound calls', () => {
    expect(mcpAuthGapBadge('active')).toBeNull();
    expect(mcpAuthGapBadge('not_required')).toBeNull();
    expect(mcpAuthGapBadge('missing')?.label).toBe('No credential');
    expect(mcpAuthGapBadge('invalid')?.tone).toBe('danger');
    expect(mcpAuthGapBadge('revoked')?.label).toBe('Credential revoked');
  });

  it('maps publish states', () => {
    expect(mcpPublishStateBadge('published').tone).toBe('success');
    expect(mcpPublishStateBadge('deprecated').tone).toBe('warning');
    expect(mcpPublishStateBadge('archived').label).toBe('Archived');
    expect(mcpPublishStateBadge('draft').tone).toBe('info');
  });

  it('labels sources', () => {
    expect(mcpSourceKindLabel({ sourceKind: 'openapi' })).toBe('OpenAPI');
    expect(mcpSourceKindLabel({ sourceKind: 'mcp' })).toBe('MCP');
  });

  it('summarizes the upstream endpoint', () => {
    expect(mcpServerEndpointSummary({ baseUrl: 'https://x/mcp' })).toBe('https://x/mcp');
    expect(mcpServerEndpointSummary({ baseUrl: null })).toBe('No endpoint configured');
  });

  it('describes principals and effects', () => {
    expect(mcpPrincipalDescription({ kind: 'user', ref: 'u_1' })).toBe('User: u_1');
    expect(mcpPrincipalDescription({ kind: 'api_key', ref: 'key_1' })).toBe('API key: key_1');
    expect(mcpEffectBadge('deny').tone).toBe('danger');
    expect(mcpEffectBadge('allow').label).toBe('Allow');
  });

  it('labels policy scope for the access rules rows', () => {
    expect(mcpPolicyScopeLabel({ serverIds: null, toolNames: null })).toBe('All tools');
    expect(mcpPolicyScopeLabel({ serverIds: ['a', 'b'], toolNames: null })).toBe(
      '2 selected connections',
    );
    expect(mcpPolicyScopeLabel({ serverIds: null, toolNames: ['one'] })).toBe('1 selected tool');
  });

  it('maps the scope-mode radio onto the nullable serverIds/toolNames wire shape', () => {
    expect(mcpPolicyScopeToWire({ mode: 'all_tools', serverIds: ['x'], toolNames: ['y'] })).toEqual(
      {
        serverIds: null,
        toolNames: null,
      },
    );
    expect(
      mcpPolicyScopeToWire({ mode: 'selected_connections', serverIds: ['a'], toolNames: ['y'] }),
    ).toEqual({ serverIds: ['a'], toolNames: null });
    expect(
      mcpPolicyScopeToWire({ mode: 'selected_tools', serverIds: ['a'], toolNames: ['one'] }),
    ).toEqual({ serverIds: null, toolNames: ['one'] });
  });

  it('renders plain-English action labels with no manage action', () => {
    expect(mcpActionLabel('read')).toBe('Discover tools');
    expect(mcpActionLabel('invoke')).toBe('Call tools');
    expect(mcpCredentialRoleLabel('primary')).toBe('Primary');
    expect(mcpCredentialRoleLabel('backup')).toBe('Backup');
  });

  it('falls back the display name', () => {
    expect(mcpServerDisplayName({ displayName: '  ' })).toBe('Untitled server');
    expect(mcpServerDisplayName({ displayName: 'Upstream' })).toBe('Upstream');
  });

  it('counts enabled credentials without mutating readonly input', () => {
    const credentials = [{ enabled: true }, { enabled: false }, { enabled: true }] as const;

    expect(mcpEnabledCredentialCount(credentials)).toBe(2);
    expect(mcpEnabledCredentialCount([])).toBe(0);
  });

  it('summarizes tool publish states', () => {
    expect(
      mcpToolCatalogSummary([
        { publishState: 'published' },
        { publishState: 'published' },
        { publishState: 'draft' },
        { publishState: 'deprecated' },
      ]),
    ).toEqual({ total: 4, published: 2, draft: 1, deprecated: 1, archived: 0 });
  });

  it('maps a generic 501 on a reachable transport to the deployment message', () => {
    const blocked = new ApiError('nope', {
      status: 501,
      code: 'MCP_MANAGEMENT_UNAVAILABLE',
      serverMessage: 'MCP management is not configured for this runtime.',
    });
    const message = mcpFriendlyOperationError(blocked);
    expect(message.title).toMatch(/not available on this deployment/i);
    expect(message.description).toBe('MCP management is not configured for this runtime.');
  });

  it('passes through ordinary errors unchanged', () => {
    const message = mcpFriendlyOperationError(new Error('boom'));
    expect(message.title).toBe('boom');
    expect(message.description).toBeUndefined();
  });

  it('maps servers to the four honest connection states', () => {
    expect(mcpConnectionStatus({ enabled: false, connectionStatus: 'reachable' })).toBe('disabled');
    expect(mcpConnectionStatus({ enabled: true, connectionStatus: 'reachable' })).toBe('connected');
    expect(mcpConnectionStatus({ enabled: true, connectionStatus: 'unreachable' })).toBe(
      'connection_failed',
    );
    expect(mcpConnectionStatus({ enabled: true, connectionStatus: 'unknown' })).toBe('not_probed');
  });

  it('relabels the status badges to the four connection states', () => {
    expect(mcpServerStatusBadge({ enabled: false, connectionStatus: 'reachable' }).label).toBe(
      'Disabled',
    );
    expect(mcpServerStatusBadge({ enabled: true, connectionStatus: 'reachable' }).label).toBe(
      'Connected',
    );
    expect(mcpServerStatusBadge({ enabled: true, connectionStatus: 'unreachable' }).label).toBe(
      'Connection failed',
    );
    expect(mcpServerStatusBadge({ enabled: true, connectionStatus: 'unknown' }).label).toBe(
      'Not tested',
    );
  });

  it('uses the persisted auth posture axis from the server record, independent of connection', () => {
    // not_required and active are callable; missing/invalid/revoked are not.
    expect(mcpAuthIsCallable('not_required')).toBe(true);
    expect(mcpAuthIsCallable('active')).toBe(true);
    expect(mcpAuthIsCallable('missing')).toBe(false);
    expect(mcpAuthIsCallable('invalid')).toBe(false);
    expect(mcpAuthIsCallable('revoked')).toBe(false);

    expect(mcpAuthStatusBadge('active').tone).toBe('success');
    expect(mcpAuthStatusBadge('not_required').tone).toBe('success');
    expect(mcpAuthStatusBadge('invalid').tone).toBe('danger');
    expect(mcpAuthStatusBadge('missing').tone).toBe('warning');
    expect(mcpAuthStatusBadge('revoked').tone).toBe('warning');

    expect(mcpAuthNotCallableNotice('missing')).toMatch(/auth/i);
    expect(mcpAuthNotCallableNotice('invalid')).toMatch(/401/i);
    expect(mcpAuthNotCallableNotice('revoked')).toMatch(/revoked/i);
    expect(mcpAuthNotCallableNotice('active')).toBe('');
    expect(mcpAuthNotCallableNotice('not_required')).toBe('');
  });

  it('labels discovery classifications as 401 vs 403', () => {
    expect(mcpDiscoveryClassificationLabel('unauthorized')).toMatch(/401/);
    expect(mcpDiscoveryClassificationLabel('forbidden')).toMatch(/403/);
    expect(mcpDiscoveryClassificationLabel('network_error')).toMatch(/unreachable/i);
  });

  it('labels a 403 as permission_denied rather than an invalid credential', () => {
    const denied = new ApiError('forbidden', {
      status: 403,
      code: 'PERMISSION_DENIED',
      serverMessage: 'nope',
    });
    const message = mcpFriendlyOperationError(denied);
    expect(message.title).toMatch(/permission denied/i);
    expect(message.description).toMatch(/project owner/i);
  });

  it('matches tools against a case-insensitive query over name, title, and description', () => {
    const tool = {
      normalizedToolName: 'get_pet',
      title: 'Get a pet',
      description: 'Fetches a pet by id',
    };
    expect(mcpToolMatchesQuery(tool, '  ')).toBe(true);
    expect(mcpToolMatchesQuery(tool, 'PET')).toBe(true);
    expect(mcpToolMatchesQuery(tool, 'fetches')).toBe(true);
    expect(mcpToolMatchesQuery(tool, 'owner')).toBe(false);
  });

  it('projects the wire name, title fallback, and HTTP binding', () => {
    const view = mcpToolDetailsView({
      id: 'row_1',
      normalizedToolName: 'get_pet',
      title: '  ',
      description: 'Fetches a pet.',
      inputSchema: { type: 'object', properties: {} },
      httpMethod: 'get',
      httpPath: '/pets/{id}',
    });
    expect(view.name).toBe('get_pet');
    expect(view.title).toBe('get_pet');
    expect(view.httpMethod).toBe('get');
    expect(view.httpPath).toBe('/pets/{id}');
    expect(view.parameters).toEqual([]);

    const native = mcpToolDetailsView({
      id: 'row_2',
      normalizedToolName: 'list_pets',
      title: 'List pets',
      description: '',
      inputSchema: { type: 'object' },
    });
    expect(native.httpMethod).toBeNull();
    expect(native.httpPath).toBeNull();
    expect(native.parameters).toEqual([]);
  });

  it('projects required flags, scalar types, enums, and defaults in declaration order', () => {
    const parameters = mcpToolParameterViews({
      type: 'object',
      properties: {
        query: { type: 'string', maxLength: 500 },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
        review_status: {
          type: 'string',
          enum: ['unreviewed', 'confirmed', 'dismissed'],
          description: 'Filter by review state.',
        },
      },
      required: ['query'],
    });
    expect(parameters.map((parameter) => parameter.name)).toEqual([
      'query',
      'limit',
      'review_status',
    ]);
    expect(parameters[0]).toMatchObject({ name: 'query', type: 'string', required: true });
    expect(parameters[1]).toMatchObject({
      name: 'limit',
      type: 'integer',
      required: false,
      defaultValue: '20',
    });
    expect(parameters[2]).toMatchObject({
      name: 'review_status',
      type: 'string',
      required: false,
      description: 'Filter by review state.',
    });
    expect(parameters[2]!.enumValues).toEqual(['unreviewed', 'confirmed', 'dismissed']);
  });

  it('labels array item types, nested enums, and object/union types', () => {
    const parameters = mcpToolParameterViews({
      type: 'object',
      properties: {
        severities: {
          type: 'array',
          items: { type: 'string', enum: ['high', 'low'] },
          uniqueItems: true,
        },
        ids: { type: 'array', items: { type: 'integer' } },
        body: { type: 'object' },
        maybe: { type: ['string', 'null'] },
        anything: {},
      },
    });
    expect(parameters.map((parameter) => parameter.type)).toEqual([
      'string[]',
      'integer[]',
      'object',
      'string',
      'value',
    ]);
  });

  it('formats non-string enum and default values as compact JSON', () => {
    const [enabled, retries] = mcpToolParameterViews({
      type: 'object',
      properties: {
        enabled: { type: 'boolean', enum: [true, false] },
        retries: { type: 'integer', default: 3 },
      },
    });
    expect(enabled!.enumValues).toEqual(['true', 'false']);
    expect(retries!.defaultValue).toBe('3');
  });

  it('tolerates malformed upstream schemas', () => {
    expect(mcpToolParameterViews({ properties: null } as never)).toEqual([]);
    expect(mcpToolParameterViews({ properties: { oops: null } } as never)).toEqual([
      {
        name: 'oops',
        type: 'value',
        required: false,
        description: '',
        enumValues: [],
        defaultValue: null,
      },
    ]);
    expect(mcpToolParameterViews('not-an-object' as never)).toEqual([]);
    expect(mcpToolParameterViews({ required: 'query' } as never)).toEqual([]);
  });
});
