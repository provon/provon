import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { workbenchHost, workbenchHosts } from '../src/workbench/hosts.ts';
import { materializeWorkbenchRoutes } from './materialize.ts';

const workbenchBuildRoot = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(workbenchBuildRoot, '..');
const workbenchRoot = join(appRoot, 'src/workbench');
const tempRoots: string[] = [];
const svelteKitRouteModuleNames = new Set([
  '+layout.svelte',
  '+layout.ts',
  '+layout.server.ts',
  '+page.svelte',
  '+page.ts',
  '+page.server.ts',
  '+error.svelte',
  '+server.ts',
]);

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('Workbench materialization', () => {
  it('generates node routes and a host capability module', () => {
    const { generatedRoutesRoot } = tempGeneratedRoots();

    const workbench = materializeWorkbenchRoutes('node', {
      workbenchRoot,
      generatedRoutesRoot,
    });

    expect(workbench.routes).toBe(join(generatedRoutesRoot, 'node'));
    expect(workbench.host).toBe(expectedHostModule(generatedRoutesRoot, 'node'));
    expect(workbench.tsconfig).toBe(expectedTypecheckConfig(generatedRoutesRoot, 'node'));
    expectRouteFile(workbench.routes, '+layout.svelte');
    expectRouteFile(workbench.routes, '+error.svelte');
    expect(readGenerated(workbench.routes, '+layout.svelte')).toContain(
      'product-modules/workbench-shell/routes/layout.svelte',
    );
    expect(readGenerated(workbench.routes, '+layout.svelte')).toContain('{@render children?.()}');
    expectRouteFile(workbench.routes, 'projects/+page.ts');
    expectRouteFile(workbench.routes, 'projects/[projectId]/+layout.ts');
    expectRouteFile(workbench.routes, 'projects/[projectId]/+layout.svelte');
    expectRouteFile(workbench.routes, 'projects/[projectId]/+page.ts');
    expectRouteFile(workbench.routes, 'organizations/[organizationId]/+layout.ts');
    expectRouteFile(workbench.routes, 'organizations/[organizationId]/+layout.svelte');
    expectRouteFile(workbench.routes, 'organizations/[organizationId]/+page.ts');
    expectRouteFile(workbench.routes, 'account/+page.ts');
    // Models moved into the Settings → Models section; the standalone route is gone.
    expect(existsSync(join(workbench.routes, 'projects/[projectId]/models'))).toBe(false);
    // Provider detail is an organization Settings drill; the standalone route is gone.
    expect(existsSync(join(workbench.routes, 'projects/[projectId]/providers'))).toBe(false);
    expectRouteFile(workbench.routes, 'projects/[projectId]/dashboard/+page.ts');
    expectRouteFile(workbench.routes, 'projects/[projectId]/dashboard/+page.svelte');
    expect(existsSync(join(workbench.routes, 'projects/[projectId]/findings'))).toBe(false);
    expectRouteFile(workbench.routes, 'projects/[projectId]/tasks/[taskId]/+page.svelte');
    expect(existsSync(join(workbench.routes, 'projects/[projectId]/sessions'))).toBe(false);
    expect(existsSync(join(workbench.routes, 'projects/[projectId]/users'))).toBe(false);
    expect(existsSync(join(workbench.routes, 'projects/[projectId]/models/catalog'))).toBe(false);
    expectRouteFile(workbench.routes, 'account/+layout.ts');
    expectRouteFile(workbench.routes, 'account/+layout.svelte');
    expectRouteFile(workbench.routes, 'settings/+layout.svelte');
    expectRouteFile(workbench.routes, 'settings/+layout.ts');
    expectRouteFile(workbench.routes, 'settings/+page.svelte');
    expectRouteFile(workbench.routes, 'settings/account/[section]/+page.svelte');
    expectRouteFile(
      workbench.routes,
      'settings/organizations/[organizationId]/[section]/+page.svelte',
    );
    expectRouteFile(workbench.routes, 'settings/projects/[projectId]/[section]/+page.svelte');
    expectRouteFile(workbench.routes, 'login/+page.svelte');
    expectRouteFile(workbench.routes, 'signup/+page.svelte');
    expectRouteFile(workbench.routes, 'check-email/+page.svelte');
    expectRouteFile(workbench.routes, 'forgot-password/+page.svelte');
    expect(readFileSync(workbench.host, 'utf-8')).toContain('"authentication": true');
    expect(readFileSync(workbench.host, 'utf-8')).toContain('"accountSettings": true');
    expect(readFileSync(workbench.host, 'utf-8')).not.toContain('training');
    expect(readTypecheckConfig(workbench.tsconfig)).toMatchObject({
      extends: expect.stringContaining('.svelte-kit/node/tsconfig.json'),
      include: expect.arrayContaining([
        '../routes/node/**/*.js',
        '../routes/node/**/*.ts',
        '../routes/node/**/*.svelte',
      ]),
    });
    // API keys moved into the Settings → API keys section; the standalone route is gone.
    expect(existsSync(join(workbench.routes, 'projects/[projectId]/api-keys'))).toBe(false);
    // Memories moved into the Settings → Memories section; the standalone routes are gone.
    expect(existsSync(join(workbench.routes, 'projects/[projectId]/memories'))).toBe(false);
  });

  it('only projects development routes when enabled, then prunes them for production', () => {
    const { generatedRoutesRoot } = tempGeneratedRoots();
    const testWorkbenchRoot = tempWorkbenchRootForHost('node');
    writeWorkbenchRouteFile(
      testWorkbenchRoot,
      'dashboard',
      'projects/[projectId]/dashboard',
      'page.svelte',
    );
    writeWorkbenchRouteFile(
      testWorkbenchRoot,
      'dashboard',
      '(dev)/fixtures/dashboard-charts',
      'page.svelte',
    );
    for (const hostName of ['node', 'worker']) {
      const options = { workbenchRoot: testWorkbenchRoot, generatedRoutesRoot };
      const production = materializeWorkbenchRoutes(hostName, options);
      const developmentPage = join(
        production.routes,
        '(dev)/fixtures/dashboard-charts/+page.svelte',
      );
      expect(existsSync(developmentPage)).toBe(false);
      expectRouteFile(production.routes, 'projects/[projectId]/dashboard/+page.svelte');
      materializeWorkbenchRoutes(hostName, { ...options, includeDevelopmentRoutes: true });
      expect(existsSync(developmentPage)).toBe(true);
      materializeWorkbenchRoutes(hostName, options);
      expect(existsSync(developmentPage)).toBe(false);
    }
  });

  it('forwards route snapshots through each Host page wrapper', () => {
    const { generatedRoutesRoot } = tempGeneratedRoots();
    for (const host of ['node', 'worker'] as const) {
      const testWorkbenchRoot = tempWorkbenchRootForHost(host);
      writeWorkbenchRouteFile(testWorkbenchRoot, 'workbench-shell', '', 'layout.svelte');
      writeWorkbenchRouteFile(
        testWorkbenchRoot,
        'observability',
        'projects/[projectId]/snapshot-demo',
        'page.svelte',
        '<script lang="ts">\n  export const snapshot = { capture: () => null, restore: () => {} };\n</script>\n<p>snapshot</p>',
      );
      writeWorkbenchRouteFile(
        testWorkbenchRoot,
        'authentication',
        'login',
        'page.svelte',
        '<p>login</p>',
      );
      const result = materializeWorkbenchRoutes(host, {
        workbenchRoot: testWorkbenchRoot,
        generatedRoutesRoot,
      });
      const snapshotPage = readGenerated(
        result.routes,
        'projects/[projectId]/snapshot-demo/+page.svelte',
      );
      expect(snapshotPage).toContain('export const snapshot: Snapshot');
      expect(snapshotPage).toContain('route?.snapshot.capture()');
      expect(snapshotPage).toContain('route?.snapshot.restore(state)');
      expect(snapshotPage).toContain('bind:this={route}');
      expect(readGenerated(result.routes, 'login/+page.svelte')).not.toContain(
        'export const snapshot',
      );
    }
  });

  it('applies host-level module ownership rules', () => {
    const { generatedRoutesRoot } = tempGeneratedRoots();
    const node = materializeWorkbenchRoutes('node', { workbenchRoot, generatedRoutesRoot });
    const worker = materializeWorkbenchRoutes('worker', { workbenchRoot, generatedRoutesRoot });

    const nodeRoutes = listGeneratedRouteFiles(node.routes);
    const workerRoutes = listGeneratedRouteFiles(worker.routes);

    expect(nodeRoutes).toEqual(
      expect.arrayContaining([
        'invite/[token]/+page.svelte',
        'check-email/+page.svelte',
        'login/+page.svelte',
        'onboarding/+page.ts',
        'onboarding/+page.svelte',
        'settings/+page.svelte',
        'settings/account/[section]/+page.svelte',
      ]),
    );
    expect(workerRoutes).toEqual(
      expect.arrayContaining([
        'invite/[token]/+page.svelte',
        'settings/+page.svelte',
        'settings/account/[section]/+page.svelte',
      ]),
    );
    for (const routeFiles of [nodeRoutes, workerRoutes]) {
      expect(routeFiles).toContain('settings/account/[section]/+page.svelte');
      expect(routeFiles.some((routePath) => routePath.startsWith('settings/'))).toBe(true);
      // The removed model-catalog module owned /models/catalog; the project-level
      // models inventory now uses /models directly.
      expect(routeFiles.some((routePath) => routePath.includes('/models/catalog/'))).toBe(false);
      expect(routeFiles.some((routePath) => routePath.includes('/billing/'))).toBe(false);
    }

    for (const [hostName, routeFiles] of Object.entries({
      node: nodeRoutes,
      worker: workerRoutes,
    })) {
      expect(
        routeFiles.filter((routeFile) => !svelteKitRouteModuleNames.has(basename(routeFile))),
        hostName,
      ).toEqual([]);
    }
  });

  it('keeps the MCP management UI inside Project Settings on both hosts', () => {
    const { generatedRoutesRoot } = tempGeneratedRoots();

    for (const hostName of ['node', 'worker'] as const) {
      const workbench = materializeWorkbenchRoutes(hostName, {
        workbenchRoot,
        generatedRoutesRoot,
      });
      // MCP moved into the Settings → MCP section; no standalone project route remains.
      expect(existsSync(join(workbench.routes, 'projects/[projectId]/mcp'))).toBe(false);
      const hostModule = readFileSync(workbench.host, 'utf-8');
      expect(hostModule).toContain('"mcp": false');
    }
  });

  it('locks explicit host slots for non-route variation', () => {
    const slotsByHost = Object.fromEntries(
      Object.keys(workbenchHosts).map((hostName) => [hostName, workbenchHost(hostName).slots]),
    ) as Record<string, Record<string, string>>;

    expect(slotsByHost).toMatchInlineSnapshot(`
      {
        "desktop": {
          "gatewayProvider": "src/workbench/product-modules/providers/provider-behavior.ts",
        },
        "node": {
          "gatewayProvider": "src/workbench/product-modules/providers/provider-behavior.ts",
        },
        "worker": {
          "gatewayProvider": "src/workbench/product-modules/providers/provider-behavior.ts",
        },
      }
    `);

    for (const [hostName, slots] of Object.entries(slotsByHost)) {
      for (const [slotName, slotPath] of Object.entries(slots)) {
        expect(existsSync(join(appRoot, slotPath)), `${hostName}.${slotName}`).toBe(true);
      }
    }
  });

  it('locks the neutral build-time host capabilities projected by each community host', () => {
    const capabilitiesByHost = Object.fromEntries(
      Object.keys(workbenchHosts).map((hostName) => [
        hostName,
        workbenchHost(hostName).capabilities,
      ]),
    );

    expect(capabilitiesByHost).toMatchInlineSnapshot(`
      {
        "desktop": {
          "accountSettings": false,
          "authentication": false,
          "mcp": false,
          "organizationSettings": false,
        },
        "node": {
          "accountSettings": true,
          "authentication": true,
          "mcp": false,
          "organizationSettings": true,
        },
        "worker": {
          "accountSettings": true,
          "authentication": true,
          "mcp": false,
          "organizationSettings": true,
        },
      }
    `);
  });

  it('discovers route modules from product module directories', () => {
    const { generatedRoutesRoot } = tempGeneratedRoots();
    const testWorkbenchRoot = tempWorkbenchRootForHost('node');

    writeWorkbenchRouteFile(testWorkbenchRoot, 'workbench-shell', '', 'layout.svelte');
    writeWorkbenchRouteFile(
      testWorkbenchRoot,
      'authentication',
      'login',
      'page.svelte',
      '<script lang="ts">\n  let props = $props();\n</script>\n<p>route</p>',
    );
    writeWorkbenchRouteFile(
      testWorkbenchRoot,
      'authentication',
      'login',
      'page.server.ts',
      'export const load = () => ({});',
    );

    const workbench = materializeWorkbenchRoutes('node', {
      workbenchRoot: testWorkbenchRoot,
      generatedRoutesRoot,
    });

    expectRouteFile(workbench.routes, '+layout.svelte');
    expectRouteFile(workbench.routes, 'login/+page.svelte');
    expectRouteFile(workbench.routes, 'login/+page.server.ts');
    expect(readGenerated(workbench.routes, 'login/+page.svelte')).toContain(
      'product-modules/authentication/routes/login/page.svelte',
    );
  });

  it('fails when enabled product modules define the same route file', () => {
    const { generatedRoutesRoot } = tempGeneratedRoots();
    const testWorkbenchRoot = tempWorkbenchRootForHost('node');

    writeWorkbenchRouteFile(testWorkbenchRoot, 'authentication', 'login', 'page.svelte');
    writeWorkbenchRouteFile(testWorkbenchRoot, 'onboarding', 'login', 'page.svelte');

    expect(() =>
      materializeWorkbenchRoutes('node', {
        workbenchRoot: testWorkbenchRoot,
        generatedRoutesRoot,
      }),
    ).toThrow(
      /Workbench route product module collision at login\/\+page\.svelte: authentication and onboarding/,
    );
  });

  it('never projects routes from product modules removed from the host manifest', () => {
    const { generatedRoutesRoot } = tempGeneratedRoots();
    const testWorkbenchRoot = tempWorkbenchRootForHost('node');
    for (const productModule of workbenchHosts.worker.productModules) {
      mkdirSync(join(testWorkbenchRoot, 'product-modules', productModule), { recursive: true });
    }

    // model-catalog was removed from both Host manifests; even if its source
    // directory lingers on disk, neither Host may project its routes.
    writeWorkbenchRouteFile(
      testWorkbenchRoot,
      'model-catalog',
      'projects/[projectId]/models/catalog',
      'page.svelte',
    );

    const node = materializeWorkbenchRoutes('node', {
      workbenchRoot: testWorkbenchRoot,
      generatedRoutesRoot,
    });
    const worker = materializeWorkbenchRoutes('worker', {
      workbenchRoot: testWorkbenchRoot,
      generatedRoutesRoot,
    });

    expect(existsSync(join(node.routes, 'projects/[projectId]/models/catalog/+page.svelte'))).toBe(
      false,
    );
    expect(
      existsSync(join(worker.routes, 'projects/[projectId]/models/catalog/+page.svelte')),
    ).toBe(false);
  });

  it('regenerates a clean host route directory', () => {
    const { generatedRoutesRoot } = tempGeneratedRoots();

    const workbench = materializeWorkbenchRoutes('node', {
      workbenchRoot,
      generatedRoutesRoot,
    });
    const staleRoute = join(workbench.routes, 'stale/+page.svelte');
    mkdirSync(dirname(staleRoute), { recursive: true });
    writeFileSync(staleRoute, '<p>stale</p>');

    materializeWorkbenchRoutes('node', {
      workbenchRoot,
      generatedRoutesRoot,
    });

    expect(existsSync(staleRoute)).toBe(false);
    expectRouteFile(workbench.routes, '+layout.svelte');
  });

  it('does not rewrite unchanged generated files', () => {
    const { generatedRoutesRoot } = tempGeneratedRoots();

    const workbench = materializeWorkbenchRoutes('node', {
      workbenchRoot,
      generatedRoutesRoot,
    });
    const routeFile = join(workbench.routes, '+layout.svelte');
    const initialRouteInode = statSync(routeFile).ino;
    const initialHostInode = statSync(workbench.host).ino;
    const initialTsconfigInode = statSync(workbench.tsconfig).ino;

    materializeWorkbenchRoutes('node', {
      workbenchRoot,
      generatedRoutesRoot,
    });

    expect(statSync(routeFile).ino).toBe(initialRouteInode);
    expect(statSync(workbench.host).ino).toBe(initialHostInode);
    expect(statSync(workbench.tsconfig).ino).toBe(initialTsconfigInode);
  });

  it('fails fast for unsupported hosts', () => {
    expect(() => materializeWorkbenchRoutes('missing-host')).toThrow(/Unsupported Workbench host/);
  });
});

function tempGeneratedRoots() {
  const root = mkdtempSync(join(tmpdir(), 'provon-app-workbench-'));
  tempRoots.push(root);
  return {
    generatedRoutesRoot: join(root, 'routes'),
  };
}

function tempWorkbenchRootForHost(hostName: keyof typeof workbenchHosts) {
  const root = mkdtempSync(join(tmpdir(), 'provon-app-workbench-root-'));
  tempRoots.push(root);

  for (const productModule of workbenchHosts[hostName].productModules) {
    mkdirSync(join(root, 'product-modules', productModule), { recursive: true });
  }

  return root;
}

function writeWorkbenchRouteFile(
  workbenchRoot: string,
  productModule: string,
  routePath: string,
  routeFile: string,
  content = '<p>route</p>',
) {
  const sourceFile = join(
    workbenchRoot,
    'product-modules',
    productModule,
    'routes',
    routePath,
    routeFile,
  );
  mkdirSync(dirname(sourceFile), { recursive: true });
  writeFileSync(sourceFile, content);
}

function expectedHostModule(generatedRoutesRoot: string, hostName: string) {
  return join(dirname(generatedRoutesRoot), 'workbench', hostName, 'host.ts');
}

function expectedTypecheckConfig(generatedRoutesRoot: string, hostName: string) {
  return join(dirname(generatedRoutesRoot), 'tsconfig', `${hostName}.json`);
}

function expectRouteFile(targetRoutes: string, routePath: string) {
  expect(existsSync(join(targetRoutes, routePath)), routePath).toBe(true);
}

function readGenerated(targetWorkbench: string, path: string) {
  return readFileSync(join(targetWorkbench, path), 'utf-8');
}

function readTypecheckConfig(path: string) {
  return JSON.parse(readFileSync(path, 'utf-8')) as Record<string, unknown>;
}

function listGeneratedRouteFiles(targetRoutes: string) {
  const files: string[] = [];
  const stack = [targetRoutes];

  while (stack.length > 0) {
    const directory = stack.pop();
    if (!directory) continue;

    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        stack.push(path);
      } else if (entry.isFile()) {
        files.push(relative(targetRoutes, path).split('\\').join('/'));
      }
    }
  }

  return files.sort();
}
