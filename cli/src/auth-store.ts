import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { optionalString } from './parsing.js';

export interface AuthProfile {
  apiUrl: string;
  otelUrl?: string;
  projectId?: string;
  organizationId?: string;
  credential?: AuthCredential;
}

export type AuthCredential = ProjectApiKeyCredential | UserAccessCredential;

export interface ProjectApiKeyCredential {
  type: 'project_api_key';
  apiKey: string;
}

export interface UserAccessCredential {
  type: 'user_access';
  accessToken: string;
  accessTokenExpiresAt: number;
  refreshToken: string;
  refreshTokenExpiresAt: number;
}

export interface AuthConfig {
  version: 3;
  activeProfile: string;
  profiles: Record<string, AuthProfile>;
}

export interface AuthStore {
  configPath(env: Record<string, string | undefined>): string;
  read(env: Record<string, string | undefined>): Promise<AuthConfig | null>;
  write(env: Record<string, string | undefined>, config: AuthConfig): Promise<string>;
  remove(env: Record<string, string | undefined>): Promise<void>;
}

export const DEFAULT_PROFILE = 'default';
export const DEFAULT_API_URL = 'https://api.provon.dev';
export const DEFAULT_OTEL_URL = 'https://otel.provon.dev/v1';

export function defaultOtelUrlForApiUrl(apiUrl: string): string {
  const normalizedApiUrl = apiUrl.replace(/\/+$/, '');
  if (normalizedApiUrl === DEFAULT_API_URL) return DEFAULT_OTEL_URL;
  return normalizedApiUrl.endsWith('/v1') ? normalizedApiUrl : `${normalizedApiUrl}/v1`;
}

export const fileAuthStore: AuthStore = {
  configPath,
  async read(env) {
    const path = configPath(env);
    let raw: string;
    try {
      raw = await readFile(path, 'utf8');
    } catch {
      return null;
    }
    return normalizeConfig(JSON.parse(raw));
  },
  async write(env, config) {
    const path = configPath(env);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
    await chmod(path, 0o600);
    return path;
  },
  async remove(env) {
    await rm(configPath(env), { force: true });
  },
};

export function profileName(input: {
  profile?: string;
  env: Record<string, string | undefined>;
  activeProfile?: string;
}): string {
  return (
    optionalString(input.profile) ??
    optionalString(input.env['PROVON_PROFILE']) ??
    optionalString(input.activeProfile) ??
    DEFAULT_PROFILE
  );
}

export async function readAuthProfile(input: {
  store: AuthStore;
  env: Record<string, string | undefined>;
  profile?: string;
}): Promise<{ profileName: string; profile: AuthProfile | null; config: AuthConfig | null }> {
  const config = await input.store.read(input.env);
  const name = profileName({
    profile: input.profile,
    env: input.env,
    activeProfile: config?.activeProfile,
  });
  return {
    profileName: name,
    profile: config?.profiles[name] ?? null,
    config,
  };
}

export interface AuthProfileSummary {
  name: string;
  active: boolean;
  apiUrl: string;
  projectId: string | null;
  credentialType: AuthCredential['type'] | null;
}

export async function listAuthProfiles(input: {
  store: AuthStore;
  env: Record<string, string | undefined>;
}): Promise<{ activeProfile: string; profiles: AuthProfileSummary[] }> {
  const config = await input.store.read(input.env);
  const activeProfile = config?.activeProfile ?? DEFAULT_PROFILE;
  const profiles = Object.entries(config?.profiles ?? {})
    .map(([name, profile]) => ({
      name,
      active: name === activeProfile,
      apiUrl: profile.apiUrl,
      projectId: profile.projectId ?? null,
      credentialType: profile.credential?.type ?? null,
    }))
    .sort((left, right) => left.name.localeCompare(right.name));
  return { activeProfile, profiles };
}

export async function setActiveProfile(input: {
  store: AuthStore;
  env: Record<string, string | undefined>;
  profileName: string;
}): Promise<{ configPath: string; profile: AuthProfile } | null> {
  const config = await input.store.read(input.env);
  const profile = config?.profiles[input.profileName];
  if (!config || !profile) return null;
  config.activeProfile = input.profileName;
  return {
    configPath: await input.store.write(input.env, config),
    profile,
  };
}

export async function writeAuthProfile(input: {
  store: AuthStore;
  env: Record<string, string | undefined>;
  profileName: string;
  profile: AuthProfile;
}): Promise<string> {
  const existing = await input.store.read(input.env);
  const config: AuthConfig = existing ?? {
    version: 3,
    activeProfile: input.profileName,
    profiles: {},
  };
  config.activeProfile = input.profileName;
  config.profiles[input.profileName] = input.profile;
  return input.store.write(input.env, config);
}

export async function updateAuthProfile(input: {
  store: AuthStore;
  env: Record<string, string | undefined>;
  profileName: string;
  update: Partial<AuthProfile>;
}): Promise<{ configPath: string; profile: AuthProfile }> {
  const existing = await readAuthProfile({
    store: input.store,
    env: input.env,
    profile: input.profileName,
  });
  const profile: AuthProfile = {
    apiUrl: existing.profile?.apiUrl ?? DEFAULT_API_URL,
    ...(existing.profile?.otelUrl ? { otelUrl: existing.profile.otelUrl } : {}),
    ...(existing.profile?.projectId ? { projectId: existing.profile.projectId } : {}),
    ...(existing.profile?.organizationId
      ? { organizationId: existing.profile.organizationId }
      : {}),
    ...(existing.profile?.credential ? { credential: existing.profile.credential } : {}),
    ...input.update,
  };
  const configPath = await writeAuthProfile({
    store: input.store,
    env: input.env,
    profileName: input.profileName,
    profile,
  });
  return { configPath, profile };
}

export async function removeAuthProfile(input: {
  store: AuthStore;
  env: Record<string, string | undefined>;
  profileName: string;
}): Promise<{ removed: boolean; configPath: string }> {
  const path = input.store.configPath(input.env);
  const existing = await input.store.read(input.env);
  if (!existing?.profiles[input.profileName]) return { removed: false, configPath: path };

  delete existing.profiles[input.profileName];
  const remaining = Object.keys(existing.profiles);
  if (remaining.length === 0) {
    await input.store.remove(input.env);
    return { removed: true, configPath: path };
  }

  existing.activeProfile = remaining.includes(existing.activeProfile)
    ? existing.activeProfile
    : remaining[0]!;
  await input.store.write(input.env, existing);
  return { removed: true, configPath: path };
}

export function maskApiKey(value: string): string {
  if (value.length <= 8) return '***';
  return `${value.slice(0, 4)}...${value.slice(-4)}`;
}

function configPath(env: Record<string, string | undefined>): string {
  const explicit = optionalString(env['PROVON_CONFIG_FILE']);
  if (explicit) return explicit;
  const xdg = optionalString(env['XDG_CONFIG_HOME']);
  if (xdg) return join(xdg, 'provon', 'config.json');
  return join(homedir(), '.config', 'provon', 'config.json');
}

function normalizeConfig(value: unknown): AuthConfig {
  if (!value || typeof value !== 'object') {
    return { version: 3, activeProfile: DEFAULT_PROFILE, profiles: {} };
  }
  const record = value as Record<string, unknown>;
  const profiles = normalizeProfiles(record['profiles']);
  const activeProfile =
    optionalString(record['activeProfile']) ?? Object.keys(profiles)[0] ?? DEFAULT_PROFILE;
  return { version: 3, activeProfile, profiles };
}

function normalizeProfiles(value: unknown): Record<string, AuthProfile> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, AuthProfile> = {};
  for (const [name, raw] of Object.entries(value as Record<string, unknown>)) {
    const profile = normalizeProfile(raw);
    if (profile) out[name] = profile;
  }
  return out;
}

function normalizeProfile(value: unknown): AuthProfile | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const apiUrl = optionalString(record['apiUrl']) ?? DEFAULT_API_URL;
  const otelUrl = optionalString(record['otelUrl']);
  const projectId = optionalString(record['projectId']);
  const organizationId = optionalString(record['organizationId']);
  const credential = normalizeCredential(record['credential']);
  return {
    apiUrl,
    ...(otelUrl ? { otelUrl } : {}),
    ...(projectId ? { projectId } : {}),
    ...(organizationId ? { organizationId } : {}),
    ...(credential ? { credential } : {}),
  };
}

function normalizeCredential(value: unknown): AuthCredential | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (record['type'] === 'project_api_key') {
    const apiKey = optionalString(record['apiKey']);
    return apiKey ? { type: 'project_api_key', apiKey } : undefined;
  }
  if (record['type'] !== 'user_access') return undefined;
  const accessToken = optionalString(record['accessToken']);
  const refreshToken = optionalString(record['refreshToken']);
  const accessTokenExpiresAt = positiveNumber(record['accessTokenExpiresAt']);
  const refreshTokenExpiresAt = positiveNumber(record['refreshTokenExpiresAt']);
  if (!accessToken || !refreshToken || !accessTokenExpiresAt || !refreshTokenExpiresAt) {
    return undefined;
  }
  return {
    type: 'user_access',
    accessToken,
    accessTokenExpiresAt,
    refreshToken,
    refreshTokenExpiresAt,
  };
}

function positiveNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}
