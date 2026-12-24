import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { tsImport } from 'tsx/esm/api';

const STATUS_TIMEOUT_MS = 15_000;

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function packagedStatus(appPath, home, args) {
  const command = `provon ${args.join(' ')}`;
  const result = spawnSync(
    join(appPath, 'Contents/MacOS/Provon'),
    [join(appPath, 'Contents/Resources/cli/dist/bin.js'), ...args],
    {
      cwd: home,
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        HOME: home,
        PATH: '/usr/bin:/bin',
        PROVON_CONFIG_FILE: join(home, 'provon.json'),
      },
      encoding: 'utf8',
      timeout: STATUS_TIMEOUT_MS,
      killSignal: 'SIGKILL',
    },
  );
  if (result.error || result.status !== 0) {
    const reason = result.error?.message ?? result.signal ?? `exit ${result.status}`;
    throw new Error(
      `${command} failed (${reason})${result.stderr?.trim() ? `: ${result.stderr.trim()}` : ''}`,
    );
  }
  let payload;
  try {
    payload = JSON.parse(result.stdout);
  } catch {
    throw new Error(`${command} did not return valid JSON`);
  }
  if (!isRecord(payload) || payload.ok !== true || !isRecord(payload.data)) {
    throw new Error(
      `${command} did not return a successful status envelope (ok: true, data: object)`,
    );
  }
  return payload.data;
}

function verifyHookIds(agents, expectedIds) {
  const command = 'provon hook status';
  if (!Array.isArray(agents)) throw new Error(`${command} did not return data.agents as an array`);
  const seen = new Set();
  const duplicate = new Set();
  for (const [index, row] of agents.entries()) {
    if (!isRecord(row) || typeof row.agent !== 'string' || !row.agent.trim()) {
      throw new Error(`${command} returned an invalid agent ID at data.agents[${index}]`);
    }
    if (seen.has(row.agent)) duplicate.add(row.agent);
    seen.add(row.agent);
  }
  const missing = [...expectedIds].filter((id) => !seen.has(id));
  const unexpected = [...seen].filter((id) => !expectedIds.has(id));
  const problems = [
    ['missing', missing],
    ['unexpected', unexpected],
    ['duplicate', [...duplicate]],
  ]
    .filter(([, ids]) => ids.length > 0)
    .map(([label, ids]) => `${label}: ${ids.sort().join(', ')}`);
  if (problems.length > 0) {
    throw new Error(`${command} disagrees with the source agent catalog (${problems.join('; ')})`);
  }
}

export async function verifyPackagedAgentCatalog(appPath) {
  // Use the checkout's source, not its compiled package: otherwise a stale catalog can
  // agree with the same stale catalog in the packaged CLI and pass the release gate.
  const { AGENT_CATALOG } = await tsImport(
    '../../packages/agent-catalog/src/catalog.ts',
    import.meta.url,
  );
  const hookIds = new Set(
    AGENT_CATALOG.filter(({ integration }) => integration === 'hook').map(({ id }) => id),
  );
  const plugins = AGENT_CATALOG.filter(({ integration }) => integration === 'plugin');
  const bundle = resolve(appPath);
  const home = mkdtempSync(join(tmpdir(), 'provon-packaged-agents-'));
  try {
    const { agents } = packagedStatus(bundle, home, ['hook', 'status']);
    verifyHookIds(agents, hookIds);
    for (const { target } of plugins) {
      const data = packagedStatus(bundle, home, ['plugin', 'status', target]);
      if (!Object.hasOwn(data, target) || !isRecord(data[target])) {
        throw new Error(
          `provon plugin status ${target} did not return data.${target} as an object`,
        );
      }
    }
    return { hookCount: hookIds.size, pluginCount: plugins.length };
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
}
