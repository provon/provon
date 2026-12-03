export interface SignInPrefill {
  email: string;
  password: string;
}

declare const __PROVON_SIGN_IN_PREFILL__: SignInPrefill | null;

/**
 * Build-time public sign-in defaults. Only a public, non-privileged guided-tour
 * account may be configured here: the values ship in the browser bundle and render
 * directly in the sign-in form. Never pass private credentials or server secrets.
 */
export function parseSignInPrefill(value?: string): SignInPrefill | null {
  if (!value?.trim()) return null;
  let prefill: unknown;
  try {
    prefill = JSON.parse(value);
  } catch {
    throw new Error(
      'Invalid PROVON_SIGN_IN_PREFILL: expected a JSON object with email and password',
    );
  }
  if (!prefill || typeof prefill !== 'object' || Array.isArray(prefill)) {
    throw new Error(
      'Invalid PROVON_SIGN_IN_PREFILL: expected a JSON object with email and password',
    );
  }
  const { email, password } = prefill as Record<string, unknown>;
  if (
    typeof email !== 'string' ||
    !email.trim() ||
    typeof password !== 'string' ||
    !password.trim()
  ) {
    throw new Error('Invalid PROVON_SIGN_IN_PREFILL: expected nonempty email and password strings');
  }
  return { email: email.trim(), password: password.trim() };
}

export function configuredSignInPrefill(): SignInPrefill | null {
  return typeof __PROVON_SIGN_IN_PREFILL__ === 'undefined' ? null : __PROVON_SIGN_IN_PREFILL__;
}
