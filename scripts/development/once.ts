#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { applyLocalDevelopmentEnvironment } from './local-environment.js';
import { pnpmInvocation } from '../tooling/pnpm.js';
import { repositoryRoot } from '../tooling/repository.js';

const rootDir = repositoryRoot;
const pnpm = pnpmInvocation(rootDir);
const env = applyLocalDevelopmentEnvironment(rootDir);

const build = spawn(
  pnpm.command,
  [...pnpm.argsPrefix, '--filter', '@provon/node-server', 'build'],
  {
    cwd: rootDir,
    env,
    stdio: 'inherit',
  },
);
build.once('error', fail);
build.once('exit', (code) => {
  if (code !== 0) {
    process.exitCode = code ?? 1;
    return;
  }

  const server = spawn(process.execPath, ['services/node-server/dist/bin.js'], {
    cwd: rootDir,
    env,
    stdio: 'inherit',
  });
  server.once('error', fail);
  server.once('exit', (serverCode, serverSignal) => {
    process.exitCode = serverCode ?? (serverSignal ? 1 : 0);
  });
  for (const shutdownSignal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(shutdownSignal, () => server.kill(shutdownSignal));
  }
});

function fail(error: Error): void {
  console.error(error);
  process.exitCode = 1;
}
