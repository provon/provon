import { spawnSync } from 'node:child_process';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveWorkbenchHostName, type WorkbenchHostName } from '../src/workbench/hosts.ts';
import { materializeWorkbenchRoutes } from './materialize.ts';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const packageRoot = scriptDir.endsWith(`${sep}dist${sep}workbench-build`)
  ? resolve(scriptDir, '..', '..')
  : resolve(scriptDir, '..');

const [hostArg, hostRootArg] = process.argv.slice(2);

if (!hostArg || !hostRootArg) {
  fail('Usage: tsx prepare-host.ts <host> <host-root>');
}

const hostName = resolveWorkbenchHostName(hostArg);
const hostRoot = resolve(process.cwd(), hostRootArg);

materializeHost(hostName);
runHostCommand('svelte-kit', ['sync']);

function materializeHost(selectedHost: WorkbenchHostName) {
  return materializeWorkbenchRoutes(selectedHost, {
    appSourceRoot: resolve(packageRoot, 'src'),
    generatedRoutesRoot: resolve(hostRoot, '.generated/routes'),
    generatedTsconfigRoot: resolve(hostRoot, '.generated/tsconfig'),
    generatedWorkbenchRoot: resolve(hostRoot, '.generated/workbench'),
    svelteKitOutDir: resolve(hostRoot, '.svelte-kit'),
    // This command prepares type checking, including development-only pages.
    includeDevelopmentRoutes: true,
  });
}

function runHostCommand(commandName: string, args: string[]) {
  const result = spawnSync(commandName, args, {
    cwd: hostRoot,
    env: process.env,
    stdio: 'inherit',
  });

  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}
