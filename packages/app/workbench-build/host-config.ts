import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Adapter, Config } from '@sveltejs/kit';
import { sveltekit } from '@sveltejs/kit/vite';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { isApiOwnedPathname } from '@provon/api/http/api-owned-path';
import type { UserConfig } from 'vite';
import { workbenchHost } from '../src/workbench/hosts.ts';
import type { WorkbenchHostDescriptor } from './materialize.ts';
import { workbenchMaterializePlugin } from './vite-plugin.ts';
import { resolveDashboardDefaultTimeRange } from '../src/workbench/product-modules/dashboard/components/dashboard-default-time-range.ts';
import { parseSignInNotice } from '../src/lib/auth/sign-in-notice.ts';
import { parseSignInPrefill } from '../src/lib/auth/sign-in-prefill.ts';

const hereDir = dirname(fileURLToPath(import.meta.url));
const appRoot = hereDir.endsWith(`${sep}dist${sep}workbench-build`)
  ? resolve(hereDir, '..', '..')
  : resolve(hereDir, '..');
const workspaceRoot = resolve(appRoot, '../..');
const appSourceRoot = join(appRoot, 'src');
const packageJson = JSON.parse(readFileSync(join(appRoot, 'package.json'), 'utf-8')) as {
  version: string;
};
// Deployed hosts serve a frozen, self-contained server bundle: the Worker has no
// node_modules at runtime, and the Node host ships only its built output. Every
// SSR dependency must therefore be bundled by Vite instead of being externalized
// for a runtime resolver that will not exist. The Node host keeps only native
// database modules external because they cannot be bundled.

export interface WorkbenchHostConfigOptions {
  adapter: Adapter;
  hooksServer?: string;
  hostRoot: string;
  hostName: string;
  /**
   * Build-time HTML injected immediately after `<head>` in the Host app template.
   * Release configuration supplies deployment-specific tags (such as the Google
   * tag); omitted values leave the template untouched for self-hosted and local
   * builds.
   */
  headHtml?: string;
  /** External host descriptor replaces the public `workbenchHosts` lookup. */
  hostDescriptor?: WorkbenchHostDescriptor;
  /** Absolute override for the `$workbench/gateway-provider` slot file. */
  gatewayProviderSlotPath?: string;
  /** Absolute override for the neutral `$workbench/account-menu-extension` slot. */
  accountMenuSlotPath?: string;
  /** Absolute override for the neutral `$workbench/navigation-extension` slot. */
  navigationSlotPath?: string;
  /** Absolute override for the neutral `$workbench/settings-extension` slot. */
  settingsExtensionSlotPath?: string;
}

export interface WorkbenchViteConfigOptions {
  apiOrigin?: string;
  browserApiOrigin?: string;
  /** Default dashboard query window; validated before it is embedded in the build. */
  dashboardDefaultTimeRange?: string;
  /** JSON public sign-in text. Never pass private credentials or server secrets. */
  signInNotice?: string;
  /**
   * JSON public sign-in defaults ({ email, password }) rendered into the sign-in
   * form. Only a public guided-tour account; the values ship in the browser bundle.
   */
  signInPrefill?: string;
  hostRoot: string;
  proxyApiRequests?: boolean;
  hostName: string;
  /** Extra host registry consumed by the route materializer. */
  registry?: Record<string, WorkbenchHostDescriptor>;
  /** Per-module source roots consumed by the route materializer. */
  moduleRoots?: Record<string, string>;
}

export function createWorkbenchHostConfig(options: WorkbenchHostConfigOptions): Config {
  const hostRoot = resolve(options.hostRoot);
  const hooksServer = resolve(options.hooksServer ?? join(hostRoot, 'hooks.server.ts'));
  const host = options.hostDescriptor ?? workbenchHost(options.hostName);

  return {
    preprocess: vitePreprocess(),
    kit: {
      adapter: options.adapter,
      outDir: join(hostRoot, '.svelte-kit'),
      files: {
        assets: join(appRoot, 'static'),
        appTemplate: resolveAppTemplate(appSourceRoot, hostRoot, options.headHtml),
        hooks: existsSync(hooksServer) ? { server: hooksServer } : {},
        lib: join(appSourceRoot, 'lib'),
        routes: join(hostRoot, '.generated/routes', options.hostName),
      },
      alias: {
        '$workbench/host': join(hostRoot, '.generated/workbench', options.hostName, 'host.ts'),
        '$workbench/gateway-provider':
          options.gatewayProviderSlotPath ??
          workbenchSlotPath(host.slots?.gatewayProvider ?? 'providers'),
        '$workbench/account-menu-extension':
          options.accountMenuSlotPath ??
          join(
            appSourceRoot,
            'workbench/product-modules/workbench-shell/extensions/account-menu-extension.ts',
          ),
        '$workbench/navigation-extension':
          options.navigationSlotPath ??
          join(
            appSourceRoot,
            'workbench/product-modules/workbench-shell/extensions/navigation-extension.ts',
          ),
        '$workbench/settings-extension':
          options.settingsExtensionSlotPath ??
          join(
            appSourceRoot,
            'workbench/product-modules/settings/extensions/settings-extension.ts',
          ),
        ...loadWorkbenchSourceAliases(),
      },
    },
  };
}

export function createWorkbenchViteConfig(options: WorkbenchViteConfigOptions): UserConfig {
  const hostRoot = resolve(options.hostRoot);

  return {
    root: hostRoot,
    plugins: [
      workbenchMaterializePlugin({
        hostName: options.hostName,
        registry: options.registry,
        moduleRoots: options.moduleRoots,
      }),
      sveltekit(),
    ],
    cacheDir: join(hostRoot, '.vite'),
    // Hosts and sibling source modules must share browser singleton stores.
    // Otherwise toast producers and the shell's Toaster can resolve distinct packages.
    resolve: { dedupe: ['svelte-sonner', 'mode-watcher'] },
    css: {
      postcss: appRoot,
    },
    define: {
      __APP_VERSION__: JSON.stringify(packageJson.version),
      __PROVON_API_ORIGIN__: JSON.stringify(options.browserApiOrigin ?? ''),
      __PROVON_DASHBOARD_DEFAULT_TIME_RANGE__: JSON.stringify(
        resolveDashboardDefaultTimeRange(options.dashboardDefaultTimeRange),
      ),
      __PROVON_SIGN_IN_NOTICE__: JSON.stringify(parseSignInNotice(options.signInNotice)),
      __PROVON_SIGN_IN_PREFILL__: JSON.stringify(parseSignInPrefill(options.signInPrefill)),
    },
    server: {
      fs: {
        allow: [workspaceRoot, options.hostRoot].filter((entry) => existsSync(entry)),
      },
      ...(options.proxyApiRequests && options.apiOrigin
        ? {
            proxy: {
              '/': {
                target: options.apiOrigin,
                bypass(request) {
                  const requestUrl = request.url ?? '/';
                  const pathname = new URL(requestUrl, 'http://workbench.local').pathname;
                  return isApiOwnedPathname(pathname) ? undefined : requestUrl;
                },
              },
            },
          }
        : {}),
    },
    ...(options.hostName === 'worker'
      ? {
          ssr: {
            noExternal: true,
          },
        }
      : {
          ssr: {
            noExternal: true,
            external: [
              '@libsql/client',
              '@libsql/core',
              '@libsql/hrana-client',
              'libsql',
              '@neon-rs/load',
              'detect-libc',
            ],
          },
        }),
  };
}

/** Resolves the Host app template, rendering configured head HTML after `<head>`. */
function resolveAppTemplate(appSourceRoot: string, hostRoot: string, headHtml?: string): string {
  const source = join(appSourceRoot, 'app.html');
  if (!headHtml?.trim()) return source;
  const template = readFileSync(source, 'utf-8');
  const rendered = template.replace('<head>', `<head>\n\t\t${headHtml}`);
  if (rendered === template) throw new Error('Workbench app template has no <head> element');
  const output = join(hostRoot, '.generated', 'app.html');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, rendered);
  return output;
}

function workbenchSlotPath(slotPath: string): string {
  return resolve(appRoot, slotPath);
}

function loadWorkbenchSourceAliases(): Record<string, string> {
  const tsconfigPath = resolve(workspaceRoot, 'tsconfig.base.json');
  if (!existsSync(tsconfigPath)) return {};

  const tsconfig = JSON.parse(readFileSync(tsconfigPath, 'utf-8')) as {
    compilerOptions?: { paths?: Record<string, string[]> };
  };

  return Object.fromEntries(
    Object.entries(tsconfig.compilerOptions?.paths ?? {}).flatMap(([specifier, targets]) => {
      if (!specifier.startsWith('@provon/') || specifier.endsWith('/*')) return [];

      const [targetPath] = targets;
      if (!targetPath?.endsWith('/src/index.ts')) return [];

      return [[specifier, resolve(workspaceRoot, targetPath.slice(0, -'/index.ts'.length))]];
    }),
  );
}

export function workbenchHostRoot(metaUrl: string): string {
  return dirname(fileURLToPath(metaUrl));
}
