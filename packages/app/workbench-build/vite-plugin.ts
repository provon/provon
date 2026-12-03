import { resolve } from 'node:path';
import type { Plugin } from 'vite';
import type { WorkbenchHostDescriptor } from './materialize.ts';
import { materializeWorkbenchRoutes } from './materialize.ts';

export interface WorkbenchMaterializePluginOptions {
  hostName: string;
  /** Extra host registry; unknown keys fall back to the public manifest. */
  registry?: Record<string, WorkbenchHostDescriptor>;
  /** Per-module source roots used by the materializer. */
  moduleRoots?: Record<string, string>;
}

export function workbenchMaterializePlugin(options: WorkbenchMaterializePluginOptions): Plugin {
  return {
    name: 'provon:workbench-materialize',
    enforce: 'pre',
    // SvelteKit's own config hook runs with order=pre and captures its route
    // manifest there. Materialize first, not merely before normal plugins.
    config: {
      order: 'pre',
      handler(config, environment) {
        const hostRoot = config.root ? resolve(config.root) : resolve(process.cwd());
        materializeWorkbenchRoutes(options.hostName, {
          generatedRoutesRoot: resolve(hostRoot, '.generated/routes'),
          generatedTsconfigRoot: resolve(hostRoot, '.generated/tsconfig'),
          generatedWorkbenchRoot: resolve(hostRoot, '.generated/workbench'),
          svelteKitOutDir: resolve(hostRoot, '.svelte-kit'),
          registry: options.registry,
          moduleRoots: options.moduleRoots,
          includeDevelopmentRoutes: environment.command === 'serve',
        });
      },
    },
  };
}
