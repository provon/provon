import type { Context } from './dsh-types.js';
import type { ProvonRuntime } from './runtime.js';
import {
  runMemoryForgetCommand,
  runMemoryListCommand,
  runRememberCommand,
} from './memory-command.js';

/** Registers `/provon` when the profile has the human-command registry. */
export function registerStatusCommand(ctx: Context, runtime: ProvonRuntime): void {
  const commands = ctx.get('commands');
  if (!commands) return;

  try {
    commands.register({
      name: 'provon',
      description: 'Show Provon state or manage shared project memories.',
      input: {
        hint: 'status | remember <statement> | memories | forget <n>',
      },
      handler: async (invocation) => {
        const tokens = invocation.rawInput.trim().split(/\s+/);
        const verb = tokens[0]?.toLowerCase() ?? 'status';
        const rest = invocation.rawInput.trim().slice(verb.length).trim();
        if (verb === 'remember' || verb === 'mem') {
          return runRememberCommand(runtime, rest);
        }
        if (verb === 'memories' || verb === 'memory' || verb === 'list') {
          return runMemoryListCommand(runtime);
        }
        if (verb === 'forget' || verb === 'rm' || verb === 'delete') {
          return runMemoryForgetCommand(runtime, rest);
        }
        if (verb === 'status' || verb === '') {
          return { kind: 'success', text: runtime.statusText() };
        }
        return { kind: 'error', text: 'Usage: /provon [status|remember|memories|forget]' };
      },
    });
  } catch {
    /* A missing or incompatible command registry must not fail plugin load. */
  }
}
