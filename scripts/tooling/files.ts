import { readdirSync } from 'node:fs';
import { extname, join } from 'node:path';

interface ListFilesOptions {
  extensions?: readonly string[];
  excludeDirectory?: (directory: string) => boolean;
  excludeFile?: (file: string) => boolean;
}

export function listFiles(
  root: string,
  { extensions, excludeDirectory = () => false, excludeFile = () => false }: ListFilesOptions = {},
): string[] {
  const allowedExtensions = extensions ? new Set(extensions) : undefined;
  const files: string[] = [];

  walk(root);
  return files;

  function walk(directory: string): void {
    const entries = readdirSync(directory, { withFileTypes: true }).sort((left, right) =>
      left.name.localeCompare(right.name),
    );

    for (const entry of entries) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!excludeDirectory(path)) walk(path);
      } else if (
        entry.isFile() &&
        (!allowedExtensions || allowedExtensions.has(extname(path))) &&
        !excludeFile(path)
      ) {
        files.push(path);
      }
    }
  }
}
