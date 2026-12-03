export function backendStringEnv(env: object): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === 'string') out[key] = value;
  }
  return out;
}

export function resolveAuthSecret(env: Record<string, string | undefined>): string {
  const secret = env.PROVON_AUTH_SECRET;
  if (!secret) {
    throw new Error(
      'Provon worker configuration is invalid: Missing required config: PROVON_AUTH_SECRET',
    );
  }
  return secret;
}
