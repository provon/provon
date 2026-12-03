import { access } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface PackageMigrationsLocation {
  readonly packageEntry: string;
  readonly relativeToPackageEntry: string;
  readonly sourceCandidates: readonly URL[];
  readonly label: string;
}

export async function resolvePackageMigrationsFolder(
  location: PackageMigrationsLocation,
): Promise<string> {
  const packageEntryUrl = import.meta.resolve(location.packageEntry);
  const candidates = [
    resolve(dirname(fileURLToPath(packageEntryUrl)), location.relativeToPackageEntry),
    ...location.sourceCandidates.map((candidate) => fileURLToPath(candidate)),
  ];

  for (const candidate of candidates) {
    if (await exists(candidate)) return candidate;
  }

  throw new Error(`Could not locate ${location.label} migrations. Tried: ${candidates.join(', ')}`);
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
