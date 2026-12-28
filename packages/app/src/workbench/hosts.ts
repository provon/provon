export const workbenchHosts = {
  node: {
    productModules: [
      'workbench-shell',
      'authentication',
      'onboarding',
      'findings',
      'memory',
      'observability',
      'dashboard',
      'providers',
      'routing',
      'rules',
      'api-keys',
      'mcp',
      'settings',
      'playground',
      'tasks',
    ],
    capabilities: {
      authentication: true,
      accountSettings: true,
      organizationSettings: true,
      // MCP is temporarily hidden from the product surfaces while the
      // capability is not ready for exposure. The module and routes remain.
      mcp: false,
    },
    slots: workbenchSlots({
      gatewayProvider: 'providers',
    }),
  },
  desktop: {
    // Shell-only static SPA bundled into the Electron app; never projected by node/worker.
    productModules: ['desktop-shell'],
    capabilities: {
      authentication: false,
      accountSettings: false,
      organizationSettings: false,
      mcp: false,
    },
    slots: workbenchSlots({
      gatewayProvider: 'providers',
    }),
  },
  worker: {
    productModules: [
      'workbench-shell',
      'authentication',
      'onboarding',
      'findings',
      'memory',
      'observability',
      'dashboard',
      'providers',
      'routing',
      'rules',
      'api-keys',
      'mcp',
      'settings',
      'playground',
      'tasks',
    ],
    capabilities: {
      authentication: true,
      accountSettings: true,
      organizationSettings: true,
      // MCP is temporarily hidden from the product surfaces while the
      // capability is not ready for exposure. The module and routes remain.
      mcp: false,
    },
    slots: workbenchSlots({
      gatewayProvider: 'providers',
    }),
  },
} as const;

export type WorkbenchHostName = keyof typeof workbenchHosts;
export type WorkbenchProductModuleName =
  (typeof workbenchHosts)[WorkbenchHostName]['productModules'][number];

export function workbenchHost(hostName: string) {
  return workbenchHosts[resolveWorkbenchHostName(hostName)];
}

export function resolveWorkbenchHostName(hostName: string): WorkbenchHostName {
  if (isWorkbenchHostName(hostName)) return hostName;
  const supportedHosts = Object.keys(workbenchHosts).join(', ');
  throw new Error(
    `Unsupported Workbench host: ${hostName || '(missing)'}. Expected one of: ${supportedHosts}.`,
  );
}

export function isWorkbenchHostName(hostName: string): hostName is WorkbenchHostName {
  return Object.hasOwn(workbenchHosts, hostName);
}

function workbenchSlots(modules: { gatewayProvider: 'providers' }) {
  return {
    gatewayProvider: `src/workbench/product-modules/${modules.gatewayProvider}/provider-behavior.ts`,
  };
}
