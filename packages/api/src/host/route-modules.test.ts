import { describe, expect, it, vi } from 'vitest';
import { createApiHostRouteModules } from './route-modules.js';
import type { ApiHostResources } from './resources.js';
import type { CreateApiHostAssemblyOptions } from './options.js';

function resources(overrides: Partial<ApiHostResources> = {}): ApiHostResources {
  return {
    gatewayManagement: {},
    observability: { dashboardQueryService: undefined },
    analysisStores: {},
    ...overrides,
  } as unknown as ApiHostResources;
}

function options(
  overrides: Partial<CreateApiHostAssemblyOptions> = {},
): CreateApiHostAssemblyOptions {
  return { ...overrides } as CreateApiHostAssemblyOptions;
}

describe('MCP route exposure gate', () => {
  it('mounts management/proxy modules by default when dependencies exist', () => {
    const modules = createApiHostRouteModules(
      options({ mcpToolGateway: {} as never }),
      resources({ mcpManagementService: {} as never }),
    );
    expect(modules.mcpManagement).toBeDefined();
    expect(modules.mcpProxy).toBeDefined();
  });

  it('omits the management API when includeMcpManagement is false', () => {
    const modules = createApiHostRouteModules(
      options({ includeMcpManagement: false }),
      resources({ mcpManagementService: {} as never }),
    );
    expect(modules.mcpManagement).toBeUndefined();
  });

  it('omits the proxy ingress when includeMcpProxy is false', () => {
    const modules = createApiHostRouteModules(
      options({ includeMcpProxy: false, mcpToolGateway: {} as never }),
      resources(),
    );
    expect(modules.mcpProxy).toBeUndefined();
  });

  it('injects the trace-backed eval history reader when evidence is available', () => {
    const conversationEvidenceQueryService = {
      conversationActivity: vi.fn(),
      conversationTrajectoryEvidence: vi.fn(),
    };
    const modules = createApiHostRouteModules(
      options(),
      resources({
        gatewayManagement: {
          gatewayToolCheckPolicySource: { get: vi.fn() },
        } as never,
        observability: { conversationEvidenceQueryService } as never,
      }),
    );
    expect(modules.guard?.toolCallPre?.historyReader).toBeDefined();
  });

  it('keeps guard delta-only when no conversation evidence service exists', () => {
    const modules = createApiHostRouteModules(
      options(),
      resources({
        gatewayManagement: {
          gatewayToolCheckPolicySource: { get: vi.fn() },
        } as never,
        observability: {},
      }),
    );
    expect(modules.guard?.toolCallPre?.historyReader).toBeUndefined();
  });
});
