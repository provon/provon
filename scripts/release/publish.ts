import path from 'node:path';

/** Publishes validated, immutable inputs in order; a failed action stops dispatch. */

export interface PublishTarget {
  id: string;
  kind: string;
  name?: string;
  config: string;
}

export interface PublishResult {
  id: string;
  status: 'published' | 'failed' | 'skipped';
  message?: string;
}

export type PublishRunner = (argv: string[]) => void;
export type PublishRecorder = (results: PublishResult[]) => void;
export type PublishPrepareHook = (target: PublishTarget) => void;
export type PublishAfterTargetHook = (target: PublishTarget, results: PublishResult[]) => void;

export function publishTargets(
  root: string,
  targets: PublishTarget[],
  runner: PublishRunner,
  record: PublishRecorder,
  prepare: PublishPrepareHook = () => {},
  afterTarget: PublishAfterTargetHook = () => {},
): PublishResult[] {
  const results: PublishResult[] = [];
  for (const target of targets) {
    const argv =
      target.kind === 'pages'
        ? [
            'pages',
            'deploy',
            path.join(root, 'release/pages'),
            '--project-name',
            target.name ?? '',
            '--cwd',
            path.dirname(target.config),
            '--no-bundle',
          ]
        : ['deploy', '--config', target.config, '--no-bundle', '--minify=false'];
    try {
      prepare(target);
      runner(argv);
      results.push({ id: target.id, status: 'published' });
      afterTarget(target, results);
    } catch (error) {
      results.push({ id: target.id, status: 'failed', message: (error as Error).message });
      record(results);
      throw error;
    }
  }
  record(results);
  return results;
}
