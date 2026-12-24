import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyPackagedAgentCatalog } from './packaged-agent-catalog.mjs';

const desktopRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const builderArgs = process.argv.slice(2);

function hasDeveloperIdIdentity() {
  if (process.env.CSC_LINK || process.env.CSC_NAME) return true;
  if (process.env.CSC_IDENTITY_AUTO_DISCOVERY === 'false') return false;
  const result = spawnSync('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning'], {
    encoding: 'utf8',
  });
  return result.status === 0 && result.stdout.includes('Developer ID Application');
}

const adHoc = process.platform === 'darwin' && !hasDeveloperIdIdentity();
if (adHoc) {
  console.log(
    '[desktop] no Developer ID Application identity found; building an ad-hoc signed local app (not for distribution)',
  );
  builderArgs.push('--config.mac.identity=-', '--config.mac.hardenedRuntime=false');
}

const build = spawnSync('corepack', ['pnpm', 'exec', 'electron-builder', ...builderArgs], {
  cwd: desktopRoot,
  stdio: 'inherit',
});
if (build.status !== 0) process.exit(build.status ?? 1);

if (process.platform === 'darwin') {
  const releaseDir = join(desktopRoot, 'release');
  const bundles = readdirSync(releaseDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith('mac'))
    .map((entry) => join(releaseDir, entry.name, 'Provon.app'))
    .filter((appPath) => existsSync(appPath));
  if (bundles.length === 0) {
    console.error('[desktop] no Provon.app bundle was produced');
    process.exit(1);
  }
  for (const appPath of bundles) {
    const verify = spawnSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', appPath], {
      stdio: 'inherit',
    });
    if (verify.status !== 0) {
      console.error(`[desktop] code signature verification failed: ${appPath}`);
      process.exit(1);
    }
    const details = spawnSync('/usr/bin/codesign', ['-dv', appPath], { encoding: 'utf8' });
    if (!details.stderr.includes('Identifier=dev.provon.desktop')) {
      console.error(`[desktop] unexpected bundle identifier in signature: ${appPath}`);
      process.exit(1);
    }
    try {
      const { hookCount, pluginCount } = await verifyPackagedAgentCatalog(appPath);
      console.log(
        `[desktop] verified packaged agent catalog (${hookCount} hooks, ${pluginCount} plugins): ${appPath}`,
      );
    } catch (error) {
      console.error(
        `[desktop] packaged agent catalog verification failed: ${appPath}\n${error.message}`,
      );
      process.exit(1);
    }
  }
  console.log(
    `[desktop] verified code signature for ${bundles.map((appPath) => appPath.slice(desktopRoot.length + 1)).join(', ')}`,
  );
}
