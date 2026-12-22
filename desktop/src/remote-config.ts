import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

/** Built-in remote origins used when neither command line, environment nor saved settings override them. */
export const production = {
  workbench: 'https://app.provon.dev',
  api: 'https://api.provon.dev',
} as const;

export interface RemoteOrigins {
  readonly workbench: string;
  readonly api: string;
}

export type RemoteSource = 'cli' | 'env' | 'saved' | 'default';

export interface RemoteResolution {
  readonly origins: RemoteOrigins;
  readonly sources: { readonly workbench: RemoteSource; readonly api: RemoteSource };
}

export interface SavedRemote {
  readonly workbenchUrl: string | null;
  readonly apiUrl: string | null;
}

export interface RemoteInput {
  workbenchUrl?: string;
  apiUrl?: string;
}

const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const WORKBENCH_FLAG = '--workbench-url';
const API_FLAG = '--api-url';
const WORKBENCH_ENV = 'PROVON_DESKTOP_WORKBENCH_URL';
const API_ENV = 'PROVON_DESKTOP_API_URL';

/**
 * Normalizes a configured server URL to its origin. HTTPS is required for
 * remote hosts; HTTP is accepted only for loopback hosts so local servers and
 * disposable fixtures work without weakening the production default.
 */
export function normalizeRemoteUrl(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`${label} is required.`);
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error(`${label} must be an absolute URL, for example https://app.provon.dev.`);
  }
  if (url.username || url.password) {
    throw new Error(`${label} must not include a username or password.`);
  }
  if (url.protocol === 'https:') return url.origin;
  if (url.protocol === 'http:' && LOOPBACK_HOSTNAMES.has(url.hostname)) return url.origin;
  throw new Error(`${label} must use https:// (http:// is allowed only for localhost).`);
}

/** Reads `--workbench-url` and `--api-url` flags (`--flag value` or `--flag=value`). */
export function parseRemoteArgs(argv: readonly string[]): RemoteInput {
  const input: RemoteInput = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]!;
    for (const [flag, key, label] of [
      [WORKBENCH_FLAG, 'workbenchUrl', WORKBENCH_FLAG],
      [API_FLAG, 'apiUrl', API_FLAG],
    ] as const) {
      if (argument !== flag && !argument.startsWith(`${flag}=`)) continue;
      let value: string | undefined;
      if (argument === flag) {
        const next = argv[index + 1];
        if (next === undefined || next.startsWith('--')) {
          throw new Error(`${flag} requires a URL value.`);
        }
        value = next;
        index += 1;
      } else {
        value = argument.slice(flag.length + 1);
      }
      input[key] = normalizeRemoteUrl(value, label);
    }
  }
  return input;
}

/**
 * Resolves the effective remote origins using the conventional precedence:
 * command-line flags, then environment variables, then saved settings, then
 * built-in defaults. A custom Workbench origin implies the same-origin API
 * unless the API is configured at the same or a higher precedence level.
 */
export function resolveRemote(input: {
  argv?: readonly string[];
  env?: NodeJS.ProcessEnv;
  saved?: SavedRemote | null;
}): RemoteResolution {
  const layers: { source: RemoteSource; workbenchUrl?: string; apiUrl?: string }[] = [
    { source: 'cli', ...parseRemoteArgs(input.argv ?? []) },
    { source: 'env', ...environmentRemote(input.env ?? {}) },
    { source: 'saved', ...savedRemote(input.saved ?? null) },
  ];
  const workbenchLayer = layers.find((layer) => layer.workbenchUrl);
  const apiLayer = layers.find((layer) => layer.apiUrl);
  const workbench = workbenchLayer?.workbenchUrl ?? production.workbench;
  const workbenchSource = workbenchLayer?.source ?? 'default';
  if (apiLayer && (!workbenchLayer || layers.indexOf(apiLayer) <= layers.indexOf(workbenchLayer))) {
    return {
      origins: { workbench, api: apiLayer.apiUrl! },
      sources: { workbench: workbenchSource, api: apiLayer.source },
    };
  }
  if (workbench !== production.workbench) {
    return {
      origins: { workbench, api: workbench },
      sources: { workbench: workbenchSource, api: workbenchSource },
    };
  }
  return {
    origins: { workbench, api: production.api },
    sources: { workbench: workbenchSource, api: 'default' },
  };
}

/**
 * Converts the settings form into the saved file contents and the origins those
 * settings resolve to. Empty inputs mean the built-in default; a custom
 * Workbench URL without an API URL uses the same origin for both.
 */
export function buildSavedRemote(input: { workbenchUrl?: string | null; apiUrl?: string | null }): {
  saved: SavedRemote;
  origins: RemoteOrigins;
} {
  const workbenchInput = input.workbenchUrl?.trim() ?? '';
  const apiInput = input.apiUrl?.trim() ?? '';
  const workbench = workbenchInput
    ? normalizeRemoteUrl(workbenchInput, 'Workbench URL')
    : production.workbench;
  const api = apiInput
    ? normalizeRemoteUrl(apiInput, 'API URL')
    : workbench === production.workbench
      ? production.api
      : workbench;
  let saved: SavedRemote;
  if (workbench === production.workbench && api === production.api) {
    saved = { workbenchUrl: null, apiUrl: null };
  } else if (workbench === production.workbench) {
    saved = { workbenchUrl: null, apiUrl: api };
  } else if (api === workbench) {
    saved = { workbenchUrl: workbench, apiUrl: null };
  } else {
    saved = { workbenchUrl: workbench, apiUrl: api };
  }
  return { saved, origins: { workbench, api } };
}

/**
 * Persists custom remote origins in the app data directory. The file is
 * owner-only and written atomically; removing both overrides deletes it so the
 * built-in defaults apply again.
 */
export class RemoteConfigStore {
  constructor(readonly filePath: string) {}

  async read(): Promise<SavedRemote> {
    try {
      const parsed = JSON.parse(await readFile(this.filePath, 'utf8')) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { workbenchUrl: null, apiUrl: null };
      }
      const record = parsed as Record<string, unknown>;
      return {
        workbenchUrl: savedUrl(record['workbenchUrl']),
        apiUrl: savedUrl(record['apiUrl']),
      };
    } catch {
      return { workbenchUrl: null, apiUrl: null };
    }
  }

  async write(remote: SavedRemote): Promise<void> {
    if (!remote.workbenchUrl && !remote.apiUrl) {
      await rm(this.filePath, { force: true });
      return;
    }
    await mkdir(dirname(this.filePath), { recursive: true, mode: 0o700 });
    const temp = `${this.filePath}.${process.pid}.tmp`;
    const payload = {
      version: 1,
      ...(remote.workbenchUrl ? { workbenchUrl: remote.workbenchUrl } : {}),
      ...(remote.apiUrl ? { apiUrl: remote.apiUrl } : {}),
    };
    await writeFile(temp, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
    await rename(temp, this.filePath);
  }
}

function savedUrl(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function environmentRemote(env: NodeJS.ProcessEnv): RemoteInput {
  const input: RemoteInput = {};
  const workbench = env[WORKBENCH_ENV]?.trim();
  if (workbench) input.workbenchUrl = normalizeRemoteUrl(workbench, WORKBENCH_ENV);
  const api = env[API_ENV]?.trim();
  if (api) input.apiUrl = normalizeRemoteUrl(api, API_ENV);
  return input;
}

function savedRemote(saved: SavedRemote | null): RemoteInput {
  const input: RemoteInput = {};
  if (saved?.workbenchUrl) {
    try {
      input.workbenchUrl = normalizeRemoteUrl(saved.workbenchUrl, 'Saved Workbench URL');
    } catch (error) {
      console.warn('[desktop] ignoring invalid saved Workbench URL:', (error as Error).message);
    }
  }
  if (saved?.apiUrl) {
    try {
      input.apiUrl = normalizeRemoteUrl(saved.apiUrl, 'Saved API URL');
    } catch (error) {
      console.warn('[desktop] ignoring invalid saved API URL:', (error as Error).message);
    }
  }
  return input;
}
