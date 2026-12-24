import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { executableFile } from './local-executables.js';

interface BundleManifest {
  CFBundleIdentifier?: unknown;
  CFBundleExecutable?: unknown;
}

function readBundleManifest(file: string): BundleManifest {
  // plutil handles both XML and binary plists. Never start the indexed application.
  return JSON.parse(
    execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '--', file], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 350,
      maxBuffer: 512 * 1024,
    }),
  ) as BundleManifest;
}

function applicationBundles(directory: string, searchChildren: boolean): string[] {
  try {
    const out: string[] = [];
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.name.endsWith('.app') && (entry.isDirectory() || entry.isSymbolicLink())) {
        out.push(file);
      } else if (searchChildren && entry.isDirectory() && !entry.name.startsWith('.')) {
        out.push(...applicationBundles(file, false));
      }
    }
    return out;
  } catch {
    return [];
  }
}

function indexedApplications(ids: readonly string[]): string[] {
  // Only use the index for IDs not seen in Applications; still verify each bundle on disk.
  const query = ids.map((id) => `kMDItemCFBundleIdentifier == '${id}'`).join(' || ');
  try {
    return execFileSync('/usr/bin/mdfind', ['-0', query], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 600,
      maxBuffer: 128 * 1024,
    }).split('\0');
  } catch {
    return [];
  }
}

export function indexMacApplications(
  bundleIds: ReadonlySet<string>,
  roots: readonly string[],
  { spotlight = true, readManifest = readBundleManifest } = {},
): ReadonlyMap<string, readonly string[]> {
  const matched = new Map<string, string[]>();
  const seen = new Set<string>();
  const expectedIds = [...bundleIds];
  function inspect(bundle: string): void {
    if (!path.isAbsolute(bundle) || !bundle.endsWith('.app')) return;
    try {
      const root = fs.realpathSync(bundle);
      if (seen.has(root)) return;
      seen.add(root);
      const contents = path.join(root, 'Contents');
      const manifestPath = path.join(contents, 'Info.plist');
      // Known reverse-DNS IDs are ASCII in normal XML and binary plists. A cheap
      // prefilter avoids spawning plutil for unrelated apps in large folders.
      const stat = fs.statSync(manifestPath);
      if (!stat.isFile() || stat.size > 512 * 1024) return;
      const rawManifest = fs.readFileSync(manifestPath);
      // Allow plutil to decode UTF-16 manifests rather than filtering their IDs as ASCII.
      const utf16 =
        (rawManifest[0] === 0xff && rawManifest[1] === 0xfe) ||
        (rawManifest[0] === 0xfe && rawManifest[1] === 0xff);
      if (!utf16 && !expectedIds.some((id) => rawManifest.includes(id))) return;
      const { CFBundleIdentifier: id, CFBundleExecutable: executable } = readManifest(manifestPath);
      if (
        typeof id !== 'string' ||
        !bundleIds.has(id) ||
        typeof executable !== 'string' ||
        executable === '.' ||
        executable === '..' ||
        path.basename(executable) !== executable ||
        !executableFile(path.join(contents, 'MacOS', executable))
      ) {
        return;
      }
      const matches = matched.get(id) ?? [];
      matches.push(root);
      matched.set(id, matches);
    } catch {
      // Missing, unreadable or malformed bundles do not count as installation evidence.
    }
  }

  for (const root of roots) {
    for (const bundle of applicationBundles(root, true)) inspect(bundle);
  }
  const missing = expectedIds.filter((id) => !matched.has(id));
  if (spotlight && missing.length > 0) {
    for (const bundle of indexedApplications(missing)) inspect(bundle);
  }
  return matched;
}
