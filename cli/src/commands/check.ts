import { Command, InvalidArgumentError } from 'commander';
import { type CliRuntime } from '../cli-runtime.js';
import { configureCommandIo, runApiAction } from '../command-action.js';
import { writeSuccess } from '../output.js';

interface CheckContextOptions {
  format: 'context' | 'skill';
}

interface CheckContextResponse {
  rules: unknown[];
  context: string | null;
  skill: string | null;
}

export function registerCheckCommands(program: Command, runtime: CliRuntime): void {
  const check = new Command('check').description(
    'Print the project check rules as agent context or a skill document.',
  );
  configureCommandIo(check, runtime);

  const contextCommand = check
    .command('context')
    .description('Print the project check rules context (or skill document) for the agent.')
    .option('--format <format>', 'context or skill', parseFormat, 'context');
  contextCommand.action((options: CheckContextOptions) =>
    runApiAction(runtime, contextCommand, async (client) => {
      client.requireProjectId();
      const result = await client.checks.getCheckContext<CheckContextResponse>();
      writeSuccess(runtime, {
        format: options.format,
        text: options.format === 'skill' ? result.skill : result.context,
        rules: result.rules,
      });
    }),
  );

  program.addCommand(check);
}

function parseFormat(value: string): 'context' | 'skill' {
  if (value !== 'context' && value !== 'skill') {
    throw new InvalidArgumentError('expected context or skill');
  }
  return value;
}
