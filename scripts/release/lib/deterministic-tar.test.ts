import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { archiveDirectory } from './deterministic-tar.js';

function runTar(args: string[], file: string): string {
  const result = spawnSync('tar', [...args, file], { encoding: 'utf8' });
  expect(result.status).toBe(0);
  return result.stdout;
}

function extractArchive(archive: string, targetDir: string): void {
  const result = spawnSync('tar', ['-xzf', archive, '-C', targetDir], { encoding: 'utf8' });
  expect(result.status).toBe(0);
}

describe('deterministic tar writer', () => {
  it('is byte-identical across runs, byte-sorted, epoch-timestamped and preserves file modes', () => {
    const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'provon-tar-'));
    try {
      const rootDir = path.join(stage, 'prov-demo');
      fs.mkdirSync(path.join(rootDir, 'bin'), { recursive: true });
      fs.mkdirSync(path.join(rootDir, 'empty-dir'), { recursive: true });
      fs.mkdirSync(path.join(rootDir, 'notes'), { recursive: true });
      fs.writeFileSync(path.join(rootDir, 'package.json'), '{"name":"provon"}\n', { mode: 0o644 });
      fs.writeFileSync(
        path.join(rootDir, 'bin', 'cli.sh'),
        '#!/usr/bin/env node\nconsole.log("ok")\n',
        { mode: 0o755 },
      );
      fs.writeFileSync(path.join(rootDir, 'notes', 'empty.txt'), '');

      const out1 = path.join(stage, 'a.tar.gz');
      const out2 = path.join(stage, 'b.tar.gz');
      const out3 = path.join(stage, 'c.tar.gz');
      archiveDirectory(rootDir, out1, 'prov-demo');
      archiveDirectory(rootDir, out2, 'prov-demo');
      archiveDirectory(rootDir, out3, 'prov-demo');
      const bytes1 = fs.readFileSync(out1);
      expect(fs.readFileSync(out2)).toEqual(bytes1);
      expect(fs.readFileSync(out3)).toEqual(bytes1);

      const names = runTar(['-tzf'], out1).trim().split('\n');
      expect(names).toContain('prov-demo/');
      expect(names).toContain('prov-demo/empty-dir/');
      const byteSorted = [...names].sort((a, b) =>
        Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')),
      );
      expect(names).toEqual(byteSorted);

      const verbose = runTar(['-tvzf'], out1);
      for (const line of verbose.split('\n')) {
        if (line.trim()) expect(line).toContain('1970'); // epoch mtime on every entry
      }
      expect(
        verbose.split('\n').some((l) => l.includes('bin/cli.sh') && l.includes('rwxr-xr-x')),
      ).toBe(true);
      expect(
        verbose.split('\n').some((l) => l.includes('package.json') && l.includes('rw-r--r--')),
      ).toBe(true);

      const extractDir = path.join(stage, 'extracted');
      fs.mkdirSync(extractDir);
      extractArchive(out1, extractDir);
      expect(fs.readFileSync(path.join(extractDir, 'prov-demo', 'package.json'), 'utf8')).toBe(
        '{"name":"provon"}\n',
      );
      expect(fs.existsSync(path.join(extractDir, 'prov-demo', 'empty-dir'))).toBe(true);
      expect(fs.statSync(path.join(extractDir, 'prov-demo', 'notes', 'empty.txt')).size).toBe(0);
      expect(fs.statSync(path.join(extractDir, 'prov-demo', 'bin', 'cli.sh')).mode & 0o7777).toBe(
        0o755,
      );
      expect(fs.statSync(path.join(extractDir, 'prov-demo', 'package.json')).mode & 0o7777).toBe(
        0o644,
      );
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
  });

  it('preserves short and long symlink targets without dereferencing', () => {
    const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'provon-tar-'));
    try {
      const rootDir = path.join(stage, 'app');
      fs.mkdirSync(path.join(rootDir, 'bin'), { recursive: true });
      fs.writeFileSync(path.join(rootDir, 'bin', 'real.sh'), 'echo hi\n', { mode: 0o755 });
      fs.symlinkSync('real.sh', path.join(rootDir, 'bin', 'alias-cli'));
      const longTarget = `${'../'.repeat(45)}shared-lib.sh`;
      expect(Buffer.byteLength(longTarget, 'utf8')).toBeGreaterThan(100);
      fs.symlinkSync(longTarget, path.join(rootDir, 'bin', 'deep-link'));

      const out = path.join(stage, 'links.tar.gz');
      archiveDirectory(rootDir, out, 'app');

      const verbose = runTar(['-tvzf'], out);
      expect(verbose).toContain('alias-cli -> real.sh');
      expect(verbose).toContain(`deep-link -> ${longTarget}`);

      const extractDir = path.join(stage, 'extracted');
      fs.mkdirSync(extractDir);
      extractArchive(out, extractDir);
      expect(fs.readlinkSync(path.join(extractDir, 'app', 'bin', 'alias-cli'))).toBe('real.sh');
      expect(fs.readlinkSync(path.join(extractDir, 'app', 'bin', 'deep-link'))).toBe(longTarget);
      expect(fs.readFileSync(path.join(extractDir, 'app', 'bin', 'real.sh'), 'utf8')).toBe(
        'echo hi\n',
      );
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
  });

  it('keeps Unicode and very long UTF-8 names intact through PAX records', () => {
    const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'provon-tar-'));
    try {
      const rootDir = path.join(stage, 'app');
      fs.mkdirSync(path.join(rootDir, '目录'), { recursive: true });
      const unicodeName = '报告-🚀.txt';
      fs.writeFileSync(path.join(rootDir, '目录', unicodeName), 'unicode payload\n');
      fs.mkdirSync(path.join(rootDir, '日本語'), { recursive: true });
      const japaneseName = 'レポート-🚀.txt';
      fs.writeFileSync(path.join(rootDir, '日本語', japaneseName), 'japanese payload\n');
      fs.writeFileSync(path.join(rootDir, '대화-로그.txt'), 'korean payload\n');
      fs.writeFileSync(path.join(rootDir, 'ملف-تقرير.txt'), 'arabic payload\n');
      fs.writeFileSync(path.join(rootDir, 'cafétéria-ñ.txt'), 'accented latin payload\n');
      const deepDir = path.join(rootDir, 'deep');
      fs.mkdirSync(deepDir, { recursive: true });
      const longLeaf = `${'f'.repeat(140)}.txt`;
      fs.writeFileSync(path.join(deepDir, longLeaf), 'deep-payload\n');

      const out = path.join(stage, 'unicode.tar.gz');
      archiveDirectory(rootDir, out, 'app');

      const listing = runTar(['-tzf'], out).normalize('NFC');
      expect(listing).toContain(`app/目录/${unicodeName}`);
      expect(listing).toContain(`app/日本語/${japaneseName}`);
      expect(listing).toContain('app/대화-로그.txt');
      expect(listing).toContain('app/ملف-تقرير.txt');
      expect(listing).toContain('app/cafétéria-ñ.txt');
      expect(listing).toContain(`app/deep/${longLeaf}`);

      const extractDir = path.join(stage, 'extracted');
      fs.mkdirSync(extractDir);
      extractArchive(out, extractDir);
      expect(fs.readFileSync(path.join(extractDir, 'app', '目录', unicodeName), 'utf8')).toBe(
        'unicode payload\n',
      );
      expect(fs.readFileSync(path.join(extractDir, 'app', '日本語', japaneseName), 'utf8')).toBe(
        'japanese payload\n',
      );
      expect(fs.readFileSync(path.join(extractDir, 'app', '대화-로그.txt'), 'utf8')).toBe(
        'korean payload\n',
      );
      expect(fs.readFileSync(path.join(extractDir, 'app', 'ملف-تقرير.txt'), 'utf8')).toBe(
        'arabic payload\n',
      );
      expect(fs.readFileSync(path.join(extractDir, 'app', 'cafétéria-ñ.txt'), 'utf8')).toBe(
        'accented latin payload\n',
      );
      expect(fs.readFileSync(path.join(extractDir, 'app', 'deep', longLeaf), 'utf8')).toBe(
        'deep-payload\n',
      );
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
  });

  it('emits a normalized gzip header with zeroed mtime and no FNAME', () => {
    const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'provon-tar-'));
    try {
      const rootDir = path.join(stage, 'app');
      fs.mkdirSync(path.join(rootDir, 'bin'), { recursive: true });
      fs.writeFileSync(path.join(rootDir, 'bin', 'x.sh'), 'x\n', { mode: 0o755 });
      const out = path.join(stage, 'header.tar.gz');
      archiveDirectory(rootDir, out, 'app');

      const header = fs.readFileSync(out);
      expect(header.length).toBeGreaterThanOrEqual(10); // fixed gzip magic/flag/mtime/OS prefix
      expect(header[0]).toBe(0x1f);
      expect(header[1]).toBe(0x8b);
      expect(header[2]).toBe(0x08); // deflate
      expect((header[3] ?? 0) & 0x08).toBe(0); // FNAME flag cleared
      expect([header[4] ?? 0, header[5] ?? 0, header[6] ?? 0, header[7] ?? 0]).toEqual([
        0, 0, 0, 0,
      ]);
      expect(header[9] ?? 0).toBe(0x03); // fixed Unix OS byte
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
  });
});
