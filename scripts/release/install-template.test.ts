import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { repositoryRoot } from '../tooling/repository.js';

// Regression guard for the install templates AND the real installer render
// pipeline. Uses fixed values in throwaway temp sandboxes; real secret values
// never enter the repo or this test, and no system launchd / daemon is touched.
const root = repositoryRoot;
const templatesDir = path.join(root, 'scripts/release/templates/install');
const installSh = path.join(root, 'install/install.sh');
const installShSrc = fs.readFileSync(installSh, 'utf8');

function extractFn(name: string): string {
  const m = installShSrc.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm'));
  if (!m) throw new Error(`${name}() not found in install.sh`);
  return m[0];
}

// Deliberately hostile: path with spaces, sed metachars (& | \) and XML chars
// (< > " '); secret with a single quote so shell single-quote escaping is tested.
const FIX = {
  prefix: `/workspace/pa&th|with\\s p<ex>"'x`,
  secret: `s3'cr&|et\\=+/==`,
  user: 'provon',
  group: 'provon',
};
const dataDir = path.posix.join(FIX.prefix, 'data');

// Render every template under templatesDir in a fresh sandbox using the real
// extracted functions. `kind` selects the same value preparation the installer
// applies per target (shell-sourced env vs XML plist).
function renderAll(kind: 'shell' | 'xmlPlist'): {
  content: Record<string, string>;
  paths: Record<string, string>;
} {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'provon-install-render-'));
  try {
    const fns = [
      extractFn('_sed_repl'),
      extractFn('_sh_safe'),
      extractFn('_xml_escape'),
      extractFn('render_template'),
    ].join('\n');
    const driver: string[] = [
      'set -e',
      fns,
      `R_PREFIX=${JSON.stringify(FIX.prefix)}`,
      `R_DATA=${JSON.stringify(dataDir)}`,
      `R_SECRET=${JSON.stringify(FIX.secret)}`,
      `R_USER=${JSON.stringify(FIX.user)}`,
      `R_GROUP=${JSON.stringify(FIX.group)}`,
    ];
    const rawPrefix = `R_PREFIX=${JSON.stringify(FIX.prefix)}`;
    const rawData = `R_DATA=${JSON.stringify(dataDir)}`;
    const rawSecret = `R_SECRET=${JSON.stringify(FIX.secret)}`;
    const outputs: Record<string, string> = {};
    const walk = (dir: string, relBase: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full, rel);
        else {
          const inPath = path.join(sandbox, 'in.' + rel.replace(/[/\\]/g, '_'));
          fs.copyFileSync(full, inPath);
          const outPath = path.join(sandbox, 'out.' + rel.replace(/[/\\]/g, '_'));
          if (kind === 'shell' && rel === 'env') {
            // Only write_env_file shell-escapes values (template is single-quoted).
            driver.push(
              `R_PREFIX=$(_sh_safe "$R_PREFIX")`,
              `R_DATA=$(_sh_safe "$R_DATA")`,
              `R_SECRET=$(_sh_safe "$R_SECRET")`,
            );
          } else if (kind === 'xmlPlist' && rel.endsWith('.plist')) {
            driver.push(
              `R_PREFIX=$(_xml_escape "$R_PREFIX")`,
              `R_DATA=$(_xml_escape "$R_DATA")`,
              `R_SECRET=$(_xml_escape "$R_SECRET")`,
            );
          }
          driver.push(`render_template ${JSON.stringify(inPath)} ${JSON.stringify(outPath)}`);
          // Reset R_* to raw after any context-specific escaping so the next
          // template (systemd INI, or a later render) is not over-escaped.
          if (kind === 'shell' && rel === 'env') driver.push(rawPrefix, rawData, rawSecret);
          if (kind === 'xmlPlist' && rel.endsWith('.plist'))
            driver.push(rawPrefix, rawData, rawSecret);
          outputs[rel] = outPath;
        }
      }
    };
    walk(templatesDir, '');
    execSync(driver.join('\n'), { shell: '/bin/sh' });
    const content: Record<string, string> = {};
    for (const [k, v] of Object.entries(outputs)) content[k] = fs.readFileSync(v, 'utf8');
    return { content, paths: outputs };
  } catch (e) {
    fs.rmSync(sandbox, { recursive: true, force: true });
    throw e;
  }
}

describe('install env template (static guards)', () => {
  const envTemplate = fs.readFileSync(path.join(templatesDir, 'env'), 'utf8');

  it('uses the canonical PROVON_AUTH_SECRET placeholder, not the legacy AUTH_SECRET', () => {
    expect(envTemplate).toContain("export PROVON_AUTH_SECRET='{{PROVON_AUTH_SECRET}}'");
    expect(envTemplate).not.toMatch(/{{\s*AUTH_SECRET\s*}}/);
  });

  it('does not regress the telemetry database URL typo', () => {
    expect(envTemplate).not.toContain('TELEETRY');
    expect(envTemplate).toContain('PROVON_TELEMETRY_DB_URL');
  });

  it('quotes every export value so spaces in DATA_DIR are preserved on source', () => {
    for (const line of envTemplate.split('\n')) {
      const m = line.match(/^export (\w+)=(.*)$/);
      if (m) expect(m[2], line).toMatch(/^'.*'$/);
    }
  });

  it('pins all six persistent stores under the data directory (no relative .provon defaults)', () => {
    const storeVars = [
      'PROVON_META_DB_URL',
      'PROVON_METERING_DB_URL',
      'PROVON_JOBS_DB_URL',
      'PROVON_GATEWAY_DB_URL',
      'PROVON_TELEMETRY_DB_URL',
      'PROVON_BLOBS_DIR',
    ];
    for (const name of storeVars) {
      expect(envTemplate, name).toContain(name);
      expect(envTemplate, name).not.toMatch(new RegExp(`${name}='?\\.provon/`));
    }
    expect(envTemplate).toContain('{{PROVON_DATA_DIR}}/jobs.db');
    expect(envTemplate).toContain('{{PROVON_DATA_DIR}}/gateway.db');
  });
});

describe('container persistence defaults', () => {
  const dockerfile = fs.readFileSync(path.join(root, 'services/node-server/Dockerfile'), 'utf8');
  const compose = fs.readFileSync(path.join(root, 'docker-compose.yml'), 'utf8');

  it('pins the four previously-missing stores to /data in the image and compose', () => {
    const stores = [
      ['PROVON_JOBS_DB_URL', 'libsql:/data/jobs.db'],
      ['PROVON_GATEWAY_DB_URL', 'libsql:/data/gateway.db'],
      ['PROVON_TELEMETRY_DB_URL', 'duckdb:/data/telemetry.duckdb'],
      ['PROVON_BLOBS_DIR', '/data/blobs'],
    ] as const;
    for (const [name, value] of stores) {
      expect(dockerfile).toContain(`${name}=${value}`);
      expect(compose).toContain(`${name}: ${value}`);
    }
  });
});

describe('real installer render pipeline (extracted from install.sh)', () => {
  const shell = renderAll('shell');
  const xml = renderAll('xmlPlist');

  it('expands every {{PROVON_*}} placeholder in every template', () => {
    for (const out of [...Object.values(shell.content), ...Object.values(xml.content)]) {
      expect(out).not.toMatch(/\{\{/);
    }
  });

  it('env sources cleanly and yields the exact hostile path/secret verbatim', () => {
    const envPath = shell.paths['env'];
    // Real `sh source`: export all and read back two values through printf.
    const readback = execSync(
      `set -a; . ${JSON.stringify(envPath)}; set +a; printf '%s\\n%s\\n' "$PROVON_AUTH_SECRET" "$PROVON_META_DB_URL" "$PROVON_TELEMETRY_DB_URL"`,
      { shell: '/bin/sh' },
    )
      .toString()
      .trim()
      .split('\n');
    expect(readback[0]).toBe(FIX.secret);
    expect(readback[1]).toBe(`libsql:${dataDir}/meta.db`);
    expect(readback[2]).toBe(`duckdb:${dataDir}/telemetry.duckdb`);
  });

  it('plist XML-escapes paths but keeps the secret embedded in <string>', () => {
    const plist = xml.content['launchd/provon-server.plist'];
    expect(plist).toContain(
      'libsql:/workspace/pa&amp;th|with\\s p&lt;ex&gt;&quot;&#39;x/data/meta.db',
    );
    const plistSecretXml = FIX.secret.replace(/&/g, '&amp;').replace(/'/g, '&#39;');
    expect(plist).toContain(`<string>${plistSecretXml}</string>`);
  });

  it('systemd unit quotes both EnvironmentFile and ExecStart paths', () => {
    const unit = shell.content['systemd/provon-server.service'];
    expect(unit).toContain(`EnvironmentFile="${FIX.prefix}/env"`);
    expect(unit).toContain(`ExecStart="${FIX.prefix}/bin/provon-server"`);
  });

  it('install_systemd refuses prefixes whose quoting the unit format cannot represent', () => {
    const fn = extractFn('install_systemd');
    expect(fn).toMatch(/case "\$PROVON_PREFIX"/);
    expect(fn).toContain('exit 1');
  });
});

describe('install.sh source guards (permission + legacy blocker)', () => {
  it('chmod 600 the rendered launchd plist because it embeds the secret', () => {
    expect(extractFn('install_launchd')).toContain('chmod 600');
  });

  it('refuses to silently rotate the secret when an existing env uses legacy AUTH_SECRET', () => {
    const writeEnv = extractFn('write_env_file');
    expect(writeEnv).toMatch(/legacy AUTH_SECRET/i);
    expect(writeEnv).toMatch(/exit 1/);
  });
});

describe('render pipeline negative control (cloned fixture, production files untouched)', () => {
  it('leaves a legacy {{AUTH_SECRET}} token literally unexpanded', () => {
    const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'provon-neg-'));
    try {
      const fns = [
        extractFn('_sed_repl'),
        extractFn('_sh_safe'),
        extractFn('render_template'),
      ].join('\n');
      const envTpl = fs
        .readFileSync(path.join(templatesDir, 'env'), 'utf8')
        .replace('{{PROVON_AUTH_SECRET}}', '{{AUTH_SECRET}}');
      const inPath = path.join(sandbox, 'in.env');
      const outPath = path.join(sandbox, 'out.env');
      fs.writeFileSync(inPath, envTpl);
      execSync(
        [
          'set -e',
          fns,
          `R_PREFIX=${JSON.stringify(FIX.prefix)}`,
          `R_DATA=${JSON.stringify(dataDir)}`,
          `R_SECRET=${JSON.stringify(FIX.secret)}`,
          `R_USER=${JSON.stringify(FIX.user)}`,
          `R_GROUP=${JSON.stringify(FIX.group)}`,
          `render_template ${JSON.stringify(inPath)} ${JSON.stringify(outPath)}`,
        ].join('\n'),
        { shell: '/bin/sh' },
      );
      const out = fs.readFileSync(outPath, 'utf8');
      expect(out).toContain("'{{AUTH_SECRET}}'");
      expect(out).not.toContain(`'${FIX.secret}'`);
    } finally {
      fs.rmSync(sandbox, { recursive: true, force: true });
    }
  });
});

describe('secret reuse and tarball version guard', () => {
  it('reuses the existing raw PROVON_AUTH_SECRET without retaining quote chars', () => {
    const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'provon-secret-reuse-'));
    try {
      const prefix = path.join(sandbox, 'prefix');
      fs.mkdirSync(prefix, { recursive: true });
      // The canonical env template stores the secret inside single quotes.
      fs.writeFileSync(path.join(prefix, 'env'), "export PROVON_AUTH_SECRET='s3cr+/==ab'\n");
      const template = path.join(root, 'scripts/release/templates/install/env');
      const out = path.join(sandbox, 'env.rendered');
      const fns = [
        extractFn('_sed_repl'),
        extractFn('_sh_safe'),
        extractFn('render_template'),
        extractFn('install_values'),
      ].join('\n');
      const driver = [
        'set -e',
        fns,
        `PROVON_PREFIX=${JSON.stringify(prefix)}`,
        `PROVON_DATA_DIR=${JSON.stringify(path.join(sandbox, 'data'))}`,
        'install_values',
        'R_PREFIX=$(_sh_safe "$R_PREFIX")',
        'R_DATA=$(_sh_safe "$R_DATA")',
        'R_SECRET=$(_sh_safe "$R_SECRET")',
        `render_template ${JSON.stringify(template)} ${JSON.stringify(out)}`,
        `. ${JSON.stringify(out)}`,
        `printf '%s' "$PROVON_AUTH_SECRET"`,
      ].join('\n');
      const value = execSync(driver, { shell: '/bin/sh' }).toString();
      expect(value).toBe('s3cr+/==ab');
    } finally {
      fs.rmSync(sandbox, { recursive: true, force: true });
    }
  });

  it('confirm_install defaults a tarball-only install to "local" under set -u', () => {
    const fn = extractFn('confirm_install');
    expect(fn).toContain('${VERSION:-local}');
  });

  it('install.ps1 reuses an existing secret and refuses the legacy AUTH_SECRET key', () => {
    const ps1 = fs.readFileSync(path.join(root, 'install/install.ps1'), 'utf8');
    expect(ps1).toContain('function Read-ExistingAuthSecret');
    expect(ps1).toMatch(/Reusing PROVON_AUTH_SECRET/);
    expect(ps1).toMatch(/legacy AUTH_SECRET key/);
  });
});
