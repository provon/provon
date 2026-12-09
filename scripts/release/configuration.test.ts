import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'smol-toml';
import { repositoryRoot } from '../tooling/repository.js';
import {
  graph,
  renderConfig,
  order,
  inventory,
  profileName,
  type ResourcesFile,
  type WranglerToml,
} from './configuration.js';

const root = repositoryRoot;
const g = graph(root);

function withTemplate(
  componentId: string,
  mutate: (source: string) => string,
  run: (graph: typeof g) => void,
): void {
  const dir = fs.mkdtempSync(path.join(root, '.tmp-template-'));
  try {
    const component = g.components.find((c) => c.id === componentId)!;
    const relative = path.relative(root, path.join(dir, path.basename(component.configTemplate!)));
    fs.writeFileSync(
      path.join(root, relative),
      mutate(fs.readFileSync(path.join(root, component.configTemplate!), 'utf8')),
    );
    const clone = {
      ...g,
      components: g.components.map((c) =>
        c.id === componentId ? { ...c, configTemplate: relative } : c,
      ),
    };
    run(clone);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('release configuration rendering', () => {
  it('all references close within this product, without configured remote IDs', () => {
    for (const c of order(g)) {
      const rendered = renderConfig(root, g, c, {});
      expect(rendered.errors.some((x) => /^unknown/.test(x))).toBe(false);
      const expected = g.naming.profile === 'demo' ? 'provon-demo-' : 'provon-';
      expect(rendered.data.name?.startsWith(expected)).toBe(true);
      for (const ref of rendered.data.services ?? [])
        expect(ref.service.startsWith(expected)).toBe(true);
      for (const ref of rendered.data.durable_objects?.bindings ?? [])
        if (ref.script_name) expect(ref.script_name.startsWith(expected)).toBe(true);
      for (const ref of rendered.data.r2_buckets ?? [])
        expect(ref.bucket_name.startsWith(expected)).toBe(true);
      for (const ref of rendered.data.d1_databases ?? [])
        expect(ref.database_name.startsWith(expected)).toBe(true);
    }
  });

  it('pipeline queue mapping comes from resource graph, not deployment resources', () => {
    const component = g.components.find((c) => c.id === 'telemetry-pipeline')!;
    const result = renderConfig(root, g, component, {});
    const mapping = JSON.parse(result.data.vars!.PROVON_TELEMETRY_QUEUE_NAMES!) as Record<
      string,
      string
    >;
    expect(Object.keys(mapping).sort()).toEqual(Object.keys(component.queueRoles!).sort());
    expect(Object.values(mapping).sort()).toEqual(
      (result.data.queues?.consumers ?? []).map((q) => q.queue).sort(),
    );
    const template = parse(
      fs.readFileSync(path.join(root, component.configTemplate!), 'utf8'),
    ) as WranglerToml;
    expect(JSON.parse(template.vars!.PROVON_TELEMETRY_QUEUE_NAMES as string)).toEqual(mapping);

    const broken = structuredClone(g);
    broken.resources!.find((r) => r.id === 'queue:ingest')!.baseName = 'provon-other-ingest';
    expect(() => renderConfig(root, broken, component, {})).toThrow(
      /queue roles do not match consumers/,
    );
    expect(() => renderConfig(root, g, { ...component, queueRoles: undefined }, {})).toThrow(
      /requires ingest/,
    );
    expect(() =>
      renderConfig(root, g, { ...component, queueRoles: { ingest: 'queue:ingest' } }, {}),
    ).toThrow(/requires ingest/);
    const duplicate = {
      ...component,
      queueRoles: { ...component.queueRoles, ingest: 'queue:telemetry-summary' },
    };
    expect(() => renderConfig(root, g, duplicate, {})).toThrow(
      /queue roles do not match consumers/,
    );
    expect(() =>
      renderConfig(
        root,
        g,
        { ...component, queueRoles: { ...component.queueRoles, ingest: 'queue:missing' } },
        {},
      ),
    ).toThrow(/unknown queue resource/);
  });

  it('summary DLQ producer is owned by the release graph and profile-renamed', () => {
    const component = g.components.find((c) => c.id === 'telemetry-pipeline')!;
    const result = renderConfig(root, g, component, {});
    const producer = (result.data.queues?.producers ?? []).find(
      (q) => q.binding === 'PROVON_TELEMETRY_SUMMARY_DLQ',
    );
    expect(producer).toBeTruthy();
    const resource = g.resources!.find((r) => r.id === 'queue:summary-dlq');
    expect(resource).toBeTruthy();
    expect(producer!.queue).toBe(profileName(g, resource!.baseName));
    expect(result.errors.some((e) => /unknown queue/.test(e))).toBe(false);

    // On-disk template must match the rendered, profile-renamed queue name.
    const template = parse(
      fs.readFileSync(path.join(root, component.configTemplate!), 'utf8'),
    ) as WranglerToml;
    const templateProducer = (template.queues?.producers ?? []).find(
      (q) => q.binding === 'PROVON_TELEMETRY_SUMMARY_DLQ',
    );
    expect(templateProducer).toBeTruthy();
    expect(templateProducer!.queue).toBe(producer!.queue);

    // Consumers keep exactly the declared queue roles; the DLQ is a sink only and
    // must not be rendered back as a pipeline consumer.
    const consumers = result.data.queues?.consumers ?? [];
    expect(consumers).toHaveLength(Object.keys(component.queueRoles!).length);
    for (const consumer of consumers) {
      const role = Object.keys(component.queueRoles!).find(
        (roleKey) =>
          consumer.queue ===
          profileName(
            g,
            g.resources!.find((r) => r.id === component.queueRoles![roleKey])!.baseName,
          ),
      );
      expect(role).toBeTruthy();
    }
    expect(consumers.some((consumer) => consumer.queue === producer!.queue)).toBe(false);
  });

  it('gateway telemetry DLQ producer is owned by the release graph and matches the template', () => {
    const component = g.components.find((c) => c.id === 'telemetry-pipeline')!;
    const result = renderConfig(root, g, component, {});
    const producer = (result.data.queues?.producers ?? []).find(
      (q) => q.binding === 'PROVON_GATEWAY_TELEMETRY_DLQ',
    );
    expect(producer).toBeTruthy();
    const resource = g.resources!.find((r) => r.id === 'queue:gateway-telemetry-dlq');
    expect(resource).toBeTruthy();
    expect(producer!.queue).toBe(profileName(g, resource!.baseName));
    expect(result.errors.some((e) => /unknown queue/.test(e))).toBe(false);

    const template = parse(
      fs.readFileSync(path.join(root, component.configTemplate!), 'utf8'),
    ) as WranglerToml;
    const templateProducer = (template.queues?.producers ?? []).find(
      (q) => q.binding === 'PROVON_GATEWAY_TELEMETRY_DLQ',
    );
    expect(templateProducer).toBeTruthy();
    expect(templateProducer!.queue).toBe(producer!.queue);

    const consumers = result.data.queues?.consumers ?? [];
    expect(consumers).toHaveLength(Object.keys(component.queueRoles!).length);
    expect(consumers.some((consumer) => consumer.queue === producer!.queue)).toBe(false);
  });

  it('unset database IDs fail strict preflight', () => {
    const c = g.components.find((x) => x.id === 'api')!;
    expect(() => renderConfig(root, g, c, {}, { strict: true })).toThrow(/unconfigured D1/);
  });

  it('foreign catalog coordinates are rejected', () => {
    withTemplate(
      'telemetry-warehouse',
      (source) =>
        source.replace(
          /PROVON_BASIN_CATALOG_URI = ".*"/,
          'PROVON_BASIN_CATALOG_URI = "https://catalog.cloudflarestorage.com/account/foreign"',
        ),
      (graph) => {
        const warehouse = graph.components.find((x) => x.id === 'telemetry-warehouse')!;
        const r = renderConfig(root, graph, warehouse, {});
        expect(r.errors).toContain('catalog bucket belongs to another version');
      },
    );
  });

  it('derives the Basin SQL account from accountId', () => {
    const api = g.components.find((x) => x.id === 'api')!;
    const derived = renderConfig(root, g, api, { accountId: 'account-abc' });
    expect(derived.data.vars?.PROVON_BASIN_SQL_ACCOUNT_ID).toBe('account-abc');
    expect(renderConfig(root, g, api, {}).errors).toContain('unconfigured Basin SQL account');
  });

  it('derives account-scoped warehouse coordinates from accountId', () => {
    const warehouse = g.components.find((x) => x.id === 'telemetry-warehouse')!;
    const derived = renderConfig(root, g, warehouse, { accountId: 'account-abc' });
    expect(derived.data.vars?.PROVON_BASIN_CATALOG_URI).toBe(
      'https://catalog.cloudflarestorage.com/account-abc/provon-demo-telemetry',
    );
    expect(derived.data.vars?.PROVON_BASIN_CATALOG_WAREHOUSE).toBe(
      'account-abc_provon-demo-telemetry',
    );
    expect(derived.data.vars?.PROVON_R2_OBJECT_ENDPOINT).toBe(
      'https://account-abc.r2.cloudflarestorage.com',
    );
    expect(renderConfig(root, g, warehouse, {}).errors).toContain(
      'unconfigured PROVON_BASIN_CATALOG_URI',
    );
  });

  it('component dependencies are ordered and unknown target rejected', () => {
    const result = order(g, ['api']).map((x) => x.id);
    expect(result.indexOf('gateway')).toBeLessThan(result.indexOf('api'));
    expect(result.indexOf('diagnostics')).toBeLessThan(result.indexOf('api'));
    expect(() => order(g, ['not-real'])).toThrow(/unknown/);
  });

  it('resource inventory has no empty entries', () => {
    for (const value of inventory(root).names) expect(value).not.toContain('undefined');
  });

  it('versioned configs never include production IDs in demo', () => {
    if (g.naming.profile !== 'demo') return;
    for (const c of order(g)) {
      const cfg = parse(
        fs.readFileSync(path.join(root, c.configTemplate!), 'utf8'),
      ) as WranglerToml;
      for (const db of cfg.d1_databases ?? [])
        expect(db.database_id!.startsWith('replace-with-demo-')).toBe(true);
    }
  });

  it('Pages exposes only this product API origin, not unrelated deployment vars', () => {
    const component = g.components.find((c) => c.id === 'pages')!;
    const result = renderConfig(root, g, component, {});
    expect(result.data.vars).toEqual({
      PROVON_API_ORIGIN: 'https://api.demo.provon.dev',
      PROVON_DASHBOARD_DEFAULT_TIME_RANGE: 'all',
      PROVON_SIGN_IN_NOTICE: '',
      PROVON_SIGN_IN_PREFILL: JSON.stringify({
        email: 'demo@provon.dev',
        password: 'provon123',
      }),
    });
    expect(result.data.pages_build_output_dir).toBe('../pages');
  });

  it('rejects the legacy global vars bucket', () => {
    const c = g.components.find((x) => x.id === 'api')!;
    const legacy = {
      vars: { PROVON_BASIN_SQL_ACCOUNT_ID: 'legacy' },
    } as unknown as ResourcesFile;
    const r = renderConfig(root, g, c, legacy);
    expect(r.errors).toContain(
      'resources.vars is not supported; declare Worker vars in the Wrangler templates',
    );
  });

  it('rejects the legacy workerVars bucket', () => {
    const c = g.components.find((x) => x.id === 'api')!;
    const legacy = {
      workerVars: { api: { PROVON_APP_URL: 'https://custom.example.com' } },
    } as unknown as ResourcesFile;
    const r = renderConfig(root, g, c, legacy);
    expect(r.errors).toContain(
      'resources.workerVars is not supported; declare Worker vars in the Wrangler templates',
    );
  });

  it('rejects the legacy origins bucket', () => {
    const c = g.components.find((x) => x.id === 'api')!;
    const legacy = {
      origins: { api: 'https://api.example.com' },
    } as unknown as ResourcesFile;
    const r = renderConfig(root, g, c, legacy);
    expect(r.errors).toContain(
      'resources.origins is not supported; declare origins through Wrangler routes and template URLs',
    );
  });

  it('an unconfigured Pages bridge never falls back to SaaS', () => {
    withTemplate(
      'api',
      (source) =>
        source.replace('[[routes]]\npattern = "api.demo.provon.dev"\ncustom_domain = true\n\n', ''),
      (graph) => {
        const component = graph.components.find((c) => c.id === 'pages')!;
        const result = renderConfig(root, graph, component, {});
        expect(result.data.vars!.PROVON_API_ORIGIN).toBe('');
        expect(result.errors).toContain('unconfigured Pages API origin');
      },
    );
  });

  it('projects the Demo-exclusive session cookie name only into the Demo API', () => {
    const api = g.components.find((c) => c.id === 'api')!;
    const demo = renderConfig(root, g, api, {});
    expect(demo.data.vars?.PROVON_AUTH_SESSION_COOKIE_NAME).toBe(
      '__Secure-provon-demo.session-token',
    );

    const generic = structuredClone(g);
    generic.naming = { ...generic.naming, profile: undefined };
    const result = renderConfig(root, generic, api, {});
    expect(result.data.vars?.PROVON_AUTH_SESSION_COOKIE_NAME).toBeUndefined();

    for (const component of g.components.filter((c) => c.id !== 'api' && c.configTemplate)) {
      const rendered = renderConfig(root, g, component, {});
      expect(rendered.data.vars?.PROVON_AUTH_SESSION_COOKIE_NAME).toBeUndefined();
    }
  });

  it('preserves a deployment-defined session cookie name outside the Demo profile', () => {
    withTemplate(
      'api',
      (source) =>
        source.replace(
          '[vars]',
          '[vars]\nPROVON_AUTH_SESSION_COOKIE_NAME = "__Secure-instance.session-token"',
        ),
      (graph) => {
        const deployment = structuredClone(graph);
        deployment.naming = { ...deployment.naming, profile: undefined };
        const api = deployment.components.find((c) => c.id === 'api')!;
        const result = renderConfig(root, deployment, api, {});
        expect(result.data.vars?.PROVON_AUTH_SESSION_COOKIE_NAME).toBe(
          '__Secure-instance.session-token',
        );
      },
    );
  });

  it('local metadata cannot pin the image when container-lock digest is null', () => {
    const warehouse = g.components.find((c) => c.id === 'telemetry-warehouse')!;
    const lockPath = path.join(root, 'scripts/release/container-lock.json');
    const originalReadFileSync = fs.readFileSync;
    fs.readFileSync = ((p: fs.PathOrFileDescriptor, enc?: BufferEncoding) =>
      p === lockPath
        ? JSON.stringify({
            image: {
              reference: 'reg.example/provon-demo-telemetry-warehouse-executor',
              digest: null,
            },
          })
        : originalReadFileSync(p, enc)) as typeof fs.readFileSync;
    try {
      const result = renderConfig(root, g, warehouse, {
        image: {
          reference: 'reg.example/provon-demo-telemetry-warehouse-executor',
          digest: 'sha256:' + 'a'.repeat(64),
        },
      });
      expect(result.errors).toContain('container image must be pinned to a real digest');
    } finally {
      fs.readFileSync = originalReadFileSync;
    }
  });

  it('only a valid container-lock digest supplies the pinned image reference', () => {
    const warehouse = g.components.find((c) => c.id === 'telemetry-warehouse')!;
    const lockPath = path.join(root, 'scripts/release/container-lock.json');
    const validDigest = 'sha256:' + 'b'.repeat(64);
    const originalReadFileSync = fs.readFileSync;
    fs.readFileSync = ((p: fs.PathOrFileDescriptor, enc?: BufferEncoding) =>
      p === lockPath
        ? JSON.stringify({
            image: {
              reference: 'reg.example/provon-demo-telemetry-warehouse-executor',
              digest: validDigest,
            },
          })
        : originalReadFileSync(p, enc)) as typeof fs.readFileSync;
    try {
      const result = renderConfig(root, g, warehouse, {});
      expect(result.errors.some((e) => /container image/.test(e))).toBe(false);
      expect(result.data.containers![0]!.image).toBe(
        `reg.example/provon-demo-telemetry-warehouse-executor@${validDigest}`,
      );
    } finally {
      fs.readFileSync = originalReadFileSync;
    }
  });
});
