import { dirname, resolve } from 'node:path';
import { loadServerConfig, type ServerConfig } from './environment.js';
import type { ServerConfigOverrides } from './options.js';

export function loadNodeServerConfig(opts: ServerConfigOverrides): ServerConfig {
  return loadServerConfig({
    ...process.env,
    ...(opts.dbUrl !== undefined ? { PROVON_META_DB_URL: opts.dbUrl } : {}),
    ...(opts.authToken !== undefined ? { PROVON_META_DB_AUTH_TOKEN: opts.authToken } : {}),
    ...(opts.meteringDbUrl !== undefined ? { PROVON_METERING_DB_URL: opts.meteringDbUrl } : {}),
    ...(opts.meteringAuthToken !== undefined
      ? { PROVON_METERING_DB_AUTH_TOKEN: opts.meteringAuthToken }
      : {}),
    ...(opts.telemetryDbUrl !== undefined ? { PROVON_TELEMETRY_DB_URL: opts.telemetryDbUrl } : {}),
    ...(opts.blobDir !== undefined ? { PROVON_BLOBS_DIR: opts.blobDir } : {}),
    ...(opts.port !== undefined ? { PROVON_HTTP_PORT: String(opts.port) } : {}),
    ...(opts.host !== undefined ? { PROVON_HTTP_HOST: opts.host } : {}),
    ...(opts.version !== undefined ? { PROVON_VERSION: opts.version } : {}),
  });
}

export function runtimeDataDir(blobPath: string): string {
  return resolve(dirname(blobPath));
}

export function resolveDevelopmentMode(opts: Pick<ServerConfigOverrides, 'development'>): boolean {
  return opts.development ?? process.env.NODE_ENV === 'development';
}
