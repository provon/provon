import { Command } from 'commander';
import { createApiClient } from '../api-client-factory.js';
import {
  guardTraceCompanionWarnings,
  hookInstallationStatuses,
  probeInstalledHookCommands,
} from '../agent-hooks/installation-status.js';
import { hookAgentId } from '../agent-hooks/install-targets.js';
import { CliCommandInputError } from '../cli-errors.js';
import type { CliRuntime } from '../cli-runtime.js';
import { configureCommandIo, runCommandAction } from '../command-action.js';
import { writeSuccess } from '../output.js';

interface DoctorProject {
  id: string;
  name: string;
  role: string;
}

/**
 * One-shot environment check. It only reads: API reachability, credential
 * type, whether the selected project is visible, and hook installation state.
 */
export function registerDoctorCommand(program: Command, runtime: CliRuntime): void {
  const doctor = new Command('doctor').description(
    'Check CLI authentication, API reachability, project access, and hook installation.',
  );
  configureCommandIo(doctor, runtime);

  doctor.action(() =>
    runCommandAction(runtime, async () => {
      const client = await createApiClient(runtime, doctor);
      const hooks = hookInstallationStatuses();
      // Active launcher probe: detects hooks that are textually present but
      // cannot start under a minimal GUI/IDE PATH. Best-effort and offline-safe.
      const hookHealth = probeInstalledHookCommands();
      const report = {
        api: {
          url: client.resolvedApiUrl,
          reachable: false,
          error: null as string | null,
        },
        credential: {
          type: client.resolvedCredentialType,
          projectId: client.resolvedProjectId ?? null,
        },
        project: {
          id: client.resolvedProjectId ?? null,
          accessible: false,
          role: null as string | null,
        },
        hooks,
        hookHealth,
      };

      let projects: DoctorProject[] = [];
      try {
        projects = await client.listProjects<DoctorProject[]>();
        report.api.reachable = true;
      } catch (error) {
        report.api.error = error instanceof Error ? error.message : String(error);
      }

      const projectId = client.resolvedProjectId;
      if (projectId && report.api.reachable) {
        const project = projects.find((candidate) => candidate.id === projectId);
        if (project) {
          report.project.accessible = true;
          report.project.role = project.role;
        }
      }

      const warnings: string[] = [];
      if (!projectId) {
        warnings.push('No project is selected. Run "provon project use <id>" or pass --project.');
      } else if (report.api.reachable && !report.project.accessible) {
        warnings.push(`Project "${projectId}" is not visible to this credential.`);
      }

      if (!report.api.reachable) {
        throw new CliCommandInputError(
          'doctor.api_unreachable',
          `Cannot reach the Provon API at ${client.resolvedApiUrl}: ${report.api.error ?? 'unknown error'}`,
          { exitCode: 7, retryable: true, details: report },
        );
      }

      warnings.push(...guardTraceCompanionWarnings(hooks));

      const brokenHooks = hookHealth.filter((entry) => !entry.ok);
      for (const broken of brokenHooks) {
        // The install --agent vocabulary uses stable agent ids (`claude-code`),
        // not the internal target name (`claude`).
        const agentId = hookAgentId(broken.target);
        warnings.push(
          `Provon ${broken.component} hook for ${agentId} could not start under a minimal PATH (exit ${broken.status ?? 'spawn error'}${broken.error ? `: ${broken.error}` : ''}). Reinstall with \`provon hook install --agent ${agentId}\` so the command uses an absolute launcher.`,
        );
      }
      const guardCommands = hookHealth.filter((entry) => entry.component === 'guard');
      if (guardCommands.length > 0 && guardCommands.every((entry) => !entry.failClosed)) {
        warnings.push(
          'Installed decision hooks use the fail-open policy: an unreachable Provon API allows tool calls. Use `provon hook install --fail-mode closed` for fail-closed enforcement.',
        );
      }

      writeSuccess(runtime, report, { warnings });
    }),
  );

  program.addCommand(doctor);
}
