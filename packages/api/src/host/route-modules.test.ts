import { describe, expect, it } from 'vitest';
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
});
