/**
 * Guard for the online demo seed target.
 *
 * Online seeding rewrites the demo workspace, so it must never run against a
 * SaaS or self-hosted release profile. The guard reads the same
 * `resources.local.json` + `scripts/release/graph.json` pair that the release
 * CLI uses and refuses anything outside the dedicated `provon-demo-*` resources.
 */

export const DEMO_META_DATABASE = 'provon-demo-meta';

export interface DemoReleaseTarget {
  profile?: string;
  naming?: { profile?: string };
  databases: Array<{ name?: string; id?: string }>;
  origins?: Record<string, string>;
}

export function assertDemoReleaseTarget(target: DemoReleaseTarget): void {
  if (target.profile !== 'demo') {
    throw new Error(`Demo seed refused: release profile is ${String(target.profile)}`);
  }
  const nonDemo = target.databases.filter(
    (database) => database.name !== undefined && !database.name.startsWith('provon-demo-'),
  );
  if (nonDemo.length > 0) {
    throw new Error(
      `Demo seed refused non-Demo database(s): ${nonDemo
        .map((database) => database.name)
        .join(', ')}`,
    );
  }
  const meta = target.databases.find((database) => database.name === DEMO_META_DATABASE);
  if (!meta?.id) {
    throw new Error(`Missing ${DEMO_META_DATABASE} D1 binding in resources.local.json`);
  }
}
