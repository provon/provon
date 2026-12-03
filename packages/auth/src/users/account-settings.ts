export interface AccountSettings {
  id: string;
  email: string;
  name: string | null;
  image: string | null;
  emailVerified: number | null;
  hasPassword: boolean;
  linkedProviders: string[];
}

export interface UpdateAccountSettingsInput {
  name?: string | null;
  image?: string | null;
}

export interface AccountSettingsStore {
  getSettings(userId: string): Promise<AccountSettings | null>;
  updateSettings(userId: string, input: UpdateAccountSettingsInput): Promise<AccountSettings>;
  revokeSessions(userId: string, validAfter: number): Promise<void>;
}

export function normalizeAccountName(value: string | null | undefined): string | null {
  const normalized = value?.trim() ?? '';
  if (!normalized) return null;
  if (normalized.length > 120) throw new Error('Account name must be 120 characters or fewer');
  return normalized;
}

export function normalizeProfileImageUrl(value: string | null | undefined): string | null {
  const normalized = value?.trim() ?? '';
  if (!normalized) return null;
  if (normalized.length > 2048) {
    throw new Error('Profile image URL must be 2048 characters or fewer');
  }

  let url: URL;
  try {
    url = new URL(normalized);
  } catch {
    throw new Error('Profile image must be a valid URL');
  }
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new Error('Profile image must use an https URL without credentials');
  }
  return url.toString();
}
