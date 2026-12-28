import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { dshCredentialRefs, dshHome } from './dsh.js';

const dirs: string[] = [];

function tempHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'provon-dsh-'));
  dirs.push(dir);
  return dir;
}

function writeCredentials(home: string, content: string, mode = 0o600): void {
  fs.writeFileSync(path.join(home, '.credentials.yaml'), content, { mode });
  fs.chmodSync(path.join(home, '.credentials.yaml'), mode);
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('dshCredentialRefs', () => {
  it('reads stored environment refs from the dsh credentials file', () => {
    const home = tempHome();
    writeCredentials(
      home,
      [
        'version: 1',
        'refs:',
        '  ARKCLI_CUSTOM_API_KEY: sk_saved',
        '  DEEPSEEK_API_KEY: sk_deepseek',
        'records: {}',
        '',
      ].join('\n'),
    );

    expect(dshCredentialRefs({ DSH_HOME: home })).toEqual({
      ARKCLI_CUSTOM_API_KEY: 'sk_saved',
      DEEPSEEK_API_KEY: 'sk_deepseek',
    });
  });

  it('resolves the default dsh home from HOME when DSH_HOME is unset', () => {
    const home = tempHome();
    fs.mkdirSync(path.join(home, '.dsh'));
    writeCredentials(path.join(home, '.dsh'), 'version: 1\nrefs:\n  API_KEY: saved\n');

    expect(dshHome({ HOME: home })).toBe(path.join(home, '.dsh'));
    expect(dshCredentialRefs({ HOME: home })).toEqual({ API_KEY: 'saved' });
  });

  it('returns no refs for missing, invalid, or owner-readable files', () => {
    const home = tempHome();
    expect(dshCredentialRefs({ DSH_HOME: home })).toEqual({});

    writeCredentials(home, 'version: 1\nrefs:\n  API_KEY: saved\n');
    if (process.platform !== 'win32') {
      fs.chmodSync(path.join(home, '.credentials.yaml'), 0o644);
      expect(dshCredentialRefs({ DSH_HOME: home })).toEqual({});
    }

    writeCredentials(home, 'version: 1\nrefs:\n  BAD_KEY: ""\n  API_KEY: saved\n');
    expect(dshCredentialRefs({ DSH_HOME: home })).toEqual({ API_KEY: 'saved' });

    writeCredentials(home, 'version: 2\nrefs:\n  API_KEY: saved\n');
    expect(dshCredentialRefs({ DSH_HOME: home })).toEqual({});
  });
});
