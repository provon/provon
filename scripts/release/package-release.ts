#!/usr/bin/env node
// Build per-platform release tarball for CLI + Node server.
// Run from repository root: tsx scripts/release/package-release.ts --version 0.1.0 --out-dir dist/release
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { archiveDirectory } from './lib/deterministic-tar.js';

interface Args {
  version: string;
  outDir: string;
}

function parseArgs(): Args {
  const args = process.argv.slice(2);
  let version = '0.0.0';
  let outDir = 'dist/release';
  for (let i = 0; i < args.length; i++) {
    const next = args[i + 1];
    if (args[i] === '--version' && next) {
      version = next;
      i++;
    } else if (args[i] === '--out-dir' && next) {
      outDir = next;
      i++;
    }
  }
  return { version, outDir };
}

function run(cmd: string, opts?: { cwd?: string; env?: NodeJS.ProcessEnv }) {
  console.log(`> ${cmd}`);
  execSync(cmd, { stdio: 'inherit', cwd: opts?.cwd, env: { ...process.env, ...opts?.env } });
}

function platformId(): { os: string; arch: string } {
  const platform = os.platform();
  const arch = os.arch();
  const osMap: Record<string, string> = { linux: 'linux', darwin: 'darwin', win32: 'windows' };
  const archMap: Record<string, string> = { x64: 'amd64', arm64: 'arm64', ia32: 'x86' };
  const o = osMap[platform];
  const a = archMap[arch];
  if (!o || !a) {
    throw new Error(`Unsupported platform ${platform}/${arch}`);
  }
  return { os: o, arch: a };
}

function main() {
  const { version, outDir } = parseArgs();
  const { os: platformOs, arch } = platformId();
  const assetName = `provon-${version}-${platformOs}-${arch}`;
  const assetDir = path.resolve(outDir, assetName);
  const root = process.cwd();

  if (existsSync(assetDir)) rmSync(assetDir, { recursive: true, force: true });
  mkdirSync(assetDir, { recursive: true });

  const cliDeploy = path.join(assetDir, 'cli');
  const nodeServerDeploy = path.join(assetDir, 'node-server');

  // 1. Build production Node packages
  run('corepack pnpm install --frozen-lockfile');
  run('corepack pnpm --filter @provon/cli... build');
  run('corepack pnpm --filter @provon/node-server... build');

  run(`corepack pnpm --filter @provon/cli deploy --legacy --prod ${cliDeploy}`);
  run(`corepack pnpm --filter @provon/node-server deploy --legacy --prod ${nodeServerDeploy}`);

  // 2. Copy wrapper scripts and install templates
  const templateDir = path.join(root, 'scripts', 'release', 'templates');
  cpSync(path.join(templateDir, 'bin'), path.join(assetDir, 'bin'), { recursive: true });
  cpSync(path.join(templateDir, 'install'), path.join(assetDir, 'install'), { recursive: true });

  // 3. Ensure executables
  if (platformOs !== 'windows') {
    run(`chmod +x ${path.join(assetDir, 'bin', 'provon')}`);
    run(`chmod +x ${path.join(assetDir, 'bin', 'provon-server')}`);
  }

  // 4. Package and checksum
  const isWindows = platformOs === 'windows';
  const archiveName = `${assetName}${isWindows ? '.zip' : '.tar.gz'}`;
  const archivePath = path.join(outDir, archiveName);
  if (existsSync(archivePath)) rmSync(archivePath);

  if (isWindows) {
    const source = path.join(assetDir, '*');
    run(
      `powershell -NoProfile -Command "Compress-Archive -Path '${source.replace(/'/g, "''")}' -DestinationPath '${archivePath.replace(/'/g, "''")}' -Force"`,
    );
  } else {
    // Deterministic built-in PAX writer (Node tar + gzip): byte-sorted entries,
    // epoch mtime, zero ownership, preserved symlinks and long UTF-8 names;
    // independent of GNU/BSD tar CLI differences across runners.
    archiveDirectory(assetDir, archivePath, assetName);
  }

  const sha256 = createHash('sha256').update(readFileSync(archivePath)).digest('hex');
  writeFileSync(`${archivePath}.sha256`, `${sha256}  ${path.basename(archivePath)}\n`);

  console.log(`\nBuilt: ${archivePath}`);
  console.log(`SHA256: ${sha256}`);
}

main();
