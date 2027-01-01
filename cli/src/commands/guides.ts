import { Command, InvalidArgumentError } from 'commander';
import { type CliRuntime } from '../cli-runtime.js';
import { configureCommandIo, runApiAction } from '../command-action.js';
import { writeSuccess } from '../output.js';

interface GuidesContextOptions {
  format: 'context' | 'skill';
}

interface GuidesContextResponse {
  guides: unknown[];
  context: string | null;
  skill: string | null;
}

export function registerGuidesCommands(program: Command, runtime: CliRuntime): void {
  const guides = new Command('guides').description(
    'Print organization guides as agent context or a skill document.',
  );
  configureCommandIo(guides, runtime);

  const contextCommand = guides
    .command('context')
    .description('Print guides for the agent as context or a skill document.')
    .option('--format <format>', 'context or skill', parseFormat, 'context');
  contextCommand.action((options: GuidesContextOptions) =>
    runApiAction(runtime, contextCommand, async (client) => {
      const result = await client.guides.getGuidesContext<GuidesContextResponse>();
      writeSuccess(runtime, {
        format: options.format,
        text: options.format === 'skill' ? result.skill : result.context,
        guides: result.guides,
      });
    }),
  );

  program.addCommand(guides);
}

function parseFormat(value: string): 'context' | 'skill' {
  if (value !== 'context' && value !== 'skill') {
    throw new InvalidArgumentError('expected context or skill');
  }
  return value;
}
