export function normalizeModelId(value: string): string {
  return normalizeIdentifier(value);
}

export function normalizeProviderId(value: string): string {
  return normalizeIdentifier(value);
}

function normalizeIdentifier(value: string): string {
  return value.trim().toLowerCase();
}
