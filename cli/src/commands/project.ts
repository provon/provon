import { Command } from 'commander';
import { optionalString } from '../parsing.js';
import { readAuthProfile, updateAuthProfile } from '../auth-store.js';
import { CliCommandInputError } from '../cli-errors.js';
import { type CliRuntime, type GlobalOptions } from '../cli-runtime.js';
import { configureCommandIo, runApiAction, runCommandAction } from '../command-action.js';
import { writeSuccess } from '../output.js';

interface ProjectSummary {
  id: string;
  name: string;
  organizationId: string;
  role: string;
}

export function registerProjectCommands(program: Command, runtime: CliRuntime): void {
  const project = new Command('project').description('Manage the active Provon project context.');
  configureCommandIo(project, runtime);

  const use = project
    .command('use')
    .description('Set the default project for the active profile.')
    .argument('<project-id>', 'project id');
  use.action((projectId: string) =>
    runApiAction(runtime, use, async (client) => {
      const projects = await client.listProjects<ProjectSummary[]>();
      const selected = projects.find((candidate) => candidate.id === projectId);
      if (!selected) {
        throw new CliCommandInputError(
          'project.not_available',
          `Project "${projectId}" is not available to the active credential.`,
          { exitCode: 5, details: { projectId } },
        );
      }
      const global = use.optsWithGlobals<GlobalOptions>();
      const auth = await readAuthProfile({
        store: runtime.authStore,
        env: runtime.env,
        profile: global.profile,
      });
      const name = auth.profileName;
      const saved = await updateAuthProfile({
        store: runtime.authStore,
        env: runtime.env,
        profileName: name,
        update: { projectId: selected.id, organizationId: selected.organizationId },
      });
      writeSuccess(runtime, {
        profile: name,
        configPath: saved.configPath,
        project: selected,
      });
    }),
  );

  const current = project.command('current').description('Show the active project context.');
  current.action(() =>
    runCommandAction(runtime, async () => {
      const global = current.optsWithGlobals<GlobalOptions>();
      const auth = await readAuthProfile({
        store: runtime.authStore,
        env: runtime.env,
        profile: global.profile,
      });
      const name = auth.profileName;
      const projectId =
        optionalString(global.project) ??
        optionalString(runtime.env['PROVON_PROJECT_ID']) ??
        auth.profile?.projectId ??
        null;
      writeSuccess(runtime, {
        profile: name,
        projectId,
        source: optionalString(global.project)
          ? 'flag'
          : optionalString(runtime.env['PROVON_PROJECT_ID'])
            ? 'env'
            : auth.profile?.projectId
              ? 'profile'
              : 'default',
      });
    }),
  );

  program.addCommand(project);
}
